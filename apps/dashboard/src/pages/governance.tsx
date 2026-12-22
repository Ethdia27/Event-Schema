import type { Enforcement, GovernancePolicyRecord, JsonObject, SchemaRecord } from '@eventschema/core';
import { COMPATIBILITY_POLICIES, type CompatibilityPolicy } from '@eventschema/core';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { eventPath, shortRef, useLoad, useSession } from '../api.js';
import {
  Button,
  Card,
  capital,
  count,
  Empty,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Loaded,
  Note,
  Page,
  Select,
  State,
  Table,
  Tabs,
  Time,
  type Tone,
  text,
  useAction,
  useTab,
} from '../ui.js';

export function Governance() {
  const tab = useTab('approvals');
  const pending = useLoad(['approvals', 'pending'], (c) =>
    c.schemas.approvals({ state: 'pending', limit: 50 }),
  );
  return (
    <Page title="Governance" about="Who may change what, and the rules a schema has to meet.">
      <Tabs
        active={tab}
        tabs={[
          ['approvals', 'Approvals', pending.data?.data.length],
          ['policies', 'Policies'],
          ['ownership', 'Ownership'],
          ['deprecations', 'Deprecations'],
          ['deleted', 'Deleted schemas'],
        ]}
      />
      {tab === 'approvals' && <Approvals />}
      {tab === 'policies' && <Policies />}
      {tab === 'ownership' && <Ownership />}
      {tab === 'deprecations' && <Deprecations />}
      {tab === 'deleted' && <Deleted />}
    </Page>
  );
}

