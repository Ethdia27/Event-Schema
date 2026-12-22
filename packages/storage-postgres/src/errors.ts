import { EventSchemaError } from '@eventschema/core';

interface DatabaseError {
  code?: string;
  constraint?: string;
  detail?: string;
  message: string;
}

/** Drizzle wraps driver errors; the original one carries the SQLSTATE. */
export function databaseError(error: unknown): DatabaseError | null {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as DatabaseError;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return current as DatabaseError;
  }
  return null;
}

/** Deadlocks and serialisation failures succeed when tried again. */
export const isRetryable = (error: unknown): boolean =>
  ['40P01', '40001'].includes(databaseError(error)?.code ?? '');

/** Translates what the database refuses into the errors that every store raises. */
export function translate(error: unknown): unknown {
  const cause = databaseError(error);
  switch (cause?.code) {
    case '23505':
      return new EventSchemaError('CONFLICT', 'A record with the same key already exists', {
        details: { constraint: cause.constraint ?? null },
      });
    case '23503':
      return new EventSchemaError(
        'CONFLICT',
        'The record is still in use, or refers to one that does not exist',
        {
          details: { constraint: cause.constraint ?? null },
        },
      );
    case 'ES001':
      return new EventSchemaError('IMMUTABLE_VERSION', cause.message, {
        hint: 'Submit a new version instead.',
      });
    // Text and JSON columns cannot hold U+0000.
    case '22021':
    case '22P05':
      return new EventSchemaError(
        'INVALID_INPUT',
        'The input contains a NUL character, which cannot be stored',
      );
    default:
      return error;
  }
}
