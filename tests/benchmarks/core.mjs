import { CompatibilityEngine } from '@eventschema/compatibility';
import { EventGraph } from '@eventschema/graph';
import { ImpactAnalyzer } from '@eventschema/impact-analysis';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { EventValidator } from '@eventschema/validation';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { architecture, avro, binaryPayload, jsonSchema, payload, protobuf } from './data.mjs';
import { repeat, repeatSync } from './measure.mjs';

/** The engines alone: one thread, everything in memory, neither a database nor a network. */
export async function core(report) {
  const formats = createFormatRegistry();
  const parse = (source, format = 'json-schema') => formats.parse(format, source).schema;
  const count = (n) => n.toLocaleString('en');

  report.section('Reading schemas', 'From source text to the universal model, one schema at a time.');
  for (const fields of [20, 200, 10_000]) {
    const source = jsonSchema(fields);
    report.add(
      `JSON Schema, ${count(fields)} fields`,
      repeatSync(() => parse(source)),
    );
  }
  for (const [name, format, source] of [
    ['Avro', 'avro', avro],
    ['Protobuf', 'protobuf', protobuf],
  ])
    for (const fields of [20, name === 'Avro' ? 10_000 : 2000]) {
      const text = source(fields);
      report.add(
        `${name}, ${count(fields)} fields`,
        repeatSync(() => parse(text, format)),
      );
    }

  report.section('Compatibility', 'Comparing parsed versions, with every change explained.');
  const engine = new CompatibilityEngine();
  const edit = (schema) => {
    schema.properties.added = { type: 'string' };
    schema.properties.field_1.enum.push('returned');
    delete schema.properties.field_4;
  };
  for (const fields of [20, 200, 10_000]) {
    const [before, after] = [parse(jsonSchema(fields)), parse(jsonSchema(fields, edit))];
    report.add(
      `JSON Schema, ${count(fields)} fields, 3 changes`,
      repeatSync(() => engine.compare(before, after)),
    );
  }
  {
    const [before, after] = [parse(avro(20), 'avro'), parse(avro(21), 'avro')];
    report.add(
      'Avro, 20 fields, 1 change',
      repeatSync(() => engine.compare(before, after)),
    );
  }
  {
    const history = Array.from({ length: 100 }, (_, i) => ({
      version: i + 1,
      schema: parse(jsonSchema(20 + i)),
    }));
    const candidate = parse(jsonSchema(120));
    report.add(
      '20 to 120 fields against 100 versions, FULL_TRANSITIVE',
      repeatSync(() => engine.check({ policy: 'FULL_TRANSITIVE', candidate, history })),
    );
  }

  report.section('Validation', 'Payloads against compiled schemas. "Ajv alone" shows the cost of the rest.');
  const resolved = (event, format, source) => ({
    id: `sch_${event}`,
    namespace: 'default',
    event,
    version: 1,
    format,
    source,
    formatOptions: {},
    fingerprint: event,
    state: 'published',
    deprecation: null,
  });
  const schemas = new Map(
    [
      resolved('small', 'json-schema', jsonSchema(20)),
      resolved('large', 'json-schema', jsonSchema(200)),
      resolved('avro', 'avro', avro(20)),
      resolved('protobuf', 'protobuf', protobuf(20)),
    ].map((schema) => [schema.event, schema]),
  );
  const validator = new EventValidator({
    resolver: { resolve: async ({ event }) => schemas.get(event) ?? null },
  });
  const [small, large] = [payload(20), payload(200)];
  const wrong = { ...small, field_1: 'lost', field_5: 'five' };
  const expectOutcome = async (result, outcome) => {
    if ((await result).outcome !== outcome)
      throw new Error(`Expected ${outcome}: ${JSON.stringify(await result)}`);
  };
  await expectOutcome(validator.validate({ event: 'small' }, small), 'valid');
  await expectOutcome(validator.validate({ event: 'small' }, wrong), 'invalid_payload');
  await expectOutcome(validator.validate({ event: 'large' }, large), 'valid');
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  const alone = ajv.compile(JSON.parse(jsonSchema(20)));
  report.add(
    'Ajv alone, JSON, 20 fields',
    repeatSync(() => alone(small)),
  );
  report.add('JSON, 20 fields', await repeat(() => validator.validate({ event: 'small' }, small)));
  report.add(
    'JSON, 20 fields, 2 mistakes',
    await repeat(() => validator.validate({ event: 'small' }, wrong)),
  );
  report.add('JSON, 200 fields', await repeat(() => validator.validate({ event: 'large' }, large)));
  for (const format of ['avro', 'protobuf']) {
    const bytes = validator.encode(schemas.get(format), binaryPayload(20));
    await expectOutcome(
      validator.validateBytes({ event: format }, bytes).then(({ result }) => result),
      'valid',
    );
    report.add(
      `${format === 'avro' ? 'Avro' : 'Protobuf'} from bytes, 20 fields`,
      await repeat(() => validator.validateBytes({ event: format }, bytes)),
    );
  }
  const batch = Array.from({ length: 50_000 }, () => ({ schema: { event: 'small' }, payload: small }));
  report.add(
    'JSON, 20 fields, in batches of 50,000',
    await repeat(() => validator.validateBatch(batch), { perCall: batch.length }),
  );

  const size = { services: 1000, events: 2000, perService: 20 };
  report.section('Dependency graph', '1,000 services, 2,000 events and 20,000 dependencies.');
  const input = architecture(size);
  const graph = new EventGraph(input);
  report.add(
    'Building the graph',
    repeatSync(() => new EventGraph(input)),
  );
  report.add(
    'Consumers of an event',
    repeatSync((i) => graph.consumersOf(`default/event.${i % 2000}`)),
  );
  report.add(
    'Everything downstream of an event',
    repeatSync((i) => graph.downstream(`default/event.${i % 2000}`)),
  );
  report.add(
    'One page of the picture, 150 nodes',
    repeatSync(() => graph.view({ limit: 150 })),
  );
  report.add(
    'All findings, loops included',
    repeatSync(() => graph.insights()),
  );

  report.section('Impact analysis', 'A breaking change to a schema of 20 fields with 3 versions.');
  const versions = [1, 2, 3].map((version) => ({
    version,
    state: 'published',
    schema: parse(jsonSchema(18 + version)),
  }));
  const proposed = { version: 4, schema: parse(jsonSchema(22, edit)) };
  for (const consumers of [10, 1000]) {
    const dependencies = input.dependencies
      .slice(0, consumers)
      .map((d, i) => ({ ...d, service: input.services[i], event: 'event.0', role: 'consumer' }));
    const event = { namespace: 'default', name: 'event.0' };
    report.add(
      `${count(consumers)} consumers`,
      repeatSync(() =>
        new ImpactAnalyzer().analyze({ event, proposed, versions, policy: 'BACKWARD', dependencies }),
      ),
    );
  }
}
