import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, MemoryStore, Registry } from '@eventschema/registry';
import { describe, expect, it } from 'vitest';
import { describeStore } from '../../../tests/support/store-contract.js';

const file = async (): Promise<string> =>
  join(await mkdtemp(join(tmpdir(), 'eventschema-')), 'nested', 'registry.json');

describeStore('memory', async () => new MemoryStore());
describeStore('file', async () => FileStore.open(await file()));

describe('file store', () => {
  it('finds everything again after a restart', async () => {
    const path = await file();
    const registry = new Registry({ store: await FileStore.open(path) });
    const org = await registry.createOrganisation({ slug: 'local' });
    const secret = await registry.bootstrapKey(org.id);
    const scoped = registry.for(await registry.authenticate(secret));
    await scoped.schemas.register({ event: 'a.b', format: 'json-schema', source: '{"type":"object"}' });
    await scoped.services.reportUsage({
      service: 'x',
      environment: 'production',
      items: [{ event: 'a.b', role: 'consumer', version: 1, messageCount: 2 }],
    });

    const reopened = new Registry({ store: await FileStore.open(path) });
    const context = await reopened.authenticate(secret);
    expect((await reopened.for(context).schemas.get('a.b')).latestVersion).toBe(1);
    expect(
      (await reopened.for(context).services.dependencies()).map((d) => d.observed[0]?.messageCount),
    ).toEqual([2]);
    expect(await readFile(path, 'utf8')).not.toContain(secret);
  });

  it('refuses a damaged file instead of starting empty', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'eventschema-')), 'registry.json');
    await writeFile(path, '{"version":1,');
    await expect(FileStore.open(path)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await writeFile(path, '{"version":7}');
    await expect(FileStore.open(path)).rejects.toThrow('version 7');
  });
});
