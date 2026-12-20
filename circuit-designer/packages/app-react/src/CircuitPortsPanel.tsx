import {
  circuitTerminalLabel,
  oppositeTerminalSide,
  type CircuitDocument,
  type CircuitTerminalView,
  type TerminalPlacement,
} from "@spec2gds/circuit-core";

const SIDE_LABELS: Array<{ value: TerminalPlacement["side"]; short: string; label: string }> = [
  { value: "WEST", short: "L", label: "Left" },
  { value: "EAST", short: "R", label: "Right" },
  { value: "NORTH", short: "T", label: "Top" },
  { value: "SOUTH", short: "B", label: "Bottom" },
];

export function CircuitPortsPanel({
  document,
  terminals,
  placements,
  editable,
  collapsedStructPorts,
  onSelect,
  onConnect,
  onSetSide,
  onMoveOrder,
  onToggleLock,
  onResetPlacement,
  onToggleStructPort,
}: {
  document: CircuitDocument;
  terminals: CircuitTerminalView[];
  placements?: Record<string, TerminalPlacement>;
  editable: boolean;
  collapsedStructPorts?: ReadonlySet<string>;
  onSelect: (terminal: CircuitTerminalView) => void;
  onConnect: (id: string) => void;
  onSetSide?: (terminalId: string, visualSide: TerminalPlacement["side"]) => void;
  onMoveOrder?: (terminalId: string, delta: -1 | 1) => void;
  onToggleLock?: (terminalId: string) => void;
  onResetPlacement?: (terminalId: string) => void;
  onToggleStructPort?: (terminalId: string) => void;
}) {
  const groups = [
    { id: "design", title: "Design ports", detail: "", ports: terminals.filter(port => !port.node_id) },
    ...document.design.instances.map(instance => ({
      id: instance.id,
      title: document.components.find(component => component.id === instance.component_id)?.label || instance.component_id,
      detail: instance.label,
      ports: terminals.filter(port => port.node_id === instance.id),
    })),
  ];
  return <section aria-label="Circuit ports" className="ports-panel">
    {!terminals.length && <p className="draw-hint">No ports yet. Add a Design port or a Component.</p>}
    {groups.filter(group => group.ports.length).map(group => <section key={group.id} className="port-group" aria-label={group.detail ? `${group.title} · ${group.detail}` : group.title}>
      <header><h3>{group.title}</h3>{group.detail && <small>{group.detail}</small>}</header>
      {(() => {
        const instance = document.design.instances.find(item => item.id === group.id);
        const definitions = instance ? document.components.find(item => item.id === instance.component_id)?.terminals ?? []
          : document.design.boundary_terminals;
        const byId = new Map(definitions.map(item => [item.id, item]));
        const localId = (port: CircuitTerminalView) => port.id.slice(port.id.indexOf(":") + 1);
        const renderPort = (port: CircuitTerminalView, isStructParent = false) => {
          const name = circuitTerminalLabel(document, port.id);
          const placement = placements?.[port.id];
          const saved = document.layout.terminal_placements[port.id];
          const visualSide = placement
            ? (!port.node_id ? oppositeTerminalSide(placement.side) : placement.side)
            : undefined;
          const locked = saved?.locked === true;
          const isCollapsed = isStructParent && Boolean(collapsedStructPorts?.has(port.id));
          return <div key={port.id} className="port-row-wrap">
            <div className="port-row">
              <button type="button" className="port-row__select" aria-label={`Select ${name}`} title={name} onClick={() => onSelect(port)}>
                <span>{port.label || port.id}</span>
                <small>{port.direction === "in" ? "in" : port.direction === "out" ? "out" : port.direction}</small>
                <small>{typeof port.width === "number" ? `${port.width} ${port.width === 1 ? "bit" : "bits"}` : port.width || "?"}</small>
              </button>
              {isStructParent && onToggleStructPort && (
                <button type="button" className="port-row__connect" disabled={!editable}
                  title={isCollapsed ? "Expand structured port on canvas" : "Collapse structured port on canvas"}
                  aria-label={`${isCollapsed ? "Expand" : "Collapse"} structured port ${name}`}
                  onClick={() => onToggleStructPort(port.id)}>
                  {isCollapsed ? "⊞" : "⊟"}
                </button>
              )}
              <button type="button" className="port-row__connect" aria-label={`Connect from ${name}`} title={`Connect from ${name}`} disabled={!editable} onClick={() => onConnect(port.id)}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 5h4v6H2zM10 5h4v6h-4zM6 8h4" stroke="currentColor" strokeWidth="1.25" /></svg>
              </button>
            </div>
            {editable && (onSetSide || onMoveOrder || onToggleLock) && !byId.get(localId(port))?.member_of && (
              <div className="port-row__controls" aria-label={`Placement for ${name}`}>
                {onSetSide && SIDE_LABELS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    className={`port-chip${visualSide === option.value ? " port-chip--active" : ""}`}
                    title={`Move ${name} to ${option.label} edge`}
                    aria-label={`${option.label} edge for ${name}`}
                    aria-pressed={visualSide === option.value}
                    onClick={() => onSetSide(port.id, option.value)}
                  >{option.short}</button>
                ))}
                {onMoveOrder && <>
                  <button type="button" className="port-chip" title="Move earlier" aria-label={`Move ${name} earlier`} onClick={() => onMoveOrder(port.id, -1)}>↑</button>
                  <button type="button" className="port-chip" title="Move later" aria-label={`Move ${name} later`} onClick={() => onMoveOrder(port.id, 1)}>↓</button>
                </>}
                {onToggleLock && (
                  <button type="button" className={`port-chip${locked ? " port-chip--active" : ""}`}
                    title={locked ? "Unlock port placement" : "Lock port placement"}
                    aria-label={`${locked ? "Unlock" : "Lock"} placement for ${name}`}
                    aria-pressed={locked}
                    onClick={() => onToggleLock(port.id)}>
                    {locked ? "🔒" : "🔓"}
                  </button>
                )}
                {onResetPlacement && saved && (
                  <button type="button" className="port-chip" title="Reset to automatic placement" aria-label={`Reset placement for ${name}`} onClick={() => onResetPlacement(port.id)}>↺</button>
                )}
              </div>
            )}
          </div>;
        };
        return group.ports.filter(port => !byId.get(localId(port))?.member_of).map(port => {
          const definition = byId.get(localId(port));
          if (!definition?.struct_type) return renderPort(port, false);
          const members = group.ports.filter(member => byId.get(localId(member))?.member_of === definition.id);
          return <div key={port.id}>
            {renderPort(port, true)}
            <details><summary>{definition.struct_type} members</summary>
              {members.map(member => renderPort(member, false))}
            </details>
          </div>;
        });
      })()}
    </section>)}
  </section>;
}
