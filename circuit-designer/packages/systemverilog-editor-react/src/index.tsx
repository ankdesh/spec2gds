import { useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { StreamLanguage } from "@codemirror/language";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import type { EntityContentSection } from "@spec2gds/document-core";

const noDiagnostics: EntityContentSection["diagnostics"] = [];

export function SystemVerilogCodeEditor({
  value,
  onChange,
  diagnostics = noDiagnostics,
  readOnly = false,
  className = "spec-sv-code-editor",
}: {
  value: string;
  onChange?(value: string): void;
  readOnly?: boolean;
  className?: string;
  diagnostics?: EntityContentSection["diagnostics"];
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const readOnlyMode = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (!host.current) return;
    const instance = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          readOnlyMode.current.of(EditorState.readOnly.of(readOnly)),
          EditorView.contentAttributes.of({ "aria-label": "SystemVerilog module body" }),
          StreamLanguage.define(verilog),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = instance;
    return () => {
      view.current = null;
      instance.destroy();
    };
  }, []);
  useEffect(() => {
    view.current?.dispatch({ effects: readOnlyMode.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);
  useEffect(() => {
    const instance = view.current;
    if (!instance) return;
    const mapped: Diagnostic[] = diagnostics.filter(item => item.source_kind !== "generated").map((item) => {
      const lineNumber = Math.min(Math.max(item.line ?? 1, 1), instance.state.doc.lines);
      const line = instance.state.doc.line(lineNumber);
      const from = Math.min(line.to, line.from + Math.max((item.column ?? 1) - 1, 0));
      return {
        from,
        to: Math.min(line.to, from + 1),
        severity: item.blocking ? "error" : "warning",
        message: `${item.code}: ${item.message}`,
      };
    });
    instance.dispatch(setDiagnostics(instance.state, mapped));
  }, [diagnostics]);
  return <div className={className} ref={host} />;
}
