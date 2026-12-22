import { Graph as Layout, layout } from '@dagrejs/dagre';
import type { Evidence, HealthStatus } from '@eventschema/core';
import type { GraphEdge, GraphInsights, GraphNode, GraphView, UsageSummary } from '@eventschema/graph';
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { eventPath, shortRef, useLoad } from '../api.js';
import { EvidenceMark, HealthMark } from '../reports.js';
import {
  Button,
  Card,
  count,
  Empty,
  Field,
  Loaded,
  Note,
  Page,
  Select,
  State,
  Table,
  Tabs,
  useTab,
} from '../ui.js';
import { useNamespaces } from './schemas.js';

const FILTERS = ['namespace', 'application', 'environment', 'evidence', 'role', 'focus', 'depth'] as const;

export function Architecture() {
  const tab = useTab('graph');
  const insights = useLoad(['insights'], (c) => c.services.insights());
  const findings = insights.data && Object.values(insights.data).reduce((sum, x) => sum + x.total, 0);
  return (
    <Page
      title="Event architecture"
      about="Who produces and consumes what, from declarations and from telemetry."
    >
      <Tabs
        active={tab}
        tabs={[
          ['graph', 'Graph'],
          ['findings', 'Findings', findings],
        ]}
      />
      {tab === 'graph' ? <GraphTab /> : <Loaded from={insights}>{(i) => <Findings insights={i} />}</Loaded>}
    </Page>
  );
}

