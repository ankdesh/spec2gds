/** Source-binding wire contract and callback admission checks.
 * A binding identifies the owner revision and writable projection capabilities;
 * it is not permission for an arbitrary client URL to mutate source. Keep token
 * exchange and callback policy in host/service adapters. */
import type { CircuitDocument, CircuitSnapshot, Diagnostic } from "./types.generated";

export type SourceEditParticipantKind =
  | "spec_editor"
  | "assistant"
  | "circuit_designer"
  | "activity"
  | "unknown";

export interface SourceEditParticipant {
  kind: SourceEditParticipantKind;
  label: string;
  acquired_at: number;
  last_seen_at: number;
  expires_at: number;
}

export interface SourceEditHolder {
  context_fence: string;
  expires_at: number;
  seconds_remaining: number;
  participants: SourceEditParticipant[];
}

export interface SourceEditAccessStatus {
  mode: "edit" | "read_only";
  expires_at?: number;
  holder?: SourceEditHolder | null;
  other_participants?: number;
  ended_reason?: string;
  ended_by_label?: string;
}

/** Public metadata for an ephemeral Circuit session backed by a `.spec` design. */
export interface CircuitSourceBindingV1 {
  schema_version: 1;
  binding_id: string;
  source_document_id: string;
  source_name?: string;
  source_entity_name?: string;
  /** Display context for an internal Design, including direct Design launches. */
  enclosing_component?: { entity_id: string; name: string };
  source_owner_document_key?: string;
  /** Public Spec service identity used for cross-editor navigation grouping. */
  source_service_url?: string;
  source_entity: {
    document_id: string;
    entity_id: string;
    entity_kind: "component" | "design";
  };
  editable_design_id?: string;
  has_sv?: boolean;
  component_definition_locked?: boolean;
  pending_internal_design?: boolean;
  sv_choice_required?: boolean;
  base_source_revision_hash: string;
  writable: boolean;
  capabilities: string[];
  omitted_bus_items: string[];
  omitted_ports: string[];
  message?: string;
}

export interface SystemVerilogSection {
  section_id: string;
  content: string;
}

export type InstanceImplementation = {
  component_id: string;
  component_name: string;
  source_revision_hash: string;
  can_edit: boolean;
} & (
  | { kind: "systemverilog"; section: SystemVerilogSection }
  | { kind: "internal_design" | "fsm" | "unimplemented"; section?: never }
);

export interface SystemVerilogSave {
  request_id: string;
  base_source_revision_hash: string;
  lease_id: string;
  content: string;
  replace_existing?: "internal_design" | "fsm";
}

export interface SystemVerilogSaveResult {
  accepted: boolean;
  source_revision_hash: string;
  diagnostics: Diagnostic[];
  section?: SystemVerilogSection;
  binding?: CircuitSourceBindingV1;
  snapshot?: CircuitSnapshot;
}

export function isSystemVerilogSection(value: unknown): value is SystemVerilogSection {
  return isRecord(value) && typeof value.section_id === "string" && typeof value.content === "string";
}

export function isInstanceImplementation(value: unknown): value is InstanceImplementation {
  if (!isRecord(value) || typeof value.component_id !== "string"
    || typeof value.component_name !== "string" || typeof value.source_revision_hash !== "string"
    || typeof value.can_edit !== "boolean") return false;
  return value.kind === "systemverilog" ? isSystemVerilogSection(value.section)
    : ["internal_design", "fsm", "unimplemented"].includes(String(value.kind))
      && value.section === undefined;
}

export interface SharedInterfaceApproval {
  revision: string;
  affected_instances: string[];
}

/** Provider response shared by source resolve, preview, and commit callbacks. */
export interface CircuitSourceSyncResult {
  accepted: boolean;
  source_revision_hash: string;
  document?: CircuitDocument;
  diagnostics: Diagnostic[];
  impact?: Record<string, unknown>;
  shared_interface_approval?: SharedInterfaceApproval;
  binding?: CircuitSourceBindingV1;
}

/** Browser-facing result after the Circuit service reconciles a provider response. */
export interface CircuitSourceSyncResponse extends CircuitSourceSyncResult {
  binding?: CircuitSourceBindingV1;
  snapshot?: CircuitSnapshot;
  lease?: import("./types.generated").EditLease;
}

export interface CircuitCatalogCapabilities {
  schema_version?: number;
  categories?: string[];
  implementations?: string[];
  functional_statuses?: string[];
  hierarchy_supported?: boolean;
  hierarchy_categories?: string[];
  exact_release_categories?: string[];
}

