import type {
  CompatibilityPolicy,
  Field,
  JsonValue,
  ObjectNode,
  SchemaNode,
  UniversalSchema,
} from '@eventschema/core';

/**
 * - `compatible`: the reader can read everything the writer can produce.
 * - `warning`: readable, but values may be lost, truncated or misinterpreted.
 * - `unknown`: the engine cannot prove either answer. Never satisfies a policy.
 * - `incompatible`: some data the writer can produce is rejected or unreadable.
 */
export type Verdict = 'compatible' | 'warning' | 'unknown' | 'incompatible';

/** Backward: new schema reads old data. Forward: old schema reads new data. */
export type Direction = 'backward' | 'forward';

export interface Ruling {
  verdict: Verdict;
  /** Stable rule identifier, e.g. `avro/reader-field-without-default`. */
  rule: string;
  reason: string;
}

export type ChangeCategory =
  | 'field_added'
  | 'field_removed'
  | 'field_renamed'
  | 'field_id_changed'
  | 'type_changed'
  | 'nullability_changed'
  | 'default_changed'
  | 'requirement_changed'
  | 'enum_value_added'
  | 'enum_value_removed'
  | 'enum_value_changed'
  | 'constraint_changed'
  | 'reference_changed'
  | 'variant_added'
  | 'variant_removed'
  | 'content_model_changed'
  | 'structure_changed'
  | 'rule_changed'
  | 'name_changed'
  | 'format_changed'
  | 'deprecation_changed'
  | 'documentation_changed';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface Change {
  /** Identical inputs always produce identical identifiers. */
  id: string;
  category: ChangeCategory;
  severity: Severity;
  /** First location of the change. A change in a shared definition affects several fields. */
  path: string;
  affectedFields: string[];
  /** How many further locations were left out of `affectedFields`. */
  affectedFieldsOmitted: number;
  summary: string;
  backward: Ruling;
  forward: Ruling;
  before?: JsonValue;
  after?: JsonValue;
  explanation: string;
  recommendation: string;
  /** `inferred` marks renames recognised by similarity rather than by an explicit alias or number. */
  confidence: 'certain' | 'inferred';
}

export interface Comparison {
  changes: Change[];
  backward: Verdict;
  forward: Verdict;
}

export interface VersionedSchema {
  version: number;
  schema: UniversalSchema;
}

export type ReportStatus =
  'compatible' | 'compatible_with_warnings' | 'review_required' | 'incompatible' | 'not_enforced';

export interface VersionCheck {
  /** The existing version the candidate was compared with. */
  against: number;
  backward: Verdict;
  forward: Verdict;
  satisfiesPolicy: boolean;
  changes: Change[];
}

export interface Violation {
  against: number;
  direction: Direction;
  changeId: string;
  category: ChangeCategory;
  path: string;
  verdict: Verdict;
  rule: string;
  reason: string;
}

export interface CompatibilityReport {
  policy: CompatibilityPolicy;
  status: ReportStatus;
  /** True when the policy is satisfied. False for both `incompatible` and `review_required`. */
  compatible: boolean;
  /** Changes relative to the most recent existing version. */
  changes: Change[];
  checks: VersionCheck[];
  violations: Violation[];
  summary: string;
  /** Always present: what this verdict does not tell you. */
  caveat: string;
}

export interface CompatibilityOptions {
  /**
   * JSON Schema objects accept undeclared properties unless told otherwise. Strictly, declaring a new
   * optional property can therefore reject old data that already used the name with another type.
   * `lenient` (default) accepts such additions and says so; `strict` reports them as incompatible.
   */
  openContentModel: 'lenient' | 'strict';
  /**
   * `binary` (default) judges Protobuf by its wire format, where names do not matter. `json` also
   * requires ProtoJSON compatibility, where they do.
   */
  protobufEncoding: 'binary' | 'json';
  /**
   * Bounds the work of one check over all versions involved. One step is about one field compared. Only
   * huge schemas, and small ones that repeat large definitions in many forms, come near the default.
   */
  maxSteps: number;
}

