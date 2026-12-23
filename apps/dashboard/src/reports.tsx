import type { Change, CompatibilityReport, Verdict } from '@eventschema/compatibility';
import type {
  AuditRecord,
  Dependency,
  FieldSummary,
  HealthStatus,
  JsonValue,
  SchemaVersionRecord,
} from '@eventschema/core';
import type { GovernanceResult } from '@eventschema/governance';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { eventPath, shortRef } from './api.js';
import {
  type Column,
  capital,
  compact,
  count,
  Empty,
  Note,
  SeverityState,
  State,
  Table,
  Time,
  type Tone,
  VerdictState,
} from './ui.js';

const short = (value: JsonValue | undefined): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? 'none' : text.length > 90 ? `${text.slice(0, 90)}…` : text;
};

/** Every change, with what it means for readers of old and of new data side by side. */
export function ChangeList({ changes }: { changes: readonly Change[] }) {
  if (changes.length === 0) return <Empty title="No difference in structure or documentation" />;
  return (
    <div>
      {changes.map((change) => (
        <article className="change" key={change.id}>
          <div className="tight">
            <div className="row">
              <span className="path">{change.path || 'Whole schema'}</span>
              <span className="tag">{capital(change.category)}</span>
              <SeverityState severity={change.severity} />
              {change.confidence === 'inferred' && (
                <span
                  className="tag line"
                  title="Recognised by similarity, not by an alias or a field number"
                >
                  Inferred
                </span>
              )}
            </div>
            <p>{change.summary}</p>
            {(change.before !== undefined || change.after !== undefined) && (
              <div className="values">
                <del>{short(change.before)}</del>
                <ArrowRight size={12} aria-label="became" />
                <ins>{short(change.after)}</ins>
              </div>
            )}
            <p className="muted">{change.explanation}</p>
            {change.recommendation && <p className="advice">{change.recommendation}</p>}
            {(change.affectedFields.length > 1 || change.affectedFieldsOmitted > 0) && (
              <p className="small muted">
                Also affects{' '}
                <span className="mono">
                  {change.affectedFields.filter((f) => f !== change.path).join(', ')}
                </span>
                {change.affectedFieldsOmitted > 0 && ` and ${change.affectedFieldsOmitted} more`}
              </p>
            )}
          </div>
          <div className="directions">
            <div title={change.backward.reason}>
              <span className="way">New reads old</span>
              <VerdictState verdict={change.backward.verdict} />
            </div>
            <div title={change.forward.reason}>
              <span className="way">Old reads new</span>
              <VerdictState verdict={change.forward.verdict} />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

/** The two answers a comparison gives, before any detail. */
export function Directions({ backward, forward }: { backward: Verdict; forward: Verdict }) {
  return (
    <div className="tiles">
      <div className="tile">
        <span className="label">Backward: the new version reads old data</span>
        <VerdictState verdict={backward} />
        <span className="hint">Decides whether consumers can upgrade first.</span>
      </div>
      <div className="tile">
        <span className="label">Forward: the old version reads new data</span>
        <VerdictState verdict={forward} />
        <span className="hint">Decides whether producers can upgrade first.</span>
      </div>
    </div>
  );
}

const STATUS: Record<CompatibilityReport['status'], [Tone, string]> = {
  compatible: ['good', 'Meets the policy'],
  compatible_with_warnings: ['warning', 'Meets the policy, with warnings'],
  review_required: ['none', 'Needs a review'],
  incompatible: ['critical', 'Violates the policy'],
  not_enforced: ['none', 'No policy in force'],
};
export const CheckState = ({ status }: { status: string }) => {
  const [tone, label] = STATUS[status as CompatibilityReport['status']] ?? ['none', capital(status)];
  return <State tone={tone}>{label}</State>;
};

export function CompatibilityResult({ report }: { report: CompatibilityReport }) {
  const [tone] = STATUS[report.status];
  const earlier = report.checks.filter((check) => !check.satisfiesPolicy).map((check) => check.against);
  return (
    <div className="stack">
      <Note tone={tone}>
        <p>{report.summary}</p>
        <p>
          Policy {report.policy}
          {earlier.length > 0 && `. Not satisfied against version ${earlier.join(', ')}`}
        </p>
      </Note>
      <section className="card">
        <ChangeList changes={report.changes} />
      </section>
      <p className="small muted">{report.caveat}</p>
    </div>
  );
}

export function GovernanceFindings({ result }: { result: GovernanceResult }) {
  if (result.violations.length === 0)
    return (
      <State tone="good">
        {result.evaluated.length === 0
          ? 'No governance policy applies'
          : `${count(result.evaluated.length, 'policy', 'policies')} checked, nothing to correct`}
      </State>
    );
  return (
    <div className="stack">
      {result.violations.map((v) => (
        <Note
          key={`${v.policyId}${v.path}${v.message}`}
          tone={v.enforcement === 'block' ? 'critical' : 'warning'}
        >
          <p>{v.message}</p>
          <p>
            {v.remediation} Policy “{v.policyName}”
            {v.enforcement === 'warn'
              ? ' only warns.'
              : v.enforcement === 'block'
                ? ' blocks this.'
                : ' asks for an approval.'}
          </p>
        </Note>
      ))}
    </div>
  );
}

export function FieldTable({ fields }: { fields: readonly FieldSummary[] }) {
  return (
    <Table
      rows={fields}
      rowKey={(f) => f.path}
      empty={<Empty title="This schema declares no fields" />}
      columns={[
        {
          title: 'Field',
          cell: (f) => (
            <span
              className="mono"
              style={{ paddingLeft: f.depth * 16, textDecoration: f.deprecated ? 'line-through' : undefined }}
              title={f.path}
            >
              {f.name}
            </span>
          ),
        },
        { title: 'Type', cell: (f) => <span className="mono muted">{f.type}</span> },
        {
          title: 'Presence',
          cell: (f) =>
            `${f.required ? 'Required' : 'Optional'}${f.nullable ? ', can be null' : ''}${f.deprecated ? ', deprecated' : ''}`,
        },
        { title: 'Description', cell: (f) => f.description ?? <span className="muted">Not described</span> },
      ]}
    />
  );
}

export function VersionStateMark({ state }: { state: SchemaVersionRecord['state'] }) {
  const [tone, label] = (
    {
      published: ['good', 'Published'],
      deprecated: ['warning', 'Deprecated'],
      pending_approval: ['none', 'Waiting for approval'],
      rejected: ['critical', 'Rejected'],
    } as const
  )[state];
  return <State tone={tone}>{label}</State>;
}

const HEALTH: Record<HealthStatus, [Tone, string]> = {
  healthy: ['good', 'Healthy'],
  failing: ['critical', 'Failing'],
  stale: ['warning', 'Silent'],
  unknown: ['none', 'No telemetry'],
};
export const HealthMark = ({ status, reason }: { status: HealthStatus; reason?: string }) => (
  <span title={reason}>
    <State tone={HEALTH[status][0]}>{HEALTH[status][1]}</State>
  </span>
);

const EVIDENCE = {
  declared: ['Declared', 'A person or pipeline stated this. No traffic has been reported.'],
  observed: ['Observed', 'Telemetry shows this. Nobody has declared it.'],
  both: ['Declared and observed', 'Stated by a person or pipeline, and confirmed by telemetry.'],
} as const;
export const EvidenceMark = ({ evidence }: { evidence: Dependency['evidence'] }) => (
  <span className="tag line" title={EVIDENCE[evidence][1]}>
    {EVIDENCE[evidence][0]}
  </span>
);

/** Who uses an event, or which events a service uses, and how we know. */
export function DependencyTable({
  rows,
  show,
  empty,
}: {
  rows: readonly Dependency[];
  show: 'service' | 'event';
  empty: React.ReactNode;
}) {
  const lastSeen = (d: Dependency): string | undefined =>
    d.observed
      .map((o) => o.lastSeenAt)
      .sort()
      .at(-1);
  const columns: Array<Column<Dependency>> = [
    show === 'service'
      ? { title: 'Service', cell: (d) => d.service.name }
      : {
          title: 'Event',
          cell: (d) => (
            <span className="mono event-name">{shortRef({ namespace: d.namespace, name: d.event })}</span>
          ),
        },
    { title: 'Environment', cell: (d) => d.environment },
    {
      title: 'Version in use',
      cell: (d) =>
        d.activeVersions.length > 0 ? (
          d.activeVersions.map((v) => `v${v}`).join(', ')
        ) : (
          <span className="muted">Unknown</span>
        ),
    },
    { title: 'Evidence', cell: (d) => <EvidenceMark evidence={d.evidence} /> },
    { title: 'Health', cell: (d) => <HealthMark status={d.health.status} reason={d.health.reason} /> },
    {
      title: 'Messages',
      numeric: true,
      cell: (d) =>
        d.observed.length === 0 ? (
          <span className="muted">None reported</span>
        ) : (
          compact(d.observed.reduce((sum, o) => sum + o.messageCount, 0))
        ),
    },
    {
      title: 'Last seen',
      cell: (d) => (lastSeen(d) ? <Time value={lastSeen(d)!} /> : <span className="muted">Never</span>),
    },
  ];
  return (
    <Table
      rows={rows}
      columns={columns}
      empty={empty}
      rowKey={(d) => `${d.service.id}${d.namespace}/${d.event}${d.role}${d.environment}`}
      to={(d) =>
        show === 'service'
          ? `/services/${encodeURIComponent(d.service.name)}`
          : eventPath({ namespace: d.namespace, name: d.event })
      }
    />
  );
}

const ACTIONS: Record<string, string> = {
  'version.submitted': 'submitted a version of',
  'version.published': 'published a version of',
  'version.approved': 'approved a version of',
  'version.rejected': 'rejected a version of',
  'version.refused': 'was refused a version of',
  'version.deprecated': 'deprecated a version of',
  'version.restored': 'restored a version of',
  'dependency.withdrawn': 'withdrew a dependency of',
  'dependencies.declared': 'declared dependencies of',
  'api_key.created': 'created the API key',
  'api_key.revoked': 'revoked the API key',
};
/** One line of the audit log as a sentence. */
export function AuditLine({ record }: { record: AuditRecord }) {
  const [subject = '', verb = ''] = record.action.split('.');
  const details =
    record.details && typeof record.details === 'object' && !Array.isArray(record.details)
      ? record.details
      : {};
  const version = typeof details.version === 'number' ? ` v${details.version}` : '';
  const slash = record.targetName.indexOf('/');
  const isEvent = ['schema', 'version'].includes(subject) && record.action !== 'schema.purged';
  // Events of the default namespace are written without it.
  const target = {
    namespace: slash < 0 ? 'default' : record.targetName.slice(0, slash),
    name: record.targetName.slice(slash + 1),
  };
  return (
    <span>
      <strong style={{ fontWeight: 500 }}>{record.actor.name}</strong>{' '}
      {ACTIONS[record.action] ?? `${verb.replaceAll('_', ' ')} the ${subject.replaceAll('_', ' ')}`}{' '}
      {isEvent ? (
        <Link className="mono" to={eventPath(target)}>
          {shortRef(target)}
        </Link>
      ) : (
        <span className="mono">{record.targetName}</span>
      )}
      {version}
    </span>
  );
}
