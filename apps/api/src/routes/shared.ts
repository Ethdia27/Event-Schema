import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyBaseLogger, FastifyInstance, RawServerDefault } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { ZodType } from 'zod';
import * as c from '../contracts.js';

export type App = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** Documentation shared by all routes: a tag, a summary, the success response and the error shape. */
export function docs<S extends number, T extends ZodType>(
  tag: string,
  summary: string,
  status: S,
  response: T,
  description?: string,
) {
  return {
    tags: [tag],
    summary,
    ...(description ? { description } : {}),
    response: { [status]: response, '4xx': c.ErrorResponse, '5xx': c.ErrorResponse } as { [K in S]: T } & {
      '4xx': typeof c.ErrorResponse;
    },
  };
}

/** Drops keys whose value is undefined, which the domain layer treats as "not given" by absence. */
export type Defined<T> = { [K in keyof T]: Exclude<T[K], undefined> };
export function defined<T extends object>(value: T): Defined<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Defined<T>;
}
