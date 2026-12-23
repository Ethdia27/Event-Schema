import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { CodeGenerator } from '@eventschema/codegen';
import { EventSchemaError } from '@eventschema/core';
import { FileStore, Registry, type ScopedRegistry } from '@eventschema/registry';
import {
  EventSchemaClient,
  type Events,
  type Organisations,
  type Schemas,
  type Services,
} from '@eventschema/sdk';
import { EventValidator } from '@eventschema/validation';
import { absolute, type Config, isAddress } from './config.js';

/** What the commands need from a registry, wherever it is. */
export interface Backend {
  /** Address or path, for messages. */
  location: string;
  schemas: Pick<
    Schemas,
    | 'register'
    | 'propose'
    | 'inspect'
    | 'get'
    | 'list'
    | 'versions'
    | 'version'
    | 'diff'
    | 'checkCompatibility'
    | 'generate'
    | 'deprecate'
    | 'deprecateVersion'
    | 'approvals'
    | 'decide'
  >;
  events: Pick<Events, 'get' | 'impact'>;
  services: Pick<Services, 'save' | 'list' | 'declare' | 'dependencies' | 'graph' | 'insights'>;
  organisation: Pick<Organisations, 'policies' | 'savePolicy' | 'deletePolicy'>;
  validator: EventValidator;
}

const LOCAL = 'local';

export function remoteBackend(url: string, apiKey: string | undefined): Backend {
  if (!apiKey) {
    throw new EventSchemaError('UNAUTHENTICATED', `An API key is needed for ${url}`, {
      hint: 'Set the environment variable EVENTSCHEMA_API_KEY.',
    });
  }
  const client = new EventSchemaClient({ baseUrl: url, apiKey });
  return {
    location: url,
    schemas: client.schemas,
    events: client.events,
    services: client.services,
    organisation: client.organisation,
    validator: client.validator({ reportResults: false }),
  };
}

export async function createLocalRegistry(path: string): Promise<void> {
  const registry = new Registry({ store: await FileStore.open(path) });
  // One person at a time uses a file, so nobody else could approve anything.
  await registry.createOrganisation({
    slug: LOCAL,
    name: 'Local registry',
    settings: { allowSelfApproval: true },
  });
}

export async function localBackend(path: string): Promise<Backend> {
  const store = await FileStore.open(path);
  const registry = new Registry({ store });
  const organisation = await store.system.findOrganisation(LOCAL);
  if (!organisation)
    throw new EventSchemaError('INVALID_INPUT', `${path} does not hold a registry`, {
      hint: 'Run "eventschema init" to create one.',
    });
  const scope = registry.for({
    organisationId: organisation.id,
    role: 'admin',
    actor: { type: 'user', id: LOCAL, name: LOCAL },
  });
  return fromScope(path, registry, scope);
}

function fromScope(
  location: string,
  registry: Registry,
  { schemas, services, organisation }: ScopedRegistry,
): Backend {
  const generator = new CodeGenerator();
  const { formats, compatibility } = registry.engines;
  return {
    location,
    schemas: {
      register: (input) => schemas.register(input),
      propose: (input) => schemas.propose(input),
      inspect: async (input) => schemas.inspect(input),
      get: (id) => schemas.get(id),
      list: (query) => schemas.list(query),
      versions: (id, page) => schemas.versions(id, page),
      version: (id, version) => schemas.versionDetail(id, version),
      diff: (id, from, to) => schemas.diff(id, from, to),
      checkCompatibility: (id, input) => schemas.checkCompatibility(id, input),
      deprecate: (id, input) => schemas.deprecate(id, input),
      deprecateVersion: async (id, version, input) =>
        (await schemas.deprecateVersion(id, version, input)).version,
      approvals: (query) => schemas.approvals(query),
      decide: (id, decision, comment) => schemas.decide(id, decision, comment),
      generate: async (id, language, options = {}) => {
        const { schema, version } = await schemas.version(id, options.version ?? 'latest');
        const input = {
          schema: schemas.parse(schema, version).schema,
          event: schema.name,
          namespace: schema.namespace,
          version: version.version,
        };
        return {
          language,
          ...generator.generate(
            language,
            input,
            options.package === undefined ? {} : { package: options.package },
          ),
        };
      },
    },
    events: {
      get: (event) => services.event(event),
      impact: (event, query) => services.impact(event, query),
    },
    services: {
      save: (input) => services.save(input),
      list: (query) => services.list(query),
      declare: (service, environment, items, options) =>
        services.declare(service, environment, items, options),
      dependencies: (query) => services.dependencies(query),
      graph: async (query) => (await services.graph()).view(query),
      insights: async (filter) => (await services.graph()).insights(filter),
    },
    organisation: {
      policies: () => organisation.policies(),
      savePolicy: (input) => organisation.savePolicy(input),
      deletePolicy: (name) => organisation.deletePolicy(name),
    },
    validator: new EventValidator({ resolver: schemas.resolver(), formats, compatibility }),
  };
}

export interface BackendOptions {
  config: Config;
  /** From `--registry`; wins over everything else. */
  registry?: string | undefined;
  /** Git revision to read the registry file from. */
  base?: string | undefined;
  env: NodeJS.ProcessEnv;
}

export async function openBackend({ config, registry, base, env }: BackendOptions): Promise<Backend> {
  const target = registry ?? env.EVENTSCHEMA_URL ?? config.registry;
  // A server holds what is published, whatever the branch, so it needs no base.
  if (isAddress(target)) return remoteBackend(target, env.EVENTSCHEMA_API_KEY);
  const path = absolute(config.root, target);
  if (base) return backendAt(path, base);
  const exists = await access(path).then(
    () => true,
    () => false,
  );
  if (!exists) {
    throw new EventSchemaError('INVALID_INPUT', `There is no registry at ${path}`, {
      hint: 'Run "eventschema init" to create one, or point to a server with --registry or EVENTSCHEMA_URL.',
    });
  }
  return localBackend(path);
}

/** The registry file as it was at a git revision, such as the branch that a pull request goes to. */
async function backendAt(path: string, revision: string): Promise<Backend> {
  const git = async (...args: string[]): Promise<string> => {
    const options = { cwd: dirname(path), maxBuffer: 512 * 1024 * 1024 };
    return (await promisify(execFile)('git', args, options)).stdout;
  };
  let commit: string;
  try {
    commit = (
      await git('rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`)
    ).trim();
  } catch {
    throw new EventSchemaError('INVALID_INPUT', `There is no git revision "${revision}" here`, {
      hint: 'Fetch it first. In GitHub Actions, check out with fetch-depth: 0.',
    });
  }
  const text = await git('show', `${commit}:./${basename(path)}`).catch(() => null);
  const folder = await mkdtemp(join(tmpdir(), 'eventschema-'));
  try {
    const copy = join(folder, 'registry.json');
    if (text === null) await createLocalRegistry(copy);
    else await writeFile(copy, text);
    const note = text === null ? ', where it does not exist yet' : '';
    return { ...(await localBackend(copy)), location: `${path} at ${revision}${note}` };
  } finally {
    await rm(folder, { recursive: true });
  }
}
