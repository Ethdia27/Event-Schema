import { COMPATIBILITY_POLICIES, type JsonValue as Json, METADATA_FIELDS, ROLES } from '@eventschema/core';
import { z } from 'zod';

/** Gives a schema a name in the OpenAPI document. */
const named = <T extends z.ZodType>(id: string, schema: T): T => {
  z.globalRegistry.add(schema, { id });
  return schema;
};

// --- building blocks --------------------------------------------------------------------------------------

export const Policy = named('CompatibilityPolicy', z.enum(COMPATIBILITY_POLICIES));
export const RoleName = named('Role', z.enum(ROLES));
export const DependencyRole = z.enum(['producer', 'consumer']);
const Kind = z.enum(['production', 'staging', 'development', 'test']);
const Enforcement = z.enum(['block', 'require_approval', 'warn', 'off']);
const Verdict = z.enum(['compatible', 'warning', 'unknown', 'incompatible']);
const Severity = z.enum(['critical', 'high', 'medium', 'low', 'info']);
export const Outcome = z.enum([
  'valid',
  'invalid_payload',
  'unknown_schema',
  'deprecated_schema',
  'unsupported_format',
  'compatibility_violation',
]);
const Time = z.iso.datetime();
const JsonValue: z.ZodType<Json> = named(
  'JsonValue',
  z.lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(JsonValue),
      z.record(z.string(), JsonValue),
    ]),
  ),
);
const JsonObject = z.record(z.string(), JsonValue);
const VersionNumber = z.int().min(1);
const FormatOptions = z.record(z.string(), z.union([z.string(), z.boolean()]));
const Source = z
  .union([z.string().min(1), z.record(z.string(), z.unknown())])
  .transform((v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2)))
  .describe('The schema as text. JSON-based schemas may also be sent as an object.');

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().describe('Records per page. Defaults to 50.'),
  cursor: z.string().max(1000).optional().describe('`nextCursor` of the previous page.'),
});
const page = <T extends z.ZodType>(id: string, item: T) =>
  named(id, z.object({ data: z.array(item), nextCursor: z.string().nullable() }));

export const ErrorResponse = named(
  'Error',
  z.object({
    error: z.object({
      code: z.string().describe('Stable identifier of the problem.'),
      message: z.string(),
      details: z.unknown(),
      hint: z.string().nullable().describe('What to do about it.'),
      requestId: z.string(),
    }),
  }),
);

// --- schemas ----------------------------------------------------------------------------------------------

export const Schema = named(
  'Schema',
  z.object({
    id: z.string(),
    namespace: z.string(),
    name: z.string(),
    format: z.string(),
    description: z.string(),
    owner: z.string().nullable(),
    compatibilityPolicy: Policy,
    tags: z.array(z.string()),
    metadata: JsonObject,
    status: z.enum(['active', 'deprecated', 'deleted']),
    latestVersion: z.int().nullable(),
    createdBy: z.string(),
    createdAt: Time,
    updatedAt: Time,
    deletedAt: Time.nullable(),
  }),
);
const Deprecation = z.object({
  message: z.string(),
  migrationPlan: z.string().nullable(),
  replacementVersion: z.int().nullable(),
  sunsetAt: z.string().nullable(),
  deprecatedAt: Time,
  deprecatedBy: z.string(),
});
export const Version = named(
  'SchemaVersion',
  z.object({
    id: z.string(),
    schemaId: z.string(),
    version: z.int(),
    state: z.enum(['pending_approval', 'published', 'deprecated', 'rejected']),
    source: z.string(),
    formatOptions: FormatOptions,
    fingerprint: z.string(),
    changelog: z.string(),
    createdBy: z.string(),
    createdAt: Time,
    publishedAt: Time.nullable(),
    deprecation: Deprecation.nullable(),
  }),
);
const Diagnostic = z.object({
  severity: z.enum(['info', 'warning']),
  code: z.string(),
  message: z.string(),
  path: z.string().optional(),
});
export const SchemaField = named(
  'SchemaField',
  z.object({
    path: z.string(),
    name: z.string(),
    type: z.string(),
    required: z.boolean(),
    nullable: z.boolean(),
    deprecated: z.boolean(),
    description: z.string().nullable(),
    depth: z.int(),
  }),
);
export const VersionDetail = named(
  'SchemaVersionDetail',
  z.object({
    schema: Schema,
    version: Version,
    fields: z.array(SchemaField),
    diagnostics: z.array(Diagnostic),
  }),
);
export const Inspection = named(
  'Inspection',
  z.object({
    format: z.string(),
    name: z.string().nullable(),
    description: z.string().nullable(),
    fingerprint: z.string(),
    fields: z.array(SchemaField),
    diagnostics: z.array(Diagnostic),
    entries: z
      .array(z.object({ name: z.string(), description: z.string().optional(), options: FormatOptions }))
      .describe('Events in a source that describes several.'),
  }),
);

