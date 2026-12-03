import { ApiError, type ErrorDetail } from '../core/errors.ts';

export function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

export function requireString(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number; pattern?: RegExp; patternMsg?: string } = {}
): string {
  const val = obj[field];
  if (typeof val !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', `Field '${field}' must be a string`, [
      { field, message: 'Expected string' }
    ]);
  }
  const trimmed = val.trim();
  const min = opts.min ?? 1;
  const max = opts.max ?? 5000;
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Field '${field}' length must be between ${min} and ${max}`, [
      { field, message: `Length must be ${min}..${max}` }
    ]);
  }
  if (opts.pattern && !opts.pattern.test(trimmed)) {
    throw new ApiError(400, 'VALIDATION_ERROR', opts.patternMsg ?? `Field '${field}' format is invalid`, [
      { field, message: opts.patternMsg ?? 'Invalid format' }
    ]);
  }
  return trimmed;
}

export function optionalString(obj: Record<string, unknown>, field: string, max = 5000): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', `Field '${field}' must be a string`, [
      { field, message: 'Expected string' }
    ]);
  }
  const trimmed = val.trim();
  if (trimmed.length > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Field '${field}' exceeds max length ${max}`, [
      { field, message: `Max length ${max}` }
    ]);
  }
  return trimmed;
}

export function optionalEnum<T extends string>(
  obj: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
  fallback?: T
): T | undefined {
  const val = obj[field];
  if (val === undefined || val === null) return fallback;
  if (typeof val !== 'string' || !allowed.includes(val as T)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Field '${field}' must be one of: ${allowed.join(', ')}`, [
      { field, message: `Allowed values: ${allowed.join(', ')}` }
    ]);
  }
  return val as T;
}

export function validateEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(normalized) || normalized.length > 254) {
    const details: ErrorDetail[] = [{ field: 'email', message: 'Valid email address is required' }];
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid email address', details);
  }
  return normalized;
}