function Approvals() {
  const { can } = useSession();
  const approvals = useLoad(['approvals', 'all'], (c) => c.schemas.approvals({ limit: 50 }));
  const [comments, setComments] = useState<Record<string, string>>({});
  const decide = useAction<{ id: string; decision: 'approve' | 'reject' }>((c, { id, decision }) =>
    c.schemas.decide(id, decision, comments[id]?.trim() || undefined),
  );
  return (
    <Loaded from={approvals}>
      {({ data }) => {
        const open = data.filter((a) => a.state === 'pending');
        const done = data.filter((a) => a.state !== 'pending');
        return (
          <div className="stack">
            {decide.error && <ErrorNote error={decide.error} />}
            {open.length === 0 && (
              <Card>
                <Empty title="Nothing waits for a decision">
                  A policy with the enforcement “Require approval” sends versions here.
                </Empty>
              </Card>
            )}
            {open.map((a) => (
              <Card
                key={a.id}
                title={
                  <>
                    <span className="mono">{shortRef(a.schema)}</span> v{a.version}
                  </>
                }
                actions={
                  <span className="muted small">
                    {a.requestedBy}, <Time value={a.requestedAt} />
                  </span>
                }
              >
                <div className="stack">
                  <ul style={{ paddingLeft: 18 }}>
                    {a.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                  <div className="row">
                    <Link
                      className="button"
                      to={
                        a.version > 1
                          ? `${eventPath(a.schema)}?tab=compare&to=${a.version}`
                          : `${eventPath(a.schema)}?version=${a.version}`
                      }
                    >
                      {a.version > 1 ? 'See the changes' : 'See the schema'}
                    </Link>
                    <Link
                      className="button"
                      to={`/impact?event=${encodeURIComponent(`${a.schema.namespace}/${a.schema.name}`)}&version=${a.version}`}
                    >
                      Analyse impact
                    </Link>
                    {can('schema:approve') && (
                      <>
                        <span className="grow">
                          <Input
                            aria-label="Comment"
                            placeholder="Comment (optional)"
                            value={comments[a.id] ?? ''}
                            onChange={(e) => setComments({ ...comments, [a.id]: e.target.value })}
                          />
                        </span>
                        <Button
                          kind="danger"
                          disabled={decide.isRunning}
                          onClick={() => decide.run({ id: a.id, decision: 'reject' })}
                        >
                          Reject
                        </Button>
                        <Button
                          kind="primary"
                          disabled={decide.isRunning}
                          onClick={() => decide.run({ id: a.id, decision: 'approve' })}
                        >
                          Approve
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </Card>
            ))}
            {done.length > 0 && (
              <Card title="Decided" flush>
                <Table
                  rows={done}
                  rowKey={(a) => a.id}
                  columns={[
                    {
                      title: 'Version',
                      cell: (a) => (
                        <Link className="mono event-name" to={eventPath(a.schema, 'versions')}>
                          {shortRef(a.schema)} v{a.version}
                        </Link>
                      ),
                    },
                    {
                      title: 'Decision',
                      cell: (a) => (
                        <State tone={a.state === 'approved' ? 'good' : 'critical'}>{capital(a.state)}</State>
                      ),
                    },
                    { title: 'Asked by', cell: (a) => a.requestedBy },
                    { title: 'Decided by', cell: (a) => a.decidedBy },
                    { title: 'Comment', cell: (a) => a.comment ?? <span className="muted">None</span> },
                    { title: 'When', cell: (a) => <Time value={a.decidedAt ?? a.requestedAt} /> },
                  ]}
                />
              </Card>
            )}
          </div>
        );
      }}
    </Loaded>
  );
}

interface PolicyType {
  id: string;
  title: string;
  description: string;
  example: JsonObject;
}
const ENFORCEMENT: Record<Enforcement, [Tone, string]> = {
  block: ['critical', 'Blocks'],
  require_approval: ['warning', 'Requires approval'],
  warn: ['info', 'Warns'],
  off: ['none', 'Off'],
};

function Policies() {
  const { can } = useSession();
  const policies = useLoad(['policies'], (c) => c.organisation.policies());
  const types =
    useLoad(['policy-types'], (c) => c.http.request<{ data: PolicyType[] }>('GET', '/policy-types')).data
      ?.data ?? [];
  const [editing, setEditing] = useState<GovernancePolicyRecord | 'new' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  return (
    <div className="stack">
      <div className="row">
        <p className="muted grow">
          Policies are checked when a schema is registered, a version is submitted or deprecated, and a
          dependency is declared.
        </p>
        {can('policy:write') && (
          <Button kind="primary" onClick={() => setEditing('new')}>
            <Plus size={15} aria-hidden />
            Add a policy
          </Button>
        )}
      </div>
      <Card flush>
        <Loaded from={policies}>
          {(data) => (
            <Table
              rows={data}
              rowKey={(p) => p.id}
              empty={
                <Empty title="No policy yet">
                  Without one, only the compatibility policy of each schema applies.
                </Empty>
              }
              columns={[
                {
                  title: 'Policy',
                  cell: (p) => (
                    <div className="tight">
                      <span style={{ fontWeight: 500 }}>{p.name}</span>
                      {p.description && <span className="muted small">{p.description}</span>}
                    </div>
                  ),
                },
                { title: 'Rule', cell: (p) => types.find((t) => t.id === p.type)?.title ?? p.type },
                {
                  title: 'Settings',
                  cell: (p) => (
                    <span className="mono small">
                      {Object.keys(p.config).length === 0 ? '' : JSON.stringify(p.config).slice(0, 120)}
                    </span>
                  ),
                },
                {
                  title: 'Effect',
                  cell: (p) => (
                    <State tone={ENFORCEMENT[p.enforcement][0]}>{ENFORCEMENT[p.enforcement][1]}</State>
                  ),
                },
                {
                  title: 'Namespaces',
                  cell: (p) => (p.namespaces.length === 0 ? 'All' : p.namespaces.join(', ')),
                },
                {
                  title: '',
                  cell: (p) =>
                    can('policy:write') && (
                      <span className="row" style={{ flexWrap: 'nowrap', gap: 0 }}>
                        <Button kind="quiet" onClick={() => setEditing(p)}>
                          Edit
                        </Button>
                        <Button kind="quiet" onClick={() => setRemoving(p.name)}>
                          Delete
                        </Button>
                      </span>
                    ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {editing && types.length > 0 && (
        <PolicyDialog
          types={types}
          {...(editing === 'new' ? {} : { policy: editing })}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <FormDialog
          title={`Delete the policy “${removing}”?`}
          about="Schemas are no longer checked against it. Versions that wait for an approval keep waiting."
          submit="Delete the policy"
          danger
          onClose={() => setRemoving(null)}
          run={(c) => c.organisation.deletePolicy(removing)}
        />
      )}
    </div>
  );
}

function PolicyDialog({
  types,
  policy,
  onClose,
}: {
  types: PolicyType[];
  policy?: GovernancePolicyRecord;
  onClose: () => void;
}) {
  const [type, setType] = useState(policy?.type ?? types[0]!.id);
  const chosen = types.find((t) => t.id === type)!;
  const config = policy?.type === type ? policy.config : chosen.example;
  return (
    <FormDialog
      title={policy ? `Edit “${policy.name}”` : 'Add a policy'}
      submit={policy ? 'Save changes' : 'Add the policy'}
      onClose={onClose}
      run={async (c, form) => {
        let parsed: JsonObject;
        try {
          parsed = JSON.parse(text(form, 'config') || '{}');
        } catch (error) {
          throw new Error(`The settings are not valid JSON: ${(error as Error).message}`);
        }
        return c.organisation.savePolicy({
          name: policy?.name ?? text(form, 'name'),
          type,
          description: text(form, 'description'),
          enforcement: text(form, 'enforcement') as Enforcement,
          namespaces: text(form, 'namespaces')
            .split(',')
            .map((n) => n.trim())
            .filter(Boolean),
          config: parsed,
        });
      }}
    >
      {!policy && (
        <Field label="Name">
          <Input name="name" required placeholder="events-have-owners" />
        </Field>
      )}
      <Field label="Rule" hint={chosen.description.replaceAll('`', '')}>
        <Select
          value={type}
          onChange={(e) => setType(e.target.value)}
          options={types.map((t) => [t.id, t.title] as const)}
        />
      </Field>
      <Field label="Settings" hint="JSON">
        <textarea
          key={type}
          className="input mono"
          name="config"
          rows={type === 'custom' ? 11 : 3}
          defaultValue={JSON.stringify(config, null, 2)}
        />
      </Field>
      <Field label="Effect">
        <Select
          name="enforcement"
          defaultValue={policy?.enforcement ?? 'warn'}
          options={[
            ['warn', 'Warn'],
            ['require_approval', 'Require approval'],
            ['block', 'Block'],
            ['off', 'Off'],
          ]}
        />
      </Field>
      <Field label="Namespaces" hint="Separated by commas, * matches anything. Empty means all.">
        <Input name="namespaces" defaultValue={policy?.namespaces.join(', ') ?? ''} />
      </Field>
      <Field label="Why you have it" hint="Shown to people whose change violates it">
        <Input name="description" defaultValue={policy?.description ?? ''} />
      </Field>
    </FormDialog>
  );
}

type NamespaceRow = {
  name: string;
  description: string;
  owner: string | null;
  compatibilityPolicy: CompatibilityPolicy | null;
  schemas: number;
};

function Ownership() {
  const { can } = useSession();
  const namespaces = useLoad(['namespaces'], (c) => c.schemas.namespaces());
  const schemas = useLoad(['schemas', 'owners'], (c) => c.schemas.list({ limit: 200 }));
  const [editing, setEditing] = useState<NamespaceRow | 'new' | null>(null);
  const unowned = schemas.data?.data.filter((s) => !s.owner) ?? [];
  return (
    <div className="stack">
      <Card
        title="Namespaces"
        flush
        actions={can('namespace:write') && <Button onClick={() => setEditing('new')}>Add a namespace</Button>}
      >
        <Loaded from={namespaces}>
          {(data) => (
            <Table<NamespaceRow>
              rows={data}
              rowKey={(n) => n.name}
              columns={[
                {
                  title: 'Namespace',
                  cell: (n) => <Link to={`/schemas?namespace=${encodeURIComponent(n.name)}`}>{n.name}</Link>,
                },
                {
                  title: 'Description',
                  cell: (n) => n.description || <span className="muted">Not described</span>,
                },
                { title: 'Owner', cell: (n) => n.owner ?? <span className="muted">No owner</span> },
                {
                  title: 'Compatibility',
                  cell: (n) =>
                    n.compatibilityPolicy ? (
                      <span className="mono">{n.compatibilityPolicy}</span>
                    ) : (
                      <span className="muted">Inherited</span>
                    ),
                },
                { title: 'Schemas', numeric: true, cell: (n) => n.schemas },
                {
                  title: '',
                  cell: (n) =>
                    can('namespace:write') && (
                      <Button kind="quiet" onClick={() => setEditing(n)}>
                        Edit
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      <Card
        title="Schemas without an owner"
        flush
        actions={schemas.data?.nextCursor && <span className="muted small">Among the first 200 schemas</span>}
      >
        <Loaded from={schemas}>
          {() => (
            <Table
              rows={unowned}
              rowKey={(s) => s.id}
              to={(s) => eventPath(s, 'manage')}
              empty={<Empty title="Every schema has an owner" />}
              columns={[
                { title: 'Event', cell: (s) => <span className="mono event-name">{shortRef(s)}</span> },
                { title: 'Registered by', cell: (s) => s.createdBy },
                { title: 'Registered', cell: (s) => <Time value={s.createdAt} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {editing && (
        <FormDialog
          title={editing === 'new' ? 'Add a namespace' : `Change ${editing.name}`}
          submit={editing === 'new' ? 'Add the namespace' : 'Save changes'}
          onClose={() => setEditing(null)}
          run={(c, form) =>
            c.schemas.saveNamespace(editing === 'new' ? text(form, 'name') : editing.name, {
              description: text(form, 'description'),
              owner: text(form, 'owner') || null,
              compatibilityPolicy: (text(form, 'policy') || null) as CompatibilityPolicy | null,
            })
          }
        >
          {editing === 'new' && (
            <Field label="Name">
              <Input name="name" required placeholder="commerce" />
            </Field>
          )}
          <Field label="Description">
            <Input name="description" defaultValue={editing === 'new' ? '' : editing.description} />
          </Field>
          <Field label="Owner">
            <Input name="owner" defaultValue={editing === 'new' ? '' : (editing.owner ?? '')} />
          </Field>
          <Field label="Compatibility policy" hint="For schemas registered here from now on">
            <Select
              name="policy"
              defaultValue={editing === 'new' ? '' : (editing.compatibilityPolicy ?? '')}
              options={[
                ['', 'Inherit from the organisation'],
                ...COMPATIBILITY_POLICIES.map((p) => [p, p] as const),
              ]}
            />
          </Field>
        </FormDialog>
      )}
    </div>
  );
}

function Deprecations() {
  const insights = useLoad(['insights'], (c) => c.services.insights());
  const deprecated = useLoad(['schemas', 'deprecated'], (c) =>
    c.schemas.list({ status: 'deprecated', limit: 200 }),
  );
  return (
    <div className="stack">
      <Card title="Who still uses a deprecated version" flush>
        <Loaded from={insights}>
          {({ deprecatedUsage }) => (
            <Table
              rows={deprecatedUsage.data}
              rowKey={(r) => `${r.service}${r.event}${r.role}${r.environment}`}
              empty={<Empty title="Nobody, as far as is known" />}
              columns={[
                {
                  title: 'Service',
                  cell: (r) => <Link to={`/services/${encodeURIComponent(r.service)}`}>{r.service}</Link>,
                },
                {
                  title: 'Event',
                  cell: (r) => {
                    const slash = r.event.indexOf('/');
                    const event = { namespace: r.event.slice(0, slash), name: r.event.slice(slash + 1) };
                    return (
                      <Link className="mono event-name" to={eventPath(event, 'versions')}>
                        {shortRef(event)}
                      </Link>
                    );
                  },
                },
                { title: 'Versions', cell: (r) => r.versions.map((v) => `v${v}`).join(', ') },
                { title: 'Role', cell: (r) => (r.role === 'producer' ? 'Produces' : 'Consumes') },
                { title: 'Environment', cell: (r) => r.environment },
              ]}
            />
          )}
        </Loaded>
      </Card>
      <Card title="Deprecated events" flush>
        <Loaded from={deprecated}>
          {({ data }) => <SchemaRows rows={data} empty="No event is deprecated as a whole" />}
        </Loaded>
      </Card>
      <p className="small muted">
        Policies of the types “Deprecation plan” and “Prohibited versions” enforce how versions are retired.
      </p>
    </div>
  );
}
const SchemaRows = ({ rows, empty }: { rows: SchemaRecord[]; empty: string }) => (
  <Table
    rows={rows}
    rowKey={(s) => s.id}
    to={(s) => eventPath(s)}
    empty={<Empty title={empty} />}
    columns={[
      { title: 'Event', cell: (s) => <span className="mono event-name">{shortRef(s)}</span> },
      { title: 'Owner', cell: (s) => s.owner ?? <span className="muted">No owner</span> },
      { title: 'Changed', cell: (s) => <Time value={s.updatedAt} /> },
    ]}
  />
);

function Deleted() {
  const { can, me } = useSession();
  const deleted = useLoad(['schemas', 'deleted'], (c) => c.schemas.list({ status: 'deleted', limit: 200 }));
  const restore = useAction<string>((c, id) => c.schemas.restore(id));
  const [purging, setPurging] = useState<SchemaRecord | null>(null);
  const keep = me.organisation.settings.deletionRetentionDays;
  const purgeable = (s: SchemaRecord): number => Date.parse(s.deletedAt ?? s.updatedAt) + keep * 86_400_000;
  return (
    <div className="stack">
      <Note>
        <p>
          A deleted schema is kept for {count(keep, 'day')} and can be restored. After that, an administrator
          can remove it for good.
        </p>
      </Note>
      {restore.error && <ErrorNote error={restore.error} />}
      <Card flush>
        <Loaded from={deleted}>
          {({ data }) => (
            <Table
              rows={data}
              rowKey={(s) => s.id}
              empty={<Empty title="No deleted schema" />}
              columns={[
                { title: 'Event', cell: (s) => <span className="mono event-name">{shortRef(s)}</span> },
                { title: 'Deleted', cell: (s) => s.deletedAt && <Time value={s.deletedAt} /> },
                {
                  title: 'Can be purged',
                  cell: (s) =>
                    purgeable(s) <= Date.now() ? (
                      'Now'
                    ) : (
                      <Time value={new Date(purgeable(s)).toISOString()} />
                    ),
                },
                {
                  title: '',
                  cell: (s) => (
                    <span className="row">
                      {can('schema:delete') && (
                        <Button disabled={restore.isRunning} onClick={() => restore.run(s.id)}>
                          Restore
                        </Button>
                      )}
                      {can('schema:purge') && purgeable(s) <= Date.now() && (
                        <Button kind="danger" onClick={() => setPurging(s)}>
                          Purge…
                        </Button>
                      )}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {purging && (
        <FormDialog
          title={`Purge ${shortRef(purging)}?`}
          about="Every version and its history is removed. This cannot be undone."
          submit="Purge the schema"
          danger
          onClose={() => setPurging(null)}
          run={(c) => c.schemas.purge(purging.id)}
        />
      )}
    </div>
  );
}
