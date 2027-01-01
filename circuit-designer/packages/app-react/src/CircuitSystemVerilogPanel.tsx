import { useEffect, useMemo, useRef, useState } from "react";
import { SystemVerilogCodeEditor, type SystemVerilogColorScheme } from "@spec2gds/systemverilog-editor-react";
import type {
  CircuitDocument,
  ComponentDefinition,
  EditLease,
  InstanceImplementation,
  ParameterDefinition,
  SystemVerilogSave,
} from "@spec2gds/circuit-core";
import type { SectionDiagnostic } from "@spec2gds/document-core";
import type { ComponentVerifyResult } from "./adapters";

const SV_PANEL_WIDTH_KEY = "spec2gds:cd:sv-panel-width";
const SV_PANEL_MIN_WIDTH = 340;
const SV_PANEL_MAX_WIDTH = 820;
const SV_PANEL_DEFAULT_WIDTH = 480;

export interface SystemVerilogPanelState {
  target: InstanceImplementation;
  /** Present when opened from an Instance inside a parent Design; omitted when opened on the Component itself. */
  instanceId?: string;
  /** When true, the Component is already the open root document rather than a child of a parent Design. */
  selfBound?: boolean;
  /** Set after confirming deletion of an existing internal Design or FSM on Save to Spec. */
  pendingReplaceExisting?: "internal_design" | "fsm";
  content: string;
  edit?: { documentId: string; lease: EditLease };
  pending?: SystemVerilogSave;
  error?: string;
  blocked?: boolean;
}

function clampWidth(value: number): number {
  return Math.round(Math.min(SV_PANEL_MAX_WIDTH, Math.max(SV_PANEL_MIN_WIDTH, value)));
}

function readStoredPanelWidth(): number {
  try {
    const raw = window.localStorage.getItem(SV_PANEL_WIDTH_KEY);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? clampWidth(parsed) : SV_PANEL_DEFAULT_WIDTH;
  } catch {
    return SV_PANEL_DEFAULT_WIDTH;
  }
}

function formatParameterValue(param: ParameterDefinition): string {
  if ("value" in param && param.value !== undefined) return String(param.value);
  return "";
}

function formatModuleSignature(
  component: ComponentDefinition | undefined,
  fallbackName: string,
  structTypes: CircuitDocument["struct_types"],
): string {
  const safeName = (component?.id ?? fallbackName).replace(/[^A-Za-z0-9_]/g, "_") || "component";
  const params = component?.parameters ?? [];
  const terminals = (component?.terminals ?? []).filter(terminal => !terminal.member_of);
  const paramLines = params.map((param, idx) => {
    const val = formatParameterValue(param);
    const comma = idx < params.length - 1 ? "," : "";
    return `  parameter ${param.id}${val ? ` = ${val}` : ""}${comma}`;
  });
  const portLines = terminals.map((terminal, idx) => {
    const dir = terminal.direction === "input" ? "input " : terminal.direction === "output" ? "output" : "inout ";
    const structType = terminal.struct_type ? structTypes?.[terminal.struct_type]?.name ?? terminal.struct_type : undefined;
    const widthSpec = structType
      ? `${structType} `
      : typeof terminal.width === "string"
        ? `${terminal.width} `
        : terminal.width > 1
          ? `[${terminal.width - 1}:0] `
          : "logic ";
    const comma = idx < terminals.length - 1 ? "," : "";
    return `  ${dir} ${widthSpec}${terminal.label}${comma}`;
  });
  const parts: string[] = [];
  if (paramLines.length) {
    parts.push(`module ${safeName} #(\n${paramLines.join("\n")}\n) (`);
  } else {
    parts.push(`module ${safeName} (`);
  }
  if (portLines.length) {
    parts.push(portLines.join("\n"));
  } else {
    parts.push("  // No ports declared");
  }
  parts.push(");");
  parts.push("  // ← Your module body below");
  parts.push("endmodule");
  return parts.join("\n");
}

function toEditorDiagnostics(result: ComponentVerifyResult | undefined): SectionDiagnostic[] {
  if (!result) return [];
  const sectionDiags = (result.section_validation ?? []).flatMap(item => item.diagnostics);
  const combined = sectionDiags.length ? sectionDiags : result.diagnostics;
  return combined.map(item => ({
    code: item.code,
    message: item.message,
    line: item.line ?? null,
    column: item.column ?? null,
    blocking: Boolean(item.blocking),
    source_kind: item.source_kind === "section" || item.source_kind === "generated" ? item.source_kind : null,
  }));
}

