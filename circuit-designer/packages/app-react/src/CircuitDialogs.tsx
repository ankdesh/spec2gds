/* Reusable Circuit Designer application shell. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DEFAULT_CLOCK_DOMAIN_ID, circuitEndpointLabel, endpointTerminalKey, terminalBitWidth, type CircuitDocument, type CircuitProposal, type CircuitTimingAnalysis, type CircuitTimingV1, type ClockDomainV1, type CycleEdgeMarkerV1 } from "@spec2gds/circuit-core";
import type { CircuitSourceCatalogAdapter } from "./adapters";
import { CatalogProvenance } from "./CatalogProvenance";
import type { PortFields } from "./CircuitPortEditor";
import { connectionSelectionLabel, connectionIssue } from "./connection-input";
import { CircuitAnchoredPopover, type PopoverAnchor } from "./CircuitAnchoredPopover";

export type CircuitDialogId = "connect" | "catalog" | "place-instance" | "new-component" | "proposals" | "clock-settings" | "timing-analysis" | "cycle-edge" | "getting-started" | "about";

export function CircuitModal({ children, onClose, title }: { children: ReactNode; onClose: () => void; title: string }) {
  const dialogRef = useRef<HTMLElement>(null);
  const openerRef = useRef(document.activeElement as HTMLElement | null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = openerRef.current;
    const menuTrigger = previousFocus?.closest(".circuit-menu")?.querySelector<HTMLElement>(":scope > button");
    const app = dialogRef.current?.closest(".cd-app");
    const siblings = Array.from(app?.children ?? [])
      .filter((element): element is HTMLElement => element instanceof HTMLElement && !element.contains(dialogRef.current))
      .map(element => ({ element, inert: element.inert }));
    siblings.forEach(({ element }) => { element.inert = true; });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault(); onCloseRef.current(); return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex]:not([tabindex='-1'])",
      ) ?? []).filter(element => element.getClientRects().length > 0 && element.checkVisibility());
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const focusFrame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const initial = dialog?.querySelector<HTMLElement>("[data-initial-focus]");
      if (initial) initial.focus({ preventScroll: true });
      else if (!dialog?.contains(document.activeElement)) dialog?.querySelector<HTMLElement>("[autofocus], button, input, select")?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", onKeyDown);
      siblings.forEach(({ element, inert }) => { element.inert = inert; });
      if (previousFocus?.isConnected && previousFocus !== document.body && previousFocus.checkVisibility()) {
        previousFocus.focus({ preventScroll: true });
      } else if (menuTrigger?.isConnected && menuTrigger.checkVisibility()) {
        menuTrigger.focus({ preventScroll: true });
      } else {
        app?.querySelector<HTMLElement>("[data-testid=circuit-canvas]")?.focus({ preventScroll: true });
      }
    };
  }, []);

  return <div className="circuit-dialog-backdrop" onMouseDown={onClose} role="presentation">
    <section
      aria-labelledby="circuit-dialog-title"
      aria-modal="true"
      className="circuit-dialog"
      onMouseDown={(event) => event.stopPropagation()}
      ref={dialogRef}
      role="dialog"
    >
      <header><h2 id="circuit-dialog-title">{title}</h2><button aria-label="Close" className="dialog-close" onClick={onClose} type="button">×</button></header>
      {children}
    </section>
  </div>;
}

export function FsmTransitionDialog({ states, initialSource, onClose, onCreate }: {
  states: Record<string, { name: string }>;
  initialSource?: string;
  onClose: () => void;
  onCreate: (source: string, target: string) => void;
}) {
  const [source, setSource] = useState(initialSource ?? "");
  const [target, setTarget] = useState("");
  const options = Object.entries(states).map(([id, state]) =>
    <option key={id} value={id}>{state.name || "Unnamed state"}</option>);
  return <CircuitModal onClose={onClose} title="Add transition">
    <form className="circuit-dialog__form" onSubmit={event => {
      event.preventDefault();
      if (states[source] && states[target]) onCreate(source, target);
    }}>
      <label>Source state<select autoFocus value={source} onChange={event => setSource(event.target.value)}>
        <option value="">Select state</option>{options}
      </select></label>
      <label>Target state<select value={target} onChange={event => setTarget(event.target.value)}>
        <option value="">Select state</option>{options}
      </select></label>
      <div className="circuit-dialog__actions">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="submit" className="primary" disabled={!source || !target}>Add transition</button>
      </div>
    </form>
  </CircuitModal>;
}

export function CircuitConfirmationDialog({
  title,
  message,
  confirmLabel,
  destructive = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return <CircuitModal onClose={onCancel} title={title}>
    <div className="circuit-dialog__copy"><p style={{ whiteSpace: "pre-line" }}>{message}</p></div>
    <div className="circuit-dialog__actions">
      <button autoFocus onClick={onCancel} type="button">Cancel</button>
      <button className={destructive ? "danger" : "primary"} onClick={onConfirm} type="button">{confirmLabel}</button>
    </div>
  </CircuitModal>;
}

export function CircuitReturnToParentDialog({
  canSave,
  onCancel,
  onDiscard,
  onSave,
}: {
  canSave: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return <CircuitModal onClose={onCancel} title="Unsaved changes in child Design">
    <div className="circuit-dialog__copy">
      <p>
        {canSave
          ? "Save your changes before returning to the parent Design, discard the private draft, or cancel to stay here."
          : "Saving is unavailable until the current conflict or editing access issue is resolved. Discard the private draft to go back, or cancel to stay here."}
      </p>
    </div>
    <div className="circuit-dialog__actions">
      <button autoFocus onClick={onCancel} type="button">Cancel</button>
      <button className="danger" onClick={onDiscard} type="button">Discard &amp; go back</button>
      <button className="primary" disabled={!canSave} onClick={onSave} type="button">Save &amp; go back</button>
    </div>
  </CircuitModal>;
}

export function CircuitImplementationDialog({ componentName, onChoose, onCancel }: {
  componentName: string;
  onChoose(choice: "topology" | "systemverilog" | "interface"): void;
  onCancel(): void;
}) {
  return <CircuitModal title={`Add an implementation for ${componentName}`} onClose={onCancel}>
    <div className="circuit-dialog__copy"><p>Choose how to implement this Component.</p></div>
    <div className="circuit-dialog__actions">
      <button type="button" onClick={() => onChoose("topology")}>Add Circuit</button>
      <button type="button" onClick={() => onChoose("systemverilog")}>Add SV</button>
      <button type="button" onClick={() => onChoose("interface")}>View Component interface</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </div>
  </CircuitModal>;
}

export function CircuitSvDispositionDialog({ onCancel, onSave, targetLabel = "internal Design" }: {
  onCancel: () => void;
  onSave: (disposition: "retain_narrative" | "remove") => void;
  targetLabel?: string;
}) {
  return <CircuitModal onClose={onCancel} title={`Save the ${targetLabel}`}>
    <div className="circuit-dialog__copy"><p>This Component has a SystemVerilog section. Choose how to handle it when saving the new {targetLabel}.</p><p><strong>Save to narrative &amp; continue</strong> archives the code in a &ldquo;Reference SystemVerilog&rdquo; narrative subsection and deletes the SV section.</p></div>
    <div className="circuit-dialog__actions">
      <button autoFocus onClick={onCancel} type="button">Cancel saving</button>
      <button onClick={() => onSave("retain_narrative")} type="button">Save to narrative &amp; continue</button>
      <button className="danger" onClick={() => onSave("remove")} type="button">Remove SV</button>
    </div>
  </CircuitModal>;
}

export function CircuitReplaceWithSvDialog({ componentName, existingKind, onCancel, onConfirm }: {
  componentName: string;
  existingKind: "internal_design" | "fsm";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const kindLabel = existingKind === "internal_design" ? "internal circuit Design" : "FSM";
  const buttonLabel = existingKind === "internal_design" ? "Delete Design & add SV" : "Delete FSM & add SV";
  return <CircuitModal onClose={onCancel} title={`Replace ${existingKind === "internal_design" ? "internal Design" : "FSM"} with SystemVerilog?`}>
    <div className="circuit-dialog__copy">
      <p>Saving a SystemVerilog section will permanently delete <strong>{componentName}</strong>&rsquo;s {kindLabel}.</p>
      <p>The Component interface and ports will stay intact. Nothing is deleted until you click <strong>Save to Spec</strong> in the SystemVerilog editor.</p>
    </div>
    <div className="circuit-dialog__actions">
      <button autoFocus onClick={onCancel} type="button">Cancel</button>
      <button className="danger" onClick={onConfirm} type="button">{buttonLabel}</button>
    </div>
  </CircuitModal>;
}

export function CircuitBoundaryPortDialog({ defaultName, identifierPattern, fsm = false, types, initial, editableName = false, anchor, host, onCancel, onCreate }: {
  defaultName: string;
  identifierPattern?: string;
  onCancel: (restoreFocus?: boolean) => void;
  anchor?: PopoverAnchor;
  host?: HTMLElement;
  fsm?: boolean;
  types?: CircuitDocument["struct_types"];
  initial?: CircuitDocument["design"]["boundary_terminals"][number];
  editableName?: boolean;
  onCreate: (name: string, direction: "input" | "output" | "inout", width: string, binding?: { struct_type: string; struct_bindings: Record<string, string> }) => string | undefined;
}) {
  const [name, setName] = useState(initial?.label ?? defaultName);
  const [direction, setDirection] = useState<"input" | "output" | "inout">(initial?.direction ?? "input");
  const [typeId, setTypeId] = useState(initial?.struct_type ?? "");
  const [bindings, setBindings] = useState(initial?.struct_bindings ?? {});
  const [width, setWidth] = useState(String(initial?.width ?? 1));
  const [error, setError] = useState("");
  const title = initial ? (initial.struct_type ? "Edit structured port" : "Edit port") : "Add port";
  const form = (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (typeId && direction === "inout") {
        setError("Packed structs require input or output direction.");
        return;
      }
      const failure = onCreate(name, direction, width, typeId ? { struct_type: typeId, struct_bindings: bindings } : undefined);
      if (failure) setError(failure);
      else onCancel(true);
    }}>
      <div className="circuit-dialog__form circuit-port-editor-form">
        <label>{fsm ? "Port ID" : "Name"}<input autoFocus required readOnly={!!initial && !editableName} value={name} pattern={identifierPattern} onChange={event => setName(event.target.value)} /></label>
        <label>Direction<select value={direction} onChange={event => setDirection(event.target.value as typeof direction)}><option value="input">Input</option><option value="output">Output</option>{!fsm && <option value="inout">In/out</option>}</select></label>
        {!fsm && !!Object.keys(types ?? {}).length && <label>Port type<select value={typeId} onChange={event => {
          setTypeId(event.target.value); setBindings({});
        }}>{!initial && <option value="">Wire</option>}
          {Object.keys(types ?? {}).map(id => <option key={id} value={id}>{id}</option>)}
        </select></label>}
        {typeId ? <>
          {types?.[typeId]?.parameters.map(id => <label key={id}>{id}<input required value={bindings[id] ?? ""}
            onChange={event => setBindings({ ...bindings, [id]: event.target.value })} /></label>)}
          <p>Save to Spec to resolve the member ranges.</p>
        </> : <label>{fsm ? "Wire width" : "Wire width or range"}<input required value={width} onChange={event => setWidth(event.target.value)} /></label>}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="circuit-dialog__actions"><button type="button" onClick={() => onCancel(true)}>Cancel</button><button type="submit">{initial ? "Update draft" : "Add port"}</button></div>
    </form>
  );
  return anchor && host
    ? <CircuitAnchoredPopover title={title} anchor={anchor} host={host} onClose={onCancel}>{form}</CircuitAnchoredPopover>
    : <CircuitModal onClose={() => onCancel(true)} title={title}>{form}</CircuitModal>;
}

const portDirectionLabel = { input: "Input", output: "Output", inout: "In/out" };

function NewLocalComponentDialog({ onClose, onCreate }: {
  onClose: () => void;
  onCreate: (name: string, ports: PortFields[]) => string | undefined;
}) {
  const [name, setName] = useState("");
  const [ports, setPorts] = useState<Array<PortFields & { rowId: number }>>([]);
  const [error, setError] = useState("");
  const nextRowId = useRef(0);
  const addPortRef = useRef<HTMLButtonElement>(null);
  const portListRef = useRef<HTMLDivElement>(null);

  function updatePort(rowId: number, values: Partial<PortFields>) {
    setPorts(rows => rows.map(row => row.rowId === rowId ? { ...row, ...values } : row));
  }

  return <form className="circuit-dialog__form" noValidate onSubmit={event => {
    event.preventDefault();
    const failure = onCreate(name, ports);
    if (failure) setError(failure);
    else onClose();
  }}>
    <label>Name<input autoFocus data-initial-focus maxLength={200} value={name} onChange={event => setName(event.target.value)} /></label>
    <section className="local-component-ports" aria-label="Ports">
      <div className="local-component-ports__heading">
        <h3>Ports</h3>
        <button type="button" ref={addPortRef} onClick={() => {
          const rowId = nextRowId.current++;
          setPorts(rows => [...rows, { rowId, label: "", direction: "input", width: "1" }]);
          requestAnimationFrame(() => portListRef.current?.querySelector<HTMLInputElement>(`[data-port-row="${rowId}"] input`)?.focus());
        }}>Add port</button>
      </div>
      <div ref={portListRef} className="local-component-ports__list">
        {ports.map((port, index) => <fieldset key={port.rowId} data-port-row={port.rowId}>
          <legend>Port {index + 1}</legend>
          <label>Port name<input maxLength={200} value={port.label} onChange={event => updatePort(port.rowId, { label: event.target.value })} /></label>
          <label>Direction<select value={port.direction} onChange={event => updatePort(port.rowId, { direction: event.target.value as PortFields["direction"] })}>
            {Object.entries(portDirectionLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Wire width or range<input value={port.width} onChange={event => updatePort(port.rowId, { width: event.target.value })} /></label>
          <button type="button" aria-label={`Remove port ${index + 1}`} onClick={() => {
            setPorts(rows => rows.filter(row => row.rowId !== port.rowId));
            addPortRef.current?.focus();
          }}>Remove</button>
        </fieldset>)}
      </div>
    </section>
    {error && <p role="alert">{error}</p>}
    <div className="circuit-dialog__actions">
      <button type="button" onClick={onClose}>Cancel</button>
      <button className="primary" disabled={!name.trim()} type="submit">Add new component</button>
    </div>
  </form>;
}

export interface CircuitDialogsProps {
  dialog?: CircuitDialogId;
  document?: CircuitDocument;
  sourceDescription: string;
  onChangeComponentLock?: (id: string, locked: boolean) => void;
  onRenameComponent?: (id: string, name: string) => void;
  canRenameComponent?: (id: string) => boolean;
  proposals: CircuitProposal[];
  stagedProposalId?: string;
  terminals: Array<{ id: string; label?: string; width?: number | string; direction?: string }>;
  netName: string;
  existingNetId?: string;
  connectionError?: string;
  initialConnectionAdvanced?: boolean;
  onExistingNetChange: (id: string | undefined) => void;
  endpointA: string;
  endpointB: string;
  sliceLsb: number;
  sliceLsbB: number;
  sliceWidth: number;
  onClose: () => void;
  onNetNameChange: (value: string) => void;
  onEndpointAChange: (value: string) => void;
  onEndpointBChange: (value: string) => void;
  onSliceLsbChange: (value: number) => void;
  onSliceLsbBChange: (value: number) => void;
  onSliceWidthChange: (value: number) => void;
  onCreateConnection: () => boolean;
  onCreateComponent: (name: string, ports: PortFields[]) => string | undefined;
  editable: boolean;
  catalogComponentId?: string;
  catalogAdapter?: CircuitSourceCatalogAdapter;
  catalogUiUrl?: string;
  canImportFromSpecCatalog?: boolean;
  onOpenSpecCatalogImport?: () => void;
  onPlaceInstance: (componentId: string, instanceName?: string) => boolean;
  onDecideProposal: (proposalId: string, decision: "accept" | "reject") => void;
  timing: CircuitTimingV1;
  timingAnalysis: CircuitTimingAnalysis;
  selectedCycleEdge?: CycleEdgeMarkerV1;
  selectedTimingSubject?: string;
  onSetClockDomain: (domain: ClockDomainV1) => void;
  onRemoveClockDomain: (domainId: string) => void;
  onAssignClockDomain: (subjectKey: string, domainId?: string) => void;
  onUpdateCycleEdge: (edge: CycleEdgeMarkerV1) => void;
}

export function CircuitDialogs(props: CircuitDialogsProps) {
  const [selectedComponentId, setSelectedComponentId] = useState<string>();
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => { setSelectedComponentId(props.catalogComponentId); }, [props.dialog, props.catalogComponentId]);
  useEffect(() => { setAdvanced(props.initialConnectionAdvanced ?? false); }, [props.dialog, props.initialConnectionAdvanced]);
  const [instanceName, setInstanceName] = useState("");
  useEffect(() => setInstanceName(""), [props.dialog, selectedComponentId]);
  const [clockLabel, setClockLabel] = useState("clk");
  const [clockSignal, setClockSignal] = useState("");
  const [newDomainLabel, setNewDomainLabel] = useState("");
  const [edgeLabel, setEdgeLabel] = useState("");
  const [stageLabel, setStageLabel] = useState("");
  const [edgeX, setEdgeX] = useState(0);
  useEffect(() => {
    const domain = props.timing.clock_domains.find((item) => item.id === DEFAULT_CLOCK_DOMAIN_ID);
    setClockLabel(domain?.label ?? "clk");
    setClockSignal(domain?.signal ? `${domain.signal.kind}:${domain.signal.id}` : "");
  }, [props.dialog, props.timing.clock_domains]);
  useEffect(() => {
    setEdgeLabel(props.selectedCycleEdge?.label ?? "");
    setStageLabel(props.selectedCycleEdge?.next_stage_label ?? "");
    setEdgeX(props.selectedCycleEdge?.x ?? 0);
  }, [props.dialog, props.selectedCycleEdge]);
  if (!props.dialog || props.dialog === "timing-analysis") return null;

  if (props.dialog === "connect") {
    const existing = props.existingNetId !== undefined;
    const net = props.document?.design.nets.find(item => item.id === props.existingNetId);
    const firstEndpoint = net?.endpoints[0];
    const netWidth = firstEndpoint?.slice?.width ?? terminalBitWidth(props.terminals.find(item => firstEndpoint && item.id === endpointTerminalKey(firstEndpoint))?.width);
    const a = props.terminals.find(item => item.id === props.endpointA);
    const b = props.terminals.find(item => item.id === props.endpointB);
    const fromWidth = terminalBitWidth(a?.width);
    const toWidth = terminalBitWidth(b?.width);
    const width = props.sliceWidth || (existing ? netWidth : fromWidth === toWidth ? fromWidth : undefined);
    const namedRanges = (endpoint: string, label: string, onOffset: (value: number) => void) => {
      const ranges = (props.document?.layout.named_wire_ranges?.[endpoint] ?? [])
        .filter(range => range.lsb + range.width <= (terminalBitWidth(props.terminals.find(port => port.id === endpoint)?.width) ?? 0));
      return ranges.length > 0 && <label>{label}<select value="" onChange={event => {
        const range = ranges.find(item => item.name === event.target.value);
        if (!range) return;
        onOffset(range.lsb);
        props.onSliceWidthChange(range.width);
      }}><option value="">Choose a named range</option>
        {ranges.map(range => <option key={range.name} value={range.name}>{connectionSelectionLabel(range.name, undefined, range.lsb, range.width)}</option>)}
      </select></label>;
    };
    const from = existing ? net?.label || net?.id : a && connectionSelectionLabel(a.label || a.id, a.width, props.sliceLsb, props.sliceWidth);
    const to = b && connectionSelectionLabel(b.label || b.id, b.width, props.sliceLsbB, props.sliceWidth);
    const selectionIssue = connectionIssue(props.document, props.terminals, props.endpointA, props.endpointB, props.sliceLsb, props.sliceLsbB, props.sliceWidth, props.existingNetId);
    // Rank choices cheaply. Run the full planner only for the selected mapping.
    const driver = (port: typeof a) => Boolean(port && port.direction === (port.id.startsWith("boundary:") ? "in" : "out"));
    const targetIssue = (port: NonNullable<typeof a>) => {
      const sourceWidth = props.sliceWidth || (existing ? netWidth : fromWidth);
      const targetWidth = props.sliceWidth || terminalBitWidth(port.width);
      if (typeof sourceWidth === "number" && typeof targetWidth === "number" && sourceWidth !== targetWidth) return "different width";
      const hasDriver = existing ? net?.endpoints.some(endpoint => driver(props.terminals.find(item => item.id === endpointTerminalKey(endpoint)))) : driver(a);
      return hasDriver && driver(port) ? "already has a driver" : undefined;
    };
    const targets = props.terminals.filter(terminal => existing || terminal.id !== props.endpointA)
      .map(terminal => ({ terminal, issue: targetIssue(terminal) })).sort((a, b) => Number(!!a.issue) - Number(!!b.issue));
    const terminalLabel = (terminal: typeof b) => terminal
      ? `${terminal.label || "Port"} · ${terminal.direction === "in" ? "input" : terminal.direction === "out" ? "output" : terminal.direction === "inout" ? "bidirectional" : terminal.direction ?? "port"} · ${typeof terminal.width === "number" ? `${terminal.width} ${terminal.width === 1 ? "bit" : "bits"}` : terminal.width ?? "unresolved width"}` : "Port";
    const submit = (event: FormEvent) => {
      event.preventDefault();
      if (!selectionIssue && props.onCreateConnection()) props.onClose();
    };
    return <CircuitModal onClose={props.onClose} title="Connect ports">
      <form className="circuit-dialog__form" onSubmit={submit}>
        <label>Connection action<select autoFocus value={existing ? "existing" : "new"} onChange={(event) => props.onExistingNetChange(event.target.value === "existing" ? "" : undefined)}><option value="new">New net</option><option value="existing">Add endpoint to existing net</option></select></label>
        {existing ? <>
          <label>Existing net<select aria-label="Existing net" value={props.existingNetId} onChange={(event) => props.onExistingNetChange(event.target.value)}><option value="">Choose…</option>{props.document?.design.nets.map(item => <option key={item.id} value={item.id}>{item.label || item.id}</option>)}</select></label>
          {net && props.document && <p>Net width: {netWidth ?? "unresolved"}. Current endpoints: {net.endpoints.map(endpoint => {
            const terminal = props.terminals.find(item => item.id === endpointTerminalKey(endpoint));
            const role = terminal?.direction === "inout" ? "bidirectional"
              : terminal?.direction === (endpoint.kind === "boundary" ? "in" : "out") ? "driver" : "sink";
            return `${circuitEndpointLabel(props.document!, endpoint)} (${role})`;
          }).join(", ")}</p>}
        </> : <>
          <label>Net label<input value={props.netName} onChange={(event) => props.onNetNameChange(event.target.value)} /></label>
          <label>From port<select aria-label="From port" value={props.endpointA} onChange={(event) => props.onEndpointAChange(event.target.value)}><option value="">Choose…</option>{props.terminals.map((terminal) => <option key={terminal.id} value={terminal.id}>{terminalLabel(terminal)}</option>)}</select></label>
        </>}
        <label>To port<select aria-label="To port" value={props.endpointB} onChange={(event) => props.onEndpointBChange(event.target.value)}><option value="">Choose…</option>{targets.map(({ terminal, issue }) => <option key={terminal.id} value={terminal.id}>{terminalLabel(terminal)}{issue ? ` · ${issue}` : ""}</option>)}</select></label>
        <details className="connection-advanced" open={advanced} onToggle={event => {
          const open = event.currentTarget.open;
          setAdvanced(open);
          if (!open) { props.onSliceLsbChange(0); props.onSliceLsbBChange(0); props.onSliceWidthChange(0); }
        }}><summary>Advanced: connect selected bits</summary>
          <p>Offsets start at bit 0. Use width 0 for whole ports. Bit selections must have the same width.</p>
          {advanced && <>
            {!existing && namedRanges(props.endpointA, "Named source range", props.onSliceLsbChange)}
            {namedRanges(props.endpointB, "Named destination range", props.onSliceLsbBChange)}
            <div className="slice-row">{!existing && <label>LSB for A<input min="0" type="number" value={props.sliceLsb} onChange={(event) => props.onSliceLsbChange(Number(event.target.value))} /></label>}<label>LSB for B<input min="0" type="number" value={props.sliceLsbB} onChange={(event) => props.onSliceLsbBChange(Number(event.target.value))} /></label><label>Width (0=full)<input min="0" type="number" value={props.sliceWidth} onChange={(event) => props.onSliceWidthChange(Number(event.target.value))} /></label></div>
          </>}
        </details>
        {from && to && <output aria-label="Connection mapping" aria-live="polite">{from} → {to} · {typeof width === "number" ? `${width} ${width === 1 ? "bit" : "bits"}` : "whole ports"}</output>}
        {selectionIssue && <p role="status" aria-label="Connection guidance">{selectionIssue}</p>}
        {props.connectionError && !selectionIssue && <p role="alert">{props.connectionError}</p>}
        <div className="circuit-dialog__actions"><button type="button" onClick={props.onClose}>Cancel</button><button className="primary" disabled={(!existing && !props.endpointA) || !props.endpointB || (existing && !net) || !!selectionIssue} type="submit">{existing ? "Add endpoint" : "Connect"}</button></div>
      </form>
    </CircuitModal>;
  }

  if (props.dialog === "new-component") {
    return <CircuitModal onClose={props.onClose} title="Add new component">
      <NewLocalComponentDialog onClose={props.onClose} onCreate={props.onCreateComponent} />
    </CircuitModal>;
  }

  if (props.dialog === "catalog" || props.dialog === "place-instance") {
    const placing = props.dialog === "place-instance";
    const components = props.document?.components ?? [];
    const selected = components.find(component => component.id === selectedComponentId) ?? components[0];
    const name = instanceName.trim();
    const nameError = name && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
      ? "Use letters, digits, and underscores. Start with a letter or underscore."
      : name && props.document?.design.instances.some(instance => instance.id === name || instance.label === name)
        ? "An instance with this name already exists." : "";
    return <CircuitModal onClose={props.onClose} title={placing ? "Place Instance" : "Component catalog"}>
      <form className="circuit-dialog__form catalog-dialog" onSubmit={event => {
        event.preventDefault();
        if (placing && props.editable && selected && !nameError && props.onPlaceInstance(selected.id, name)) props.onClose();
      }}>
        {selected ? <>
          <label>Component<select autoFocus data-initial-focus value={selected.id} onChange={event => setSelectedComponentId(event.target.value)}>
            {components.map(component => <option key={component.id} value={component.id}>{component.label}</option>)}
          </select></label>
          <section aria-label="Component ports">
            <h3>Ports</h3>
            {selected.terminals.length ? <ul className="catalog-ports">
              {selected.terminals.map(port => <li key={port.id}>
                <strong>{port.label}</strong><span>{portDirectionLabel[port.direction]}</span>
                <span>{typeof port.width === "number" ? `${port.width} ${port.width === 1 ? "bit" : "bits"}` : port.width}</span>
              </li>)}
            </ul> : <p>This Component has no ports.</p>}
          </section>
          <CatalogProvenance
            component={selected}
            mode="detail"
            documentId={props.document?.document_id}
            catalogAdapter={props.catalogAdapter}
            catalogUiUrl={props.catalogUiUrl}
          />
          {!placing && selected.origin === "local" && props.onChangeComponentLock && <button type="button"
            onClick={() => props.onChangeComponentLock?.(selected.id, selected.editable)}>
            {selected.editable ? "Lock Component definition" : "Unlock Component definition"}
          </button>}
          <details key={selected.id}>
            <summary>Technical details</summary>
            <p>{selected.parameters.length} parameters · {selected.origin}</p>
            <code>{selected.id}</code>
            {!placing && selected.editable && props.onRenameComponent && props.canRenameComponent?.(selected.id) && <button type="button" onClick={() => {
              const newName = window.prompt("Component name", selected.label);
              if (newName?.trim()) props.onRenameComponent?.(selected.id, newName);
            }}>Rename</button>}
          </details>
          {placing && <details key={`instance-${selected.id}`}>
            <summary>Instance options</summary>
            <label>Instance name (optional)<input value={instanceName} maxLength={200} placeholder="Automatic name"
              onChange={event => setInstanceName(event.target.value)} aria-invalid={!!nameError}
              aria-describedby={nameError ? "catalog-name-error" : undefined} /></label>
            {nameError && <p id="catalog-name-error" role="alert">{nameError}</p>}
          </details>}
        </> : <p>No Components are available.</p>}
        <div className="circuit-dialog__actions">
          {props.canImportFromSpecCatalog && props.onOpenSpecCatalogImport && (
            <button
              type="button"
              onClick={() => {
                props.onOpenSpecCatalogImport?.();
              }}
            >
              Import from Spec Catalog…
            </button>
          )}
          {placing && <>
            <button type="button" onClick={props.onClose}>Cancel</button>
            <button className="primary" type="submit" disabled={!props.editable || !selected || !!nameError}>Place Instance</button>
          </>}
        </div>
      </form>
    </CircuitModal>;
  }

  if (props.dialog === "proposals") {
    return <CircuitModal onClose={props.onClose} title="Review proposals">
      <div className="proposal-dialog">{props.proposals.map((proposal) => <article className="proposal-card" key={proposal.proposal_id}>
        <b>{proposal.title}</b><p>{proposal.summary}</p><small>{proposal.diff.added.length} added · {proposal.diff.changed.length} changed · {proposal.diff.removed.length} removed</small>
        {proposal.proposal_id === props.stagedProposalId && <p role="status">In the current draft</p>}
        {proposal.status === "stale" && <p role="status">The Circuit changed. Request an updated proposal.</p>}
        <div className="circuit-dialog__actions">
          <button onClick={() => props.onDecideProposal(proposal.proposal_id, "reject")} type="button">Reject</button>
          {!props.stagedProposalId && proposal.status === "pending" &&
            <button className="primary" onClick={() => props.onDecideProposal(proposal.proposal_id, "accept")} type="button">
              {proposal.stage_on_delivery && proposal.batch ? "Stage proposal" : "Accept"}
            </button>}
        </div>
      </article>)}{!props.proposals.length && <p className="empty-copy">No proposals are waiting for review.</p>}</div>
    </CircuitModal>;
  }

  if (props.dialog === "clock-settings") {
    const signalOptions = [
      ...(props.document?.design.boundary_terminals.map((item) => ({ value: `boundary:${item.id}`, label: `Boundary: ${item.label}` })) ?? []),
      ...(props.document?.design.nets.map((item) => ({ value: `net:${item.id}`, label: `Net: ${item.label || item.id}` })) ?? []),
    ];
    const additional = props.timing.clock_domains.filter((domain) => domain.id !== DEFAULT_CLOCK_DOMAIN_ID);
    return <CircuitModal onClose={props.onClose} title="Clock settings">
      <form className="circuit-dialog__form" onSubmit={(event) => {
        event.preventDefault();
        const [kind, id] = clockSignal.split(":", 2);
        props.onSetClockDomain({ id: DEFAULT_CLOCK_DOMAIN_ID, label: clockLabel.trim() || "clk", ...(id ? { signal: { kind: kind as "boundary" | "net", id } } : {}) });
        props.onClose();
      }}>
        <p>All components use this clock automatically. Every cycle edge adds one cycle.</p>
        <label>Clock name<input autoFocus value={clockLabel} onChange={(event) => setClockLabel(event.target.value)} /></label>
        <label>Optional clock signal<select value={clockSignal} onChange={(event) => setClockSignal(event.target.value)}><option value="">Not bound</option>{signalOptions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <details><summary>Multiple clock domains</summary>
          <p>Use additional domains only for CDC identification. Cycle edges remain global.</p>
          <div className="clock-domain-list">{additional.map((domain) => <div key={domain.id}><span>{domain.label}</span><button className="danger" onClick={() => props.onRemoveClockDomain(domain.id)} type="button">Remove</button></div>)}</div>
          <div className="slice-row"><label>New domain<input value={newDomainLabel} onChange={(event) => setNewDomainLabel(event.target.value)} /></label><button disabled={!newDomainLabel.trim()} onClick={() => { props.onSetClockDomain({ id: `clock_${newDomainLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "domain"}`, label: newDomainLabel.trim() }); setNewDomainLabel(""); }} type="button">Add</button></div>
          {props.selectedTimingSubject && additional.length > 0 && <label>Selected object domain<select value={props.timing.subject_domain_overrides[props.selectedTimingSubject] ?? DEFAULT_CLOCK_DOMAIN_ID} onChange={(event) => props.onAssignClockDomain(props.selectedTimingSubject!, event.target.value)}>{props.timing.clock_domains.map((domain) => <option key={domain.id} value={domain.id}>{domain.label}</option>)}</select></label>}
        </details>
        <div className="circuit-dialog__actions"><button type="button" onClick={props.onClose}>Cancel</button><button className="primary" type="submit">Apply</button></div>
      </form>
    </CircuitModal>;
  }

  if (props.dialog === "cycle-edge" && props.selectedCycleEdge) {
    return <CircuitModal onClose={props.onClose} title="Edit cycle edge">
      <form className="circuit-dialog__form" onSubmit={(event) => {
        event.preventDefault();
        props.onUpdateCycleEdge({ ...props.selectedCycleEdge!, x: edgeX, ...(edgeLabel.trim() ? { label: edgeLabel.trim() } : { label: undefined }), ...(stageLabel.trim() ? { next_stage_label: stageLabel.trim() } : { next_stage_label: undefined }) });
        props.onClose();
      }}>
        <label>Edge label<input autoFocus placeholder="Automatic" value={edgeLabel} onChange={(event) => setEdgeLabel(event.target.value)} /></label>
        <label>Following stage label<input placeholder="Automatic" value={stageLabel} onChange={(event) => setStageLabel(event.target.value)} /></label>
        <label>X position<input step={props.document?.layout.grid_size ?? 20} type="number" value={edgeX} onChange={(event) => setEdgeX(Number(event.target.value))} /></label>
        <div className="circuit-dialog__actions"><button type="button" onClick={props.onClose}>Cancel</button><button className="primary" type="submit">Apply</button></div>
      </form>
    </CircuitModal>;
  }

  if (props.dialog === "getting-started") {
    return <CircuitModal onClose={props.onClose} title="Getting started">
      <div className="circuit-dialog__copy"><p>Use <strong>File → New Circuit</strong> or <strong>File → Open Circuit</strong>, then choose <strong>Edit → Begin Editing</strong> before changing the design.</p><p>Add new components from the Components menu, connect free terminals directly or through Connect, and use Route for automatic and manual routing.</p><p>Save commits the private draft and downloads the canonical circuit file.</p></div>
    </CircuitModal>;
  }

  return <CircuitModal onClose={props.onClose} title="About Circuit Designer">
    <div className="circuit-dialog__copy"><p><strong>Circuit Designer</strong></p><p>A deterministic direct-manipulation editor for portable circuit documents.</p><p>Documents use host-provided service sessions; the host also controls files, preferences, source synchronization, and optional tools.</p></div>
  </CircuitModal>;
}
