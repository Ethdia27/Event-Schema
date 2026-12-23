import { errorMessage } from '@eventschema/core';

export type NdjsonLine = { line: number; value: unknown } | { line: number; error: string };

/** Splits a byte or text stream into JSON lines without buffering more than one line. */
export async function* readNdjson(
  source: AsyncIterable<Uint8Array | string>,
  maxLineLength = 1_048_576,
): AsyncGenerator<NdjsonLine> {
  const decoder = new TextDecoder();
  let buffer = '';
  let line = 0;
  let skipping = false;
  const parse = (text: string): NdjsonLine | null => {
    line++;
    if (text.trim() === '') return null;
    try {
      return { line, value: JSON.parse(text) };
    } catch (error) {
      return { line, error: errorMessage(error) };
    }
  };
  const tooLong = () => ({ line, error: `Line is longer than ${maxLineLength} characters` });
  for await (const chunk of source) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf('\n');
    while (end !== -1) {
      const text = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (skipping) {
        skipping = false;
      } else if (text.length > maxLineLength) {
        line++;
        yield tooLong();
      } else {
        const parsed = parse(text);
        if (parsed) yield parsed;
      }
      end = buffer.indexOf('\n');
    }
    if (buffer.length > maxLineLength) {
      if (!skipping) {
        line++;
        yield tooLong();
      }
      skipping = true;
      buffer = '';
    }
  }
  if (!skipping) {
    const parsed = parse(buffer + decoder.decode());
    if (parsed) yield parsed;
  }
}