const Ruling = z.object({ verdict: Verdict, rule: z.string(), reason: z.string() });
const Change = named(
  'Change',
  z.object({
    id: z.string(),
    category: z.string(),
    severity: Severity,
    path: z.string(),
    affectedFields: z.array(z.string()),
    affectedFieldsOmitted: z.int(),
    summary: z.string(),
    backward: Ruling,
    forward: Ruling,
    before: JsonValue.optional(),
    after: JsonValue.optional(),
    explanation: z.string(),
    recommendation: z.string(),
    confidence: z.enum(['certain', 'inferred']),
  }),
);
const DirectionName = z.enum(['backward', 'forward']);
export const CompatibilityReport = named(
  'CompatibilityReport',
  z.object({
    policy: Policy,
    status: z.enum([
      'compatible',
      'compatible_with_warnings',
      'review_required',
      'incompatible',
      'not_enforced',
    ]),
    compatible: z.boolean(),
    changes: z.array(Change),
    checks: z.array(
      z.object({
        against: z.int(),
        backward: Verdict,
        forward: Verdict,
        satisfiesPolicy: z.boolean(),
        changes: z.array(Change),
      }),
    ),
    violations: z.array(
      z.object({
        against: z.int(),
        direction: DirectionName,
        changeId: z.string(),
        category: z.string(),
        path: z.string(),
        verdict: Verdict,
        rule: z.string(),
        reason: z.string(),
      }),
    ),
    summary: z.string(),
    caveat: z.string().describe('What the verdict does not tell you.'),
  }),
);
export const Diff = named(
  'Diff',
  z.object({
    schemaId: z.string(),
    from: z.int(),
    to: z.int(),
    changes: z.array(Change),
    backward: Verdict,
    forward: Verdict,
  }),
);
export const GovernanceResult = named(
  'GovernanceResult',
  z.object({
    stage: z.string(),
    allowed: z.boolean(),
    requiresApproval: z.boolean(),
    evaluated: z.array(z.string()),
    violations: z.array(
      z.object({
        policyId: z.string(),
        policyName: z.string(),
        policyType: z.string(),
        enforcement: Enforcement,
        explanation: z.string(),
        message: z.string(),
        path: z.string().optional(),
        remediation: z.string(),
      }),
    ),
  }),
);
export const Approval = named(
  'Approval',
  z.object({
    id: z.string(),
    schemaId: z.string(),
    version: z.int(),
    state: z.enum(['pending', 'approved', 'rejected']),
    reasons: z.array(z.string()),
    requesterId: z.string(),
    requestedBy: z.string(),
    requestedAt: Time,
    decidedBy: z.string().nullable(),
    decidedAt: Time.nullable(),
    comment: z.string().nullable(),
  }),
);
const SchemaName = z.object({
  namespace: z.string(),
  name: z.string(),
  status: z.enum(['active', 'deprecated', 'deleted']),
});
export const ApprovalPage = page('ApprovalPage', Approval.extend({ schema: SchemaName }));
export const Submission = named(
  'Submission',
  z.object({
    schema: Schema,
    version: Version,
    created: z.boolean().describe('False when the same content was already registered.'),
    compatibility: CompatibilityReport.nullable(),
    governance: GovernanceResult.nullable(),
    approval: Approval.nullable(),
  }),
);
export const Proposal = named(
  'Proposal',
  z.object({
    outcome: z.enum(['unchanged', 'would_publish', 'would_need_approval', 'would_be_rejected']),
    reasons: z.array(z.string()),
    version: z.int(),
    compatibility: CompatibilityReport.nullable(),
    governance: GovernanceResult.nullable(),
  }),
);
export const Check = named(
  'CompatibilityCheck',
  z.object({
    id: z.string(),
    schemaId: z.string(),
    version: z.int().nullable(),
    policy: Policy,
    status: z.string(),
    compatible: z.boolean(),
    against: z.array(z.int()),
    report: JsonValue,
    createdBy: z.string(),
    createdAt: Time,
  }),
);
export const SchemaPage = page('SchemaPage', Schema);
export const VersionPage = page('SchemaVersionPage', Version);
export const CheckPage = page('CompatibilityCheckPage', Check.extend({ schema: SchemaName }));