export const DEFAULT_OPTIONS: CompatibilityOptions = {
  openContentModel: 'lenient',
  protobufEncoding: 'binary',
  maxSteps: 2_000_000,
};

export type ConcreteNode = Exclude<SchemaNode, { kind: 'ref' }>;

/** What a dialect can ask while it judges one side as the reader of the other. */
export interface ReadContext {
  options: CompatibilityOptions;
  /** Few rules need this: only those about history, such as reusing a reserved number. */
  direction: Direction;
  resolveReader(node: SchemaNode): ConcreteNode;
  resolveWriter(node: SchemaNode): ConcreteNode;
  /** Whether `reader` can read everything `writer` produces. */
  canRead(reader: SchemaNode, writer: SchemaNode): Verdict;
}

export interface FieldMatch {
  before: Field;
  after: Field;
  /** `id_conflict`: same name, but a different wire identifier. */
  by: 'name' | 'id' | 'alias' | 'id_conflict' | 'similarity';
}

/** A change found by a dialect in details the generic differ does not know about. */
export interface ChangeDraft {
  category: ChangeCategory;
  summary: string;
  backward: Ruling;
  forward: Ruling;
  before?: JsonValue;
  after?: JsonValue;
  confidence?: Change['confidence'];
}

export interface EnumMember {
  value: string | number | boolean | null;
  number?: number;
}

/**
 * The compatibility rules of one schema language. Every method that returns a `Ruling` is asked from
 * the reader's point of view, and the engine calls it once per direction with the roles swapped.
 */
export interface CompatibilityDialect {
  readonly id: string;
  /** Pairs fields that carry the same data in both versions. Unpaired fields were added or removed. */
  matchFields(before: ObjectNode, after: ObjectNode): FieldMatch[];
  /** Whether enum values are identified by their number rather than their name. */
  readonly enumsByNumber?: boolean;

  readerOnlyField(field: Field, reader: ObjectNode, writer: ObjectNode, context: ReadContext): Ruling;
  writerOnlyField(field: Field, reader: ObjectNode, writer: ObjectNode, context: ReadContext): Ruling;
  renamedField(reader: Field, writer: Field, context: ReadContext): Ruling;
  fieldIdChanged?(reader: Field, writer: Field, context: ReadContext): Ruling;
  requirement(reader: Field, writer: Field, context: ReadContext): Ruling;
  defaultValue(reader: Field, writer: Field, context: ReadContext): Ruling;
  nullability(reader: ConcreteNode, writer: ConcreteNode, context: ReadContext): Ruling;
  /** Called when the two sides have different types. Neither side is a union. */
  type(reader: ConcreteNode, writer: ConcreteNode, context: ReadContext): Ruling;
  /** The writer can send an enum value the reader does not list. */
  unknownEnumValue(value: EnumMember, reader: ConcreteNode, context: ReadContext): Ruling;
  /** The same enum value has another name or number on the other side. */
  enumValueChanged?(reader: EnumMember, writer: EnumMember, context: ReadContext): Ruling;
  constraint(key: string, reader: ConcreteNode, writer: ConcreteNode, context: ReadContext): Ruling;
  contentModel?(reader: ObjectNode, writer: ObjectNode, context: ReadContext): Ruling;
  /** An uninterpreted assertion differs. */
  opaque?(key: string, reader: ConcreteNode, writer: ConcreteNode, context: ReadContext): Ruling;
  /** Further differences between two nodes, or two matched fields, of the same type. */
  nodeChanges?(before: ConcreteNode, after: ConcreteNode, contexts: Contexts): ChangeDraft[];
  fieldChanges?(
    before: Field,
    after: Field,
    parents: { before: ObjectNode; after: ObjectNode },
    contexts: Contexts,
  ): ChangeDraft[];
  /** Advice specific to the dialect. Return undefined to use the general advice. */
  recommend?(change: ChangeDraft & { path: string }): string | undefined;
}

export interface Contexts {
  /** Reader is the new schema. */
  backward: ReadContext;
  /** Reader is the old schema. */
  forward: ReadContext;
}
