import {
  type Enforcement,
  EventSchemaError,
  formatEventRef,
  isPlainObject,
  type JsonObject,
} from '@eventschema/core';
import { GovernanceEngine } from '@eventschema/governance';
import { paginate } from '@eventschema/sdk';
import { type Command, Option } from 'commander';
import type { Backend } from '../backend.js';
import { type CommonFlags, collect, common, createContext, type Environment } from '../context.js';
import { style } from '../output.js';
import { good } from '../report.js';

export function governanceCommands(program: Command, environment: Environment): void {
  const policies = program.command('policy').description('manage governance policies');

  common(policies.command('list').description('list policies')).action(async (flags: CommonFlags) => {
    const { out, open } = await createContext(environment, flags);
    const found = await (await open()).organisation.policies();
    out.data({ policies: found });
    if (found.length === 0) return out.line('There are no policies. See "eventschema policy types".');
    out.table(
      ['NAME', 'TYPE', 'ENFORCEMENT', 'NAMESPACES', 'SETTINGS'],
      found.map((p) => [
        p.name,
        p.type,
        p.enforcement,
        p.namespaces.join(', ') || 'all',
        Object.keys(p.config).length > 0 ? JSON.stringify(p.config) : null,
      ]),
    );
  });

  common(policies.command('types').description('list the kinds of policies')).action(
    async (flags: CommonFlags) => {
      const { out } = await createContext(environment, flags);
      const types = new GovernanceEngine().listPolicyTypes();
      out.data({ types });
      for (const type of types) out.line(`${style(type.id, 'bold')}\n  ${type.description}`);
    },
  );

  common(
    policies.command('set').description('create or replace a policy').argument('<name>').argument('<type>'),
  )
    .option('--config <json>', 'settings of the policy as JSON', '{}')
    .addOption(
      new Option('--enforcement <level>', 'what a violation leads to')
        .choices(['block', 'require_approval', 'warn', 'off'])
        .default('block'),
    )
    .option('--namespaces <names>', 'only these namespaces, separated by commas', collect)
    .option('--description <text>', 'why the policy exists; shown to those who violate it')
    .action(
      async (
        name: string,
        type: string,
        flags: CommonFlags & {
          config: string;
          enforcement: Enforcement;
          namespaces?: string[];
          description?: string;
        },
      ) => {
        const { out, open } = await createContext(environment, flags);
        let config: unknown;
        try {
          config = JSON.parse(flags.config);
        } catch {
          config = undefined;
        }
        if (!isPlainObject(config))
          throw new EventSchemaError('INVALID_INPUT', '--config must be a JSON object', {
            hint: `For example --config '{"pattern":"^[a-z.]+$"}'`,
          });
        const policy = await (await open()).organisation.savePolicy({
          name,
          type,
          config: config as JsonObject,
          enforcement: flags.enforcement,
          ...(flags.namespaces ? { namespaces: flags.namespaces } : {}),
          ...(flags.description ? { description: flags.description } : {}),
        });
        out.data(policy);
        out.line(good(`Saved policy ${name} (${policy.enforcement})`));
      },
    );

  common(policies.command('delete').description('delete a policy').argument('<name>')).action(
    async (name: string, flags: CommonFlags) => {
      const { out, open } = await createContext(environment, flags);
      await (await open()).organisation.deletePolicy(name);
      out.data({ deleted: name });
      out.line(good(`Deleted policy ${name}`));
    },
  );

  common(program.command('approvals').description('list versions that wait for approval')).action(
    async (flags: CommonFlags) => {
      const { out, open } = await createContext(environment, flags);
      const backend = await open();
      const approvals = [];
      for await (const approval of paginate((page) =>
        backend.schemas.approvals({ ...page, state: 'pending' }),
      ))
        approvals.push(approval);
      out.data({ approvals });
      if (approvals.length === 0) return out.line('Nothing waits for approval.');
      for (const a of approvals)
        out.line(
          `${style(`${formatEventRef(a.schema)}@${a.version}`, 'bold')}  requested by ${a.requestedBy} on ${a.requestedAt.slice(0, 10)}\n${a.reasons.map((reason) => `  ${reason}`).join('\n')}`,
        );
    },
  );

  for (const decision of ['approve', 'reject'] as const) {
    common(
      program
        .command(decision)
        .description(`${decision} a version that waits for approval`)
        .argument('<version>', 'for example order.created@3, or the id of the request'),
    )
      .option('--comment <text>', 'reason, kept in the history')
      .action(async (target: string, flags: CommonFlags & { comment?: string }) => {
        const { out, open } = await createContext(environment, flags);
        const backend = await open();
        const version = await backend.schemas.decide(
          await findApproval(backend, target),
          decision,
          flags.comment,
        );
        out.data(version);
        out.line(good(`${target} is ${decision === 'approve' ? 'approved and published' : 'rejected'}`));
      });
  }
}

async function findApproval(backend: Backend, target: string): Promise<string> {
  if (target.startsWith('apr_')) return target;
  const [, event, version] = /^(.+)@v?(\d+)$/.exec(target) ?? [];
  if (!event)
    throw new EventSchemaError('INVALID_INPUT', `"${target}" does not name a version`, {
      hint: 'Write it like order.created@3.',
    });
  const schema = await backend.schemas.get(event);
  for await (const approval of paginate((page) => backend.schemas.approvals({ ...page, state: 'pending' }))) {
    if (approval.schemaId === schema.id && approval.version === Number(version)) return approval.id;
  }
  throw new EventSchemaError('NOT_FOUND', `${target} does not wait for approval`);
}
