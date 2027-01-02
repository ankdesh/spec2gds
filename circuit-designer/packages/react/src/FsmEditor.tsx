import { useCanvasWheel } from "./canvas-wheel";
import { CircuitFrame } from "./CircuitFrame";
import { canvasArrowOffset } from "./canvas-navigation";
import { circuitTerminalDisplayLabel, type CircuitWheelBindings } from "@spec2gds/circuit-core";
import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type MouseEvent } from "react";
import { Background, BaseEdge, Handle, Position, ReactFlow,
  type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import type { FsmDraftValue, FsmGuard, FsmInterface, FsmPoint, FsmTransition } from "@spec2gds/circuit-core";
import { drawFsmTransitions, fsmGeometry, fsmGrid, type FsmTransitionDrawing } from "@spec2gds/circuit-layout";
import type { CircuitCanvasContextMenuRequest, CircuitCanvasContextTarget, CircuitDesignerCanvasHandle } from "./index";

type Port = FsmInterface["ports"][number];
type StateNode = Node<{ name: string; reset: boolean; editable: boolean }>;
type TransitionEdge = Edge<{ drawing: FsmTransitionDrawing; label: string }>;

export type FsmSelection = { stateId: string; transitionId?: string };

function StateShape({ data }: NodeProps<StateNode>) {
  const name = data.name || "Unnamed state";
  return <div className={`fsm-state${data.reset ? " fsm-state--reset" : ""}`}>
    <Handle type="target" position={Position.Left} isConnectable={data.editable} aria-label={`Connect to ${name}`} />
    <strong title={name}>{name}</strong>
    {data.reset && <small>Reset state</small>}
    <Handle type="source" position={Position.Right} isConnectable={data.editable} aria-label={`Connect from ${name}`} />
  </div>;
}

function TransitionArrow({ id, data, selected }: EdgeProps<TransitionEdge>) {
  const marker = useId();
  if (!data) return null;
  const { path, label } = data.drawing;
  return <g className={`fsm-transition${selected ? " fsm-transition--selected" : ""}`}>
    <defs><marker id={marker} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
    </marker></defs>
    <BaseEdge id={id} path={path} style={{ stroke: "currentColor", strokeWidth: selected ? 2.5 : 1.5 }}
      markerEnd={`url(#${marker})`} label={data.label} labelX={label.x} labelY={label.y}
      labelStyle={{ fill: "var(--cd-text)", fontSize: 11, fontWeight: 600 }}
      labelBgStyle={{ fill: "var(--cd-surface)", stroke: "var(--cd-border)" }} labelShowBg />
  </g>;
}

const nodeTypes = { state: StateShape };
const edgeTypes = { transition: TransitionArrow };
const pointer = (...parts: (string | number)[]) => "/" + parts.map(part => String(part).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");

export const FsmEditor = forwardRef<CircuitDesignerCanvasHandle, {
  value: FsmDraftValue;
  componentName: string;
  ports: Port[];
  editable: boolean;
  canAddPort: boolean;
  onAddPort: () => void;
  panMouseButtons: Array<0 | 1 | 2>;
  panActivationKeyCode: string | string[] | null;
  onCanvasClick?: (event: MouseEvent) => void;
  onCanvasDoubleClick?: (event: MouseEvent) => void;
  onCanvasAuxClick?: (event: MouseEvent) => void;
  wheelBindings?: CircuitWheelBindings;
  selection?: FsmSelection;
  onSelect: (selection?: FsmSelection) => void;
  onMove: (id: string, point: FsmPoint) => void;
  onConnect: (source: string, target: string) => void;
  onContextMenu: (request: CircuitCanvasContextMenuRequest) => void;
}>(function FsmEditor({ value, componentName, ports, editable, canAddPort, onAddPort, wheelBindings, panMouseButtons,
  panActivationKeyCode, onCanvasClick, onCanvasDoubleClick, onCanvasAuxClick, selection, onSelect, onMove, onConnect, onContextMenu }, ref) {
  const [drag, setDrag] = useState<{ id: string; point: FsmPoint }>();
  const [flow, setFlow] = useState<ReactFlowInstance<StateNode, TransitionEdge>>();
  const hasFit = useRef(false);
  const canvasRef = useRef<HTMLElement>(null);
  const secondaryDrag = useRef<{ x: number; y: number; moved: boolean }>();
  useCanvasWheel(canvasRef, wheelBindings, () => flow?.getViewport(), next => {
    void flow?.setViewport(next);
  }, 0.08, 2.5);
  // Inspector field changes generally leave route geometry alone, even though
  // each draft edit creates a new graph value.
  const layoutKey = JSON.stringify({
    reset: value.graph.reset_state, points: value.points,
    states: Object.entries(value.graph.states).map(([id, state]) => [id, state.transitions.map(({ id, target }) => [id, target])]),
  });
  const { geometry, routes } = useMemo(() => {
    const geometry = fsmGeometry(value);
    return { geometry, routes: drawFsmTransitions(value.graph, geometry) };
  }, [layoutKey]);
  const nodes: StateNode[] = Object.entries(value.graph.states).map(([id, state]) => {
    const box = geometry[id];
    const size = { width: box.width, height: box.height };
    return {
      id, type: "state", position: drag?.id === id ? drag.point : { x: box.x, y: box.y },
      ...size, measured: size, style: size, ariaLabel: `State ${state.name || "Unnamed state"}`,
      selected: selection?.stateId === id && !selection.transitionId,
      data: { name: state.name, reset: value.graph.reset_state === id, editable },
    };
  });
  const edges: TransitionEdge[] = Object.entries(value.graph.states).flatMap(([source, state]) =>
    state.transitions.flatMap((edge, index) => routes.drawings[edge.id] ? [{
      id: edge.id, source, target: edge.target, type: "transition",
      ariaLabel: `Transition ${index + 1} from ${state.name} to ${value.graph.states[edge.target]?.name}`,
      selected: selection?.transitionId === edge.id,
      data: { drawing: routes.drawings[edge.id], label: edge.guard === null ? `${index + 1} · Else` : String(index + 1) },
    }] : []));
  const inputs = ports.filter(port => port.direction === "in");
  const outputs = ports.filter(port => port.direction === "out");
  const points = nodes.flatMap(node => {
    const box = geometry[node.id];
    return [node.position, { x: node.position.x + box.width, y: node.position.y + box.height }];
  })
    .concat(Object.values(routes.drawings).flatMap(drawing => drawing.extent));
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  const x = (points.length ? Math.min(...xs) : 80) - 220;
  const y = (points.length ? Math.min(...ys) : 80) - 140;
  const frame = { x, y, width: Math.max(640, Math.max(...xs) - x + 220),
    height: Math.max(360, Math.max(...ys) - y + 80, 140 + Math.max(inputs.length, outputs.length) * 40) };
  const fit = () => { void flow?.fitBounds(frame, { padding: 0.14 }); };
  useEffect(() => {
    if (!flow || hasFit.current) return;
    const frame = requestAnimationFrame(() => { hasFit.current = true; fit(); });
    return () => cancelAnimationFrame(frame);
  }, [flow]);

  useImperativeHandle(ref, () => ({
    fitView: fit,
    zoomIn: () => { void flow?.zoomIn(); },
    zoomOut: () => { void flow?.zoomOut(); },
    centerSelection: () => {
      if (!flow || !selection) return;
      const drawing = selection.transitionId && routes.drawings[selection.transitionId];
      const box = geometry[selection.stateId];
      const center = drawing ? drawing.label : box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (center) void flow.setCenter(center.x, center.y, { zoom: flow.getZoom() });
    },
    pan: (direction) => {
      if (!flow) return;
      const view = flow.getViewport();
      const offset = { left: [80, 0], right: [-80, 0], up: [0, 80], down: [0, -80] }[direction];
      void flow.setViewport({ ...view, x: view.x + offset[0], y: view.y + offset[1] });
    },
    cancelPendingConnection: () => undefined,
  }));

  function context(event: MouseEvent | globalThis.MouseEvent, target: CircuitCanvasContextTarget) {
    event.preventDefault();
    const dragged = secondaryDrag.current?.moved;
    secondaryDrag.current = undefined;
    if (dragged) return;
    const clientPoint = { x: event.clientX, y: event.clientY };
    onContextMenu({ target, clientPoint, flowPoint: flow?.screenToFlowPosition(clientPoint) ?? clientPoint,
      keyboard: false, focusTarget: event.currentTarget instanceof HTMLElement || event.currentTarget instanceof SVGElement
        ? event.currentTarget : undefined });
  }

  return <section className="canvas-surface fsm-canvas" aria-label="FSM editor" data-testid="fsm-canvas" tabIndex={0} ref={canvasRef}
    onClick={onCanvasClick} onDoubleClick={onCanvasDoubleClick} onAuxClick={onCanvasAuxClick}
    onPointerDownCapture={event => {
      if (event.button === 2) secondaryDrag.current = { x: event.clientX, y: event.clientY, moved: false };
    }}
    onPointerMoveCapture={event => {
      const start = secondaryDrag.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) start.moved = true;
    }}
    onPointerUpCapture={() => {
      const start = secondaryDrag.current;
      window.setTimeout(() => { if (secondaryDrag.current === start) secondaryDrag.current = undefined; }, 100);
    }}
    onKeyDownCapture={event => {
      const offset = canvasArrowOffset(event.key, fsmGrid, event.shiftKey);
      if (offset && editable && selection && !selection.transitionId) {
        const box = geometry[selection.stateId];
        if (box) {
          event.preventDefault(); event.stopPropagation();
          onMove(selection.stateId, { x: box.x + offset.x, y: box.y + offset.y });
          return;
        }
      }
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      event.preventDefault();
      const focusTarget = event.target instanceof HTMLElement || event.target instanceof SVGElement
        ? event.target : event.currentTarget;
      const box = focusTarget.getBoundingClientRect();
      const clientPoint = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const stateId = focusTarget.closest<HTMLElement>(".react-flow__node")?.dataset.id;
      const edgeId = focusTarget.closest<SVGElement>(".react-flow__edge")?.dataset.id;
      const edge = edgeId && edges.find(item => item.id === edgeId);
      const current = focusTarget.closest(".cd-design-frame__header") ? undefined : selection;
      const target: CircuitCanvasContextTarget = stateId ? { kind: "fsm-state", stateId }
        : edge ? { kind: "fsm-transition", stateId: edge.source, transitionId: edge.id }
          : current?.transitionId ? { kind: "fsm-transition", stateId: current.stateId, transitionId: current.transitionId }
            : current ? { kind: "fsm-state", stateId: current.stateId } : { kind: "canvas" };
      onContextMenu({ target, clientPoint, flowPoint: flow?.screenToFlowPosition(clientPoint) ?? clientPoint,
        keyboard: true, focusTarget });
    }}>
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onInit={setFlow}
      nodesDraggable={editable} nodesConnectable={editable} snapToGrid snapGrid={[fsmGrid, fsmGrid]}
      deleteKeyCode={null} minZoom={0.08} maxZoom={2.5} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} preventScrolling={false}
      panOnDrag={panMouseButtons.length ? panMouseButtons : false} panActivationKeyCode={panActivationKeyCode}
      onNodesChange={changes => {
        for (const change of changes) {
          if (change.type === "position" && change.position && change.dragging === undefined && editable) {
            onMove(change.id, change.position);
          }
          if (change.type === "select" && change.selected) onSelect({ stateId: change.id });
        }
      }}
      onEdgesChange={changes => {
        for (const change of changes) {
          if (change.type !== "select" || !change.selected) continue;
          const edge = edges.find(item => item.id === change.id);
          if (edge) onSelect({ stateId: edge.source, transitionId: edge.id });
        }
      }}
      onNodeDrag={(_, node) => setDrag({ id: node.id, point: node.position })}
      onNodeDragStop={(_, node) => { setDrag(undefined); onMove(node.id, node.position); }}
      onPaneClick={() => onSelect()}
      onNodeClick={(_, node) => onSelect({ stateId: node.id })}
      onEdgeClick={(_, edge) => onSelect({ stateId: edge.source, transitionId: edge.id })}
      onPaneContextMenu={event => context(event, { kind: "canvas" })}
      onNodeContextMenu={(event, node) => context(event, { kind: "fsm-state", stateId: node.id })}
      onEdgeContextMenu={(event, edge) => context(event, { kind: "fsm-transition", stateId: edge.source, transitionId: edge.id })}
      onConnect={({ source, target }) => { if (editable) onConnect(source, target); }}>
      <CircuitFrame geometry={frame} presentation={{ label: componentName, description: ports.length ? "FSM" : "FSM · No ports defined" }}
        canAddPort={canAddPort} disabledReason="Port editing is unavailable in this view." onAddPort={onAddPort}
        onContextMenu={event => { event.stopPropagation(); context(event, { kind: "canvas" }); }}>
        {([inputs, outputs] as const).map((side, index) => side.map((port, i) => {
          const label = circuitTerminalDisplayLabel({ label: port.id, width: port.width });
          return <span key={port.id} className={`fsm-frame-port fsm-frame-port--${index === 0 ? "input" : "output"}`}
            style={{ top: 100 + i * 40 }} title={label}>{label}</span>;
        }))}
      </CircuitFrame>
      <Background gap={20} size={1} color="var(--cd-grid)" />
    </ReactFlow>
    {!nodes.length && <p className="fsm-layout-feedback">Select Add state to start the FSM.</p>}
    {!!routes.failures.length && <div className="fsm-layout-feedback" role="status">
      {Object.entries(value.graph.states).flatMap(([source, state]) => state.transitions.map((edge, index) =>
        routes.failures.includes(edge.id) && <div key={edge.id}>
          <button type="button" onClick={() => onSelect({ stateId: source, transitionId: edge.id })}>
            Transition {index + 1} from {state.name} to {value.graph.states[edge.target]?.name}
          </button> could not be routed. Move a state or select Arrange.
        </div>))}
    </div>}
  </section>;
});

