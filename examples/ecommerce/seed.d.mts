import type { EventSchemaClient } from '@eventschema/sdk';

/** Fills a registry with the events of a web shop. The key of the client needs the role "admin". */
export function seed(client: EventSchemaClient, options?: { days?: number; now?: number }): Promise<void>;
