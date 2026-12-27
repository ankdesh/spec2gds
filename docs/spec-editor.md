# Spec Editor and Specification Service

This document defines the user interface, section storage, and transaction model for Spec Editor and the Spec service.

## 1. User Interface and Navigation

Spec Editor provides a structured engineering interface for hardware specifications.

### Visual Layout
- The UI uses a light surface, a green accent tone, and a system sans-serif font.
- Hardware IDs and SystemVerilog code blocks use monospace text.
- Hardware IDs strictly preserve their exact letter casing.

### Navigation and Contents
- The sticky application bar keeps document actions visible during page scroll.
- The **Contents** panel tracks the visible Section as the designer scrolls.
- Below 800 pixels width, the **Contents** button opens the section list in an overlay.
- Selecting a Section closes the list and moves focus to the selected heading.
- Pressing `Escape` closes the list and returns focus to the Contents button.
- Below 620 pixels width, the **Menu** button provides access to the application menus.

### Tables and In-Place Drafts
- Hardware port tables display all ports for a component in one unified view.
- Tables support horizontal scrolling on narrow screens without hiding action buttons.
- Editing a port opens an inline draft directly inside the table row.
- Click **Save to Spec** to commit a draft, or click **Cancel** to discard edits.
- The document view does not show Technical details panels. Job history, artifact records, and reviews retain their diagnostic details.
- Use **Edit struct types and Spec parameters** in the Spec overview to define reusable packed types and constants. Add ordered members and enter one optional packed range per member. A blank range creates a scalar member.
- Use **Add structured port** in the Ports options to select a type and bind each formal parameter to a local or Spec-wide expression. Select **Resolve member ranges** to check a draft. Use **Edit Design interface** for a standalone Design. For a Component with an internal Design, use the boundary controls in Circuit Designer.
- The first release supports packed input and output structs. Existing transactional ports remain read-only. Open an existing empty struct and assign a type to add its members.

### Narrative and Markdown

Use **Options → Edit text…** for a Component or Design introduction. Use
**Edit overview text…** for Spec-wide notes. To change an existing Narrative
block, select its inline **Edit** control. The editor accepts Markdown headings,
lists, tables, inline code, fenced code blocks, links, and emphasis. Select
**Save to Spec** to apply the draft.

### Subheadings, interface previews, and port input

Hardware settings, Parameters, Ports, SystemVerilog, and interface-preview titles
use a subtle theme accent and medium-bold text. Component interface previews fit
the complete diagram without enlargement. Preview containers fill the available
Section width. Diagram sizing still uses a preferred width of 320–640 px,
capped by the available document width, with a 120–320 px preview viewport.
Use **Expand** for close inspection. SVG downloads retain their original geometry.

Use **Add port** or **Save and add another** to create ports. The Ports menu does
not import pasted rows; normal text-field paste remains available. A wire Range
must be blank for a scalar port or contain explicit `left:right` bounds, such as
`15:0`, `15:15`, or `WIDTH-1:0`. Optional outer brackets are removed on save.
Single values and standalone formulas such as `15-0` are rejected. Client and
service format checks preserve the draft and reject invalid writes atomically;
they do not invoke a compiler. Use **Verify** for full expression resolution.
Existing saved Specs remain readable without migration. Identical stored bounds
are displayed explicitly; no previous expression is reinterpreted as a bus range.

### Diagnostics and Activity panel

The **Diagnostics** and **Activity** toolbar buttons open one right panel. The
Spec remains visible. Checks, job launches, and background updates do not open
the panel or change its selected tab.

- **Diagnostics** groups current verification and SystemVerilog findings by
  Component or Design. It also lists source package issues, artifact issues,
  Catalog origin, and published evidence. Published evidence is separate from
  verification of the current saved Spec. Source revisions, tool versions,
  resolved interfaces, and raw reports are under **Technical details**.
- **Activity** shows job progress, cancellation, outputs, downloads, change
  reviews, accepted changes, AI Assistant submission history, and review policy.
- Verification and job changes produce a five-second notification. Select
  **View details** to open the relevant panel tab. Hover or keyboard focus pauses
  dismissal. Reconnecting does not repeat a notification for the same job state.
- Toolbar counts show current diagnostic findings and queued/running jobs plus
  pending reviews. Opening the panel does not clear a count. Zero counts are
  hidden. Verification reports and status badges do not appear in the document.
