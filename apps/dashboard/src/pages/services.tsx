import type { ServiceRecord } from '@eventschema/core';
import { Network, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useEntity, useLoad, useSession } from '../api.js';
import { DailyChart, lastDays, sumByDay } from '../charts.js';
import { EventPicker } from '../picker.js';
import { DependencyTable } from '../reports.js';
import {
  Button,
  Card,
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
  Time,
  text,
  useAction,
  useDialog,
} from '../ui.js';

const path = (name: string): string => `/services/${encodeURIComponent(name)}`;

export function Services() {
  const { can } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [cursors, setCursors] = useState<string[]>([]);
  const application = params.get('application') ?? '';
  const cursor = cursors.at(-1);
  const services = useLoad(['services', application, cursor], (c) =>
    c.services.list({ limit: 100, ...(application ? { application } : {}), ...(cursor ? { cursor } : {}) }),
  );
  const [add, dialog] = useDialog((close) => (
    <ServiceDialog onClose={close} onDone={(s) => navigate(path(s.name))} />
  ));
  return (
    <Page
      title="Services"
      about="Applications that produce or consume events. Telemetry adds the ones nobody registered."
      actions={
        can('service:write') && (
          <Button kind="primary" onClick={add}>
            <Plus size={15} aria-hidden />
            Register a service
          </Button>
        )
      }
    >
      {application && (
        <div className="row small">
          <Button onClick={() => setParams({})}>Application: {application} (remove)</Button>
        </div>
      )}
      <Card flush>
        <Loaded from={services}>
          {({ data }) => (
            <Table
              rows={data}
              rowKey={(s) => s.id}
              to={(s) => path(s.name)}
              empty={<Empty title="No service yet">Register one, or let a service report its usage.</Empty>}
              columns={[
                { title: 'Service', cell: (s) => s.name },
                {
                  title: 'Application',
                  cell: (s) =>
                    s.application ? (
                      <Link to={`?application=${encodeURIComponent(s.application)}`}>{s.application}</Link>
                    ) : (
                      <span className="muted">None</span>
                    ),
                },
                { title: 'Owner', cell: (s) => s.owner ?? <span className="muted">No owner</span> },
                {
                  title: 'Known from',
                  cell: (s) =>
                    s.origin === 'registered' ? 'Registration' : <State tone="warning">Telemetry only</State>,
                },
                { title: 'Changed', cell: (s) => <Time value={s.updatedAt} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {(cursors.length > 0 || services.data?.nextCursor) && (
        <div className="row">
          <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
            Previous
          </Button>
          <Button
            disabled={!services.data?.nextCursor}
            onClick={() => setCursors([...cursors, services.data!.nextCursor!])}
          >
            Next
          </Button>
        </div>
      )}
      {dialog}
    </Page>
  );
}

function ServiceDialog({
  service,
  onClose,
  onDone,
}: {
  service?: ServiceRecord;
  onClose: () => void;
  onDone?: (service: ServiceRecord) => void;
}) {
  return (
    <FormDialog
      title={service ? `Change ${service.name}` : 'Register a service'}
      submit={service ? 'Save changes' : 'Register'}
      onClose={onClose}
      run={(c, form) =>
        c.services.save({
          name: service?.name ?? text(form, 'name'),
          application: text(form, 'application') || null,
          owner: text(form, 'owner') || null,
          description: text(form, 'description'),
        })
      }
      onDone={({ service: saved }) => onDone?.(saved)}
    >
      {!service && (
        <Field label="Name" hint="The name the service reports in its telemetry">
          <Input name="name" required />
        </Field>
      )}
      <Field label="Application">
        <Input name="application" defaultValue={service?.application ?? ''} />
      </Field>
      <Field label="Owner">
        <Input name="owner" defaultValue={service?.owner ?? ''} />
      </Field>
      <Field label="Description">
        <Input name="description" defaultValue={service?.description ?? ''} />
      </Field>
    </FormDialog>
  );
}

export function Service() {
  const { name = '' } = useParams();
  const { can } = useSession();
  const navigate = useNavigate();
  const service = useEntity(['service', name], (c) => c.services.get(name));
  const dependencies = useEntity(['dependencies', name], (c) => c.services.dependencies({ service: name }));
  const days = lastDays(14);
  const since = `${days[0]}T00:00:00Z`;
  const usage = useLoad(['usage', 'service', name, since], (c) =>
    c.services.usageByDay({ service: name, since }),
  );
  const environments = useLoad(['environments'], (c) => c.services.environments()).data ?? [];
  const [edit, editing] = useDialog((close) => <ServiceDialog service={service.data!} onClose={close} />);
  const [declare, declaring] = useDialog((close) => (
    <DeclareDialog service={name} environments={environments.map((e) => e.name)} onClose={close} />
  ));
  const [remove, removing] = useDialog((close) => (
    <FormDialog
      title={`Delete ${name}?`}
      about="Its declarations and reported usage go with it. If it still reports, it will appear again."
      submit="Delete the service"
      danger
      onClose={close}
      run={(c) => c.services.delete(name)}
      onDone={() => navigate('/services')}
    />
  ));
  const withdraw = useAction<{ event: string; role: 'producer' | 'consumer'; environment: string }>((c, d) =>
    c.services.withdraw(name, d.environment, d),
  );
  if (!service.data)
    return (
      <Page title={name}>
        {service.error ? <ErrorNote error={service.error} /> : <p className="muted small">Loading…</p>}
      </Page>
    );
  const s = service.data;
  const declared = (dependencies.data ?? []).filter((d) => d.declared);
  return (
    <Page
      title={s.name}
      about={
        s.description ||
        [s.application, s.owner && `owned by ${s.owner}`].filter(Boolean).join(', ') ||
        'Not described yet.'
      }
      actions={
        <>
          <Link className="button" to={`/architecture?focus=${encodeURIComponent(`service:${s.id}`)}`}>
            <Network size={15} aria-hidden />
            Show in graph
          </Link>
          {can('service:write') && <Button onClick={edit}>Edit</Button>}
          {can('dependency:declare') && (
            <Button kind="primary" onClick={declare}>
              Declare a dependency
            </Button>
          )}
        </>
      }
    >
      {s.origin === 'observed' && (
        <Note tone="warning">
          <p>This service is only known from telemetry.</p>
          <p>Edit it to give it an owner, so that someone can be told about changes.</p>
        </Note>
      )}
      <Loaded from={dependencies}>
        {(all) => (
          <div className="stack">
            <Card title="Consumes" flush>
              <DependencyTable
                show="event"
                rows={all.filter((d) => d.role === 'consumer')}
                empty={<Empty title="Consumes nothing, as far as is known" />}
              />
            </Card>
            <Card title="Produces" flush>
              <DependencyTable
                show="event"
                rows={all.filter((d) => d.role === 'producer')}
                empty={<Empty title="Produces nothing, as far as is known" />}
              />
            </Card>
          </div>
        )}
      </Loaded>
      <div className="split wide-left">
        <Card title="Messages per day">
          <Loaded from={usage}>
            {(rows) =>
              rows.length === 0 ? (
                <Empty title="No traffic reported in the last 14 days" />
              ) : (
                <DailyChart
                  days={days}
                  label={`Messages of ${name} per day`}
                  series={[
                    {
                      name: 'Produced',
                      colour: '--series-1',
                      values: sumByDay(
                        days,
                        rows.filter((r) => r.role === 'producer'),
                        (r) => r.messageCount,
                      ),
                    },
                    {
                      name: 'Consumed',
                      colour: '--series-2',
                      values: sumByDay(
                        days,
                        rows.filter((r) => r.role === 'consumer'),
                        (r) => r.messageCount,
                      ),
                    },
                    {
                      name: 'Failed',
                      colour: '--series-3',
                      values: sumByDay(days, rows, (r) => r.errorCount),
                    },
                  ]}
                />
              )
            }
          </Loaded>
        </Card>
        <Card title="Declarations">
          <div className="stack">
            {withdraw.error && <ErrorNote error={withdraw.error} />}
            {declared.length === 0 ? (
              <p className="muted">Nothing is declared. What is shown above comes from telemetry.</p>
            ) : (
              declared.map((d) => (
                <div className="row" key={`${d.namespace}/${d.event}${d.role}${d.environment}`}>
                  <span className="grow">
                    {d.role === 'producer' ? 'Produces' : 'Consumes'} <span className="mono">{d.event}</span>{' '}
                    in {d.environment}
                  </span>
                  {can('dependency:declare') && (
                    <Button
                      kind="quiet"
                      disabled={withdraw.isRunning}
                      onClick={() =>
                        withdraw.run({
                          event: `${d.namespace}/${d.event}`,
                          role: d.role,
                          environment: d.environment,
                        })
                      }
                    >
                      Withdraw
                    </Button>
                  )}
                </div>
              ))
            )}
            {can('service:write') && (
              <div>
                <Button kind="danger" onClick={remove}>
                  Delete the service…
                </Button>
              </div>
            )}
          </div>
        </Card>
      </div>
      {editing}
      {declaring}
      {removing}
    </Page>
  );
}

function DeclareDialog({
  service,
  environments,
  onClose,
}: {
  service: string;
  environments: string[];
  onClose: () => void;
}) {
  const [event, setEvent] = useState('');
  return (
    <FormDialog
      title={`Declare a dependency of ${service}`}
      submit="Declare"
      onClose={onClose}
      run={(c, form) => {
        const version = Number(text(form, 'version'));
        return c.services.declare(service, text(form, 'environment'), [
          {
            event: event || text(form, 'other'),
            role: text(form, 'role') as 'producer' | 'consumer',
            ...(version ? { version } : {}),
          },
        ]);
      }}
    >
      <Field label="Role">
        <Select
          name="role"
          options={[
            ['consumer', 'Consumes'],
            ['producer', 'Produces'],
          ]}
        />
      </Field>
      <EventPicker value="" onChange={setEvent} />
      {!event && (
        <Field label="Or an event without a schema" hint="For example payment.settled">
          <Input name="other" />
        </Field>
      )}
      <Field label="Environment">
        <Input
          name="environment"
          required
          defaultValue={
            environments.includes('production') ? 'production' : (environments[0] ?? 'production')
          }
          list="environments"
        />
      </Field>
      <datalist id="environments">
        {environments.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <Field label="Version" hint="Leave empty if it follows the current one">
        <Input name="version" type="number" min={1} />
      </Field>
    </FormDialog>
  );
}
