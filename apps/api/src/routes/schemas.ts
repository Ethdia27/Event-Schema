import type { CodeGenerator } from '@eventschema/codegen';
import { describeType, EventSchemaError, listFields, type UniversalSchema } from '@eventschema/core';
import type { Registry } from '@eventschema/registry';
import { z } from 'zod';
import * as c from '../contracts.js';
import { type App, defined, docs } from './shared.js';

function fieldsOf(schema: UniversalSchema): Array<z.infer<typeof c.SchemaField>> {
  return listFields(schema, 2000).map(({ path, field, node, depth }) => ({
    path,
    name: field.name,
    type: describeType(
      field.schema.kind === 'ref'
        ? { ...field.schema, nullable: false }
        : { ...field.schema, nullable: false },
    ),
    required: field.required,
    nullable: node.nullable === true,
    deprecated: field.deprecated === true || node.deprecated === true,
    description: field.description ?? field.schema.description ?? node.description ?? null,
    depth,
  }));
}

export function schemaRoutes(
  app: App,
  { registry, generator }: { registry: Registry; generator: CodeGenerator },
): void {
  const tag = 'Schemas';
  const { formats } = registry.engines;

  app.post(
    '/schemas',
    {
      schema: {
        ...docs(
          tag,
          'Register a schema or submit a new version',
          201,
          c.Submission,
          'Registers the event, or submits a new version if it exists. Sending the same content again returns the existing version with status 200.',
        ),
        body: c.RegisterBody,
      },
    },
    async ({ body, scope }, reply) => {
      const result = await scope.schemas.register(defined(body));
      return reply.status(result.created ? 201 : (200 as 201)).send(result);
    },
  );
  app.get(
    '/schemas',
    {
      schema: {
        ...docs(tag, 'Search schemas', 200, c.SchemaPage),
        querystring: c.PageQuery.extend({
          q: z
            .string()
            .max(500)
            .optional()
            .describe('Words to find in name, namespace, description, owner and tags.'),
          namespace: z.string().optional(),
          format: z.string().optional(),
          owner: z.string().optional(),
          tag: z.string().optional(),
          status: z.enum(['active', 'deprecated', 'deleted']).optional(),
        }),
      },
    },
    ({ query: { q, ...query }, scope }) => scope.schemas.list(defined({ ...query, text: q })),
  );
  app.post(
    '/schemas/propose',
    {
      schema: {
        ...docs(
          tag,
          'Predict what registering a schema would do',
          200,
          c.Proposal,
          'Runs the same checks as registration without storing anything.',
        ),
        body: c.RegisterBody,
      },
    },
    ({ body, scope }) => scope.schemas.propose(defined(body)),
  );
  app.post(
    '/schemas/inspect',
    {
      schema: { ...docs(tag, 'Parse a schema and list its fields', 200, c.Inspection), body: c.InspectBody },
    },
    async ({ body, scope }) => {
      await scope.organisation.get();
      const adapter = body.format ? formats.get(body.format) : formats.detect(body.source);
      if (!adapter) throw new EventSchemaError('INVALID_INPUT', 'The schema format could not be recognised');
      const entries = formats.listEntries(adapter.id, body.source);
      const { schema, fingerprint } = formats.parse(
        adapter.id,
        body.source,
        body.formatOptions ?? entries[0]?.options,
      );
      return {
        format: adapter.id,
        name: schema.name ?? null,
        description: schema.description ?? null,
        fingerprint,
        fields: fieldsOf(schema),
        diagnostics: schema.diagnostics,
        entries,
      };
    },
  );
  app.get(
    '/schemas/:id',
    { schema: { ...docs(tag, 'Get a schema', 200, c.Schema), params: c.Reference } },
    ({ params, scope }) => scope.schemas.get(params.id),
  );
  app.patch(
    '/schemas/:id',
    {
      schema: {
        ...docs(tag, 'Change description, ownership, tags, metadata or policy', 200, c.Schema),
        params: c.Reference,
        body: c.UpdateBody,
      },
    },
    ({ params, body, scope }) => scope.schemas.update(params.id, defined(body)),
  );
  app.delete(
    '/schemas/:id',
    {
      schema: {
        ...docs(
          tag,
          'Delete a schema',
          204,
          z.null(),
          'Refused while services depend on it. A deleted schema can be restored until it is purged.',
        ),
        params: c.Reference,
      },
    },
    async ({ params, scope }, reply) => {
      await scope.schemas.delete(params.id);
      return reply.status(204).send(null);
    },
  );
  app.post(
    '/schemas/:id/restore',
    { schema: { ...docs(tag, 'Restore a deleted schema', 200, c.Schema), params: c.IdReference } },
    ({ params, scope }) => scope.schemas.restore(params.id),
  );
  app.post(
    '/schemas/:id/purge',
    {
      schema: {
        ...docs(
          tag,
          'Permanently remove a deleted schema',
          204,
          z.null(),
          'Possible once the retention period is over. Cannot be undone.',
        ),
        params: c.IdReference,
      },
    },
    async ({ params, scope }, reply) => {
      await scope.schemas.purge(params.id);
      return reply.status(204).send(null);
    },
  );
  app.post(
    '/schemas/:id/deprecate',
    {
      schema: {
        ...docs(tag, 'Deprecate every version of a schema', 200, c.Schema),
        params: c.Reference,
        body: c.DeprecateBody.omit({ replacementVersion: true }),
      },
    },
    ({ params, body, scope }) => scope.schemas.deprecate(params.id, defined(body)),
  );

  app.get(
    '/schemas/:id/versions',
    {
      schema: {
        ...docs(tag, 'List versions, newest first', 200, c.VersionPage),
        params: c.Reference,
        querystring: c.PageQuery,
      },
    },
    ({ params, query, scope }) => scope.schemas.versions(params.id, query),
  );
  app.post(
    '/schemas/:id/versions',
    {
      schema: {
        ...docs(tag, 'Submit a new version', 201, c.Submission),
        params: c.Reference,
        body: c.SubmitBody,
      },
    },
    async ({ params, body, scope }, reply) => {
      const result = await scope.schemas.submitVersion(params.id, defined(body));
      return reply.status(result.created ? 201 : (200 as 201)).send(result);
    },
  );
  app.get(
    '/schemas/:id/versions/:version',
    {
      schema: {
        ...docs(tag, 'Get a version with its fields', 200, c.VersionDetail),
        params: c.Reference.extend({
          version: z.union([z.literal('latest'), z.coerce.number().int().min(1)]),
        }),
      },
    },
    async ({ params, scope }) => {
      const found = await scope.schemas.version(params.id, params.version);
      const { schema } = scope.schemas.parse(found.schema, found.version);
      return { ...found, fields: fieldsOf(schema), diagnostics: schema.diagnostics };
    },
  );
  app.post(
    '/schemas/:id/versions/:version/deprecate',
    {
      schema: {
        ...docs(tag, 'Deprecate a version', 200, c.Version),
        params: c.VersionReference,
        body: c.DeprecateBody,
      },
    },
    async ({ params, body, scope }) =>
      (await scope.schemas.deprecateVersion(params.id, params.version, defined(body))).version,
  );
  app.post(
    '/schemas/:id/versions/:version/restore',
    {
      schema: {
        ...docs(tag, 'Withdraw the deprecation of a version', 200, c.Version),
        params: c.VersionReference,
      },
    },
    ({ params, scope }) => scope.schemas.restoreVersion(params.id, params.version),
  );

  const compatibility = 'Compatibility';
  app.get(
    '/schemas/:id/diff',
    {
      schema: {
        ...docs(compatibility, 'Compare two versions', 200, c.Diff),
        params: c.Reference,
        querystring: z.object({ from: z.coerce.number().int().min(1), to: z.coerce.number().int().min(1) }),
      },
    },
    ({ params, query, scope }) => scope.schemas.diff(params.id, query.from, query.to),
  );
  app.post(
    '/schemas/:id/compatibility',
    {
      schema: {
        ...docs(
          compatibility,
          'Check compatibility',
          200,
          c.CompatibilityReport,
          'Checks a source, or a stored version, against the versions before it. Without either, the latest version is checked.',
        ),
        params: c.Reference,
        body: c.CompatibilityBody,
      },
    },
    ({ params, body, scope }) => scope.schemas.checkCompatibility(params.id, defined(body)),
  );
  const checkQuery = c.PageQuery.extend({
    compatible: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  });
  app.get(
    '/schemas/:id/checks',
    {
      schema: {
        ...docs(compatibility, 'List past compatibility checks of a schema', 200, c.CheckPage),
        params: c.Reference,
        querystring: checkQuery,
      },
    },
    ({ params, query, scope }) => scope.schemas.checks(params.id, defined(query)),
  );
  app.get(
    '/compatibility-checks',
    {
      schema: {
        ...docs(compatibility, 'List past compatibility checks', 200, c.CheckPage),
        querystring: checkQuery,
      },
    },
    ({ query, scope }) => scope.schemas.checks(null, defined(query)),
  );

  app.get(
    '/schemas/:id/code/:language',
    {
      schema: {
        ...docs(tag, 'Generate types', 200, c.GeneratedCode),
        params: c.Reference.extend({ language: z.string() }),
        querystring: z.object({
          version: z.coerce.number().int().min(1).optional(),
          package: z.string().max(200).optional(),
        }),
      },
    },
    async ({ params, query, scope }) => {
      const { schema, version } = await scope.schemas.version(params.id, query.version ?? 'latest');
      const result = generator.generate(
        params.language,
        {
          schema: scope.schemas.parse(schema, version).schema,
          event: schema.name,
          namespace: schema.namespace,
          version: version.version,
        },
        query.package === undefined ? {} : { package: query.package },
      );
      return { language: params.language, ...result };
    },
  );
  app.get('/formats', { schema: docs(tag, 'List schema formats', 200, c.list(c.Format)) }, async () => ({
    data: formats
      .list()
      .map(({ id, label, fileExtensions }) => ({ id, label, fileExtensions: [...fileExtensions] })),
  }));
  app.get(
    '/code-targets',
    { schema: docs(tag, 'List languages that types can be generated for', 200, c.list(c.Target)) },
    async () => ({ data: generator.targets() }),
  );

  app.get(
    '/namespaces',
    { schema: docs(tag, 'List namespaces', 200, c.list(c.Namespace.extend({ schemas: z.int() }))) },
    async ({ scope }) => ({ data: await scope.schemas.namespaces() }),
  );
  app.put(
    '/namespaces/:name',
    {
      schema: {
        ...docs(tag, 'Create or change a namespace', 200, c.Namespace),
        params: c.NameReference,
        body: c.NamespaceBody,
      },
    },
    ({ params, body, scope }) => scope.schemas.saveNamespace(params.name, defined(body)),
  );
  app.get('/projects', { schema: docs(tag, 'List projects', 200, c.list(c.Project)) }, async ({ scope }) => ({
    data: await scope.organisation.projects(),
  }));
  app.post(
    '/projects',
    {
      schema: {
        ...docs(tag, 'Create a project', 201, c.Project),
        body: z.object({
          slug: z.string(),
          name: z.string().min(1).max(200),
          description: z.string().max(10_000).optional(),
        }),
      },
    },
    async ({ body, scope }, reply) =>
      reply.status(201).send(await scope.organisation.createProject(defined(body))),
  );
}
