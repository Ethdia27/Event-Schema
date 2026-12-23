import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { CodeGenerator } from '@eventschema/codegen';
import { deepEqual, EventSchemaError, type JsonValue } from '@eventschema/core';
import type { Registry } from '@eventschema/registry';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import type { ZodType } from 'zod';
import { errorBody, registerErrorHandling } from './errors.js';
import { organisationRoutes } from './routes/organisation.js';
import { schemaRoutes } from './routes/schemas.js';
import { serviceRoutes } from './routes/services.js';
import type { App } from './routes/shared.js';
import { validationRoutes } from './routes/validation.js';
import { registerSecurity } from './security.js';
import { ValidationService } from './validation-service.js';

export const VERSION = '0.1.0';

export interface AppOptions {
  registry: Registry;
  logger?: FastifyServerOptions['logger'];
  generator?: CodeGenerator;
  redis?: Redis | undefined;
  requestsPerMinute?: number;
  failuresPerMinute?: number;
  bodyLimit?: number;
  trustedProxies?: number;
  corsOrigins?: string[];
  /** Folder with the built dashboard, served at `/`. */
  dashboardDir?: string | undefined;
  /** How often validation counts are written to the store. */
  flushIntervalMs?: number;
  /** Compares every response with its documented schema. For tests. */
  checkResponses?: boolean;
}

/** Builds the HTTP application without listening, so that tests can call it directly. */
export async function buildApp(options: AppOptions): Promise<App> {
  const { registry } = options;
  const app: App = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimit ?? 2_097_152,
    trustProxy: options.trustedProxies
      ? (_address: string, hop: number) => hop < options.trustedProxies!
      : false,
    // Ids from clients are kept if harmless, so that a request can be followed across systems.
    genReqId: (request) => {
      const given = request.headers['x-request-id'];
      return typeof given === 'string' && /^[\w.-]{1,100}$/.test(given) ? given : randomUUID();
    },
    routerOptions: { maxParamLength: 400 },
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(({ schema }) =>
    options.checkResponses ? checkedSerializer(schema as unknown as ZodType) : JSON.stringify,
  );
  registerErrorHandling(app);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        scriptSrc: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
  });
  if (options.corsOrigins?.length)
    await app.register(cors, {
      origin: options.corsOrigins,
      exposedHeaders: ['x-request-id', 'retry-after'],
      maxAge: 600,
    });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'EventSchema API',
        version: VERSION,
        license: { name: 'MIT', identifier: 'MIT' },
        description:
          'Registry and governance for event schemas. Authenticate with `Authorization: Bearer <API key>`.',
      },
      servers: [{ url: '/' }],
      components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } } },
      security: [{ apiKey: [] }],
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Large bodies are handed to the handler as a stream instead of being collected in memory.
  app.addContentTypeParser('application/x-ndjson', (_request, payload, done) => done(null, payload));

  let isClosing = false;
  app.addHook('preClose', async () => {
    isClosing = true;
    // Kept-alive connections would hold up the shutdown until they time out, so each is closed once it is idle.
    const sweep = setInterval(() => app.server.closeIdleConnections(), 100);
    app.server.once('close', () => clearInterval(sweep));
    sweep.unref();
  });
  app.addHook('onSend', async (_request, reply) => {
    if (isClosing) reply.header('connection', 'close');
  });
  app.get('/healthz', { schema: { hide: true }, logLevel: 'warn' }, async () => ({
    status: 'ok',
    version: VERSION,
  }));
  app.get('/readyz', { schema: { hide: true }, logLevel: 'warn' }, async (request, reply) => {
    if (isClosing) return reply.status(503).send({ status: 'closing' });
    try {
      await registry.engines.store.ping();
      return { status: 'ready' };
    } catch (error) {
      request.log.error({ err: error }, 'the database cannot be reached');
      return reply.status(503).send({ status: 'database unavailable' });
    }
  });

  const validation = new ValidationService(registry, app.log);
  const timer = setInterval(() => void validation.flush(), options.flushIntervalMs ?? 10_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await validation.flush();
  });

  await app.register(
    async (v1) => {
      await registerSecurity(v1, {
        registry,
        redis: options.redis,
        requestsPerMinute: options.requestsPerMinute ?? 1200,
        failuresPerMinute: options.failuresPerMinute ?? 30,
      });
      const routes = v1 as unknown as App;
      schemaRoutes(routes, { registry, generator: options.generator ?? new CodeGenerator() });
      serviceRoutes(routes);
      validationRoutes(routes, { validation });
      organisationRoutes(routes);
    },
    { prefix: '/v1' },
  );
  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  const { dashboardDir } = options;
  if (dashboardDir !== undefined) {
    if (!existsSync(join(dashboardDir, 'index.html')))
      throw new Error(`There is no dashboard in ${dashboardDir}. Build it, or leave DASHBOARD_DIR empty.`);
    const root = resolve(dashboardDir);
    await app.register(fastifyStatic, {
      root,
      wildcard: false,
      // The build compresses its files once, instead of the server on every request.
      preCompressed: true,
      cacheControl: false,
      setHeaders: (response, path) =>
        // Files in this folder carry a hash of their content in their name.
        response.header(
          'cache-control',
          path.startsWith(join(root, 'assets', sep)) ? 'public, max-age=31536000, immutable' : 'no-cache',
        ),
    });
  }
  app.setNotFoundHandler((request, reply) => {
    // The dashboard handles its own addresses in the browser.
    const isPage =
      request.method === 'GET' &&
      request.headers.accept?.includes('text/html') &&
      !/^\/(v1|assets)\//.test(request.url);
    if (dashboardDir !== undefined && isPage) return reply.sendFile('index.html');
    const error = new EventSchemaError(
      'NOT_FOUND',
      `There is no ${request.method} ${request.url.split('?')[0]}`,
    );
    return reply.status(404).send(errorBody(error, request.id));
  });
  return app;
}

function checkedSerializer(schema: ZodType): (data: unknown) => string {
  return (data) => {
    const text = JSON.stringify(data);
    const value = JSON.parse(text) as JsonValue;
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new Error(`The response does not match its schema: ${parsed.error.message}`);
    if (!deepEqual(parsed.data as JsonValue, value))
      throw new Error('The response has properties that its schema does not mention');
    return text;
  };
}
