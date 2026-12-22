import { EventSchemaError, formatEventRef } from '@eventschema/core';
import type { GraphView } from '@eventschema/graph';
import type { DeclarationItem } from '@eventschema/registry';
import { paginate } from '@eventschema/sdk';
import { type Command, Option } from 'commander';
import { type CommonFlags, collect, common, createContext, type Environment } from '../context.js';
import { style } from '../output.js';
import { good, printDependencies } from '../report.js';

export function serviceCommands(program: Command, environment: Environment): void {
  common(
    program
      .command('services')
      .description('list services, or show what one produces and consumes')
      .argument('[service]'),
  )
    .option('--environment <name>', 'only this environment')
    .action(async (service: string | undefined, flags: CommonFlags & { environment?: string }) => {
      const { out, open } = await createContext(environment, flags);
      const backend = await open();
      if (service) {
        const dependencies = await backend.services.dependencies({
          service,
          ...(flags.environment ? { environment: flags.environment } : {}),
        });
        out.data({ service, dependencies });
        if (dependencies.length === 0) return out.line(`${service} has no known dependencies.`);
        return printDependencies(out, dependencies);
      }
      const services = [];
      for await (const found of paginate((page) => backend.services.list(page))) services.push(found);
      out.data({ services });
      if (services.length === 0)
        return out.line('No services are known. Declare one with "eventschema declare".');
      out.table(
        ['SERVICE', 'APPLICATION', 'OWNER', 'KNOWN FROM'],
        services.map((s) => [
          s.name,
          s.application,
          s.owner,
          s.origin === 'observed' ? 'usage reports' : 'registration',
        ]),
      );
    });

  common(
    program
      .command('declare')
      .description('declare which events a service produces and consumes')
      .argument('<service>'),
  )
    .requiredOption('--environment <name>', 'environment, for example production')
    .option('--produces <events>', 'events, separated by commas; add @2 for a version', collect)
    .option('--consumes <events>', 'events, separated by commas; add @2 for a version', collect)
    .option('--replace', 'remove earlier declarations that are not repeated')
    .option('--application <name>', 'application that the service belongs to')
    .option('--owner <team>', 'team that owns the service')
    .action(
      async (
        service: string,
        flags: CommonFlags & {
          environment: string;
          produces?: string[];
          consumes?: string[];
          replace?: boolean;
          application?: string;
          owner?: string;
        },
      ) => {
        const { out, open } = await createContext(environment, flags);
        const items: DeclarationItem[] = [
          ...(flags.produces ?? []).map((text) => parseItem(text, 'producer')),
          ...(flags.consumes ?? []).map((text) => parseItem(text, 'consumer')),
        ];
        if (items.length === 0 && !flags.replace)
          throw new EventSchemaError(
            'INVALID_INPUT',
            'Say what the service does with --produces or --consumes',
          );
        const backend = await open();
        if (flags.application || flags.owner)
          await backend.services.save({
            name: service,
            ...(flags.application ? { application: flags.application } : {}),
            ...(flags.owner ? { owner: flags.owner } : {}),
          });
        const declarations = await backend.services.declare(service, flags.environment, items, {
          replace: flags.replace === true,
        });
        out.data({ service, environment: flags.environment, declarations });
        out.line(
          good(
            `${service} in ${flags.environment}: ${items.length} ${items.length === 1 ? 'dependency' : 'dependencies'} declared`,
          ),
        );
        out.line(style('  A declaration is a statement, not evidence that messages flow.', 'dim'));
      },
    );

  common(
    program
      .command('graph')
      .description('print the dependency graph')
      .argument('[event]', 'only the surroundings of this event'),
  )
    .option('--environment <name>', 'only this environment')
    .option('--depth <number>', 'how many steps to follow from the event', Number, 2)
    .addOption(new Option('--format <format>', 'output format').choices(['text', 'mermaid']).default('text'))
    .action(
      async (
        event: string | undefined,
        flags: CommonFlags & { environment?: string; depth: number; format: 'text' | 'mermaid' },
      ) => {
        const { out, open } = await createContext(environment, flags);
        const backend = await open();
        const focus = event ? await backend.events.get(event) : null;
        const filter = {
          ...(flags.environment ? { environment: flags.environment } : {}),
          ...(focus ? { focus: `event:${focus.namespace}/${focus.name}`, depth: flags.depth } : {}),
        };
        const nodes = new Map<string, GraphView['nodes'][number]>();
        const edges = new Map<string, GraphView['edges'][number]>();
        let cursor: string | null = null;
        do {
          const page: GraphView = await backend.services.graph({
            ...filter,
            limit: 1000,
            ...(cursor ? { cursor } : {}),
          });
          for (const node of page.nodes) nodes.set(node.id, node);
          for (const edge of page.edges) edges.set(edge.id, edge);
          cursor = page.nextCursor;
        } while (cursor);
        out.data({ nodes: [...nodes.values()], edges: [...edges.values()] });
        if (edges.size === 0) return out.line('No dependencies are known.');
        const name = (id: string): string => nodes.get(id)?.label ?? id;
        if (flags.format === 'text') {
          for (const { type, from, to } of edges.values())
            out.line(
              `  ${name(from)} ${style(type === 'produces' ? 'produces' : 'consumes', 'dim')} ${name(to)}`,
            );
          return;
        }
        out.line('graph LR');
        const ids = new Map([...nodes.keys()].map((id, index) => [id, `n${index}`]));
        const quote = (text: string): string => `"${text.replace(/[#"<>]/g, (c) => `#${c.charCodeAt(0)};`)}"`;
        for (const { id, type, label } of nodes.values())
          out.line(`  ${ids.get(id)}${type === 'event' ? `([${quote(label)}])` : `[${quote(label)}]`}`);
        // Arrows follow the messages: from the producer to the event, and from there to the consumer.
        const arrows = [...edges.values()].map(({ type, from, to }) =>
          type === 'produces' ? [from, to] : [to, from],
        );
        for (const arrow of new Set(arrows.map((ends) => ends.map((id) => ids.get(id)).join(' --> '))))
          out.line(`  ${arrow}`);
      },
    );

  common(
    program
      .command('insights')
      .description(
        'find outdated services, use of deprecated versions and events without producers or consumers',
      ),
  )
    .option('--environment <name>', 'only this environment')
    .action(async (flags: CommonFlags & { environment?: string }) => {
      const { out, open } = await createContext(environment, flags);
      const insights = await (await open()).services.insights(
        flags.environment ? { environment: flags.environment } : {},
      );
      out.data(insights);
      const section = (title: string, total: number, lines: string[]): void => {
        if (total === 0) return;
        out.line(`${style(title, 'bold')} (${total})`);
        for (const line of lines) out.line(`  ${line}`);
        if (total > lines.length) out.line(style(`  and ${total - lines.length} more`, 'dim'));
        out.line();
      };
      const {
        outdatedServices,
        deprecatedUsage,
        unregisteredEvents,
        eventsWithoutConsumers,
        eventsWithoutProducers,
        cycles,
      } = insights;
      section(
        'Services on older versions',
        outdatedServices.total,
        outdatedServices.data.map(
          (o) =>
            `${o.service} uses ${o.event} v${o.usedVersion}, current is v${o.currentVersion} (${o.environment})`,
        ),
      );
      section(
        'Use of deprecated versions',
        deprecatedUsage.total,
        deprecatedUsage.data.map(
          (d) =>
            `${d.service} uses ${d.event} ${d.versions.map((v) => `v${v}`).join(', ')} (${d.environment})`,
        ),
      );
      section(
        'Events without a schema',
        unregisteredEvents.total,
        unregisteredEvents.data.map(formatEventRef),
      );
      section(
        'Events without a known consumer',
        eventsWithoutConsumers.total,
        eventsWithoutConsumers.data.map(formatEventRef),
      );
      section(
        'Events without a known producer',
        eventsWithoutProducers.total,
        eventsWithoutProducers.data.map(formatEventRef),
      );
      section(
        'Cycles',
        cycles.total,
        cycles.data.map((cycle) => cycle.join(' → ')),
      );
      if (Object.values(insights).every(({ total }) => total === 0)) out.line(good('Nothing stands out.'));
    });
}

function parseItem(text: string, role: DeclarationItem['role']): DeclarationItem {
  const [, event, version] = /^(.+?)(?:@v?(\d+))?$/.exec(text)!;
  return { event: event!, role, version: version ? Number(version) : null };
}
