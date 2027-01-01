import { useState } from "react";
import { circuitTerminalLabel, endpointTerminalKey, type CircuitDocument, type CircuitTerminalView } from "@spec2gds/circuit-core";
import { CircuitAnchoredPopover } from "./CircuitAnchoredPopover";
import { connectionIssue, connectionSelectionLabel } from "./connection-input";

export interface WireRangeRequest {
  from: string;
  to: string;
  width: number;
  destinationWidth: number;
  anchor: HTMLElement;
}

export function CircuitWireRangePopover({ request, document, ports, onClose, onApply }: {
  request: WireRangeRequest;
  document: CircuitDocument;
  ports: CircuitTerminalView[];
  onClose: (restoreFocus: boolean) => void;
  onApply: (offset: number) => boolean;
}) {
  const { from, to, width, destinationWidth, anchor } = request;
  const [start, setStart] = useState("");
  const maximum = destinationWidth - width;
  const target = circuitTerminalLabel(document, to);
  const source = circuitTerminalLabel(document, from);
  const namedRanges = document.layout.named_wire_ranges?.[to]?.filter(range => range.width === width && range.lsb <= maximum) ?? [];
  const occupied = document.design.nets.flatMap(net => net.endpoints.filter(endpoint => endpointTerminalKey(endpoint) === to)
    .map(endpoint => ({ id: net.id, label: net.label, ...(endpoint.slice ?? { lsb: 0, width: destinationWidth }) })))
    .sort((a, b) => a.lsb - b.lsb);
  let usedThrough = 0;
  const availableGap = occupied.some(range => {
    if (range.lsb - usedThrough >= width) return true;
    usedThrough = Math.max(usedThrough, range.lsb + range.width);
    return false;
  }) || destinationWidth - usedThrough >= width;
  const offset = Number(start);
  const validOffset = start !== "" && Number.isSafeInteger(offset) && offset >= 0 && offset <= maximum;
  const issue = !availableGap ? `There is no free ${width}-bit range on this port.`
    : start === "" ? `Choose a start bit from 0 to ${maximum}.`
    : !validOffset ? `Enter a whole number from 0 to ${maximum}.`
    : occupied.some(range => range.lsb < offset + width && offset < range.lsb + range.width)
      ? "The selected bits overlap an existing connection. Choose a free range."
      : connectionIssue(document, ports, from, to, 0, offset, width);

  return <CircuitAnchoredPopover title="Connect port range" anchor={anchor} onClose={onClose}>
    <form className="circuit-dialog__form circuit-port-editor-form" noValidate onSubmit={event => {
      event.preventDefault();
      if (validOffset && !issue && onApply(offset)) onClose(true);
    }}>
      <p>{source} connects to {width} bits of {target}.</p>
      {namedRanges.length > 0 && <label>Named destination range<select value="" onChange={event => {
        if (event.target.value !== "") setStart(event.target.value);
      }}><option value="">Choose a named range</option>{namedRanges.map(range =>
        <option key={range.name} value={range.lsb}>{connectionSelectionLabel(range.name, undefined, range.lsb, range.width)}</option>)}</select></label>}
      <label>Destination start bit<input autoFocus type="number" min="0" max={maximum} value={start}
        onChange={event => setStart(event.target.value)} /></label>
      {occupied.length > 0 && <ul aria-label="Existing destination connections">
        {occupied.map(range => <li key={`${range.id}:${range.lsb}`}>
          {connectionSelectionLabel(target, undefined, range.lsb, range.width)} · {range.label}
        </li>)}
      </ul>}
      {validOffset && <p aria-label="Connection preview">
        {connectionSelectionLabel(target, undefined, offset, width)} ← {connectionSelectionLabel(source, undefined, 0, width)}
      </p>}
      {issue && <p role={start !== "" || !availableGap ? "alert" : "status"}>{issue}</p>}
      <div className="circuit-dialog__actions">
        <button type="button" onClick={() => onClose(true)}>Cancel</button>
        <button className="primary" type="submit" disabled={!validOffset || Boolean(issue)}>Apply</button>
      </div>
    </form>
  </CircuitAnchoredPopover>;
}
