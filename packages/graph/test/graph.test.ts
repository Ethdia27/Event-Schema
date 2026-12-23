import type { Dependency } from '@eventschema/core';
import { EventGraph, type GraphEvent } from '@eventschema/graph';
import { describe, expect, it } from 'vitest';
import { dependency } from '../../../tests/support/dependencies.js';

const event = (
  name: string,
  states: GraphEvent['versions'][number]['state'][] = ['published'],
): GraphEvent => ({
  namespace: 'default',
  name,
  schemaId: `sch_${name}`,
  format: 'avro',
  owner: null,
  versions: states.map((state, i) => ({ version: i + 1, state })),
});
const service = (name: string) => ({
  id: `svc_${name}`,
  name,
  application: name === 'shop' ? 'store' : null,
  owner: null,
});

/** shop → order.created → billing → payment.completed → mailer, with audit listening to payments in staging. */
const graph = new EventGraph({
  services: ['shop', 'billing', 'mailer', 'audit', 'idle'].map(service),
  events: [
    event('order.created', ['deprecated', 'published', 'published', 'pending_approval']),
    event('payment.completed'),
    event('lonely.event'),
  ],
  dependencies: [
    dependency('shop', 'producer', 'order.created', [3]),
    dependency('billing', 'consumer', 'order.created', [1]),
    dependency('billing', 'producer', 'payment.completed', [1]),
    dependency('mailer', 'consumer', 'payment.completed', [1], { evidence: 'declared' }),
    dependency('audit', 'consumer', 'payment.completed', [1], {
      environment: 'staging',
      environmentKind: 'staging',
      evidence: 'observed',
    }),
    dependency('audit', 'consumer', 'ghost.event', []),
  ],
});
const names = (list: Dependency[]) => list.map((d) => d.service.name);
const ORDER = 'default/order.created';
const PAYMENT = 'default/payment.completed';

describe('questions about the architecture', () => {
  it('finds producers and consumers', () => {
    expect(names(graph.consumersOf(PAYMENT))).toEqual(['mailer', 'audit']);
    expect(names(graph.consumersOf(PAYMENT, { environment: 'staging' }))).toEqual(['audit']);
    expect(names(graph.consumersOf(PAYMENT, { evidence: 'observed' }))).toEqual(['audit']);
    expect(names(graph.producersOf(ORDER))).toEqual(['shop']);
    expect(graph.producedBy('svc_billing').map((d) => d.event)).toEqual(['payment.completed']);
    expect(graph.consumersOf('default/none')).toEqual([]);
  });

  it('finds events without consumers or without a schema', () => {
    expect(graph.eventsWithoutConsumers().map((e) => e.name)).toEqual(['lonely.event']);
    expect(graph.eventsWithoutProducers().map((e) => e.name)).toEqual(['lonely.event', 'ghost.event']);
    expect(graph.unregisteredEvents().map((d) => d.event)).toEqual(['ghost.event']);
  });

  it('finds lagging services, ignoring versions that are not published', () => {
    expect(graph.currentVersion(ORDER)).toBe(3);
    expect(graph.lagging()).toMatchObject([
      { dependency: { service: { name: 'billing' } }, usedVersion: 1, currentVersion: 3, versionsBehind: 2 },
    ]);
  });

  it('finds users of deprecated versions', () => {
    expect(graph.usingDeprecated()).toMatchObject([
      { dependency: { service: { name: 'billing' } }, versions: [1] },
    ]);
  });
});

