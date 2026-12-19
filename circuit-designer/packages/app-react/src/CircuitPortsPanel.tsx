import { circuitTerminalLabel, type CircuitDocument, type CircuitTerminalView } from "@spec2gds/circuit-core";

export function CircuitPortsPanel({ document, terminals, editable, onSelect, onConnect }: {
  document: CircuitDocument; terminals: CircuitTerminalView[]; editable: boolean;
  onSelect: (terminal: CircuitTerminalView) => void; onConnect: (id: string) => void;
}) {
  const groups = [
    { id: "design", title: "Design ports", detail: "", ports: terminals.filter(port => !port.node_id) },
    ...document.design.instances.map(instance => ({ id: instance.id,
      title: document.components.find(component => component.id === instance.component_id)?.label || instance.component_id,
      detail: instance.label, ports: terminals.filter(port => port.node_id === instance.id) })),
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
        const renderPort = (port: CircuitTerminalView) => {
        const name = circuitTerminalLabel(document, port.id);
        return <div key={port.id} className="port-row">
          <button type="button" className="port-row__select" aria-label={`Select ${name}`} title={name} onClick={() => onSelect(port)}>
            <span>{port.label || port.id}</span><small>{port.direction === "in" ? "in" : port.direction === "out" ? "out" : port.direction}</small>
            <small>{typeof port.width === "number" ? `${port.width} ${port.width === 1 ? "bit" : "bits"}` : port.width || "?"}</small>
          </button>
          <button type="button" className="port-row__connect" aria-label={`Connect from ${name}`} title={`Connect from ${name}`} disabled={!editable} onClick={() => onConnect(port.id)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 5h4v6H2zM10 5h4v6h-4zM6 8h4" stroke="currentColor" strokeWidth="1.25" /></svg>
          </button>
        </div>;
        };
        return group.ports.filter(port => !byId.get(localId(port))?.member_of).map(port => {
          const definition = byId.get(localId(port));
          if (!definition?.struct_type) return renderPort(port);
          const members = group.ports.filter(member => byId.get(localId(member))?.member_of === definition.id);
          return <div key={port.id}>
            {renderPort(port)}
            <details><summary>{definition.struct_type} members</summary>
              {members.map(renderPort)}
            </details>
          </div>;
        });
      })()}
    </section>)}
  </section>;
}
