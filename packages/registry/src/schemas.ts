import type { Comparison, CompatibilityReport } from '@eventschema/compatibility';
import {
  type ApprovalRecord,
  assertEventName,
  assertSlug,
  type CompatibilityCheckRecord,
  type CompatibilityPolicy,
  createId,
  DEFAULT_NAMESPACE,
  type Deprecation,
  type Diagnostic,
  type EventRecord,
  EventSchemaError,
  type FieldSummary,
  type FormatOptions,
  formatEventRef,
  type JsonObject,
  type JsonValue,
  type Namespace,
  type Page,
  parseEventRef,
  type SchemaRecord,
  type SchemaVersionRecord,
  summariseFields,
} from '@eventschema/core';
import type { GovernanceResult, GovernanceSubject } from '@eventschema/governance';
import type { ParsedSchema, SourceEntry } from '@eventschema/schema-engine';
import {
  type ResolvedSchema,
  type SchemaRef,
  type SchemaResolver,
  toResolvedSchema,
} from '@eventschema/validation';
import { decodeCursor, notFound, type PageQuery, pageSize, toPage, UseCases } from './context.js';
import type { SchemaSearch, StoreSession } from './store.js';

export interface SchemaSource {
  source: string;
  formatOptions?: FormatOptions;
}

export interface RegisterInput extends SchemaSource {
  /** `order.created` or `commerce/order.created`. */
  event: string;
  namespace?: string;
  /** Detected from the source when omitted. */
  format?: string;
  description?: string;
  owner?: string | null;
  tags?: string[];
  metadata?: JsonObject;
  compatibilityPolicy?: CompatibilityPolicy;
  changelog?: string;
}

export interface SubmitInput extends SchemaSource {
  changelog?: string;
}

export interface SubmissionResult {
  schema: SchemaRecord;
  version: SchemaVersionRecord;
  /** False when an identical version already existed and was returned instead. */
  created: boolean;
  compatibility: CompatibilityReport | null;
  governance: GovernanceResult | null;
  approval: ApprovalRecord | null;
}

/** What would happen if a source were submitted. Nothing is stored. */
export interface ProposalResult {
  outcome: 'unchanged' | 'would_publish' | 'would_need_approval' | 'would_be_rejected';
  reasons: string[];
  /** Version number the source has, or would get. */
  version: number;
  compatibility: CompatibilityReport | null;
  governance: GovernanceResult | null;
}

export interface UpdateInput {
  description?: string;
  owner?: string | null;
  tags?: string[];
  metadata?: JsonObject;
  compatibilityPolicy?: CompatibilityPolicy;
}

export interface DeprecationInput {
  message?: string;
  migrationPlan?: string | null;
  replacementVersion?: number | null;
  sunsetAt?: string | null;
}

/** A version together with what its source says. */
export interface VersionDetail {
  schema: SchemaRecord;
  version: SchemaVersionRecord;
  fields: FieldSummary[];
  diagnostics: Diagnostic[];
}

/** What a source contains, without registering it. */
export interface Inspection {
  format: string;
  name: string | null;
  description: string | null;
  fingerprint: string;
  fields: FieldSummary[];
  diagnostics: Diagnostic[];
  /** Events in the source, for formats that can hold several. */
  entries: SourceEntry[];
}

/** A record about a schema, with the name of that schema. */
export type Named<T> = T & { schema: Pick<SchemaRecord, 'namespace' | 'name' | 'status'> };

/** A schema can be named by id, by event name, or by `namespace/event`. */
export type SchemaIdentifier = string;

const isActive = (v: SchemaVersionRecord): boolean => v.state === 'published' || v.state === 'deprecated';

/** Finds a schema by id or event reference, and explains ambiguity instead of picking one. */
export async function findSchema(session: StoreSession, identifier: SchemaIdentifier): Promise<SchemaRecord> {
  if (/^sch_[0-9a-z]+$/.test(identifier)) {
    const schema = await session.schemas.get(identifier);
    if (!schema || schema.status === 'deleted')
      throw new EventSchemaError('UNKNOWN_SCHEMA', `Schema ${identifier} does not exist`);
    return schema;
  }
  const { namespace, name } = parseEventRef(identifier);
  const candidates = (
    await session.schemas.list({ where: { name, ...(namespace ? { namespace } : {}) } })
  ).filter((s) => s.status !== 'deleted');
  if (candidates.length === 0) {
    throw new EventSchemaError('UNKNOWN_SCHEMA', `No schema is registered for ${identifier}`, {
      hint: 'Check the spelling, or register the schema first.',
    });
  }
  const preferred =
    candidates.length === 1 ? candidates[0] : candidates.find((s) => s.namespace === DEFAULT_NAMESPACE);
  if (!preferred) {
    throw new EventSchemaError('AMBIGUOUS_EVENT', `${name} exists in several namespaces`, {
      details: { candidates: candidates.map((s) => `${s.namespace}/${s.name}`) },
      hint: 'Put the namespace in front of the name.',
    });
  }
  return preferred;
}

