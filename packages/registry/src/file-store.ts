import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EventSchemaError, errorMessage } from '@eventschema/core';
import { MemoryStore } from './memory-store.js';

/**
 * Stores a registry in one JSON file, written atomically. Meant for a single user or a repository, where
 * the file can be committed next to the schemas. Not for concurrent writers: a store that finds the file
 * changed since it read it refuses to overwrite it.
 */
export class FileStore extends MemoryStore {
  readonly #path: string;
  /** What the file held when it was last read or written; undefined if it did not exist. */
  #text: string | undefined;
  #loaded = false;

  private constructor(path: string) {
    super();
    this.#path = path;
  }

  static async open(path: string): Promise<FileStore> {
    const store = new FileStore(path);
    const text = await readIfExists(path);
    store.#text = text;
    if (text !== undefined) {
      try {
        store.restore(JSON.parse(text));
      } catch (error) {
        throw new EventSchemaError(
          'INVALID_INPUT',
          `The registry file ${path} cannot be read: ${errorMessage(error)}`,
        );
      }
    }
    store.#loaded = true;
    return store;
  }

  protected override async afterCommit(): Promise<void> {
    if (!this.#loaded) return;
    await mkdir(dirname(this.#path), { recursive: true });
    if ((await readIfExists(this.#path)) !== this.#text) {
      throw new EventSchemaError('CONFLICT', `${this.#path} was changed by someone else in the meantime`, {
        hint: 'Nothing was saved. Try again.',
      });
    }
    const text = `${JSON.stringify(this.snapshot(), null, 2)}\n`;
    const temporary = `${this.#path}.${process.pid}.tmp`;
    await writeFile(temporary, text);
    await rename(temporary, this.#path);
    this.#text = text;
  }
}

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
