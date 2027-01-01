import { useState } from "react";
import { busPortWidth, circuitTerminalLabel, endpointTerminalKey, planBusConnection, type BusConnection, type CircuitDocument, type CircuitTerminalView, type NetEndpoint } from "@spec2gds/circuit-core";
import { CircuitModal } from "./CircuitDialogs";
import { connectionEndpoint, connectionErrorMessage, connectionSelectionLabel } from "./connection-input";

export type BusConnectionKind = BusConnection["kind"];
const labels = { concatenate: "Concatenate", replicate: "Replicate", split: "Split" };

export function CircuitBusDialog({ kind, document, ports, initialPort, onClose, onApply }: {
  kind: BusConnectionKind;
  document: CircuitDocument;
  ports: CircuitTerminalView[];
  initialPort?: string;
  onClose: () => void;
  onApply: (request: BusConnection) => string | undefined;
}) {
  const wires = ports.filter(port => busPortWidth(port.width, port.wire_range) && !port.struct_type && !port.member_of
    && (port.kind === "port" || port.kind === "boundary_port"));
  const sources = wires.filter(port => port.direction === (port.node_id ? "out" : "in"));
  const destinations = wires.filter(port => port.direction === (port.node_id ? "in" : "out"));
  const startsAtSource = sources.some(port => port.id === initialPort);
  const startsAtDestination = destinations.some(port => port.id === initialPort);
  const [source, setSource] = useState(startsAtSource ? initialPort! : "");
  const [target, setTarget] = useState(startsAtDestination ? initialPort! : "");
  const startsInList = kind === "concatenate" ? startsAtSource : kind === "split" && startsAtDestination;
  const [rows, setRows] = useState([{ port: startsInList ? initialPort! : "", offset: "" }, { port: "", offset: "" }]);
  const [offset, setOffset] = useState("0");
  const [width, setWidth] = useState("");
  const [copies, setCopies] = useState("2");
  const [applyError, setApplyError] = useState<string>();
  const widthOf = (id: string) => busPortWidth(wires.find(port => port.id === id)?.width) ?? 0;
  const whole = (id: string) => connectionEndpoint(id, 0, 0);
  const rowWidths = rows.map(row => widthOf(row.port));
  const totalWidth = rowWidths.reduce((total, bits) => total + bits, 0);
  let nextOffset = totalWidth;
  const offsets = rowWidths.map(bits => (nextOffset -= bits));
  const sourceWidth = width === "" ? widthOf(source) - Number(offset) : Number(width);
  const validSlice = Number.isSafeInteger(Number(offset)) && Number(offset) >= 0
    && Number.isSafeInteger(sourceWidth) && sourceWidth > 0 && Number(offset) + sourceWidth <= widthOf(source);
  const validCopies = Number.isSafeInteger(Number(copies)) && Number(copies) > 0;
  const requiredWidth = kind === "replicate" ? sourceWidth * Number(copies) : totalWidth;
  const label = (endpoint: NetEndpoint) => {
    const port = wires.find(item => item.id === endpointTerminalKey(endpoint));
    return connectionSelectionLabel(port ? circuitTerminalLabel(document, port.id) : endpointTerminalKey(endpoint), undefined,
      endpoint.slice?.lsb ?? 0, endpoint.slice?.width ?? (port && widthOf(port.id) > 1 ? widthOf(port.id) : 0));
  };

  let request: BusConnection | undefined;
  let preview: ReturnType<typeof planBusConnection> | undefined;
  let error: string | undefined;
  const missing = kind !== "concatenate" && !source ? "Choose a source port."
    : kind !== "concatenate" && !validSlice ? "Select a source range that fits the port."
    : kind === "replicate" && !validCopies ? "Enter a positive whole number of copies."
    : kind !== "replicate" && rows.some(row => !row.port) ? `Choose all ${kind === "split" ? "destination" : "source"} ports.`
    : kind !== "split" && !target ? "Choose a destination port." : undefined;
  if (!missing) {
    try {
      if (kind === "concatenate") {
        request = { kind, sources: rows.map(row => whole(row.port)), target: whole(target),
          destinationOffsets: rows.map((row, index) => row.offset === "" ? offsets[index] : Number(row.offset)) };
      } else {
        const sourceEndpoint = connectionEndpoint(source, Number(offset), sourceWidth, widthOf(source));
        request = kind === "split" ? { kind, source: sourceEndpoint, targets: rows.map(row => whole(row.port)) }
          : { kind, source: sourceEndpoint, copies: Number(copies), target: whole(target) };
      }
      preview = planBusConnection(document, request, "bus_preview");
    } catch (cause) { error = connectionErrorMessage(document, cause); }
  }

  const portSelect = (name: string, value: string, options: CircuitTerminalView[], change: (id: string) => void) =>
    <label>{name}<select value={value} onChange={event => { setApplyError(undefined); change(event.target.value); }}>
      <option value="">Choose port</option>
      {options.map(port => <option key={port.id} value={port.id}>{circuitTerminalLabel(document, port.id)} ({widthOf(port.id)} bits)</option>)}
    </select></label>;
  const rowName = kind === "split" ? "Destination" : "Source";
  const rowPorts = kind === "split" ? destinations : sources;
  const compatibleDestinations = destinations.some(port => kind === "replicate"
    ? widthOf(port.id) === requiredWidth : widthOf(port.id) >= requiredWidth);

  return <CircuitModal title={labels[kind]} onClose={onClose}>
    <form className="circuit-dialog__form" onSubmit={event => {
      event.preventDefault();
      if (request && preview?.operations.length) {
        const result = onApply(request);
        if (result) setApplyError(result);
        else onClose();
      }
    }}>
      {kind !== "concatenate" && <>
        {portSelect("Source", source, sources, setSource)}
        <label>Source bit offset<input type="number" min="0" value={offset} onChange={event => { setApplyError(undefined); setOffset(event.target.value); }} /></label>
        <label>Source bit width<input type="number" min="1" placeholder={String(Math.max(0, widthOf(source) - Number(offset)))} value={width}
          onChange={event => { setApplyError(undefined); setWidth(event.target.value); }} /></label>
      </>}
      {kind === "replicate" && <label>Copies<input type="number" min="1" required value={copies}
        onChange={event => { setApplyError(undefined); setCopies(event.target.value); }} /></label>}
      {kind !== "replicate" && <fieldset className="circuit-bus-rows">
        <legend>{rowName}s, most significant first</legend>
        {kind === "split" && <p>Destinations take consecutive bits from the high end of the selected source range.</p>}
        {kind === "concatenate" && <p>Leave offsets blank to pack adjacent ranges from bit 0. Set an offset to move a source.</p>}
        {rows.map((row, index) => <div key={index} className="circuit-bus-row">
          {portSelect(`${rowName} ${index + 1}`, row.port, rowPorts, id => setRows(current => current.map((item, i) => i === index ? { ...item, port: id } : item)))}
          {kind === "concatenate" && <label>Destination offset {index + 1}<input type="number" min="0" value={row.offset}
            placeholder={String(offsets[index])} onChange={event => {
              const offset = event.target.value;
              setApplyError(undefined);
              setRows(current => current.map((item, i) => i === index ? { ...item, offset } : item));
            }} /></label>}
          <button type="button" disabled={index === 0} aria-label={`Move ${rowName.toLowerCase()} ${index + 1} up`} onClick={() => {
            setApplyError(undefined);
            setRows(current => {
              const reordered = [...current];
              [reordered[index - 1], reordered[index]] = [reordered[index], reordered[index - 1]];
              return reordered;
            });
          }}>Move up</button>
          <button type="button" disabled={rows.length <= 2} aria-label={`Remove ${rowName.toLowerCase()} ${index + 1}`}
            onClick={() => { setApplyError(undefined); setRows(current => current.filter((_, i) => i !== index)); }}>Remove</button>
        </div>)}
        <button type="button" onClick={() => { setApplyError(undefined); setRows(current => [...current, { port: "", offset: "" }]); }}>Add {rowName.toLowerCase()}</button>
      </fieldset>}
      {kind !== "split" && portSelect("Destination", target, destinations, setTarget)}
      {kind !== "split" && requiredWidth > 0 && <p>{kind === "replicate" ? "Required destination width" : "Minimum destination width"} is {requiredWidth} bits.
        {!compatibleDestinations && " No receiving port has a compatible width."}</p>}
      {missing && <p role="status">{missing}</p>}
      {(error || applyError) && <p role="alert">{error ?? applyError}</p>}
      {preview && <ul aria-label="Connection preview">{preview.mappings.map(({ source, target }, index) =>
        <li key={index}>{label(target)} ← {label(source)}</li>)}</ul>}
      {preview && !preview.operations.length && <p>These ranges are already connected.</p>}
      <div className="circuit-dialog__actions">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="submit" className="primary" disabled={!preview?.operations.length}>Apply</button>
      </div>
    </form>
  </CircuitModal>;
}
