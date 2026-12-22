import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EventSchemaError, errorMessage } from '@eventschema/core';
import { MemoryStore } from './memory-store.js';

/**
 * Stores a registry in one JSON file, written atomically. Meant for a single user or a repository, where
 * the file can be committed next to the schemas. Not for concurrent writers.
 */
export class FileStore extends MemoryStore {
  readonly #path: string;
  #loaded = false;

  private constructor(path: string) {
    super();
    this.#path = path;
  }

  static async open(path: string): Promise<FileStore> {
    const store = new FileStore(path);
    let text: string | undefined;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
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
    const temporary = `${this.#path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.snapshot(), null, 2)}\n`);
    await rename(temporary, this.#path);
  }
}
