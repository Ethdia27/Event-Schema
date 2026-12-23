import { compareStrings, type Dependency, type DependencyRole, EventSchemaError } from '@eventschema/core';
import type {
  Counted,
  DependencyFilter,
  DownstreamService,
  GraphEdge,
  GraphEvent,
  GraphInput,
  GraphInsights,
  GraphNode,
  GraphService,
  GraphView,
  UsageSummary,
  VersionLag,
  ViewQuery,
} from './types.js';

export const eventKey = (event: { namespace: string; name: string }): string =>
  `${event.namespace}/${event.name}`;
const keyOf = (d: Dependency): string => `${d.namespace}/${d.event}`;

/**
 * An immutable, indexed snapshot of the event architecture. Building it is linear in its size, and
 * each lookup afterwards touches only the neighbourhood it asks about.
 */
export class EventGraph {
  readonly services: ReadonlyMap<string, GraphService>;
  readonly events: ReadonlyMap<string, GraphEvent>;
  readonly #byEvent: Record<DependencyRole, Map<string, Dependency[]>> = {
    producer: new Map(),
    consumer: new Map(),
  };
  readonly #byService: Record<DependencyRole, Map<string, Dependency[]>> = {
    producer: new Map(),
    consumer: new Map(),
  };
  readonly #dependencies: readonly Dependency[];

  constructor(input: GraphInput) {
    const services = new Map(input.services.map((s) => [s.id, s]));
    const events = new Map(input.events.map((e) => [eventKey(e), e]));
    for (const dependency of input.dependencies) {
      const key = keyOf(dependency);
      if (!services.has(dependency.service.id))
        services.set(dependency.service.id, { ...dependency.service });
      if (!events.has(key)) {
        const { namespace, event: name } = dependency;
        events.set(key, { namespace, name, schemaId: null, format: null, owner: null, versions: [] });
      }
      push(this.#byEvent[dependency.role], key, dependency);
      push(this.#byService[dependency.role], dependency.service.id, dependency);
    }
    this.services = services;
    this.events = events;
    this.#dependencies = input.dependencies;
  }

  // --- direct questions -------------------------------------------------------------------------------

  /** Which services consume this event? */
  consumersOf(event: string, filter: DependencyFilter = {}): Dependency[] {
    return (this.#byEvent.consumer.get(event) ?? []).filter((d) => matches(d, filter));
  }

  producersOf(event: string, filter: DependencyFilter = {}): Dependency[] {
    return (this.#byEvent.producer.get(event) ?? []).filter((d) => matches(d, filter));
  }

  /** Which events does this service produce? */
  producedBy(serviceId: string, filter: DependencyFilter = {}): Dependency[] {
    return (this.#byService.producer.get(serviceId) ?? []).filter((d) => matches(d, filter));
  }

  consumedBy(serviceId: string, filter: DependencyFilter = {}): Dependency[] {
    return (this.#byService.consumer.get(serviceId) ?? []).filter((d) => matches(d, filter));
  }

  /** Events nobody is known to consume. Unreported consumers may still exist. */
  eventsWithoutConsumers(filter: DependencyFilter = {}): GraphEvent[] {
    return [...this.events]
      .filter(([key]) => this.consumersOf(key, filter).length === 0)
      .map(([, event]) => event);
  }

  eventsWithoutProducers(filter: DependencyFilter = {}): GraphEvent[] {
    return [...this.events]
      .filter(([key]) => this.producersOf(key, filter).length === 0)
      .map(([, event]) => event);
  }

  /** Newest published version that is not deprecated. */
  currentVersion(event: string): number | null {
    const published = this.events.get(event)?.versions.filter((v) => v.state === 'published') ?? [];
    return published.length === 0 ? null : Math.max(...published.map((v) => v.version));
  }

  /** Which services use an older version than the current one? */
  lagging(filter: DependencyFilter & { event?: string; role?: DependencyRole } = {}): VersionLag[] {
    const out: VersionLag[] = [];
    for (const dependency of this.#select(filter)) {
      const event = this.events.get(keyOf(dependency));
      const currentVersion = this.currentVersion(keyOf(dependency));
      if (!event || currentVersion === null || dependency.activeVersions.length === 0) continue;
      const usedVersion = Math.min(...dependency.activeVersions);
      if (usedVersion >= currentVersion) continue;
      const versionsBehind = event.versions.filter(
        (v) =>
          v.version > usedVersion &&
          v.version <= currentVersion &&
          v.state !== 'rejected' &&
          v.state !== 'pending_approval',
      ).length;
      out.push({ dependency, usedVersion, currentVersion, versionsBehind });
    }
    return out.sort(
      (a, b) =>
        b.versionsBehind - a.versionsBehind ||
        compareStrings(a.dependency.service.name, b.dependency.service.name),
    );
  }

  /** Which services depend on deprecated versions? */
  usingDeprecated(
    filter: DependencyFilter & { event?: string } = {},
  ): Array<{ dependency: Dependency; versions: number[] }> {
    return this.#select(filter).flatMap((dependency) => {
      const deprecated = new Set(
        this.events
          .get(keyOf(dependency))
          ?.versions.filter((v) => v.state === 'deprecated')
          .map((v) => v.version),
      );
      const versions = dependency.activeVersions.filter((v) => deprecated.has(v));
      return versions.length > 0 ? [{ dependency, versions }] : [];
    });
  }

  /** Dependencies on events that have no registered schema. */
  unregisteredEvents(): Dependency[] {
    return this.#dependencies.filter((d) => this.events.get(keyOf(d))?.schemaId === null);
  }

  // --- traversal --------------------------------------------------------------------------------------

  /**
   * Services reachable from an event: its consumers, the consumers of what those produce, and so on.
   * Beyond the first level this shows where effects could spread, not that they will.
   */
  downstream(event: string, options: DependencyFilter & { maxDepth?: number } = {}): DownstreamService[] {
    const maxDepth = options.maxDepth ?? 5;
    const found = new Map<string, DownstreamService>();
    const visited = new Set([event]);
    let frontier: Array<{ event: string; path: string[] }> = [{ event, path: [event] }];
    for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
      const next: typeof frontier = [];
      for (const { event: key, path } of frontier) {
        for (const { service } of this.consumersOf(key, options)) {
          if (found.has(service.id)) continue;
          const here = [...path, service.name];
          found.set(service.id, { service: this.services.get(service.id)!, depth, path: here });
          for (const produced of this.producedBy(service.id, options)) {
            const target = keyOf(produced);
            if (visited.has(target)) continue;
            visited.add(target);
            next.push({ event: target, path: [...here, target] });
          }
        }
      }
      frontier = next;
    }
    return [...found.values()];
  }

  /** Groups of services that depend on each other in a circle through events. */
  cycles(filter: DependencyFilter = {}): string[][] {
    const successors = (id: string): string[] => [
      ...new Set(
        this.producedBy(id, filter).flatMap((d) =>
          this.consumersOf(keyOf(d), filter).map((c) => c.service.id),
        ),
      ),
    ];
    // Tarjan's algorithm with an explicit stack, since a chain of services can be arbitrarily long.
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const components: string[][] = [];
    for (const start of this.services.keys()) {
      if (index.has(start)) continue;
      const work: Array<{ id: string; next: string[]; at: number }> = [];
      const enter = (id: string): void => {
        index.set(id, index.size);
        low.set(id, index.get(id)!);
        stack.push(id);
        onStack.add(id);
        work.push({ id, next: successors(id), at: 0 });
      };
      enter(start);
      while (work.length > 0) {
        const frame = work.at(-1)!;
        const target = frame.next[frame.at++];
        if (target !== undefined) {
          if (!index.has(target)) enter(target);
          else if (onStack.has(target)) low.set(frame.id, Math.min(low.get(frame.id)!, index.get(target)!));
          continue;
        }
        work.pop();
        const parent = work.at(-1);
        if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
        if (low.get(frame.id) !== index.get(frame.id)) continue;
        const component: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.id);
        if (component.length > 1 || successors(frame.id).includes(frame.id)) {
          components.push(component.map((id) => this.services.get(id)!.name).sort(compareStrings));
        }
      }
    }
    return components.sort((a, b) => compareStrings(a[0]!, b[0]!));
  }

  // --- views ------------------------------------------------------------------------------------------

  /** A filtered, paginated part of the graph for display. */
  view(query: ViewQuery = {}): GraphView {
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 2000);
    const relevant = this.#select(query).filter(
      (d) =>
        (!query.namespace || d.namespace === query.namespace) &&
        (!query.application || d.service.application === query.application),
    );
    const isFiltered = Boolean(query.environment || query.evidence || query.application || query.role);
    const adjacency = new Map<string, Set<string>>();
    const connect = (a: string, b: string): void => {
      if (!adjacency.has(a)) adjacency.set(a, new Set());
      if (!adjacency.has(b)) adjacency.set(b, new Set());
      adjacency.get(a)!.add(b);
      adjacency.get(b)!.add(a);
    };
    for (const d of relevant) connect(`service:${d.service.id}`, `event:${keyOf(d)}`);
    if (!isFiltered) {
      for (const [key, event] of this.events) {
        if ((!query.namespace || event.namespace === query.namespace) && !adjacency.has(`event:${key}`))
          adjacency.set(`event:${key}`, new Set());
      }
      if (!query.namespace) {
        for (const id of this.services.keys())
          if (!adjacency.has(`service:${id}`)) adjacency.set(`service:${id}`, new Set());
      }
    }

    const order = query.focus
      ? this.#around(query.focus, query.depth ?? 2, adjacency)
      : [...adjacency.keys()].sort(compareStrings);
    const start = query.cursor ? decodeCursor(query.cursor) : 0;
    const page = order.slice(start, start + limit);
    const selected = new Set(page);
    // Edges that leave the page are returned with the later endpoint, so every edge appears exactly once.
    const reached = new Set(order.slice(0, start + limit));
    const nodes: GraphNode[] = page.map((id) => this.#node(id));
    const edgesById = new Map<string, GraphEdge>();
    const addEdge = (edge: GraphEdge): void => {
      edgesById.set(edge.id, edge);
    };
    const extras = new Map<string, GraphNode>();
    const include = new Set(query.include ?? []);

    for (const d of relevant) {
      const [service, event] = [`service:${d.service.id}`, `event:${keyOf(d)}`];
      if (!reached.has(service) || !reached.has(event) || (!selected.has(service) && !selected.has(event)))
        continue;
      addEdge({
        id: `${d.role}:${d.service.id}:${keyOf(d)}:${d.environment}`,
        type: d.role === 'producer' ? 'produces' : 'consumes',
        from: service,
        to: event,
        attributes: {
          environment: d.environment,
          evidence: d.evidence,
          versions: d.activeVersions,
          health: d.health.status,
        },
      });
      if (include.has('environment')) {
        const id = `environment:${d.environment}`;
        extras.set(id, {
          id,
          type: 'environment',
          label: d.environment,
          attributes: { kind: d.environmentKind },
        });
        addEdge({
          id: `runs_in:${d.service.id}:${d.environment}`,
          type: 'runs_in',
          from: service,
          to: id,
          attributes: {},
        });
      }
      if (include.has('version')) {
        for (const version of d.activeVersions) {
          const id = `version:${keyOf(d)}@${version}`;
          addEdge({
            id: `uses:${d.role}:${d.service.id}:${id}`,
            type: 'uses_version',
            from: service,
            to: id,
            attributes: { role: d.role },
          });
        }
      }
    }
    for (const id of page) {
      if (id.startsWith('event:') && include.has('version')) {
        const key = id.slice('event:'.length);
        for (const v of this.events.get(key)!.versions) {
          const versionId = `version:${key}@${v.version}`;
          extras.set(versionId, {
            id: versionId,
            type: 'version',
            label: `v${v.version}`,
            attributes: { state: v.state, version: v.version },
          });
          addEdge({
            id: `version_of:${versionId}`,
            type: 'version_of',
            from: versionId,
            to: id,
            attributes: {},
          });
        }
      }
      if (id.startsWith('service:') && include.has('application')) {
        const application = this.services.get(id.slice('service:'.length))!.application;
        if (!application) continue;
        const applicationId = `application:${application}`;
        extras.set(applicationId, {
          id: applicationId,
          type: 'application',
          label: application,
          attributes: {},
        });
        addEdge({ id: `part_of:${id}`, type: 'part_of', from: id, to: applicationId, attributes: {} });
      }
    }
    return {
      nodes: [...nodes, ...extras.values()],
      edges: [...edgesById.values()],
      nextCursor: start + limit < order.length ? encodeCursor(start + limit) : null,
      totalNodes: order.length,
    };
  }

  #select(filter: DependencyFilter & { event?: string; role?: DependencyRole }): Dependency[] {
    const source = filter.event
      ? [
          ...(this.#byEvent.producer.get(filter.event) ?? []),
          ...(this.#byEvent.consumer.get(filter.event) ?? []),
        ]
      : this.#dependencies;
    return source.filter((d) => matches(d, filter) && (!filter.role || d.role === filter.role));
  }

  #around(focus: string, depth: number, adjacency: Map<string, Set<string>>): string[] {
    if (!adjacency.has(focus)) {
      throw new EventSchemaError('NOT_FOUND', `The graph has no node "${focus}" for these filters`);
    }
    const seen = new Set([focus]);
    let frontier = [focus];
    for (let i = 0; i < Math.min(depth, 10); i++) {
      const next = frontier
        .flatMap((id) => [...adjacency.get(id)!])
        .filter((id) => !seen.has(id) && seen.add(id));
      frontier = next.sort(compareStrings);
    }
    return [...seen];
  }

  #node(id: string): GraphNode {
    if (id.startsWith('service:')) {
      const service = this.services.get(id.slice('service:'.length))!;
      return {
        id,
        type: 'service',
        label: service.name,
        attributes: { application: service.application, owner: service.owner },
      };
    }
    const key = id.slice('event:'.length);
    const event = this.events.get(key)!;
    return {
      id,
      type: 'event',
      label: event.name,
      attributes: {
        namespace: event.namespace,
        format: event.format,
        owner: event.owner,
        registered: event.schemaId !== null,
        currentVersion: this.currentVersion(key),
        versions: event.versions.length,
      },
    };
  }

  /** Everything that deserves attention, each list cut off at `limit`. */
  insights(filter: DependencyFilter = {}, limit = 200): GraphInsights {
    const counted = <T, R>(items: readonly T[], map: (item: T) => R): Counted<R> => ({
      total: items.length,
      data: items.slice(0, limit).map(map),
    });
    const name = ({ namespace, name: event }: { namespace: string; name: string }) => ({
      namespace,
      name: event,
    });
    const usage = (d: Dependency): UsageSummary => ({
      service: d.service.name,
      event: `${d.namespace}/${d.event}`,
      role: d.role,
      environment: d.environment,
    });
    const unregistered = new Map(
      this.unregisteredEvents().map((d) => {
        const event = { namespace: d.namespace, name: d.event };
        return [eventKey(event), event];
      }),
    );
    return {
      eventsWithoutConsumers: counted(this.eventsWithoutConsumers(filter), name),
      eventsWithoutProducers: counted(this.eventsWithoutProducers(filter), name),
      unregisteredEvents: counted([...unregistered.values()], name),
      outdatedServices: counted(this.lagging(filter), ({ dependency, ...versions }) => ({
        ...usage(dependency),
        ...versions,
      })),
      deprecatedUsage: counted(this.usingDeprecated(filter), ({ dependency, versions }) => ({
        ...usage(dependency),
        versions,
      })),
      cycles: counted(this.cycles(filter), (cycle) => cycle),
    };
  }
}

function matches(dependency: Dependency, filter: DependencyFilter): boolean {
  if (filter.environment && dependency.environment !== filter.environment) return false;
  return !filter.evidence || dependency.evidence === 'both' || dependency.evidence === filter.evidence;
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const encodeCursor = (offset: number): string => Buffer.from(String(offset)).toString('base64url');
function decodeCursor(cursor: string): number {
  const offset = Number(Buffer.from(cursor, 'base64url').toString());
  if (!Number.isInteger(offset) || offset < 0)
    throw new EventSchemaError('INVALID_INPUT', 'The cursor is not valid');
  return offset;
}