/** Registration, versions, approval and lifecycle of schemas. */
export class SchemaUseCases extends UseCases {
  // --- registration ---------------------------------------------------------------------------------

  /**
   * Registers the schema of an event. If the event is already registered, the source is submitted as a
   * new version instead, so pipelines can call this on every run.
   */
  async register(input: RegisterInput): Promise<SubmissionResult> {
    this.require('schema:write');
    const { namespace, name } = this.#target(input);
    const format = this.#format(input);
    return this.#recordingRefusals(namespace, name, async (session) => {
      const existing = await session.schemas.find({ namespace, name });
      if (existing) {
        if (existing.status === 'deleted') {
          throw new EventSchemaError('CONFLICT', `${formatEventRef(existing)} was deleted`, {
            hint: 'Restore it, or purge it to free the name.',
          });
        }
        if (existing.format !== format) {
          throw new EventSchemaError(
            'INVALID_INPUT',
            `${formatEventRef(existing)} uses the format ${existing.format}, not ${format}`,
            {
              hint: 'A schema keeps its format. Register the event under another name to change it.',
            },
          );
        }
        return this.#submit(session, existing.id, input);
      }
      const schema = await this.#create(session, { namespace, name, format }, input);
      return this.#submit(session, schema.id, input);
    });
  }

  /** Submits a new version of an existing schema. */
  async submitVersion(identifier: SchemaIdentifier, input: SubmitInput): Promise<SubmissionResult> {
    this.require('schema:write');
    const { namespace, name, id } = await this.get(identifier);
    return this.#recordingRefusals(namespace, name, (session) => this.#submit(session, id, input));
  }

  /** Evaluates a source without storing anything. Works for events that do not exist yet. */
  async propose(input: RegisterInput): Promise<ProposalResult> {
    this.require('read');
    const { namespace, name } = this.#target(input);
    const format = this.#format(input);
    return this.transaction(async (session) => {
      const existing = await session.schemas.find({ namespace, name });
      const known = existing && existing.status !== 'deleted' ? existing : null;
      if (known && known.format !== format) {
        return {
          outcome: 'would_be_rejected',
          reasons: [`The event uses the format ${known.format}, not ${format}.`],
          version: (known.latestVersion ?? 0) + 1,
          compatibility: null,
          governance: null,
        };
      }
      const schema = known ?? (await this.#draft(session, { namespace, name, format }, input));
      const versions = known ? await session.versions.list({ where: { schemaId: known.id } }) : [];
      const evaluation = await this.#evaluate(session, schema, versions, input);
      if (evaluation.identical) {
        return {
          outcome: 'unchanged',
          reasons: [],
          version: evaluation.identical.version,
          compatibility: null,
          governance: null,
        };
      }
      const { compatibility, governance, refusal, reasons, number } = evaluation;
      const outcome = refusal
        ? 'would_be_rejected'
        : reasons.length > 0
          ? 'would_need_approval'
          : 'would_publish';
      return {
        outcome,
        reasons: refusal ? [refusal.message] : reasons,
        version: number,
        compatibility,
        governance,
      };
    });
  }

  #target(input: { event: string; namespace?: string }): { namespace: string; name: string } {
    const ref = parseEventRef(input.event);
    if (ref.namespace && input.namespace && ref.namespace !== input.namespace) {
      throw new EventSchemaError(
        'INVALID_INPUT',
        `The event is given as ${input.event}, but the namespace as ${input.namespace}`,
      );
    }
    const namespace = ref.namespace ?? input.namespace ?? DEFAULT_NAMESPACE;
    assertSlug(namespace, 'Namespace');
    assertEventName(ref.name);
    return { namespace, name: ref.name };
  }

  #format(input: RegisterInput): string {
    if (input.format) return this.engines.formats.get(input.format).id;
    const detected = this.engines.formats.detect(input.source);
    if (!detected) {
      throw new EventSchemaError('INVALID_INPUT', 'The schema format could not be recognised', {
        hint: `Set "format" to one of: ${this.engines.formats
          .list()
          .map((f) => f.id)
          .join(', ')}.`,
      });
    }
    return detected.id;
  }

  async #draft(
    session: StoreSession,
    key: { namespace: string; name: string; format: string },
    input: RegisterInput,
  ): Promise<SchemaRecord> {
    const { settings } = await session.organisation();
    const namespace = await session.namespaces.find({ name: key.namespace });
    const model = this.engines.formats.parse(key.format, input.source, input.formatOptions).schema;
    const now = this.now();
    return {
      id: createId('sch'),
      ...key,
      description: input.description ?? model.description ?? '',
      owner: input.owner ?? namespace?.owner ?? null,
      compatibilityPolicy:
        input.compatibilityPolicy ?? namespace?.compatibilityPolicy ?? settings.defaultCompatibilityPolicy,
      tags: [...new Set(input.tags ?? [])].sort(),
      metadata: input.metadata ?? {},
      status: 'active',
      latestVersion: null,
      createdBy: this.context.actor.name,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
  }

  async #create(
    session: StoreSession,
    key: { namespace: string; name: string; format: string },
    input: RegisterInput,
  ): Promise<SchemaRecord> {
    const draft = await this.#draft(session, key, input);
    const governance = await this.#govern(session, { stage: 'schema.register', schema: draft });
    if (!governance.allowed) throw governanceError(governance);
    await ensureEvent(session, key.namespace, key.name, this.now());
    const schema = await session.schemas.insertIfAbsent(draft);
    // Someone else may have registered the event a moment ago; this is then a new version of theirs.
    if (schema.id === draft.id) {
      await this.audit(session, 'schema.registered', target(schema), {
        format: schema.format,
        owner: schema.owner,
      });
    } else if (schema.format !== draft.format || schema.status === 'deleted') {
      throw new EventSchemaError(
        'CONFLICT',
        `${formatEventRef(schema)} was registered by someone else at the same time`,
      );
    }
    return schema;
  }

  async #evaluate(
    session: StoreSession,
    schema: SchemaRecord,
    versions: SchemaVersionRecord[],
    input: SubmitInput,
  ) {
    const parsed = this.engines.formats.parse(schema.format, input.source, input.formatOptions);
    // Compiling finds problems that parsing cannot, such as patterns the server refuses to run.
    this.engines.formats.compile(parsed, this.engines.regExp ? { regExp: this.engines.regExp } : {});
    const number = Math.max(0, ...versions.map((v) => v.version)) + 1;
    const identical = versions.findLast(
      (v) => v.fingerprint === parsed.fingerprint && v.state !== 'rejected',
    );
    const compatibility = this.engines.compatibility.check({
      policy: schema.compatibilityPolicy,
      candidate: parsed.schema,
      history: versions
        .filter(isActive)
        .map((v) => ({ version: v.version, schema: this.parse(schema, v).schema })),
    });
    const governance = await this.#govern(session, {
      stage: 'version.submit',
      schema,
      version: { number, changelog: input.changelog ?? '' },
      model: parsed.schema,
      compatibility,
    });
    const reasons = governance.violations
      .filter((v) => v.enforcement === 'require_approval')
      .map((v) => `${v.policyName}: ${v.message}`);
    // An approval policy for breaking changes replaces the hard stop with a review.
    const reviewed = governance.violations.some(
      (v) => v.policyType === 'breaking_changes' && v.enforcement === 'require_approval',
    );
    let refusal: EventSchemaError | null = null;
    if (!governance.allowed) refusal = governanceError(governance);
    else if (!compatibility.compatible && !reviewed) {
      refusal = new EventSchemaError('COMPATIBILITY_VIOLATION', compatibility.summary, {
        details: { compatibility },
        hint: 'Change the schema as recommended, or choose another compatibility policy for this schema.',
      });
    }
    return { parsed, number, identical, compatibility, governance, reasons, refusal };
  }

  async #submit(session: StoreSession, schemaId: string, input: SubmitInput): Promise<SubmissionResult> {
    // The lock keeps two simultaneous submissions from receiving the same version number.
    const schema = await session.lockSchema(schemaId);
    if (!schema || schema.status === 'deleted')
      throw new EventSchemaError('UNKNOWN_SCHEMA', 'The schema does not exist');
    const versions = await session.versions.list({ where: { schemaId } });
    const evaluation = await this.#evaluate(session, schema, versions, input);
    const { parsed, number, identical, compatibility, governance, reasons, refusal } = evaluation;
    if (identical) {
      const approval =
        identical.state === 'pending_approval'
          ? await session.approvals.find({ schemaId, version: identical.version })
          : null;
      return { schema, version: identical, created: false, compatibility: null, governance: null, approval };
    }
    if (refusal) throw refusal;

    const now = this.now();
    const pending = reasons.length > 0;
    const version = await session.versions.insert({
      id: createId('ver'),
      schemaId,
      version: number,
      state: pending ? 'pending_approval' : 'published',
      source: input.source,
      formatOptions: input.formatOptions ?? {},
      fingerprint: parsed.fingerprint,
      changelog: input.changelog ?? '',
      createdBy: this.context.actor.name,
      createdAt: now,
      publishedAt: pending ? null : now,
      deprecation: null,
    });
    await session.checks.insert(this.#checkRecord(schemaId, number, compatibility));
    let approval: ApprovalRecord | null = null;
    if (pending) {
      approval = await session.approvals.insert({
        id: createId('apr'),
        schemaId,
        version: number,
        state: 'pending',
        reasons,
        requesterId: this.context.actor.id,
        requestedBy: this.context.actor.name,
        requestedAt: now,
        decidedBy: null,
        decidedAt: null,
        comment: null,
      });
    }
    const updated = await refresh(session, schema, now);
    await this.audit(session, pending ? 'version.submitted' : 'version.published', target(schema), {
      version: number,
      compatibility: compatibility.status,
      ...(pending ? { reasons } : {}),
    });
    return { schema: updated, version, created: true, compatibility, governance, approval };
  }

  /** Keeps refused submissions visible: the failed transaction is gone, so the refusal is stored separately. */
  async #recordingRefusals(
    namespace: string,
    name: string,
    work: (session: StoreSession) => Promise<SubmissionResult>,
  ): Promise<SubmissionResult> {
    try {
      return await this.transaction(work);
    } catch (error) {
      const refused =
        EventSchemaError.is(error, 'COMPATIBILITY_VIOLATION') ||
        EventSchemaError.is(error, 'GOVERNANCE_VIOLATION');
      if (refused) {
        await this.transaction(async (session) => {
          const schema = await session.schemas.find({ namespace, name });
          const report = (error.details as { compatibility?: CompatibilityReport }).compatibility;
          if (schema && report) await session.checks.insert(this.#checkRecord(schema.id, null, report));
          await this.audit(
            session,
            'version.refused',
            { type: 'schema', id: schema?.id ?? '', name: formatEventRef({ namespace, name }) },
            {
              code: error.code,
              message: error.message,
            },
          );
        });
      }
      throw error;
    }
  }

  #checkRecord(
    schemaId: string,
    version: number | null,
    report: CompatibilityReport,
  ): CompatibilityCheckRecord {
    return {
      id: createId('chk'),
      schemaId,
      version,
      policy: report.policy,
      status: report.status,
      compatible: report.compatible,
      against: report.checks.map((c) => c.against),
      report: report as unknown as JsonValue,
      createdBy: this.context.actor.name,
      createdAt: this.now(),
    };
  }

  async #govern(
    session: StoreSession,
    subject: Omit<GovernanceSubject, 'schema'> & { schema: SchemaRecord },
  ): Promise<GovernanceResult> {
    const policies = await session.policies.list();
    const { namespace, name, format, description, owner, tags, metadata, compatibilityPolicy } =
      subject.schema;
    return this.engines.governance.evaluate(policies, {
      ...subject,
      schema: { namespace, name, format, description, owner, tags, metadata, compatibilityPolicy },
    });
  }

  // --- reading ----------------------------------------------------------------------------------------

  async get(identifier: SchemaIdentifier): Promise<SchemaRecord> {
    this.require('read');
    return this.transaction((session) => findSchema(session, identifier));
  }

  async list(query: Omit<SchemaSearch, 'limit' | 'after'> & PageQuery = {}): Promise<Page<SchemaRecord>> {
    this.require('read');
    const limit = pageSize(query.limit);
    const { cursor, ...filter } = query;
    const after = cursor ? (decodeCursor(cursor) as { name: string; id: string }) : undefined;
    const rows = await this.transaction((s) =>
      s.searchSchemas({ ...filter, limit: limit + 1, ...(after ? { after } : {}) }),
    );
    return toPage(rows, limit, (row) => ({ name: row.name, id: row.id }));
  }

  /** Newest first. */
  async versions(identifier: SchemaIdentifier, query: PageQuery = {}): Promise<Page<SchemaVersionRecord>> {
    this.require('read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const { id: schemaId } = await findSchema(session, identifier);
      const after = query.cursor ? { after: decodeCursor(query.cursor) as string } : {};
      const rows = await session.versions.list({
        where: { schemaId },
        order: 'desc',
        limit: limit + 1,
        ...after,
      });
      return toPage(rows, limit, (row) => row.id);
    });
  }

  async version(
    identifier: SchemaIdentifier,
    version: number | 'latest' = 'latest',
  ): Promise<{ schema: SchemaRecord; version: SchemaVersionRecord }> {
    this.require('read');
    return this.transaction((session) => this.#loadVersion(session, identifier, version));
  }

  async versionDetail(
    identifier: SchemaIdentifier,
    version: number | 'latest' = 'latest',
  ): Promise<VersionDetail> {
    const found = await this.version(identifier, version);
    const { schema } = this.parse(found.schema, found.version);
    return { ...found, fields: summariseFields(schema), diagnostics: schema.diagnostics };
  }

  /** Parses a source and lists its fields. Nothing is stored. */
  inspect(input: { source: string; format?: string; formatOptions?: FormatOptions }): Inspection {
    this.require('read');
    const { formats } = this.engines;
    const adapter = input.format ? formats.get(input.format) : formats.detect(input.source);
    if (!adapter) throw new EventSchemaError('INVALID_INPUT', 'The schema format could not be recognised');
    const entries = formats.listEntries(adapter.id, input.source);
    const options = input.formatOptions ?? entries[0]?.options;
    const { schema, fingerprint } = formats.parse(adapter.id, input.source, options);
    return {
      format: adapter.id,
      name: schema.name ?? null,
      description: schema.description ?? null,
      fingerprint,
      fields: summariseFields(schema),
      diagnostics: schema.diagnostics,
      entries,
    };
  }

  async #loadVersion(session: StoreSession, identifier: SchemaIdentifier, version: number | 'latest') {
    const schema = await findSchema(session, identifier);
    const number = version === 'latest' ? schema.latestVersion : version;
    const record =
      number === null ? null : await session.versions.find({ schemaId: schema.id, version: number });
    if (!record) {
      throw new EventSchemaError(
        'VERSION_NOT_FOUND',
        number === null
          ? `${formatEventRef(schema)} has no published version yet`
          : `${formatEventRef(schema)} has no version ${number}`,
        { details: { latestVersion: schema.latestVersion } },
      );
    }
    return { schema, version: record };
  }

  /** Every event that a schema or a service refers to. */
  async events(
    query: PageQuery & { namespace?: string } = {},
  ): Promise<Page<EventRecord & { schema: SchemaRecord | null }>> {
    this.require('read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const rows = await session.events.list({
        ...(query.namespace ? { where: { namespace: query.namespace } } : {}),
        ...(query.cursor ? { after: decodeCursor(query.cursor) as string } : {}),
        limit: limit + 1,
      });
      const page = toPage(rows, limit, (row) => row.id);
      const schemas =
        page.data.length > 0
          ? await session.schemas.list({ where: { name: page.data.map((e) => e.name) } })
          : [];
      const bySchema = new Map(
        schemas.filter((s) => s.status !== 'deleted').map((s) => [`${s.namespace}/${s.name}`, s]),
      );
      return {
        ...page,
        data: page.data.map((e) => ({ ...e, schema: bySchema.get(`${e.namespace}/${e.name}`) ?? null })),
      };
    });
  }

  parse(
    schema: Pick<SchemaRecord, 'format'>,
    version: Pick<SchemaVersionRecord, 'source' | 'formatOptions'>,
  ): ParsedSchema {
    return this.engines.formats.parse(schema.format, version.source, version.formatOptions);
  }

  /** Resolves versions for an `EventValidator`. Versions awaiting approval cannot be used for validation. */
  resolver(): SchemaResolver {
    return {
      resolve: async (ref: SchemaRef): Promise<ResolvedSchema | null> => {
        const identifier = ref.id ?? ref.event;
        if (!identifier) throw new EventSchemaError('INVALID_INPUT', 'Name a schema by id or by event');
        try {
          const { schema, version } = await this.version(identifier, ref.version);
          if (!isActive(version)) return null;
          return toResolvedSchema(schema, version);
        } catch (error) {
          if (EventSchemaError.is(error, 'UNKNOWN_SCHEMA') || EventSchemaError.is(error, 'VERSION_NOT_FOUND'))
            return null;
          throw error;
        }
      },
    };
  }

  // --- compatibility ----------------------------------------------------------------------------------

  /** Differences between two stored versions. */
  async diff(
    identifier: SchemaIdentifier,
    from: number,
    to: number,
  ): Promise<Comparison & { from: number; to: number; schemaId: string }> {
    this.require('read');
    return this.transaction(async (session) => {
      const { schema, version: before } = await this.#loadVersion(session, identifier, from);
      const { version: after } = await this.#loadVersion(session, schema.id, to);
      const comparison = this.engines.compatibility.compare(
        this.parse(schema, before).schema,
        this.parse(schema, after).schema,
      );
      return { schemaId: schema.id, from, to, ...comparison };
    });
  }

  /**
   * Checks a source, or a stored version, against the versions before it. Without either, the latest
   * version is checked against its predecessors.
   */
  async checkCompatibility(
    identifier: SchemaIdentifier,
    input: {
      source?: string;
      formatOptions?: FormatOptions;
      version?: number;
      policy?: CompatibilityPolicy;
      record?: boolean;
    } = {},
  ): Promise<CompatibilityReport> {
    this.require('read');
    return this.transaction(async (session) => {
      const schema = await findSchema(session, identifier);
      const versions = (await session.versions.list({ where: { schemaId: schema.id } })).filter(
        (v) => v.state !== 'rejected',
      );
      const stored =
        input.source === undefined
          ? await this.#loadVersion(session, schema.id, input.version ?? 'latest')
          : null;
      const candidate = this.parse(
        schema,
        stored?.version ?? { source: input.source!, formatOptions: input.formatOptions ?? {} },
      );
      const history = versions
        .filter((v) => isActive(v) && (!stored || v.version < stored.version.version))
        .map((v) => ({ version: v.version, schema: this.parse(schema, v).schema }));
      const report = this.engines.compatibility.check({
        policy: input.policy ?? schema.compatibilityPolicy,
        candidate: candidate.schema,
        history,
      });
      if (input.record)
        await session.checks.insert(this.#checkRecord(schema.id, stored?.version.version ?? null, report));
      return report;
    });
  }

  async checks(
    identifier: SchemaIdentifier | null,
    query: PageQuery & { compatible?: boolean } = {},
  ): Promise<Page<Named<CompatibilityCheckRecord>>> {
    this.require('read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const schemaId = identifier === null ? undefined : (await findSchema(session, identifier)).id;
      const rows = await session.checks.list({
        where: {
          ...(schemaId ? { schemaId } : {}),
          ...(query.compatible === undefined ? {} : { compatible: query.compatible }),
        },
        order: 'desc',
        limit: limit + 1,
        ...(query.cursor ? { after: decodeCursor(query.cursor) as string } : {}),
      });
      return this.#withSchemas(
        session,
        toPage(rows, limit, (row) => row.id),
      );
    });
  }

  // --- approval ---------------------------------------------------------------------------------------

  async approvals(
    query: PageQuery & { state?: ApprovalRecord['state'] } = {},
  ): Promise<Page<Named<ApprovalRecord>>> {
    this.require('read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const rows = await session.approvals.list({
        ...(query.state ? { where: { state: query.state } } : {}),
        order: 'desc',
        limit: limit + 1,
        ...(query.cursor ? { after: decodeCursor(query.cursor) as string } : {}),
      });
      return this.#withSchemas(
        session,
        toPage(rows, limit, (row) => row.id),
      );
    });
  }

  /** Adds the names, so that a list can be read without loading each schema. */
  async #withSchemas<T extends { schemaId: string }>(
    session: StoreSession,
    page: Page<T>,
  ): Promise<Page<Named<T>>> {
    const ids = [...new Set(page.data.map((row) => row.schemaId))];
    const schemas = new Map(
      (ids.length > 0 ? await session.schemas.list({ where: { id: ids } }) : []).map((s) => [s.id, s]),
    );
    return {
      ...page,
      data: page.data.map((row) => {
        const { namespace = '', name = '', status = 'deleted' } = schemas.get(row.schemaId) ?? {};
        return { ...row, schema: { namespace, name, status } };
      }),
    };
  }

  async decide(
    approvalId: string,
    decision: 'approve' | 'reject',
    comment?: string,
  ): Promise<SchemaVersionRecord> {
    this.require('schema:approve');
    return this.transaction(async (session) => {
      const found = await session.approvals.get(approvalId);
      if (!found) throw notFound(`Approval ${approvalId}`);
      const schema = await session.lockSchema(found.schemaId);
      // Read again under the lock, in case someone else decided in the meantime.
      const approval = (await session.approvals.get(approvalId))!;
      if (!schema || schema.status === 'deleted')
        throw new EventSchemaError('INVALID_STATE', 'The schema was deleted');
      if (approval.state !== 'pending')
        throw new EventSchemaError('INVALID_STATE', `The request was already ${approval.state}`);
      const { settings } = await session.organisation();
      if (decision === 'approve') {
        if (approval.requesterId === this.context.actor.id && !settings.allowSelfApproval) {
          throw new EventSchemaError('FORBIDDEN', 'You cannot approve your own submission');
        }
        if (schema.latestVersion !== null && schema.latestVersion > approval.version) {
          throw new EventSchemaError(
            'INVALID_STATE',
            `Version ${schema.latestVersion} was published after version ${approval.version} was submitted`,
            {
              hint: 'Reject this version and submit it again, so that it is checked against the latest one.',
            },
          );
        }
      }
      const now = this.now();
      const approved = decision === 'approve';
      await session.approvals.update(approvalId, {
        state: approved ? 'approved' : 'rejected',
        decidedBy: this.context.actor.name,
        decidedAt: now,
        comment: comment ?? null,
      });
      const version = (await session.versions.find({ schemaId: schema.id, version: approval.version }))!;
      const updated = await session.versions.update(
        version.id,
        approved ? { state: 'published', publishedAt: now } : { state: 'rejected' },
      );
      await refresh(session, schema, now);
      await this.audit(session, approved ? 'version.approved' : 'version.rejected', target(schema), {
        version: approval.version,
        comment: comment ?? null,
      });
      return updated!;
    });
  }

  // --- lifecycle --------------------------------------------------------------------------------------

  async update(identifier: SchemaIdentifier, input: UpdateInput): Promise<SchemaRecord> {
    this.require('schema:write');
    return this.transaction(async (session) => {
      const schema = await findSchema(session, identifier);
      const patch: Partial<SchemaRecord> = Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      );
      if (input.tags) patch.tags = [...new Set(input.tags)].sort();
      // Loosening the policy would let a breaking change through without review, so it takes more than write access.
      if (input.compatibilityPolicy && input.compatibilityPolicy !== schema.compatibilityPolicy)
        this.require('schema:approve');
      const governance = await this.#govern(session, {
        stage: 'schema.update',
        schema: { ...schema, ...patch },
      });
      if (!governance.allowed) throw governanceError(governance);
      const updated = (await session.schemas.update(schema.id, { ...patch, updatedAt: this.now() }))!;
      await this.audit(session, 'schema.updated', target(schema), { changed: Object.keys(patch) });
      return updated;
    });
  }

  async deprecateVersion(
    identifier: SchemaIdentifier,
    version: number,
    input: DeprecationInput = {},
  ): Promise<{ version: SchemaVersionRecord; governance: GovernanceResult }> {
    this.require('schema:deprecate');
    return this.transaction(async (session) => {
      const { schema, version: record } = await this.#loadVersion(session, identifier, version);
      if (!isActive(record))
        throw new EventSchemaError(
          'INVALID_STATE',
          `Version ${version} is ${record.state.replace('_', ' ')} and cannot be deprecated`,
        );
      const { deprecation, governance } = await this.#planDeprecation(session, schema, version, input);
      const updated = (await session.versions.update(record.id, { state: 'deprecated', deprecation }))!;
      await refresh(session, schema, this.now());
      await this.audit(session, 'version.deprecated', target(schema), {
        version,
        deprecation: deprecation as unknown as JsonObject,
      });
      return { version: updated, governance };
    });
  }

  async #planDeprecation(
    session: StoreSession,
    schema: SchemaRecord,
    version: number,
    input: DeprecationInput,
  ) {
    const { replacementVersion = null, migrationPlan = null, sunsetAt = null, message = '' } = input;
    if (replacementVersion !== null) {
      const replacement = await session.versions.find({ schemaId: schema.id, version: replacementVersion });
      if (replacementVersion === version || replacement?.state !== 'published') {
        throw new EventSchemaError(
          'INVALID_INPUT',
          `Version ${replacementVersion} cannot replace version ${version}: it is not another published version`,
        );
      }
    }
    const deprecation: Deprecation = {
      message,
      migrationPlan,
      replacementVersion,
      sunsetAt,
      deprecatedAt: this.now(),
      deprecatedBy: this.context.actor.name,
    };
    const governance = await this.#govern(session, {
      stage: 'version.deprecate',
      schema,
      version: { number: version, changelog: '' },
      deprecation,
    });
    if (!governance.allowed) throw governanceError(governance);
    return { deprecation, governance };
  }

  /** Withdraws the deprecation of a version. */
  async restoreVersion(identifier: SchemaIdentifier, version: number): Promise<SchemaVersionRecord> {
    this.require('schema:deprecate');
    return this.transaction(async (session) => {
      const { schema, version: record } = await this.#loadVersion(session, identifier, version);
      if (record.state !== 'deprecated')
        throw new EventSchemaError('INVALID_STATE', `Version ${version} is not deprecated`);
      const updated = (await session.versions.update(record.id, { state: 'published', deprecation: null }))!;
      await refresh(session, schema, this.now());
      await this.audit(session, 'version.restored', target(schema), { version });
      return updated;
    });
  }

  /** Deprecates every version, which retires the event as a whole. */
  async deprecate(identifier: SchemaIdentifier, input: DeprecationInput = {}): Promise<SchemaRecord> {
    this.require('schema:deprecate');
    return this.transaction(async (session) => {
      const schema = await findSchema(session, identifier);
      const versions = await session.versions.list({ where: { schemaId: schema.id, state: 'published' } });
      for (const version of versions) {
        const { deprecation } = await this.#planDeprecation(session, schema, version.version, {
          ...input,
          replacementVersion: null,
        });
        await session.versions.update(version.id, { state: 'deprecated', deprecation });
      }
      const updated = await refresh(session, schema, this.now());
      await this.audit(session, 'schema.deprecated', target(schema), {
        versions: versions.map((v) => v.version),
      });
      return updated;
    });
  }

  /**
   * Marks a schema as deleted. Refused while services are known to depend on it. The record stays
   * recoverable until it is purged.
   */
  async delete(identifier: SchemaIdentifier): Promise<void> {
    this.require('schema:delete');
    await this.transaction(async (session) => {
      const schema = await findSchema(session, identifier);
      const { settings } = await session.organisation();
      if (
        settings.deletionRequiresDeprecation &&
        schema.status !== 'deprecated' &&
        schema.latestVersion !== null
      ) {
        throw new EventSchemaError(
          'INVALID_STATE',
          `${formatEventRef(schema)} must be deprecated before it can be deleted`,
        );
      }
      const where = { namespace: schema.namespace, event: schema.name };
      const since = new Date(
        this.engines.now().getTime() - settings.staleAfterHours * 3_600_000,
      ).toISOString();
      const [declarations, observations] = [
        await session.declarations.list({ where }),
        await session.observations.list({ where }),
      ];
      const users = [
        ...declarations.map((d) => d.serviceId),
        ...observations.filter((o) => o.lastSeenAt >= since).map((o) => o.serviceId),
      ];
      if (users.length > 0) {
        const services = await session.services.list({ where: { id: [...new Set(users)] } });
        throw new EventSchemaError(
          'CONFLICT',
          `${formatEventRef(schema)} is still used by ${services
            .map((s) => s.name)
            .sort()
            .join(', ')}`,
          {
            hint: 'Remove the declared dependencies, and wait until no usage has been reported recently.',
          },
        );
      }
      await session.schemas.update(schema.id, {
        status: 'deleted',
        deletedAt: this.now(),
        updatedAt: this.now(),
      });
      await this.audit(session, 'schema.deleted', target(schema));
    });
  }

  async restore(id: string): Promise<SchemaRecord> {
    this.require('schema:delete');
    return this.transaction(async (session) => {
      const schema = await session.schemas.get(id);
      if (schema?.status !== 'deleted') throw notFound(`Deleted schema ${id}`);
      const active = await session.schemas.update(id, { status: 'active', deletedAt: null });
      const updated = await refresh(session, active!, this.now());
      await this.audit(session, 'schema.restored', target(schema));
      return updated;
    });
  }

  /** Permanently removes a deleted schema once the retention period is over. Cannot be undone. */
  async purge(id: string): Promise<void> {
    this.require('schema:purge');
    await this.transaction(async (session) => {
      const schema = await session.schemas.get(id);
      if (!schema?.deletedAt) throw notFound(`Deleted schema ${id}`);
      const { settings } = await session.organisation();
      const purgeableAt = Date.parse(schema.deletedAt) + settings.deletionRetentionDays * 86_400_000;
      if (this.engines.now().getTime() < purgeableAt) {
        throw new EventSchemaError(
          'INVALID_STATE',
          `${formatEventRef(schema)} can be purged from ${new Date(purgeableAt).toISOString()}`,
        );
      }
      await session.purgeSchema(id);
      await this.audit(session, 'schema.purged', target(schema));
    });
  }

  // --- namespaces -------------------------------------------------------------------------------------

  async namespaces(): Promise<Array<Namespace & { schemas: number }>> {
    this.require('read');
    return this.transaction(async (session) => {
      const out = [];
      for (const namespace of await session.namespaces.list()) {
        out.push({
          ...namespace,
          schemas: await session.schemas.count({
            namespace: namespace.name,
            status: ['active', 'deprecated'],
          }),
        });
      }
      return out;
    });
  }

  async saveNamespace(
    name: string,
    input: {
      description?: string;
      owner?: string | null;
      compatibilityPolicy?: CompatibilityPolicy | null;
      project?: string;
    },
  ): Promise<Namespace> {
    this.require('namespace:write');
    assertSlug(name, 'Namespace');
    return this.transaction(async (session) => {
      const namespace = await ensureNamespace(session, name, this.now());
      const { project: slug, ...patch } = input;
      const project = slug === undefined ? null : await session.projects.find({ slug });
      if (slug !== undefined && !project) throw notFound(`Project "${slug}"`);
      const updated = (await session.namespaces.update(namespace.id, {
        ...patch,
        ...(project ? { projectId: project.id } : {}),
      }))!;
      await this.audit(
        session,
        'namespace.saved',
        { type: 'namespace', id: updated.id, name },
        { changed: Object.keys(input) },
      );
      return updated;
    });
  }
}

