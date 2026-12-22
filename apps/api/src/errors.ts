import { type ErrorCode, EventSchemaError } from '@eventschema/core';
import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

export const STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  UNKNOWN_SCHEMA: 404,
  VERSION_NOT_FOUND: 404,
  NOT_FOUND: 404,
  AMBIGUOUS_EVENT: 409,
  COMPATIBILITY_VIOLATION: 409,
  IMMUTABLE_VERSION: 409,
  INVALID_STATE: 409,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  SCHEMA_PARSE_ERROR: 422,
  UNSUPPORTED_FORMAT: 422,
  GOVERNANCE_VIOLATION: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
};

/** Every error leaves the API in the same shape, whoever raised it. */
export function toEventSchemaError(error: FastifyError | Error): EventSchemaError {
  if (error instanceof EventSchemaError) return error;
  if (hasZodFastifySchemaValidationErrors(error)) {
    const problems = error.validation.map((v) => ({
      path: v.instancePath.replace(/^\//, '').replaceAll('/', '.'),
      message: v.message ?? 'is not valid',
    }));
    const text = problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message)).join('; ');
    return new EventSchemaError(
      'INVALID_INPUT',
      `The ${error.validationContext ?? 'request'} is not valid. ${text}`,
      { details: { problems } },
    );
  }
  const { statusCode = 500, code } = error as FastifyError;
  if (code === 'FST_ERR_CTP_BODY_TOO_LARGE')
    return new EventSchemaError('PAYLOAD_TOO_LARGE', 'The request body is too large');
  if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
    return new EventSchemaError('INVALID_INPUT', 'The content type is not supported', {
      hint: 'Send application/json.',
    });
  if (statusCode >= 400 && statusCode < 500) return new EventSchemaError('INVALID_INPUT', error.message);
  // The cause goes to the log. Clients learn only that something failed.
  return new EventSchemaError('INTERNAL', 'Something went wrong on the server', { cause: error });
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((raw: FastifyError, request, reply) => {
    const error = toEventSchemaError(raw);
    const status = STATUS[error.code];
    if (status >= 500) request.log.error({ err: raw }, 'request failed');
    if (error.code === 'UNAUTHENTICATED') reply.header('www-authenticate', 'Bearer');
    return reply.status(status).type('application/json').send(errorBody(error, request.id));
  });
}

export function errorBody(error: EventSchemaError, requestId: string) {
  return {
    error: {
      code: error.code,
      message: error.message,
      details: error.details ?? null,
      hint: error.hint ?? null,
      requestId,
    },
  };
}