export function CircuitSystemVerilogPanel({
  state,
  busy,
  parentRefreshNeeded,
  colorScheme,
  component,
  structTypes,
  onChange,
  onBegin,
  onSave,
  matchesSaveShortcut,
  onCancel,
  onClose,
  onInterface,
  onRefresh,
  onVerify,
  onWidthChange,
}: {
  state: SystemVerilogPanelState;
  busy: boolean;
  parentRefreshNeeded: boolean;
  colorScheme: SystemVerilogColorScheme;
  component?: ComponentDefinition;
  structTypes?: CircuitDocument["struct_types"];
  onChange(content: string): void;
  onBegin(): void;
  onSave(): void;
  matchesSaveShortcut?(event: KeyboardEvent): boolean;
  onCancel(): void;
  onClose(): void;
  onInterface?: () => void;
  onRefresh(): void;
  onVerify?: () => Promise<ComponentVerifyResult>;
  onWidthChange?: (width: number) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ComponentVerifyResult>();
  const [verifyError, setVerifyError] = useState("");
  const [focusLocation, setFocusLocation] = useState<{ line: number; column?: number; nonce: number }>();
  const [panelWidth, setPanelWidth] = useState<number>(readStoredPanelWidth);
  const dragStartRef = useRef<{ pointerX: number; width: number }>();

  const isDirty = Boolean(
    state.edit && (state.pending || state.pendingReplaceExisting || state.content !== (state.target.section?.content ?? "")),
  );
  const diagnostics = useMemo(() => toEditorDiagnostics(verifyResult), [verifyResult]);
  const errorCount = diagnostics.filter(item => item.blocking).length;
  const warningCount = diagnostics.filter(item => !item.blocking).length;
  const signature = useMemo(
    () => formatModuleSignature(component, state.target.component_name, structTypes),
    [component, state.target.component_name, structTypes],
  );

  useEffect(() => {
    onWidthChange?.(panelWidth);
    try {
      window.localStorage.setItem(SV_PANEL_WIDTH_KEY, String(panelWidth));
    } catch { /* Ignore storage quota errors. */ }
  }, [panelWidth, onWidthChange]);

  useEffect(() => {
    setVerifyResult(undefined);
    setVerifyError("");
  }, [state.target.component_id, state.target.source_revision_hash]);

  useEffect(() => {
    heading.current?.focus();
  }, [state.target.component_id, Boolean(state.edit)]);

  async function runVerify() {
    if (!onVerify || verifyBusy || isDirty || state.target.kind !== "systemverilog") return;
    setVerifyBusy(true);
    setVerifyError("");
    try {
      const result = await onVerify();
      setVerifyResult(result);
    } catch (reason) {
      setVerifyError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setVerifyBusy(false);
    }
  }

  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { pointerX: event.clientX, width: panelWidth };
  }

  function moveResize(event: React.PointerEvent<HTMLDivElement>) {
    const start = dragStartRef.current;
    if (!start) return;
    setPanelWidth(clampWidth(start.width + (start.pointerX - event.clientX)));
  }

  function endResize(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragStartRef.current) return;
    dragStartRef.current = undefined;
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  const lintBadgeLabel = verifyBusy
    ? "Verifying…"
    : verifyResult
      ? errorCount > 0
        ? `${errorCount} error${errorCount === 1 ? "" : "s"}`
        : warningCount > 0
          ? `${warningCount} warning${warningCount === 1 ? "" : "s"}`
          : verifyResult.status === "passed" || verifyResult.status === "ok"
            ? "Verified"
            : verifyResult.status
      : undefined;
  const lintBadgeTone = errorCount > 0
    ? "danger"
    : warningCount > 0
      ? "warning"
      : verifyResult && (verifyResult.status === "passed" || verifyResult.status === "ok")
        ? "success"
        : "neutral";

  return <aside className="circuit-sv-panel" aria-labelledby="circuit-sv-title"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
        event.stopPropagation();
        onClose();
      }
    }}>
    <div
      className="circuit-sv-panel__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize SystemVerilog panel"
      aria-valuemin={SV_PANEL_MIN_WIDTH}
      aria-valuemax={SV_PANEL_MAX_WIDTH}
      aria-valuenow={panelWidth}
      tabIndex={0}
      onPointerDown={startResize}
      onPointerMove={moveResize}
      onPointerUp={endResize}
      onPointerCancel={endResize}
      onKeyDown={event => {
        if (event.key === "ArrowLeft") { event.preventDefault(); setPanelWidth(w => clampWidth(w + 20)); }
        if (event.key === "ArrowRight") { event.preventDefault(); setPanelWidth(w => clampWidth(w - 20)); }
      }}
    />
    <header className="circuit-sv-panel__header">
      <div className="circuit-sv-panel__title-group">
        <h2 id="circuit-sv-title" ref={heading} tabIndex={-1}>SystemVerilog · {state.target.component_name}</h2>
        <div className="circuit-sv-panel__badges">
          <span className={`sv-badge sv-badge--${state.edit ? "editing" : "neutral"}`}>
            {state.edit ? "Editing" : "Read-only"}
          </span>
          {isDirty && <span className="sv-badge sv-badge--warning">Unsaved changes</span>}
          {lintBadgeLabel && <span className={`sv-badge sv-badge--${lintBadgeTone}`}>{lintBadgeLabel}</span>}
        </div>
      </div>
      <button type="button" className="panel-collapse" onClick={onClose} disabled={busy} aria-label="Close SystemVerilog panel" title="Close SystemVerilog panel">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </header>
    <div className="circuit-sv-panel__body">
      <p className="circuit-sv-panel__note">Shared module body applied to every Instance of this Component.</p>
      <details className="circuit-sv-interface">
        <summary>Component interface (read-only signature)</summary>
        <pre className="circuit-sv-interface__code"><code>{signature}</code></pre>
      </details>
      <SystemVerilogCodeEditor
        key={state.target.component_id}
        className="circuit-sv-editor"
        value={state.content}
        onChange={onChange}
        colorScheme={colorScheme}
        diagnostics={diagnostics}
        readOnly={!state.edit || state.blocked || Boolean(state.pending)}
        onCursorChange={setCursor}
        focusLocation={focusLocation}
        matchesSaveShortcut={matchesSaveShortcut}
        onSaveShortcut={state.edit && !busy && !state.blocked && isDirty ? onSave : undefined}
      />
      <div className="circuit-sv-panel__statusbar" aria-live="polite">
        <span>Ln {cursor.line}, Col {cursor.column}</span>
        <span>Body only · no module / endmodule</span>
        <span>{isDirty ? "Modified" : state.target.kind === "systemverilog" ? "Saved" : "New"}</span>
      </div>
      {state.pendingReplaceExisting && <p className="circuit-sv-banner circuit-sv-banner--danger" role="status">
        Saving will permanently delete this Component&rsquo;s {state.pendingReplaceExisting === "internal_design" ? "internal circuit Design" : "FSM"}. Cancel to keep it.
      </p>}
      {state.error && <p className="save-error" role="alert">{state.error}</p>}
      {verifyError && <p className="save-error" role="alert">{verifyError}</p>}
      {state.blocked && <p className="circuit-sv-panel__note">Select and copy any draft text you want to keep before opening the latest source.</p>}
      {diagnostics.length > 0 && <ul className="circuit-sv-diagnostics" aria-label="SystemVerilog diagnostics">
        {diagnostics.map((item, index) => <li key={`${item.code}-${item.line ?? 0}-${index}`}
          className={`circuit-sv-diagnostic circuit-sv-diagnostic--${item.blocking ? "error" : "warning"}`}>
          <button type="button" onClick={() => {
            if (item.line) setFocusLocation({ line: item.line, column: item.column ?? 1, nonce: Date.now() });
          }}>
            <strong>{item.code}</strong>
            {item.line ? <span>L{item.line}{item.column ? `:${item.column}` : ""}</span> : null}
            <span>{item.message}</span>
          </button>
        </li>)}
      </ul>}
    </div>
    <footer className="circuit-sv-panel__actions">
      {state.edit ? <>
        <button type="button" className="primary" onClick={onSave} disabled={busy || state.blocked || !isDirty}>Save to Spec</button>
        <button type="button" onClick={onCancel} disabled={busy}>Cancel changes</button>
      </> : <>
        {state.target.can_edit && <button type="button" className="primary" onClick={onBegin} disabled={busy || parentRefreshNeeded}>
          {state.target.kind === "unimplemented" ? "Add SystemVerilog section" : state.target.kind === "systemverilog" ? "Begin editing" : "Replace with SystemVerilog section…"}
        </button>}
        {onVerify && state.target.kind === "systemverilog" && <button type="button"
          onClick={() => void runVerify()}
          disabled={busy || verifyBusy || parentRefreshNeeded}
          title="Run Verilator lint on the saved SystemVerilog section">
          {verifyBusy ? "Verifying…" : "Verify"}
        </button>}
        {onInterface && <button type="button" onClick={onInterface} disabled={busy || parentRefreshNeeded}>View Component interface</button>}
      </>}
      {state.edit && onVerify && state.target.kind === "systemverilog" && <button type="button"
        onClick={() => void runVerify()}
        disabled={true}
        title="Save to Spec before verifying">
        Verify
      </button>}
      {(parentRefreshNeeded || state.blocked) && <button type="button" onClick={onRefresh} disabled={busy}>Open latest source</button>}
    </footer>
  </aside>;
}