export const target = (schema: SchemaRecord) => ({
  type: 'schema',
  id: schema.id,
  name: formatEventRef(schema),
});

function governanceError(governance: GovernanceResult): EventSchemaError {
  const blocking = governance.violations.filter((v) => v.enforcement === 'block');
  return new EventSchemaError('GOVERNANCE_VIOLATION', blocking.map((v) => v.message).join(' '), {
    details: { governance },
    hint: blocking.map((v) => v.remediation).join(' '),
  });
}

/** Derives status and latest version from the versions. A deprecated version is latest only if all are. */
async function refresh(session: StoreSession, schema: SchemaRecord, now: string): Promise<SchemaRecord> {
  const versions = await session.versions.list({
    where: { schemaId: schema.id, state: ['published', 'deprecated'] },
  });
  const published = versions.filter((v) => v.state === 'published');
  const pool = published.length > 0 ? published : versions;
  return (await session.schemas.update(schema.id, {
    latestVersion: pool.length > 0 ? Math.max(...pool.map((v) => v.version)) : null,
    status: versions.length > 0 && published.length === 0 ? 'deprecated' : 'active',
    updatedAt: now,
  }))!;
}

export async function ensureNamespace(session: StoreSession, name: string, now: string): Promise<Namespace> {
  const existing = await session.namespaces.find({ name });
  if (existing) return existing;
  const project = await session.projects.find({ slug: 'default' });
  if (!project) throw new EventSchemaError('INVALID_STATE', 'The organisation has no default project');
  return session.namespaces.insertIfAbsent({
    id: createId('ns'),
    projectId: project.id,
    name,
    description: '',
    owner: null,
    compatibilityPolicy: null,
    createdAt: now,
  });
}

/** Makes sure that an event, and the namespace it lives in, can be referred to. */
export async function ensureEvent(
  session: StoreSession,
  namespace: string,
  name: string,
  now: string,
): Promise<void> {
  if (await session.events.find({ namespace, name })) return;
  await ensureNamespace(session, namespace, now);
  await session.events.insertIfAbsent({ id: createId('evt'), namespace, name, createdAt: now });
}
