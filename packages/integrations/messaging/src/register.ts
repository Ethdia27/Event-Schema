import { EventSchemaError } from '@eventschema/core';
import type { RegisterInput, SubmissionResult } from '@eventschema/registry';
import type { EventSchemaClient } from '@eventschema/sdk';

export type RegistrationOutcome =
  | { event: string; isRegistered: true; result: SubmissionResult }
  | { event: string; isRegistered: false; error: EventSchemaError };

/**
 * Registers the schemas that a service ships with, for example when it starts. Registering a known source
 * again changes nothing. Schemas that the registry refuses are returned, not thrown, so that the service can
 * decide whether it wants to run without them.
 */
export async function registerSchemas(
  client: Pick<EventSchemaClient, 'schemas'>,
  schemas: readonly RegisterInput[],
): Promise<RegistrationOutcome[]> {
  const outcomes: RegistrationOutcome[] = [];
  for (const input of schemas) {
    try {
      outcomes.push({ event: input.event, isRegistered: true, result: await client.schemas.register(input) });
    } catch (error) {
      if (
        !(error instanceof EventSchemaError) ||
        error.code === 'UNAVAILABLE' ||
        error.code === 'UNAUTHENTICATED'
      )
        throw error;
      outcomes.push({ event: input.event, isRegistered: false, error });
    }
  }
  return outcomes;
}