const operators = ["==", "!=", "<", "<=", ">", ">="] as const;

function PortSelect({ label, value, ports, onChange, field }: {
  label: string; field: string; value: string; ports: Port[]; onChange: (id: string) => void;
}) {
  return <label>{label}<select data-fsm-field={field} value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Select port</option>
    {value && !ports.some(port => port.id === value) && <option value={value}>{value} (unavailable)</option>}
    {ports.map(port => <option key={port.id} value={port.id}>{port.id} ({port.width} bit)</option>)}
  </select></label>;
}

function GuardFields({ guard, inputs, onChange, field }: {
  guard: FsmGuard; field: (string | number)[]; inputs: Port[]; onChange: (guard: FsmGuard) => void;
}) {
  const comparison = (): FsmGuard => ({ kind: "compare", port: "", op: "==", value: "0" });
  return <fieldset className="fsm-guard">
    <label>Condition<select value={guard.kind} onChange={event => {
      const kind = event.target.value as FsmGuard["kind"];
      onChange(kind === "compare" ? comparison() : { kind, terms: [guard.kind === "compare" ? guard : guard.terms[0] ?? comparison()] });
    }}>
      <option value="compare">Compare input</option><option value="and">All conditions</option>
      <option value="or">Any condition</option><option value="not">Invert condition</option>
    </select></label>
    {guard.kind === "compare" ? <>
      <PortSelect label="Input" field={pointer(...field, "port")} value={guard.port} ports={inputs} onChange={port => onChange({ ...guard, port })} />
      <label>Comparison<select data-fsm-field={pointer(...field, "op")} value={guard.op} onChange={event => onChange({ ...guard, op: event.target.value as typeof guard.op })}>
        {operators.map(op => <option key={op}>{op}</option>)}
      </select></label>
      <label>Value<input data-fsm-field={pointer(...field, "value")} inputMode="numeric" value={guard.value} onChange={event => onChange({ ...guard, value: event.target.value })} /></label>
    </> : <>
      {guard.terms.map((term, index) => <div key={index}>
        <GuardFields field={[...field, "terms", index]} guard={term} inputs={inputs} onChange={replacement => onChange({
          ...guard, terms: guard.terms.map((item, itemIndex) => itemIndex === index ? replacement : item),
        })} />
        {guard.terms.length > 1 && <button type="button" onClick={() => onChange({ ...guard, terms: guard.terms.filter((_, i) => i !== index) })}>Remove condition</button>}
      </div>)}
      {guard.kind !== "not" && <button type="button" onClick={() => onChange({ ...guard, terms: [...guard.terms, comparison()] })}>Add condition</button>}
    </>}
  </fieldset>;
}

