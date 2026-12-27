/** Host capabilities consumed by the reusable Circuit application.
 * File ownership, preferences, source saves, events, telemetry and tools are
 * injected so the shell need not assume browser storage or Spec API addresses.
 * Adapter implementations must preserve revision/receipt semantics. */
import type {
  CircuitCatalogCapabilities,
  CircuitCatalogComponentSummary,
  CircuitCatalogFunctionalComponentDetail,
  CircuitCatalogFunctionalComponentItem,
  CircuitCatalogImportPreview,
  CircuitCatalogImportRequestPayload,
  CircuitCatalogImportResponse,
  CircuitCatalogVersionDetails,
  CircuitDesignerBackend,
  CircuitDesignerPreferencesV1,
  CircuitDocument,
  CircuitOperationBatch,
  CircuitSnapshot,
  CircuitEditRecovery,
  Diagnostic,
  EditLease,
  ServiceEvent,
  InstanceImplementation,
  SourceEditAccessStatus,
  SystemVerilogSave,
  SystemVerilogSaveResult,
} from "@spec2gds/circuit-core";

export type CircuitLaunch =
  | { kind: "new"; document?: CircuitDocument }
  | { kind: "document"; documentId: string };

export interface CircuitFileReadResult {
  document: CircuitDocument;
  displayName?: string;
}

export interface CircuitFileWriteRequest {
  suggestedName: string;
  mediaType: "application/json" | "image/svg+xml" | "image/png";
  data: string | Uint8Array;
}

export interface CircuitFileAdapter {
  open(): Promise<CircuitFileReadResult | undefined>;
  write(request: CircuitFileWriteRequest): Promise<void>;
}

export interface CircuitPreferencesLoadResult {
  preferences: CircuitDesignerPreferencesV1;
  persisted: boolean;
}

export interface CircuitPreferencesAdapter {
  load(): Promise<CircuitPreferencesLoadResult>;
  save(preferences: CircuitDesignerPreferencesV1): Promise<CircuitPreferencesLoadResult>;
  readCached?(): CircuitDesignerPreferencesV1 | undefined;
  cacheFailedSave?(preferences: CircuitDesignerPreferencesV1): void;
  clearCache?(): void;
}

export interface CircuitSourceState {
  id: string;
  label: string;
  revision: string;
  writable: boolean;
  editableDesignId?: string;
  hasSv?: boolean;
  pendingInternalDesign?: boolean;
  svChoiceRequired?: boolean;
  interfacePreview?: boolean;
  enclosingComponentName?: string;
  capabilities: string[];
  message?: string;
  saveLabel?: string;
  draftLabel?: string;
  boundLabel?: string;
  identifierPattern?: string;
  identifierHint?: string;
  metadata?: unknown;
}

export interface CircuitSourceSaveResult {
  sharedInterfaceApproval?: import("@spec2gds/circuit-core").SharedInterfaceApproval;
  accepted: boolean;
  revision: string;
  diagnostics: Diagnostic[];
  state?: CircuitSourceState;
  snapshot?: CircuitSnapshot;
  lease?: EditLease;
}

export interface CircuitSourceCatalogImportClientResult {
  accepted: boolean;
  revision: string;
  diagnostics: Diagnostic[];
  preview?: CircuitCatalogImportPreview;
  state?: CircuitSourceState;
  snapshot?: CircuitSnapshot;
  root?: CircuitCatalogImportResponse["root"];
  reused?: boolean;
  importedComponentId?: string | null;
}

