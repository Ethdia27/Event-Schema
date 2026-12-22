import { parseEventRef } from '@eventschema/core';
import type { GraphEvent, ViewQuery } from '@eventschema/graph';
import { z } from 'zod';
import * as c from '../contracts.js';
import { type App, defined, docs } from './shared.js';

export function serviceRoutes(app: App): void {
  // --- events ---------------------------------------------------------------------------------------------
  const events = 'Events';
  app.get(
    '/events',
    {
      schema: {
        ...docs(
          events,
          'List events',
          200,
          c.EventPage,
          'Includes events that services mention but nobody has registered a schema for.',
        ),
        querystring: c.PageQuery.extend({ namespace: z.string().optional() }),
      },
    },
    ({ query, scope }) => scope.schemas.events(defined(query)),
  );
  app.get(
    '/events/:name',
    {
      schema: {
        ...docs(events, 'Get an event with its versions, producers and consumers', 200, c.EventDetail),
        params: c.EventReference,
      },
    },
    async ({ params, scope }) => {
      const dependencies = await scope.services.dependencies({ event: params.name });
      const known = dependencies[0];
      // An event without a schema still exists if a service produces or consumes it.
      const schema = await scope.schemas.get(params.name).catch((error: unknown) => {
        if (known) return null;
        throw error;
      });
      const versions = schema ? (await scope.schemas.versions(schema.id, { limit: 200 })).data : [];
      return {
        namespace: schema?.namespace ?? known!.namespace,
        name: schema?.name ?? known!.event,
        schema,
        versions: versions.map(({ source: _source, ...version }) => version),
        producers: dependencies.filter((d) => d.role === 'producer'),
        consumers: dependencies.filter((d) => d.role === 'consumer'),
      };
    },
  );
  for (const role of ['producer', 'consumer'] as const) {
    app.get(
      `/events/:name/${role}s`,
      {
        schema: {
          ...docs(events, `List ${role}s of an event, with the evidence`, 200, c.DependencyList),
          params: c.EventReference,
          querystring: c.EvidenceQuery,
        },
      },
      async ({ params, query, scope }) => ({
        data: await scope.services.dependencies(defined({ ...query, event: params.name, role })),
      }),
    );
  }
  app.post(
    '/events/:name/impact-analysis',
    {
      schema: {
        ...docs(
          events,
          'Analyse what a version would mean for services',
          200,
          c.ImpactReport,
          'Analyses a stored version, or a source that has not been submitted. The report covers structure only: it cannot tell how a service behaves.',
        ),
        params: c.EventReference,
        body: c.ImpactBody,
      },
    },
    ({ params, body, scope }) => scope.services.impact(params.name, defined(body)),
  );

  // --- services -------------------------------------------------------------------------------------------
  const services = 'Services';
  app.get(
    '/services',
    {
      schema: {
        ...docs(services, 'List services', 200, c.ServicePage),
        querystring: c.PageQuery.extend({ application: z.string().optional() }),
      },
    },
    ({ query, scope }) => scope.services.list(defined(query)),
  );
  app.post(
    '/services',
    { schema: { ...docs(services, 'Register or change a service', 201, c.Service), body: c.ServiceBody } },
    async ({ body, scope }, reply) => {
      const { service, created } = await scope.services.save(defined(body));
      return reply.status(created ? 201 : (200 as 201)).send(service);
    },
  );
  app.get(
    '/services/:id',
    { schema: { ...docs(services, 'Get a service', 200, c.Service), params: c.IdReference } },
    ({ params, scope }) => scope.services.get(params.id),
  );
  app.delete(
    '/services/:id',
    { schema: { ...docs(services, 'Remove a service', 204, z.null()), params: c.IdReference } },
    async ({ params, scope }, reply) => {
      await scope.services.delete(params.id);
      return reply.status(204).send(null);
    },
  );
  app.get(
    '/services/:id/dependencies',
    {
      schema: {
        ...docs(services, 'List what a service produces and consumes', 200, c.DependencyList),
        params: c.IdReference,
        querystring: c.EvidenceQuery,
      },
    },
    async ({ params, query, scope }) => ({
      data: await scope.services.dependencies(defined({ ...query, service: params.id })),
    }),
  );
  app.post(
    '/services/:id/dependencies',
    {
      schema: {
        ...docs(services, 'Declare what a service produces and consumes', 200, c.list(c.Declaration)),
        params: c.IdReference,
        body: c.DeclarationBody,
      },
    },
    async ({ params, body, scope }) => ({
      data: await scope.services.declare(
        params.id,
        body.environment,
        body.dependencies.map((d) => defined(d)),
        { replace: body.replace === true },
      ),
    }),
  );
  app.delete(
    '/services/:id/dependencies',
    {
      schema: {
        ...docs(services, 'Withdraw a declaration', 204, z.null()),
        params: c.IdReference,
        querystring: z.object({ environment: z.string(), event: z.string(), role: c.DependencyRole }),
      },
    },
    async ({ params, query, scope }, reply) => {
      await scope.services.withdraw(params.id, query.environment, query);
      return reply.status(204).send(null);
    },
  );
  app.get(
    '/environments',
    { schema: docs(services, 'List environments', 200, c.list(c.Environment)) },
    async ({ scope }) => ({ data: await scope.services.environments() }),
  );
  app.put(
    '/environments/:name',
    {
      schema: {
        ...docs(services, 'Create or change an environment', 200, c.Environment),
        params: c.NameReference,
        body: c.EnvironmentBody,
      },
    },
    ({ params, body, scope }) => scope.services.saveEnvironment(params.name, body.kind),
  );
  app.post(
    '/usage',
    {
      schema: {
        ...docs(
          services,
          'Report observed usage',
          200,
          c.UsageReceipt,
          'Counts of messages that a service really produced or consumed. Send counts only, never payloads.',
        ),
        body: c.UsageBody,
      },
    },
    ({ body, scope }) =>
      scope.services.reportUsage({ ...defined(body), items: body.items.map((item) => defined(item)) }),
  );
  app.get(
    '/usage',
    {
      schema: {
        ...docs(services, 'Hourly usage history', 200, c.UsageHistory),
        querystring: z.object({
          event: z.string().optional(),
          service: z.string().optional(),
          since: z.iso.datetime().optional(),
        }),
      },
    },
    async ({ query, scope }) => ({ data: await scope.services.usageHistory(defined(query)) }),
  );

  // --- graph ----------------------------------------------------------------------------------------------
  const graphTag = 'Graph';
  app.get(
    '/graph',
    {
      schema: { ...docs(graphTag, 'Get the dependency graph', 200, c.GraphView), querystring: c.GraphQuery },
    },
    async ({ query, scope }) => {
      const { include, ...rest } = query;
      const types = (include ?? '')
        .split(',')
        .filter((t): t is 'application' | 'version' | 'environment' =>
          ['application', 'version', 'environment'].includes(t),
        );
      const view: ViewQuery = { ...defined(rest), ...(types.length > 0 ? { include: types } : {}) };
      return (await scope.services.graph()).view(view);
    },
  );
  app.get(
    '/graph/insights',
    {
      schema: {
        ...docs(graphTag, 'Find gaps and risks in the architecture', 200, c.GraphInsights),
        querystring: c.EvidenceQuery,
      },
    },
    async ({ query, scope }) => {
      const filter = defined(query);
      const graph = await scope.services.graph();
      const capped = <T, R>(items: readonly T[], map: (item: T) => R) => ({
        total: items.length,
        data: items.slice(0, 200).map(map),
      });
      const name = ({ namespace, name: event }: GraphEvent) => ({ namespace, name: event });
      const unregistered = [...new Set(graph.unregisteredEvents().map((d) => `${d.namespace}/${d.event}`))];
      return {
        eventsWithoutConsumers: capped(graph.eventsWithoutConsumers(filter), name),
        eventsWithoutProducers: capped(graph.eventsWithoutProducers(filter), name),
        unregisteredEvents: capped(unregistered, (key) => ({
          namespace: parseEventRef(key).namespace!,
          name: parseEventRef(key).name,
        })),
        outdatedServices: capped(
          graph.lagging(filter),
          ({ dependency: d, usedVersion, currentVersion, versionsBehind }) => ({
            service: d.service.name,
            event: `${d.namespace}/${d.event}`,
            role: d.role,
            environment: d.environment,
            usedVersion,
            currentVersion,
            versionsBehind,
          }),
        ),
        deprecatedUsage: capped(graph.usingDeprecated(filter), ({ dependency: d, versions }) => ({
          service: d.service.name,
          event: `${d.namespace}/${d.event}`,
          role: d.role,
          environment: d.environment,
          versions,
        })),
        cycles: capped(graph.cycles(filter), (cycle) => cycle),
      };
    },
  );
}
