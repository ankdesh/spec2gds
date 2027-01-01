import { useEffect, useRef, useState } from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { StreamLanguage } from "@codemirror/language";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import type { EntityContentSection } from "@spec2gds/document-core";
import { systemVerilogTheme, type SystemVerilogColorScheme } from "./theme";

const noDiagnostics: EntityContentSection["diagnostics"] = [];

export function SystemVerilogCodeEditor({
  value,
  onChange,
  diagnostics = noDiagnostics,
  readOnly = false,
  colorScheme,
  onSaveShortcut,
  matchesSaveShortcut,
  onCursorChange,
  focusLocation,
  className = "spec-sv-code-editor",
}: {
  value: string;
  onChange?(value: string): void;
  readOnly?: boolean;
  colorScheme?: SystemVerilogColorScheme;
  onSaveShortcut?(): void;
  matchesSaveShortcut?(event: KeyboardEvent): boolean;
  onCursorChange?(position: { line: number; column: number }): void;
  focusLocation?: { line: number; column?: number; nonce: number };
  className?: string;
  diagnostics?: EntityContentSection["diagnostics"];
}) {
  const [autoScheme, setAutoScheme] = useState<SystemVerilogColorScheme>(() => {
    if (typeof document === "undefined") return "dark";
    return document.documentElement.dataset.theme === "clean" ? "light" : "dark";
  });
  useEffect(() => {
    if (colorScheme !== undefined || typeof document === "undefined") return;
    const sync = () => setAutoScheme(document.documentElement.dataset.theme === "clean" ? "light" : "dark");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, [colorScheme]);
  const effectiveScheme = colorScheme ?? autoScheme;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const readOnlyMode = useRef(new Compartment());
  const themeMode = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSaveShortcut);
  const matchesSaveRef = useRef(matchesSaveShortcut);
  matchesSaveRef.current = matchesSaveShortcut;
  const onCursorRef = useRef(onCursorChange);
  onChangeRef.current = onChange;
  onSaveRef.current = onSaveShortcut;
  onCursorRef.current = onCursorChange;

  useEffect(() => {
    if (!host.current) return;
    const instance = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          themeMode.current.of(systemVerilogTheme(effectiveScheme)),
          readOnlyMode.current.of(EditorState.readOnly.of(readOnly)),
          EditorView.domEventHandlers({
            keydown(event) {
              if (!matchesSaveRef.current?.(event) || !onSaveRef.current) return false;
              event.preventDefault();
              onSaveRef.current();
              return true;
            },
          }),
          keymap.of([{
            key: "Mod-s",
            run: () => {
              if (matchesSaveRef.current || !onSaveRef.current) return false;
              onSaveRef.current();
              return true;
            },
          }]),
          EditorView.contentAttributes.of({ "aria-label": "SystemVerilog module body" }),
          StreamLanguage.define(verilog),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
            if (update.selectionSet || update.docChanged) {
              const head = update.state.selection.main.head;
              const line = update.state.doc.lineAt(head);
              onCursorRef.current?.({ line: line.number, column: head - line.from + 1 });
            }
          }),
        ],
      }),
    });
    view.current = instance;
    const head = instance.state.selection.main.head;
    const line = instance.state.doc.lineAt(head);
    onCursorRef.current?.({ line: line.number, column: head - line.from + 1 });
    return () => {
      view.current = null;
      instance.destroy();
    };
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: themeMode.current.reconfigure(systemVerilogTheme(effectiveScheme)) });
  }, [effectiveScheme]);

  useEffect(() => {
    view.current?.dispatch({ effects: readOnlyMode.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    const instance = view.current;
    if (!instance) return;
    const current = instance.state.doc.toString();
    if (value !== current) {
      const anchor = Math.min(instance.state.selection.main.anchor, value.length);
      instance.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        selection: { anchor },
      });
    }
  }, [value]);

  useEffect(() => {
    if (!focusLocation || !view.current) return;
    const instance = view.current;
    const lineNumber = Math.min(Math.max(focusLocation.line, 1), instance.state.doc.lines);
    const line = instance.state.doc.line(lineNumber);
    const anchor = Math.min(line.to, line.from + Math.max((focusLocation.column ?? 1) - 1, 0));
    instance.dispatch({ selection: { anchor }, scrollIntoView: true });
    instance.focus();
  }, [focusLocation?.nonce]);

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

export type { SystemVerilogColorScheme } from "./theme";