const Text = z.string().max(10_000);
const Label = z.string().min(1).max(200);
const Descriptive = {
  description: Text.optional(),
  owner: Label.nullable().optional(),
  tags: z.array(Label).max(50).optional(),
  metadata: JsonObject.optional(),
};
export const SubmitBody = z.object({
  source: Source,
  formatOptions: FormatOptions.optional(),
  changelog: Text.optional(),
});
export const RegisterBody = SubmitBody.extend({
  event: z.string().describe('`order.created` or `commerce/order.created`.'),
  namespace: z.string().optional(),
  format: z.string().optional().describe('Detected from the source when left out.'),
  ...Descriptive,
  compatibilityPolicy: Policy.optional(),
});
export const UpdateBody = z.strictObject({ ...Descriptive, compatibilityPolicy: Policy.optional() });
export const DeprecateBody = z.object({
  message: Text.optional(),
  migrationPlan: Text.nullable().optional(),
  replacementVersion: VersionNumber.nullable().optional(),
  sunsetAt: Time.nullable().optional(),
});
export const CompatibilityBody = z.object({
  source: Source.optional(),
  formatOptions: FormatOptions.optional(),
  version: VersionNumber.optional(),
  policy: Policy.optional(),
});
export const InspectBody = z.object({
  source: Source,
  format: z.string().optional(),
  formatOptions: FormatOptions.optional(),
});
export const GeneratedCode = named(
  'GeneratedCode',
  z.object({
    language: z.string(),
    rootType: z.string(),
    files: z.array(z.object({ path: z.string(), content: z.string() })),
    notes: z.array(z.string()),
  }),
);
export const Target = z.object({ id: z.string(), label: z.string() });
export const Format = z.object({ id: z.string(), label: z.string(), fileExtensions: z.array(z.string()) });

export const Namespace = named(
  'Namespace',
  z.object({
    id: z.string(),
    projectId: z.string(),
    name: z.string(),
    description: z.string(),
    owner: z.string().nullable(),
    compatibilityPolicy: Policy.nullable(),
    createdAt: Time,
  }),
);
export const NamespaceBody = z.object({
  description: Text.optional(),
  owner: Label.nullable().optional(),
  compatibilityPolicy: Policy.nullable().optional(),
  project: z.string().optional(),
});
export const Project = named(
  'Project',
  z.object({ id: z.string(), slug: z.string(), name: z.string(), description: z.string(), createdAt: Time }),
);

// --- events, services and evidence ------------------------------------------------------------------------

export const EventRecord = named(
  'Event',
  z.object({
    id: z.string(),
    namespace: z.string(),
    name: z.string(),
    createdAt: Time,
    schema: Schema.nullable().describe('Null for events that only services mention.'),
  }),
);
export const EventPage = page('EventPage', EventRecord);
const ServiceSummary = z.object({
  id: z.string(),
  name: z.string(),
  application: z.string().nullable(),
  owner: z.string().nullable(),
});
const Evidence = z
  .enum(['declared', 'observed', 'both'])
  .describe('`declared` means that someone said so, `observed` that telemetry shows it.');
