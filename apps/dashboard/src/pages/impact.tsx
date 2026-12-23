import type { ImpactReport, ServiceImpact } from '@eventschema/impact-analysis';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { eventPath, useEntity, useLoad } from '../api.js';
import { pretty, SourceEditor } from '../editor.js';
import { EventPicker } from '../picker.js';
import { CompatibilityResult, EvidenceMark, HealthMark } from '../reports.js';
import {
  Button,
  Card,
  count,
  Empty,
  ErrorNote,
  Field,
  Loaded,
  Note,
  Page,
  Segments,
  Select,
  SeverityState,
  State,
  type Tone,
  useAction,
} from '../ui.js';

const STATUS: Record<ServiceImpact['status'], [Tone, string]> = {
  breaks: ['critical', 'Breaks'],
  at_risk: ['warning', 'At risk'],
  unknown: ['none', 'Unknown'],
  structurally_compatible: ['good', 'No structural problem'],
};
const OVERALL: Record<ImpactReport['status'], Tone> = {
  breaking: 'critical',
  at_risk: 'warning',
  review_required: 'none',
  no_structural_impact_found: 'good',
};
const ORDER: Record<ImpactReport['migration']['order'], string> = {
  any_order: 'Any order works',
  consumers_first: 'Consumers first',
  producers_first: 'Producers first',
  expand_and_contract: 'Expand, migrate, contract',
};

/** Which services a change reaches, before it is published. */
export function Impact() {
  const [params, setParams] = useSearchParams();
  const event = params.get('event') ?? '';
  const detail = useEntity(['event', event], (c) => c.events.get(event), event !== '');
  return (
    <Page
      title="Impact analysis"
      about="Which services a change would reach, what breaks for each of them, and in which order to roll it out."
    >
      <div style={{ maxWidth: 420 }}>
        <EventPicker value={event} onChange={(next) => setParams({ event: next }, { replace: true })} />
      </div>
      {event === '' ? (
        <Card>
          <Empty title="Choose the event you want to change" />
        </Card>
      ) : (
        <Loaded from={detail}>
          {(d) =>
            d.schema ? (
              <Analysis
                key={event}
                event={event}
                versions={d.versions.filter((v) => v.state !== 'rejected').map((v) => v.version)}
              />
            ) : (
              <Card>
                <Empty title="This event has no schema">
                  Its impact can be analysed once one is registered.
                </Empty>
              </Card>
            )
          }
        </Loaded>
      )}
    </Page>
  );
}

function Analysis({ event, versions }: { event: string; versions: number[] }) {
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<'stored' | 'draft'>('stored');
  const [draft, setDraft] = useState<string | null>(null);
  const version = Number(params.get('version')) || versions[0]!;
  const environment = params.get('environment') ?? '';
  const environments = useLoad(['environments'], (c) => c.services.environments()).data ?? [];
  const filter = environment ? { environment } : {};
  const stored = useLoad(
    ['impact', event, version, environment],
    (c) => c.events.impact(event, { version, ...filter }),
    mode === 'stored',
  );
  const latest = useEntity(['version', event, 'latest'], (c) => c.schemas.version(event), mode === 'draft');
  const analyse = useAction<string, ImpactReport>(
    (c, source) =>
      c.events.impact(event, { source, formatOptions: latest.data?.version.formatOptions ?? {}, ...filter }),
    (report) => setResult(report),
  );
  const [result, setResult] = useState<ImpactReport | null>(null);
  const set = (name: string, value: string): void => {
    setResult(null);
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  };
  return (
    <div className="page" style={{ maxWidth: 'none', margin: 0 }}>
      <div className="filters">
        <Segments
          label="Change"
          value={mode}
          onChange={setMode}
          options={[
            ['stored', 'A stored version'],
            ['draft', 'A draft'],
          ]}
        />
        {mode === 'stored' && (
          <Field label="Version">
            <Select
              value={version}
              onChange={(e) => set('version', e.target.value)}
              options={versions.map((v) => [String(v), `Version ${v}`] as const)}
            />
          </Field>
        )}
        <Field label="Environment">
          <Select
            value={environment}
            onChange={(e) => set('environment', e.target.value)}
            options={[['', 'All'], ...environments.map((e) => e.name)]}
          />
        </Field>
      </div>
      {mode === 'stored' ? (
        <Loaded from={stored}>{(report) => <Report report={report} />}</Loaded>
      ) : (
        <Loaded from={latest}>
          {(d) => (
            <div className="page" style={{ maxWidth: 'none', margin: 0 }}>
              <Card
                title="Draft"
                actions={
                  <Button
                    kind="primary"
                    disabled={analyse.isRunning}
                    onClick={() => analyse.run(draft ?? pretty(d.version.source))}
                  >
                    Analyse the draft
                  </Button>
                }
              >
                <div className="stack">
                  <p className="muted">Starts as a copy of version {d.version.version}. Nothing is stored.</p>
                  <SourceEditor
                    label="Draft of the schema"
                    value={draft ?? pretty(d.version.source)}
                    onChange={(value) => {
                      setDraft(value);
                      setResult(null);
                    }}
                  />
                  {analyse.error && <ErrorNote error={analyse.error} />}
                </div>
              </Card>
              {result && <Report report={result} />}
            </div>
          )}
        </Loaded>
      )}
    </div>
  );
}

