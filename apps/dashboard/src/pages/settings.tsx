import {
  AUDIT_ACTIONS,
  COMPATIBILITY_POLICIES,
  type CompatibilityPolicy,
  type EnvironmentKind,
  ROLES,
  type Role,
} from '@eventschema/core';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useLoad, useSession } from '../api.js';
import { AuditLine } from '../reports.js';
import {
  Button,
  Card,
  CopyButton,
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
  Table,
  Tabs,
  Time,
  text,
  useAction,
  useDialog,
  useTab,
} from '../ui.js';

export function Settings() {
  const tab = useTab('general');
  const { can } = useSession();
  return (
    <Page title="Settings">
      <Tabs
        active={tab}
        tabs={[
          ['general', 'Organisation'],
          ...(can('key:write') ? ([['keys', 'API keys']] as const) : []),
          ...(can('member:write') ? ([['members', 'Team']] as const) : []),
          ['roles', 'Permissions'],
          ['environments', 'Environments'],
          ['integrations', 'Integrations'],
          ...(can('audit:read') ? ([['audit', 'Audit log']] as const) : []),
        ]}
      />
      {tab === 'general' && <General />}
      {tab === 'keys' && <Keys />}
      {tab === 'members' && <Members />}
      {tab === 'roles' && <Roles />}
      {tab === 'environments' && <Environments />}
      {tab === 'integrations' && <Integrations />}
      {tab === 'audit' && <Audit />}
    </Page>
  );
}

function General() {
  const { can } = useSession();
  const organisation = useLoad(['organisation'], (c) => c.organisation.get());
  const [isSaved, setSaved] = useState(false);
  const save = useAction<FormData>(
    (c, form) =>
      c.organisation.updateSettings({
        name: text(form, 'name'),
        defaultCompatibilityPolicy: text(form, 'policy') as CompatibilityPolicy,
        allowSelfApproval: form.has('selfApproval'),
        deletionRequiresDeprecation: form.has('requireDeprecation'),
        deletionRetentionDays: Number(text(form, 'retention')),
        staleAfterHours: Number(text(form, 'stale')),
        failingErrorRate: Number(text(form, 'failing')) / 100,
      }),
    () => setSaved(true),
  );
  const isReadOnly = !can('settings:write');
  return (
    <Loaded from={organisation}>
      {({ name, slug, settings: s }) => (
        <Card title={slug}>
          <form
            className="stack"
            style={{ maxWidth: 560 }}
            onChange={() => setSaved(false)}
            onSubmit={(e) => {
              e.preventDefault();
              save.run(new FormData(e.currentTarget));
            }}
          >
            <Field label="Name">
              <Input name="name" required defaultValue={name} disabled={isReadOnly} />
            </Field>
            <Field
              label="Default compatibility policy"
              hint="For new schemas in namespaces that do not set their own"
            >
              <Select
                name="policy"
                defaultValue={s.defaultCompatibilityPolicy}
                options={COMPATIBILITY_POLICIES}
                disabled={isReadOnly}
              />
            </Field>
            <label className="row">
              <input
                type="checkbox"
                name="selfApproval"
                defaultChecked={s.allowSelfApproval}
                disabled={isReadOnly}
              />
              People may approve versions they submitted themselves
            </label>
            <label className="row">
              <input
                type="checkbox"
                name="requireDeprecation"
                defaultChecked={s.deletionRequiresDeprecation}
                disabled={isReadOnly}
              />
              A schema must be deprecated before it can be deleted
            </label>
            <Field label="Days a deleted schema can be restored">
              <Input
                name="retention"
                type="number"
                min={0}
                max={3650}
                required
                defaultValue={s.deletionRetentionDays}
                disabled={isReadOnly}
              />
            </Field>
            <Field label="Hours of silence after which a dependency counts as silent">
              <Input
                name="stale"
                type="number"
                min={1}
                required
                defaultValue={s.staleAfterHours}
                disabled={isReadOnly}
              />
            </Field>
            <Field label="Percentage of failed messages from which a service counts as failing">
              <Input
                name="failing"
                type="number"
                min={0}
                max={100}
                step="0.1"
                required
                defaultValue={Number((s.failingErrorRate * 100).toFixed(4))}
                disabled={isReadOnly}
              />
            </Field>
            {save.error && <ErrorNote error={save.error} />}
            <div className="row">
              <Button type="submit" kind="primary" disabled={isReadOnly || save.isRunning}>
                Save changes
              </Button>
              {isSaved && <State tone="good">Saved</State>}
              {isReadOnly && <State tone="none">Only administrators can change this</State>}
            </div>
          </form>
        </Card>
      )}
    </Loaded>
  );
}

