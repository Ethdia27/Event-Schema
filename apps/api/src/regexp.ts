import type { RegExpFactory } from '@eventschema/core';
import { EventSchemaError, errorMessage } from '@eventschema/core';
import { RE2JS } from 're2js';

const MAX_CACHED = 1000;
const cache = new Map<string, RE2JS>();

/**
 * Runs patterns from schemas and policies in linear time. JavaScript's own engine can be kept busy for
 * minutes by a pattern written for the purpose, which would stall every organisation on this server.
 */
export const linearRegExp: RegExpFactory = (pattern) => {
  let compiled = cache.get(pattern);
  if (!compiled) {
    try {
      compiled = RE2JS.compile(RE2JS.translateRegExp(pattern));
    } catch (error) {
      throw new EventSchemaError(
        'INVALID_INPUT',
        `The pattern ${JSON.stringify(pattern)} is not supported: ${errorMessage(error)}`,
        {
          hint: 'Backreferences and look-around are not available on a shared server.',
        },
      );
    }
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
    cache.set(pattern, compiled);
  }
  return { test: (input) => compiled.test(input) };
};
