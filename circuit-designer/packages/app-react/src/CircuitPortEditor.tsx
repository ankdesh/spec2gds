import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TerminalDefinition } from "@spec2gds/circuit-core";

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
  const popupRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  function position() {
    const popup = popupRef.current;
    if (!popup?.parentElement || !anchor.isConnected) return;
    const canvas = popup.parentElement.getBoundingClientRect();
    const port = anchor.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(canvas.left, 0) + gap;
    const top = Math.max(canvas.top, 0) + gap;
    const right = Math.min(canvas.right, window.innerWidth) - gap;
    const bottom = Math.min(canvas.bottom, window.innerHeight) - gap;
    popup.style.maxWidth = `${Math.max(right - left, 0)}px`;
    popup.style.maxHeight = `${Math.max(bottom - top, 0)}px`;
    const { offsetWidth: width, offsetHeight: height } = popup;
    const x = port.right + gap + width <= right ? port.right + gap : port.left - width - gap;
    popup.style.left = `${Math.max(left, Math.min(right - width, x)) - canvas.left}px`;
    popup.style.top = `${Math.max(top, Math.min(bottom - height, port.top)) - canvas.top}px`;
  }

  useLayoutEffect(position);
  useEffect(() => {
    const popup = popupRef.current;
    if (!popup?.parentElement) return;
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    observer.observe(popup.parentElement);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popup.contains(event.target) && !anchor.contains(event.target)) closeRef.current(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor]);

  return <section className="circuit-port-popup" role="dialog" aria-label="Edit port" ref={popupRef}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }}>
    <h2>Edit port</h2>
    {componentName && <p>This change applies to every instance of {componentName}.</p>}
    <CircuitPortEditorForm terminal={terminal} autoFocus onCancel={() => onClose(true)} onApply={fields => {
      const error = onApply(fields);
      if (!error) onClose(true);
      return error;
    }} />
  </section>;
}