export interface CircuitCatalogDefaultRelease {
  id: string;
  category: string;
  key: string;
  version: string;
  package_sha256: string;
  implementation_id?: string | null;
  implementation_name?: string | null;
  implementation?: string | null;
  functional_status?: string | null;
}

export interface CircuitCatalogFunctionalComponentItem {
  id: string;
  name: string;
  category: string;
  summary: string;
  contract_version: string;
  implementation_count: number;
  default_release?: CircuitCatalogDefaultRelease | null;
}

export interface CircuitCatalogUArchImplementation {
  id: string;
  name: string;
  notes?: string | null;
  is_default: boolean;
  release: {
    id: string;
    category: string;
    key: string;
    version: string;
    package_sha256: string;
  };
  functional_status: string;
  evidence_count?: number;
}

export interface CircuitCatalogFunctionalComponentDetail {
  id: string;
  name: string;
  category: string;
  summary: string;
  contract_version: string;
  contract?: Record<string, unknown>;
  narrative?: string;
  default_implementation_id?: string | null;
  implementations: CircuitCatalogUArchImplementation[];
}

export interface CircuitCatalogComponentSummary {
  key: string;
  vlnv: string;
  id: string;
  category: string;
  version: string;
  summary: string;
  implementation: string;
  implementation_kind?: string;
  functional_status: string;
}

export interface CircuitCatalogVersionDetails {
  key: string;
  vlnv: string;
  id: string;
  category: string;
  version: string;
  summary: string;
  implementation: string;
  implementation_kind?: string;
  package_sha256: string;
  functional_status: string;
  ports?: Array<{ name: string; direction: string; width?: number | string | null; style?: string }>;
  parameters?: Array<{ name: string; value: string }>;
  metadata?: Record<string, unknown>;
}

export interface CircuitCatalogImportRequestPayload {
  component_key: string;
  version: string;
  package_sha256: string;
  expected_source_revision_hash?: string;
  renames?: Record<string, string>;
  renamed_copy?: boolean;
  functional_component_id?: string | null;
  contract_version?: string | null;
  implementation_id?: string | null;
  selected_via_default?: boolean | null;
}

export interface CircuitCatalogImportPreview {
  can_import: boolean;
  reused: boolean;
  root: { document_id: string; entity_kind: string; entity_id: string };
  conflicts: Array<{ entity_kind: string; entity_id: string; name: string; vlnv: string }>;
  warnings: string[];
  dependency_count?: number;
}

export interface CircuitCatalogImportResponse extends CircuitSourceSyncResponse {
  preview?: CircuitCatalogImportPreview;
  root?: { document_id: string; entity_kind: string; entity_id: string };
  reused?: boolean;
  imported_component_id?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Runtime guard used at the server registration and browser trust boundaries. */
export function isCircuitSourceBindingV1(value: unknown): value is CircuitSourceBindingV1 {
  if (!isRecord(value) || value.schema_version !== 1) return false;
  if (
    typeof value.binding_id !== "string" || !value.binding_id
    || typeof value.source_document_id !== "string" || !value.source_document_id
    || typeof value.base_source_revision_hash !== "string" || !value.base_source_revision_hash
    || typeof value.writable !== "boolean"
    || !isStringArray(value.capabilities)
    || !isStringArray(value.omitted_bus_items)
    || !isStringArray(value.omitted_ports)
  ) return false;
  if (value.editable_design_id !== undefined && typeof value.editable_design_id !== "string") return false;
  for (const field of ["pending_internal_design", "sv_choice_required", "component_definition_locked"]) {
    if (value[field] !== undefined && typeof value[field] !== "boolean") return false;
  }
  for (const field of ["source_name", "source_entity_name", "source_owner_document_key"]) {
    if (value[field] !== undefined && typeof value[field] !== "string") return false;
  }
  if (value.source_service_url !== undefined
    && (typeof value.source_service_url !== "string" || !value.source_service_url)) return false;
  if (value.enclosing_component !== undefined && (!isRecord(value.enclosing_component)
    || typeof value.enclosing_component.entity_id !== "string" || !value.enclosing_component.entity_id
    || typeof value.enclosing_component.name !== "string" || !value.enclosing_component.name)) return false;
  if (value.message !== undefined && typeof value.message !== "string") return false;
  const source = value.source_entity;
  return isRecord(source)
    && typeof source.document_id === "string" && Boolean(source.document_id)
    && typeof source.entity_id === "string" && Boolean(source.entity_id)
    && (source.entity_kind === "component" || source.entity_kind === "design");
}
