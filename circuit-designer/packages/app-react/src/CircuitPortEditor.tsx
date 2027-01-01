import { useState } from "react";
import type { TerminalDefinition } from "@spec2gds/circuit-core";
import { CircuitAnchoredPopover } from "./CircuitAnchoredPopover";

export type PortFields = Pick<TerminalDefinition, "label" | "direction"> & { width: string };

export function CircuitPortEditorForm({ terminal, disabled, autoFocus, onApply, onCancel }: {
  terminal: TerminalDefinition;
  disabled?: boolean;
  autoFocus?: boolean;
  onApply: (fields: PortFields) => string | undefined;
  onCancel?: () => void;
}) {
  const initial = { label: terminal.label, direction: terminal.direction, width: String(terminal.width) };
  const [fields, setFields] = useState<PortFields>(initial);
  const [error, setError] = useState<string>();
  const dirty = fields.label !== initial.label || fields.direction !== initial.direction || fields.width !== initial.width;
  function cancel() {
    setFields(initial);
    setError(undefined);
    onCancel?.();
  }
  return <form className="circuit-dialog__form circuit-port-editor-form" noValidate onSubmit={event => {
    event.preventDefault();
    if (dirty && !disabled) setError(onApply(fields));
  }} onKeyDown={event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }}>
    <label>Name<input autoFocus={autoFocus} value={fields.label} disabled={disabled} onChange={event => setFields({ ...fields, label: event.target.value })} /></label>
    <label>Direction<select value={fields.direction} disabled={disabled} onChange={event => setFields({ ...fields, direction: event.target.value as PortFields["direction"] })}>
      <option value="input">Input</option><option value="output">Output</option><option value="inout">In/out</option>
    </select></label>
    <label>Wire width or range<input value={fields.width} disabled={disabled} onChange={event => setFields({ ...fields, width: event.target.value })} /></label>
    {error && <p role="alert">{error}</p>}
    {!disabled && <div className="circuit-dialog__actions">
      <button type="button" disabled={!dirty && !onCancel} onClick={cancel}>Cancel</button>
      <button className="primary" type="submit" disabled={!dirty}>Apply</button>
    </div>}
  </form>;
}

export function CircuitPortEditor({ terminal, componentName, anchor, onApply, onClose }: {
  terminal: TerminalDefinition;
  componentName?: string;
  anchor: HTMLElement;
  onApply: (fields: PortFields) => string | undefined;
  onClose: (restoreFocus: boolean) => void;
}) {
  return <CircuitAnchoredPopover title="Edit port" anchor={anchor} onClose={onClose}>
    {componentName && <p>This change applies to every instance of {componentName}.</p>}
    <CircuitPortEditorForm terminal={terminal} autoFocus onCancel={() => onClose(true)} onApply={fields => {
      const error = onApply(fields);
      if (!error) onClose(true);
      return error;
    }} />
  </CircuitAnchoredPopover>;
}
