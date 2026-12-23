// Fills a registry server with the history of a web shop: schemas that evolved, services, and a month of
// reported traffic. The traffic is made up. Everything goes through the public API.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { EventSchemaClient, EventSchemaError } from '@eventschema/sdk';

const load = (path) => readFile(new URL(`./schemas/${path}`, import.meta.url), 'utf8');
const loadJson = async (path) => JSON.parse(await load(path));
const without = (object, ...keys) =>
  Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
const text = (value) => JSON.stringify(value, null, 2);

/** The same numbers in every run. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {EventSchemaClient} client with the role "admin" @param {{ days?: number, now?: number }} [options] */
export async function seed(client, { days = 28, now = Date.now() } = {}) {
  const { schemas, services, organisation } = client;
  const expectRefusal = async (work) => {
    try {
      await work();
    } catch (error) {
      if (error instanceof EventSchemaError && /VIOLATION/.test(error.code)) return;
      throw error;
    }
    throw new Error('The registry accepted a version that it should have refused');
  };

  for (const [name, description, owner, compatibilityPolicy] of [
    ['commerce', 'Carts and orders', 'commerce', 'BACKWARD_TRANSITIVE'],
    ['payments', 'Payments and refunds', 'payments', 'FULL'],
    ['inventory', 'Stock in all warehouses', 'fulfilment', null],
    ['logistics', 'Parcels and carriers', 'fulfilment', null],
    ['identity', 'Customer accounts', 'identity', 'FULL'],
  ])
    await schemas.saveNamespace(name, { description, owner, compatibilityPolicy });
  for (const [name, kind] of [
    ['production', 'production'],
    ['staging', 'staging'],
  ])
    await services.saveEnvironment(name, kind);

  // --- schemas and how they changed ---
  const order = await loadJson('commerce/order.created.json');
  const line = order.properties.lines.items;
  const orderV1 = {
    ...order,
    properties: {
      ...without(order.properties, 'channel', 'coupon_code'),
      lines: {
        ...order.properties.lines,
        items: { ...line, properties: without(line.properties, 'unit_price'), required: ['sku', 'quantity'] },
      },
    },
  };
  const orderV2 = { ...orderV1, properties: { ...orderV1.properties, channel: order.properties.channel } };
  const orderV3 = {
    ...orderV2,
    properties: { ...orderV2.properties, coupon_code: order.properties.coupon_code },
  };
  const orderEvent = {
    event: 'commerce/order.created',
    description: order.description,
    owner: 'commerce',
    tags: ['core'],
  };
  await schemas.register({
    ...orderEvent,
    source: text(orderV1),
    metadata: { runbook: 'https://wiki.example.com/orders' },
    changelog: 'First version.',
  });
  await schemas.register({
    ...orderEvent,
    source: text(orderV2),
    changelog: 'Tell web, app and store orders apart.',
  });
  await schemas.register({
    ...orderEvent,
    source: text(orderV3),
    changelog: 'Report the coupon that was applied.',
  });
  await expectRefusal(() =>
    schemas.submitVersion('commerce/order.created', {
      source: text({
        ...orderV3,
        properties: { ...without(orderV3.properties, 'total'), total_minor: { type: 'integer' } },
        required: [...orderV3.required.filter((f) => f !== 'total'), 'total_minor'],
      }),
      changelog: 'Amounts in minor units.',
    }),
  );

  const register = async (event, path, extra) =>
    schemas.register({ event, source: await load(path), ...extra });
  await register('commerce/order.cancelled', 'commerce/order.cancelled.json', {
    owner: 'commerce',
    description: 'An order will not be fulfilled. Reserved stock can be released.',
    tags: ['core'],
    changelog: 'First version.',
  });
  const cart = (properties) =>
    text({
      cloudevents: '1.0',
      type: 'com.example.shop.cart.abandoned',
      source: { pattern: '^/storefront' },
      data: { type: 'object', properties, required: ['cart_id'] },
    });
  const cartEvent = {
    event: 'commerce/cart.abandoned',
    format: 'cloudevents',
    owner: 'growth',
    description: 'A cart was left untouched for an hour.',
  };
  await schemas.register({
    ...cartEvent,
    source: cart({ cart_id: { type: 'string' } }),
    changelog: 'First version.',
  });
  await schemas.register({
    ...cartEvent,
    source: cart({ cart_id: { type: 'string' }, value: { type: 'number' } }),
    changelog: 'Add the value of the cart, for reminders.',
  });

  const captured = await loadJson('payments/payment.captured.avsc');
  const payment = {
    event: 'payments/payment.captured',
    owner: 'payments',
    description: 'Money for an order was received.',
    tags: ['core'],
  };
  await schemas.register({
    ...payment,
    source: text({ ...captured, fields: captured.fields.filter((f) => f.name !== 'method') }),
    changelog: 'First version.',
  });
  await schemas.register({ ...payment, source: text(captured), changelog: 'Record how the customer paid.' });
  await register('payments/payment.failed', 'payments/payment.failed.avsc', {
    owner: 'payments',
    description: 'A payment attempt was declined or timed out.',
    changelog: 'First version.',
  });
  await register('payments/refund.issued', 'payments/refund.issued.avsc', {
    owner: 'payments',
    description: 'Money was returned to a customer.',
    changelog: 'First version.',
  });

  const reserved = await load('inventory/stock.reserved.proto');
  const stock = {
    event: 'inventory/stock.reserved',
    owner: 'fulfilment',
    description: 'Units were set aside for an order.',
  };
  await schemas.register({
    ...stock,
    source: reserved.replace('  int64 expires_at_ms = 4;\n', ''),
    changelog: 'First version.',
  });
  await schemas.register({ ...stock, source: reserved, changelog: 'Reservations expire.' });
  await register('inventory/stock.depleted', 'inventory/stock.depleted.proto', {
    owner: 'fulfilment',
    description: 'A product can no longer be ordered.',
    changelog: 'First version.',
  });

  const dispatched = await loadJson('logistics/shipment.dispatched.json');
  const shipment = {
    event: 'logistics/shipment.dispatched',
    owner: 'fulfilment',
    description: dispatched.description,
  };
  await schemas.register({
    ...shipment,
    source: text({ ...dispatched, properties: without(dispatched.properties, 'expected_on') }),
    changelog: 'First version.',
  });
  await schemas.register({
    ...shipment,
    source: text(dispatched),
    changelog: 'Add the expected day of delivery.',
  });
  await register('logistics/shipment.delivered', 'logistics/shipment.delivered.json', {
    description: 'The carrier confirmed the delivery.',
    changelog: 'First version.',
  });

  const registered = await load('identity/customer.registered.yaml');
  const customer = {
    event: 'identity/customer.registered',
    owner: 'identity',
    description: 'Someone created a customer account.',
    tags: ['pii'],
  };
  await schemas.register({
    ...customer,
    source: registered.replace(/ +marketing_consent.*\n/, ''),
    changelog: 'First version.',
  });
  await schemas.register({ ...customer, source: registered, changelog: 'Record marketing consent.' });
  await schemas.register({
    event: 'commerce/order.exported',
    owner: 'commerce',
    description: 'Nightly export for the old finance system.',
    source: text({
      type: 'object',
      properties: { file: { type: 'string' }, rows: { type: 'integer' } },
      required: ['file'],
    }),
    changelog: 'First version.',
  });

  await schemas.deprecateVersion('commerce/order.created', 1, {
    message: 'Lacks the sales channel.',
    replacementVersion: 3,
    migrationPlan: 'Read the optional field "channel". Nothing else changed.',
    sunsetAt: new Date(now + 45 * 86_400_000).toISOString(),
  });
  await schemas.deprecate('commerce/order.exported', {
    message: 'The new ledger reads order.created.',
    migrationPlan: 'Consume order.created instead.',
  });

  // --- rules ---
  for (const policy of [
    {
      name: 'events-have-owners',
      type: 'require_owner',
      enforcement: 'warn',
      description: 'Someone has to answer questions about an event.',
    },
    {
      name: 'dot-case-names',
      type: 'naming_convention',
      config: { target: 'event', style: 'dot.case' },
      enforcement: 'block',
      description: 'One naming style keeps topics predictable.',
    },
    {
      name: 'payments-need-review',
      type: 'custom',
      namespaces: ['payments'],
      enforcement: 'require_approval',
      description: 'Finance signs off on changes to payment events.',
      config: {
        message: 'Changes to payment events are reviewed by finance.',
        stages: ['version.submit'],
        expression: { path: 'version.number', op: 'lte', value: 1 },
      },
    },
    {
      name: 'no-deprecated-in-production',
      type: 'prohibited_versions',
      config: { environmentKinds: ['production'], states: ['deprecated'] },
      enforcement: 'warn',
      description: 'Retired versions must not spread.',
    },
  ])
    await organisation.savePolicy(policy);
  const refund = await loadJson('payments/refund.issued.avsc');
  await schemas.submitVersion('payments/refund.issued', {
    source: text({
      ...refund,
      fields: [
        ...refund.fields,
        { name: 'initiated_by', type: 'string', default: 'customer', doc: 'Who asked for the refund.' },
      ],
    }),
    changelog: 'Record who asked for the refund.',
  });

  // --- services ---
  for (const [name, application, owner, description] of [
    ['storefront', 'Shop', 'growth', 'The web shop and the mobile app.'],
    ['checkout', 'Shop', 'commerce', 'Turns carts into orders.'],
    ['order-service', 'Order management', 'commerce', 'Keeps the state of every order.'],
    ['payment-gateway', 'Payments', 'payments', 'Talks to the payment providers.'],
    ['fraud-detection', 'Payments', 'risk', 'Scores orders and stops suspicious ones.'],
    ['inventory-service', 'Fulfilment', 'fulfilment', 'Knows what is in stock and reserves it.'],
    ['shipping-service', 'Fulfilment', 'fulfilment', 'Books carriers and tracks parcels.'],
    ['notification-service', 'Customer communication', 'growth', 'Sends emails and push messages.'],
    ['customer-service', 'Customer communication', 'identity', 'Accounts and consent.'],
    ['analytics-pipeline', 'Data platform', 'data', 'Loads events into the warehouse.'],
    ['loyalty-engine', 'Shop', 'growth', 'Awards points for orders.'],
  ])
    await services.save({ name, application, owner, description });

  const P = 'producer';
  const C = 'consumer';
  // [service, role, event, declared version, versions in traffic, messages per day, share that fails]
  const flows = [
    ['checkout', P, 'commerce/order.created', 3, [3], 5200, 0],
    ['order-service', C, 'commerce/order.created', 3, [3], 5200, 0.001],
    ['fraud-detection', C, 'commerce/order.created', 2, [2], 5190, 0.002],
    ['inventory-service', C, 'commerce/order.created', 3, [3], 5200, 0],
    ['analytics-pipeline', C, 'commerce/order.created', null, [1], 5185, 0],
    ['loyalty-engine', C, 'commerce/order.created', 1, [], 0, 0],
    ['finance-ledger', C, 'commerce/order.created', null, [2], 5150, 0.004],
    ['order-service', P, 'commerce/order.cancelled', 1, [1], 310, 0],
    ['inventory-service', C, 'commerce/order.cancelled', 1, [1], 310, 0],
    ['payment-gateway', C, 'commerce/order.cancelled', 1, [1], 310, 0],
    ['storefront', P, 'commerce/cart.abandoned', 2, [2], 2100, 0],
    ['notification-service', C, 'commerce/cart.abandoned', 1, [1], 2100, 0.12],
    ['payment-gateway', P, 'payments/payment.captured', 2, [2], 4890, 0],
    ['order-service', C, 'payments/payment.captured', 2, [2], 4890, 0],
    ['finance-ledger', C, 'payments/payment.captured', null, [2], 4880, 0],
    ['payment-gateway', P, 'payments/payment.failed', 1, [1], 280, 0],
    ['order-service', C, 'payments/payment.failed', 1, [1], 280, 0],
    ['payment-gateway', P, 'payments/refund.issued', 1, [1], 120, 0],
    ['finance-ledger', C, 'payments/refund.issued', null, [1], 120, 0],
    ['inventory-service', P, 'inventory/stock.reserved', 2, [2], 5100, 0],
    ['order-service', C, 'inventory/stock.reserved', 2, [1, 2], 5100, 0],
    ['shipping-service', C, 'inventory/stock.reserved', 2, [2], 5100, 0.003],
    ['inventory-service', P, 'inventory/stock.depleted', 1, [1], 35, 0],
    ['storefront', C, 'inventory/stock.depleted', 1, [1], 35, 0],
    ['shipping-service', P, 'logistics/shipment.dispatched', 2, [2], 4700, 0],
    ['notification-service', C, 'logistics/shipment.dispatched', 2, [2], 4700, 0.001],
    ['shipping-service', P, 'logistics/shipment.delivered', 1, [1], 4600, 0],
    ['customer-service', P, 'identity/customer.registered', 2, [2], 640, 0],
    ['notification-service', C, 'identity/customer.registered', 2, [2], 640, 0],
    ['loyalty-engine', C, 'identity/customer.registered', 1, [1], 640, 0],
    ['storefront', P, 'commerce/session.recorded', null, [null], 48000, 0],
    ['analytics-pipeline', C, 'commerce/session.recorded', null, [null], 47900, 0],
  ];
  const isRegistered = (service) => service !== 'finance-ledger';
  for (const service of new Set(flows.map(([name]) => name)))
    if (isRegistered(service)) {
      const own = flows.filter(
        ([name, , event]) => name === service && event !== 'commerce/session.recorded',
      );
      await services.declare(
        service,
        'production',
        own.map(([, role, event, version]) => ({ role, event, ...(version ? { version } : {}) })),
      );
    }
  await services.declare('checkout', 'staging', [{ role: P, event: 'commerce/order.created', version: 3 }]);
  await services.declare('order-service', 'staging', [
    { role: C, event: 'commerce/order.created', version: 3 },
  ]);

  // --- traffic ---
  const next = random(7);
  const hour = 3_600_000;
  const latest = Math.floor(now / hour) * hour;
  for (const service of new Set(flows.map(([name]) => name))) {
    const items = [];
    for (let step = 0; step < days * 4; step++) {
      const at = latest - step * 6 * hour;
      const weekday = new Date(at).getUTCDay();
      const load =
        (weekday === 0 || weekday === 6 ? 0.62 : 1) * (0.9 + 0.2 * next()) * (1 - step / (days * 4) / 4);
      for (const [name, role, event, , versions, perDay, failing] of flows) {
        if (name !== service) continue;
        for (const version of versions) {
          const messageCount = Math.round((perDay / 4 / versions.length) * load);
          items.push({
            event,
            role,
            version,
            messageCount,
            errorCount: Math.round(messageCount * failing * 2 * next()),
            at: new Date(at).toISOString(),
          });
        }
      }
    }
    for (let start = 0; start < items.length; start += 400)
      await services.reportUsage({
        service,
        environment: 'production',
        items: items.slice(start, start + 400),
      });
  }

  // --- what validation found ---
  const checked = [];
  for (const [event, version, perDay, share] of [
    ['commerce/order.created', 3, 5200, 0.004],
    ['commerce/cart.abandoned', 2, 2100, 0.03],
    ['payments/payment.captured', 2, 4890, 0.001],
  ]) {
    const { id } = await schemas.get(event);
    for (let day = 0; day < days; day++) {
      const at = new Date(latest - day * 24 * hour).toISOString();
      const invalid = Math.round(perDay * share * (0.5 + next()));
      checked.push({ schemaId: id, version, outcome: 'valid', count: perDay - invalid, at });
      if (invalid > 0)
        checked.push({ schemaId: id, version, outcome: 'invalid_payload', count: invalid, at });
    }
  }
  await organisation.recordValidations(checked);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await seed(EventSchemaClient.fromEnvironment());
  console.log('The registry now holds the events of a web shop.');
}