describe('traversal', () => {
  it('follows effects through intermediate services', () => {
    expect(graph.downstream(ORDER).map((d) => [d.service.name, d.depth])).toEqual([
      ['billing', 1],
      ['mailer', 2],
      ['audit', 2],
    ]);
    expect(graph.downstream(ORDER, { maxDepth: 1 }).map((d) => d.service.name)).toEqual(['billing']);
    expect(graph.downstream(ORDER)[1]!.path).toEqual([ORDER, 'billing', PAYMENT, 'mailer']);
  });

  it('finds circles, including services that consume their own events', () => {
    expect(graph.cycles()).toEqual([]);
    const circular = new EventGraph({
      services: [],
      events: [],
      dependencies: [
        dependency('a', 'producer', 'x', []),
        dependency('b', 'consumer', 'x', []),
        dependency('b', 'producer', 'y', []),
        dependency('a', 'consumer', 'y', []),
        dependency('c', 'producer', 'z', []),
        dependency('c', 'consumer', 'z', []),
        dependency('d', 'consumer', 'z', []),
      ],
    });
    expect(circular.cycles()).toEqual([['a', 'b'], ['c']]);
    expect(circular.downstream('default/x').map((d) => d.service.name)).toEqual(['b', 'a']);
  });
});

describe('views', () => {
  it('filters and focuses', () => {
    const all = graph.view();
    expect(all.nodes).toHaveLength(5 + 4);
    expect(all.edges).toHaveLength(6);
    expect(
      graph
        .view({ environment: 'staging' })
        .nodes.map((n) => n.label)
        .sort(),
    ).toEqual(['audit', 'payment.completed']);
    expect(graph.view({ focus: 'service:svc_shop', depth: 2 }).nodes.map((n) => n.label)).toEqual([
      'shop',
      'order.created',
      'billing',
    ]);
    expect(() => graph.view({ focus: 'service:none' })).toThrow(/no node/);
  });

  it('adds applications, environments and versions on request', () => {
    const { nodes, edges } = graph.view({ include: ['application', 'environment', 'version'] });
    const count = (type: string) => nodes.filter((n) => n.type === type).length;
    expect([count('application'), count('environment'), count('version')]).toEqual([1, 2, 6]);
    expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
    const ids = new Set(nodes.map((n) => n.id));
    expect(edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true);
  });

  it('returns every node and edge exactly once across pages', () => {
    const [nodes, edges]: [string[], string[]] = [[], []];
    let cursor: string | undefined;
    do {
      const page = graph.view({ limit: 2, ...(cursor ? { cursor } : {}) });
      nodes.push(...page.nodes.map((n) => n.id));
      edges.push(...page.edges.map((e) => e.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(nodes.sort()).toEqual(
      graph
        .view()
        .nodes.map((n) => n.id)
        .sort(),
    );
    expect(edges.sort()).toEqual(
      graph
        .view()
        .edges.map((e) => e.id)
        .sort(),
    );
    expect(() => graph.view({ cursor: 'nonsense' })).toThrow(/cursor/);
  });
});

describe('large graphs', () => {
  const [SERVICES, EVENTS] = [3000, 5000];
  const dependencies: Dependency[] = [];
  for (let i = 0; i < 100_000; i++) {
    dependencies.push(
      dependency(
        `s${(i * 7919) % SERVICES}`,
        i % 5 === 0 ? 'producer' : 'consumer',
        `e${(i * 104_729) % EVENTS}`,
        [1],
      ),
    );
  }
  const within = <T>(ms: number, run: () => T): T => {
    const started = performance.now();
    const value = run();
    expect(performance.now() - started).toBeLessThan(ms);
    return value;
  };

  it('answers questions about 100,000 dependencies quickly', () => {
    const large = within(2000, () => new EventGraph({ services: [], events: [], dependencies }));
    within(50, () => large.consumersOf('default/e1'));
    within(2000, () => large.downstream('default/e1', { maxDepth: 10 }));
    within(5000, () => large.cycles());
    const page = within(2000, () => large.view({ limit: 100 }));
    expect(page.nodes).toHaveLength(100);
    within(2000, () => large.view({ focus: 'event:default/e1', depth: 1 }));
  });

  it('finds circles in long chains without exhausting the stack', () => {
    const chain = Array.from({ length: 20_000 }, (_, i) => [
      dependency(`n${i}`, 'producer', `c${i}`, []),
      dependency(`n${(i + 1) % 20_000}`, 'consumer', `c${i}`, []),
    ]).flat();
    expect(new EventGraph({ services: [], events: [], dependencies: chain }).cycles()[0]).toHaveLength(
      20_000,
    );
  });
});
