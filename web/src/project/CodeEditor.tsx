import { useEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";

export type Problem = { file: string; line: number; col: number; message: string };

// Colours come from CSS classes (project-code.css), so light and dark follow
// the app theme tokens instead of a fixed editor theme.
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], class: "tok-keyword" },
  { tag: [t.string, t.special(t.string), t.regexp], class: "tok-string" },
  { tag: [t.number, t.bool, t.null, t.atom], class: "tok-number" },
  { tag: [t.comment, t.lineComment, t.blockComment], class: "tok-comment" },
  { tag: [t.typeName, t.className, t.namespace], class: "tok-type" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: "tok-fn" },
  { tag: [t.tagName, t.angleBracket], class: "tok-tag" },
  { tag: [t.attributeName, t.propertyName], class: "tok-prop" },
]);

function language(path: string): Extension {
  if (path.endsWith(".tsx")) return javascript({ jsx: true, typescript: true });
  if (path.endsWith(".ts")) return javascript({ typescript: true });
  if (path.endsWith(".css")) return css();
  if (path.endsWith(".json")) return json();
  return [];
}

function toCm(state: EditorState, problems: Problem[]): CmDiagnostic[] {
  const doc = state.doc;
  return problems.map((p) => {
    const line = doc.line(Math.min(Math.max(p.line, 1), doc.lines));
    const from = Math.min(line.from + Math.max(p.col - 1, 0), line.to);
    return { from, to: Math.max(from, line.to), severity: "error", message: p.message };
  });
}

type Props = {
  path: string;
  value: string;
  readOnly: boolean;
  problems: Problem[];
  // Bumped to move the cursor to a problem line.
  jump?: { line: number; col: number; seq: number };
  onChange: (path: string, value: string) => void;
  onSave: () => void;
};

// One CodeMirror view; each open file keeps its own state, so undo history
// survives switching tabs.
export default function CodeEditor({ path, value, readOnly, problems, jump, onChange, onSave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const scrolls = useRef(new Map<string, [number, number]>());
  const current = useRef(path);
  const handlers = useRef({ onChange, onSave });
  handlers.current = { onChange, onSave };

  function make(p: string, text: string, ro: boolean) {
    return EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        lintGutter(),
        syntaxHighlighting(highlight),
        language(p),
        EditorState.tabSize.of(2),
        // The editor column is narrow: wrap long lines rather than scroll them out of sight.
        EditorView.lineWrapping,
        EditorState.readOnly.of(ro),
        EditorView.editable.of(!ro),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => (handlers.current.onSave(), true) },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) handlers.current.onChange(p, u.state.doc.toString());
        }),
        EditorView.contentAttributes.of({ "aria-label": p + (ro ? " (read only)" : "") }),
      ],
    });
  }

  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({ parent: host.current, state: make(path, value, readOnly) });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // The view is made once; path and value changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch files, keeping the state of the one we leave.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (current.current !== path) {
      states.current.set(current.current, v.state);
      scrolls.current.set(current.current, [v.scrollDOM.scrollLeft, v.scrollDOM.scrollTop]);
      const kept = states.current.get(path);
      v.setState(kept && kept.doc.toString() === value ? kept : make(path, value, readOnly));
      // Each file keeps its own scroll; a newly opened one starts at the top left.
      const [left, top] = scrolls.current.get(path) ?? [0, 0];
      v.scrollDOM.scrollLeft = left;
      v.scrollDOM.scrollTop = top;
      current.current = path;
    } else if (v.state.doc.toString() !== value) {
      // Replaced from outside (a restore, an import, a discard).
      v.setState(make(path, value, readOnly));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, value, readOnly]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.dispatch(setDiagnostics(v.state, toCm(v.state, problems)));
  }, [problems, path, value]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const doc = v.state.doc;
    const line = doc.line(Math.min(Math.max(jump.line, 1), doc.lines));
    const at = Math.min(line.from + Math.max(jump.col - 1, 0), line.to);
    v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center", x: "nearest" }) });
    v.focus();
  }, [jump?.seq]);

  return <div ref={host} className="pc-cm" />;
}
