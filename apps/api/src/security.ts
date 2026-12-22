import { createHash } from 'node:crypto';
import { EventSchemaError } from '@eventschema/core';
import type { Registry, RequestContext, ScopedRegistry } from '@eventschema/registry';
import { LruCache } from '@eventschema/validation';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';

declare module 'fastify' {
  interface FastifyRequest {
    /** The registry as this caller may use it. Only set on routes below /v1. */
    scope: ScopedRegistry;
  }
}

export interface SecurityOptions {
  registry: Registry;
  requestsPerMinute: number;
  failuresPerMinute: number;
  /** Shares the counters between several API processes. */
  redis?: Redis | undefined;
}

const MINUTE = 60_000;

/** Authenticates every request in the scope it is called on, and limits how many each caller can make. */
export async function registerSecurity(app: FastifyInstance, options: SecurityOptions): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    // A failing Redis must not take the API down with it.
    ...(options.redis ? { redis: options.redis, skipOnError: true, nameSpace: 'eventschema-limit:' } : {}),
  });
  const perKey = app.createRateLimit({
    max: options.requestsPerMinute,
    timeWindow: MINUTE,
    keyGenerator: (request) => `key:${request.scope.context.actor.id}`,
  });
  const failures = app.createRateLimit({
    max: options.failuresPerMinute,
    timeWindow: MINUTE,
    keyGenerator: (request) => `auth:${request.ip}`,
  });

  app.decorateRequest('scope', null as unknown as ScopedRegistry);
  // Keys that worked recently. Someone else's failures from the same address must not lock them out.
  const trusted = new LruCache<string, true>(10_000);
  app.addHook('onRequest', async (request, reply) => {
    const secret = credentials(request);
    const hash = createHash('sha256').update(secret).digest('base64');
    if (!trusted.get(hash)) {
      const blocked = await failures(request, { increment: false });
      if (!blocked.isAllowed && blocked.isExceeded) throw limited(blocked.ttlInSeconds);
    }
    let context: RequestContext;
    try {
      context = await options.registry.authenticate(secret, request.id);
      trusted.set(hash, true);
    } catch (error) {
      if (EventSchemaError.is(error, 'UNAUTHENTICATED')) await failures(request);
      throw error;
    }
    request.scope = options.registry.for(context);
    const usage = await perKey(request);
    if (usage.isAllowed) return;
    reply
      .header('x-ratelimit-limit', usage.max)
      .header('x-ratelimit-remaining', usage.remaining)
      .header('x-ratelimit-reset', usage.ttlInSeconds);
    if (usage.isExceeded) {
      reply.header('retry-after', usage.ttlInSeconds);
      throw limited(usage.ttlInSeconds);
    }
  });
}

const limited = (seconds: number): EventSchemaError =>
  new EventSchemaError('RATE_LIMITED', 'Too many requests', {
    details: { retryAfterSeconds: seconds },
    hint: `Try again in ${seconds} seconds.`,
  });

function credentials(request: FastifyRequest): string {
  const { authorization } = request.headers;
  const bearer = /^Bearer ([\x21-\x7e]{1,200})$/i.exec(authorization ?? '')?.[1];
  if (bearer) return bearer;
  throw new EventSchemaError(
    'UNAUTHENTICATED',
    authorization ? 'The Authorization header is not valid' : 'An API key is required',
    {
      hint: 'Send the header "Authorization: Bearer <API key>".',
    },
  );
}
