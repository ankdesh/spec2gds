import { useState } from "react";
import { applyOperations, circuitTerminalLabel, type CircuitDocument, type CircuitOperation, type NamedWireRange } from "@spec2gds/circuit-core";
import { CircuitAnchoredPopover } from "./CircuitAnchoredPopover";

export function CircuitSplitPortPopover({ document, portKey, width, anchor, typeId, sourceBound, conversionIssue, onClose, onApply }: {
  document: CircuitDocument;
  portKey: string;
  width: number;
  anchor: HTMLElement;
  typeId: string;
  sourceBound: boolean;
  conversionIssue?: string;
  onClose: (restoreFocus: boolean) => void;
  onApply: (operation: CircuitOperation) => string | undefined;
}) {
  const saved = document.layout.named_wire_ranges?.[portKey];
  const lowerWidth = Math.floor(width / 2);
  const [rows, setRows] = useState(saved?.length ? saved : [
    { name: "part_1", lsb: lowerWidth, width: width - lowerWidth },
    { name: "part_2", lsb: 0, width: lowerWidth },
  ]);
  const [mode, setMode] = useState<"ranges" | "structured">("ranges");
  const [applyError, setApplyError] = useState<string>();
  const [first, second, ...remaining] = rows;
  const operation: CircuitOperation | undefined = mode === "ranges" ? {
    type: "set_named_wire_ranges", operation_id: "port_ranges_preview", terminal_key: portKey, ranges: rows,
  } : first && second ? {
    type: "convert_boundary_port", operation_id: "port_convert_preview", terminal_id: portKey.slice("boundary:".length),
    type_id: typeId, ranges: [first, second, ...remaining],
  } : undefined;
  const preview = operation && applyOperations(document, [operation]);
  const issue = mode === "structured" && conversionIssue ? conversionIssue : !operation ? "Add at least two members."
    : preview?.diagnostics.find(item => item.severity === "error")?.message;
  const affected = document.design.nets.filter(net => preview?.diff.connections_changed.includes(net.id));
  const update = (index: number, fields: Partial<NamedWireRange>) => {
    setApplyError(undefined);
    setRows(current => current.map((row, position) => position === index ? { ...row, ...fields } : row));
  };

  return <CircuitAnchoredPopover title="Split port" anchor={anchor} onClose={onClose}>
    <form className="circuit-dialog__form circuit-port-editor-form" noValidate onSubmit={event => {
      event.preventDefault();
      if (issue || !preview?.candidate || !operation) return;
      const failure = onApply(operation);
      if (failure) setApplyError(failure);
      else onClose(true);
    }}>
      <p>{circuitTerminalLabel(document, portKey)} · {width} bits</p>
      <label>Split option<select autoFocus value={mode} onChange={event => {
        setApplyError(undefined); setMode(event.target.value as typeof mode);
      }}>
        <option value="ranges">Name wire ranges</option>
        <option value="structured" disabled={Boolean(conversionIssue)}>Convert to structured port</option>
      </select></label>
      {conversionIssue && <p>{conversionIssue}</p>}
      {mode === "structured" && <p>Convert {sourceBound ? "the Spec interface" : "this port"} to packed type {typeId}. Members must cover all {width} bits.</p>}
      {rows.map((row, index) => <fieldset key={index} className="circuit-bus-rows">
        <legend>Range {index + 1}</legend>
        <label>Range ID<input value={row.name} onChange={event => update(index, { name: event.target.value })} /></label>
        <div className="circuit-split-fields">
          <label>Start bit<input type="number" min="0" value={Number.isFinite(row.lsb) ? row.lsb : ""}
            onChange={event => update(index, { lsb: event.target.valueAsNumber })} /></label>
          <label>Width<input type="number" min="1" value={Number.isFinite(row.width) ? row.width : ""}
            onChange={event => update(index, { width: event.target.valueAsNumber })} /></label>
        </div>
        <button type="button" onClick={() => {
          setApplyError(undefined); setRows(current => current.filter((_, position) => position !== index));
        }}>Remove range</button>
      </fieldset>)}
      <button type="button" onClick={() => {
        setApplyError(undefined); setRows(current => [...current, { name: "", lsb: 0, width: 1 }]);
      }}>Add range</button>
      {!issue && rows.length > 0 && <ul aria-label="Bit ranges">{rows.map(row =>
        <li key={row.name}>{row.name} [{row.width === 1 ? row.lsb : `${row.lsb + row.width - 1}:${row.lsb}`}]</li>)}</ul>}
      {affected.length > 0 && <p>Connections to update: {affected.map(net => net.label).join(", ")}.</p>}
      {(issue || applyError) && <p role="alert">{applyError ?? issue}</p>}
      <div className="circuit-dialog__actions">
        <button type="button" onClick={() => onClose(true)}>Cancel</button>
        <button className="primary" type="submit" disabled={Boolean(issue) || !preview?.candidate}>Apply</button>
      </div>
    </form>
  </CircuitAnchoredPopover>;
}