const Health = z.enum(['healthy', 'failing', 'stale', 'unknown']);
export const Dependency = named(
  'Dependency',
  z.object({
    service: ServiceSummary,
    namespace: z.string(),
    event: z.string(),
    role: DependencyRole,
    environment: z.string(),
    environmentKind: Kind,
    evidence: Evidence,
    declared: z.object({ version: z.int().nullable(), declaredBy: z.string(), declaredAt: Time }).nullable(),
    observed: z.array(
      z.object({
        version: z.int().nullable(),
        messageCount: z.int(),
        errorCount: z.int(),
        firstSeenAt: Time,
        lastSeenAt: Time,
      }),
    ),
    activeVersions: z.array(z.int()),
    health: z.object({ status: Health, reason: z.string() }),
  }),
);
export const DependencyList = named('DependencyList', z.object({ data: z.array(Dependency) }));
export const EventDetail = named(
  'EventDetail',
  z.object({
    namespace: z.string(),
    name: z.string(),
    schema: Schema.nullable(),
    versions: z.array(Version.omit({ source: true })),
    producers: z.array(Dependency),
    consumers: z.array(Dependency),
  }),
);
export const Service = named(
  'Service',
  ServiceSummary.extend({
    description: z.string(),
    tags: z.array(z.string()),
    metadata: JsonObject,
    origin: z.enum(['registered', 'observed']),
    createdAt: Time,
    updatedAt: Time,
  }),
);
export const ServicePage = page('ServicePage', Service);
export const ServiceBody = z.object({
  name: z.string(),
  application: Label.nullable().optional(),
  ...Descriptive,
});
export const DeclarationBody = z.object({
  environment: z.string(),
  dependencies: z
    .array(
      z.object({ event: z.string(), role: DependencyRole, version: VersionNumber.nullable().optional() }),
    )
    .max(1000),
  replace: z
    .boolean()
    .optional()
    .describe('Withdraw declarations of this service and environment that are not listed.'),
});
export const Declaration = named(
  'Declaration',
  z.object({
    id: z.string(),
    serviceId: z.string(),
    namespace: z.string(),
    event: z.string(),
    role: DependencyRole,
    environment: z.string(),
    version: z.int().nullable(),
    declaredBy: z.string(),
    declaredAt: Time,
  }),
);
export const Environment = named(
  'Environment',
  z.object({ id: z.string(), name: z.string(), kind: Kind, createdAt: Time }),
);
export const EnvironmentBody = z.object({ kind: Kind });
export const UsageBody = z.object({
  service: z.string(),
  application: Label.optional(),
  environment: z.string(),
  items: z
    .array(
      z.object({
        event: z.string(),
        role: DependencyRole,
        version: VersionNumber.nullable().optional(),
        messageCount: z.int(),
        errorCount: z.int().optional(),
        at: z.string().optional(),
      }),
    )
    .max(1000),
});
export const UsageReceipt = named(
  'UsageReceipt',
  z.object({ accepted: z.int(), rejected: z.array(z.object({ index: z.int(), reason: z.string() })) }),
);
const Day = z.string().describe('In UTC, for example 2026-03-01.');
export const UsageByDay = named(
  'UsageByDay',
  z.object({
    data: z.array(
      z.object({
        day: Day,
        role: DependencyRole,
        messageCount: z.int(),
        errorCount: z.int(),
      }),
    ),
  }),
);
export const UsageTotals = named(
  'UsageTotals',
  z.object({
    data: z.array(
      z.object({
        serviceId: z.string(),
        service: z.string(),
        namespace: z.string(),
        event: z.string(),
        role: DependencyRole,
        environment: z.string(),
        version: z.int().nullable(),
        messageCount: z.int(),
        errorCount: z.int(),
        lastBucket: Time.describe('The last hour with messages.'),
      }),
    ),
  }),
);
export const UsageQuery = z.object({
  event: z.string().optional(),
  service: z.string().optional(),
  since: z.iso.datetime().optional().describe('Defaults to 7 days ago.'),
});
export const UsageHistory = named(
  'UsageHistory',
  z.object({
    data: z.array(
      z.object({
        bucket: Time,
        serviceId: z.string(),
        service: z.string(),
        namespace: z.string(),
        event: z.string(),
        role: DependencyRole,
        environment: z.string(),
        version: z.int().nullable(),
        messageCount: z.int(),
        errorCount: z.int(),
      }),
    ),
  }),
);

