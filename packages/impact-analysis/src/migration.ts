import { type Comparison, isProven } from '@eventschema/compatibility';
import { compareStrings } from '@eventschema/core';
import type { ImpactReport, MigrationStep, RolloutOrder, ServiceImpact } from './types.js';

interface PlanInput {
  /** Latest existing version compared with the proposal. Undefined for a first version. */
  comparison: Comparison | undefined;
  consumers: ServiceImpact[];
  producers: ServiceImpact[];
}

const names = (impacts: ServiceImpact[]): string[] =>
  [...new Set(impacts.map((i) => i.service.name))].sort(compareStrings);
const blocked = (impacts: ServiceImpact[]): ServiceImpact[] =>
  impacts.filter((i) => i.status === 'breaks' || i.status === 'unknown');

/** Derives a rollout order from the directions that break, and names the services in each step. */
export function planMigration({ comparison, consumers, producers }: PlanInput): ImpactReport['migration'] {
  const steps: Array<Omit<MigrationStep, 'order'>> = [];
  const add = (title: string, detail: string, services: string[] = []): void => {
    steps.push({ title, detail, services });
  };
  const finish = (order: RolloutOrder, rationale: string) => ({
    order,
    rationale,
    steps: steps.map((step, i) => ({ order: i + 1, ...step })),
  });
  const verify = (): void =>
    add(
      'Confirm behaviour',
      'Ask the owners of the consumers to confirm that the meaning of the changed fields still fits their use, and test with recorded events.',
      names(consumers),
    );

  if (!comparison) {
    add('Publish the first version', 'There is no earlier version to migrate from.');
    return finish('any_order', 'This is the first version of the event.');
  }
  // Either the latest version or any version actually in use can block a direction.
  const oldReadersFail = !isProven(comparison.forward) || blocked(consumers).length > 0;
  const newReadersFail = !isProven(comparison.backward) || blocked(producers).length > 0;

  if (oldReadersFail && newReadersFail) {
    const advice = [
      ...new Set(
        comparison.changes
          .filter((c) => !isProven(c.backward.verdict) || !isProven(c.forward.verdict))
          .map((c) => `${c.path || 'root'}: ${c.recommendation}`),
      ),
    ];
    add(
      'Rework the change into compatible steps',
      advice.slice(0, 10).join(' ') ||
        'Split the change so that each version stays compatible with the one before.',
    );
    add(
      'Publish an expanded version',
      'Add the new structure next to the old one, so that existing consumers keep working.',
      names(producers),
    );
    add(
      'Move consumers to the new structure',
      'Upgrade each consumer and confirm through usage reports that none still reads the old structure.',
      names(consumers),
    );
    add(
      'Publish the contracted version',
      'Remove the old structure once no consumer and no retained event depends on it.',
      names(producers),
    );
    verify();
    add(
      'Alternative: publish under a new event name',
      'If the change cannot be split, publish a separate event, run both in parallel, and retire the old one after its consumers have moved.',
    );
    return finish(
      'expand_and_contract',
      "Neither old consumers nor new consumers can read the other side's data, so no upgrade order works.",
    );
  }
  if (oldReadersFail) {
    add(
      'Upgrade affected consumers',
      'These consumers cannot read the new data. Move them to the proposed version before any producer uses it.',
      names(blocked(consumers)),
    );
    add(
      'Confirm adoption',
      'Check usage reports until no consumer uses a version that cannot read the new data.',
      names(consumers),
    );
    verify();
    add('Upgrade producers', 'Producers may start to use the new version.', names(producers));
    return finish(
      'consumers_first',
      'New consumers can read old data, but old consumers cannot read new data.',
    );
  }
  if (newReadersFail) {
    add(
      'Upgrade producers',
      'Existing consumers can read the new data, so producers can move first.',
      names(producers),
    );
    add(
      'Drain or replay retained events',
      'Events written with earlier versions cannot be read by the new version. Wait until they have expired or been processed, or rewrite them.',
    );
    verify();
    add(
      'Upgrade consumers',
      'Move consumers once every event they can encounter uses the new version.',
      names(consumers),
    );
    return finish(
      'producers_first',
      'Old consumers can read new data, but new consumers cannot read old data.',
    );
  }
  add(
    'Publish the version',
    'Producers and consumers can upgrade in any order.',
    names([...producers, ...consumers]),
  );
  verify();
  return finish('any_order', 'No structural problem was found in either direction.');
}
