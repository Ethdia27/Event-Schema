import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language';
import { protobuf } from '@codemirror/legacy-modes/mode/protobuf';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef } from 'react';

const colours = HighlightStyle.define([
  { tag: [tags.propertyName, tags.typeName, tags.definition(tags.variableName)], color: 'var(--accent)' },
  { tag: [tags.keyword, tags.bool, tags.null, tags.number], fontWeight: '500' },
  { tag: tags.comment, color: 'var(--ink-2)', fontStyle: 'italic' },
]);

function language(source: string): Extension {
  const start = source.trimStart();
  if (start.startsWith('{') || start.startsWith('[')) return json();
  if (/^\s*(syntax\s*=|message\s|package\s|import\s|\/\/|option\s)/m.test(source))
    return StreamLanguage.define(protobuf);
  return yaml();
}

/** Shows a schema source, or lets the user write one. */
export function SourceEditor({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange?: (value: string) => void;
  label: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const notify = useRef(onChange);
  notify.current = onChange;
  const mode = useRef(new Compartment());
  const isReadOnly = onChange === undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: later values are applied to the same editor below
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          bracketMatching(),
          indentOnInput(),
          EditorView.lineWrapping,
          syntaxHighlighting(colours),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          mode.current.of(language(value)),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          isReadOnly ? [EditorState.readOnly.of(true)] : highlightActiveLine(),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) notify.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => editor.destroy();
  }, [isReadOnly, label]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value]);
  useEffect(() => {
    view.current?.dispatch({ effects: mode.current.reconfigure(language(value)) });
  }, [value]);

  return <div className="editor" ref={host} />;
}

/** One line of JSON is hard to read, so it is shown indented. */
export function pretty(source: string): string {
  if (source.includes('\n')) return source;
  try {
    return JSON.stringify(JSON.parse(source), null, 2);
  } catch {
    return source;
  }
}
