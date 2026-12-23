import type { CompatibilityReport } from '@eventschema/compatibility';
import type { CompatibilityCheckRecord } from '@eventschema/core';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { eventPath, shortRef, useEntity, useLoad } from '../api.js';
import { EventPicker } from '../picker.js';
import { CheckState, CompatibilityResult } from '../reports.js';
import { Button, Card, Dialog, Empty, Loaded, Page, Segments, Table, Tabs, Time, useTab } from '../ui.js';
import { Compare } from './event.js';

export function Compatibility() {
  const tab = useTab('compare');
  return (
    <Page
      title="Compatibility"
      about="Whether readers and writers on different versions still understand each other."
    >
      <Tabs
        active={tab}
        tabs={[
          ['compare', 'Compare versions'],
          ['history', 'Past checks'],
          ['policies', 'Policies'],
        ]}
      />
      {tab === 'compare' && <CompareTab />}
      {tab === 'history' && <HistoryTab />}
      {tab === 'policies' && <PoliciesTab />}
    </Page>
  );
}

function CompareTab() {
  const [params, setParams] = useSearchParams();
  const event = params.get('event') ?? '';
  const detail = useEntity(['event', event], (c) => c.events.get(event), event !== '');
  return (
    <div className="stack">
      <div style={{ maxWidth: 420 }}>
        <EventPicker
          value={event}
          onChange={(next) => setParams({ tab: 'compare', event: next }, { replace: true })}
        />
      </div>
      {event === '' ? (
        <Card>
          <Empty title="Choose an event to compare its versions">
            You will see every change by field, and what it means in both directions.
          </Empty>
        </Card>
      ) : (
        <Loaded from={detail}>{(d) => <Compare key={event} event={event} versions={d.versions} />}</Loaded>
      )}
    </div>
  );
}

function HistoryTab() {
  const [params, setParams] = useSearchParams();
  const only = params.get('result') === 'violations';
  const [limit, setLimit] = useState(50);
  const [open, setOpen] = useState<CompatibilityCheckRecord | null>(null);
  const checks = useLoad(['checks', only, limit], (c) =>
    c.schemas.checks(null, { limit, ...(only ? { compatible: false } : {}) }),
  );
  return (
    <div className="stack">
      <Segments
        label="Result"
        value={only ? 'violations' : 'all'}
        onChange={(v) =>
          setParams({ tab: 'history', ...(v === 'violations' ? { result: v } : {}) }, { replace: true })
        }
        options={[
          ['all', 'All checks'],
          ['violations', 'Violations only'],
        ]}
      />
      <Card flush>
        <Loaded from={checks}>
          {({ data }) => (
            <Table
              rows={data}
              rowKey={(c) => c.id}
              empty={
                <Empty title={only ? 'No violation recorded' : 'No check recorded yet'}>
                  Every submitted version is checked, and every check is kept.
                </Empty>
              }
              columns={[
                {
                  title: 'Event',
                  cell: (c) =>
                    c.schema.status === 'deleted' ? (
                      <span className="muted">
                        {c.schema.name ? `${shortRef(c.schema)}, deleted` : 'Purged schema'}
                      </span>
                    ) : (
                      <Link className="mono event-name" to={eventPath(c.schema)}>
                        {shortRef(c.schema)}
                      </Link>
                    ),
                },
                { title: 'Result', cell: (c) => <CheckState status={c.status} /> },
                {
                  title: 'Candidate',
                  cell: (c) => (c.version ? `v${c.version}` : <span className="muted">Not stored</span>),
                },
                {
                  title: 'Compared with',
                  cell: (c) =>
                    c.against.length === 0 ? (
                      <span className="muted">Nothing, first version</span>
                    ) : (
                      c.against.map((v) => `v${v}`).join(', ')
                    ),
                },
                { title: 'Policy', cell: (c) => c.policy },
                { title: 'By', cell: (c) => c.createdBy },
                { title: 'When', cell: (c) => <Time value={c.createdAt} /> },
                {
                  title: '',
                  cell: (c) => (
                    <Button kind="quiet" onClick={() => setOpen(c)}>
                      Open report
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {checks.data?.nextCursor && limit < 200 && (
        <Button onClick={() => setLimit(limit + 50)}>Show more</Button>
      )}
      {open && (
        <Dialog title="Compatibility report" onClose={() => setOpen(null)} wide>
          <CompatibilityResult report={open.report as unknown as CompatibilityReport} />
          <footer>
            <Button onClick={() => setOpen(null)}>Close</Button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}

const RULES = [
  ['BACKWARD', 'A new version can read data written with the previous one.', 'Consumers'],
  ['BACKWARD_TRANSITIVE', 'A new version can read data written with every earlier one.', 'Consumers'],
  ['FORWARD', 'The previous version can read data written with the new one.', 'Producers'],
  ['FORWARD_TRANSITIVE', 'Every earlier version can read data written with the new one.', 'Producers'],
  ['FULL', 'Both, against the previous version.', 'Either'],
  ['FULL_TRANSITIVE', 'Both, against every earlier version.', 'Either'],
  ['NONE', 'Nothing is enforced. Changes are still reported.', 'Agree on it'],
] as const;

function PoliciesTab() {
  const organisation = useLoad(['organisation'], (c) => c.organisation.get());
  const namespaces = useLoad(['namespaces'], (c) => c.schemas.namespaces());
  return (
    <div className="stack">
      <Card title="What each policy promises" flush>
        <Table
          rows={RULES}
          rowKey={([id]) => id}
          columns={[
            { title: 'Policy', cell: ([id]) => <span className="mono">{id}</span> },
            { title: 'Promise', cell: ([, promise]) => promise },
            { title: 'Who upgrades first', cell: ([, , first]) => first },
          ]}
        />
      </Card>
      <Card title="Where they apply" flush>
        <Loaded from={organisation}>
          {(o) => (
            <Table
              rows={[
                {
                  name: 'Default of the organisation',
                  policy: o.settings.defaultCompatibilityPolicy,
                  own: true,
                  schemas: null as number | null,
                },
                ...(namespaces.data ?? []).map((n) => ({
                  name: n.name,
                  policy: n.compatibilityPolicy ?? o.settings.defaultCompatibilityPolicy,
                  own: n.compatibilityPolicy !== null,
                  schemas: n.schemas as number | null,
                })),
              ]}
              rowKey={(r) => r.name}
              columns={[
                {
                  title: 'Scope',
                  cell: (r) =>
                    r.schemas === null ? (
                      r.name
                    ) : (
                      <Link to={`/schemas?namespace=${encodeURIComponent(r.name)}`}>{r.name}</Link>
                    ),
                },
                { title: 'New schemas use', cell: (r) => <span className="mono">{r.policy}</span> },
                {
                  title: 'Set by',
                  cell: (r) =>
                    r.schemas === null ? (
                      'Settings'
                    ) : r.own ? (
                      'Namespace'
                    ) : (
                      <span className="muted">Inherited</span>
                    ),
                },
                { title: 'Schemas', numeric: true, cell: (r) => r.schemas ?? '' },
              ]}
            />
          )}
        </Loaded>
      </Card>
      <p className="small muted">
        A schema keeps the policy it was registered with until someone changes it on its page.
      </p>
    </div>
  );
}
