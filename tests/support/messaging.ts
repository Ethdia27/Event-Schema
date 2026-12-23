import { MessageGuard, type MessageGuardOptions, type MessageIssue } from '@eventschema/messaging';
import type { UsageReport } from '@eventschema/registry';
import { UsageReporter } from '@eventschema/sdk';
import { EventValidator } from '@eventschema/validation';
import { createTestRegistry, objectSchema } from './registry.js';

const AVRO = JSON.stringify({
  type: 'record',
  name: 'PaymentCaptured',
  fields: [
    { name: 'id', type: 'string' },
    { name: 'cents', type: 'long' },
  ],
});
const PROTO = 'syntax = "proto3"; message ShipmentSent { string id = 1; repeated string parcels = 2; }';

/** A registry with one event per format, and guards whose issues and usage reports can be read. */
export async function createMessaging() {
  const admin = await createTestRegistry();
  await admin.schemas.register({
    event: 'order.created',
    source: objectSchema({ order_id: 'string', total: 'number' }),
    compatibilityPolicy: 'NONE',
  });
  await admin.schemas.register({
    event: 'order.created',
    source: objectSchema({ order_id: 'string', total: 'number', 'note?': 'string' }),
  });
  await admin.schemas.register({ event: 'shop/payment.captured', source: AVRO });
  await admin.schemas.register({ event: 'shipment.sent', source: PROTO });
  const make = (options: Partial<MessageGuardOptions> = {}) => {
    const issues: MessageIssue[] = [];
    const reports: UsageReport[] = [];
    const usage = new UsageReporter(
      async (report) => {
        reports.push(report);
        return { accepted: report.items.length, rejected: [] };
      },
      { service: 'test', environment: 'production', flushIntervalMs: 3_600_000 },
    );
    const guard = new MessageGuard({
      validator: new EventValidator({ resolver: admin.schemas.resolver() }),
      usage,
      onIssue: (issue) => issues.push(issue),
      ...options,
    });
    return {
      guard,
      issues,
      /** Usage so far as `role event@version count/errors`. */
      usage: async (): Promise<string[]> => {
        await usage.close();
        return reports
          .flatMap((r) =>
            r.items.map((i) => `${i.role} ${i.event}@${i.version ?? '?'} ${i.messageCount}/${i.errorCount}`),
          )
          .sort();
      },
    };
  };
  return { admin, make };
}

export const uniqueName = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Waits until a condition holds. */
export async function until(condition: () => boolean, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error('The condition did not hold in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
