import { COMPATIBILITY_POLICIES, type CompatibilityPolicy, type FormatOptions } from '@eventschema/core';
import type { Inspection, ProposalResult } from '@eventschema/registry';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { eventPath, eventRef, refresh, shortRef, toError, useEntity, useSession } from '../api.js';
import { pretty, SourceEditor } from '../editor.js';
import { CompatibilityResult, FieldTable, GovernanceFindings } from '../reports.js';
import { Button, Card, ErrorNote, Field, Input, Loaded, Note, optional, Page, Select, text } from '../ui.js';
import { useFormats, useNamespaces } from './schemas.js';

const EXAMPLE = `{
  "type": "object",
  "description": "An order was accepted and will be processed.",
  "properties": {
    "order_id": { "type": "string", "format": "uuid" },
    "total": { "type": "number", "minimum": 0 }
  },
  "required": ["order_id", "total"]
}`;

/** Registers a new schema, or submits the next version of one. */
export function Submit() {
  const { namespace, name } = useParams();
  if (!namespace || !name) return <SubmitForm source={EXAMPLE} />;
  return <NextVersion event={{ namespace, name }} />;
}

function NextVersion({ event }: { event: { namespace: string; name: string } }) {
  const latest = useEntity(['version', eventRef(event), 'latest'], (c) => c.schemas.version(eventRef(event)));
  return (
    <Loaded from={latest}>
      {({ version }) => (
        <SubmitForm
          key={version.id}
          event={event}
          base={version.version}
          options={version.formatOptions}
          source={pretty(version.source)}
        />
      )}
    </Loaded>
  );
}