function GraphTab() {
  const [params, setParams] = useSearchParams();
  const [limit, setLimit] = useState(150);
  const [selected, setSelected] = useState<string | null>(params.get('focus'));
  const [isTable, setTable] = useState(false);
  const namespaces = useNamespaces();
  const environments = useLoad(['environments'], (c) => c.services.environments()).data ?? [];
  const services =
    useLoad(['services', 'applications'], (c) => c.services.list({ limit: 200 })).data?.data ?? [];
  const applications = [...new Set(services.flatMap((s) => (s.application ? [s.application] : [])))].sort();
  const get = (name: string): string => params.get(name) ?? '';
  const set = (changes: Partial<Record<(typeof FILTERS)[number], string>>): void =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [name, value] of Object.entries(changes))
          if (value) next.set(name, value);
          else next.delete(name);
        return next;
      },
      { replace: true },
    );
  const query = Object.fromEntries(FILTERS.flatMap((name) => (get(name) ? [[name, get(name)]] : [])));
  const graph = useLoad(['graph', query, limit], (c) => c.services.graph({ ...query, limit }));
  const focus = get('focus');

  return (
    <div className="stack">
      <div className="filters">
        <Field label="Namespace">
          <Select
            value={get('namespace')}
            onChange={(e) => set({ namespace: e.target.value })}
            options={[['', 'All'], ...namespaces.map((n) => n.name)]}
          />
        </Field>
        <Field label="Application">
          <Select
            value={get('application')}
            onChange={(e) => set({ application: e.target.value })}
            options={[['', 'All'], ...applications]}
          />
        </Field>
        <Field label="Environment">
          <Select
            value={get('environment')}
            onChange={(e) => set({ environment: e.target.value })}
            options={[['', 'All'], ...environments.map((e) => e.name)]}
          />
        </Field>
        <Field label="Evidence">
          <Select
            value={get('evidence')}
            onChange={(e) => set({ evidence: e.target.value })}
            options={[
              ['', 'Declared or observed'],
              ['declared', 'Declared'],
              ['observed', 'Observed'],
            ]}
          />
        </Field>
        <Field label="Connections">
          <Select
            value={get('role')}
            onChange={(e) => set({ role: e.target.value })}
            options={[
              ['', 'Produced and consumed'],
              ['producer', 'Produced'],
              ['consumer', 'Consumed'],
            ]}
          />
        </Field>
        <Button onClick={() => setTable(!isTable)}>{isTable ? 'Show graph' : 'Show table'}</Button>
      </div>
      {focus && (
        <div className="row small">
          <span>
            Only what is within
            <select
              className="input"
              aria-label="Steps"
              style={{ width: 'auto', minHeight: 26, padding: '1px 4px', margin: '0 6px' }}
              value={get('depth') || '2'}
              onChange={(e) => set({ depth: e.target.value })}
            >
              {[1, 2, 3, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {count(n, 'step')}
                </option>
              ))}
            </select>
            of <span className="mono">{graph.data?.nodes.find((n) => n.id === focus)?.label ?? focus}</span>
          </span>
          <Button kind="quiet" onClick={() => set({ focus: '', depth: '' })}>
            Show everything
          </Button>
        </div>
      )}
      <Loaded from={graph}>
        {(view) =>
          view.nodes.length === 0 ? (
            <Card>
              <Empty title="Nothing matches these filters">
                {params.size > 1 && (
                  <Button onClick={() => setParams({ tab: 'graph' })}>Clear the filters</Button>
                )}
              </Empty>
            </Card>
          ) : (
            <div className="stack">
              {isTable ? (
                <ConnectionTable view={view} />
              ) : (
                <div
                  className="split"
                  style={{ gridTemplateColumns: selected ? 'minmax(0, 1fr) 290px' : 'minmax(0, 1fr)' }}
                >
                  <div className="card graph">
                    <Canvas view={view} selected={selected} onSelect={setSelected} />
                  </div>
                  {selected && (
                    <Inspector
                      view={view}
                      id={selected}
                      onFocus={() => set({ focus: selected })}
                      onClose={() => setSelected(null)}
                    />
                  )}
                </div>
              )}
              <div className="key">
                <span>
                  <svg width="22" height="12" aria-hidden="true">
                    <rect x="0.5" y="0.5" width="21" height="11" rx="2" fill="none" stroke="var(--edge)" />
                  </svg>
                  Service
                </span>
                <span>
                  <svg width="22" height="12" aria-hidden="true">
                    <rect
                      x="0.5"
                      y="0.5"
                      width="21"
                      height="11"
                      rx="5.5"
                      fill="none"
                      stroke="var(--series-1)"
                    />
                  </svg>
                  Event
                </span>
                <span>
                  <svg width="22" height="12" aria-hidden="true">
                    <rect
                      x="0.5"
                      y="0.5"
                      width="21"
                      height="11"
                      rx="5.5"
                      fill="none"
                      stroke="var(--serious)"
                      strokeDasharray="3 2"
                    />
                  </svg>
                  Event without a schema
                </span>
                <span>
                  <svg width="26" height="4" aria-hidden="true">
                    <line x1="0" x2="26" y1="2" y2="2" stroke="var(--ink-2)" strokeWidth="1.5" />
                  </svg>
                  Seen in traffic
                </span>
                <span>
                  <svg width="26" height="4" aria-hidden="true">
                    <line
                      x1="0"
                      x2="26"
                      y1="2"
                      y2="2"
                      stroke="var(--ink-2)"
                      strokeWidth="1.5"
                      strokeDasharray="4 3"
                    />
                  </svg>
                  Only declared
                </span>
                <span>
                  <svg width="26" height="4" aria-hidden="true">
                    <line x1="0" x2="26" y1="2" y2="2" stroke="var(--critical)" strokeWidth="2.5" />
                  </svg>
                  Failing
                </span>
                <span className="grow" />
                <span>
                  {view.nextCursor
                    ? `First ${view.nodes.length} of ${view.totalNodes} services and events`
                    : `${count(view.nodes.filter((n) => n.type === 'service').length, 'service')}, ${count(view.nodes.filter((n) => n.type === 'event').length, 'event')}`}
                </span>
                {view.nextCursor && limit < 600 && (
                  <Button onClick={() => setLimit(limit + 150)}>Show more</Button>
                )}
              </div>
              {view.nextCursor && limit >= 600 && (
                <Note>
                  <p>
                    More than 600 nodes cannot be read as a picture. Filter, or select a node and focus on it.
                  </p>
                </Note>
              )}
            </div>
          )
        }
      </Loaded>
    </div>
  );
}

type FlowNode = Node<{ node: GraphNode; isDim: boolean; isSelected: boolean; direction: Direction }>;
const WIDTH = 190;
const HEIGHT = 56;

