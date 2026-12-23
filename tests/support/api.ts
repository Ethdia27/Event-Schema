import { type AppOptions, buildApp, linearRegExp } from '@eventschema/api';
import type { Role } from '@eventschema/core';
import { MemoryStore, Registry, type RegistryStore } from '@eventschema/registry';

export interface Response<T = any> {
  status: number;
  body: T;
  headers: Record<string, string | string[] | number | undefined>;
  text: string;
}

export interface Tenant {
  organisationId: string;
  keys: Record<Role, string>;
}

/** An API with two organisations, called without a network. Every response is checked against its schema. */
export async function createApi(options: Partial<AppOptions> & { store?: RegistryStore } = {}) {
  let offset = 0;
  const { store, ...rest } = options;
  const registry = new Registry({
    store: store ?? new MemoryStore(),
    regExp: linearRegExp,
    now: () => new Date(Date.now() + offset),
  });
  const app = await buildApp({ registry, checkResponses: true, ...rest });
  await app.ready();
  const tenant = async (slug: string): Promise<Tenant> => {
    const { id } = await registry.createOrganisation({ slug });
    const keys = {} as Record<Role, string>;
    for (const role of ['viewer', 'reporter', 'developer', 'maintainer', 'admin'] as const)
      keys[role] = await registry.bootstrapKey(id, role, role);
    return { organisationId: id, keys };
  };
  const acme = await tenant('acme');
  const rival = await tenant('rival');
  const call = async <T = any>(
    key: string | null,
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response<T>> => {
    const response = await app.inject({
      method: method as 'GET',
      url,
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...(body === undefined || headers['content-type'] ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = response.body;
    let parsed: unknown = text;
    if (String(response.headers['content-type']).startsWith('application/json') && text !== '')
      parsed = JSON.parse(text);
    return { status: response.statusCode, body: parsed as T, headers: response.headers, text };
  };
  return {
    app,
    registry,
    acme,
    rival,
    call,
    admin: <T = any>(method: string, url: string, body?: unknown) =>
      call<T>(acme.keys.admin, method, url, body),
    advance: (hours: number) => {
      offset += hours * 3_600_000;
    },
  };
}
/** The same API, listening on a free port of this machine. */
export async function startApi(options: Parameters<typeof createApi>[0] = {}) {
  const api = await createApi(options);
  const url = await api.app.listen({ port: 0, host: '127.0.0.1' });
  return { ...api, url };
}
export type Api = Awaited<ReturnType<typeof createApi>>;
