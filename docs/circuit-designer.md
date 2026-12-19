# Circuit Designer

Circuit Designer provides a direct-manipulation schematic and circuit layout editor.
It operates as a standalone application or as an embedded component within host platforms.

![Circuit Designer Blueprint Slate Theme](images/circuit-blueprint-slate.png)

## 1. Visual Profile and Theme

Circuit Designer uses the **Blueprint Slate** visual profile.

### Design Principles
- High-contrast slate and dark navy surfaces prevent visual fatigue.
- Signal routes and boundary terminals use crisp cyan and amber accents.
- Each node shows its Component name once. Instance names remain available in Inspector and tooltips. Monospace labels display port identifiers and timing stage numbers.
- Canvas layouts, SVG vector exports, and PNG raster exports share coordinate models, theme colors, and Component-name presentation.
- A quick theme toggle allows the designer to switch between dark and light themes. Theme preferences persist in local storage.

---

## 2. Canvas Interactions and Gestures

Circuit Designer uses one unified direct-manipulation canvas.
The designer does not need to switch between Select, Connect, Route, or Pan modes.

Each open Design has an automatic frame. Internal Designs show their Component
name. Instances and routes stay inside the frame. Boundary ports sit on its
edges, with labels inside. Inputs default to the left, outputs to the right, and
bidirectional ports to the bottom. Saved side and order choices are preserved.
Component interface previews remain a single block.

Select the visible **Begin editing** button, then **Add port** in the toolbar, frame header, or context menu.
Enter the name, direction, and wire width or range. **Panels → Ports** provides a readable alternative to small canvas terminals. Select a port to select and center its object. Use its Connect action to start a connection. This also works for
independent circuit files. Port creation is one undoable change; Cancel does not
create a port. The frame adjusts to the content without moving instances or
changing the current viewport.

### Direct Gestures

| User Action | Interaction Result |
| --- | --- |
| Click instance, terminal, or net | Select the target item |
| `Shift` + Click or `Ctrl/Cmd` + Click | Toggle item in multi-selection |
| Drag empty canvas area | Pan canvas viewport smoothly |
| `Shift` + Drag empty canvas area | Marquee selection box for multiple items |
| Drag selected instance | Move instance snapped to circuit grid |
| Arrow keys / `Shift` + Arrow keys | Move selected instances 1 or 10 grid increments |
| Drag free terminal to another terminal | Create a connected net between terminals |
| Drag route segment or junction | Adjust orthogonal wire routing |
| Double-click wire segment | Insert or remove route bend point |

### Net Connections and Scalar Handling
- Net connections enforce strict port width matching.
- Scalar 1-bit wire ports connect directly to matching 1-bit scalar ports or terminals.
- Vector buses require explicit bit-width declarations (such as `[7:0]`).
- **Connect ports** uses **From port** and **To port**. Whole ports connect without slice fields. **Advanced: connect selected bits** exposes offsets and width. Invalid mappings disable submission and explain the constraint. Compatible target choices appear first; no width conversion is implicit.
- Circuit preview layouts preserve port order and wire routes across saves.

---

## 3. Application Menubar

The toolbar shows **Begin editing** and the common actions for a draft. **Save to Spec** appears next to **Cancel changes** in a linked draft. Independent Circuits use **Save circuit** to commit and download the file.

Select **Create Component** to define reusable hardware. Enter its name and any ports it needs. Set each port’s name, direction, and wire width or range. New port rows start at 1 bit. You can save the definition before placing its first Instance.

Select **Place Instance** to use a definition from the current Spec or draft. Select a Component and use **Instance options** to set an optional Instance ID. To place the Instance at a specific point, right-click empty canvas and select **Place Instance here**.

The menubar retains all operations on desktop and laptop browsers:

- **File**: Document creation, opening, draft save/cancel, and JSON/SVG/PNG exports.
- **Edit** for **Begin editing**, **Create circuit topology**, undo, redo, object deletion, and preferences.
- **Components** for browsing the Component catalog, creating definitions, and reviewing proposals.
- **Instances** for placing an Instance and opening its Component.
- **Selection**: Select all, invert selection, and clear selection.
- **Connect & Route**: Manual wire routing, orthogonal clean-up, and segment locking.
- **Timing**: Cycle edge markers, clock domains, and path latency analysis.
- **View**: Canvas zoom controls, grid snapping toggles, and property Inspector panel.
- **Tools**: Host-contributed tools, including the AI Assistant.

