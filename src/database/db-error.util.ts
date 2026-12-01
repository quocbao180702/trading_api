/**
 * Walks nested Drizzle / pg / PGlite error causes to detect PostgreSQL constraint codes.
 */
export function getPgErrorCode(error: unknown): string | undefined {
  let current = error as { code?: string; cause?: unknown } | undefined;
  while (current && typeof current === 'object') {
    if (typeof current.code === 'string' && current.code.length > 0) {
      return current.code;
    }
    current = current.cause as { code?: string; cause?: unknown } | undefined;
  }
  return undefined;
}

export function isUniqueViolation(error: unknown): boolean {
  return getPgErrorCode(error) === '23505';
}

export function isForeignKeyViolation(error: unknown): boolean {
  return getPgErrorCode(error) === '23503';
}