function GraphBox({ data: { node, isDim, isSelected, direction } }: NodeProps<FlowNode>) {
  const { attributes: a } = node;
  const isEvent = node.type === 'event';
  let note = String(a.application ?? a.owner ?? 'Service');
  if (isEvent && !a.registered) note = 'No schema';
  else if (isEvent) note = `${a.namespace}, ${a.currentVersion ? `v${a.currentVersion}` : 'deprecated'}`;
  return (
    <div
      className={`node ${node.type} ${isEvent && !a.registered ? 'unregistered' : ''} ${isDim ? 'dim' : ''} ${isSelected ? 'selected' : ''}`}
      title={node.label}
    >
      <Handle type="target" position={direction === 'LR' ? Position.Left : Position.Top} />
      <b>{node.label}</b>
      <span>{note}</span>
      <Handle type="source" position={direction === 'LR' ? Position.Right : Position.Bottom} />
    </div>
  );
}
const NODE_TYPES = { box: GraphBox };

type Direction = 'LR' | 'TB';
interface Arrangement {
  direction: Direction;
  positions: Map<string, { x: number; y: number }>;
}
/** Space that is usually available, for choosing the direction that can be shown larger. */
const VIEWPORT = { width: 1080, height: 560 };

/** Positions follow the flow of messages, in the direction that leaves the text larger. */
function arrange(view: GraphView): Arrangement {
  const attempts = (['LR', 'TB'] as const).map((rankdir) => {
    const graph = new Layout()
      .setGraph({ rankdir, nodesep: 18, ranksep: rankdir === 'LR' ? 70 : 54 })
      .setDefaultEdgeLabel(() => ({}));
    for (const node of view.nodes) graph.setNode(node.id, { width: WIDTH, height: HEIGHT });
    for (const edge of view.edges) {
      const [from, to] = flow(edge);
      graph.setEdge(from, to);
    }
    layout(graph);
    const { width = 1, height = 1 } = graph.graph() as { width?: number; height?: number };
    return { rankdir, graph, scale: Math.min(1, VIEWPORT.width / width, VIEWPORT.height / height) };
  });
  const best = attempts[1]!.scale > attempts[0]!.scale ? attempts[1]! : attempts[0]!;
  return {
    direction: best.rankdir,
    positions: new Map(
      view.nodes.map((node) => {
        const { x, y } = best.graph.node(node.id) as { x: number; y: number };
        return [node.id, { x: x - WIDTH / 2, y: y - HEIGHT / 2 }];
      }),
    ),
  };
}
/** `consumes` points from the service to the event. Messages flow the other way. */
const flow = (edge: GraphEdge): [string, string] =>
  edge.type === 'consumes' ? [edge.to, edge.from] : [edge.from, edge.to];