function Keys() {
  const { me } = useSession();
  const keys = useLoad(['keys'], (c) => c.organisation.apiKeys());
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const [create, creating] = useDialog((close) => (
    <FormDialog
      title="Create an API key"
      submit="Create the key"
      onClose={close}
      run={(c, form) =>
        c.organisation.createApiKey({
          name: text(form, 'name'),
          role: text(form, 'role') as Role,
          ...(text(form, 'expires')
            ? { expiresAt: new Date(`${text(form, 'expires')}T23:59:59Z`).toISOString() }
            : {}),
        })
      }
      onDone={(created) => setSecret(created.secret)}
    >
      <Field label="Name" hint="Where it is used, for example checkout-ci">
        <Input name="name" required />
      </Field>
      <Field
        label="Role"
        hint="Give each key only what it needs. Services that report usage need “reporter”."
      >
        <Select name="role" defaultValue="reporter" options={ROLES} />
      </Field>
      <Field label="Expires on">
        <Input
          name="expires"
          type="date"
          min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
        />
      </Field>
    </FormDialog>
  ));
  const state = (k: { revokedAt: string | null; expiresAt: string | null }) =>
    k.revokedAt ? (
      <State tone="critical">Revoked</State>
    ) : k.expiresAt && Date.parse(k.expiresAt) < Date.now() ? (
      <State tone="warning">Expired</State>
    ) : (
      <State tone="good">Active</State>
    );
  return (
    <div className="stack">
      {secret && (
        <Note tone="good">
          <p>Copy the key now. It is not stored and cannot be shown again.</p>
          <div className="row" style={{ marginTop: 8 }}>
            <code style={{ overflowWrap: 'anywhere' }}>{secret}</code>
            <CopyButton value={secret} />
            <Button kind="quiet" onClick={() => setSecret(null)}>
              Done
            </Button>
          </div>
        </Note>
      )}
      <Card
        title="API keys"
        flush
        actions={
          <Button kind="primary" onClick={create}>
            Create a key
          </Button>
        }
      >
        <Loaded from={keys}>
          {(data) => (
            <Table
              rows={data}
              rowKey={(k) => k.id}
              columns={[
                {
                  title: 'Name',
                  cell: (k) => (
                    <>
                      {k.name} {k.id === me.actor.id && <span className="tag">In use here</span>}
                    </>
                  ),
                },
                { title: 'Starts with', cell: (k) => <span className="mono">{k.prefix}…</span> },
                { title: 'Role', cell: (k) => k.role },
                { title: 'State', cell: state },
                {
                  title: 'Last used',
                  cell: (k) =>
                    k.lastUsedAt ? <Time value={k.lastUsedAt} /> : <span className="muted">Never</span>,
                },
                {
                  title: 'Expires',
                  cell: (k) =>
                    k.expiresAt ? (
                      new Date(k.expiresAt).toLocaleDateString('en', { dateStyle: 'medium' })
                    ) : (
                      <span className="muted">Never</span>
                    ),
                },
                {
                  title: '',
                  cell: (k) =>
                    !k.revokedAt &&
                    k.id !== me.actor.id && (
                      <Button kind="quiet" onClick={() => setRevoking(k)}>
                        Revoke
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {creating}
      {revoking && (
        <FormDialog
          title={`Revoke “${revoking.name}”?`}
          about="Whoever uses it is refused from now on. This cannot be undone."
          submit="Revoke the key"
          danger
          onClose={() => setRevoking(null)}
          run={(c) => c.organisation.revokeApiKey(revoking.id)}
        />
      )}
    </div>
  );
}

function Members() {
  const members = useLoad(['members'], (c) => c.organisation.members());
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [editing, setEditing] = useState<{ email: string; name: string; role: Role } | 'new' | null>(null);
  return (
    <div className="stack">
      <Note>
        <p>
          Members are the people behind personal API keys. Such a key never has more rights than its member.
        </p>
        <p>EventSchema has no passwords or invitations: people sign in with a key you give them.</p>
      </Note>
      <Card
        title="Team"
        flush
        actions={
          <Button kind="primary" onClick={() => setEditing('new')}>
            Add a member
          </Button>
        }
      >
        <Loaded from={members}>
          {(data) => (
            <Table
              rows={data}
              rowKey={(m) => m.id}
              empty={<Empty title="No members yet" />}
              columns={[
                { title: 'Name', cell: (m) => m.name || m.email },
                { title: 'Email', cell: (m) => m.email },
                { title: 'Role', cell: (m) => m.role },
                {
                  title: '',
                  cell: (m) => (
                    <span className="row" style={{ gap: 0 }}>
                      <Button kind="quiet" onClick={() => setEditing(m)}>
                        Edit
                      </Button>
                      <Button kind="quiet" onClick={() => setRemoving({ id: m.id, name: m.name || m.email })}>
                        Remove
                      </Button>
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {editing && (
        <FormDialog
          title={editing === 'new' ? 'Add a member' : `Change ${editing.name || editing.email}`}
          submit={editing === 'new' ? 'Add the member' : 'Save changes'}
          onClose={() => setEditing(null)}
          run={(c, form) =>
            c.organisation.saveMember({
              email: editing === 'new' ? text(form, 'email') : editing.email,
              role: text(form, 'role') as Role,
              ...(text(form, 'name') ? { name: text(form, 'name') } : {}),
            })
          }
        >
          {editing === 'new' && (
            <Field label="Email">
              <Input name="email" type="email" required />
            </Field>
          )}
          <Field label="Name">
            <Input name="name" defaultValue={editing === 'new' ? '' : editing.name} />
          </Field>
          <Field label="Role">
            <Select
              name="role"
              defaultValue={editing === 'new' ? 'developer' : editing.role}
              options={ROLES}
            />
          </Field>
        </FormDialog>
      )}
      {removing && (
        <FormDialog
          title={`Remove ${removing.name}?`}
          about="Their personal API keys stop working."
          submit="Remove the member"
          danger
          onClose={() => setRemoving(null)}
          run={(c) => c.organisation.removeMember(removing.id)}
        />
      )}
    </div>
  );
}

const RIGHTS: ReadonlyArray<readonly [string, Role]> = [
  ['Read schemas, services, reports and settings', 'viewer'],
  ['Report usage, register services and declare dependencies', 'reporter'],
  ['Register schemas and submit versions', 'developer'],
  ['Approve, deprecate, delete and restore schemas', 'maintainer'],
  ['Change namespaces and environments, read the audit log', 'maintainer'],
  ['Change policies, settings, members and API keys, purge schemas', 'admin'],
];
function Roles() {
  const { me } = useSession();
  return (
    <div className="stack">
      <p>
        You are signed in as <strong>{me.actor.name}</strong> with the role <strong>{me.role}</strong>.
      </p>
      <Card flush>
        <Table
          rows={RIGHTS}
          rowKey={([right]) => right}
          columns={[
            { title: 'Right', cell: ([right]) => right },
            ...ROLES.map((role) => ({
              title: `${role.charAt(0).toUpperCase()}${role.slice(1)}`,
              cell: ([, from]: readonly [string, Role]) =>
                ROLES.indexOf(role) >= ROLES.indexOf(from) ? 'Yes' : <span className="muted">No</span>,
            })),
          ]}
        />
      </Card>
    </div>
  );
}

const KINDS = ['production', 'staging', 'development', 'test'] as const satisfies readonly EnvironmentKind[];
function Environments() {
  const { can } = useSession();
  const environments = useLoad(['environments'], (c) => c.services.environments());
  const [add, adding] = useDialog((close) => (
    <FormDialog
      title="Add an environment"
      submit="Add the environment"
      onClose={close}
      run={(c, form) => c.services.saveEnvironment(text(form, 'name'), text(form, 'kind') as EnvironmentKind)}
    >
      <Field label="Name">
        <Input name="name" required placeholder="eu-production" />
      </Field>
      <Field label="Kind" hint="Policies can treat production differently.">
        <Select name="kind" options={KINDS} />
      </Field>
    </FormDialog>
  ));
  const change = useAction<{ name: string; kind: EnvironmentKind }>((c, e) =>
    c.services.saveEnvironment(e.name, e.kind),
  );
  return (
    <div className="stack">
      {change.error && <ErrorNote error={change.error} />}
      <Card
        title="Environments"
        flush
        actions={can('environment:write') && <Button onClick={add}>Add an environment</Button>}
      >
        <Loaded from={environments}>
          {(data) => (
            <Table
              rows={data}
              rowKey={(e) => e.id}
              empty={<Empty title="No environment yet">The first report or declaration creates one.</Empty>}
              columns={[
                { title: 'Name', cell: (e) => e.name },
                {
                  title: 'Kind',
                  cell: (e) =>
                    can('environment:write') ? (
                      <Select
                        aria-label={`Kind of ${e.name}`}
                        style={{ width: 'auto' }}
                        value={e.kind}
                        options={KINDS}
                        onChange={(x) =>
                          change.run({ name: e.name, kind: x.target.value as EnvironmentKind })
                        }
                      />
                    ) : (
                      e.kind
                    ),
                },
                { title: 'Since', cell: (e) => <Time value={e.createdAt} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {adding}
    </div>
  );
}

const GUIDES = {
  cli: [
    'Command line',
    (url: string) => `export EVENTSCHEMA_URL=${url}
export EVENTSCHEMA_API_KEY=…

eventschema init
eventschema check`,
  ],
  action: [
    'GitHub Action',
    (url: string) => `- uses: Ethdia27/Event-Schema@main
  with:
    registry: ${url}
    api-key: \${{ secrets.EVENTSCHEMA_API_KEY }}`,
  ],
  sdk: [
    'TypeScript SDK',
    (url: string) => `import { EventSchemaClient } from '@eventschema/sdk';

const client = new EventSchemaClient({
  baseUrl: '${url}',
  apiKey: process.env.EVENTSCHEMA_API_KEY,
});
const validator = client.validator();
const result = await validator.validate('order.created', payload);`,
  ],
  kafka: [
    'Kafka',
    (url: string) => `import { sendEvents } from '@eventschema/kafka';
import { MessageGuard } from '@eventschema/messaging';
import { EventSchemaClient } from '@eventschema/sdk';

const client = new EventSchemaClient({
  baseUrl: '${url}',
  apiKey: process.env.EVENTSCHEMA_API_KEY,
});
const guard = new MessageGuard({
  validator: client.validator(),
  usage: client.usage({ service: 'checkout', environment: 'production' }),
});
await sendEvents(producer, guard, {
  topic: 'orders',
  events: [{ event: 'order.created', payload }],
});`,
  ],
} as const;

function Integrations() {
  const [guide, setGuide] = useState<keyof typeof GUIDES>('cli');
  const days7 = new Date(Math.floor(Date.now() / 86_400_000 - 6) * 86_400_000).toISOString();
  const usage = useLoad(['usage', 'reporters', days7], (c) => c.services.usageTotals({ since: days7 }));
  const snippet = GUIDES[guide][1](window.location.origin);
  return (
    <div className="stack">
      <Card title="Connect a repository or a service">
        <div className="stack">
          <Segments
            label="Integration"
            value={guide}
            onChange={setGuide}
            options={Object.entries(GUIDES).map(
              ([id, [label]]) => [id as keyof typeof GUIDES, label] as const,
            )}
          />
          <pre className="mono" style={{ margin: 0, overflow: 'auto' }}>
            {snippet}
          </pre>
          <Note>
            <p>
              The packages are not published on npm. Build them from the repository, as its README describes.
            </p>
          </Note>
          <div className="row">
            <CopyButton value={snippet} />
            <span className="muted small">
              There are packages for RabbitMQ, NATS, EventBridge and Google Pub/Sub too. The API is described
              at{' '}
              <a href="/docs" target="_blank" rel="noreferrer">
                /docs
              </a>
              .
            </span>
          </div>
        </div>
      </Card>
      <Card title="Services that reported in the last 7 days" flush>
        <Loaded from={usage}>
          {(rows) => (
            <Table
              rows={[...Map.groupBy(rows, (r) => `${r.service}\n${r.environment}`)]
                .map(([key, list]) => ({
                  service: key.split('\n')[0]!,
                  environment: key.split('\n')[1]!,
                  last: list
                    .map((r) => r.lastBucket)
                    .sort()
                    .at(-1)!,
                  messages: list.reduce((sum, r) => sum + r.messageCount, 0),
                }))
                .sort((a, b) => a.service.localeCompare(b.service))}
              rowKey={(r) => `${r.service}${r.environment}`}
              to={(r) => `/services/${encodeURIComponent(r.service)}`}
              empty={<Empty title="No service has reported" />}
              columns={[
                { title: 'Service', cell: (r) => r.service },
                { title: 'Environment', cell: (r) => r.environment },
                { title: 'Messages', numeric: true, cell: (r) => r.messages.toLocaleString('en') },
                { title: 'Last hour reported', cell: (r) => <Time value={r.last} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
    </div>
  );
}

function Audit() {
  const [params, setParams] = useSearchParams();
  const [cursors, setCursors] = useState<string[]>([]);
  const action = params.get('action') ?? '';
  const cursor = cursors.at(-1);
  const log = useLoad(['audit', action, cursor], (c) =>
    c.organisation.auditLog({ limit: 50, ...(action ? { action } : {}), ...(cursor ? { cursor } : {}) }),
  );
  return (
    <div className="stack">
      <div className="filters">
        <Field label="Action">
          <Select
            value={action}
            options={[
              ['', 'All'],
              ...AUDIT_ACTIONS.map((a) => [a, a.replace('.', ' ').replaceAll('_', ' ')] as const),
            ]}
            onChange={(e) => {
              setCursors([]);
              setParams(
                { tab: 'audit', ...(e.target.value ? { action: e.target.value } : {}) },
                { replace: true },
              );
            }}
          />
        </Field>
      </div>
      <Card flush>
        <Loaded from={log}>
          {({ data }) => (
            <Table
              rows={data}
              rowKey={(r) => r.id}
              empty={<Empty title="No entry" />}
              columns={[
                { title: 'What happened', cell: (r) => <AuditLine record={r} /> },
                {
                  title: 'Details',
                  cell: (r) => (
                    <span className="mono small muted">
                      {r.details && Object.keys(r.details).length > 0
                        ? JSON.stringify(r.details).slice(0, 160)
                        : ''}
                    </span>
                  ),
                },
                {
                  title: 'Request',
                  cell: (r) => <span className="mono small muted">{r.requestId ?? ''}</span>,
                },
                { title: 'When', cell: (r) => <Time value={r.createdAt} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
      <div className="row">
        <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
          Newer
        </Button>
        <Button
          disabled={!log.data?.nextCursor}
          onClick={() => setCursors([...cursors, log.data!.nextCursor!])}
        >
          Older
        </Button>
      </div>
    </div>
  );
}
