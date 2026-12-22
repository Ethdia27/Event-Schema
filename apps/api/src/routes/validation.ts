import { Readable } from 'node:stream';
import { EventSchemaError, isPlainObject } from '@eventschema/core';
import { readNdjson, type SchemaRef, validateMetadata } from '@eventschema/validation';
import { z } from 'zod';
import * as c from '../contracts.js';
import type { ValidationService } from '../validation-service.js';
import { type App, defined, docs } from './shared.js';

export function validationRoutes(app: App, { validation }: { validation: ValidationService }): void {
  const tag = 'Validation';
  app.post(
    '/schemas/:id/validate',
    {
      schema: {
        ...docs(
          tag,
          'Validate a payload',
          200,
          c.SingleResult,
          'Answers with status 200 whether or not the payload is valid; see `outcome`.',
        ),
        params: c.Reference,
        body: c.ValidateBody,
      },
    },
    async ({ params, body, scope }) => {
      const reference: SchemaRef = params.id.startsWith('sch_') ? { id: params.id } : { event: params.id };
      const result = await validation
        .for(scope)
        .validate(
          defined({ ...reference, version: body.version }),
          body.payload,
          defined(body.settings ?? {}),
        );
      if (!body.metadata) return result;
      const { values, ...requirements } = body.metadata;
      const metadataErrors = validateMetadata(
        { ...defined(values), attributes: values.attributes },
        defined(requirements),
      );
      return { ...result, metadataErrors };
    },
  );
  app.post(
    '/validate',
    { schema: { ...docs(tag, 'Validate a batch of payloads', 200, c.BatchResult), body: c.BatchBody } },
    ({ body, scope }) =>
      validation.for(scope).validateBatch(
        body.items.map(({ event, version, payload }) => ({ schema: defined({ event, version }), payload })),
        defined(body.settings ?? {}),
      ),
  );
  app.post(
    '/validate/stream',
    {
      schema: {
        tags: [tag],
        summary: 'Validate a stream of payloads',
        consumes: ['application/x-ndjson'],
        produces: ['application/x-ndjson'],
        description:
          'Reads newline-delimited JSON and answers with one result per line while it reads. The last line holds a summary.',
        querystring: c.StreamQuery.extend({ include: z.enum(['all', 'invalid']).default('all') }),
      },
    },
    async (request, reply) => {
      const { scope, body, query } = request;
      if (!(body instanceof Readable)) {
        throw new EventSchemaError('INVALID_INPUT', 'Send the payloads as newline-delimited JSON', {
          hint: 'Use the content type application/x-ndjson.',
        });
      }
      const validator = validation.for(scope);
      const settings = defined({ strictness: query.strictness });
      async function* results(input: Readable): AsyncGenerator<string> {
        let [total, valid, lines] = [0, 0, 0];
        for await (const entry of readNdjson(input)) {
          total++;
          let output: object;
          if ('error' in entry)
            output = { line: entry.line, valid: false, outcome: 'invalid_payload', message: entry.error };
          else {
            const { value } = entry;
            const envelope = query.event
              ? { event: query.event, version: query.version, payload: value }
              : isPlainObject(value)
                ? value
                : {};
            const { event, version, payload } = envelope as {
              event?: unknown;
              version?: unknown;
              payload?: unknown;
            };
            if (typeof event !== 'string' || (version !== undefined && typeof version !== 'number')) {
              output = {
                line: entry.line,
                valid: false,
                outcome: 'unknown_schema',
                message: 'The line does not name an event.',
              };
            } else {
              const result = await validator.validate(defined({ event, version }), payload, settings);
              if (result.valid) valid++;
              output = { line: entry.line, event, ...result };
              if (result.valid && query.include === 'invalid') continue;
            }
          }
          yield `${JSON.stringify(output)}\n`;
          // Validation does no waiting of its own, so other requests get their turn here.
          if (++lines % 200 === 0) await new Promise(setImmediate);
        }
        yield `${JSON.stringify({ summary: { total, valid, invalid: total - valid } })}\n`;
      }
      return reply.type('application/x-ndjson').send(Readable.from(results(body)));
    },
  );
  app.post(
    '/validation-reports',
    {
      schema: {
        ...docs(
          tag,
          'Report validation counts from clients',
          204,
          z.null(),
          'Counts of validations that ran inside services. Never send payloads.',
        ),
        body: c.ValidationReportBody,
      },
    },
    async ({ body, scope }, reply) => {
      await scope.organisation.recordValidations(body.items.map((item) => defined(item)));
      return reply.status(204).send(null);
    },
  );
  app.get(
    '/validation-history',
    {
      schema: {
        ...docs(tag, 'Hourly validation counts. Long histories are refused', 200, c.ValidationHistory),
        querystring: c.ValidationHistoryQuery,
      },
    },
    async ({ query, scope }) => {
      await validation.flush();
      return { data: await scope.organisation.validationHistory(defined(query)) };
    },
  );
  app.get(
    '/validation-history/daily',
    {
      schema: {
        ...docs(tag, 'Validations per day and outcome', 200, c.ValidationByDay),
        querystring: c.ValidationHistoryQuery,
      },
    },
    async ({ query, scope }) => {
      await validation.flush();
      return { data: await scope.organisation.validationByDay(defined(query)) };
    },
  );
}
