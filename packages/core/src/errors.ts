export type ErrorCode =
  | 'SCHEMA_PARSE_ERROR'
  | 'UNSUPPORTED_FORMAT'
  | 'UNKNOWN_SCHEMA'
  | 'VERSION_NOT_FOUND'
  | 'AMBIGUOUS_EVENT'
  | 'COMPATIBILITY_VIOLATION'
  | 'GOVERNANCE_VIOLATION'
  | 'IMMUTABLE_VERSION'
  | 'INVALID_STATE'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'PAYLOAD_TOO_LARGE'
  /** The registry could not be reached, or did not answer in time. */
  | 'UNAVAILABLE'
  | 'INTERNAL';

export interface ErrorOptions {
  details?: unknown;
  /** What the caller can do about it. Shown by the CLI and returned by the API. */
  hint?: string;
  cause?: unknown;
}

/** The only error type EventSchema throws deliberately. `code` is stable API; `message` is not. */
export class EventSchemaError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message: string, options: ErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'EventSchemaError';
    this.code = code;
    this.details = options.details;
    this.hint = options.hint;
  }

  static is(error: unknown, code?: ErrorCode): error is EventSchemaError {
    return error instanceof EventSchemaError && (code === undefined || error.code === code);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
