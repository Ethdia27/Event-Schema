import type { EventMetadata, MetadataField } from '@eventschema/core';
import type { ValidationIssue } from '@eventschema/schema-engine';

/** Which metadata an organisation expects. Checked separately from the payload, and only on request. */
export interface MetadataRequirements {
  required?: MetadataField[];
  requiredAttributes?: string[];
  /** Check that `time` is an RFC 3339 timestamp and `traceId` a W3C trace id. Defaults to true. */
  checkFormats?: boolean;
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

export function validateMetadata(
  metadata: EventMetadata,
  requirements: MetadataRequirements,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, code: string, message: string): void => {
    issues.push({ path: `@metadata.${path}`, code, message, severity: 'error' });
  };
  for (const field of requirements.required ?? []) {
    if (!metadata[field]) add(field, 'required', 'is required');
  }
  for (const name of requirements.requiredAttributes ?? []) {
    const value = metadata.attributes[name];
    if (value === undefined || value === null || value === '')
      add(`attributes.${name}`, 'required', 'is required');
  }
  if (requirements.checkFormats !== false) {
    if (metadata.time && (!RFC3339.test(metadata.time) || Number.isNaN(Date.parse(metadata.time)))) {
      add('time', 'format', 'must be an RFC 3339 timestamp');
    }
    if (metadata.traceId && !/^(?!0{32})[0-9a-f]{32}$/.test(metadata.traceId)) {
      add('traceId', 'format', 'must be 32 lowercase hexadecimal digits and not all zero');
    }
  }
  return issues;
}
