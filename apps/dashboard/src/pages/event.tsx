import {
  COMPATIBILITY_POLICIES,
  type CompatibilityPolicy,
  type SchemaRecord,
  type SchemaVersionRecord,
} from '@eventschema/core';
import type { EventDetail } from '@eventschema/registry';
import { GitCompare, Network, Plus, Radar } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { eventPath, eventRef, shortRef, useEntity, useLoad, useSession } from '../api.js';
import { DailyChart, lastDays, sumByDay } from '../charts.js';
import { pretty, SourceEditor } from '../editor.js';
import { ChangeList, DependencyTable, Directions, FieldTable, VersionStateMark } from '../reports.js';
import {
  Button,
  Card,
  CopyButton,
  count,
  Empty,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Loaded,
  Note,
  Page,
  Segments,
  Select,
  State,
  Tabs,
  Time,
  text,
  useAction,
  useDialog,
  useTab,
} from '../ui.js';
import { useFormats } from './schemas.js';

export function Event() {
  const { namespace = '', name = '' } = useParams();
  const { can } = useSession();
  const ref = eventRef({ namespace, name });
  const event = useEntity(['event', ref], (c) => c.events.get(ref));
  const tab = useTab('schema');
  const title = shortRef({ namespace, name });
  if (!event.data)
    return (
      <Page title={title} mono>
        {event.error ? <ErrorNote error={event.error} /> : <p className="muted small">Loading…</p>}
      </Page>
    );
  const { schema, producers, consumers, versions } = event.data;

  if (!schema)
    return (
      <Page
        title={title}
        mono
        about="Services use this event, but nobody has registered a schema for it. Changes to it cannot be checked."
        actions={
          can('schema:write') && (
            <Link
              className="button primary"
              to={`/schemas/new?event=${encodeURIComponent(name)}&namespace=${encodeURIComponent(namespace)}`}
            >
              <Plus size={15} aria-hidden />
              Register a schema
            </Link>
          )
        }
      >
        <Usage event={event.data} />
      </Page>
    );

  return (
    <Page
      title={title}
      mono
      about={schema.description || 'Not described yet.'}
      actions={
        <>
          <Link className="button" to={`/architecture?focus=${encodeURIComponent(`event:${ref}`)}`}>
            <Network size={15} aria-hidden />
            Show in graph
          </Link>
          <Link className="button" to={`/impact?event=${encodeURIComponent(ref)}`}>
            <Radar size={15} aria-hidden />
            Analyse impact
          </Link>
          {can('schema:write') && schema.status === 'active' && (
            <Link className="button primary" to={`${eventPath(schema)}/new-version`}>
              <Plus size={15} aria-hidden />
              New version
            </Link>
          )}
        </>
      }
    >
      {schema.status === 'deprecated' && (
        <Note tone="warning">
          <p>This event is deprecated. New services should not use it.</p>
        </Note>
      )}
      <Tabs
        active={tab}
        tabs={[
          ['schema', 'Schema'],
          ['versions', 'Versions', versions.length],
          ['compare', 'Compare'],
          [
            'usage',
            'Producers and consumers',
            new Set([...producers, ...consumers].map((d) => d.service.id)).size,
          ],
          ['code', 'Code'],
          ['manage', 'Ownership and policy'],
        ]}
      />
      {tab === 'schema' && <SchemaTab schema={schema} versions={versions} />}
      {tab === 'versions' && <VersionsTab schema={schema} versions={versions} />}
      {tab === 'compare' && <Compare event={ref} versions={versions} />}
      {tab === 'usage' && <Usage event={event.data} />}
      {tab === 'code' && <CodeTab schema={schema} versions={versions} />}
      {tab === 'manage' && <ManageTab schema={schema} />}
    </Page>
  );
}

type Versions = EventDetail['versions'];
const isReadable = (v: Versions[number]): boolean => v.state === 'published' || v.state === 'deprecated';

