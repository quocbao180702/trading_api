import {
  Global,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { RequestContextService } from '../common/request-context.service.js';
import { AppConfigService } from '../config/config.module.js';
import {
  type BacktestSummary,
  BacktestSummarySchema,
  type Side,
} from '../contracts/index.js';

const auditAcceptedResponseSchema = z.object({
  job_id: z.string().min(4),
});

const quantAiHealthSchema = z.object({
  status: z.string(),
  data_lag_s: z.number().nonnegative(),
  last_scan_at: z.string().nullable().optional(),
  active_strategy_version: z.string().optional(),
});
export type QuantAiHealthResponse = z.infer<typeof quantAiHealthSchema>;

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/**
 * Resilient HTTP client to Python `trading-quant-ai` internal FastAPI.
 * Enforces `X-Internal-Token`, timeouts, and fail-closed circuit breaking.
 */
@Injectable()
export class QuantAiClientService {
  private readonly logger = new Logger(QuantAiClientService.name);
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly reqCtx: RequestContextService,
  ) {}

  getCircuitStatus(): {
    state: CircuitState;
    consecutiveFailures: number;
    openedAt: string | null;
  } {
    const state = this.evaluateCircuitState();
    return {
      state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAtMs ? new Date(this.openedAtMs).toISOString() : null,
    };
  }

  private evaluateCircuitState(): CircuitState {
    if (this.openedAtMs === null) {
      return 'CLOSED';
    }
    const openDurationMs = this.config.get('QUANT_AI_CB_OPEN_MS');
    if (Date.now() - this.openedAtMs >= openDurationMs) {
      return 'HALF_OPEN';
    }
    return 'OPEN';
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  private recordFailure(reason: string): void {
    this.consecutiveFailures += 1;
    const threshold = this.config.get('QUANT_AI_CB_FAILURE_THRESHOLD');
    if (this.consecutiveFailures >= threshold) {
      this.openedAtMs = Date.now();
      this.logger.warn('Quant-AI circuit breaker tripped to OPEN (fail-closed)', {
        consecutiveFailures: this.consecutiveFailures,
        reason,
      });
    }
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    schema: z.ZodType<T>,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const circuit = this.evaluateCircuitState();
    if (circuit === 'OPEN') {
      throw new ServiceUnavailableException({
        code: 'QUANT_AI_CIRCUIT_OPEN',
        message: 'Quant-AI service is temporarily unavailable (circuit breaker open)',
      });
    }

    const baseUrl = this.config.get('QUANT_AI_BASE_URL').replace(/\/+$/, '');
    const timeoutMs = this.config.get('QUANT_AI_TIMEOUT_MS');
    const url = `${baseUrl}${path}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Internal-Token': this.config.get('QUANT_AI_INTERNAL_TOKEN'),
          'X-Request-Id': this.reqCtx.getRequestId(),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.recordFailure(msg);
      throw new ServiceUnavailableException({
        code: 'QUANT_AI_UNREACHABLE',
        message: 'Quant-AI service request timed out or failed to connect',
      });
    }

    if (response.status >= 500) {
      this.recordFailure(`HTTP_${response.status}`);
      throw new ServiceUnavailableException({
        code: 'QUANT_AI_UPSTREAM_ERROR',
        message: `Quant-AI returned upstream status ${response.status}`,
      });
    }

    if (!response.ok) {
      throw new HttpException(
        {
          code: 'QUANT_AI_REJECTED',
          message: `Quant-AI rejected request with status ${response.status}`,
        },
        response.status === 429 ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.BAD_GATEWAY,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      this.recordFailure('INVALID_JSON');
      throw new ServiceUnavailableException({
        code: 'QUANT_AI_INVALID_RESPONSE',
        message: 'Quant-AI returned malformed JSON (fail-closed)',
      });
    }

    const parsed = schema.safeParse(rawJson);
    if (!parsed.success) {
      this.recordFailure('CONTRACT_VIOLATION');
      throw new ServiceUnavailableException({
        code: 'QUANT_AI_CONTRACT_VIOLATION',
        message: 'Quant-AI response failed contract schema validation (fail-closed)',
      });
    }

    this.recordSuccess();
    return parsed.data;
  }

  async submitOnDemandAudit(params: {
    symbol: string;
    side?: Side;
    requestedBy: string;
  }): Promise<{ jobId: string }> {
    const res = await this.requestJson('POST', '/internal/audit', auditAcceptedResponseSchema, {
      symbol: params.symbol,
      ...(params.side ? { side: params.side } : {}),
      requested_by: params.requestedBy,
    });
    return { jobId: res.job_id };
  }

  async getBacktestSummary(strategyVersion: string): Promise<BacktestSummary> {
    const encoded = encodeURIComponent(strategyVersion);
    return this.requestJson(
      'GET',
      `/internal/backtest/summary?strategy=${encoded}`,
      BacktestSummarySchema,
    );
  }

  async checkHealth(): Promise<QuantAiHealthResponse> {
    return this.requestJson('GET', '/internal/health', quantAiHealthSchema);
  }
}

@Global()
@Module({
  providers: [QuantAiClientService],
  exports: [QuantAiClientService],
})
export class QuantAiClientModule {}