- **Go to source** reveals the relevant target or SystemVerilog line. A line is
  highlighted only when the report matches the displayed saved revision and
  the Section has no private draft. Generated RTL locations remain labelled as
  generated files and link to the checked target.

At 1280 pixels or more, the panel docks beside the document. Its initial width
is 400 pixels. Drag its left edge or use the focused separator's arrow keys,
Home, and End to resize it. The allowed range is 320–560 pixels, with at least
800 pixels retained for the document area. The browser remembers the width.
Contents and tables adapt to the remaining document width.

Below 1280 pixels, the panel opens as an overlay. Below 620 pixels, it fills
the screen width. Close or Escape returns focus to the toolbar button. Panel
use preserves private drafts and source selection. Field errors, read-only
access, and revision-conflict notices remain close to the relevant controls.
Opening another Spec clears report selections and notifications and closes
the panel. Existing `?view=activity` links open the Activity tab on arrival.

The AI Assistant button continues to open its bound conversation separately.
The panel structure permits a future Assistant tab without an empty tab now.

---

## 2. Application Menus and Controls

```mermaid
flowchart LR
    Menu["Spec Editor Menus"] --> File["File: New, Open, Refresh from Disk"]
    Menu --> Edit["Edit: Copy Selection, Select All"]
    Menu --> Circuit["Circuit Designer: Open Component / Design"]
    Menu --> Help["Help: Shortcuts, OpenAPI Docs, Version Info"]
    Bar["Application Bar"] --> AssistantBtn["AI Assistant: Open Bound Conversation"]
```

### Application Bar Actions
- **Active Document**: Displays the current package name. Hover to inspect the server-local filesystem path.
- **AI Assistant Button**:
  - When a specification is open: Opens an Assistant conversation permanently bound to the active document.
  - When no specification is open: Opens an unbound conversation without attaching source context.
- **Component / Design Menus**: Use **Options → Explore with AI Assistant** to open a conversation focused on a single entity.

### Menu Operations
- **File Menu**:
  - **New Spec (`Ctrl+N` / `Cmd+N`)**: Asks for a readable name, sets the filename automatically, and creates an empty `.spec` file in Spec root. **Change location** selects another folder. **More options** allows an exact file path.
  - **Open Spec (`Ctrl+O` / `Cmd+O`)**: Shows folders and `.spec` files in Spec root. Filter names in the current folder, then select a file and **Open Spec**, or double-click it. **More options** allows an exact file path.
  - **Refresh From Disk**: Reloads the active package from disk, discarding unsaved UI state.
  - Use **Save to Spec** in each draft to validate and save the change. File has no separate Save command.
- **Edit Menu**:
  - Supports standard clipboard copy for text and tables.
  - Cut and Paste work in editable text fields and the SystemVerilog editor. Menu actions retain the field selection; native keyboard shortcuts remain available.
- **Circuit Designer Menu**:
  - Lists launchable entry designs, sub-designs, and leaf components.
  - Selecting an item opens the projected topology in Circuit Designer.
  - A Component with an internal Design or FSM opens that implementation.
  - A leaf Component opens its interface preview. From there, open its SystemVerilog section or use the available implementation actions.
  - Designs open as source-bound Circuits. Edit access controls which actions are available.
  - With no circuit sources, the menu shows **No circuit sources** as a disabled item.

### Circuit Previews and Preservation
- Each standalone Design and each Component’s **Circuit topology** section displays an SVG circuit preview generated from IP-XACT topology.
- Previews display component instances, connections, and pipeline cycle markers.
- Spec Editor preserves circuit layout annotations across saves so manual positions and routing stay stable.
- Leaf components display a read-only instance preview with attached wire and packed struct ports.
- Use **Options → Open in Circuit Designer** in each embedded preview. Ready previews also provide **Expand** and **Download SVG** in **Options**.
- The preview action and the **Circuit Designer** menu open the selected Component or Design in a new browser tab, using the current saved Spec revision. Leaf Components start with a read-only interface preview.
- Launch access remains available when a preview is empty or cannot render. Launch errors appear in Spec Editor. Opening Circuit Designer does not save private Spec Editor drafts.

### Create an internal Design for a blank Component

