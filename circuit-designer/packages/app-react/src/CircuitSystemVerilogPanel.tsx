import { useEffect, useRef } from "react";
import { SystemVerilogCodeEditor } from "@spec2gds/systemverilog-editor-react";
import type { EditLease, InstanceImplementation, SystemVerilogSave } from "@spec2gds/circuit-core";

export interface SystemVerilogPanelState {
  target: InstanceImplementation;
  instanceId: string;
  content: string;
  edit?: { documentId: string; lease: EditLease };
  pending?: SystemVerilogSave;
  error?: string;
  blocked?: boolean;
}

export function CircuitSystemVerilogPanel({ state, busy, parentRefreshNeeded, onChange, onBegin, onSave, onCancel, onClose, onInterface, onRefresh }: {
  state: SystemVerilogPanelState;
  busy: boolean;
  parentRefreshNeeded: boolean;
  onChange(content: string): void;
  onBegin(): void;
  onSave(): void;
  onCancel(): void;
  onClose(): void;
  onInterface(): void;
  onRefresh(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [state.instanceId, Boolean(state.edit)]);

  return <aside className="circuit-sv-panel" aria-labelledby="circuit-sv-title"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
        event.stopPropagation();
        onClose();
      }
    }}>
    <div className="circuit-sv-panel__heading">
      <h2 id="circuit-sv-title" ref={heading} tabIndex={-1}>SystemVerilog · {state.target.component_name}</h2>
      <button type="button" onClick={onClose} disabled={busy} aria-label="Close SystemVerilog panel">×</button>
    </div>
    <p>This module body applies to every Instance of this Component.</p>
    <SystemVerilogCodeEditor key={`${state.instanceId}:${state.target.source_revision_hash}:${Boolean(state.edit)}`}
      className="circuit-sv-editor" value={state.content} onChange={onChange}
      readOnly={!state.edit || state.blocked || Boolean(state.pending)} />
    {state.error && <p className="save-error" role="alert">{state.error}</p>}
    {state.blocked && <p>Select and copy any draft text you want to keep before opening the latest source.</p>}
    <div className="circuit-sv-panel__actions">
      {state.edit ? <>
        <button type="button" className="primary" onClick={onSave} disabled={busy || state.blocked || (!state.pending && state.content === state.target.section?.content)}>Save to Spec</button>
        <button type="button" onClick={onCancel} disabled={busy}>Cancel changes</button>
      </> : <>
        {state.target.can_edit && <button type="button" className="primary" onClick={onBegin} disabled={busy || parentRefreshNeeded}>
          {state.target.kind === "unimplemented" ? "Add SystemVerilog section" : "Begin editing"}
        </button>}
        <button type="button" onClick={onInterface} disabled={busy || parentRefreshNeeded}>View Component interface</button>
      </>}
      {(parentRefreshNeeded || state.blocked) && <button type="button" onClick={onRefresh} disabled={busy}>Open latest source</button>}
    </div>
  </aside>;
}