type FsmPanelProps = {
  value: FsmDraftValue;
  interfaceInfo: FsmInterface;
  editable: boolean;
  onChange: (value: FsmDraftValue) => void;
};

function stateOptions(value: FsmDraftValue) {
  return Object.entries(value.graph.states).map(([id, state]) => <option key={id} value={id}>{state.name || "Unnamed state"}</option>);
}

export function FsmSettings({ value, interfaceInfo, editable, onChange, onAddPort }: FsmPanelProps & { onAddPort: () => void }) {
  const { graph } = value;
  const ports = [...interfaceInfo.ports, ...value.new_ports ?? []];
  const inputs = ports.filter(port => port.direction === "in");
  const outputs = ports.filter(port => port.direction === "out");
  const update = (edit: (draft: FsmDraftValue) => void) => {
    if (!editable) return;
    const draft = structuredClone(value);
    edit(draft);
    onChange(draft);
  };
  return <section className="inspector fsm-properties" aria-label="FSM settings" tabIndex={-1}>
    <h2>Clock, reset, and outputs</h2>
      {!!interfaceInfo.errors.length && <ul>{interfaceInfo.errors.map(message => <li key={message}>{message}</li>)}</ul>}
      {editable && <fieldset>
        <legend>Ports</legend>
        <button type="button" data-fsm-field="/new_ports" onClick={onAddPort}>Add port</button>
        {value.new_ports?.map(port => <button key={port.id} type="button"
          onClick={() => update(draft => { draft.new_ports = draft.new_ports?.filter(item => item.id !== port.id); })}>
          Remove draft port {port.id}
        </button>)}
      </fieldset>}
      <fieldset disabled={!editable}>
        <legend>Clock and reset</legend>
        <PortSelect label="Clock" field="/clock" ports={inputs.filter(port => port.width === 1)} value={graph.clock} onChange={id => update(draft => { draft.graph.clock = id; })} />
        <PortSelect label="Reset" field="/reset" ports={inputs.filter(port => port.width === 1)} value={graph.reset} onChange={id => update(draft => { draft.graph.reset = id; })} />
        <label>Reset polarity<select value={graph.reset_active} onChange={event => update(draft => { draft.graph.reset_active = event.target.value === "1" ? 1 : 0; })}>
          <option value="0">Active low</option><option value="1">Active high</option>
        </select></label>
        <label>Reset timing<select value={graph.reset_mode} onChange={event => update(draft => { draft.graph.reset_mode = event.target.value === "async" ? "async" : "sync"; })}>
          <option value="sync">Synchronous</option><option value="async">Asynchronous</option>
        </select></label>
        <label>Reset state<select data-fsm-field="/reset_state" value={graph.reset_state} onChange={event => update(draft => { draft.graph.reset_state = event.target.value; })}>
          <option value="">Select state</option>{stateOptions(value)}
        </select></label>
      </fieldset>
      <fieldset disabled={!editable}>
        <legend>Output defaults</legend>
        {outputs.map(port => <label key={port.id}>{port.id}<input data-fsm-field={pointer("defaults", port.id)} inputMode="numeric" value={graph.defaults[port.id] ?? ""}
          onChange={event => update(draft => { draft.graph.defaults[port.id] = event.target.value; })} /></label>)}
        {Object.keys(graph.defaults).filter(id => !outputs.some(port => port.id === id)).map(id => <button key={id} type="button"
          data-fsm-field={pointer("defaults", id)} onClick={() => update(draft => { delete draft.graph.defaults[id]; })}>Remove unavailable default {id}</button>)}
      </fieldset>
  </section>;
}

