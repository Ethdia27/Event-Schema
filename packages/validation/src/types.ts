import type {
  Deprecation,
  Expression,
  FormatOptions,
  SchemaRecord,
  SchemaVersionRecord,
  ValidationOutcome,
  VersionState,
} from '@eventschema/core';
import type { ValidationIssue } from '@eventschema/schema-engine';

/** Names a schema version by schema id or by event. Without a version, the latest one is meant. */
export interface SchemaRef {
  id?: string;
  /** `order.created` or `commerce/order.created`. */
  event?: string;
  version?: number | 'latest';
}

/** Everything needed to validate payloads offline once it has been fetched. */
export interface ResolvedSchema {
  id: string;
  namespace: string;
  event: string;
  version: number;
  format: string;
  source: string;
  formatOptions: FormatOptions;
  fingerprint: string;
  state: VersionState;
  deprecation: Deprecation | null;
}

export function toResolvedSchema(schema: SchemaRecord, version: SchemaVersionRecord): ResolvedSchema {
  return {
    id: schema.id,
    namespace: schema.namespace,
    event: schema.name,
    version: version.version,
    format: schema.format,
    source: version.source,
    formatOptions: version.formatOptions,
    fingerprint: version.fingerprint,
    state: version.state,
    deprecation: version.deprecation,
  };
}

export interface SchemaResolver {
  /** Returns null when the event or the version does not exist. Throws when it cannot find out. */
  resolve(ref: SchemaRef): Promise<ResolvedSchema | null>;
}

export type Strictness = 'lenient' | 'standard' | 'strict';

export interface ValidationSettings {
  /**
   * - `lenient`: formats such as `date-time` are not asserted.
   * - `standard`: the payload must satisfy the schema. Undescribed fields are fine if the schema allows them.
   * - `strict`: undescribed fields are errors even where the schema tolerates them.
   */
  strictness: Strictness;
  /** What to do when the payload uses a deprecated version. */
  onDeprecated: 'allow' | 'warn' | 'reject';
  /** Stop at the first problem. */
  failFast: boolean;
  /**
   * The version the calling consumer was built against. If the payload uses another version that this
   * one cannot read, the outcome is `compatibility_violation`.
   */
  readerVersion?: number;
  /** Issues beyond this number are counted but not listed. */
  maxIssues: number;
}

export const DEFAULT_VALIDATION: ValidationSettings = {
  strictness: 'standard',
  onDeprecated: 'warn',
  failFast: false,
  maxIssues: 100,
};

export interface RuleContext {
  event: string;
  namespace: string;
  version: number;
}

interface RuleBase {
  id: string;
  /** Events the rule applies to; `*` matches any text. Applies to every event when omitted. */
  events?: string[];
  severity?: 'error' | 'warning';
}

/** A rule stored as data. Can be defined in a registry and run anywhere. */
export interface ExpressionRule extends RuleBase {
  message: string;
  /** Field that the message refers to. */
  path?: string;
  expression: Expression;
}

/** A rule written in code, for checks that expressions cannot state. */
export interface FunctionRule extends RuleBase {
  validate(payload: unknown, context: RuleContext): Array<{ path?: string; message: string }>;
}

export type PayloadRule = ExpressionRule | FunctionRule;

export interface ValidationResult {
  outcome: ValidationOutcome;
  /** True only for the outcome `valid`. */
  valid: boolean;
  /** One sentence that explains the outcome. */
  message: string;
  schema: {
    id: string;
    namespace: string;
    event: string;
    version: number;
    format: string;
    deprecated: boolean;
  } | null;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** Number of issues left out because of `maxIssues`. */
  omittedIssues: number;
  durationMs: number;
}
