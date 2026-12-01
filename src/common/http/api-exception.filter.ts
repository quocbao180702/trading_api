import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { isUniqueViolation } from '../../database/db-error.util.js';
import type { AuthenticatedRequest } from '../decorators/auth.decorators.js';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<AuthenticatedRequest & Request>();

    if (res.headersSent) {
      return;
    }

    const requestId = req.requestId ?? (res.getHeader('X-Request-Id') as string | undefined) ?? 'unknown';
    const timestamp = new Date().toISOString();

    if (isUniqueViolation(exception)) {
      res.status(HttpStatus.CONFLICT).json({
        success: false,
        error: {
          code: 'CONFLICT',
          message: 'Resource already exists or violates a uniqueness constraint',
          requestId,
          timestamp,
        },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const rawResponse = exception.getResponse();

      let code = HttpStatus[status] ?? 'HTTP_ERROR';
      let message = exception.message;
      let details: unknown;

      if (typeof rawResponse === 'string') {
        message = rawResponse;
      } else if (rawResponse && typeof rawResponse === 'object') {
        const obj = rawResponse as Record<string, unknown>;
        if (typeof obj.code === 'string') {
          code = obj.code;
        } else if (typeof obj.error === 'string') {
          code = obj.error.toUpperCase().replace(/\s+/g, '_');
        }
        if (Array.isArray(obj.message)) {
          message = obj.message.join('; ');
          details = obj.message;
        } else if (typeof obj.message === 'string') {
          message = obj.message;
        }
        if (obj.errors !== undefined) {
          details = obj.errors;
        } else if (obj.details !== undefined) {
          details = obj.details;
        }
      }

      res.status(status).json({
        success: false,
        error: {
          code,
          message,
          ...(details !== undefined ? { details } : {}),
          requestId,
          timestamp,
        },
      });
      return;
    }

    const errMessage = exception instanceof Error ? exception.message : String(exception);
    this.logger.error('Unhandled server exception', {
      requestId,
      path: req.originalUrl ?? req.url,
      method: req.method,
      error: errMessage,
    });

    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
        requestId,
        timestamp,
      },
    });
  }
}
