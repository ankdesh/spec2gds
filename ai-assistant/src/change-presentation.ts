/** Read-only display projections. Exact artifacts and previews stay in storage. */
import { isRecord, type PresentedChange, type ProposalPresentation, type ProposalReview } from "./types.js";

export const displayLabel = (value: string): string => value.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase());
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown): string => typeof value === "string" ? value : "";

/** Display useful service messages, without printing diagnostic envelopes. */
export function readableDiagnostic(value: unknown, fallback = "The changes need attention."): string {
  if (isRecord(value)) {
    for (const key of ["message", "details", "detail", "reason"]) {
      if (value[key]) return readableDiagnostic(value[key], fallback);
    }
    return fallback;
  }
  if (typeof value !== "string" || !value.trim()) return fallback;
  if (/^\s*[\[{]/.test(value)) {
    try { return readableDiagnostic(JSON.parse(value), fallback); } catch { return fallback; }
  }
  return value.replace(/sha256:[\w.-]+/g, "the saved revision");
}

export function readableProposalError(error: ProposalReview["error"]): string {
  const messages: Record<string, string> = {
    STALE_REVISION: "The Spec or Circuit changed. Review the current source before retrying.",
    SERVICE_LOCKED: "The source is being edited. Try again when it is available.",
    SERVICE_UNAVAILABLE: "The service is unavailable. Try again when it is available.",
    SERVICE_CONTRACT_ERROR: "The service could not check this proposal.",
    INTERNAL_ERROR: "The proposal could not be prepared. See the developer logs for the cause.",
  };
  return error ? messages[error.error_code] ?? readableDiagnostic(error.details, "The proposal was not accepted.") : "";
}

const hiddenFields = new Set(["id", "document_id", "entity_id", "section_id", "block_id", "row_id", "cell_id", "table_id", "operation_id", "proposal_id", "session_id", "source_revision_hash", "base_source_revision_hash", "candidate_source_revision_hash", "owner_document_key", "artifactDigest", "schema_version", "type_version", "schema_path", "reference_anchor", "presence", "available_section_types", "editable", "edit", "actions", "entity_ref", "entity_refs", "target", "ref", "source_binding"]);

/** Omit transport metadata, retain hardware IDs/names and every content field. */
function displayValue(value: unknown, names: ReadonlyMap<string, string> = new Map(), field = ""): unknown {
  if (Array.isArray(value)) return value.map(item => displayValue(item, names, field));
  if (!isRecord(value)) return value;
  // A2UI cells carry the content alongside editing and provenance metadata.
  if (Object.hasOwn(value, "value") && (Object.hasOwn(value, "display_text") || Object.hasOwn(value, "editable"))) return value.value;
  if (typeof value.terminal_id === "string" && (value.kind === "instance" || value.kind === "boundary")) {
    const port = names.get(value.terminal_id) ?? value.terminal_id;
    const slice = isRecord(value.slice) ? value.slice : undefined;
    const bits = typeof slice?.lsb === "number" && typeof slice.width === "number"
      ? `[${slice.lsb + slice.width - 1}:${slice.lsb}]` : "";
    if (value.kind === "instance" && typeof value.instance_id === "string") {
      const pin = names.get(`${value.instance_id}:${value.terminal_id}`) ?? (names.has(`${value.instance_id}:`) ? value.terminal_id : port);
      return `${names.get(value.instance_id) ?? value.instance_id} › ${pin}${bits}`;
    }
    if (value.kind === "boundary") return port + bits;
  }
  const used = new Set<string>();
  return Object.fromEntries(Object.entries(value).filter(([key]) => !hiddenFields.has(key) && !(key === "display_name" && Object.hasOwn(value, "family") && Object.hasOwn(value, "name"))).map(([key, item]) => {
    const baseLabel = (field === "terminal_placements" && key.includes(":")
      ? [names.get(key.split(":")[0]!), names.get(key) ?? names.get(key.split(":").at(-1)!)].filter(Boolean).join(" › ")
      : names.get(key)) || displayLabel(key);
    let label = baseLabel, count = 2;
    while (used.has(label)) label = `${baseLabel} (${count++})`;
    used.add(label);
    const resolved = typeof item === "string" && ["component_id", "instance_id", "terminal_id", "net_id"].includes(key)
      ? names.get(item) ?? `Unavailable ${key.replace("_id", "")}` : displayValue(item, names, key);
    return [field === "position" ? key.toUpperCase() : key === "width" && "x" in value && "height" in value ? "Canvas width" : label, resolved];
  }));
}

function changeKind(label: string, path: string, before: unknown, after: unknown): PresentedChange["kind"] {
  if (typeof before !== "string" && typeof after !== "string") return "value";
  if (/systemverilog|\bsv\b|source code/i.test(label + " " + path)) return "code";
  return /narrative|description|content|text/i.test(label + " " + path) || [before, after].some(value => typeof value === "string" && value.includes("\n")) ? "text" : "value";
}

type GroupedChange = { group: string; change: PresentedChange };
type EditorField = { label: string; value: unknown; kind?: PresentedChange["kind"] };

function cellText(value: unknown): string {
  if (!isRecord(value) || value.presence === "absent") return "";
  if (typeof value.value === "boolean") return value.value ? "Yes" : "No";
  return text(value.display_text) || String(value.value ?? "");
}

function fieldValues(entries: Array<[string, unknown]>): Record<string, unknown> {
  return Object.fromEntries(entries.filter(([, value]) => value !== "" && value !== null && value !== undefined));
}

function editorRow(table: Record<string, unknown>, row: Record<string, unknown>): Record<string, unknown> {
  const cells = isRecord(row.cells) ? row.cells : {};
  if (!["component_ports", "component_port"].includes(text(table.kind))) {
    return fieldValues(rows(table.columns).map(column => [text(column.label), cellText(cells[text(column.key)])]));
  }
  const value = (key: string) => cellText(cells[key]);
  const family = value("family");
  const definition = family === "transactional"
    ? [value("initiative"), value("transaction_kind"), value("custom_kind"), value("bus_width") && `width ${value("bus_width")}`]
    : [value("direction"), family === "structured" ? "Packed struct" : value("range")];
  return fieldValues([
    ["ID", value("name")], ["Family", family], ["Definition", definition.filter(Boolean).join(" · ")],
    ["Description", value("description")],
  ]);
}

function narrativeText(block: Record<string, unknown>): string {
  const inline = rows(block.inlines).map(item => text(item.text) || text(item.label)).join("");
  const table = Array.isArray(block.rows) ? block.rows.filter(Array.isArray).map(row => row.join(" · ")) : [];
  const children = rows(block.children).map(narrativeText).filter(Boolean);
  const list = block.type === "list" ? children.map((item, index) => `${block.ordered ? `${index + 1}.` : "•"} ${item}`) : children;
  return [inline || text(block.text), text(block.caption) || text(block.alt_text), ...table, ...list].filter(Boolean).join("\n");
}

function editorFields(section: Record<string, unknown> | undefined): Map<string, EditorField> {
  const fields = new Map<string, EditorField>();
  if (!section) return fields;
  const add = (key: string, label: string, value: unknown, kind?: PresentedChange["kind"]) => {
    if (value !== "" && value !== null && value !== undefined) fields.set(key, { label, value, kind });
  };
  add("title", "Name", text(section.title));
  const hiddenFacts = new Set(["VLNV", "Vendor", "Library", "Name", "Version", "Display name", "Short description"]);
  for (const fact of rows(section.facts)) {
    const label = text(fact.label);
    if (label && !hiddenFacts.has(label)) add(`fact:${label}`, label, cellText(fact));
  }
  for (const table of rows(section.tables)) {
    for (const row of rows(table.rows)) {
      const value = editorRow(table, row);
      const cells = isRecord(row.cells) ? row.cells : {};
      const name = cellText(cells.name);
      if (Object.keys(value).length) add(`row:${table.table_id}:${row.row_id}`,
        [text(table.title), name].filter(Boolean).join(" › "), value);
    }
  }
  for (const block of rows(section.narrative)) {
    // Port, Instance and connection rows already describe the topology.
    if (block.type === "live_view") continue;
    add(`narrative:${block.block_id}`, "Narrative", narrativeText(block), "text");
  }
  for (const content of rows(section.content_sections)) {
    if (content.section_type === "text" || content.section_type === "ports") continue;
    const payload = isRecord(content.payload) ? content.payload : {};
    if (content.section_type === "sv") add(`content:${content.section_id}`, "SystemVerilog", text(payload.content), "code");
    else if (typeof payload.content === "string") add(`content:${content.section_id}`, text(content.title) || "Section", payload.content, "text");
  }
  return fields;
}

/** Compare the same document projection that supplies the Spec Editor. */
function editorSpecChanges(before: unknown[], after: unknown[], rawDiff: unknown): GroupedChange[] {
  const oldSections = new Map(rows(before).map(section => [text(section.section_id), section]));
  const nextSections = new Map(rows(after).map(section => [text(section.section_id), section]));
  const output: GroupedChange[] = [];
  for (const id of new Set([...nextSections.keys(), ...oldSections.keys()])) {
    const oldSection = oldSections.get(id), nextSection = nextSections.get(id), section = nextSection ?? oldSection!;
    const kind = isRecord(section.entity_ref) ? text(section.entity_ref.entity_kind) : "";
    const group = `${["component", "design"].includes(kind) ? displayLabel(kind) + " · " : ""}${text(section.title)}`;
    const oldFields = editorFields(oldSection), nextFields = editorFields(nextSection);
    for (const key of new Set([...nextFields.keys(), ...oldFields.keys()])) {
      const old = oldFields.get(key), next = nextFields.get(key), field = next ?? old!;
      if (JSON.stringify(old?.value) === JSON.stringify(next?.value)) continue;
      let beforeValue = old?.value ?? null, afterValue = next?.value ?? null;
      if (isRecord(beforeValue) && isRecord(afterValue)) {
        const oldRow = beforeValue, nextRow = afterValue;
        const changed = new Set([...Object.keys(oldRow), ...Object.keys(nextRow)].filter(name => oldRow[name] !== nextRow[name]));
        beforeValue = Object.fromEntries(Object.entries(oldRow).filter(([name]) => changed.has(name)));
        afterValue = Object.fromEntries(Object.entries(nextRow).filter(([name]) => changed.has(name)));
      }
      const label = `${group} › ${field.label}`;
      output.push({ group, change: { id: `editor-${output.length}`, label,
        change: !old ? "added" : !next ? "removed" : "changed",
        kind: field.kind ?? changeKind(label, "", beforeValue, afterValue),
        before: beforeValue, after: afterValue, beforeAvailable: true, afterAvailable: true } });
    }
  }
  for (const item of rows(rawDiff).filter(item => item.path === "$.title")) {
    output.unshift({ group: "Spec", change: { id: "spec-title", label: "Spec name", change: "changed", kind: "value",
      before: item.before, after: item.after, beforeAvailable: "before" in item, afterAvailable: "after" in item } });
  }
  return output;
}

function specChanges(review: ProposalReview): Array<{ group: string; change: PresentedChange }> {
  const preview = review.preview ?? {};
  if (preview.status !== "invalid" && preview.status !== "stale" && Array.isArray(preview.diff)
      && Array.isArray(preview.current_sections) && Array.isArray(preview.candidate_sections)) {
    return editorSpecChanges(preview.current_sections, preview.candidate_sections, preview.diff);
  }
  const changes = rows(preview.diff);
  return changes.filter(item => {
    const path = text(item.path), leaf = path.split(".").at(-1) ?? "";
    return !path.includes(".options.") && !(path.includes("-ports]") && path.includes(".cells.display_name.")) && !hiddenFields.has(leaf) && !(leaf === "display_text" && changes.some(other => other.path === path.replace(/display_text$/, "value")));
  }).flatMap((item, index) => {
    const path = text(item.path);
    const field = /\.cells\.([^.[\]]+)\.(?:value|display_text)$/.exec(path)?.[1];
    const leaf = path.split(".").at(-1) || "Section";
    let label = text(item.label) || (leaf.includes("[") ? "Section" : displayLabel(leaf));
    const source = isRecord(item.after) ? item.after : isRecord(item.before) ? item.before : {};
    // The service's generic path suffix for whole keyed records contains storage
    // identities. Use the record's document title or port name instead.
    if (path.endsWith("]") && ["section_id", "table_id", "row_id", "block_id"].some(key => Object.hasOwn(source, key))) {
      if (typeof source.level === "number" && typeof source.title === "string") {
        const kind = isRecord(source.entity_ref) ? text(source.entity_ref.entity_kind) : "";
        label = `${["component", "design"].includes(kind) ? displayLabel(kind) + " · " : ""}${source.title}`;
      } else {
        const context = label.split(" › ").slice(0, -1);
        const nameCell = isRecord(source.cells) && isRecord(source.cells.name) ? source.cells.name : {};
        const name = text(source.title) || text(nameCell.value) || text(nameCell.display_text);
        if (name && context.at(-1) !== name) context.push(name);
        label = context.join(" › ") || "Section";
      }
    }
    if (field) label = label.replace(/(?:Value|Display text)$/i, displayLabel(field));
    const parts = label.split(" › ");
    const group = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join(" › ") : label;
    const change: PresentedChange = { id: `change-${index}`, label, change: item.change === "added" || item.change === "removed" ? item.change : "changed",
      kind: changeKind(label, path, item.before, item.after), before: displayValue(item.before), after: displayValue(item.after),
      beforeAvailable: Object.hasOwn(item, "before"), afterAvailable: Object.hasOwn(item, "after") };
    if (source.section_type === "sv") {
      const old = isRecord(item.before) && isRecord(item.before.payload) ? item.before.payload.content : null;
      const next = isRecord(item.after) && isRecord(item.after.payload) ? item.after.payload.content : null;
      if (typeof old === "string" || typeof next === "string") { change.before = old; change.after = next; change.kind = "code"; }
    }
    const oldSections = rows(isRecord(item.before) ? item.before.content_sections : undefined);
    const nextSections = rows(isRecord(item.after) ? item.after.content_sections : undefined);
    if (!oldSections.length && !nextSections.length) return [{ group, change }];
    for (const side of ["before", "after"] as const) if (isRecord(change[side])) delete change[side]["Content sections"];
    const sectionIds = [...new Set([...oldSections, ...nextSections].map(section => text(section.section_id)))];
    return [{ group, change }, ...sectionIds.map((id, sectionIndex) => {
      const old = oldSections.find(section => section.section_id === id), next = nextSections.find(section => section.section_id === id), section = next ?? old!;
      const before = isRecord(old?.payload) ? old.payload.content ?? old.payload : null;
      const after = isRecord(next?.payload) ? next.payload.content ?? next.payload : null;
      const sectionLabel = `${label} › ${section.section_type === "sv" ? "SystemVerilog" : text(section.title) || "Section"}`;
      return { group, change: { id: `change-${index}-section-${sectionIndex}`, label: sectionLabel,
        change: !old ? "added" : !next ? "removed" : "changed", kind: section.section_type === "sv" && (typeof before === "string" || typeof after === "string") ? "code" : "value",
        before: displayValue(before), after: displayValue(after), beforeAvailable: change.beforeAvailable, afterAvailable: change.afterAvailable } as PresentedChange };
    })];
  });
}

function circuitChanges(review: ProposalReview): GroupedChange[] {
  const preview = review.preview ?? {}, diff = isRecord(preview.diff) ? preview.diff : {};
  const before = isRecord(preview.base_document) ? preview.base_document : null;
  const afterValue = preview.candidate ?? (isRecord(preview.snapshot) ? preview.snapshot.document : undefined);
  const after = isRecord(afterValue) ? afterValue : null;
  const names = new Map<string, string>();
  for (const document of [before, after]) {
    if (!document) continue;
    const design = isRecord(document.design) ? document.design : {};
    const components = new Map(rows(document.components).map(component => [component.id, component]));
    for (const instance of rows(design.instances)) {
      const component = components.get(instance.component_id);
      if (typeof instance.id !== "string" || !component) continue;
      names.set(`${instance.id}:`, "");
      for (const parameter of rows(component.parameters)) {
        if (typeof parameter.id === "string" && typeof parameter.label === "string") names.set(parameter.id, parameter.label);
      }
      for (const port of rows(component.terminals)) {
        if (typeof port.id === "string" && typeof port.label === "string") names.set(`${instance.id}:${port.id}`, port.label);
      }
    }
    for (const item of [...rows(document.components), ...rows(design.instances), ...rows(design.nets), ...rows(design.boundary_terminals)]) {
      if (typeof item.id === "string" && typeof item.label === "string") names.set(item.id, item.label);
      for (const terminal of rows(item.terminals)) if (typeof terminal.id === "string" && typeof terminal.label === "string") names.set(terminal.id, terminal.label);
    }
  }
  const visibleFields: Record<string, string[]> = {
    component: ["label", "terminals", "parameters"],
    instance: ["label", "component_id", "parameter_values"],
    net: ["label", "endpoints"],
    boundary_terminal: ["label", "direction", "width", "struct_type", "struct_bindings", "struct_members"],
  };
  const pick = (item: Record<string, unknown>, keys: string[]) =>
    fieldValues(keys.map(key => [key, item[key]]));
  const terminal = (item: Record<string, unknown>) =>
    pick(item, visibleFields.boundary_terminal!);
  function visibleItem(kind: string, item: Record<string, unknown>): Record<string, unknown> {
    const visible = pick(item, visibleFields[kind] ?? []);
    if (kind === "component") {
      visible.terminals = rows(item.terminals).filter(port => !port.member_of).map(terminal);
      visible.parameters = rows(item.parameters).map(parameter => pick(parameter, ["label", "default", "options"]));
    }
    if (kind === "instance" && typeof item.component_id === "string") {
      visible.component = names.get(item.component_id) ?? "Unavailable Component";
      delete visible.component_id;
    }
    if (isRecord(visible.parameter_values) && !Object.keys(visible.parameter_values).length) delete visible.parameter_values;
    return visible;
  }
  const find = (document: Record<string, unknown> | null, kind: string, id: string): unknown => {
    if (!document) return undefined;
    if (kind === "document") return { label: document.label };
    if (kind === "layout" || kind === "timing") return document[kind];
    const design = isRecord(document.design) ? document.design : {};
    const source = kind === "component" ? document.components : design[{ instance: "instances", net: "nets", boundary_terminal: "boundary_terminals" }[kind] ?? ""];
    const item = rows(source).find(row => row.id === id);
    if (!item) return null;
    if (kind !== "boundary_terminal") return visibleItem(kind, item);
    const connections = rows(design.nets).flatMap(net => {
      const endpoints = rows(net.endpoints);
      const connected = endpoints.some(endpoint => endpoint.kind === "boundary" && endpoint.terminal_id === id);
      return connected ? [{ net: text(net.label) || text(net.id), endpoints }] : [];
    });
    return { ...visibleItem(kind, item), ...(connections.length ? { connections } : {}) };
  };
  const output: Array<{ group: string; change: PresentedChange }> = [];
  const append = (kind: string, id: string, change: PresentedChange["change"], old: unknown, next: unknown, field = "") => {
    const group = kind === "layout" ? "Placement" : kind === "timing" ? "Timing" : kind === "document" ? "Circuit" : `${displayLabel(kind)} · ${names.get(id) ?? "Unnamed"}`;
    const label = field ? `${group} › ${displayLabel(field)}` : group;
    output.push({ group, change: { id: `change-${output.length}`, label, change, kind: changeKind(label, field, old, next),
      before: displayValue(old, names, field), after: displayValue(next, names, field), beforeAvailable: before !== null, afterAvailable: after !== null } });
  };
  function appendPlacement(id: string, old: Record<string, unknown>, next: Record<string, unknown>) {
    for (const field of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (JSON.stringify(old[field]) === JSON.stringify(next[field])) continue;
      if (field === "net_routes") {
        const changed = [...new Set([...Object.keys(isRecord(old[field]) ? old[field] : {}), ...Object.keys(isRecord(next[field]) ? next[field] : {})])]
          .filter(key => JSON.stringify((old[field] as Record<string, unknown> | undefined)?.[key])
            !== JSON.stringify((next[field] as Record<string, unknown> | undefined)?.[key]));
        if (changed.length) append("layout", id, "changed", null, changed.map(key => names.get(key) ?? "Unnamed net"), "routes updated");
      } else {
        const before = displayValue(old[field], names, field), after = displayValue(next[field], names, field);
        if (isRecord(before) && isRecord(after)) {
          const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
          if (!keys.length) continue;
          append("layout", id, "changed",
            Object.fromEntries(keys.filter(key => key in before).map(key => [key, before[key]])),
            Object.fromEntries(keys.filter(key => key in after).map(key => [key, after[key]])), field);
        } else append("layout", id, "changed", old[field] ?? null, next[field] ?? null, field);
      }
    }
  }
  for (const change of ["added", "removed", "changed"] as const) {
    for (const item of rows(diff[change])) {
      const kind = text(item.kind), id = text(item.id), old = find(before, kind, id), next = find(after, kind, id);
      if (kind === "layout" && change === "changed" && isRecord(old) && isRecord(next)) {
        appendPlacement(id, old, next);
      } else if (change === "changed" && isRecord(old) && isRecord(next)) {
        for (const field of [...new Set([...Object.keys(old), ...Object.keys(next)])].sort()) {
          if (!hiddenFields.has(field) && JSON.stringify(old[field]) !== JSON.stringify(next[field])) append(kind, id, change, old[field] ?? null, next[field] ?? null, field);
        }
      } else append(kind, id, change, old ?? null, next ?? null);
    }
  }
  // Some services report changed connections without repeating the net in changed.
  for (const id of Array.isArray(diff.connections_changed) ? diff.connections_changed : []) {
    if (typeof id !== "string" || [...rows(diff.added), ...rows(diff.removed), ...rows(diff.changed)].some(item => item.kind === "net" && item.id === id)) continue;
    const old = find(before, "net", id), next = find(after, "net", id);
    append("net", id, "changed", isRecord(old) ? old.endpoints : null, isRecord(next) ? next.endpoints : null, "connections");
  }
  return output;
}

export function presentationFor(review: ProposalReview): ProposalPresentation {
  const groups = new Map<string, PresentedChange[]>();
  for (const item of review.domain === "spec" ? specChanges(review) : circuitChanges(review)) groups.set(item.group, [...groups.get(item.group) ?? [], item.change]);
  const diagnostics = Array.isArray(review.diagnostics) ? review.diagnostics : review.diagnostics ? [review.diagnostics] : [];
  const validation = rows(review.preview?.section_validation).flatMap(section => Array.isArray(section.diagnostics) ? section.diagnostics : []);
  const summary = text(review.artifact.summary) || (groups.size ? `Changes to ${[...groups.keys()].join(", ")}.` : "No content changes reported.");
  return {
    summary: summary.length > 300 ? summary.split("\n")[0]!.slice(0, 300) + "…" : summary,
    rationale: text(review.artifact.rationale), assumptions: Array.isArray(review.artifact.assumptions) ? review.artifact.assumptions.filter((value): value is string => typeof value === "string") : [],
    warnings: [...new Set([...diagnostics, ...validation].map(value => readableDiagnostic(value)))],
    previewAvailable: review.preview !== null && (review.domain === "spec" ? Array.isArray(review.preview.diff) : isRecord(review.preview.diff)),
    errorMessage: readableProposalError(review.error), saved: hasSavedReceipt(review),
    groups: [...groups].map(([label, changes]) => ({ label, changes })),
  };
}

export function hasSavedReceipt(review: ProposalReview): boolean {
  const receipt = isRecord(review.serviceResult) ? review.serviceResult : {};
  return review.state === "applied" && (!receipt.proposal_id || receipt.proposal_id === review.proposalId)
    && typeof (review.domain === "spec" ? receipt.source_revision_hash : receipt.revision) === "string"
    && Boolean(review.domain === "spec" ? receipt.source_revision_hash : receipt.revision);
}