const Attribute = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.number()),
  z.array(z.string()),
]);
export const GraphView = named(
  'GraphView',
  z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        type: z.enum(['application', 'service', 'event', 'version', 'environment']),
        label: z.string(),
        attributes: z.record(z.string(), Attribute),
      }),
    ),
    edges: z.array(
      z.object({
        id: z.string(),
        type: z.enum(['produces', 'consumes', 'part_of', 'version_of', 'uses_version', 'runs_in']),
        from: z.string(),
        to: z.string(),
        attributes: z.record(z.string(), Attribute),
      }),
    ),
    nextCursor: z.string().nullable(),
    totalNodes: z.int(),
  }),
);
const EvidenceFilter = z.enum(['declared', 'observed']);
export const EvidenceQuery = z.object({
  environment: z.string().optional(),
  evidence: EvidenceFilter.optional(),
});
export const GraphQuery = EvidenceQuery.extend({
  namespace: z.string().optional(),
  application: z.string().optional(),
  role: DependencyRole.optional(),
  focus: z
    .string()
    .optional()
    .describe('Node to start from, such as `service:svc_1` or `event:default/order.created`.'),
  depth: z.coerce.number().int().min(1).max(10).optional(),
  include: z
    .string()
    .optional()
    .describe('Comma-separated extra node types: application, version, environment.'),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  cursor: z.string().max(1000).optional(),
});
const EventName = z.object({ namespace: z.string(), name: z.string() });
const counted = <T extends z.ZodType>(item: T) => z.object({ total: z.int(), data: z.array(item) });
export const GraphInsights = named(
  'GraphInsights',
  z.object({
    eventsWithoutConsumers: counted(EventName),
    eventsWithoutProducers: counted(EventName),
    unregisteredEvents: counted(EventName),
    outdatedServices: counted(
      z.object({
        service: z.string(),
        event: z.string(),
        role: DependencyRole,
        environment: z.string(),
        usedVersion: z.int(),
        currentVersion: z.int(),
        versionsBehind: z.int(),
      }),
    ),
    deprecatedUsage: counted(
      z.object({
        service: z.string(),
        event: z.string(),
        role: DependencyRole,
        environment: z.string(),
        versions: z.array(z.int()),
      }),
    ),
    cycles: counted(z.array(z.string())),
  }),
);

const FieldProblem = z.object({
  path: z.string(),
  category: z.string(),
  verdict: Verdict,
  reason: z.string(),
  recommendation: z.string(),
});
const ServiceImpact = z.object({
  service: ServiceSummary,
  role: DependencyRole,
  environment: z.string(),
  environmentKind: Kind,
  evidence: Evidence,
  health: Health,
  status: z.enum(['breaks', 'at_risk', 'unknown', 'structurally_compatible']),
  severity: Severity,
  versions: z.array(
    z.object({
      version: z.int(),
      deprecated: z.boolean(),
      verdict: Verdict,
      problems: z.array(FieldProblem),
    }),
  ),
  explanation: z.string(),
});
export const ImpactReport = named(
  'ImpactReport',
  z.object({
    event: EventName,
    proposedVersion: z.int().nullable(),
    baseVersion: z.int().nullable(),
    status: z.enum(['breaking', 'at_risk', 'review_required', 'no_structural_impact_found']),
    severity: Severity,
    summary: z.string(),
    compatibility: CompatibilityReport,
    affected: z.object({ consumers: z.int(), producers: z.int(), services: z.array(z.string()) }),
    consumers: z.array(ServiceImpact),
    producers: z.array(ServiceImpact),
    incompatibleFields: z.array(FieldProblem.extend({ services: z.array(z.string()) })),
    environments: z.array(
      z.object({ environment: z.string(), kind: Kind, breaks: z.int(), atRisk: z.int(), unknown: z.int() }),
    ),
    indirect: z.array(z.object({ service: z.string(), depth: z.int(), path: z.array(z.string()) })),
    migration: z.object({
      order: z.enum(['any_order', 'consumers_first', 'producers_first', 'expand_and_contract']),
      rationale: z.string(),
      steps: z.array(
        z.object({ order: z.int(), title: z.string(), detail: z.string(), services: z.array(z.string()) }),
      ),
    }),
    evidence: z.object({ declaredOnly: z.int(), observedOnly: z.int(), both: z.int() }),
    caveats: z.array(z.string()),
  }),
);
export const ImpactBody = EvidenceQuery.extend({
  version: VersionNumber.optional(),
  source: Source.optional(),
  formatOptions: FormatOptions.optional(),
  policy: Policy.optional(),
});