function Report({ report: r }: { report: ImpactReport }) {
  const services = [...r.consumers, ...r.producers];
  return (
    <div className="stack" style={{ gap: 18 }}>
      <Note tone={OVERALL[r.status]}>
        <p>{r.summary}</p>
        {r.baseVersion !== null ? (
          <p>Compared with version {r.baseVersion}.</p>
        ) : (
          <p>This is the first version.</p>
        )}
      </Note>
      <div className="tiles">
        <Figure
          label="Consumers affected"
          value={`${r.affected.consumers} of ${new Set(r.consumers.map((s) => s.service.id)).size}`}
        />
        <Figure
          label="Producers affected"
          value={`${r.affected.producers} of ${new Set(r.producers.map((s) => s.service.id)).size}`}
        />
        <Figure label="Incompatible fields" value={String(r.incompatibleFields.length)} />
        <Figure label="Roll out" value={ORDER[r.migration.order]} isText />
      </div>
      <Card title="Services" flush>
        {services.length === 0 ? (
          <Empty title="No service is known to use this event">That is not proof that there is none.</Empty>
        ) : (
          services.map((s) => <ServiceRow key={`${s.service.id}${s.role}${s.environment}`} impact={s} />)
        )}
      </Card>
      <div className="split wide-left top">
        <Card title="How to roll it out">
          <div className="stack">
            <p className="muted">{r.migration.rationale}</p>
            <ol className="steps">
              {r.migration.steps.map((step) => (
                <li key={step.order}>
                  <div className="tight">
                    <h3>{step.title}</h3>
                    <p>{step.detail}</p>
                    {step.services.length > 0 && <p className="small muted">{step.services.join(', ')}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </Card>
        <div className="stack" style={{ alignContent: 'start' }}>
          <Card title="By environment" flush>
            <table>
              <thead>
                <tr>
                  <th>Environment</th>
                  <th className="num">Breaks</th>
                  <th className="num">At risk</th>
                  <th className="num">Unknown</th>
                </tr>
              </thead>
              <tbody>
                {r.environments.map((e) => (
                  <tr key={e.environment}>
                    <td>{e.environment}</td>
                    <td className="num">{e.breaks}</td>
                    <td className="num">{e.atRisk}</td>
                    <td className="num">{e.unknown}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card title="What this rests on">
            <div className="tight small">
              <p>
                {count(r.evidence.both, 'dependency', 'dependencies')} declared and observed,{' '}
                {r.evidence.declaredOnly} only declared, {r.evidence.observedOnly} only observed.
              </p>
              {r.caveats.map((caveat) => (
                <p key={caveat} className="muted">
                  {caveat}
                </p>
              ))}
            </div>
          </Card>
          {r.indirect.length > 0 && (
            <Card title="Further downstream">
              <div className="tight small">
                <p className="muted">
                  These consume events of the affected services. Whether the change reaches them depends on
                  what those services pass on.
                </p>
                {r.indirect.map((x) => (
                  <p key={x.service} className="mono">
                    {x.path.map((step) => step.replace(/^default\//, '')).join(' → ')}
                  </p>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
      <section className="stack">
        <h2>Field changes</h2>
        <CompatibilityResult report={r.compatibility} />
      </section>
      <p className="small">
        <Link to={eventPath(r.event)}>Open the event</Link>
      </p>
    </div>
  );
}

const Figure = ({ label, value, isText }: { label: string; value: string; isText?: boolean }) => (
  <div className="tile">
    <span className="label">{label}</span>
    <span className="value" style={isText ? { fontSize: 17, paddingTop: 7 } : undefined}>
      {value}
    </span>
  </div>
);

function ServiceRow({ impact: s }: { impact: ServiceImpact }) {
  const problems = s.versions.flatMap((v) => v.problems.map((p) => ({ ...p, version: v.version })));
  const [tone, label] = STATUS[s.status];
  return (
    <details className="impact-row" open={s.status === 'breaks'}>
      <summary>
        <span className="grow">
          <strong>{s.service.name}</strong>{' '}
          <span className="muted">
            {s.role === 'consumer' ? 'consumes' : 'produces'} in {s.environment}
          </span>
        </span>
        <span className="muted">
          {s.versions.length > 0
            ? s.versions.map((v) => `v${v.version}${v.deprecated ? ' (deprecated)' : ''}`).join(', ')
            : 'version unknown'}
        </span>
        <State tone={tone}>{label}</State>
      </summary>
      <div className="tight">
        <div className="row small">
          {s.status !== 'structurally_compatible' && <SeverityState severity={s.severity} />}
          <EvidenceMark evidence={s.evidence} />
          <HealthMark status={s.health} />
          <span className="muted">{s.service.owner ? `Owned by ${s.service.owner}` : 'No owner'}</span>
          <Link to={`/services/${encodeURIComponent(s.service.name)}`}>Open service</Link>
        </div>
        <p>{s.explanation}</p>
        {problems.map((p) => (
          <div key={`${p.version}${p.path}${p.category}`} className="advice">
            <p>
              <span className="mono">{p.path}</span> on v{p.version}: {p.reason}
            </p>
            <p className="muted">{p.recommendation}</p>
          </div>
        ))}
      </div>
    </details>
  );
}