function useVersion(versions: Versions, fallback?: number): [number, React.ReactNode] {
  const [params, setParams] = useSearchParams();
  const latest = fallback ?? versions.find(isReadable)?.version ?? versions[0]?.version ?? 1;
  const chosen = Number(params.get('version')) || latest;
  return [
    chosen,
    <Select
      key="version"
      aria-label="Version"
      style={{ width: 'auto' }}
      value={chosen}
      onChange={(e) =>
        setParams(
          (now) =>
            new URLSearchParams([...[...now].filter(([k]) => k !== 'version'), ['version', e.target.value]]),
          { replace: true },
        )
      }
      options={versions.map(
        (v) =>
          [
            String(v.version),
            `Version ${v.version}${v.state === 'published' ? '' : ` (${v.state.replace('_', ' ')})`}`,
          ] as const,
      )}
    />,
  ];
}

function SchemaTab({ schema, versions }: { schema: SchemaRecord; versions: Versions }) {
  const [version, picker] = useVersion(versions, schema.latestVersion ?? undefined);
  const [view, setView] = useState<'fields' | 'source'>('fields');
  const formats = useFormats();
  const detail = useEntity(['version', schema.id, version], (c) => c.schemas.version(schema.id, version));
  return (
    <Loaded from={detail}>
      {(d) => (
        <div className="split wide-left top">
          <Card
            title={view === 'fields' ? count(d.fields.length, 'field') : 'Definition'}
            flush
            actions={
              <>
                {picker}
                <Segments
                  label="View"
                  value={view}
                  onChange={setView}
                  options={[
                    ['fields', 'Fields'],
                    ['source', 'Source'],
                  ]}
                />
              </>
            }
          >
            {view === 'fields' ? (
              <FieldTable fields={d.fields} />
            ) : (
              <div className="body stack">
                <SourceEditor value={pretty(d.version.source)} label="Schema definition" />
                <div className="row">
                  <CopyButton value={d.version.source} label="Copy the definition" />
                </div>
              </div>
            )}
          </Card>
          <div className="stack" style={{ alignContent: 'start' }}>
            <Card title="Details">
              <dl className="facts">
                <dt>State</dt>
                <dd>
                  <VersionStateMark state={d.version.state} />
                </dd>
                <dt>Format</dt>
                <dd>{formats.find((f) => f.id === schema.format)?.label ?? schema.format}</dd>
                <dt>Owner</dt>
                <dd>
                  {schema.owner ? (
                    <Link to={`/schemas?owner=${encodeURIComponent(schema.owner)}`}>{schema.owner}</Link>
                  ) : (
                    <span className="muted">No owner</span>
                  )}
                </dd>
                <dt>Compatibility</dt>
                <dd>{schema.compatibilityPolicy}</dd>
                <dt>Published</dt>
                <dd>
                  {d.version.publishedAt ? (
                    <Time value={d.version.publishedAt} />
                  ) : (
                    <span className="muted">Not yet</span>
                  )}
                </dd>
                <dt>By</dt>
                <dd>{d.version.createdBy}</dd>
                {schema.tags.length > 0 && (
                  <>
                    <dt>Tags</dt>
                    <dd className="row" style={{ gap: 5 }}>
                      {schema.tags.map((tag) => (
                        <Link key={tag} className="tag" to={`/schemas?tag=${encodeURIComponent(tag)}`}>
                          {tag}
                        </Link>
                      ))}
                    </dd>
                  </>
                )}
                {Object.entries(schema.metadata).map(([key, value]) => (
                  <MetadataEntry
                    key={key}
                    name={key}
                    value={typeof value === 'string' ? value : JSON.stringify(value)}
                  />
                ))}
                <dt>Fingerprint</dt>
                <dd className="mono small" title="Identical for sources that mean the same">
                  {d.version.fingerprint.slice(0, 19)}…
                </dd>
              </dl>
            </Card>
            {d.diagnostics.length > 0 && (
              <Card title="Notes from the parser">
                <ul className="tight" style={{ listStyle: 'none' }}>
                  {d.diagnostics.map((x) => (
                    <li key={`${x.code}${x.path}`}>
                      {x.path && <span className="mono">{x.path}: </span>}
                      {x.message}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
      )}
    </Loaded>
  );
}
const MetadataEntry = ({ name, value }: { name: string; value: string }) => (
  <>
    <dt>{name}</dt>
    <dd>{value}</dd>
  </>
);

function VersionsTab({ schema, versions }: { schema: SchemaRecord; versions: Versions }) {
  const { can } = useSession();
  const [target, setTarget] = useState<Versions[number] | null>(null);
  const restore = useAction<number>((c, version) => c.schemas.restoreVersion(schema.id, version));
  return (
    <div className="stack">
      {restore.error && <ErrorNote error={restore.error} />}
      <section className="card">
        <ol className="history">
          {versions.map((v, index) => {
            const previous = versions.slice(index + 1).find(isReadable);
            return (
              <li
                key={v.id}
                className={`${isReadable(v) ? 'published' : ''} ${v.version === schema.latestVersion ? 'current' : ''}`}
              >
                <span className="v">v{v.version}</span>
                <div className="tight">
                  <div className="row">
                    <VersionStateMark state={v.state} />
                    <span className="muted small">
                      {v.createdBy}, <Time value={v.publishedAt ?? v.createdAt} />
                    </span>
                  </div>
                  <p>{v.changelog || <span className="muted">No changelog</span>}</p>
                  {v.deprecation && <DeprecationNote deprecation={v.deprecation} />}
                </div>
                <div className="row">
                  {previous && (
                    <Link
                      className="button quiet"
                      to={`?tab=compare&from=${previous.version}&to=${v.version}`}
                    >
                      <GitCompare size={14} aria-hidden />
                      Compare with v{previous.version}
                    </Link>
                  )}
                  {v.state === 'published' && can('schema:deprecate') && (
                    <Button kind="quiet" onClick={() => setTarget(v)}>
                      Deprecate
                    </Button>
                  )}
                  {v.state === 'deprecated' && can('schema:deprecate') && (
                    <Button kind="quiet" disabled={restore.isRunning} onClick={() => restore.run(v.version)}>
                      Undo deprecation
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      {target && (
        <DeprecationDialog
          title={`Deprecate version ${target.version}`}
          onClose={() => setTarget(null)}
          replacements={versions
            .filter((v) => v.state === 'published' && v.version > target.version)
            .map((v) => v.version)}
          run={(c, input) => c.schemas.deprecateVersion(schema.id, target.version, input)}
        />
      )}
    </div>
  );
}

export function DeprecationNote({
  deprecation: d,
}: {
  deprecation: NonNullable<SchemaVersionRecord['deprecation']>;
}) {
  return (
    <p className="small muted">
      {[
        d.message,
        d.replacementVersion && `Replaced by version ${d.replacementVersion}.`,
        d.sunsetAt &&
          `Support ends on ${new Date(d.sunsetAt).toLocaleDateString('en', { dateStyle: 'medium' })}.`,
        d.migrationPlan && `Migration: ${d.migrationPlan}`,
      ]
        .filter(Boolean)
        .join(' ')}
    </p>
  );
}

function DeprecationDialog({
  title,
  replacements,
  run,
  onClose,
}: {
  title: string;
  replacements?: number[];
  onClose: () => void;
  run: (
    client: Parameters<React.ComponentProps<typeof FormDialog>['run']>[0],
    input: { message?: string; migrationPlan?: string; sunsetAt?: string; replacementVersion?: number },
  ) => Promise<unknown>;
}) {
  return (
    <FormDialog
      title={title}
      about="It stays readable and valid. Everyone who uses it is told to move on."
      submit="Deprecate"
      onClose={onClose}
      run={(client, form) =>
        run(client, {
          ...(text(form, 'message') ? { message: text(form, 'message') } : {}),
          ...(text(form, 'plan') ? { migrationPlan: text(form, 'plan') } : {}),
          ...(text(form, 'sunset') ? { sunsetAt: new Date(text(form, 'sunset')).toISOString() } : {}),
          ...(text(form, 'replacement') ? { replacementVersion: Number(text(form, 'replacement')) } : {}),
        })
      }
    >
      <Field label="Reason">
        <Input name="message" />
      </Field>
      {replacements && replacements.length > 0 && (
        <Field label="Replacement">
          <Select
            name="replacement"
            defaultValue={replacements[0]}
            options={[['', 'None'], ...replacements.map((v) => [String(v), `Version ${v}`] as const)]}
          />
        </Field>
      )}
      <Field label="How to migrate">
        <textarea name="plan" className="input" />
      </Field>
      <Field label="End of support">
        <Input name="sunset" type="date" min={new Date().toISOString().slice(0, 10)} />
      </Field>
    </FormDialog>
  );
}

/** What changed between any two versions, in both directions. */
export function Compare({ event, versions }: { event: string; versions: Versions }) {
  const [params, setParams] = useSearchParams();
  const newest = versions[0]?.version ?? 1;
  const to = Number(params.get('to')) || newest;
  const from = Number(params.get('from')) || (versions.find((v) => v.version < to)?.version ?? to);
  const diff = useLoad(['diff', event, from, to], (c) => c.schemas.diff(event, from, to), from !== to);
  const [sources, setSources] = useState(false);
  const set = (name: string, value: string): void =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        next.set('from', String(from));
        next.set('to', String(to));
        next.set(name, value);
        return next;
      },
      { replace: true },
    );
  if (versions.length < 2)
    return (
      <Card>
        <Empty title="There is only one version">A comparison needs two.</Empty>
      </Card>
    );
  const options = versions.map((v) => [String(v.version), `Version ${v.version}`] as const);
  return (
    <div className="stack">
      <div className="filters">
        <Field label="From">
          <Select value={from} onChange={(e) => set('from', e.target.value)} options={options} />
        </Field>
        <Field label="To">
          <Select value={to} onChange={(e) => set('to', e.target.value)} options={options} />
        </Field>
        <Segments
          label="View"
          value={sources ? 'sources' : 'changes'}
          onChange={(v) => setSources(v === 'sources')}
          options={[
            ['changes', 'Changes'],
            ['sources', 'Both sources'],
          ]}
        />
      </div>
      {from === to ? (
        <Card>
          <Empty title="Choose two different versions" />
        </Card>
      ) : sources ? (
        <div className="split">
          {[from, to].map((version) => (
            <Source key={version} event={event} version={version} />
          ))}
        </div>
      ) : (
        <Loaded from={diff}>
          {(d) => (
            <div className="stack">
              <Directions backward={d.backward} forward={d.forward} />
              <section className="card">
                <ChangeList changes={d.changes} />
              </section>
              <p className="small muted">
                This compares structure. It cannot tell whether a field still means the same, or how a service
                handles its values.
              </p>
            </div>
          )}
        </Loaded>
      )}
    </div>
  );
}
function Source({ event, version }: { event: string; version: number }) {
  const detail = useEntity(['version', event, version], (c) => c.schemas.version(event, version));
  return (
    <Card title={`Version ${version}`}>
      <Loaded from={detail}>
        {(d) => <SourceEditor value={pretty(d.version.source)} label={`Version ${version}`} />}
      </Loaded>
    </Card>
  );
}

function Usage({ event }: { event: EventDetail }) {
  const ref = eventRef(event);
  const days = lastDays(14);
  const since = `${days[0]}T00:00:00Z`;
  const usage = useLoad(['usage', ref, since], (c) => c.services.usageByDay({ event: ref, since }));
  const current = event.schema?.latestVersion ?? null;
  // Adoption counts services, once per version and environment they consume.
  const adoption = Map.groupBy(
    event.consumers.flatMap((d) =>
      (d.activeVersions.length > 0 ? d.activeVersions : [null]).map((version) => ({
        version,
        service: d.service.name,
      })),
    ),
    (x) => x.version,
  );
  const rows = [...adoption]
    .map(([version, list]) => ({ version, services: [...new Set(list.map((x) => x.service))].sort() }))
    .sort((a, b) => (b.version ?? -1) - (a.version ?? -1));
  const most = Math.max(1, ...rows.map((r) => r.services.length));
  return (
    <div className="stack">
      <Card title="Producers" flush>
        <DependencyTable
          rows={event.producers}
          show="service"
          empty={
            <Empty title="No known producer">Nobody has declared one, and no telemetry shows one.</Empty>
          }
        />
      </Card>
      <Card title="Consumers" flush>
        <DependencyTable
          rows={event.consumers}
          show="service"
          empty={
            <Empty title="No known consumer">
              That is not proof that there is none: services may read this event without telling the registry.
            </Empty>
          }
        />
      </Card>
      <div className="split">
        <Card title="Consumers by version">
          {rows.length === 0 ? (
            <Empty title="No known consumer" />
          ) : (
            <div className="bars">
              {rows.map((r) => (
                <div key={r.version}>
                  <span>
                    {r.version === null
                      ? 'Unknown'
                      : `v${r.version}${r.version === current ? ', current' : ''}`}
                  </span>
                  <div className="track">
                    <div className="bar" style={{ width: `${(r.services.length / most) * 70}%` }} />
                    <span>{r.services.length}</span>
                  </div>
                  <span className="names">{r.services.join(', ')}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card title="Messages per day">
          <Loaded from={usage}>
            {(buckets) =>
              buckets.length === 0 ? (
                <Empty title="No traffic reported in the last 14 days" />
              ) : (
                <DailyChart
                  days={days}
                  label={`Messages of ${ref} per day`}
                  series={[
                    {
                      name: 'Produced',
                      colour: '--series-1',
                      values: sumByDay(
                        days,
                        buckets.filter((b) => b.role === 'producer'),
                        (b) => b.messageCount,
                      ),
                    },
                    {
                      name: 'Consumed',
                      colour: '--series-2',
                      values: sumByDay(
                        days,
                        buckets.filter((b) => b.role === 'consumer'),
                        (b) => b.messageCount,
                      ),
                    },
                  ]}
                />
              )
            }
          </Loaded>
        </Card>
      </div>
    </div>
  );
}

function CodeTab({ schema, versions }: { schema: SchemaRecord; versions: Versions }) {
  const [version, picker] = useVersion(versions.filter(isReadable), schema.latestVersion ?? undefined);
  const [language, setLanguage] = useState('typescript');
  const targets =
    useLoad(['code-targets'], (c) =>
      c.http.request<{ data: Array<{ id: string; label: string }> }>('GET', '/code-targets'),
    ).data?.data ?? [];
  const code = useLoad(['code', schema.id, version, language], (c) =>
    c.schemas.generate(schema.id, language, { version }),
  );
  return (
    <div className="stack">
      <div className="row">
        <Segments
          label="Language"
          value={language}
          onChange={setLanguage}
          options={targets.map((t) => [t.id, t.label] as const)}
        />
        {picker}
      </div>
      <Loaded from={code}>
        {(c) => (
          <div className="stack">
            {c.notes.map((note) => (
              <Note key={note}>
                <p>{note}</p>
              </Note>
            ))}
            {c.files.map((file) => (
              <Card
                key={file.path}
                title={<span className="mono">{file.path}</span>}
                actions={<CopyButton value={file.content} />}
              >
                <pre className="mono" style={{ margin: 0, overflow: 'auto', maxHeight: '60vh' }}>
                  {file.content}
                </pre>
              </Card>
            ))}
          </div>
        )}
      </Loaded>
    </div>
  );
}

function ManageTab({ schema }: { schema: SchemaRecord }) {
  const { can } = useSession();
  const navigate = useNavigate();
  const [metadataError, setMetadataError] = useState('');
  const save = useAction<FormData>((c, form) => {
    const metadata = JSON.parse(text(form, 'metadata') || '{}');
    return c.schemas.update(schema.id, {
      description: text(form, 'description'),
      owner: text(form, 'owner') || null,
      tags: text(form, 'tags')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      compatibilityPolicy: text(form, 'policy') as CompatibilityPolicy,
      metadata,
    });
  });
  const [deprecate, deprecation] = useDialog((close) => (
    <DeprecationDialog
      title="Deprecate this event"
      onClose={close}
      run={(c, input) => c.schemas.deprecate(schema.id, input)}
    />
  ));
  const [remove, removal] = useDialog((close) => (
    <FormDialog
      title={`Delete ${shortRef(schema)}?`}
      about="Services can no longer load its versions. It can be restored from Governance until it is purged."
      submit="Delete the schema"
      danger
      onClose={close}
      run={(c) => c.schemas.delete(schema.id)}
      onDone={() => navigate('/schemas')}
    />
  ));
  const isReadOnly = !can('schema:write');
  return (
    <div className="split wide-left top">
      <Card title="Ownership and policy">
        <form
          key={schema.updatedAt}
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            try {
              const value: unknown = JSON.parse(text(form, 'metadata') || '{}');
              if (value === null || typeof value !== 'object' || Array.isArray(value))
                throw new Error('not an object');
              setMetadataError('');
              save.run(form);
            } catch {
              setMetadataError('The metadata must be a JSON object, such as {"cost_center": "42"}.');
            }
          }}
        >
          <Field label="Description">
            <textarea
              className="input"
              name="description"
              defaultValue={schema.description}
              disabled={isReadOnly}
            />
          </Field>
          <Field label="Owner">
            <Input name="owner" defaultValue={schema.owner ?? ''} disabled={isReadOnly} />
          </Field>
          <Field label="Tags" hint="Separated by commas">
            <Input name="tags" defaultValue={schema.tags.join(', ')} disabled={isReadOnly} />
          </Field>
          <Field label="Compatibility policy" hint="Applies to versions submitted from now on.">
            <Select
              name="policy"
              defaultValue={schema.compatibilityPolicy}
              options={COMPATIBILITY_POLICIES}
              disabled={isReadOnly}
            />
          </Field>
          <Field label="Metadata" hint="A JSON object">
            <textarea
              className="input mono"
              name="metadata"
              defaultValue={JSON.stringify(schema.metadata, null, 2)}
              disabled={isReadOnly}
            />
          </Field>
          {metadataError && (
            <Note tone="critical">
              <p>{metadataError}</p>
            </Note>
          )}
          {save.error && <ErrorNote error={save.error} />}
          <div className="row">
            <Button type="submit" kind="primary" disabled={isReadOnly || save.isRunning}>
              Save changes
            </Button>
            {isReadOnly && <State tone="none">Your key can only read</State>}
          </div>
        </form>
      </Card>
      <Card title="End of life">
        <div className="stack">
          <p className="muted">Deprecate an event before you delete it, so that its consumers can move on.</p>
          <div className="row">
            <Button onClick={deprecate} disabled={!can('schema:deprecate') || schema.status !== 'active'}>
              Deprecate…
            </Button>
            <Button kind="danger" onClick={remove} disabled={!can('schema:delete')}>
              Delete…
            </Button>
          </div>
        </div>
      </Card>
      {deprecation}
      {removal}
    </div>
  );
}