export function FsmInspector({ value, interfaceInfo, editable, onChange, selection, onSelect }: FsmPanelProps & {
  selection?: FsmSelection; onSelect: (selection?: FsmSelection) => void
}) {
  const { graph } = value;
  const activeState = selection?.stateId ?? "";
  const activeEdge = selection?.transitionId ?? "";
  const state = graph.states[activeState];
  const edgeIndex = state?.transitions.findIndex(item => item.id === activeEdge) ?? -1;
  const edge = state?.transitions[edgeIndex];
  const field = ["states", activeState, "transitions", edgeIndex];
  const ports = [...interfaceInfo.ports, ...value.new_ports ?? []];
  const inputs = ports.filter(port => port.direction === "in");
  const outputs = ports.filter(port => port.direction === "out");
  const update = (edit: (draft: FsmDraftValue) => void) => {
    if (!editable) return;
    const draft = structuredClone(value);
    edit(draft);
    onChange(draft);
  };
  const changeEdge = (edit: (item: FsmTransition) => void) => update(draft => {
    const edges = draft.graph.states[activeState].transitions;
    edit(edges[edgeIndex]);
    edges.sort((a, b) => Number(a.guard === null) - Number(b.guard === null));
  });
  return <section className="inspector fsm-properties" aria-label="FSM inspector" tabIndex={-1}>
    <h2>State and transition</h2>
    <label>Selected state<select value={state ? activeState : ""} onChange={event => onSelect(event.target.value ? { stateId: event.target.value } : undefined)}>
      <option value="">Select state</option>{stateOptions(value)}
    </select></label>
    {state && <>
      <label>State name<input disabled={!editable} data-fsm-field={pointer("states", activeState, "name")} value={state.name}
        onChange={event => update(draft => { draft.graph.states[activeState].name = event.target.value; })} /></label>
      <label>Transition<select value={edge ? activeEdge : ""} onChange={event => onSelect({
        stateId: activeState, transitionId: event.target.value || undefined,
      })}>
        <option value="">Select transition</option>
        {state.transitions.map((item, index) => <option key={item.id} value={item.id}>
          {index + 1}. {graph.states[item.target]?.name}{item.guard === null ? " (Else)" : ""}
        </option>)}
      </select></label>
    </>}
      {edge && <fieldset disabled={!editable}>
        <legend>Transition</legend>
        <label>Target state<select data-fsm-field={pointer(...field, "target")} value={edge.target} onChange={event => changeEdge(item => { item.target = event.target.value; })}>{stateOptions(value)}</select></label>
        <label><input type="checkbox" data-fsm-field={pointer(...field, "guard")} checked={edge.guard === null}
          disabled={edge.guard !== null && state.transitions.some(item => item.guard === null)}
          onChange={event => changeEdge(item => { item.guard = event.target.checked ? null : { kind: "compare", port: "", op: "==", value: "0" }; })} /> Else</label>
        {edge.guard && <GuardFields field={[...field, "guard"]} guard={edge.guard} inputs={inputs} onChange={guard => changeEdge(item => { item.guard = guard; })} />}
        {outputs.map(port => <label key={port.id}>Override {port.id}<input inputMode="numeric" data-fsm-field={pointer(...field, "outputs", port.id)} placeholder="Use default"
          value={edge.outputs[port.id] ?? ""} onChange={event => changeEdge(item => {
            if (event.target.value) item.outputs[port.id] = event.target.value;
            else delete item.outputs[port.id];
          })} /></label>)}
        {Object.keys(edge.outputs).filter(id => !outputs.some(port => port.id === id)).map(id => <button key={id} type="button"
          data-fsm-field={pointer(...field, "outputs", id)} onClick={() => changeEdge(item => { delete item.outputs[id]; })}>Remove unavailable override {id}</button>)}
      </fieldset>}
  </section>;
}
