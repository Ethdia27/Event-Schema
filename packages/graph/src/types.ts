import type { Dependency, DependencyRole, Evidence, VersionState } from '@eventschema/core';

export interface GraphService {
  id: string;
  name: string;
  application: string | null;
  owner: string | null;
}

export interface GraphVersion {
  version: number;
  state: VersionState;
}

export interface GraphEvent {
  namespace: string;
  name: string;
  /** Null for events that services refer to but nobody has registered a schema for. */
  schemaId: string | null;
  format: string | null;
  owner: string | null;
  versions: GraphVersion[];
}

export interface GraphInput {
  services: readonly GraphService[];
  events: readonly GraphEvent[];
  dependencies: readonly Dependency[];
}

export interface DependencyFilter {
  environment?: string;
  /** `declared` and `observed` also match dependencies that have both kinds of evidence. */
  evidence?: Exclude<Evidence, 'both'>;
}

export interface DownstreamService {
  service: GraphService;
  /** 1 for services that consume the event itself. */
  depth: number;
  /** Event keys and service names from the starting event to this service. */
  path: string[];
}

export interface VersionLag {
  dependency: Dependency;
  /** The oldest version the service still uses. */
  usedVersion: number;
  currentVersion: number;
  versionsBehind: number;
}

export interface Counted<T> {
  total: number;
  /** The first of them, up to the limit that was asked for. */
  data: T[];
}

/** One use of an event by a service, written with names. */
export interface UsageSummary {
  service: string;
  /** `namespace/name` */
  event: string;
  role: DependencyRole;
  environment: string;
}

/** Gaps and risks that follow from the graph. */
export interface GraphInsights {
  eventsWithoutConsumers: Counted<{ namespace: string; name: string }>;
  eventsWithoutProducers: Counted<{ namespace: string; name: string }>;
  /** Events that services use although no schema is registered. */
  unregisteredEvents: Counted<{ namespace: string; name: string }>;
  outdatedServices: Counted<
    UsageSummary & { usedVersion: number; currentVersion: number; versionsBehind: number }
  >;
  deprecatedUsage: Counted<UsageSummary & { versions: number[] }>;
  cycles: Counted<string[]>;
}

export type NodeType = 'application' | 'service' | 'event' | 'version' | 'environment';
export type EdgeType = 'produces' | 'consumes' | 'part_of' | 'version_of' | 'uses_version' | 'runs_in';

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  attributes: Record<string, string | number | boolean | null | string[]>;
}

export interface GraphEdge {
  id: string;
  type: EdgeType;
  from: string;
  to: string;
  attributes: Record<string, string | number | boolean | null | number[] | string[]>;
}

export interface ViewQuery extends DependencyFilter {
  namespace?: string;
  application?: string;
  role?: DependencyRole;
  /** Node id to start from, such as `service:svc_1` or `event:default/order.created`. */
  focus?: string;
  /** Hops from the focus. Defaults to 2. */
  depth?: number;
  /** Extra node types. Services and events are always included. */
  include?: Array<'application' | 'version' | 'environment'>;
  /** Maximum number of services and events per page. */
  limit?: number;
  cursor?: string;
}

export interface GraphView {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Pass to `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
  totalNodes: number;
}