1. Create a Component in Spec Editor. Add its ports and parameters as needed.
2. Select the Component’s **Options → Create internal Design…**. Confirm its name. The Design uses the Component’s interface; no top-level Design is needed.
3. If an SV Section exists, choose **Retain SV** to keep reference text, **Remove SV** to delete it, or **Cancel**. Creation, assignment, and the SV choice save in one transaction. Cancel leaves the saved Spec unchanged.
4. Select **Open in Circuit Designer**, then **Edit → Begin editing** before circuit changes. Use **Save to Spec** to commit the circuit draft.

Each internal Design appears as **Circuit topology** inside its Component, with the preview, Instances, connections, and topology actions. **Top-level Designs** lists standalone Designs. Set entry status on a standalone Design to use it as a build root.

The Component’s Ports table shows the wire ports shared with its internal Design. Use **Options for Ports → Add port** or the Options menu in a port row to edit or delete a wire port. To change the boundary on the canvas, select **Options for Ports → Edit boundary ports in Circuit Designer**.

To remove an internal Design, select **Delete circuit topology** in the topology Options menu. This removes its assignment and keeps the Component and its ports.

**Retain SV** moves the former module body to a **Reference SystemVerilog**
Narrative subsection. It remains editable as Markdown. Hardware generation and
lint use the active implementation. The current section reader rejects legacy
SV Sections marked `usage: reference`. The [migration script](../scripts/migrate_reference_sv.py)
expects `narrative.json`. Packages that use `document/document.json` require a
fix to that script before conversion.

In Circuit Designer, open a blank Component and select **Create circuit
topology**. Use **Save to Spec** to commit the new Design or **Cancel changes**
to discard it.

In Circuit Designer, double-click a placed Instance to open its implementation.
For a blank Component, choose **Create circuit topology** or **Add SV**.
Open the saved SystemVerilog section in Spec Editor to check edits made from
the Circuit Designer panel.

### Top-level Design interfaces

Each top-level Design has **Ports** and **Parameters**. In the Design heading, select **Options → Edit Design interface…** to save them together. Ports support input, output, and bidirectional wires. Leave Range blank for a scalar or enter a numeric or parameter-based range such as `DATA_WIDTH-1:0`.

Use an instance’s **Options → Edit parameters…** to map a child parameter to a Design parameter or constant expression. A blank value uses the Component default. Matching names do not create a mapping. For example, save `WIDTH = DATA_WIDTH` explicitly.

To change an Instance ID, select **Options → Rename instance…** in the instance row. Enter an ID that is unique in the Design, then select **Save to Spec**. The instance keeps its connections, parameter mappings, Circuit layout, and timing.

Circuit Designer displays the Design ports as boundary terminals. Its boundary edits update the same interface. Port expressions and instance parameter mappings survive circuit saves. Generated RTL declares the saved top-level interface and explicit instance overrides. Symbolic ranges require Verilator for resolution; unavailable tools and invalid expressions produce diagnostics.

Top-level interfaces use registered, versioned Spec metadata. No hidden Component stores their ports. There is no runtime migration or legacy role-repair workflow.

---

## 3. Component and Design Sections

Components and Designs organize structured hardware content through a central section registry.

To delete an unused Component, select **Options → Delete Component** in its heading and confirm. This removes the Component and its owned internal Design, Sections, FSM data, and channel annotations. If an external Design instance or Spec narrative refers to the Component, Spec Editor identifies the reference. Clear it before retrying deletion.

### Section Types

| Section Type | Allowed Parents | Cardinality | Underlying Storage | Editable |
| --- | --- | --- | --- | --- |
| `text` | Component, Design | Singleton | IP-XACT `description` adapter | Yes |
| `ports` | Component | Singleton | IP-XACT port definitions | Yes |
| `sv` | Component, Design | Optional singleton | Digest-indexed `.sv` annotation | Yes; Deletable |

### Storage Format Inside `.spec`
Persisted sections use the standard annotation structure within the `.spec` archive:

```text
annotations/entity-sections/index.json
annotations/entity-sections/sv/<section-id>.sv
```

- `index.json`: Records section ID, type, version, parent reference, media type, relative file path, and SHA-256 digest.
- Deleting a parent Component or Design automatically removes all attached section files.
- SystemVerilog text is normalized to UTF-8 with LF line endings.
- Files larger than 256 KiB are rejected; empty module bodies are valid.

### Section Mutation Operations
Mutations execute through revision-checked transaction commands:
- `upsert_entity_section`: Creates or updates a section.
- `delete_entity_section`: Removes an optional section (such as `sv`).

