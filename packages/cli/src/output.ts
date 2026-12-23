import type { Writable } from 'node:stream';

const STYLES = { red: 31, green: 32, yellow: 33, blue: 34, cyan: 36, dim: 2, bold: 1 } as const;
export type Style = keyof typeof STYLES;
const NAMES = Object.keys(STYLES) as Style[];

// Styles travel through the text as private-use characters. They become escape codes at the very end, after
// control characters from schemas and descriptions have been removed.
const END = '\uE000';
export const style = (text: string | number, name: Style): string =>
  `${String.fromCharCode(0xe001 + NAMES.indexOf(name))}${text}${END}`;
const MARKS = /[\uE000-\uE00F]/g;
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

export interface OutputOptions {
  stdout: Pick<Writable, 'write'> & { isTTY?: boolean };
  env: NodeJS.ProcessEnv;
  json: boolean;
}

/** Writes either text for people or one JSON document for programs, never both. */
export class Output {
  readonly json: boolean;
  readonly #stdout: OutputOptions['stdout'];
  readonly #hasColour: boolean;

  constructor({ stdout, env, json }: OutputOptions) {
    this.#stdout = stdout;
    this.json = json;
    this.#hasColour = env.NO_COLOR
      ? false
      : env.FORCE_COLOR
        ? env.FORCE_COLOR !== '0'
        : stdout.isTTY === true;
  }

  /** The result as JSON. Ignored when people are reading. */
  data(value: unknown): void {
    if (this.json) this.#stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }

  /** Text for people. Ignored in JSON mode. */
  line(text = ''): void {
    if (!this.json) this.#stdout.write(`${this.format(text)}\n`);
  }

  /** Exactly this text, for generated code. */
  raw(text: string): void {
    this.#stdout.write(text);
  }

  format(text: string): string {
    return text.replace(CONTROL, '').replace(MARKS, (mark) => {
      if (!this.#hasColour) return '';
      return mark === END ? '\u001B[0m' : `\u001B[${STYLES[NAMES[mark.charCodeAt(0) - 0xe001]!] ?? 0}m`;
    });
  }

  table(headers: string[], rows: Array<Array<string | number | null | undefined>>): void {
    const cells = [
      headers.map((h) => style(h, 'dim')),
      ...rows.map((row) =>
        row.map((cell) =>
          cell === null || cell === undefined || cell === ''
            ? style('-', 'dim')
            : String(cell).replace(/[\r\n\t]+/g, ' '),
        ),
      ),
    ];
    const width = (cell: string): number => cell.replace(MARKS, '').length;
    const widths = headers.map((_, column) => Math.max(...cells.map((row) => width(row[column]!))));
    for (const row of cells)
      this.line(
        `  ${row.map((cell, column) => (column === row.length - 1 ? cell : cell + ' '.repeat(widths[column]! - width(cell)))).join('  ')}`,
      );
  }
}

/** Breaks text into lines of at most `width` characters. */
export function wrap(text: string, indent: string, width = 100): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width - indent.length) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  return lines.map((l) => indent + l).join('\n');
}
