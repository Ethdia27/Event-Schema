import { ROLE_PERMISSIONS } from '@eventschema/registry';
import { z } from 'zod';
import * as c from '../contracts.js';
import { type App, defined, docs } from './shared.js';

export function organisationRoutes(app: App): void {
  const governance = 'Governance';
  app.get(
    '/policies',
    { schema: docs(governance, 'List governance policies', 200, c.list(c.GovernancePolicy)) },
    async ({ scope }) => ({ data: await scope.organisation.policies() }),
  );
  app.get(
    '/policy-types',
    { schema: docs(governance, 'List kinds of policies', 200, c.list(c.PolicyType)) },
    async ({ scope }) => ({
      data: scope.organisation.policyTypes().map((type) => ({ ...type, stages: [...type.stages] })),
    }),
  );
  app.put(
    '/policies/:name',
    {
      schema: {
        ...docs(governance, 'Create or replace a policy', 200, c.GovernancePolicy),
        params: c.NameReference,
        body: c.GovernancePolicyBody,
      },
    },
    ({ params, body, scope }) => scope.organisation.savePolicy({ ...defined(body), name: params.name }),
  );
  app.delete(
    '/policies/:name',
    { schema: { ...docs(governance, 'Delete a policy', 204, z.null()), params: c.NameReference } },
    async ({ params, scope }, reply) => {
      await scope.organisation.deletePolicy(params.name);
      return reply.status(204).send(null);
    },
  );
  app.get(
    '/approvals',
    {
      schema: {
        ...docs(governance, 'List approval requests', 200, c.ApprovalPage),
        querystring: c.PageQuery.extend({ state: z.enum(['pending', 'approved', 'rejected']).optional() }),
      },
    },
    ({ query, scope }) => scope.schemas.approvals(defined(query)),
  );
  for (const decision of ['approve', 'reject'] as const) {
    app.post(
      `/approvals/:id/${decision}`,
      {
        schema: {
          ...docs(governance, `${decision === 'approve' ? 'Approve' : 'Reject'} a version`, 200, c.Version),
          params: c.IdReference,
          body: c.DecisionBody,
        },
      },
      ({ params, body, scope }) => scope.schemas.decide(params.id, decision, body?.comment),
    );
  }

  const organisation = 'Organisation';
  app.get(
    '/me',
    { schema: docs(organisation, 'Get the organisation and rights of this key', 200, c.Me) },
    async ({ scope }) => ({
      organisation: await scope.organisation.get(),
      role: scope.context.role,
      permissions: [...ROLE_PERMISSIONS[scope.context.role]],
      actor: scope.context.actor,
    }),
  );
  app.get(
    '/organisation',
    { schema: docs(organisation, 'Get the organisation', 200, c.Organisation) },
    ({ scope }) => scope.organisation.get(),
  );
  app.patch(
    '/organisation',
    {
      schema: {
        ...docs(organisation, 'Change name and settings', 200, c.Organisation),
        body: c.OrganisationBody,
      },
    },
    ({ body, scope }) => scope.organisation.updateSettings(defined(body)),
  );
  app.get(
    '/overview',
    {
      schema: {
        ...docs(organisation, 'Get key figures', 200, c.Overview),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(365).optional() }),
      },
    },
    ({ query, scope }) => scope.organisation.overview(query.days),
  );
  app.get(
    '/audit-log',
    {
      schema: {
        ...docs(organisation, 'Read the audit log, newest first', 200, c.AuditPage),
        querystring: c.PageQuery.extend({ action: z.string().optional(), targetId: z.string().optional() }),
      },
    },
    ({ query, scope }) => scope.organisation.auditLog(defined(query)),
  );
  app.get(
    '/members',
    { schema: docs(organisation, 'List members', 200, c.list(c.Member)) },
    async ({ scope }) => ({ data: await scope.organisation.members() }),
  );
  app.put(
    '/members',
    {
      schema: {
        ...docs(organisation, 'Add a member or change their role', 200, c.Member),
        body: c.MemberBody,
      },
    },
    ({ body, scope }) => scope.organisation.saveMember(defined(body)),
  );
  app.delete(
    '/members/:id',
    {
      schema: {
        ...docs(organisation, 'Remove a member and revoke their keys', 204, z.null()),
        params: c.IdReference,
      },
    },
    async ({ params, scope }, reply) => {
      await scope.organisation.removeMember(params.id);
      return reply.status(204).send(null);
    },
  );
  app.get(
    '/api-keys',
    { schema: docs(organisation, 'List API keys', 200, c.list(c.ApiKey)) },
    async ({ scope }) => ({ data: await scope.organisation.apiKeys() }),
  );
  app.post(
    '/api-keys',
    { schema: { ...docs(organisation, 'Create an API key', 201, c.CreatedKey), body: c.ApiKeyBody } },
    async ({ body, scope }, reply) =>
      reply
        .status(201)
        .header('cache-control', 'no-store')
        .send(await scope.organisation.createApiKey(defined(body))),
  );
  app.delete(
    '/api-keys/:id',
    { schema: { ...docs(organisation, 'Revoke an API key', 204, z.null()), params: c.IdReference } },
    async ({ params, scope }, reply) => {
      await scope.organisation.revokeApiKey(params.id);
      return reply.status(204).send(null);
    },
  );
}
