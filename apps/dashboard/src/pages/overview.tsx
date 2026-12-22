import { Plus } from 'lucide-react';
import { Link } from 'react-router';
import { useLoad, useSession } from '../api.js';
import { DailyChart, lastDays, sumByDay } from '../charts.js';
import { AuditLine } from '../reports.js';
import { Card, capital, count, Empty, Loaded, Page, State, Time, type Tone } from '../ui.js';

const PERIOD = 30;
const DAYS = 14;

export function Overview() {
  const { can, me } = useSession();
  const overview = useLoad(['overview', PERIOD], (c) => c.organisation.overview(PERIOD));
  const insights = useLoad(['insights'], (c) => c.services.insights());
  const days = lastDays(DAYS);
  const since = `${days[0]}T00:00:00Z`;
  const usage = useLoad(['usage', since], (c) => c.services.usageByDay({ since }));
  const validation = useLoad(['validation', since], (c) => c.organisation.validationByDay({ since }));

  const add = can('schema:write') && (
    <Link className="button primary" to="/schemas/new">
      <Plus size={15} aria-hidden />
      Register a schema
    </Link>
  );
  if (overview.data && overview.data.schemas.total === 0 && overview.data.services.total === 0)
    return <FirstSteps action={add} />;

  return (
    <Page
      title={me.organisation.name}
      about="What your services say to each other, and where that is about to break."
      actions={add}
    >
      <Loaded from={overview}>
        {(o) => (
          <div className="tiles">
            <Tile
              to="/schemas"
              label="Schemas"
              value={o.schemas.total}
              hint={o.schemas.deprecated > 0 ? `${o.schemas.deprecated} deprecated` : 'None deprecated'}
            />
            <Tile
              to="/architecture"
              label="Events"
              value={o.events.total}
              hint={
                o.events.withoutSchema > 0
                  ? `${o.events.withoutSchema} without a schema`
                  : 'All have a schema'
              }
            />
            <Tile
              to="/services"
              label="Services"
              value={o.services.total}
              hint={
                o.services.observedOnly > 0
                  ? `${o.services.observedOnly} seen but not registered`
                  : 'All registered'
              }
            />
            <Tile
              to="/compatibility?tab=history&result=violations"
              label="Compatibility violations"
              value={o.compatibilityViolations}
              hint={`Last ${o.periodDays} days, published or not`}
            />
            <Tile
              to="/governance?tab=deprecations"
              label="Deprecated versions"
              value={o.versions.deprecated}
              hint="Still readable, not for new use"
            />
            <Tile
              to="/governance"
              label="Waiting for approval"
              value={o.pendingApprovals}
              hint={o.pendingApprovals > 0 ? 'Needs a decision' : 'Nothing to decide'}
            />
          </div>
        )}
      </Loaded>

      <div className="split wide-left">
        <Card title="Messages consumed per day">
          <Loaded from={usage}>
            {(rows) => {
              const consumed = rows.filter((r) => r.role === 'consumer');
              return consumed.length === 0 ? (
                <Empty title="No service has reported traffic yet">
                  <span>
                    The SDK and the broker integrations report message counts.{' '}
                    <Link to="/settings?tab=integrations">Set one up</Link>
                  </span>
                </Empty>
              ) : (
                <DailyChart
                  days={days}
                  label={`Messages consumed per day, last ${DAYS} days`}
                  series={[
                    {
                      name: 'Messages',
                      colour: '--series-1',
                      values: sumByDay(days, consumed, (r) => r.messageCount),
                    },
                  ]}
                />
              );
            }}
          </Loaded>
        </Card>
        <Card title="Needs attention" flush>
          <Loaded from={insights}>
            {(i) => {
              const findings: Array<[Tone, number, string, string]> = [
                [
                  'critical',
                  i.unregisteredEvents.total,
                  'event used without a schema',
                  'events used without a schema',
                ],
                [
                  'warning',
                  i.deprecatedUsage.total,
                  'use of a deprecated version',
                  'uses of a deprecated version',
                ],
                [
                  'warning',
                  i.outdatedServices.total,
                  'service behind the current version',
                  'services behind the current version',
                ],
                [
                  'none',
                  i.eventsWithoutConsumers.total,
                  'event without a known consumer',
                  'events without a known consumer',
                ],
                [
                  'none',
                  i.eventsWithoutProducers.total,
                  'event without a known producer',
                  'events without a known producer',
                ],
                ['info', i.cycles.total, 'loop between services', 'loops between services'],
              ];
              const open = findings.filter(([, n]) => n > 0);
              if (open.length === 0)
                return (
                  <Empty title="Nothing stands out">
                    Every known event has a schema, a producer and a consumer.
                  </Empty>
                );
              return (
                <table>
                  <tbody>
                    {open.map(([tone, n, one, many]) => (
                      <tr key={one}>
                        <td>
                          <Link to="/architecture?tab=findings" style={{ color: 'inherit' }}>
                            <State tone={tone}>{count(n, one, many)}</State>
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            }}
          </Loaded>
        </Card>
      </div>

      <div className="split wide-left">
        <Card
          title="Recent changes"
          flush
          actions={can('audit:read') && <Link to="/settings?tab=audit">Audit log</Link>}
        >
          <Loaded from={overview}>
            {(o) =>
              o.recentChanges.length === 0 ? (
                <Empty title="No changes yet" />
              ) : (
                <table>
                  <tbody>
                    {o.recentChanges.slice(0, 9).map((record) => (
                      <tr key={record.id}>
                        <td>
                          <AuditLine record={record} />
                        </td>
                        <td className="muted num" style={{ whiteSpace: 'nowrap' }}>
                          <Time value={record.createdAt} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            }
          </Loaded>
        </Card>
        <Card title="Rejected payloads per day">
          <Loaded from={validation}>
            {(rows) => {
              const total = rows.reduce((sum, r) => sum + r.count, 0);
              if (total === 0) return <Empty title="No validation has been reported yet" />;
              const rejected = rows.filter((r) => r.outcome !== 'valid');
              const reasons = Map.groupBy(rejected, (r) => r.outcome);
              const failed = rejected.reduce((sum, r) => sum + r.count, 0);
              return (
                <div className="stack">
                  <p className="muted">
                    {failed === 0
                      ? `All ${count(total, 'validated payload')} matched`
                      : `${failed.toLocaleString('en')} of ${count(total, 'validated payload')} failed`}
                    {reasons.size > 1 &&
                      `: ${[...reasons].map(([reason, list]) => `${list.reduce((sum, r) => sum + r.count, 0).toLocaleString('en')} ${capital(reason).toLowerCase()}`).join(', ')}`}
                  </p>
                  <DailyChart
                    days={days}
                    height={150}
                    label={`Rejected payloads per day, last ${DAYS} days`}
                    series={[
                      {
                        name: 'Rejected',
                        colour: '--series-1',
                        values: sumByDay(days, rejected, (r) => r.count),
                      },
                    ]}
                  />
                </div>
              );
            }}
          </Loaded>
        </Card>
      </div>
    </Page>
  );
}

function Tile({ to, label, value, hint }: { to: string; label: string; value: number; hint: string }) {
  return (
    <Link to={to} className="tile">
      <span className="label">{label}</span>
      <span className="value">{value.toLocaleString('en')}</span>
      <span className="hint">{hint}</span>
    </Link>
  );
}

function FirstSteps({ action }: { action: React.ReactNode }) {
  return (
    <Page title="Your registry is empty" about="Three steps make it useful.">
      <Card>
        <ol className="steps">
          <li>
            <div className="tight">
              <h3>Register the first schema</h3>
              <p className="muted">
                Paste a JSON Schema, Avro, Protobuf, AsyncAPI or CloudEvents definition, or run `eventschema
                register` in a repository that has some.
              </p>
              <div className="row">{action}</div>
            </div>
          </li>
          <li>
            <div className="tight">
              <h3>Say who produces and consumes it</h3>
              <p className="muted">
                Declare the dependencies of a <Link to="/services">service</Link>, or let its telemetry show
                them.
              </p>
            </div>
          </li>
          <li>
            <div className="tight">
              <h3>Check changes before they ship</h3>
              <p className="muted">
                Add the GitHub Action or the command line tool to your pipeline.{' '}
                <Link to="/settings?tab=integrations">See how</Link>
              </p>
            </div>
          </li>
        </ol>
      </Card>
    </Page>
  );
}
