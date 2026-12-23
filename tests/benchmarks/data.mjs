/** Schemas and architectures of any size. The same input gives the same output. */

export function jsonSchema(fields, change = () => {}) {
  const properties = {};
  for (let i = 0; i < fields; i++) {
    properties[`field_${i}`] =
      i % 5 === 0
        ? { type: 'integer', minimum: 0 }
        : i % 5 === 1
          ? { type: 'string', enum: ['open', 'paid', 'shipped'] }
          : i % 5 === 2
            ? { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' } } } }
            : i % 5 === 3
              ? { type: 'string', format: 'date-time' }
              : { type: 'string', maxLength: 200 };
  }
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties,
    required: Object.keys(properties).filter((_, i) => i % 2 === 0),
  };
  change(schema);
  return JSON.stringify(schema);
}

export function payload(fields) {
  return Object.fromEntries(
    Array.from({ length: fields }, (_, i) => [
      `field_${i}`,
      [i, 'paid', [{ sku: 'A-1' }, { sku: 'B-2' }], '2026-03-01T10:15:00Z', 'some text'][i % 5],
    ]),
  );
}

const AVRO_TYPES = ['long', 'string', { type: 'array', items: 'string' }, 'double', ['null', 'string']];
export const avro = (fields) =>
  JSON.stringify({
    type: 'record',
    name: 'Order',
    namespace: 'shop',
    fields: Array.from({ length: fields }, (_, i) => ({
      name: `field_${i}`,
      type: AVRO_TYPES[i % 5],
      ...(i % 5 === 4 ? { default: null } : {}),
    })),
  });

const PROTO_TYPES = ['int64', 'string', 'repeated string', 'double', 'optional string'];
export const protobuf = (fields) =>
  `syntax = "proto3";\npackage shop;\nmessage Order {\n${Array.from({ length: fields }, (_, i) => `  ${PROTO_TYPES[i % 5]} field_${i} = ${i + 1};`).join('\n')}\n}\n`;

export const binaryPayload = (fields) =>
  Object.fromEntries(
    Array.from({ length: fields }, (_, i) => [
      `field_${i}`,
      [i, 'some text', ['a', 'b'], 1.5, 'note'][i % 5],
    ]),
  );

/** Services that each produce and consume some of the events, a few of which nobody else knows. */
export function architecture({ services, events, perService }) {
  const seen = '2026-03-01T10:00:00.000Z';
  const serviceList = Array.from({ length: services }, (_, i) => ({
    id: `svc_${i}`,
    name: `service-${i}`,
    application: `app-${i % 40}`,
    owner: `team-${i % 25}`,
  }));
  const dependencies = serviceList.flatMap((service, i) =>
    Array.from({ length: perService }, (_, k) => ({
      service,
      namespace: 'default',
      event: `event.${(i * 7 + k * 131) % events}`,
      role: k % 4 === 0 ? 'producer' : 'consumer',
      environment: 'production',
      environmentKind: 'production',
      evidence: 'both',
      declared: { version: 1 + (k % 3), declaredBy: 'ci', declaredAt: seen },
      observed: [
        { version: 1 + (k % 3), messageCount: 10, errorCount: 0, firstSeenAt: seen, lastSeenAt: seen },
      ],
      activeVersions: [1 + (k % 3)],
      health: { status: 'healthy', reason: '' },
    })),
  );
  return {
    services: serviceList,
    events: Array.from({ length: events }, (_, i) => ({
      namespace: 'default',
      name: `event.${i}`,
      schemaId: `sch_${i}`,
      format: 'json-schema',
      owner: null,
      versions: [1, 2, 3].map((version) => ({ version, state: 'published' })),
    })),
    dependencies,
  };
}
