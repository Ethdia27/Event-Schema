import type { Severity, Verdict } from '@eventschema/compatibility';
import type { EventSchemaError } from '@eventschema/sdk/browser';
import { useMutation } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleHelp, Info, OctagonX, TriangleAlert } from 'lucide-react';
import { type ComponentProps, type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { type Client, refresh, toError, useSession } from './api.js';

export type Tone = 'good' | 'warning' | 'serious' | 'critical' | 'info' | 'none';
const ICON = {
  good: CircleCheck,
  warning: TriangleAlert,
  serious: CircleAlert,
  critical: OctagonX,
  info: Info,
  none: CircleHelp,
};

/** A state is always an icon and a word, never a colour alone. */
export function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = ICON[tone];
  return (
    <span className={`state ${tone}`}>
      <Icon size={15} aria-hidden />
      {children}
    </span>
  );
}

const VERDICT: Record<Verdict, [Tone, string]> = {
  compatible: ['good', 'Compatible'],
  warning: ['warning', 'Warning'],
  unknown: ['none', 'Not proven'],
  incompatible: ['critical', 'Incompatible'],
};
export const VerdictState = ({ verdict }: { verdict: Verdict }) => (
  <State tone={VERDICT[verdict][0]}>{VERDICT[verdict][1]}</State>
);
const SEVERITY: Record<Severity, Tone> = {
  critical: 'critical',
  high: 'serious',
  medium: 'warning',
  low: 'info',
  info: 'info',
};
export const SeverityState = ({ severity }: { severity: Severity }) => (
  <State tone={SEVERITY[severity]}>{capital(severity)}</State>
);

export const capital = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1).replaceAll('_', ' ');
export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const compactFormat = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const compact = (n: number): string => (n < 10_000 ? n.toLocaleString('en') : compactFormat.format(n));

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
export function Time({ value }: { value: string }) {
  const seconds = (Date.parse(value) - Date.now()) / 1000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return (
    <time dateTime={value} title={new Date(value).toLocaleString()}>
      {unit ? relative.format(Math.round(seconds / unit[1]), unit[0]) : 'just now'}
    </time>
  );
}

export function Button({
  kind = '',
  ...props
}: ComponentProps<'button'> & { kind?: '' | 'primary' | 'danger' | 'quiet' }) {
  return <button type="button" {...props} className={`button ${kind}`} />;
}