Example `upsert_entity_section` payload:
```json
{
  "type": "upsert_entity_section",
  "owner": {
    "document_id": "alu_core",
    "entity_kind": "component",
    "entity_id": "alu"
  },
  "section_type": "sv",
  "type_version": 1,
  "payload": {
    "content": "assign result = a + b;\n"
  }
}
```

---

## 4. Spec Service Revisions and Approval Modes

The Spec service enforces strict transactional safety for all modifications.

### Document Key Tokens
- Opening or creating a package returns its stable `owner_document_key`.
- The key binds browser views and AI Assistant conversations to one exact file path. It identifies the file; it is not a designer identity.
- Opening a different document in Spec Editor never changes the target of an existing bound conversation.

### Shared hosting and edit access

Set `spec_editor.spec_root` in the shared service configuration, or pass
`--spec-root PATH` to the launcher or standalone Spec service. A flag has higher
priority than configuration. Configuration paths are relative to the configuration
file; flag paths are relative to the launch directory. The repository default is
`../specs` relative to `config/services.json`.

The root is the picker boundary. **Up** stops there, and **Spec root** returns
there. Typed paths and direct API requests have the same boundary. Symbolic links
below the root are rejected. Stored bindings outside a newly selected root are
unavailable. The service never moves files when the root changes.

Each Spec Editor tab selects its own file. Refresh restores that selection. A
duplicated tab receives a separate edit context. If the file is already in use,
the duplicate opens read-only. Read-only opening does not change the saved file.
Opening a writable legacy package can normalize missing or duplicate names within
its directory, while preserving hardware IDs.

**Create Copy** suggests a copy name and filename beside the source. Use **Change location** to select another folder, or **More options** to enter an exact file path. It copies the saved source, embedded assets, annotations, Circuit
layout, and timing. It preserves internal IDs and creates a different file
binding. It does not copy Activity history, pending proposals, external artifacts,
or Assistant history. Existing destinations are never replaced. If an inline
draft is open, the copy opens separately and the original draft remains in its tab.

Spec Editor and Circuit Designer renew edit participation every 30 seconds.
Access expires five minutes after the last renewal. Linked Circuit Designer views, open Assistant
views, and queued or running jobs can retain participation. Use **Release
editing** in the Spec status bar to release this tab's participation. Closing
only the browser tab also releases its participation. **File → Close Spec**
ends the full editing context. Save or cancel a Spec Editor draft before closing.
A read-only tab closes locally.

The read-only notice shows which applications hold access and the remaining
time. Select **Resume editing** to acquire free access. If the Spec is in use,
select **Take over editing** and confirm the current participants. Takeover ends
the previous context immediately. Its private drafts remain in their original
views. The Spec service rejects saves with the ended access, including writes
from any jobs still running. Use **Create Copy…** to work
from a separate copy of the saved revision.

Document HTTP requests must select `service_document_key`; the legacy
`owner_document_key` alias remains accepted. There is no shared active-file
fallback. A document ID alone is accepted only when one in-root file matches.
Writes also send `X-Spec-Edit-Context` and `X-Spec-Participant`. Event stream URLs
can carry `edit_context_id` and `edit_participant_id` query parameters.

`GET /documents/view` includes `activity.pending_review_count`. The Spec service
counts pending Activity proposals and ready AI Assistant submissions across the
complete history. A proposal ID is counted once. This field is independent of
the paginated submission history and does not change the saved Spec.

| Endpoint | Behavior |
| --- | --- |
| `POST /documents/open` | Returns the snapshot and `edit_access`; accepts context and participant IDs to resume the same work. |
| `POST /documents/create` | Creates a new file and returns edit access. Stable request IDs recover creation receipts. |
| `POST /documents/copy` | Takes a source key, expected saved revision, destination, title, and request ID. Retries return the original copy. |
| `GET /documents/copy-suggestion` | Suggests an available filename and Spec name in the source directory. |
| `POST /documents/edit-access/status` | Reports edit mode, active participant labels, expiry, and how the caller's context ended when known. |
| `POST /documents/edit-access/acquire` | Returns edit access, or read-only when another context holds the file. |
| `POST /documents/edit-access/takeover` | Replaces the active context after matching `expected_context_fence` to the current grant. A changed grant returns HTTP 409. |
| `POST /documents/edit-access/renew` | Renews a valid participant; expired access returns HTTP 423. |
| `POST /documents/edit-access/release` | Releases only the specified participant. |
| `POST /documents/edit-access/end-session` | Ends all participation in the caller’s editing context. Retries cannot revoke a successor context. |

