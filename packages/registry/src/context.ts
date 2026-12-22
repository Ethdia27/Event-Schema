import type { CompatibilityEngine } from '@eventschema/compatibility';
import {
  type Actor,
  type AuditAction,
  createId,
  EventSchemaError,
  type JsonValue,
  type RegExpFactory,
  type Role,
} from '@eventschema/core';
import type { GovernanceEngine } from '@eventschema/governance';
import type { ImpactAnalyzer } from '@eventschema/impact-analysis';
import type { FormatRegistry } from '@eventschema/schema-engine';
import type { RegistryStore, StoreSession } from './store.js';

/** Who is asking, for which organisation. */
export interface RequestContext {
  organisationId: string;
  actor: Actor;
  role: Role;
  requestId?: string;
}

export const PERMISSIONS = [
  'read',
  'usage:report',
  'dependency:declare',
  'service:write',
  'schema:write',
  'schema:approve',
  'schema:deprecate',
  'schema:delete',
  'namespace:write',
  'environment:write',
  'audit:read',
  'policy:write',
  'settings:write',
  'member:write',
  'key:write',
  'schema:purge',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const REPORTER: Permission[] = ['read', 'usage:report', 'dependency:declare', 'service:write'];
const DEVELOPER: Permission[] = [...REPORTER, 'schema:write'];
const MAINTAINER: Permission[] = [
  ...DEVELOPER,
  'schema:approve',
  'schema:deprecate',
  'schema:delete',
  'namespace:write',
  'environment:write',
  'audit:read',
];
/** Each role includes everything the previous one may do. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: ['read'],
  reporter: REPORTER,
  developer: DEVELOPER,
  maintainer: MAINTAINER,
  admin: PERMISSIONS,
};

export interface Engines {
  store: RegistryStore;
  formats: FormatRegistry;
  compatibility: CompatibilityEngine;
  governance: GovernanceEngine;
  impact: ImpactAnalyzer;
  regExp?: RegExpFactory;
  now: () => Date;
}

/** What the use-case classes have in common: permission checks, transactions and the audit log. */
export abstract class UseCases {
  protected readonly engines: Engines;
  protected readonly context: RequestContext;

  constructor(engines: Engines, context: RequestContext) {
    this.engines = engines;
    this.context = context;
  }

  protected require(permission: Permission): void {
    if (!ROLE_PERMISSIONS[this.context.role].includes(permission)) {
      throw new EventSchemaError('FORBIDDEN', `The role "${this.context.role}" does not allow this action`, {
        details: { required: permission },
      });
    }
  }

  protected transaction<T>(work: (session: StoreSession) => Promise<T>): Promise<T> {
    return this.engines.store.transaction(this.context.organisationId, work);
  }

  protected now(): string {
    return this.engines.now().toISOString();
  }

  protected async audit(
    session: StoreSession,
    action: AuditAction,
    target: { type: string; id: string; name: string },
    details: JsonValue = {},
  ): Promise<void> {
    await session.audit.insert({
      id: createId('aud'),
      actor: this.context.actor,
      action,
      targetType: target.type,
      targetId: target.id,
      targetName: target.name,
      details,
      requestId: this.context.requestId ?? null,
      createdAt: this.now(),
    });
  }
}

export function notFound(what: string): EventSchemaError {
  return new EventSchemaError('NOT_FOUND', `${what} does not exist`);
}

export function encodeCursor(value: JsonValue): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor(cursor: string): JsonValue {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch {
    throw new EventSchemaError('INVALID_INPUT', 'The cursor is not valid');
  }
}

export interface PageQuery {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export const pageSize = (limit: number | undefined, max = 200): number =>
  Math.min(Math.max(limit ?? 50, 1), max);

/** Turns one row more than requested into a page with a cursor. */
export function toPage<T>(
  rows: T[],
  limit: number,
  cursorOf: (row: T) => JsonValue,
): { data: T[]; nextCursor: string | null } {
  const data = rows.slice(0, limit);
  const last = data.at(-1);
  return {
    data,
    nextCursor: rows.length > limit && last !== undefined ? encodeCursor(cursorOf(last)) : null,
  };
}
