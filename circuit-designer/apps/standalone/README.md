# Circuit Designer web client

This React client edits independent Circuits and projections of saved Specs
through the versioned Circuit service. Open Circuit Designer directly to start
with an empty Circuit, or launch it from Spec Editor to open a source binding.

## Run

From `circuit-designer/`:

```bash
npm install
npm run dev
```

Open `http://SERVER_IP:6012`. The command starts both the Vite client and the
ephemeral Node service. `npm run dev:standalone` starts only the client;
`npm run service` starts only the service.

## File and edit flow

```mermaid
flowchart LR
    Start["Empty document or Open file"] --> Session["Ephemeral REST session"]
    Session --> Begin["Begin editing private draft"]
    Begin --> Edit["Typed operations"]
    Edit --> Save{"Save or Cancel"}
    Save -->|"Independent Save"| Validate["Validate and commit session"]
    Validate --> Download["Download .circuit.json"]
    Save -->|"Save to Spec"| Source["Preview and atomically commit .spec"]
    Source --> Session
    Save -->|"Cancel"| Session
```

The Circuit service manages live revisions and leases. **Save circuit** commits
an independent draft and downloads a new `.circuit.json` file. **Save to Spec**
commits a source-bound draft to the `.spec` file when the designer has both a
Circuit lease and Spec edit access. For a leaf Component, the interface preview
provides actions to open or create its implementation.
SVG and PNG downloads use the currently visible effective canvas layout; PNG
is rasterized from the same SVG representation so their geometry and styling
remain aligned.

## Menus and canvas interactions

The desktop menubar contains File, Edit, Components, Instances, Selection,
Connect, Route, Timing, View, Tools, and Help. The toolbar keeps common actions visible.
Use **Edit → Begin editing** before changing the circuit. **Panels** or
**View → Show sidebar** opens Inspector, Ports, and Timing in one 320 px sidebar.
Each tab keeps its scroll position and selection. Ports selects and centers an
object without changing tabs. Collapse the sidebar to use the full canvas width.

Standalone Circuit Designer supports desktop windows of at least 1280 × 720 px.
Each block shows its Instance name. Inspector and tooltips also show the
Component name. The visible name uses 12–20 screen pixels as
canvas zoom changes. SVG and PNG exports use intrinsic geometry.

The canvas has no separate tool modes. Direct gestures remain available:

- click or Shift+drag to select, and drag selected instances to move them;
- drag between two free terminals to create a full-terminal net;
- select one net to reveal and drag its route handles;
- scroll to pan vertically, hold Ctrl while scrolling to zoom, or left-drag empty canvas to pan.
- right-click a canvas object, route subpart, or port for a semantic menu; use
  the Context Menu key or Shift+F10 for keyboard access.

Open **Edit → Preferences → Actions and shortcuts** to configure the keyboard
and mouse input and to select a **Layout & Routing** preset. The service profile
supplies initial preferences. Each browser saves its own changes. Right-click
opens the canvas context menu. When configured for pan, right-drag consumes the
gesture and suppresses that menu.

Use **Connect → New connection** for named or sliced nets. View and selection
commands work in read-only documents; circuit-changing commands require an
active private draft. See the
[Circuit Designer guide](../../../docs/circuit-designer.md) for the
complete mouse, keyboard, and preference contract.
See the [Spec and Circuit integration architecture](../../../docs/spec-circuit-integration-architecture.md)
for source save, conflict, and recovery behavior.

See [`../../../docs/architecture.md`](../../../docs/architecture.md) and
[`../../../docs/flows.md`](../../../docs/flows.md).