export interface CircuitSourceCatalogAdapter {
  capabilities(documentId: string): Promise<CircuitCatalogCapabilities>;
  listFunctionalComponents(
    documentId: string,
    params?: { q?: string; category?: string; limit?: number; offset?: number },
  ): Promise<{ total: number; items: CircuitCatalogFunctionalComponentItem[] }>;
  getFunctionalComponent(
    documentId: string,
    fcId: string,
  ): Promise<CircuitCatalogFunctionalComponentDetail>;
  listComponents(
    documentId: string,
    params?: { q?: string; category?: string; implementation?: string; functional_status?: string; limit?: number; offset?: number },
  ): Promise<{ total: number; items: CircuitCatalogComponentSummary[] }>;
  getComponent(
    documentId: string,
    key: string,
  ): Promise<{ key: string; versions: Array<CircuitCatalogComponentSummary | { version: string }> }>;
  getVersion(
    documentId: string,
    key: string,
    version: string,
  ): Promise<CircuitCatalogVersionDetails>;
  previewImport(
    documentId: string,
    requestId: string,
    request: CircuitCatalogImportRequestPayload,
  ): Promise<CircuitSourceCatalogImportClientResult>;
  importPackage(
    documentId: string,
    requestId: string,
    request: CircuitCatalogImportRequestPayload,
  ): Promise<CircuitSourceCatalogImportClientResult>;
}

export interface ComponentVerifyResult {
  status: string;
  tool_version?: string | null;
  diagnostics: Array<{ code: string; message: string; line?: number | null; column?: number | null; blocking?: boolean; source_kind?: string | null }>;
  section_validation?: Array<{ section_id: string; status: string; diagnostics: Array<{ code: string; message: string; line?: number | null; column?: number | null; blocking?: boolean; source_kind?: string | null }> }>;
}

export interface CircuitSourceAdapter {
  verifyComponent?(documentId: string, componentId?: string): Promise<ComponentVerifyResult>;
  checkAccess?(documentId: string): Promise<boolean>;
  checkStatus?(documentId: string): Promise<SourceEditAccessStatus>;
  releaseAccess?(documentId: string): Promise<{ state: CircuitSourceState; editAccess: SourceEditAccessStatus }>;
  takeoverAccess?(documentId: string, expectedContextFence?: string | null): Promise<{
    state: CircuitSourceState;
    snapshot: CircuitSnapshot;
    editAccess: SourceEditAccessStatus;
  }>;
  resolveComponentImplementation?(documentId: string): Promise<InstanceImplementation>;
  resolveInstanceImplementation?(documentId: string, instanceId: string): Promise<InstanceImplementation>;
  saveSystemVerilog?(documentId: string, request: SystemVerilogSave): Promise<SystemVerilogSaveResult>;
  launchChildDesign?(documentId: string, instanceId: string): Promise<string>;
  load(documentId: string): Promise<CircuitSourceState | undefined>;
  commit(documentId: string, batch: CircuitOperationBatch, leaseId: string, proposalId?: string, svDisposition?: "retain_narrative" | "remove", sharedInterfaceApproval?: string): Promise<CircuitSourceSaveResult>;
  prepareInternalDesign?(documentId: string, leaseId: string, requestId: string): Promise<CircuitSourceSaveResult>;
  discardInternalDesign?(documentId: string, leaseId: string, requestId: string): Promise<CircuitSourceSaveResult>;
  reload(documentId: string): Promise<CircuitSourceSaveResult>;
  recover?(documentId: string, expectedLeaseId: string, clientId: string): Promise<CircuitEditRecovery & { state?: CircuitSourceState }>;
  catalog?: CircuitSourceCatalogAdapter;
}

export interface CircuitToolContext {
  backend: CircuitDesignerBackend;
  document: CircuitDocument;
  snapshot: CircuitSnapshot;
}

export interface CircuitToolContribution {
  id: string;
  label: string;
  description: string;
  /** When true, allow launching this tool even while editing a draft, SV section, or FSM. */
  allowWhileEditing?: boolean;
  run(context: CircuitToolContext): void | Promise<void>;
}

export interface CircuitTelemetrySink {
  captureGlobalErrors?(): void | (() => void);
  event(component: string, event: string, message: string, severity: "debug" | "info" | "warning" | "error", details?: unknown): void;
}

export interface CircuitEventAdapter {
  subscribe(documentId: string, listener: (event: ServiceEvent) => void): () => void;
}

export const noopCircuitTelemetry: CircuitTelemetrySink = {
  event: () => undefined,
};
