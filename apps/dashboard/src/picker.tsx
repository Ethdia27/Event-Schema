import { useId, useState } from 'react';
import { shortRef, useLoad } from './api.js';
import { Field, Input } from './ui.js';

/** Finds an event by typing. Tells the caller only about events that exist. */
export function EventPicker({ value, onChange }: { value: string; onChange: (event: string) => void }) {
  const [text, setText] = useState(value.replace(/^default\//, ''));
  const list = useId();
  const options =
    useLoad(['pick', text], (c) =>
      c.schemas.list({ limit: 20, ...(text ? { text: text.replace('/', ' ') } : {}) }),
    ).data?.data ?? [];
  return (
    <Field label="Event">
      <Input
        type="search"
        list={list}
        placeholder="Type to find an event"
        value={text}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          const match = options.find((s) => shortRef(s) === e.target.value);
          if (match) onChange(`${match.namespace}/${match.name}`);
        }}
      />
      <datalist id={list}>
        {options.map((s) => (
          <option key={s.id} value={shortRef(s)}>
            {s.description.slice(0, 60)}
          </option>
        ))}
      </datalist>
    </Field>
  );
}