For a Component opened from Spec Editor without an internal Design, select
the visible **Create circuit topology** button. It acquires editing permission and prepares a private Design. The menu path **Edit → Begin editing → Edit → Create circuit topology** remains available. The interface preview stays read-only
until creation succeeds. The new Design remains private until **Save to Spec**.
An empty first save is allowed. **Cancel changes** restores the interface preview.
If implementation SV exists, choose **Retain SV**, **Remove SV**, or **Cancel saving**.
Retained SV becomes reference text and is excluded from hardware generation and lint.
See the [Spec Editor guide](spec-editor.md#create-an-internal-design-for-a-blank-component).

Double-click an Instance, or select **Instances → Open Component**. If the
parent has changes, select **Save to Spec and open** first. A Component with an
internal Design opens on the canvas. Select **Back to parent** to restore the
parent viewport and Instance selection. A Component with an FSM opens in the
FSM editor.

A Component with an implementation SystemVerilog section opens in the right
panel. Select **Begin editing** to edit its module body. The body applies to
every Instance of that Component. Select **Save to Spec** to save it or
**Cancel changes** to discard the draft. Run lint with **Verify Component**
in Spec Editor. **View Component interface** opens the port preview and
provides access to the existing topology and FSM creation actions.

When a Component has no implementation or SystemVerilog section, choose
**Create circuit topology** or **Add SystemVerilog section**. Spec edit
access is required. Use Spec Editor to view or edit retained reference
SystemVerilog.

The **Panels** button opens a 320 px right sidebar with **Inspector**, **Ports**,
and **Timing** tabs. Each tab keeps its selection and scroll position. Opening
**Timing analysis** selects Timing. Collapse the sidebar with its arrow button
or press Escape while focus is inside it. Focus returns to Panels.

Circuit Designer supports standalone desktop windows of at least 1280 × 720 px.
Controls remain compact as the window changes size. Keyboard access, browser
zoom, trackpad zoom, and embedded desktop panes remain supported. Instance
names use 12–20 screen pixels and truncate with an ellipsis. Hover or focus a
name to read the full instance and Component names. Captions are hidden when
the projected node height is below 16 px. SVG and PNG exports use intrinsic
geometry, independent of canvas zoom.

---

## 4. Pipeline Stages and Timing Analysis

Circuit Designer divides designs into left-to-right pipeline stages using vertical **cycle edges**.

```mermaid
flowchart LR
    In["Input Terminals"] --> Stage0["Stage 0: Pre-compute"]
    Stage0 -->|"Cycle Edge 1"| Stage1["Stage 1: ALU Execute"]
    Stage1 -->|"Cycle Edge 2"| Stage2["Stage 2: Writeback"]
    Stage2 --> Out["Output Terminals"]
```

### Timing Stage Behavior
- Each cycle edge adds one annotated cycle to a forward path in the same clock domain. Paths within one annotated stage have zero annotated cycles. A path is backward only when its destination is in an earlier stage. With no cycle edges, same-domain paths show no cycle count or timing warning.
- **Default Clock Domain**: Designs begin with one implicit domain named `clk`.
- **Multiple Clock Domains**: Use **Timing → Clock settings** to configure additional clock domains. Paths crossing distinct clock domains report clock domain crossing (CDC) warnings.
- **Placement Constraints**: Every component instance must sit fully within one pipeline stage. Placing a component across a cycle edge marker triggers a placement error.
- **Automatic Layout**: The layout engine preserves stage containment and expands unlocked cycle markers rightward as needed.
- **Timing Analysis**: **Timing → Timing analysis** opens a side panel with port names, clock domains, cycle counts, CDC boundaries, and backward feedback loops. Select a row to highlight its net in the circuit.

---

## 5. User Preferences, Recovery, and Shortcuts

Open **Edit → Preferences → Actions and shortcuts** to adjust keybindings:
- Every action supports customizable keyboard and mouse bindings.
- The editor automatically detects and clears shortcut conflicts.
- Preferences save in browser-local storage. The Circuit service preference file supplies initial defaults. Changes in one browser do not change another browser’s settings.
- **Reset defaults** restores standard factory shortcuts.
- By default, scroll over the Circuit or FSM canvas to pan vertically. Hold Ctrl while scrolling to zoom around the pointer. Use the Pan and Zoom mouse bindings to change these gestures.

### Save conflicts and desktop controls

A stale Spec save preserves the draft and shows one recovery panel. **Keep editing draft** collapses the panel. **Download draft** preserves a local copy. **Open latest Spec** asks before discarding unsaved changes. A failed reload keeps the draft available for download or discard. Transport retries keep the existing request identity.

Primary toolbar controls remain outside the zoomed canvas. **Panels → Ports** supports terminal selection and connections. Inspector, Ports, and Timing share the right sidebar. Save state remains visible at the supported desktop sizes.

### Error Handling and Session Recovery
The application shell catches rendering errors and projection faults.
If an unexpected runtime error occurs, the UI presents a recovery panel.
The designer can reload the active circuit or restore the last valid snapshot without data loss.

---

## 6. Embedding Circuit Designer

The host-neutral React component package `@spec2gds/circuit-app-react` enables embedding in custom host tools.

### Build the Package
```bash
cd circuit-designer
npm run build --workspace @spec2gds/circuit-app-react
```

### Embed in React Applications
```tsx
import { CircuitDesignerApp } from "@spec2gds/circuit-app-react";
import "@xyflow/react/dist/style.css";
import "@spec2gds/circuit-react/styles.css";
import "@spec2gds/circuit-app-react/styles.css";

export function EmbeddedCircuitView({ backend, files, preferences, source, tools }) {
  return (
    <div style={{ height: "100vh", width: "100%" }}>
      <CircuitDesignerApp
        backend={backend}
        files={files}
        preferences={preferences}
        source={source}
        tools={tools}
        launch={{ kind: "document", documentId: "soc_top" }}
      />
    </div>
  );
}
```

### Host Adapter Responsibilities
- `backend`: Manages document revisions, leases, operations, and hierarchy.
- `files`: Handles document loading and export of JSON, SVG, and PNG files.
- `preferences`: Persists and caches shortcut mappings and visual settings.
- `source`: Synchronizes source-bound projections with external specification authorities.
- `tools`: Injects external tools, such as the AI Assistant.

### Shared hosted Specs

Source-bound Circuit identity includes the exact Spec file binding and its edit
context. Copied files with matching internal IDs do not share a Circuit. A
read-only Spec opens a read-only projection. Save to Spec requires both a valid
Circuit edit lease and valid Spec edit access. A linked open view renews Spec
participation after Spec Editor closes. Independent `.circuit.json` files keep
their existing save and shared-record behavior.

## Spec interfaces and access

Spec Editor can create an empty internal Design directly from a Component.
Open it here and select **Begin editing** before changing the circuit.
Top-level Designs have their own ports and parameters; internal Designs use their
Component’s interface. Boundary changes save to the appropriate source through
**Save to Spec**. Circuit saves preserve declared ranges and explicit instance
parameter mappings, including different effective widths on reused Components.

**Close Spec** in Spec Editor ends linked editing access. The circuit draft stays
available, while saving is disabled. Request new access from Spec Editor before
starting a new source-bound edit. Retained Component SV is reference text whenever
an internal Design supplies the implementation.

## Edit a Component FSM

Open a Component without an internal Design from Spec Editor. Select **Create
FSM** on the toolbar or in the **Edit** menu. You can start the draft before
the Component has any ports.
Use **Add state** to add states. Drag between state handles to add a transition,
or use **Add transition** on the toolbar. Set a
target, guard, and any output overrides. Use **Raise priority** and **Lower
priority** to change the order of a state's outgoing transitions.

The FSM frame shows the Component name, with inputs on the left and outputs on
the right. While editing, right-click the frame header or empty canvas and
select **Add port…**. You can also use **Add port** in the toolbar, frame header,
or **Settings → Ports**. Enter a port ID, direction, and width. New ports stay
in the private draft until you save.

Before you save, select two distinct one-bit inputs for clock and reset. Set
the reset polarity and timing, select a reset state, and enter a default for
each output. One state with no transitions is valid. Select **Save to Spec**
to commit the new ports, graph, and layout together. If the Component has an
active SystemVerilog section, confirm that it becomes reference text. Select **Cancel changes** to
discard the private draft. Reopen the Component to view the saved graph.

The FSM toolbar provides **Add state**, **Add transition**, **Arrange**,
**Fit FSM**, and **Panels**. Use **Edit** for state actions and **Connect**
for transition creation and priority. Right-click the canvas, a state, or
a transition for its available commands. Use **Inspector** for the selected
state or transition. Use **Settings** for clock, reset, and output defaults.
The FSM uses the same shortcuts for saving, undo, redo, deleting the selection,
and moving the viewport. Use **Edit → Preferences → Actions and shortcuts** to
assign a shortcut for **Add port…** or change the mouse bindings.

**Arrange** places states from left to right, starting with the reset state.
States appear as circles. Transitions use circular arcs, with rounded routes
when an arc would cross a state. Move a state to change its position, or
use **Undo** to restore the previous arrangement. Ordinary edits preserve
existing positions. If **Save to Spec** reports an invalid field, select the
message to focus the corresponding control. The private draft stays open.