Spec names are unique per directory. Shared lists show root-relative paths to
distinguish matching names. Artifacts and generated output use the file-specific
`<file>.spec.artifacts/` directory. The configured Activity scratch root retains
the service job database and immutable input snapshots.

### Approval Policies

```mermaid
stateDiagram-v2
    [*] --> Automatic: Default Policy
    [*] --> Restricted: --require-designer-approval

    state Automatic {
        SubmitProposal --> ValidateHash: Verify Revision Hash
        ValidateHash --> CommitSave: Valid & Current
        CommitSave --> EmitReceipt: Return Saved Revision
        ValidateHash --> RejectDraft: Stale or Invalid
    }

    state Restricted {
        SubmitDraft --> StageProposal: Stage in Spec Service
        StageProposal --> ReviewGate: Await Designer in Spec Editor
        ReviewGate --> CommitSave2: Designer Clicks Accept
        ReviewGate --> DiscardDraft: Designer Clicks Discard
    }
```

The Spec service supports two execution policies:
1. **Automatic Policy (Default)**:
   - Valid proposals apply and save immediately to the `.spec` package.
   - The Spec service checks schema, scope, references, and the base revision hash.
   - The client receives an atomic write receipt with the new revision hash.
2. **Restricted Policy (`--require-designer-approval`)**:
   - The Spec service stages the proposal and returns `approval_required`.
   - The proposal appears as a pending review card in Spec Editor.
   - The designer clicks **Accept** to commit the change or **Discard** to reject it.

### Launching with Approval Modes
To run the Spec service with designer approval required:

```bash
uv run spec2gds-spec-service --require-designer-approval
# Or with the combined launcher:
bash scripts/serve-all.sh start --require-designer-approval
```

### Stale Revision Protection
- Every transaction includes `base_source_revision_hash`.
- If another client or tool modifies the file first, the hashes do not match.
- The service rejects the stale transaction with HTTP 409 Conflict.
- The client must read the fresh context before submitting a new candidate.

## Diagnostic sample Activity

Use **Options → Export target details (JSON)** on a Component or Design. This runs
the sample `reference.spec_summary` Activity, version `2.0.0`, against the saved
Spec. Unsaved drafts are excluded.

The JSON file contains all source Sections for the selected target and its
dependencies. This includes metadata, nested narrative, tables, protocol data,
and SystemVerilog content. The export does not run RTL validation or change source.

Open the **Activity** toolbar tab and use **Download JSON** on **Target Section details**.
The artifact role is `spec.summary` and remains visible in Technical details.
The export records the snapshot and source revision. Downloads remain bound to
the same Spec.

Options lists each compatible Activity directly. It keeps availability warnings
and disabled reasons. An empty menu shows **No options available**.

### Release validation note

The release checks require fast, scoped integration, and regression profiles.
Follow [the testing strategy](testing-strategy.md) for profile selection,
prerequisites, and evidence. Keep test output under an ignored repository
`TEMP_` directory. Missing required tools or credentials make a profile
incomplete.

## Content actions and catalog import

Use the right-side **Options** menu for saved-content actions. The Overview section provides **Edit overview text…** to author and update specification architecture and overview notes. Collection menus add Components and Designs. Component and Design menus provide Verify, Activities, and Delete. Parameter, port, and instance rows use the same menu pattern. Save, Cancel, input fields, and top toolbar shortcuts remain visible.

Select **Components → Options → Import from catalog…** to open the **Component
library**. Search for a Functional Component and select a uArch Implementation
and Release. Inspect the interface, defaults, usage, and published evidence.
Select **Import into Spec**. The Spec service checks the import and adds an
editable local Component when the check passes. If there is a name conflict,
select **Import as a renamed copy**, resolve the reported names, and select
**Import into Spec** again. Place an Instance separately from the Design's
Options menu. Verification of the local Component uses the current saved Spec.

**Options → Generate RTL** checks the saved revision and runs Verilator verification before starting the Activity. A separate Verify action is available. Source changes and unsaved draft text do not start lint. Generation uses saved source and preserves private drafts. Failed checks show target diagnostics and do not start a job.

The [Spec Catalog service guide](../spec_catalog_service/README.md) lists startup commands and configuration. Store temporary output under the repository's ignored `temp/TEMP_*` directories.
