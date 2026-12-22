import type { SchemaRecord } from '@eventschema/core';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { eventPath, useLoad, useSession } from '../api.js';
import { Button, Card, Empty, Field, Input, Loaded, Page, Select, State, Table, Time } from '../ui.js';

export const useFormats = () =>
  useLoad(['formats'], (c) =>
    c.http.request<{ data: Array<{ id: string; label: string }> }>('GET', '/formats'),
  ).data?.data ?? [];
export const useNamespaces = () => useLoad(['namespaces'], (c) => c.schemas.namespaces()).data ?? [];

export function Schemas() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const [cursors, setCursors] = useState<string[]>([]);
  const formats = useFormats();
  const namespaces = useNamespaces();
  const get = (name: string): string => params.get(name) ?? '';
  const set = (name: string, value: string): void => {
    setCursors([]);
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  };
  const filter = {
    ...(get('q') ? { text: get('q') } : {}),
    ...(get('namespace') ? { namespace: get('namespace') } : {}),
    ...(get('format') ? { format: get('format') } : {}),
    ...(get('status') ? { status: get('status') as SchemaRecord['status'] } : {}),
    ...(get('tag') ? { tag: get('tag') } : {}),
    ...(get('owner') ? { owner: get('owner') } : {}),
  };
  const cursor = cursors.at(-1);
  const schemas = useLoad(['schemas', filter, cursor], (c) =>
    c.schemas.list({ ...filter, limit: 50, ...(cursor ? { cursor } : {}) }),
  );
  const labels = new Map(formats.map((f) => [f.id, f.label]));

  return (
    <Page
      title="Schemas"
      about="The contracts your events follow. A published version never changes."
      actions={
        can('schema:write') && (
          <Link className="button primary" to="/schemas/new">
            <Plus size={15} aria-hidden />
            Register a schema
          </Link>
        )
      }
    >
      <div className="filters">
        <div className="search">
          <Field label="Search">
            <Input
              type="search"
              placeholder="Name, description, owner or tag"
              value={get('q')}
              onChange={(e) => set('q', e.target.value)}
            />
          </Field>
        </div>
        <Field label="Namespace">
          <Select
            value={get('namespace')}
            onChange={(e) => set('namespace', e.target.value)}
            options={[['', 'All'], ...namespaces.map((n) => [n.name, `${n.name} (${n.schemas})`] as const)]}
          />
        </Field>
        <Field label="Format">
          <Select
            value={get('format')}
            onChange={(e) => set('format', e.target.value)}
            options={[['', 'All'], ...formats.map((f) => [f.id, f.label] as const)]}
          />
        </Field>
        <Field label="Status">
          <Select
            value={get('status')}
            onChange={(e) => set('status', e.target.value)}
            options={[
              ['', 'Active and deprecated'],
              ['active', 'Active'],
              ['deprecated', 'Deprecated'],
              ['deleted', 'Deleted'],
            ]}
          />
        </Field>
      </div>
      {(get('tag') || get('owner')) && (
        <div className="row small">
          {(['tag', 'owner'] as const).map(
            (name) =>
              get(name) && (
                <Button key={name} onClick={() => set(name, '')}>
                  {name === 'tag' ? 'Tag' : 'Owner'}: {get(name)} (remove)
                </Button>
              ),
          )}
        </div>
      )}
      <Card flush>
        <Loaded from={schemas}>
          {({ data }) => (
            <Table
              rows={data}
              rowKey={(s) => s.id}
              to={(s) => (s.status === 'deleted' ? '/governance?tab=deleted' : eventPath(s))}
              empty={
                <Empty title="No schema matches">
                  {params.size > 0 && <Button onClick={() => setParams({})}>Clear the filters</Button>}
                </Empty>
              }
              columns={[
                {
                  title: 'Event',
                  cell: (s) => (
                    <span className="mono">
                      {s.namespace !== 'default' && <span className="muted">{s.namespace}/</span>}
                      {s.name}
                    </span>
                  ),
                },
                {
                  title: 'Description',
                  cell: (s) => (
                    <div className="tight">
                      <span>
                        {s.description ? (
                          s.description.length > 110 ? (
                            `${s.description.slice(0, 110)}…`
                          ) : (
                            s.description
                          )
                        ) : (
                          <span className="muted">Not described</span>
                        )}
                      </span>
                      {s.tags.length > 0 && (
                        <span className="row" style={{ gap: 5 }}>
                          {s.tags.map((tag) => (
                            <button key={tag} type="button" className="tag" onClick={() => set('tag', tag)}>
                              {tag}
                            </button>
                          ))}
                        </span>
                      )}
                    </div>
                  ),
                },
                { title: 'Format', cell: (s) => labels.get(s.format) ?? s.format },
                {
                  title: 'Version',
                  cell: (s) =>
                    s.status !== 'active' ? (
                      <State tone={s.status === 'deleted' ? 'critical' : 'warning'}>
                        {s.status === 'deleted' ? 'Deleted' : `v${s.latestVersion}, deprecated`}
                      </State>
                    ) : s.latestVersion ? (
                      `v${s.latestVersion}`
                    ) : (
                      <State tone="none">Waiting for approval</State>
                    ),
                },
                { title: 'Owner', cell: (s) => s.owner ?? <span className="muted">No owner</span> },
                { title: 'Changed', cell: (s) => <Time value={s.updatedAt} /> },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {(cursors.length > 0 || schemas.data?.nextCursor) && (
        <div className="row">
          <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
            Previous
          </Button>
          <Button
            disabled={!schemas.data?.nextCursor}
            onClick={() => setCursors([...cursors, schemas.data!.nextCursor!])}
          >
            Next
          </Button>
        </div>
      )}
    </Page>
  );
}
