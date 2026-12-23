import {
  EventBridgeClient,
  PutEventsCommand,
  type PutEventsCommandInput,
  type PutEventsCommandOutput,
  PutRuleCommand,
  PutTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import {
  CreateQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import {
  type BridgeEvent,
  bridgeHandler,
  type DeliveredEvent,
  PartialFailureError,
  putEvents,
} from '@eventschema/eventbridge';
import { describe, expect, it } from 'vitest';
import { createMessaging, uniqueName } from '../../../../tests/support/messaging.js';

const URL = process.env.TEST_EVENTBRIDGE_URL;
const order = (id: string, extra: Partial<BridgeEvent> = {}): BridgeEvent => ({
  source: 'com.example.checkout',
  event: 'order.created',
  payload: { order_id: id, total: 1 },
  ...extra,
});

describe('EventBridge entries', () => {
  it('sends batches of ten, and reports exactly the entries that failed', async () => {
    const { make } = await createMessaging();
    const { guard, usage } = make();
    const sizes: number[] = [];
    const put = async ({ Entries = [] }: PutEventsCommandInput): Promise<PutEventsCommandOutput> => {
      sizes.push(Entries.length);
      const answers = Entries.map((e) =>
        e.Detail!.includes('"o11"')
          ? { ErrorCode: 'ThrottlingException', ErrorMessage: 'slow down' }
          : { EventId: 'id' },
      );
      return {
        FailedEntryCount: answers.filter((a) => 'ErrorCode' in a).length,
        Entries: answers,
        $metadata: {},
      };
    };
    const error = await putEvents(
      put,
      guard,
      Array.from({ length: 12 }, (_, i) => order(`o${i}`)),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PartialFailureError);
    expect((error as PartialFailureError).failed).toMatchObject([
      { event: { payload: { order_id: 'o11' } }, code: 'ThrottlingException' },
    ]);
    expect(sizes).toEqual([10, 2]);
    expect(await usage()).toEqual(['producer order.created@2 11/0']);
    await expect(putEvents(put, guard, [order('a'), order('b', { payload: {} })])).rejects.toThrow(
      /does not match/,
    );
    expect(sizes).toHaveLength(2);
  });

  it('understands both shapes of detail', async () => {
    const { make } = await createMessaging();
    const { guard } = make({ sources: { OrderCreated: 'order.created' } });
    const handler = bridgeHandler(guard, ({ event, version, isValid, metadata }) => [
      event,
      version,
      isValid,
      metadata.id,
    ]);
    const delivered = { id: 'e1', source: 's', 'detail-type': 'OrderCreated' };
    expect(
      await handler({
        ...delivered,
        detail: { metadata: { event: 'order.created', version: 1 }, data: { order_id: 'a', total: 1 } },
      }),
    ).toEqual(['order.created', 1, true, 'e1']);
    expect(await handler({ ...delivered, detail: { order_id: 'a', total: 1 } })).toEqual([
      'order.created',
      2,
      true,
      'e1',
    ]);
  });
});

describe.runIf(URL)('EventBridge through an emulator', () => {
  it('delivers events to a queue, from which they can be read', async () => {
    const settings = {
      endpoint: URL!,
      region: 'eu-west-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    };
    const [bridge, sqs] = [new EventBridgeClient(settings), new SQSClient(settings)];
    const name = uniqueName('orders');
    const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: name }));
    const { Attributes } = await sqs.send(
      new GetQueueAttributesCommand({ QueueUrl: QueueUrl!, AttributeNames: ['QueueArn'] }),
    );
    await bridge.send(
      new PutRuleCommand({ Name: name, EventPattern: JSON.stringify({ source: ['com.example.checkout'] }) }),
    );
    await bridge.send(
      new PutTargetsCommand({ Rule: name, Targets: [{ Id: '1', Arn: Attributes!.QueueArn! }] }),
    );
    const { make } = await createMessaging();
    const { guard, usage } = make();
    const ids = await putEvents((input) => bridge.send(new PutEventsCommand(input)), guard, [
      order('a', { version: 1 }),
    ]);
    expect(ids).toHaveLength(1);
    const { Messages } = await sqs.send(
      new ReceiveMessageCommand({ QueueUrl: QueueUrl!, WaitTimeSeconds: 5 }),
    );
    const received = await bridgeHandler(
      guard,
      (event) => event,
    )(JSON.parse(Messages![0]!.Body!) as DeliveredEvent);
    expect(received).toMatchObject({
      event: 'order.created',
      version: 1,
      isValid: true,
      payload: { order_id: 'a', total: 1 },
      metadata: { source: 'com.example.checkout' },
    });
    expect(await usage()).toEqual(['consumer order.created@1 1/0', 'producer order.created@1 1/0']);
  });
});
