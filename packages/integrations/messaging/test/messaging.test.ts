import { EventSchemaError } from '@eventschema/core';
import {
  InvalidEventError,
  identifyByHeaders,
  parseSchemaUri,
  registerSchemas,
} from '@eventschema/messaging';
import { EventValidator } from '@eventschema/validation';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMessaging } from '../../../../tests/support/messaging.js';
import { objectSchema } from '../../../../tests/support/registry.js';

const ORDER = { order_id: 'a', total: 1 };
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

let world: Awaited<ReturnType<typeof createMessaging>>;
beforeEach(async () => {
  world = await createMessaging();
});

describe('sending', () => {
  it.each([
    ['order.created', ORDER, 2, 'application/json'],
    ['shop/payment.captured', { id: 'p', cents: 1200 }, 1, 'application/avro'],
    ['shipment.sent', { id: 's', parcels: ['x', 'y'] }, 1, 'application/protobuf'],
  ])('encodes %s so that it can be read back', async (event, payload, version, contentType) => {
    const { guard, usage } = world.make();
    const encoded = await guard.encode('topic', { event, payload });
    expect(encoded).toMatchObject({
      version,
      contentType,
      headers: { 'eventschema-event': event, 'eventschema-version': String(version) },
    });
    guard.sent([encoded]);
    const received = await guard.handle(
      { source: 'topic', headers: encoded.headers, body: encoded.body },
      (e) => e,
    );
    expect(received).toMatchObject({ event, version, isValid: true, payload });
    expect(await usage()).toEqual([`consumer ${event}@${version} 1/0`, `producer ${event}@${version} 1/0`]);
  });

  it('refuses invalid and unknown events, or lets them pass with a warning', async () => {
    const strict = world.make();
    const error = await strict.guard
      .encode('orders', { event: 'order.created', payload: { order_id: 1 } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidEventError);
    expect((error as InvalidEventError).message).toContain('order_id must be string');
    expect((error as InvalidEventError).result?.errors).toHaveLength(2);
    await expect(strict.guard.encode('orders', { event: 'no.such', payload: {} })).rejects.toThrow(
      'No schema is registered for no.such',
    );
    expect(strict.issues.map((i) => i.kind)).toEqual(['invalid_payload', 'unknown_schema']);

    const lenient = world.make({ producing: 'warn' });
    expect(await lenient.guard.encode('orders', { event: 'no.such', payload: { a: 1 } })).toMatchObject({
      version: null,
      headers: { 'eventschema-event': 'no.such' },
    });
    expect(
      (await lenient.guard.encode('orders', { event: 'order.created', version: 1, payload: {} })).version,
    ).toBe(1);
    expect(lenient.issues).toHaveLength(2);
  });

  it('writes CloudEvents attributes that point to the version', async () => {
    const { guard } = world.make({
      cloudEvents: { source: '/checkout', registryUrl: 'https://schemas.example.com/' },
    });
    const { headers } = await guard.encode(
      't',
      { event: 'shop/payment.captured', payload: { id: 'p', cents: 1 }, id: 'evt-1' },
      'ce_',
    );
    expect(headers).toMatchObject({
      ce_specversion: '1.0',
      ce_id: 'evt-1',
      ce_type: 'shop/payment.captured',
      ce_source: '/checkout',
      ce_dataschema: 'https://schemas.example.com/v1/schemas/shop%2Fpayment.captured/versions/1',
    });
    const { 'eventschema-event': _event, 'eventschema-version': _version, ...onlyCloudEvents } = headers;
    expect(identifyByHeaders(onlyCloudEvents)).toMatchObject({
      event: 'shop/payment.captured',
      version: 1,
      metadata: { id: 'evt-1', source: '/checkout' },
    });
  });
});

describe('receiving', () => {
  const receive = (
    guard: ReturnType<typeof world.make>['guard'],
    headers: Record<string, string>,
    body: unknown,
    source = 'orders',
  ) => guard.decode({ source, headers, body });

  it('recognises events by header, CloudEvents, topic or an own rule', async () => {
    const { guard, issues } = world.make({
      sources: { orders: 'order.created' },
      identify: ({ headers }) =>
        headers['x-kind'] === 'order' ? { event: 'order.created', version: 1 } : null,
    });
    expect(
      (
        await receive(
          guard,
          { 'EventSchema-Event': 'order.created', 'EventSchema-Version': '1' },
          json(ORDER),
          'x',
        )
      ).version,
    ).toBe(1);
    expect(
      await receive(guard, { ce_specversion: '1.0', ce_type: 'order.created', ce_id: '7' }, json(ORDER), 'x'),
    ).toMatchObject({ event: 'order.created', version: 2, metadata: { id: '7' } });
    const structured = {
      specversion: '1.0',
      type: 'order.created',
      id: '8',
      source: '/s',
      tenant: 'eu',
      data: ORDER,
    };
    expect(
      await receive(
        guard,
        { 'Content-Type': 'application/cloudevents+json; charset=utf-8' },
        json(structured),
        'x',
      ),
    ).toMatchObject({ isValid: true, payload: ORDER, metadata: { id: '8', attributes: { tenant: 'eu' } } });
    expect((await receive(guard, {}, json(ORDER))).event).toBe('order.created');
    expect((await receive(guard, { 'x-kind': 'order' }, json(ORDER), 'x')).version).toBe(1);
    expect(issues).toEqual([]);
  });

  it('says so when nothing identifies a message, instead of guessing', async () => {
    const { guard, issues, usage } = world.make();
    expect(await receive(guard, {}, json(ORDER))).toMatchObject({
      event: null,
      isValid: false,
      payload: ORDER,
    });
    expect(await receive(guard, { 'eventschema-event': 'not valid!' }, json(ORDER))).toMatchObject({
      event: null,
    });
    await guard.handle({ source: 'orders', headers: {}, body: json(ORDER) }, () => undefined);
    // Reported once per topic, and never counted as consumption of anything.
    expect(issues.map((i) => i.kind)).toEqual(['unidentified']);
    expect(await usage()).toEqual([]);
  });

  it('hands invalid messages over by default, and refuses them on request', async () => {
    const { guard, issues } = world.make();
    const headers = { 'eventschema-event': 'order.created', 'eventschema-version': '2' };
    expect(await receive(guard, headers, json({ order_id: 5 }))).toMatchObject({
      isValid: false,
      payload: { order_id: 5 },
      result: { outcome: 'invalid_payload' },
    });
    expect(await receive(guard, headers, new Uint8Array([1, 2]))).toMatchObject({
      isValid: false,
      payload: undefined,
    });
    expect(await receive(guard, { ...headers, 'eventschema-version': '9' }, json(ORDER))).toMatchObject({
      isValid: false,
      version: 9,
      payload: ORDER,
      result: { outcome: 'unknown_schema' },
    });
    expect(issues.map((i) => i.kind)).toEqual(['invalid_payload', 'invalid_payload', 'unknown_schema']);
    const strict = world.make({ consuming: 'reject' });
    let isCalled = false;
    await expect(
      strict.guard.handle({ source: 'orders', headers, body: json({}) }, () => (isCalled = true)),
    ).rejects.toBeInstanceOf(InvalidEventError);
    expect(isCalled).toBe(false);
    expect(await strict.usage()).toEqual(['consumer order.created@2 1/1']);
  });

  it('warns about versions that the service cannot read, and about deprecated ones only once', async () => {
    await world.admin.schemas.register({
      event: 'order.created',
      source: objectSchema({ order_id: 'integer', total: 'number' }),
    });
    await world.admin.schemas.deprecateVersion('order.created', 2, {
      message: 'Too vague.',
      replacementVersion: 3,
    });
    const { guard, issues } = world.make({ readerVersions: { 'order.created': 2 } });
    const read = (version: number, payload: unknown) =>
      receive(
        guard,
        { 'eventschema-event': 'order.created', 'eventschema-version': String(version) },
        json(payload),
      );
    expect((await read(3, { order_id: 1, total: 1 })).result?.outcome).toBe('compatibility_violation');
    for (let i = 0; i < 5; i++) expect((await read(2, ORDER)).isValid).toBe(true);
    expect(issues.map((i) => i.kind)).toEqual(['compatibility_violation', 'deprecated_schema']);
    expect(issues[1]!.message).toContain('Use version 3');
  });

  it('counts failures of the handler and passes the error on', async () => {
    const { guard, usage } = world.make();
    const message = {
      source: 'orders',
      headers: { 'eventschema-event': 'order.created', 'eventschema-version': '1' },
      body: json(ORDER),
    };
    await expect(guard.handle(message, () => Promise.reject(new Error('database down')))).rejects.toThrow(
      'database down',
    );
    expect(await guard.handle(message, async () => 'done')).toBe('done');
    expect(await usage()).toEqual(['consumer order.created@1 2/1']);
  });

  it('keeps consuming when the registry is away, but does not send what it cannot check', async () => {
    const validator = new EventValidator({
      resolver: {
        resolve: () => Promise.reject(new EventSchemaError('UNAVAILABLE', 'The registry is away')),
      },
    });
    const { guard, issues } = world.make({ validator });
    expect(await receive(guard, { 'eventschema-event': 'order.created' }, json(ORDER))).toMatchObject({
      isValid: false,
      result: null,
      payload: ORDER,
    });
    expect(issues).toMatchObject([{ kind: 'unverified' }]);
    await expect(guard.encode('orders', { event: 'order.created', payload: ORDER })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(
      (
        await world
          .make({ validator, producing: 'warn' })
          .guard.encode('orders', { event: 'order.created', payload: ORDER })
      ).result,
    ).toBeNull();
  });
});

describe('helpers', () => {
  it('reads schema addresses only in the form it writes', () => {
    expect(parseSchemaUri('https://x/v1/schemas/a.b/versions/3')).toEqual({ event: 'a.b', version: 3 });
    for (const uri of [
      undefined,
      '',
      'https://x/schemas/a.b',
      'https://x/schemas/%zz/versions/1',
      'https://x/schemas/a b/versions/1',
      'https://x/schemas/a.b/versions/0',
    ])
      expect(parseSchemaUri(uri)).toBeNull();
  });

  it('registers the schemas of a service and returns refusals', async () => {
    const client = { schemas: world.admin.schemas } as never;
    const outcomes = await registerSchemas(client, [
      { event: 'cart.closed', source: objectSchema({ id: 'string' }) },
      { event: 'cart.closed', source: objectSchema({ id: 'integer' }) },
    ]);
    expect(outcomes).toMatchObject([
      { isRegistered: true },
      { isRegistered: false, error: { code: 'COMPATIBILITY_VIOLATION' } },
    ]);
  });
});