function SubmitForm({
  event,
  base,
  source: initial,
  options,
}: {
  event?: { namespace: string; name: string };
  base?: number;
  source: string;
  options?: FormatOptions;
}) {
  const { client } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const formats = useFormats();
  const namespaces = useNamespaces();
  const [source, setSource] = useState(initial);
  const [format, setFormat] = useState('');
  const [entry, setEntry] = useState<FormatOptions>(options ?? {});
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [problem, setProblem] = useState<ReturnType<typeof toError> | null>(null);
  const [proposal, setProposal] = useState<ProposalResult | null>(null);
  const [error, setError] = useState<ReturnType<typeof toError> | null>(null);
  const [isBusy, setBusy] = useState(false);

  // The source is read while it is being written. An answer that arrives after further changes is dropped.
  useEffect(() => {
    let isCurrent = true;
    setProposal(null);
    setError(null);
    const timer = setTimeout(async () => {
      if (source.trim() === '') return;
      try {
        const result = await client.schemas.inspect({
          source,
          formatOptions: entry,
          ...(format ? { format } : {}),
        });
        if (!isCurrent) return;
        setInspection(result);
        setProblem(null);
      } catch (failure) {
        if (isCurrent) setProblem(toError(failure));
      }
    }, 350);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [client, source, format, entry]);

  const input = (form: FormData) => {
    const target = event ?? { namespace: text(form, 'namespace') || 'default', name: text(form, 'event') };
    return {
      event: target.name,
      namespace: target.namespace,
      source,
      ...(format ? { format } : {}),
      ...(Object.keys(entry).length > 0 ? { formatOptions: entry } : {}),
      ...optional(form, 'description'),
      ...optional(form, 'owner'),
      ...optional(form, 'changelog'),
      ...(text(form, 'tags')
        ? {
            tags: text(form, 'tags')
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          }
        : {}),
      ...(text(form, 'policy') ? { compatibilityPolicy: text(form, 'policy') as CompatibilityPolicy } : {}),
    };
  };
  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    const isPublishing = (e.nativeEvent as SubmitEvent).submitter?.id === 'publish';
    const body = input(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      if (isPublishing) {
        const result = await client.schemas.register(body);
        await refresh();
        navigate(eventPath(result.schema, 'versions'));
      } else {
        setProposal(await client.schemas.propose(body));
      }
    } catch (failure) {
      setError(toError(failure));
      setProposal(null);
    }
    setBusy(false);
  };

  const entries = inspection?.entries ?? [];
  const isSame = (a: FormatOptions): boolean =>
    Object.entries(a).every(([key, value]) => entry[key] === value);
  return (
    <Page
      title={event ? `New version of ${shortRef(event)}` : 'Register a schema'}
      about={
        event
          ? `You are editing a copy of version ${base}. Checking stores nothing.`
          : 'Paste or write the definition. Its format is recognised for you.'
      }
    >
      <form onSubmit={submit} className="page" style={{ maxWidth: 'none', margin: 0 }}>
        {!event && (
          <Card>
            <div className="split">
              <Field label="Event name" hint="For example order.created">
                <Input name="event" required defaultValue={params.get('event') ?? ''} />
              </Field>
              <Field label="Namespace" hint="Groups events of one domain. A new name creates the namespace.">
                <Input
                  name="namespace"
                  list="namespaces"
                  placeholder="default"
                  defaultValue={params.get('namespace') ?? ''}
                />
              </Field>
              <Field label="Owner" hint="The team that answers for this event">
                <Input name="owner" />
              </Field>
              <Field label="Tags" hint="Separated by commas">
                <Input name="tags" />
              </Field>
              <Field label="Description">
                <Input name="description" placeholder="When the event is emitted, and what it means" />
              </Field>
              <Field label="Compatibility policy" hint="What later versions must keep working">
                <Select
                  name="policy"
                  options={[
                    ['', 'Use the default of the namespace'],
                    ...COMPATIBILITY_POLICIES.map((p) => [p, p] as const),
                  ]}
                />
              </Field>
            </div>
            <datalist id="namespaces">
              {namespaces.map((n) => (
                <option key={n.id} value={n.name} />
              ))}
            </datalist>
          </Card>
        )}
        <div className="split wide-left">
          <Card
            title="Definition"
            actions={
              <>
                {entries.length > 1 && (
                  <Select
                    aria-label="Event in this file"
                    style={{ width: 'auto' }}
                    value={entries.findIndex((e) => isSame(e.options))}
                    onChange={(e) => setEntry(entries[Number(e.target.value)]?.options ?? {})}
                    options={[
                      ['-1', 'Choose the event in this file'],
                      ...entries.map((e, index) => [String(index), e.name] as const),
                    ]}
                  />
                )}
                {!event && (
                  <Select
                    aria-label="Format"
                    style={{ width: 'auto' }}
                    value={format}
                    onChange={(e) => setFormat(e.target.value)}
                    options={[
                      [
                        '',
                        inspection && !problem
                          ? `Recognised as ${formats.find((f) => f.id === inspection.format)?.label ?? inspection.format}`
                          : 'Recognise the format',
                      ],
                      ...formats.map((f) => [f.id, f.label] as const),
                    ]}
                  />
                )}
              </>
            }
          >
            <SourceEditor value={source} onChange={setSource} label="Schema definition" />
          </Card>
          <Card title="What it says" flush>
            {problem ? (
              <div className="body">
                <ErrorNote error={problem} />
              </div>
            ) : (
              inspection && (
                <>
                  {inspection.diagnostics.length > 0 && (
                    <div className="body stack">
                      {inspection.diagnostics.map((d) => (
                        <Note key={`${d.code}${d.path}`} tone={d.severity === 'warning' ? 'warning' : 'none'}>
                          <p>
                            {d.path && <span className="mono">{d.path}: </span>}
                            {d.message}
                          </p>
                        </Note>
                      ))}
                    </div>
                  )}
                  <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
                    <FieldTable fields={inspection.fields} />
                  </div>
                </>
              )
            )}
          </Card>
        </div>
        <Card>
          <div className="stack">
            <Field
              label="What changed, and why"
              hint="Shown in the version history. It cannot be edited later."
            >
              <Input name="changelog" />
            </Field>
            {error && <ErrorNote error={error} />}
            <div className="row">
              <Button type="submit" id="check" disabled={isBusy || problem !== null}>
                Check
              </Button>
              <Button
                type="submit"
                id="publish"
                kind="primary"
                disabled={
                  isBusy ||
                  problem !== null ||
                  proposal?.outcome === 'would_be_rejected' ||
                  proposal?.outcome === 'unchanged'
                }
              >
                {proposal?.outcome === 'would_need_approval' ? 'Submit for approval' : 'Publish'}
              </Button>
              <span className="muted small">Publishing runs the same checks.</span>
            </div>
          </div>
        </Card>
      </form>
      {proposal && <Proposal result={proposal} />}
    </Page>
  );
}

const OUTCOME = {
  unchanged: ['none', (v: number) => `This is the same as version ${v}. There is nothing to publish.`],
  would_publish: ['good', (v: number) => `This can be published as version ${v}.`],
  would_need_approval: ['warning', (v: number) => `Version ${v} would wait for an approval.`],
  would_be_rejected: ['critical', () => 'The registry would refuse this version.'],
} as const;

function Proposal({ result }: { result: ProposalResult }) {
  const [tone, say] = OUTCOME[result.outcome];
  return (
    <section className="stack" aria-label="Result of the check">
      <Note tone={tone}>
        <p>{say(result.version)}</p>
        {result.reasons.map((reason) => (
          <p key={reason}>{reason}</p>
        ))}
      </Note>
      {result.governance && <GovernanceFindings result={result.governance} />}
      {result.compatibility && <CompatibilityResult report={result.compatibility} />}
    </section>
  );
}