// --- validation -------------------------------------------------------------------------------------------

const Settings = {
  strictness: z.enum(['lenient', 'standard', 'strict']).optional(),
  onDeprecated: z.enum(['allow', 'warn', 'reject']).optional(),
  failFast: z.boolean().optional(),
  readerVersion: VersionNumber.optional().describe('Version the calling consumer was built against.'),
  maxIssues: z.int().min(1).max(1000).optional(),
};
const MetadataBody = z
  .object({
    values: z.object({
      id: z.string().optional(),
      type: z.string().optional(),
      source: z.string().optional(),
      subject: z.string().optional(),
      time: z.string().optional(),
      schemaRef: z.string().optional(),
      contentType: z.string().optional(),
      correlationId: z.string().optional(),
      traceId: z.string().optional(),
      attributes: z.record(z.string(), z.unknown()).default({}),
    }),
    required: z.array(z.enum(METADATA_FIELDS)).optional(),
    requiredAttributes: z.array(z.string()).optional(),
  })
  .describe('Event metadata, checked separately from the payload.');
export const ValidateBody = z.object({
  payload: z.unknown(),
  version: z.union([VersionNumber, z.literal('latest')]).optional(),
  settings: z.object(Settings).optional(),
  metadata: MetadataBody.optional(),
});
export const BatchBody = z.object({
  items: z
    .array(
      z.object({
        event: z.string(),
        version: z.union([VersionNumber, z.literal('latest')]).optional(),
        payload: z.unknown(),
      }),
    )
    .min(1)
    .max(5000),
  settings: z.object(Settings).optional(),
});
export const StreamQuery = z.object({
  event: z
    .string()
    .optional()
    .describe(
      'Event of every line. Without it, each line must be an object with `event`, `payload` and optionally `version`.',
    ),
  version: z.coerce.number().int().min(1).optional(),
  strictness: z.enum(['lenient', 'standard', 'strict']).optional(),
});
const Issue = z.object({
  path: z.string(),
  code: z.string(),
  message: z.string(),
  severity: z.enum(['error', 'warning']),
  expected: JsonValue.optional(),
  actual: JsonValue.optional(),
});
export const ValidationResult = named(
  'ValidationResult',
  z.object({
    outcome: Outcome,
    valid: z.boolean(),
    message: z.string(),
    schema: z
      .object({
        id: z.string(),
        namespace: z.string(),
        event: z.string(),
        version: z.int(),
        format: z.string(),
        deprecated: z.boolean(),
      })
      .nullable(),
    errors: z.array(Issue),
    warnings: z.array(Issue),
    omittedIssues: z.int(),
    durationMs: z.number(),
  }),
);
export const SingleResult = named(
  'SingleValidationResult',
  ValidationResult.extend({ metadataErrors: z.array(Issue).optional() }),
);
export const BatchResult = named(
  'BatchValidationResult',
  z.object({
    results: z.array(ValidationResult),
    summary: z.object({
      total: z.int(),
      valid: z.int(),
      invalid: z.int(),
      outcomes: z.record(z.string(), z.int()),
    }),
  }),
);
export const ValidationReportBody = z.object({
  items: z
    .array(
      z.object({
        schemaId: z.string(),
        version: VersionNumber,
        outcome: Outcome,
        count: z.int().min(1),
        at: Time.optional(),
      }),
    )
    .max(1000),
});
export const ValidationByDay = named(
  'ValidationByDay',
  z.object({ data: z.array(z.object({ day: Day, outcome: Outcome, count: z.int() })) }),
);
export const ValidationHistoryQuery = z.object({
  since: z.iso.datetime().optional().describe('Defaults to 7 days ago.'),
  schemaId: z.string().optional(),
});
export const ValidationHistory = named(
  'ValidationHistory',
  z.object({
    data: z.array(
      z.object({ bucket: Time, schemaId: z.string(), version: z.int(), outcome: Outcome, count: z.int() }),
    ),
  }),
);