function Canvas({
  view,
  selected,
  onSelect,
}: {
  view: GraphView;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { positions, direction } = useMemo(() => arrange(view), [view]);
  const near = useMemo(() => {
    if (!selected || !view.nodes.some((n) => n.id === selected)) return null;
    return new Set([
      selected,
      ...view.edges.flatMap((e) => (e.from === selected ? [e.to] : e.to === selected ? [e.from] : [])),
    ]);
  }, [view, selected]);
  const nodes: FlowNode[] = view.nodes.map((node) => ({
    id: node.id,
    type: 'box',
    position: positions.get(node.id)!,
    width: WIDTH,
    ariaLabel: `${node.type} ${node.label}`,
    data: { node, isDim: near !== null && !near.has(node.id), isSelected: node.id === selected, direction },
  }));
  const edges: Edge[] = view.edges.map((edge) => {
    const [source, target] = flow(edge);
    const isFailing = edge.attributes.health === 'failing';
    const isNear = selected === null || edge.from === selected || edge.to === selected;
    const colour = isFailing ? 'var(--critical)' : near && isNear ? 'var(--ink)' : 'var(--ink-2)';
    const strength = isFailing || (near && isNear) ? 1 : near ? 0.2 : 0.6;
    return {
      id: edge.id,
      source,
      target,
      style: {
        stroke: colour,
        strokeWidth: isFailing ? 2.5 : 1.5,
        opacity: strength,
        ...(edge.attributes.evidence === 'declared' ? { strokeDasharray: '5 4' } : {}),
      },
      markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 16, height: 16 },
    };
  });
  return (
    <ReactFlow
      // A different set of nodes is a new picture, which should be fitted again.
      key={view.nodes.map((n) => n.id).join()}
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodeClick={(_, node) => onSelect(node.id === selected ? null : node.id)}
      onPaneClick={() => onSelect(null)}
      nodesDraggable={false}
      nodesConnectable={false}
      edgesFocusable={false}
      minZoom={0.1}
      maxZoom={1.6}
      fitView
      fitViewOptions={{ padding: { top: '24px', right: '24px', bottom: '24px', left: '60px' }, maxZoom: 1 }}
      onlyRenderVisibleElements={view.nodes.length > 300}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--hairline)" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

const linkOf = (node: GraphNode): string =>
  node.type === 'event'
    ? eventPath({ namespace: String(node.attributes.namespace), name: node.label })
    : `/services/${encodeURIComponent(node.label)}`;

function Inspector({
  view,
  id,
  onFocus,
  onClose,
}: {
  view: GraphView;
  id: string;
  onFocus: () => void;
  onClose: () => void;
}) {
  const node = view.nodes.find((n) => n.id === id);
  if (!node) return null;
  const labels = new Map(view.nodes.map((n) => [n.id, n.label]));
  const list = (type: GraphEdge['type']): string[] =>
    [
      ...new Set(
        view.edges
          .filter((e) => e.type === type && (e.from === id || e.to === id))
          .map((e) => labels.get(e.from === id ? e.to : e.from) ?? ''),
      ),
    ].sort();
  const groups: Array<[string, string[]]> =
    node.type === 'event'
      ? [
          ['Produced by', list('produces')],
          ['Consumed by', list('consumes')],
        ]
      : [
          ['Produces', list('produces')],
          ['Consumes', list('consumes')],
        ];
  return (
    <Card title={<span className={node.type === 'event' ? 'mono' : ''}>{node.label}</span>}>
      <div className="stack">
        {node.type === 'event' && !node.attributes.registered && (
          <State tone="serious">No schema registered</State>
        )}
        <p className="muted small">Owner: {node.attributes.owner ?? 'none'}</p>
        {groups.map(([title, names]) => (
          <div className="tight" key={title}>
            <h3>
              {title} <span className="muted">{names.length}</span>
            </h3>
            {names.length === 0 ? (
              <span className="muted small">Nobody known</span>
            ) : (
              <span className="small" style={{ overflowWrap: 'anywhere' }}>
                {names.join(', ')}
              </span>
            )}
          </div>
        ))}
        <div className="row">
          <Link className="button" to={linkOf(node)}>
            Open
          </Link>
          <Button onClick={onFocus}>Focus on this</Button>
          <Button kind="quiet" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Card>
  );
}

function ConnectionTable({ view }: { view: GraphView }) {
  const nodes = new Map(view.nodes.map((n) => [n.id, n]));
  const rows = view.edges.filter((e) => e.type === 'produces' || e.type === 'consumes');
  return (
    <Card flush>
      <Table
        rows={rows}
        rowKey={(e) => e.id}
        empty={<Empty title="No connection between these services and events" />}
        columns={[
          {
            title: 'Service',
            cell: (e) => <Link to={linkOf(nodes.get(e.from)!)}>{nodes.get(e.from)!.label}</Link>,
          },
          { title: 'Relation', cell: (e) => (e.type === 'produces' ? 'Produces' : 'Consumes') },
          {
            title: 'Event',
            cell: (e) => (
              <Link className="mono event-name" to={linkOf(nodes.get(e.to)!)}>
                {nodes.get(e.to)!.label}
              </Link>
            ),
          },
          { title: 'Environment', cell: (e) => String(e.attributes.environment) },
          {
            title: 'Versions',
            cell: (e) =>
              (e.attributes.versions as number[]).map((v) => `v${v}`).join(', ') || (
                <span className="muted">Unknown</span>
              ),
          },
          { title: 'Evidence', cell: (e) => <EvidenceMark evidence={e.attributes.evidence as Evidence} /> },
          { title: 'Health', cell: (e) => <HealthMark status={e.attributes.health as HealthStatus} /> },
        ]}
      />
    </Card>
  );
}

const split = (event: string): { namespace: string; name: string } => {
  const slash = event.indexOf('/');
  return { namespace: event.slice(0, slash), name: event.slice(slash + 1) };
};
const EventLink = ({ event }: { event: { namespace: string; name: string } }) => (
  <Link className="mono event-name" to={eventPath(event, 'usage')}>
    {shortRef(event)}
  </Link>
);

const more = (x: { total: number; data: unknown[] }) =>
  x.total > x.data.length ? (
    <span className="muted small">
      First {x.data.length} of {x.total}
    </span>
  ) : (
    <span className="muted">{x.total}</span>
  );

function EventList({
  title,
  about,
  from,
}: {
  title: string;
  about: string;
  from: GraphInsights['unregisteredEvents'];
}) {
  return (
    <Card title={title} actions={more(from)}>
      <div className="tight">
        <p className="muted">{about}</p>
        {from.total === 0 ? (
          <State tone="good">None</State>
        ) : (
          <div className="row">
            {from.data.map((e) => (
              <EventLink key={`${e.namespace}/${e.name}`} event={e} />
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

function Findings({ insights: i }: { insights: GraphInsights }) {
  const use = [
    {
      title: 'Service',
      cell: (r: UsageSummary) => <Link to={`/services/${encodeURIComponent(r.service)}`}>{r.service}</Link>,
    },
    { title: 'Event', cell: (r: UsageSummary) => <EventLink event={split(r.event)} /> },
    { title: 'Role', cell: (r: UsageSummary) => (r.role === 'producer' ? 'Produces' : 'Consumes') },
    { title: 'Environment', cell: (r: UsageSummary) => r.environment },
  ];
  const key = (r: UsageSummary): string => `${r.service}${r.event}${r.role}${r.environment}`;
  return (
    <div className="stack">
      <Card title="Use of deprecated versions" flush actions={more(i.deprecatedUsage)}>
        <Table
          rows={i.deprecatedUsage.data}
          rowKey={key}
          empty={<Empty title="Nobody uses a deprecated version, as far as is known" />}
          columns={[
            ...use,
            {
              title: 'Deprecated versions in use',
              cell: (r) =>
                (r as (typeof i.deprecatedUsage.data)[number]).versions.map((v) => `v${v}`).join(', '),
            },
          ]}
        />
      </Card>
      <Card title="Services behind the current version" flush actions={more(i.outdatedServices)}>
        <Table
          rows={i.outdatedServices.data}
          rowKey={key}
          empty={<Empty title="Every known version in use is current" />}
          columns={[
            ...use,
            {
              title: 'Uses',
              cell: (r) => {
                const x = r as (typeof i.outdatedServices.data)[number];
                return `v${x.usedVersion}, current is v${x.currentVersion}`;
              },
            },
          ]}
        />
      </Card>
      <div className="split">
        <EventList
          title="Events without a schema"
          about="Services use them, but changes to them cannot be checked."
          from={i.unregisteredEvents}
        />
        <EventList
          title="Events without a known consumer"
          about="Possibly unused. Possibly read by a service that does not report."
          from={i.eventsWithoutConsumers}
        />
        <EventList
          title="Events without a known producer"
          about="Something is missing from the declarations, or the event is no longer emitted."
          from={i.eventsWithoutProducers}
        />
        <Card title="Services in a loop" actions={more(i.cycles)}>
          <div className="tight">
            <p className="muted">
              Each reaches itself through events of the others. Often intended, sometimes a runaway.
            </p>
            {i.cycles.total === 0 ? (
              <State tone="good">None</State>
            ) : (
              i.cycles.data.map((cycle) => <p key={cycle.join()}>{cycle.join(', ')}</p>)
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