export function Page({
  title,
  about,
  mono,
  actions,
  children,
}: {
  title: ReactNode;
  about?: ReactNode;
  mono?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="page">
      <div className="head">
        <div>
          <h1 className={mono ? 'mono' : ''}>{title}</h1>
          {about && <p>{about}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Card({
  title,
  actions,
  flush,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="card">
      {title && (
        <header>
          <h2>{title}</h2>
          {actions}
        </header>
      )}
      {flush ? children : <div className="body">{children}</div>}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as a child
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export const Input = (props: ComponentProps<'input'>) => (
  <input className="input" autoComplete="off" spellCheck={false} {...props} />
);
export function Select({
  options,
  ...props
}: ComponentProps<'select'> & { options: ReadonlyArray<string | readonly [value: string, label: string]> }) {
  return (
    <select className="input" {...props}>
      {options.map((option) => {
        const [value, label] = typeof option === 'string' ? [option, option] : option;
        return (
          <option key={value} value={value}>
            {label}
          </option>
        );
      })}
    </select>
  );
}
export function Segments<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out inline reliably
    <div className="segments" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Note({ tone = 'none', children }: { tone?: Tone; children: ReactNode }) {
  const Icon = tone === 'none' ? Info : ICON[tone];
  return (
    <div className={`note ${tone}`} role={tone === 'critical' ? 'alert' : undefined}>
      <Icon size={16} aria-hidden />
      <div>{children}</div>
    </div>
  );
}
export function ErrorNote({ error }: { error: EventSchemaError }) {
  return (
    <Note tone="critical">
      <p>{error.message}</p>
      {error.hint && <p>{error.hint}</p>}
    </Note>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

interface Loadable<T> {
  data: T | undefined;
  error: EventSchemaError | null;
  isPlaceholderData?: boolean;
}
/** Shows the content once it has loaded. Earlier content stays, dimmed, while a filter is applied. */
export function Loaded<T>({ from, children }: { from: Loadable<T>; children: (data: T) => ReactNode }) {
  if (from.error) return <ErrorNote error={from.error} />;
  if (from.data === undefined)
    return (
      <p className="muted small" aria-busy="true">
        Loading…
      </p>
    );
  return <div style={from.isPlaceholderData ? { opacity: 0.55 } : undefined}>{children(from.data)}</div>;
}

export interface Column<T> {
  title: string;
  numeric?: boolean;
  cell: (row: T) => ReactNode;
}
export function Table<T>({
  rows,
  columns,
  rowKey,
  to,
  empty,
}: {
  rows: readonly T[];
  columns: ReadonlyArray<Column<T>>;
  rowKey: (row: T) => string;
  to?: (row: T) => string;
  empty?: ReactNode;
}) {
  const navigate = useNavigate();
  if (rows.length === 0) return <>{empty ?? <Empty title="Nothing here yet" />}</>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.title} className={c.numeric ? 'num' : ''}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            // The first cell holds a real link, so the click on the row is only a convenience.
            <tr
              key={rowKey(row)}
              className={to ? 'link' : ''}
              onClick={to && ((e) => !(e.target as Element).closest('a,button') && navigate(to(row)))}
            >
              {columns.map((c, index) => (
                <td key={c.title} className={c.numeric ? 'num' : ''}>
                  {index === 0 && to ? <Link to={to(row)}>{c.cell(row)}</Link> : c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function useTab(first: string): string {
  return useSearchParams()[0].get('tab') ?? first;
}
export function Tabs({
  active,
  tabs,
}: {
  active: string;
  tabs: ReadonlyArray<readonly [id: string, label: string, count?: number | undefined]>;
}) {
  return (
    <nav className="tabs" aria-label="Sections">
      {tabs.map(([id, label, n]) => (
        <Link key={id} to={`?tab=${id}`} replace aria-current={id === active ? 'page' : undefined}>
          {label}
          {n !== undefined && <span className="n">{n}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** Runs a change, then reloads what is on the screen. */
export function useAction<A = void, R = unknown>(
  run: (client: Client, input: A) => Promise<R>,
  onDone?: (result: R) => void,
) {
  const { client } = useSession();
  const mutation = useMutation({
    mutationFn: (input: A) => run(client, input),
    onSuccess: async (result) => {
      await refresh();
      onDone?.(result);
    },
  });
  return {
    run: mutation.mutate,
    isRunning: mutation.isPending,
    error: mutation.error ? toError(mutation.error) : null,
    reset: mutation.reset,
  };
}

export function Dialog({
  title,
  bare,
  wide,
  onClose,
  children,
}: {
  title: string;
  bare?: boolean;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog as well
    <dialog
      ref={ref}
      aria-label={title}
      className={bare ? 'search' : wide ? 'wide' : ''}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === ref.current && bare && onClose()}
    >
      {bare ? (
        children
      ) : (
        <div className="content">
          <h2>{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** A dialog with a form, an error message and two buttons. */
export function FormDialog<R>({
  title,
  about,
  submit = 'Save',
  danger,
  run,
  onClose,
  onDone,
  children,
}: {
  title: string;
  about?: ReactNode;
  submit?: string;
  danger?: boolean;
  run: (client: Client, form: FormData) => Promise<R>;
  onClose: () => void;
  onDone?: (result: R) => void;
  children?: ReactNode;
}) {
  const action = useAction<FormData, R>(run, (result) => {
    onClose();
    onDone?.(result);
  });
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    action.run(new FormData(event.currentTarget));
  };
  return (
    <Dialog title={title} onClose={onClose}>
      {about && <p className="muted">{about}</p>}
      <form onSubmit={onSubmit} style={{ padding: 0 }}>
        {children}
        {action.error && <ErrorNote error={action.error} />}
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" kind={danger ? 'danger' : 'primary'} disabled={action.isRunning}>
            {submit}
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}
export const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();
export const optional = <K extends string>(form: FormData, name: K): { [P in K]?: string } =>
  text(form, name) ? ({ [name]: text(form, name) } as { [P in K]: string }) : {};

/** Opens a dialog from a button: `const [open, dialog] = useDialog((close) => <MyDialog onClose={close} />)`. */
export function useDialog(render: (close: () => void) => ReactNode): [open: () => void, dialog: ReactNode] {
  const [isOpen, setOpen] = useState(false);
  return [() => setOpen(true), isOpen ? render(() => setOpen(false)) : null];
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [isCopied, setCopied] = useState(false);
  return (
    <Button
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {isCopied ? 'Copied' : label}
    </Button>
  );
}
