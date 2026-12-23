import type { Permission } from '@eventschema/registry';
import {
  EventSchemaError,
  Events,
  HttpClient,
  Organisations,
  Schemas,
  Services,
} from '@eventschema/sdk/browser';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { createContext, use } from 'react';

export interface Client {
  schemas: Schemas;
  events: Events;
  services: Services;
  organisation: Organisations;
  http: HttpClient;
}
export type Me = Awaited<ReturnType<Organisations['me']>>;
export interface Session {
  client: Client;
  me: Me;
  can(permission: Permission): boolean;
  signOut(): void;
}

// The key lives as long as the tab. It is never written to permanent storage.
const KEY = 'eventschema.key';
export const savedKey = {
  read: (): string | null => sessionStorage.getItem(KEY),
  write: (key: string): void => sessionStorage.setItem(KEY, key),
  clear: (): void => sessionStorage.removeItem(KEY),
};

export function createClient(apiKey: string): Client {
  const http = new HttpClient({
    baseUrl: window.location.origin,
    apiKey,
    fetch: (...args) => window.fetch(...args),
  });
  return {
    http,
    schemas: new Schemas(http),
    events: new Events(http),
    services: new Services(http),
    organisation: new Organisations(http),
  };
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // The client repeats requests itself where that makes sense.
      retry: false,
      placeholderData: (previous: unknown) => previous,
    },
  },
});

export const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('Not signed in');
  return session;
}

/** Loads something from the registry. The key names what is loaded; everything is refreshed after a change. */
export function useLoad<T>(key: readonly unknown[], load: (client: Client) => Promise<T>, enabled = true) {
  const { client } = useSession();
  return useQuery<T, EventSchemaError>({ queryKey: key, queryFn: () => load(client), enabled });
}

/** Loads one entity. Unlike a list, it must not show the previous one while the next is loading. */
export function useEntity<T>(key: readonly unknown[], load: (client: Client) => Promise<T>, enabled = true) {
  const { client } = useSession();
  return useQuery<T, EventSchemaError>({
    queryKey: key,
    queryFn: () => load(client),
    enabled,
    placeholderData: undefined,
  });
}

export const refresh = (): Promise<void> => queryClient.invalidateQueries();
export const toError = (error: unknown): EventSchemaError =>
  error instanceof EventSchemaError
    ? error
    : new EventSchemaError('INTERNAL', error instanceof Error ? error.message : String(error));

export const eventRef = (event: { namespace: string; name: string }): string =>
  `${event.namespace}/${event.name}`;
export const shortRef = (event: { namespace: string; name: string }): string =>
  event.namespace === 'default' ? event.name : eventRef(event);
export const eventPath = (event: { namespace: string; name: string }, tab?: string): string =>
  `/events/${encodeURIComponent(event.namespace)}/${encodeURIComponent(event.name)}${tab ? `?tab=${tab}` : ''}`;