// --- organisation -----------------------------------------------------------------------------------------

const OrganisationSettings = z.object({
  defaultCompatibilityPolicy: Policy,
  allowSelfApproval: z.boolean(),
  deletionRequiresDeprecation: z.boolean(),
  deletionRetentionDays: z.int().min(0).max(3650),
  staleAfterHours: z.int().min(1).max(8760),
  failingErrorRate: z.number().min(0).max(1),
});
export const Organisation = named(
  'Organisation',
  z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    settings: OrganisationSettings,
    createdAt: Time,
  }),
);
export const OrganisationBody = z.strictObject({
  ...OrganisationSettings.partial().shape,
  name: Label.optional(),
});
export const Me = named(
  'Me',
  z.object({
    organisation: Organisation,
    role: RoleName,
    permissions: z.array(z.string()),
    actor: z.object({ type: z.string(), id: z.string(), name: z.string() }),
  }),
);
export const GovernancePolicy = named(
  'GovernancePolicy',
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    type: z.string(),
    config: JsonObject,
    enforcement: Enforcement,
    namespaces: z.array(z.string()),
    createdAt: Time,
    updatedAt: Time,
  }),
);
export const GovernancePolicyBody = z.object({
  type: z.string(),
  description: Text.optional(),
  config: JsonObject.optional(),
  enforcement: Enforcement.optional(),
  namespaces: z.array(z.string()).max(100).optional(),
});
export const PolicyType = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  stages: z.array(z.string()),
  example: JsonObject.describe('A configuration that works, to start from.'),
});
export const Member = named(
  'Member',
  z.object({ id: z.string(), email: z.string(), name: z.string(), role: RoleName, createdAt: Time }),
);
export const MemberBody = z.object({ email: z.email(), name: Label.optional(), role: RoleName });
export const ApiKey = named(
  'ApiKey',
  z.object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    role: RoleName,
    userId: z.string().nullable(),
    createdBy: z.string(),
    createdAt: Time,
    expiresAt: Time.nullable(),
    lastUsedAt: Time.nullable(),
    revokedAt: Time.nullable(),
  }),
);
export const ApiKeyBody = z.object({
  name: Label,
  role: RoleName,
  userId: z.string().optional(),
  expiresAt: Time.optional(),
});
export const CreatedKey = named(
  'CreatedApiKey',
  z.object({ key: ApiKey, secret: z.string().describe('Shown once. Store it now.') }),
);
export const Audit = named(
  'AuditRecord',
  z.object({
    id: z.string(),
    actor: z.object({ type: z.enum(['api_key', 'user', 'system']), id: z.string(), name: z.string() }),
    action: z.string(),
    targetType: z.string(),
    targetId: z.string(),
    targetName: z.string(),
    details: JsonValue,
    requestId: z.string().nullable(),
    createdAt: Time,
  }),
);
export const AuditPage = page('AuditPage', Audit);
export const Overview = named(
  'Overview',
  z.object({
    schemas: z.object({ total: z.int(), active: z.int(), deprecated: z.int() }),
    events: z.object({ total: z.int(), withoutSchema: z.int() }),
    services: z.object({ total: z.int(), registered: z.int(), observedOnly: z.int() }),
    versions: z.object({ deprecated: z.int() }),
    pendingApprovals: z.int(),
    compatibilityViolations: z.int(),
    periodDays: z.int(),
    recentChanges: z.array(Audit),
  }),
);

export const list = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
export const Reference = z.object({
  id: z.string().describe('Schema id, or an event reference such as `commerce/order.created` (URL-encoded).'),
});
export const EventReference = z.object({
  name: z.string().describe('Event reference such as `commerce/order.created` (URL-encoded).'),
});
export const VersionReference = Reference.extend({ version: z.coerce.number().int().min(1) });
export const IdReference = z.object({ id: z.string() });
export const NameReference = z.object({ name: z.string() });
export const DecisionBody = z.object({ comment: Text.optional() }).nullish();
