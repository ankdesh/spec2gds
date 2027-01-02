/** Reusable Circuit application orchestration over host-provided adapters.
 * Accepted snapshots, leased drafts, visual layout work and source-save receipts
 * have separate lifecycles. Follow draftRef for in-flight gesture state and the
 * source adapter for durable package writes; React rendering owns neither. */
/* Reusable Circuit Designer application shell. */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import {
  CircuitDraft,
  analyzeCircuitTiming,
  circuitWheelBindings,
  createDefaultCircuitDesignerPreferences,
  createEmptyCircuitDocument,
  exportCircuitJson,
  endpointTerminalKey,
  effectiveCircuitTiming,
  insertRouteBend,
  projectDocument,
  removeRouteBend,
  renderCircuitPng,
  renderCircuitSvg,
  uniqueSlug,
  publicFilenameStem,
  availableHumanName,
  circuitTerminalLabel,
  circuitEndpointLabel,
  cleanHumanName,
  humanNameKey,
  validateContractDefinition,
  oppositeTerminalSide,
  isSideCollapsed,
  MIN_INSTANCE_HEIGHT,
  MIN_INSTANCE_WIDTH,
  normalizeSideOrders,
  requiredSideLength,
  planBusConnection,
  busPortWidth,
  planConnection,
  ConnectionChoiceRequired,
  type CircuitDocument,
  type ClockDomainV1,
  type CycleEdgeMarkerV1,
  type CircuitDesignerPreferencesV1,
  type CircuitOperation,
  type CircuitProposal,
  type CircuitSnapshot,
  type ComponentDefinition,
  type EditLease,
  type InstanceImplementation,
  type SystemVerilogSave,
  type Diagnostic,
  type FsmDraftValue,
  type FsmPoint,
  type NetEndpoint,
  type SourceEditAccessStatus,
  type SourceEditHolder,
  type NetRoute,
  type NodeGeometry,
  type TerminalPlacement,
  type TerminalDefinition,
  setAllRouteLocks,
  circuitThemeCssProperties,
  getCircuitTheme,
  type CircuitDesignerBackend,
  type CircuitThemeDefinition,
} from "@spec2gds/circuit-core";
import {
  createLayoutTask,
  materializeCircuitLayout,
  layoutCircuitGraph,
  routeCircuitNets,
  type LayoutResult,
} from "@spec2gds/circuit-layout";
import { freeFsmPoint, placeFsmStates } from "@spec2gds/circuit-layout";
import {
  CircuitDesignerCanvas,
  FsmEditor, FsmInspector, FsmSettings, type FsmSelection,
  type CircuitCanvasContextMenuRequest,
  type CircuitCanvasContextTarget,
  type CircuitCanvasSelection,
  type CircuitDesignerCanvasHandle,
} from "@spec2gds/circuit-react";
import {
  circuitDocumentFileContents,
  circuitDocumentFilename,
  parseCircuitDocumentJson,
  summarizeFileDiagnostics,
} from "./circuit-files";
import { parseBoundaryPortWidth, portConnectionError } from "./boundary-port-input";
import { CircuitPortEditor, CircuitPortEditorForm, type PortFields } from "./CircuitPortEditor";
import { CircuitWireRangePopover, type WireRangeRequest } from "./CircuitWireRangePopover";
import { CircuitSplitPortPopover } from "./CircuitSplitPortPopover";
import type { PopoverAnchor } from "./CircuitAnchoredPopover";
import { CircuitActionButton } from "./CircuitActionButton";
import { browserRandomUuid } from "./browser-id";
import { connectionEndpoint, connectionErrorMessage, wholePortWidthIssue } from "./connection-input";
import { ActionSettingsPage } from "./ActionSettingsPage";
import { TimingPanel } from "./TimingPanel";
import { CircuitSystemVerilogPanel, type SystemVerilogPanelState } from "./CircuitSystemVerilogPanel";
import { CircuitSidebar, type CircuitPanel } from "./CircuitSidebar";
import { CircuitPortsPanel } from "./CircuitPortsPanel";
import { CircuitMenuBar } from "./CircuitMenuBar";
import { CircuitBusDialog, type BusConnectionKind } from "./CircuitBusDialog";
import { CircuitBoundaryPortDialog, CircuitConfirmationDialog, CircuitImplementationDialog, CircuitReplaceWithSvDialog, CircuitReturnToParentDialog, CircuitSvDispositionDialog, CircuitDialogs, FsmTransitionDialog, type CircuitDialogId } from "./CircuitDialogs";
import { buildCreateAndPlaceOperations, computeNewInstanceGeometry } from "./component-placement";
import { shouldRunDynamicAutoLayout } from "./layout-presets";
import { decideReturnToParentAction, loadLinkedChildSnapshot, reloadParentSnapshot, type HierarchyParentEntry } from "./hierarchy-navigation";
import { CatalogProvenance } from "./CatalogProvenance";
import { SourceCatalogImportDialog } from "./SourceCatalogImportDialog";
import { CircuitContextMenu } from "./CircuitActionMenu";
import {
  buildCircuitContextMenu,
  type CircuitActionInvocation,
  type CircuitCommandId,
} from "./context-actions";
import {
  circuitActionDefinitions,
  formatKeyboardShortcut,
  keyboardEventMatches,
  normalizeContextMenuMouseBindings,
  panMouseButtons,
  reactFlowKeyCode,
  type CircuitActionId,
  type MouseShortcut,
} from "./action-bindings";
import type {
  CircuitFileAdapter,
  CircuitEventAdapter,
  CircuitLaunch,
  CircuitPreferencesAdapter,
  CircuitSourceAdapter,
  CircuitSourceState,
  CircuitTelemetrySink,
  CircuitToolContribution,
} from "./adapters";
import { noopCircuitTelemetry } from "./adapters";
import { fsmCommandEnabled, fsmCommandSelection } from "./fsm-commands";

const operationId = (prefix: string) => `${prefix}_${browserRandomUuid()}`;
const emptyDocument = () => createEmptyCircuitDocument(
  `local_${browserRandomUuid().replaceAll("-", "_")}`,
);
const isConflictError = (reason: unknown): boolean => Boolean(
  reason && typeof reason === "object" && "status" in reason && reason.status === 409,
);
const isLeaseConflict = (reason: unknown): boolean => Boolean(reason && typeof reason === "object"
  && (("status" in reason && reason.status === 423) || ("code" in reason && reason.code === "lock_conflict")));

function changesBoundaryDefinition(operation: CircuitOperation): boolean {
  return operation.type === "add_boundary_terminal" || operation.type === "update_boundary_terminal"
    || operation.type === "remove_boundary_terminal" || operation.type === "convert_boundary_port";
}

export interface CircuitDesignerAppProps {
  backend: CircuitDesignerBackend;
  events?: CircuitEventAdapter;
  files: CircuitFileAdapter;
  preferences: CircuitPreferencesAdapter;
  launch?: CircuitLaunch;
  source?: CircuitSourceAdapter;
  telemetry?: CircuitTelemetrySink;
  theme?: CircuitThemeDefinition;
  tools?: CircuitToolContribution[];
  catalogUiUrl?: string;
  onLaunchChange?: (launch: CircuitLaunch) => void;
}

export function App({
  backend,
  events,
  files,
  preferences: preferencesAdapter,
  launch = { kind: "new" },
  source,
  telemetry = noopCircuitTelemetry,
  theme: hostTheme,
  tools = [],
  catalogUiUrl,
  onLaunchChange,
}: CircuitDesignerAppProps) {
  const [activePage, setActivePage] = useState<"canvas" | "actions">("canvas");
  const initialCachedPreferences = useMemo(() => preferencesAdapter.readCached?.(), [preferencesAdapter]);
  const [preferences, setPreferences] = useState<CircuitDesignerPreferencesV1>(
    () => initialCachedPreferences ?? createDefaultCircuitDesignerPreferences(),
  );
  const theme = useMemo(() => hostTheme ?? getCircuitTheme(preferences.ui.theme_id), [hostTheme, preferences.ui.theme_id]);
  const [preferenceStatus, setPreferenceStatus] = useState<"loading" | "saved" | "saving" | "error">("loading");
  const [dialog, setDialog] = useState<CircuitDialogId>();
  const [busDialog, setBusDialog] = useState<{ kind: BusConnectionKind; initialPort?: string }>();
  const [confirmation, setConfirmation] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    destructive?: boolean;
    onCancel?: () => void;
    onConfirm: () => void;
  }>();
  const [linkedDocumentId, setLinkedDocumentId] = useState<string | undefined>(
    () => launch.kind === "document" ? launch.documentId : undefined,
  );
  const [initial, setInitial] = useState<CircuitDocument>(() => launch.kind === "new" && launch.document ? launch.document : emptyDocument());
  const [snapshot, setSnapshot] = useState<CircuitSnapshot>();
  const [document, setDocument] = useState<CircuitDocument>();
  const [lease, setLease] = useState<EditLease>();
  const [clientId] = useState(() => `circuit_${browserRandomUuid()}`);
  const [remoteLease, setRemoteLease] = useState<EditLease | null>(null);
  const [leaseLost, setLeaseLost] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [sourceBinding, setSourceBinding] = useState<CircuitSourceState>();
  const [svChoice, setSvChoice] = useState<{ openInstanceName?: string; returnToParent?: boolean; targetLabel?: string }>();
  const [returnConfirm, setReturnConfirm] = useState<{ canSave: boolean }>();
  const [navigationAlert, setNavigationAlert] = useState("");
  const [implementationChoice, setImplementationChoice] = useState<{ instanceId: string; target: InstanceImplementation }>();
  const [replaceWithSvConfirm, setReplaceWithSvConfirm] = useState<{ target: InstanceImplementation; instanceId?: string; selfBound?: boolean; existingKind: "internal_design" | "fsm" }>();
  const [systemVerilog, setSystemVerilog] = useState<SystemVerilogPanelState>();
  const [svPanelWidth, setSvPanelWidth] = useState<number>();
  const [parentRefreshNeeded, setParentRefreshNeeded] = useState(false);
  const activeSvEdit = systemVerilog?.edit;
  const svDirty = Boolean(activeSvEdit && (systemVerilog?.pending || systemVerilog?.pendingReplaceExisting || systemVerilog?.content !== (systemVerilog?.target.section?.content ?? "")));
  const [portDialogOpen, setPortDialogOpen] = useState(false);
  const [portFormAnchor, setPortFormAnchor] = useState<PopoverAnchor>();
  const [portEditor, setPortEditor] = useState<{ key: string; anchor: HTMLElement; documentId: string }>();
  const [splitPort, setSplitPort] = useState<{ key: string; anchor: HTMLElement }>();
  const [editingBoundaryStruct, setEditingBoundaryStruct] = useState<string>();
  const [sourceBusy, setSourceBusy] = useState(false);
  const [editingBusy, setEditingBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [recoveryCollapsed, setRecoveryCollapsed] = useState(false);
  const [fsmSelection, setFsmSelection] = useState<FsmSelection>();
  const [fsmTransitionDialog, setFsmTransitionDialog] = useState<{ source?: string }>();
  const [fsmIssues, setFsmIssues] = useState<Diagnostic[]>([]);
  const fsmCanvasRef = useRef<CircuitDesignerCanvasHandle>(null);
  const [activePanel, setActivePanel] = useState<CircuitPanel>("inspector");
  const [focusedTimingNet, setFocusedTimingNet] = useState<string>();
  const [catalogComponentId, setCatalogComponentId] = useState<string>();
  const [catalogImportDialog, setCatalogImportDialog] = useState<{ returnDialog: "catalog" | "place-instance" } | null>(null);
  const savingRef = useRef(false);
  const transitioningRef = useRef(false);
  const transitionRequestRef = useRef<string>();
  const discardRequestRef = useRef<string>();
  const creationLeaseRef = useRef<string>();
  const sourceSaveRef = useRef<{ version: number; batch: ReturnType<CircuitDraft["toBatch"]>; disposition?: "retain_narrative" | "remove"; leaseId: string; sharedInterfaceApproval?: string }>();
  const [sourceConflict, setSourceConflict] = useState(false);
  const [layout, setLayout] = useState<LayoutResult>();
  const [layoutProgress, setLayoutProgress] = useState("");
  const [selection, setSelection] = useState<CircuitCanvasSelection>([]);
  const [message, setMessage] = useState("Opening Circuit…");
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    setSaveError(""); setSaved(false); setActivePanel("inspector"); setFsmSelection(undefined); setFsmIssues([]);
    setPortEditor(undefined); setPortFormAnchor(undefined); setPortDialogOpen(false);
    setSplitPort(undefined); setWireRange(undefined); setCanvasConnectionError("");
  }, [snapshot?.document.document_id]);
  const [endpointA, setEndpointA] = useState("");
  const [endpointB, setEndpointB] = useState("");
  const [netName, setNetName] = useState("");
  const [existingNetId, setExistingNetId] = useState<string | undefined>();
  const [connectionError, setConnectionError] = useState("");
  const [connectionAdvice, setConnectionAdvice] = useState<{ documentId: string; from: string; to: string; message: string }>();
  const [wireRange, setWireRange] = useState<WireRangeRequest>();
  const [connectionBitsOpen, setConnectionBitsOpen] = useState(false);
  const [canvasConnectionError, setCanvasConnectionError] = useState("");
  const [sliceLsb, setSliceLsb] = useState(0);
  const [sliceLsbB, setSliceLsbB] = useState(0);
  const [sliceWidth, setSliceWidth] = useState(0);
  const [proposals, setProposals] = useState<CircuitProposal[]>([]);
  const [stagedProposalId, setStagedProposalId] = useState<string>();
  const independentSaveRef = useRef<{ version: number; batch: ReturnType<CircuitDraft["toBatch"]> }>();
  const proposalStageAttempt = useRef<string>();
  const [sourceDescription, setSourceDescription] = useState("Empty Circuit. Add a Component or a port to start.");
  const [openingFile, setOpeningFile] = useState(false);
  const [contextRequest, setContextRequest] = useState<(CircuitCanvasContextMenuRequest & { selection: CircuitCanvasSelection })>();
  const [instancePlacementPoint, setInstancePlacementPoint] = useState<{ x: number; y: number }>();
  const [menubarDismissVersion, setMenubarDismissVersion] = useState(0);
  const [placingCycleEdge, setPlacingCycleEdge] = useState(false);
  const [movingPort, setMovingPort] = useState<string>();
  const [viewport, setViewport] = useState({ x: 20, y: 20, zoom: 1 });
  const [parents, setParents] = useState<HierarchyParentEntry[]>([]);
  const parentsRef = useRef(parents);
  parentsRef.current = parents;

  const draftRef = useRef<CircuitDraft>();
  const appRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<CircuitDesignerCanvasHandle>(null);
  const layoutGraphRef = useRef<ReturnType<typeof projectDocument>>();
  const fittedDocumentRef = useRef<string>();
  const pendingArrangeFitRef = useRef<{ documentId: string; operations: string }>();
  const arrangeRequestRef = useRef(0);
  const dynamicLayoutTimerRef = useRef<number>();
  const activeLayoutTaskRef = useRef<{ cancel(): void }>();
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const draftChangeRef = useRef(0);
  const actionExecutorRef = useRef<(invocation: CircuitActionInvocation) => boolean>(() => false);
  const preferencesHydratedRef = useRef(false);
  const savedPreferencesRef = useRef("");
  const currentLeaseRef = useRef(lease);
  currentLeaseRef.current = lease;
  const currentSnapshotRef = useRef(snapshot);
  currentSnapshotRef.current = snapshot;
  const currentDocumentIdRef = useRef(snapshot?.document.document_id);
  currentDocumentIdRef.current = snapshot?.document.document_id;
  const acquiringRef = useRef(false);
  const acquiringDraftRef = useRef<CircuitDraft>();
  const saveAfterAcquireRef = useRef<CircuitDraft>();

  const actionBindings = preferences.action_bindings;
  const inspectorOpen = preferences.ui.inspector_open;
  const timingOverlayVisible = preferences.ui.timing_overlay_visible;
  const [sourceEditAccess, setSourceEditAccess] = useState<SourceEditAccessStatus>();
  const [sourceAccessBusy, setSourceAccessBusy] = useState(false);
  const [accessClockMs, setAccessClockMs] = useState(() => Date.now());
  const hadSpecAccessRef = useRef<{ documentId: string; had: boolean }>({ documentId: "", had: false });
  const sourceBindingRef = useRef(sourceBinding);
  sourceBindingRef.current = sourceBinding;
  const leaseRef = useRef(lease);
  leaseRef.current = lease;
  const svDirtyRef = useRef(svDirty);
  svDirtyRef.current = svDirty;

  const formatHolderLabels = (holder?: SourceEditHolder | null): string => {
    if (!holder?.participants?.length) return "another editor";
    const labels = Array.from(new Set(holder.participants.map(item => item.label.trim()).filter(Boolean)));
    return labels.length ? labels.join(", ") : "another editor";
  };
  const formatHolderCountdown = (expiresAt?: number | null, nowMs = accessClockMs): string => {
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return "";
    const remaining = Math.max(0, Math.ceil((expiresAt * 1000 - nowMs) / 1000));
    if (remaining <= 0) return "expiring now";
    const minutes = Math.floor(remaining / 60);
    const seconds = remaining % 60;
    return minutes > 0 ? `expires in ${minutes}m ${seconds.toString().padStart(2, "0")}s` : `expires in ${seconds}s`;
  };

  useEffect(() => {
    if (!sourceBinding || !snapshot) return;
    const documentId = snapshot.document.document_id;
    const currentlyEditable = Boolean(sourceBinding.writable || sourceBinding.capabilities.length);
    if (hadSpecAccessRef.current.documentId !== documentId) {
      hadSpecAccessRef.current = { documentId, had: currentlyEditable };
    } else if (currentlyEditable) {
      hadSpecAccessRef.current.had = true;
    }
  }, [snapshot?.document.document_id, sourceBinding?.id, sourceBinding?.writable, sourceBinding?.capabilities.length]);

  useEffect(() => {
    if (!sourceBinding || !sourceEditAccess?.holder?.expires_at) return;
    setAccessClockMs(Date.now());
    const timer = window.setInterval(() => setAccessClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [sourceBinding?.id, sourceEditAccess?.holder?.expires_at]);

  // Poll Spec edit-access status without renewing the lease so idle tabs respect the 300 s expiry rule.
  useEffect(() => {
    if ((!source?.checkStatus && !source?.checkAccess) || !snapshot || !sourceBinding) return;
    let active = true;
    const documentId = snapshot.document.document_id;
    const applyReadOnly = (status: SourceEditAccessStatus) => {
      const hasDraft = Boolean(draftRef.current || svDirtyRef.current);
      const hadAccess = hadSpecAccessRef.current.documentId === documentId && hadSpecAccessRef.current.had;
      const binding = sourceBindingRef.current;
      const holderText = status.holder ? `${formatHolderLabels(status.holder)} (${formatHolderCountdown(status.holder.expires_at, Date.now())})` : "";
      const endedPrefix = status.ended_reason === "taken_over"
        ? `Spec editing was taken over by ${status.ended_by_label || "another editor"}.`
        : "Spec editing ended.";
      let nextMessage: string;
      if (hasDraft) {
        nextMessage = `${endedPrefix} Your private draft is preserved.${holderText ? ` Held by ${holderText}.` : " Take over or request new access from Spec Editor."}`;
      } else if (hadAccess) {
        nextMessage = `${endedPrefix}${holderText ? ` Held by ${holderText}.` : " No active editor — acquire editing to continue."}`;
      } else if (binding?.interfacePreview) {
        nextMessage = `This Component has no internal Design. Its interface preview is read-only.${holderText ? ` Held by ${holderText}.` : ""}`;
      } else {
        nextMessage = holderText
          ? `Read-only — held by ${holderText}.`
          : "Read-only — no active editor. Acquire editing to edit this Design.";
      }
      setSourceBinding(current => {
        if (!current) return current;
        if (!current.writable && !current.capabilities.length && current.message === nextMessage) return current;
        return { ...current, writable: false, capabilities: [], message: nextMessage };
      });
      if (hasDraft || hadAccess) setMessage(nextMessage);
    };
    const check = async () => {
      try {
        if (source.checkStatus) {
          const status = await source.checkStatus(documentId);
          if (!active) return;
          setSourceEditAccess(status);
          if (status.mode !== "edit") applyReadOnly(status);
        } else if (source.checkAccess) {
          const writable = await source.checkAccess(documentId);
          if (!active) return;
          setSourceEditAccess({ mode: writable ? "edit" : "read_only" });
          if (!writable) applyReadOnly({ mode: "read_only" });
        }
      } catch { /* A network error does not discard the draft or claim revocation. */ }
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [source, snapshot?.document.document_id, sourceBinding?.id]);

  // Renew the Spec lease only while this tab actively holds an edit lease or SystemVerilog draft.
  useEffect(() => {
    if (!source?.checkAccess || !snapshot || !sourceBinding) return;
    if (!lease && !svDirty) return;
    let active = true;
    const documentId = snapshot.document.document_id;
    const renew = async () => {
      try {
        const ok = await source.checkAccess!(documentId);
        if (!ok && active) {
          const status = source.checkStatus ? await source.checkStatus(documentId).catch(() => ({ mode: "read_only" as const })) : { mode: "read_only" as const };
          if (!active) return;
          setSourceEditAccess(status);
          const hasDraft = Boolean(draftRef.current || svDirtyRef.current);
          const nextMessage = hasDraft
            ? "Spec editing ended. Your private draft is preserved."
            : "Spec editing ended. No active draft.";
          setSourceBinding(current => {
        if (!current) return current;
        if (!current.writable && !current.capabilities.length && current.message === nextMessage) return current;
        return { ...current, writable: false, capabilities: [], message: nextMessage };
      });
          setMessage(nextMessage);
        }
      } catch { /* A network error does not discard the draft or claim revocation. */ }
    };
    void renew();
    const timer = window.setInterval(() => void renew(), 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [source, snapshot?.document.document_id, sourceBinding?.id, Boolean(lease), svDirty]);

  const releaseSpecAccess = async () => {
    if (!source?.releaseAccess || !snapshot || !sourceBinding || sourceAccessBusy || lease || draftRef.current || svDirty) return;
    const documentId = snapshot.document.document_id;
    setSourceAccessBusy(true);
    try {
      const result = await source.releaseAccess(documentId);
      if (currentDocumentIdRef.current !== documentId) return;
      hadSpecAccessRef.current = { documentId, had: false };
      setSourceBinding(result.state);
      setSourceEditAccess(result.editAccess);
      setMessage(result.editAccess.holder
        ? `Released Circuit Designer’s edit access. Still held by ${formatHolderLabels(result.editAccess.holder)}.`
        : "Spec edit access released.");
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSourceAccessBusy(false);
    }
  };

  const runSpecTakeover = async (expectedFence: string | null) => {
    if (!source?.takeoverAccess || !snapshot || !sourceBinding || sourceAccessBusy || lease || draftRef.current || svDirty) return;
    const documentId = snapshot.document.document_id;
    setSourceAccessBusy(true);
    try {
      const result = await source.takeoverAccess(documentId, expectedFence);
      if (currentDocumentIdRef.current !== documentId) return;
      hadSpecAccessRef.current = { documentId, had: true };
      setSnapshot(result.snapshot);
      setDocument(result.snapshot.document);
      setSourceBinding(result.state);
      setSourceEditAccess(result.editAccess);
      setMessage(expectedFence
        ? "Spec editing taken over. You now hold exclusive edit access."
        : "Spec editing acquired.");
    } catch (reason) {
      const freshHolder = (reason as { body?: { detail?: { holder?: SourceEditHolder | null } } })?.body?.detail?.holder;
      if (freshHolder !== undefined) {
        setSourceEditAccess({ mode: "read_only", holder: freshHolder });
      }
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSourceAccessBusy(false);
    }
  };

  const confirmSpecTakeover = () => {
    if (!sourceEditAccess?.holder?.context_fence) {
      void runSpecTakeover(null);
      return;
    }
    const holder = sourceEditAccess.holder;
    setConfirmation({
      title: "Take over Spec editing?",
      message: `Currently held by ${formatHolderLabels(holder)} (${formatHolderCountdown(holder.expires_at)}). Taking over ends that editing session immediately. Unsaved drafts elsewhere are preserved there, but cannot be saved with the old access.`,
      confirmLabel: "Take over editing",
      onConfirm: () => {
        setConfirmation(undefined);
        void runSpecTakeover(holder.context_fence);
      },
    });
  };
  const editingFsm = Boolean(document?.fsm || snapshot?.document.fsm ||
    draftRef.current?.operations.some(item => item.type === "set_fsm"));
  const canStartDraft = Boolean(snapshot && !leaseLost && !sourceBusy && !editingBusy && !recovering
    && !sourceAccessBusy && !parentRefreshNeeded && !sourceConflict && (!remoteLease || remoteLease.lease_id === lease?.lease_id));
  const canEditFsm = Boolean(canStartDraft && !sourceSaveRef.current &&
    sourceBinding?.capabilities.some(item => item === "fsm" || item === "create-fsm"));
  const mayCreateFsm = Boolean(sourceBinding?.capabilities.includes("create-fsm") &&
    document?.fsm_interface);
  const fsmPorts = [...(document?.fsm_interface?.ports ?? []), ...(document?.fsm?.new_ports ?? [])];
  const canAddFsmPort = canEditFsm && Boolean(document?.fsm && document.components[0]?.editable);
  const authoredInterfacePorts = (sourceBinding?.metadata as {
    component_interface_ports?: Array<{
      name: string;
      direction: string;
      width: number | string;
      restriction?: string | null;
      structured_conversion_restriction?: string;
    }>;
  } | undefined)?.component_interface_ports ?? [];
  const canChangeInterface = Boolean(canStartDraft && sourceBinding?.interfacePreview && sourceBinding.capabilities.includes("component-interface") && !sourceBusy && !sourceSaveRef.current);
  const [interfacePortEdit, setInterfacePortEdit] = useState<{ terminal?: TerminalDefinition }>();
  const interfaceComponent = !editingFsm && sourceBinding?.interfacePreview ? document?.components[0] : undefined;
  const canEditInterface = canChangeInterface && Boolean(interfaceComponent?.editable);
  const portRestriction = (terminal: TerminalDefinition) =>
    authoredInterfacePorts.find(port => port.name === terminal.label)?.restriction;
  const previewPort = (key: string | undefined) => {
    const terminalId = key?.split(":")[1];
    return interfaceComponent?.terminals.find(port => port.id === terminalId && !port.member_of);
  };
  const canEditCircuit = Boolean(!editingFsm && canStartDraft && (!sourceBinding || sourceBinding.writable) && !sourceSaveRef.current);
  const canImportCatalog = Boolean(source?.catalog && sourceBinding?.capabilities.includes("catalog-import"));
  const catalogImportBlockedReason = !canImportCatalog
    ? undefined
    : sourceBinding?.pendingInternalDesign
      ? "Save to Spec or discard your pending internal Design before importing from Spec Catalog."
      : (draftRef.current?.dirty || sourceSaveRef.current || sourceConflict || leaseLost)
        ? "Save to Spec or Cancel your unsaved draft before importing from Spec Catalog."
        : undefined;
  const componentDefinitionLocked = (sourceBinding?.metadata as { component_definition_locked?: boolean } | undefined)
    ?.component_definition_locked === true;
  const boundaryPortsAvailable = !sourceBinding || (sourceBinding.capabilities.includes("boundary-ports") && !componentDefinitionLocked);
  const canAddBoundaryPort = canEditCircuit && boundaryPortsAvailable;
  const addPortDisabledReason = !canEditCircuit ? sourceBinding?.message ?? "Wait for the current action or request edit access."
      : !boundaryPortsAvailable ? "Boundary ports cannot be edited in this view." : undefined;
  const containerPresentation = sourceBinding?.interfacePreview ? false as const : {
    label: sourceBinding?.enclosingComponentName ?? document?.design.label ?? "Design",
    description: `${sourceBinding?.enclosingComponentName ? "Circuit topology" : "Design"}${document?.design.boundary_terminals.length ? "" : " · No ports defined"}`,
  };
  const sourceIdentifierPattern = sourceBinding?.identifierPattern;
  const isSourceIdentifier = (value: string): boolean => !sourceIdentifierPattern || new RegExp(sourceIdentifierPattern).test(value);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const loaded = await preferencesAdapter.load();
        let next = loaded.preferences;
        if (!loaded.persisted && initialCachedPreferences) {
          next = (await preferencesAdapter.save(initialCachedPreferences)).preferences;
        }
        const normalized = normalizeContextMenuMouseBindings(next);
        next = normalized.preferences;
        if ((loaded.persisted || initialCachedPreferences) && normalized.changed) next = (await preferencesAdapter.save(next)).preferences;
        if (!active) return;
        savedPreferencesRef.current = JSON.stringify(next);
        setPreferences(next);
        setPreferenceStatus("saved");
        preferencesHydratedRef.current = true;
        preferencesAdapter.clearCache?.();
      } catch (reason) {
        if (!active) return;
        savedPreferencesRef.current = JSON.stringify(preferences);
        preferencesHydratedRef.current = true;
        setPreferenceStatus("error");
        setMessage(`Could not load Circuit Designer preferences: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
    })();
    return () => { active = false; };
  }, [initialCachedPreferences, preferencesAdapter]);

  useEffect(() => {
    if (!preferencesHydratedRef.current) return;
    const serialized = JSON.stringify(preferences);
    if (serialized === savedPreferencesRef.current) return;
    preferencesAdapter.cacheFailedSave?.(preferences);
    setPreferenceStatus("saving");
    const timer = window.setTimeout(() => {
      void preferencesAdapter.save(preferences).then((result) => {
        savedPreferencesRef.current = JSON.stringify(result.preferences);
        setPreferenceStatus("saved");
        preferencesAdapter.clearCache?.();
      }).catch((reason) => {
        setPreferenceStatus("error");
        setMessage(`Could not save Circuit Designer preferences: ${reason instanceof Error ? reason.message : String(reason)}`);
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [preferences, preferencesAdapter]);

  useEffect(() => telemetry.captureGlobalErrors?.(), [telemetry]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (linkedDocumentId) {
          let [next, binding] = await Promise.all([
            backend.get(linkedDocumentId),
            source?.load(linkedDocumentId),
          ]);
          // A bookmarked Circuit can outlive the saved Spec revision it first projected.
          // Leave another tab's draft alone when its Circuit lease is active.
          const canRefreshSource = Boolean((binding?.metadata as { source_owner_document_key?: string } | undefined)
            ?.source_owner_document_key && !binding?.pendingInternalDesign);
          if (canRefreshSource && source) {
            const refreshed = await source.reload(linkedDocumentId).catch(() => undefined);
            if (refreshed?.accepted && refreshed.snapshot && refreshed.state) {
              next = refreshed.snapshot;
              binding = refreshed.state;
            }
          }
          if (!active) return;
          setSnapshot(next);
          setDocument(next.document);
          setLayout(undefined);
          setSelection([]);
          setLease(undefined);
          setStagedProposalId(undefined);
          setSourceBinding(binding);
          setSourceConflict(false);
          const previewHint = binding?.capabilities.includes("create-internal-design")
            ? "Select Add Circuit, Add FSM, or Add SV to start." : undefined;
          setSourceDescription(previewHint ?? (binding?.writable
            ? binding.message ?? `Bound to ${binding.label}. Save commits topology and layout back to its authoritative source.`
            : binding?.message ?? (binding ? `Read-only projection managed by ${binding.label}.` : "Independent Circuit. Save circuit commits your changes.")));
          setMessage(previewHint ?? (binding?.writable
            ? `Opened ${next.document.label} for source editing.`
            : binding?.message ?? `Opened ${next.document.label}.`));
          draftRef.current = undefined;
          return;
        }
        let joined = false;
        let next: CircuitSnapshot | undefined;
        try {
          const known = await backend.listDocuments();
          initial.label = availableHumanName(initial.label, known.filter(item => item.document_id !== initial.document_id).map(item => item.label));
          next = (await backend.create(initial, operationId("initialize"))).snapshot;
        } catch (reason) {
          if (!isConflictError(reason)) throw reason;
          next = await backend.get(initial.document_id);
          joined = true;
        }
        if (!next) {
          throw new Error("The service rejected the empty document.");
        }
        if (!active) return;
        setSnapshot(next);
        setDocument(next.document);
        setLayout(undefined);
        setSelection([]);
        setLease(undefined);
        setStagedProposalId(undefined);
        setSourceDescription("Empty Circuit. Add a Component or a port to start.");
        setMessage(joined
          ? `Joined ${next.document.label}.`
          : `Opened ${next.document.label}.`);
        telemetry.event(
          "documents", joined ? "joined" : "created",
          joined ? "Joined Circuit Designer session" : "Created Circuit Designer session",
          "info", { snapshot: next },
        );
        draftRef.current = undefined;
      } catch (reason) {
        telemetry.event("documents", "initialization_failed", "Could not initialize Circuit Designer", "error", { error: String(reason) });
        if (!active) return;
        setSnapshot(undefined);
        setDocument(undefined);
        setLayout(undefined);
        setMessage(`Circuit Designer service unavailable: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
    })();
    return () => { active = false; };
  }, [backend, initial, linkedDocumentId, source, telemetry]);

  function newDocument(): void {
    setParentRefreshNeeded(false);
    setParents([]);
    setReturnConfirm(undefined);
    setNavigationAlert("");
    setSnapshot(undefined);
    setDocument(undefined);
    setLayout(undefined);
    setSelection([]);
    setLease(undefined);
    setStagedProposalId(undefined);
    setSourceBinding(undefined);
    setSourceEditAccess(undefined);
    setSourceConflict(false);
    setLinkedDocumentId(undefined);
    onLaunchChange?.({ kind: "new" });
    draftRef.current = undefined;
    setInitial(emptyDocument());
  }

  const wheelBindings = useMemo(() => circuitWheelBindings(actionBindings), [actionBindings]);
  const graph = useMemo(
    () => document ? projectDocument(document, lease ? "draft" : snapshot?.revision ?? "loading") : undefined,
    [document, lease, snapshot?.revision],
  );
  const timing = useMemo(() => document ? effectiveCircuitTiming(document) : effectiveCircuitTiming({}), [document]);
  const timingAnalysis = useMemo(() => {
    if (!document) return { subjects: [], paths: [], diagnostics: [] };
    if (!layout || layoutGraphRef.current !== graph) return analyzeCircuitTiming(document);
    return analyzeCircuitTiming(materializeCircuitLayout(document, layout), layout.boundary_geometry);
  }, [document, graph, layout]);

  useEffect(() => {
    if (!graph) return;
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    const boundaryIds = new Set(graph.terminals.filter((terminal) => !terminal.node_id).map((terminal) => terminal.id.replace(/^boundary:/, "")));
    const netIds = new Set(graph.nets.map((net) => net.id));
    const edgeIds = new Set(timing.cycle_edges.map((edge) => edge.id));
    setSelection((current) => {
      const next = current.filter((item) => item.kind === "node" ? nodeIds.has(item.id) : item.kind === "boundary" ? boundaryIds.has(item.id) : item.kind === "cycle-edge" ? edgeIds.has(item.id) : netIds.has(item.id));
      return next.length === current.length ? current : next;
    });
  }, [graph, timing.cycle_edges]);

  useEffect(() => setContextRequest(undefined), [document]);

  useEffect(() => {
    if (!graph || editingFsm) return;
    let active = true;
    const routingPrefs = preferences.layout;
    layoutCircuitGraph(graph, {
      preserveNodeGeometry: "all",
      routingAlgorithm: routingPrefs.incremental_routing,
      crossingAvoidance: routingPrefs.crossing_avoidance,
      routingQuality: routingPrefs.routing_quality,
    }).then((result) => {
      if (active) {
        layoutGraphRef.current = graph;
        setLayout(result);
      }
    }).catch((reason) => {
      if (active) setMessage(`Layout failed: ${String(reason)}`);
    });
    return () => { active = false; };
  }, [
    graph,
    editingFsm,
    preferences.layout.incremental_routing,
    preferences.layout.crossing_avoidance,
    preferences.layout.routing_quality,
  ]);

  useEffect(() => {
    return () => {
      if (dynamicLayoutTimerRef.current !== undefined) {
        window.clearTimeout(dynamicLayoutTimerRef.current);
        dynamicLayoutTimerRef.current = undefined;
      }
      activeLayoutTaskRef.current?.cancel();
      activeLayoutTaskRef.current = undefined;
    };
  }, [document?.document_id]);

  useEffect(() => {
    if (!graph) return;
    const key = `${graph.document_id}:${graph.design.id}`;
    if (!layout || layoutGraphRef.current !== graph) return;
    const pending = pendingArrangeFitRef.current;
    const arrangeFit = pending?.documentId === graph.document_id
      && pending.operations === JSON.stringify(draftRef.current?.operations);
    if (fittedDocumentRef.current === key && !arrangeFit) return;
    const frame = requestAnimationFrame(() => {
      canvasRef.current?.fitView();
      fittedDocumentRef.current = key;
      if (arrangeFit) pendingArrangeFitRef.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [graph, layout]);

  useEffect(() => {
    if (!snapshot || !backend) return;
    const documentId = snapshot.document.document_id;
    void backend.listProposals(documentId).then(items => {
      if (currentDocumentIdRef.current === documentId) setProposals(items);
    }).catch(() => undefined);
  }, [backend, snapshot]);

  useEffect(() => {
    if (!snapshot || !events) return;
    const documentId = snapshot.document.document_id;
    return events.subscribe(documentId, (event) => {
      if (event.kind === "lock.changed") {
        void inspectLease(documentId).catch(() => undefined);
        return;
      }
      if (event.kind === "proposal.changed") {
        void backend.listProposals(documentId).then(items => {
          if (currentDocumentIdRef.current === documentId) setProposals(items);
        }).catch(() => undefined);
        return;
      }
      if (event.kind !== "document.changed" || draftRef.current) return;
      void backend.get(documentId).then((next) => {
        if (currentDocumentIdRef.current !== documentId || draftRef.current) return;
        // A queued refresh can finish after a local save. Compare with the
        // current revision, not the snapshot captured by this subscription.
        if (next.revision === currentSnapshotRef.current?.revision) return;
        currentSnapshotRef.current = next;
        setSnapshot(next);
        setDocument(next.document);
        setSelection([]);
        setLayout(undefined);
        setMessage(`Updated ${next.document.label} from another client.`);
        if (source) void source.load(documentId).then(binding => {
          if (currentDocumentIdRef.current === documentId && !draftRef.current) setSourceBinding(binding);
        }).catch(() => undefined);
      }).catch((reason) => {
        setMessage(`Could not refresh the REST session: ${reason instanceof Error ? reason.message : String(reason)}`);
      });
    });
  }, [backend, events, lease, snapshot?.document.document_id, snapshot?.revision]);

  async function inspectLease(documentId: string): Promise<void> {
    if (transitioningRef.current) return;
    const held = currentLeaseRef.current;
    const current = await backend.getLease(documentId);
    if (transitioningRef.current || held !== currentLeaseRef.current || currentDocumentIdRef.current !== documentId) return;
    setRemoteLease(current);
    if (held && current?.lease_id !== held.lease_id) {
      currentLeaseRef.current = undefined;
      setLease(undefined);
      setLeaseLost(true);
      setMessage("Editing permission was lost. Your draft is preserved for download. Discard it before starting a new draft.");
    }
  }

  useEffect(() => {
    if (!snapshot) return;
    setLeaseLost(false);
    setRemoteLease(null);
    let active = true;
    void backend.getLease(snapshot.document.document_id).then(current => { if (active) setRemoteLease(current); }).catch(() => undefined);
    return () => { active = false; };
  }, [backend, snapshot?.document.document_id]);

  useEffect(() => {
    if (!lease || !snapshot) return;
    const documentId = snapshot.document.document_id;
    let active = true;
    const renew = async () => {
      try {
        const renewed = await backend.renewLease(documentId, lease.lease_id);
        if (active && currentLeaseRef.current?.lease_id === lease.lease_id) {
          currentLeaseRef.current = renewed;
          setLease(renewed);
          setRemoteLease(renewed);
        }
      } catch (reason) {
        if (!active) return;
        if (isLeaseConflict(reason)) await inspectLease(documentId).catch(() => undefined);
        else if (Date.parse(currentLeaseRef.current?.expires_at ?? "") <= Date.now()) {
          currentLeaseRef.current = undefined;
          setLease(undefined);
          setLeaseLost(true);
          setMessage("Editing permission expired. Your draft is preserved for download or discard.");
        } else setMessage("Could not renew editing permission. Your draft is preserved; saving still requires a valid lease.");
      }
    };
    const timer = window.setInterval(() => void renew(), 60_000);
    const resume = () => { if (globalThis.document.visibilityState === "visible") void renew(); };
    const release = () => backend.releaseLeaseOnExit?.(documentId, lease.lease_id);
    window.addEventListener("pagehide", release);
    globalThis.document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("pagehide", release);
      globalThis.document.removeEventListener("visibilitychange", resume);
      // The release compares lease IDs, so it cannot release a successor's lease.
      if (currentLeaseRef.current?.lease_id === lease.lease_id) release();
    };
  }, [backend, lease?.lease_id, snapshot?.document.document_id]);

  function mutate(operation: CircuitOperation, success: string): boolean {
    return mutateBatch([operation], success);
  }

  function mutateBatch(operations: CircuitOperation[], success: string): boolean {
    return !applyDraftOperations(operations, success);
  }

  function applyDraftOperations(operations: CircuitOperation[], success: string, afterApply?: () => void): string | undefined {
    const baseline = currentSnapshotRef.current;
    if (!baseline || !(operations.every(item => item.type === "set_fsm") ? canEditFsm : canEditCircuit || (canChangeInterface && operations.every(item => item.type === "update_component" && item.component.id === document?.components[0]?.id))) || savingRef.current) {
      const detail = sourceBinding?.message ?? "Circuit changes are unavailable. Check the current edit access.";
      setMessage(detail);
      return detail;
    }
    if (componentDefinitionLocked && operations.some(changesBoundaryDefinition)) {
      const detail = "Unlock the Component definition before changing its boundary ports.";
      setMessage(detail);
      return detail;
    }
    const active = draftRef.current;
    const draft = active ?? new CircuitDraft(baseline.document, baseline.revision);
    const diagnostics = draft.applyBatch(operations);
    const errors = diagnostics.filter((item) => item.severity === "error");
    if (errors.length) {
      const detail = errors.map((item) => item.message).join(" · ");
      setMessage(detail);
      return detail;
    }
    if (!active) {
      void startDraft(baseline, draft, success).then(opened => { if (opened) afterApply?.(); });
      return undefined;
    }
    setDocument(draft.document);
    draftChangeRef.current += 1;
    setMessage(success);
    afterApply?.();
    return undefined;
  }

  function openFsmPanel(panel: "inspector" | "settings"): void {
    setActivePanel(panel);
    setPreferences(current => current.ui.inspector_open ? current
      : { ...current, ui: { ...current.ui, inspector_open: true } });
  }

  function focusFsmIssue(path: string | undefined): void {
    const [, section, encodedState, , edgeIndex] = path?.split("/") ?? [];
    const panel = section === "states" ? "inspector" : "settings";
    if (encodedState && section === "states") {
      const stateId = encodedState.replaceAll("~1", "/").replaceAll("~0", "~");
      setFsmSelection({ stateId, transitionId: document?.fsm?.graph.states[stateId]?.transitions[Number(edgeIndex)]?.id });
    }
    openFsmPanel(panel);
    requestAnimationFrame(() => {
      const root = appRef.current;
      const field = Array.from(root?.querySelectorAll<HTMLElement>("[data-fsm-field]") ?? [])
        .find(element => element.dataset.fsmField === path);
      (field ?? root?.querySelector<HTMLElement>(`[aria-label="FSM ${panel}"]`))?.focus();
    });
  }

  function saveFsmDraft(value: FsmDraftValue): boolean {
    const points = placeFsmStates(value.graph, value.points);
    const saved = mutate({ operation_id: operationId("fsm"), type: "set_fsm", value: { ...value, points } }, "FSM draft updated.");
    if (saved && fsmIssues.length) { setFsmIssues([]); setSaveError(""); }
    return saved;
  }

  function changeFsm(edit: (value: FsmDraftValue) => void): boolean {
    const value = (draftRef.current?.document ?? document)?.fsm;
    if (!value || !canEditFsm) return false;
    const next = structuredClone(value);
    next.points = placeFsmStates(next.graph, next.points);
    edit(next);
    return saveFsmDraft(next);
  }

  async function createFsm(): Promise<void> {
    if (!draftRef.current) await startDraft();
    const draft = draftRef.current;
    if (!draft?.document.fsm_interface || draft.document.fsm) return;
    const issues = draft.apply({ operation_id: operationId("fsm"), type: "set_fsm", value: {
      graph: { version: 1, clock: "", reset: "", reset_state: "", reset_active: 0, reset_mode: "sync", defaults: {}, states: {} },
      points: {},
    } });
    if (issues.some(issue => issue.severity === "error")) {
      setMessage(issues.map(issue => issue.message).join(" · "));
      return;
    }
    draftChangeRef.current += 1;
    setDocument(draft.document);
    setFsmSelection(undefined);
    openFsmPanel("settings");
    setMessage("Private FSM draft opened. Use Save to Spec to keep it.");
  }

  function addFsmTransition(source: string, target: string): boolean {
    const states = draftRef.current?.document.fsm?.graph.states;
    if (!states?.[source] || !states[target]) return false;
    const id = operationId("edge");
    if (!changeFsm(value => {
      const edges = value.graph.states[source].transitions;
      const fallback = edges.findIndex(edge => edge.guard === null);
      edges.splice(fallback < 0 ? edges.length : fallback, 0, {
        id, target, guard: { kind: "compare", port: "", op: "==", value: "0" }, outputs: {},
      });
    })) return false;
    setFsmSelection({ stateId: source, transitionId: id });
    openFsmPanel("inspector");
    return true;
  }

  function executeFsmCommand(invocation: CircuitActionInvocation): boolean | undefined {
    const selected = fsmCommandSelection(invocation.target, fsmSelection);
    switch (invocation.commandId) {
      case "add-fsm-state": {
        const id = operationId("state");
        if (!changeFsm(value => {
          value.points[id] = freeFsmPoint(value.points, invocation.circuitPoint);
          let number = Object.keys(value.graph.states).length + 1;
          const names = new Set(Object.values(value.graph.states).map(state => state.name));
          while (names.has(`State ${number}`)) number++;
          value.graph.states[id] = { name: `State ${number}`, transitions: [] };
        })) return false;
        setFsmSelection({ stateId: id });
        openFsmPanel("inspector");
        requestAnimationFrame(() => appRef.current?.querySelector<HTMLElement>(`[data-fsm-field="/states/${id}/name"]`)?.focus());
        return true;
      }
      case "add-fsm-transition": setFsmTransitionDialog({ source: selected?.stateId }); return true;
      case "set-fsm-reset": return Boolean(selected && changeFsm(value => { value.graph.reset_state = selected.stateId; }));
      case "delete-selection": {
        if (!selected) return false;
        if (!changeFsm(value => {
          if (selected.transitionId) {
            const state = value.graph.states[selected.stateId];
            state.transitions = state.transitions.filter(edge => edge.id !== selected.transitionId);
            return;
          }
          delete value.graph.states[selected.stateId];
          delete value.points[selected.stateId];
          if (value.graph.reset_state === selected.stateId) value.graph.reset_state = "";
          for (const state of Object.values(value.graph.states)) {
            state.transitions = state.transitions.filter(edge => edge.target !== selected.stateId);
          }
        })) return false;
        setFsmSelection(selected.transitionId ? { stateId: selected.stateId } : undefined);
        return true;
      }
      case "raise-fsm-priority":
      case "lower-fsm-priority": return Boolean(selected && changeFsm(value => {
        const edges = value.graph.states[selected.stateId].transitions;
        const index = edges.findIndex(edge => edge.id === selected.transitionId);
        const other = index + (invocation.commandId === "raise-fsm-priority" ? -1 : 1);
        [edges[index], edges[other]] = [edges[other], edges[index]];
      }));
      case "remove-fsm":
        setConfirmation({ title: "Remove FSM?", message: "Save to Spec will remove the graph and its layout.",
          confirmLabel: "Remove FSM", onConfirm: () => {
            setConfirmation(undefined);
            if (mutate({ operation_id: operationId("fsm"), type: "set_fsm", value: null }, "FSM removal staged.")) {
              setFsmIssues([]); setSaveError(""); setActivePanel("inspector");
            }
          } });
        return true;
      case "arrange-all": return changeFsm(value => { value.points = placeFsmStates(value.graph); });
      case "fit-circuit": fsmCanvasRef.current?.fitView(); return true;
      case "clear-selection": setFsmSelection(undefined); return true;
      case "center-selection":
        if (invocation.target) setFsmSelection(selected);
        requestAnimationFrame(() => fsmCanvasRef.current?.centerSelection());
        return true;
      case "zoom-in": fsmCanvasRef.current?.zoomIn(); return true;
      case "zoom-out": fsmCanvasRef.current?.zoomOut(); return true;
      case "pan-up":
      case "pan-down":
      case "pan-left":
      case "pan-right":
        fsmCanvasRef.current?.pan(invocation.commandId.slice(4) as "left" | "right" | "up" | "down");
        return true;
      default: return undefined;
    }
  }

  async function startDraft(
    base = currentSnapshotRef.current,
    candidate?: CircuitDraft,
    success?: string,
  ): Promise<CircuitDraft | undefined> {
    if (!base || acquiringRef.current || recovering || leaseLost) return undefined;
    if (currentLeaseRef.current) return candidate ? undefined : draftRef.current;
    if (draftRef.current) return undefined;
    const documentId = base.document.document_id;
    const bindingId = sourceBindingRef.current?.id;
    acquiringRef.current = true;
    acquiringDraftRef.current = candidate;
    setEditingBusy(true);
    setSaved(false);
    let acquired: EditLease | undefined;
    try {
      if (bindingId && source?.checkAccess && !await source.checkAccess(documentId)) {
        throw new Error("Spec edit access is required.");
      }
      acquired = await backend.acquireLease(documentId, clientId);
      const latest = await backend.get(documentId);
      if (currentDocumentIdRef.current !== documentId || sourceBindingRef.current?.id !== bindingId) return undefined;
      if (latest.revision !== base.revision || currentSnapshotRef.current?.revision !== base.revision) {
        currentSnapshotRef.current = latest;
        setSnapshot(latest);
        setDocument(latest.document);
        setMessage("The Circuit changed. Review the latest changes and try again.");
        return undefined;
      }
      const draft = candidate ?? new CircuitDraft(latest.document, latest.revision);
      draftRef.current = draft;
      currentLeaseRef.current = acquired;
      setLease(acquired);
      setRemoteLease(acquired);
      acquired = undefined;
      setLeaseLost(false);
      setDocument(draft.document);
      if (success) {
        draftChangeRef.current += 1;
        setMessage(success);
      }
      return draft;
    } catch (reason) {
      if (currentDocumentIdRef.current === documentId) {
        setMessage(reason instanceof Error ? reason.message : String(reason));
        await inspectLease(documentId).catch(() => undefined);
      }
      return undefined;
    } finally {
      if (acquired) await backend.releaseLease(documentId, acquired.lease_id).catch(() => undefined);
      acquiringDraftRef.current = undefined;
      acquiringRef.current = false;
      setEditingBusy(false);
    }
  }

  function confirmTakeover(): void {
    if (!snapshot || !remoteLease || lease || recovering || draftRef.current || systemVerilog) return;
    const documentId = snapshot.document.document_id;
    const expectedLeaseId = remoteLease.lease_id;
    setConfirmation({
      title: "Take over editing?",
      message: "The other draft will lose permission to save. Its unsaved changes will not transfer. Your new draft will start from the latest saved source.",
      confirmLabel: "Take over editing",
      onConfirm: () => {
        setConfirmation(undefined);
        setRecovering(true);
        void (async () => {
          try {
            const result = sourceBinding
              ? await source?.recover?.(documentId, expectedLeaseId, clientId)
              : { lease: await backend.takeOverLease(documentId, expectedLeaseId, clientId), snapshot: await backend.get(documentId), state: undefined };
            if (!result) throw new Error("This host does not support source draft recovery.");
            if (currentDocumentIdRef.current !== documentId) {
              await backend.releaseLease(documentId, result.lease.lease_id);
              return;
            }
            setSnapshot(result.snapshot);
            setDocument(result.snapshot.document);
            setSourceBinding(result.state ?? sourceBinding);
            setLayout(undefined);
            setSelection([]);
            draftRef.current = new CircuitDraft(result.snapshot.document, result.snapshot.revision);
            currentLeaseRef.current = result.lease;
            setLease(result.lease);
            setRemoteLease(result.lease);
            setLeaseLost(false);
            setSourceConflict(false);
            setMessage("Editing taken over. The new draft uses the latest saved source.");
          } catch (reason) {
            setMessage(reason instanceof Error ? reason.message : String(reason));
            await inspectLease(documentId).catch(() => undefined);
          } finally { setRecovering(false); }
        })();
      },
    });
  }

  async function createInternalDesign(acquire = false, target = snapshot, binding = sourceBinding): Promise<void> {
    if (!target || !source?.prepareInternalDesign || !binding?.capabilities.includes("create-internal-design") || sourceBusy || transitioningRef.current || acquiringRef.current) return;
    if (acquire && !currentLeaseRef.current) await startDraft(target);
    const activeLease = currentLeaseRef.current;
    const activeSnapshot = currentSnapshotRef.current;
    if (!activeLease || !activeSnapshot || activeSnapshot.document.document_id !== target.document.document_id) return;
    transitionRequestRef.current ??= operationId("prepare_design");
    creationLeaseRef.current = activeLease.lease_id;
    setSourceBusy(true);
    transitioningRef.current = true;
    try {
      const result = await source.prepareInternalDesign(activeSnapshot.document.document_id, activeLease.lease_id, transitionRequestRef.current);
      if (!result.accepted || !result.snapshot || !result.lease || !result.state) throw new Error(result.diagnostics.map(item => item.message).join(" · ") || "Could not prepare the internal Design.");
      currentSnapshotRef.current = result.snapshot;
      setSnapshot(result.snapshot);
      setDocument(result.snapshot.document);
      setSourceBinding(result.state);
      setSourceDescription(result.state.message ?? "Private internal Design. Save to Spec to create and assign it.");
      currentLeaseRef.current = result.lease;
      creationLeaseRef.current = result.lease.lease_id;
      setLease(result.lease);
      setRemoteLease(result.lease);
      setLeaseLost(false);
      draftRef.current = new CircuitDraft(result.snapshot.document, result.snapshot.revision);
      sourceSaveRef.current = undefined;
      transitionRequestRef.current = undefined;
      setLayout(undefined);
      setSelection([]);
      setMessage("Private internal Design opened. Save to Spec creates and assigns it. Cancel changes discards it.");
    } catch (reason) {
      setMessage(`Could not confirm Design preparation. Retry Add Circuit. ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally { transitioningRef.current = false; setSourceBusy(false); }
  }

  async function save(disposition?: "retain_narrative" | "remove", openInstanceName?: string, returnAfterSave = false): Promise<void> {
    if (savingRef.current || sourceBusy) return;
    if (editingFsm && document?.fsm && document.fsm_interface?.active_sv && !disposition && !sourceSaveRef.current) {
      setSvChoice({ openInstanceName, returnToParent: returnAfterSave, targetLabel: "FSM" });
      return;
    }
    if (sourceBinding?.pendingInternalDesign && sourceBinding.svChoiceRequired && !disposition && !sourceSaveRef.current) {
      setSvChoice({ openInstanceName, returnToParent: returnAfterSave, targetLabel: "internal Design" });
      return;
    }
    setSvChoice(undefined);
    setFsmIssues([]);
    setSaveError("");
    setNavigationAlert("");
    savingRef.current = true;
    setSourceBusy(true);
    let savedAndShouldReturn = false;
    try {
      const saved = await saveDraft(disposition, () => save(disposition, openInstanceName, returnAfterSave));
      if (saved && openInstanceName !== undefined) {
        const instance = saved.document.design.instances.find(item => item.label === openInstanceName);
        if (instance) await openSavedComponent(saved.document, instance.id);
        else setMessage("Changes saved to the source. The selected Instance is unavailable.");
      } else if (saved && returnAfterSave && !draftRef.current && !currentLeaseRef.current) {
        savedAndShouldReturn = true;
      }
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : String(reason));
      if (isLeaseConflict(reason) && snapshot) {
        await inspectLease(snapshot.document.document_id).catch(() => undefined);
        setMessage("Editing permission changed. Your draft is preserved for download or discard.");
      } else setMessage(`Save failed. The complete draft is preserved. ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally { savingRef.current = false; setSourceBusy(false); }
    if (savedAndShouldReturn) {
      await navigateToParent();
    }
  }

  async function saveDraft(
    disposition: "retain_narrative" | "remove" | undefined,
    retrySave: () => Promise<void>,
  ): Promise<CircuitSnapshot | undefined> {
    const draft = draftRef.current;
    const proposalId = draft?.proposalId;
    const saveLeaseId = lease?.lease_id ?? sourceSaveRef.current?.leaseId;
    if (!snapshot || !backend || !saveLeaseId || !draft) return;
    if (!draft.dirty && !sourceBinding?.pendingInternalDesign) {
      await cancel();
      return undefined;
    }
    if (sourceBinding) {
      if (!editingFsm && !sourceBinding.writable && !canChangeInterface) return;
      // Retry the reviewed batch even if the canvas has since recalculated its layout.
      const retry = sourceSaveRef.current?.version === draftChangeRef.current ? sourceSaveRef.current : undefined;
      if (!retry && !editingFsm && !sourceBinding.interfacePreview && (!layout || layoutGraphRef.current !== graph)) {
        setSaveError("Wait for the circuit layout to finish, then save again.");
        setMessage("Wait for the visible circuit layout before saving to the source.");
        return;
      }
      // Persist the actual visible geometry alongside semantic edits. Generated
      // layout is not source state until it joins this revision-guarded save batch.
      const materialize: CircuitOperation[] = retry || editingFsm || sourceBinding.interfacePreview || !layout ? [] : [
        // Layout settings also give a blank Design a valid source-save batch.
        { operation_id: operationId("save_layout"), type: "set_layout_settings", direction: layout.layout.direction, grid_size: draft.document.layout.grid_size },
        ...Object.entries(layout.layout.node_geometry).map(([instanceId, geometry]) => ({
          operation_id: operationId("save_geometry"),
          type: "set_instance_geometry" as const,
          instance_id: instanceId,
          geometry,
        })),
        ...Object.entries(layout.layout.terminal_placements).filter(([, placement]) => placement.locked === true).map(([terminalKey, placement]) => ({
          operation_id: operationId("save_placement"),
          type: "set_terminal_placement" as const,
          terminal_key: terminalKey,
          placement,
        })),
        ...Object.entries(layout.layout.net_routes).map(([netId, route]) => ({
          operation_id: operationId("save_route"),
          type: "set_net_route" as const,
          net_id: netId,
          route,
        })),
      ];
      const materializeDiagnostics = draft.applyBatch(materialize);
      const materializeErrors = materializeDiagnostics.filter((item) => item.severity === "error");
      if (materializeErrors.length) {
        setSaveError(materializeErrors.map((item) => item.message).join(" · "));
        setMessage(materializeErrors.map((item) => item.message).join(" · "));
        return;
      }
      setDocument(draft.document);
      if (!retry) draftChangeRef.current += 1;
      if (!source) {
        setSaveError("This host did not provide a writable source adapter.");
        setMessage("This host did not provide a writable source adapter.");
        return;
      }
      const pendingSave = retry ?? { version: draftChangeRef.current, batch: draft.toBatch(operationId("source_save")), disposition, leaseId: saveLeaseId };
      sourceSaveRef.current = pendingSave;
      let result;
      try {
        result = await source.commit(
          snapshot.document.document_id,
          pendingSave.batch,
          pendingSave.leaseId,
          proposalId,
          pendingSave.disposition,
          pendingSave.sharedInterfaceApproval,
        );
      } catch (reason) {
        if (isLeaseConflict(reason)) throw reason;
        setSaveError(`The save response could not be confirmed. Retry Save to Spec. ${reason instanceof Error ? reason.message : String(reason)}`);
        setMessage(`The source save response was lost or failed. The complete draft is preserved; retry the save. ${reason instanceof Error ? reason.message : String(reason)}`);
        return;
      }
      if (result.sharedInterfaceApproval && !result.accepted) {
        const approval = result.sharedInterfaceApproval;
        setConfirmation({
          title: "Approve shared Component interface changes?",
          message: approval.affected_instances.join("\n"),
          confirmLabel: "Approve and save to Spec",
          destructive: false,
          onConfirm: () => {
            setConfirmation(undefined);
            if (pendingSave.version !== draftChangeRef.current || sourceSaveRef.current !== pendingSave) return;
            sourceSaveRef.current = { ...pendingSave, sharedInterfaceApproval: approval.revision };
            void retrySave();
          },
          onCancel: () => { sourceSaveRef.current = undefined; },
        });
        return;
      }
      if (!result.accepted || !result.snapshot) {
        sourceSaveRef.current = undefined;
        const issues = editingFsm ? result.diagnostics.filter(item => item.code === "fsm_field_invalid") : [];
        const detail = issues.length ? `Correct ${issues.length} FSM ${issues.length === 1 ? "field" : "fields"} before saving.`
          : result.diagnostics.map(item => item.message).join(" · ") || "The Spec service rejected the save.";
        setFsmIssues(issues);
        setSaveError(detail);
        const conflict = result.diagnostics.some((item) => item.code === "source_revision_conflict");
        setSourceConflict(conflict);
        setRecoveryCollapsed(false);
        setMessage(detail);
        return;
      }
      // Close the private draft only after the adapter returns its authoritative
      // snapshot. Rejected or uncertain saves above preserve the complete draft.
      currentSnapshotRef.current = result.snapshot;
      sourceSaveRef.current = undefined;
      creationLeaseRef.current = undefined;
      draftRef.current = undefined;
      setLease(undefined);
      currentLeaseRef.current = undefined;
      setLeaseLost(false);
      setRemoteLease(null);
      setStagedProposalId(undefined);
      if (proposalId) setProposals(current => current.filter(item => item.proposal_id !== proposalId));
      setSnapshot(result.snapshot);
      setDocument(result.snapshot.document);
      setSelection([]);
      setSourceBinding(result.state ?? { ...sourceBinding, revision: result.revision });
      setSourceConflict(false);
      setSaved(true);
      setMessage("Changes saved to the source.");
      const savedDocumentId = result.snapshot.document.document_id;
      void backend.listProposals(snapshot.document.document_id).then(proposals => {
        if (currentDocumentIdRef.current === savedDocumentId) setProposals(proposals);
      }).catch(() => undefined);
      return result.snapshot;
    }
    const saveVersion = draftChangeRef.current;
    const independentSave = independentSaveRef.current?.version === saveVersion
      ? independentSaveRef.current
      : { version: saveVersion, batch: draft.toBatch(operationId("draft_save")) };
    independentSaveRef.current = independentSave;
    const result = await backend.commit(
      snapshot.document.document_id,
      independentSave.batch,
      saveLeaseId,
      draft.proposalId,
    );
    if (result.status !== "accepted" || !result.snapshot) {
      setSaveError(result.diagnostics.map((item) => item.message).join(" · ") || "The Circuit service rejected the save.");
      setMessage(result.diagnostics.map((item) => item.message).join(" · "));
      return;
    }
    try { await backend.releaseLease(snapshot.document.document_id, saveLeaseId); }
    catch (reason) { if (!isLeaseConflict(reason)) throw reason; }
    currentSnapshotRef.current = result.snapshot;
    independentSaveRef.current = undefined;
    setStagedProposalId(undefined);
    if (proposalId) setProposals(current => current.filter(item => item.proposal_id !== proposalId));
    draftRef.current = undefined;
    setLease(undefined);
    currentLeaseRef.current = undefined;
    setLeaseLost(false);
    setRemoteLease(null);
    setSnapshot(result.snapshot);
    setDocument(result.snapshot.document);
    setSaved(true);
    await downloadCircuitDocument(result.snapshot.document);
    setMessage(`Saved and downloaded ${circuitDocumentFilename(result.snapshot.document)}.`);
    return result.snapshot;
  }

  async function reopenLatestSource(): Promise<void> {
    if (!snapshot || !sourceBinding || !source) return;
    if (sourceBinding.pendingInternalDesign) { await cancel(); return; }
    if (sourceBusy || transitioningRef.current) return;
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      if (lease) await backend.releaseLease(snapshot.document.document_id, lease.lease_id);
      currentLeaseRef.current = undefined;
      setLease(undefined);
      // Retain the private draft until the replacement snapshot is confirmed.
      const result = await source.reload(snapshot.document.document_id);
      if (!result.accepted || !result.snapshot) throw new Error(result.diagnostics.map(item => item.message).join(" · ") || "Could not open the latest Spec.");
      draftRef.current?.cancel();
      draftRef.current = undefined;
      sourceSaveRef.current = undefined;
      currentSnapshotRef.current = result.snapshot;
      setStagedProposalId(undefined);
      setSnapshot(result.snapshot);
      setDocument(result.snapshot.document);
      setSourceBinding(result.state ?? { ...sourceBinding, revision: result.revision });
      setSelection([]);
      setSourceConflict(false);
      setSaveError("");
      setLeaseLost(false);
      setRemoteLease(null);
      void backend.listProposals(snapshot.document.document_id).then(setProposals).catch(() => undefined);
      setMessage("Reopened the latest source revision. The previous unsaved draft was discarded.");
    } catch (reason) {
      setSaveError(`Could not open the latest Spec. Your draft is preserved for download. ${reason instanceof Error ? reason.message : String(reason)}`);
      setLeaseLost(true);
    } finally { transitioningRef.current = false; setSourceBusy(false); }
  }

  async function cancelDraft(): Promise<void> {
    if (transitioningRef.current || savingRef.current || acquiringRef.current) return;
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      await cancel(true);
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
  }

  async function cancel(requireLeaseRelease = false): Promise<void> {
    if (!snapshot || !backend) return;
    if (stagedProposalId) {
      try {
        await backend.decideProposal(snapshot.document.document_id, stagedProposalId, "reject");
        setProposals(current => current.filter(item => item.proposal_id !== stagedProposalId));
      } catch (reason) {
        setMessage(`Could not confirm proposal rejection. Your draft is preserved. ${String(reason)}`);
        if (requireLeaseRelease) throw reason;
        return;
      }
    }
    independentSaveRef.current = undefined;
    let releaseWarning = "";
    let restored: CircuitSnapshot | undefined;
    let releaseLease = lease ?? currentLeaseRef.current;
    let displaced = false;
    if (sourceBinding?.pendingInternalDesign) {
      const current = await backend.getLease(snapshot.document.document_id);
      if (current && current.lease_id !== (releaseLease?.lease_id ?? creationLeaseRef.current)) {
        // Discard only this client's preserved draft after takeover. The new
        // designer's lease and pending source state must remain intact.
        restored = await backend.get(snapshot.document.document_id);
        const latestState = await source?.load(snapshot.document.document_id);
        setSnapshot(restored);
        currentSnapshotRef.current = restored;
        setSourceBinding(latestState);
        setRemoteLease(current);
        setLayout(undefined);
        setSelection([]);
        releaseLease = undefined;
        displaced = true;
      }
    }
    if (!displaced && (sourceBinding?.pendingInternalDesign || transitionRequestRef.current)) {
      const wasTransitioning = transitioningRef.current;
      transitioningRef.current = true;
      try {
        let leaseId = releaseLease?.lease_id ?? creationLeaseRef.current;
        if (!leaseId || !source?.discardInternalDesign) throw new Error("The source adapter cannot discard this pending Design.");
        let pending = sourceBinding?.pendingInternalDesign;
        if (transitionRequestRef.current && !pending) {
          const latestState = await source.load(snapshot.document.document_id);
          if (!latestState) throw new Error("Could not confirm whether Design preparation succeeded.");
          pending = latestState.pendingInternalDesign;
          if (pending) {
            try {
              const prepared = await source.prepareInternalDesign?.(snapshot.document.document_id, leaseId, transitionRequestRef.current);
              if (!prepared?.accepted || !prepared.lease) throw new Error("Retry Add Circuit to confirm preparation before discarding it.");
              leaseId = prepared.lease.lease_id;
              creationLeaseRef.current = leaseId;
              currentLeaseRef.current = prepared.lease;
            } catch (reason) {
              // An expired lease can still discard. A successor's lease will
              // reject the discard below and preserve this client's draft.
              if (!isLeaseConflict(reason)) throw reason;
            }
          } else setSourceBinding(latestState);
        }
        if (pending) {
          discardRequestRef.current ??= operationId("discard_design");
          const result = await source.discardInternalDesign(snapshot.document.document_id, leaseId, discardRequestRef.current);
          if (!result.accepted || !result.snapshot || !result.state) throw new Error(result.diagnostics.map(item => item.message).join(" · ") || "Could not discard the pending Design.");
          restored = result.snapshot;
          releaseLease = result.lease;
          currentLeaseRef.current = result.lease;
          setSnapshot(restored);
          currentSnapshotRef.current = restored;
          setSourceBinding(result.state);
          setSourceDescription(result.state.message ?? "Component interface preview.");
          setLayout(undefined);
          setSelection([]);
        }
      } catch (reason) {
        setMessage(`Discard failed. Your draft is preserved. ${reason instanceof Error ? reason.message : String(reason)}`);
        if (requireLeaseRelease) throw reason;
        return;
      } finally { transitioningRef.current = wasTransitioning; }
    }
    sourceSaveRef.current = undefined;
    transitionRequestRef.current = undefined;
    discardRequestRef.current = undefined;
    creationLeaseRef.current = undefined;
    if (releaseLease) {
      try { await backend.releaseLease(snapshot.document.document_id, releaseLease.lease_id); }
      catch (reason) {
        if (!isLeaseConflict(reason)) {
          if (requireLeaseRelease) throw reason;
          releaseWarning = ` Lease release failed; it will expire automatically. ${String(reason)}`;
        }
      }
    }
    draftRef.current?.cancel();
    draftRef.current = undefined;
    setLease(undefined);
    currentLeaseRef.current = undefined;
    if (releaseLease && !releaseWarning) {
      setRemoteLease(current => current?.lease_id === releaseLease.lease_id ? null : current);
    }
    setLeaseLost(false);
    setStagedProposalId(undefined);
    setDocument((restored ?? snapshot).document);
    setSaveError("");
    setNavigationAlert("");
    setFsmIssues([]);
    setSourceConflict(false);
    setMessage(`Draft cancelled. No changes were persisted.${releaseWarning}`);
    try {
      const latest = await backend.get(snapshot.document.document_id);
      if (currentDocumentIdRef.current === latest.document.document_id && !draftRef.current) {
        setSnapshot(latest);
        setDocument(latest.document);
        if (sourceBinding) {
          const binding = await source?.load(latest.document.document_id);
          if (currentDocumentIdRef.current === latest.document.document_id && !draftRef.current) setSourceBinding(binding);
        }
      }
    } catch { /* Retain the readable accepted snapshot if the service is unavailable. */ }
  }

  function undoDraft(direction: "undo" | "redo"): void {
    const draft = draftRef.current;
    if (!draft) return;
    setDocument(direction === "undo" ? draft.undo() : draft.redo());
    if (fsmIssues.length) { setFsmIssues([]); setSaveError(""); }
    draftChangeRef.current += 1;
    setMessage(direction === "undo" ? "Draft change undone." : "Draft change redone.");
  }

  function setComponentDefinitionLocked(id: string, locked: boolean): void {
    const component = document?.components.find(item => item.id === id);
    if (!component || component.origin !== "local") return;
    mutate({
      operation_id: operationId("component_definition_lock"),
      type: "update_component",
      component: { ...component, editable: !locked },
    }, locked ? "Component definition locked." : "Component definition unlocked.");
  }

  function addLocalComponent(rawName: string, ports: PortFields[]): string | undefined {
    if (!document || !canEditCircuit) return "Component creation is unavailable in this view.";
    let componentName: string;
    try { componentName = cleanHumanName(rawName); }
    catch (error) { return error instanceof Error ? error.message : String(error); }

    const terminals: TerminalDefinition[] = [];
    const names = new Set<string>();
    for (const [index, port] of ports.entries()) {
      try {
        const label = cleanHumanName(port.label);
        if (!isSourceIdentifier(label)) throw new Error(sourceBinding?.identifierHint ?? "Use a source-compatible port name.");
        const key = humanNameKey(label);
        if (names.has(key)) throw new Error("A port with this name already exists.");
        const id = uniqueSlug(label, terminals.map(terminal => terminal.id));
        const terminal = { id, label, direction: port.direction, width: parseBoundaryPortWidth(port.width), category: "port" as const };
        if (!validateContractDefinition("TerminalDefinition", terminal).valid) throw new Error("Enter a valid port name, direction, and wire width or range.");
        names.add(key);
        terminals.push(terminal);
      } catch (error) {
        return `Port ${index + 1}. ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    const componentId = uniqueSlug(componentName, document.components.map(item => item.id));
    const component: ComponentDefinition = {
      id: componentId,
      label: componentName,
      origin: "local",
      editable: true,
      terminals,
      parameters: [],
      appearance: { renderer_key: "generic", properties: {} },
    };
    const instanceId = uniqueSlug(componentName, document.design.instances.flatMap(item => [item.id, item.label]));
    const geometry = computeNewInstanceGeometry(document, layout, instancePlacementPoint, preferences.layout.incremental_placement);
    return applyDraftOperations(
      buildCreateAndPlaceOperations({ component, instanceId, geometry, operationId }),
      `Added Component ${componentName} and placed a new Instance.`,
      () => {
        setSelection([{ kind: "node", id: instanceId }]);
        maybeScheduleDynamicAutoLayout("Added Instance");
      },
    );
  }

  function placeInstance(componentId: string, requestedName?: string): boolean {
    if (!document || !canEditCircuit) return false;
    const component = document.components.find(item => item.id === componentId);
    if (!component) return false;
    const instanceId = requestedName?.trim() || uniqueSlug(component.label, document.design.instances.flatMap(item => [item.id, item.label]));
    const operations: CircuitOperation[] = [
      {
        operation_id: operationId("instance"),
        type: "add_instance",
        instance: { id: instanceId, label: instanceId, component_id: component.id, parameter_values: {} },
      },
    ];
    if (instancePlacementPoint) {
      const grid = document.layout.grid_size || 20;
      operations.push({
        operation_id: operationId("geometry"),
        type: "set_instance_geometry",
        instance_id: instanceId,
        geometry: {
          x: Math.round((instancePlacementPoint.x - 90) / grid) * grid,
          y: Math.round((instancePlacementPoint.y - 50) / grid) * grid,
          width: 180,
          height: 100,
          pinned: false,
        },
      });
    } else if (preferences.layout.incremental_placement === "neighbor-aware") {
      operations.push({
        operation_id: operationId("geometry"),
        type: "set_instance_geometry",
        instance_id: instanceId,
        geometry: computeNewInstanceGeometry(document, layout, undefined, preferences.layout.incremental_placement),
      });
    }
    return !applyDraftOperations(operations, `Placed ${component.label} as ${instanceId}.`, () => {
      setSelection([{ kind: "node", id: instanceId }]);
      maybeScheduleDynamicAutoLayout("Placed Instance");
    });
  }

  function addBoundaryPort(name: string, direction: "input" | "output" | "inout", rawWidth: string,
    binding?: { struct_type: string; struct_bindings: Record<string, string> }): string | undefined {
    if (!document || !canAddBoundaryPort) return addPortDisabledReason ?? "Port creation is unavailable.";
    try {
      const label = cleanHumanName(name);
      if (!isSourceIdentifier(label)) return sourceBinding?.identifierHint ?? "Use a source-compatible port name.";
      if (document.design.boundary_terminals.some(port => humanNameKey(port.label) === humanNameKey(label))) return "A port with this name already exists.";
      const id = uniqueSlug(label, document.design.boundary_terminals.map(item => item.id));
      const terminal = { id, label, direction, width: binding ? binding.struct_type : parseBoundaryPortWidth(rawWidth),
        category: "port" as const, ...binding };
      const validation = validateContractDefinition("TerminalDefinition", terminal);
      if (!validation.valid) return "Enter a valid port name, direction, and wire width or range.";
      if (!mutate({ operation_id: operationId("boundary"), type: "add_boundary_terminal", terminal }, `Added boundary port ${label}.`)) return "The port could not be added. Check the circuit status and edit access.";
      setSelection([{ kind: "boundary", id }]);
      maybeScheduleDynamicAutoLayout("Added boundary port");
      return undefined;
    } catch (error) { return error instanceof Error ? error.message : String(error); }
  }

  function addFsmPort(name: string, direction: "input" | "output" | "inout", rawWidth: string): string | undefined {
    if (!canAddFsmPort) return "Port creation is unavailable in this view.";
    const id = name.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id)) return "Enter a valid port ID.";
    if (fsmPorts.some(port => port.id === id)) return "A port with this ID already exists.";
    if (direction === "inout") return "Select Input or Output for an FSM port.";
    const width = Number(rawWidth);
    if (!/^\d+$/.test(rawWidth.trim()) || !Number.isSafeInteger(width) || width < 1) return "Enter a positive whole number for the width.";
    const port = { id, width, direction: direction === "input" ? "in" : "out" } as const;
    if (!changeFsm(value => { value.new_ports = [...(value.new_ports ?? []), port]; })) return "The port could not be added.";
    return undefined;
  }

  function openAddPort(trigger?: HTMLElement): void {
    executeCircuitAction({ commandId: "add-boundary-port", source: "toolbar", trigger });
  }

  function closeAnchoredPortForm(close: () => void, restoreFocus = true): void {
    close();
    setPortFormAnchor(undefined);
    if (restoreFocus) {
      const trigger = portFormAnchor instanceof HTMLElement ? portFormAnchor
        : appRef.current?.querySelector<HTMLElement>('[data-testid="circuit-canvas"]');
      if (trigger?.isConnected) requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
    }
  }

  function editablePort(key: string): { terminal: TerminalDefinition; component?: ComponentDefinition } | undefined {
    if (!document || !canEditCircuit) return undefined;
    const [parentId, terminalId] = key.split(":");
    if (parentId === "boundary") {
      const terminal = document.design.boundary_terminals.find(item => item.id === terminalId);
      return boundaryPortsAvailable && terminal && terminal.category !== "interface" && !portRestriction(terminal) ? { terminal } : undefined;
    }
    const instance = document.design.instances.find(item => item.id === parentId);
    const component = document.components.find(item => item.id === instance?.component_id);
    if (!component?.editable || component.origin !== "local") return undefined;
    if (sourceBinding && snapshot?.document.components.some(item => item.id === component.id)) return undefined;
    const terminal = component.terminals.find(item => item.id === terminalId);
    return terminal && terminal.category !== "interface" ? { terminal, component } : undefined;
  }

  function applyPortEdit(key: string, fields: PortFields): string | undefined {
    const target = editablePort(key);
    if (!document || !target) return "This port cannot be edited in this view.";
    const { terminal, component } = target;
    try {
      const label = cleanHumanName(fields.label);
      if (!isSourceIdentifier(label)) return sourceBinding?.identifierHint ?? "Use a source-compatible port name.";
      const ports = component?.terminals ?? document.design.boundary_terminals;
      if (ports.some(port => port.id !== terminal.id && humanNameKey(port.label) === humanNameKey(label))) return "A port with this name already exists.";
      const updated = { ...terminal, label, direction: fields.direction, width: parseBoundaryPortWidth(fields.width) };
      if (!validateContractDefinition("TerminalDefinition", updated).valid) return "Enter a valid port name, direction, and wire width or range.";
      if (terminal.label === updated.label && terminal.direction === updated.direction && terminal.width === updated.width) return undefined;
      const updatedPorts = ports.map(port => port.id === terminal.id ? updated : port);
      const updatedComponent = component && { ...component, terminals: updatedPorts };
      const candidate = updatedComponent
        ? { ...document, components: document.components.map(item => item.id === updatedComponent.id ? updatedComponent : item) }
        : { ...document, design: { ...document.design, boundary_terminals: updatedPorts } };
      const affected = updatedComponent
        ? document.design.instances.filter(item => item.component_id === updatedComponent.id).map(item => `${item.id}:${terminal.id}`)
        : [key];
      const error = portConnectionError(document, candidate, new Set(affected));
      if (error) return error;
      const operation: CircuitOperation = updatedComponent
        ? { operation_id: operationId("component_port"), type: "update_component", component: updatedComponent, cascade: false }
        : { operation_id: operationId("boundary"), type: "update_boundary_terminal", terminal: updated, cascade: false };
      return applyDraftOperations([operation], `Updated port ${label}.`);
    } catch (error) { return error instanceof Error ? error.message : String(error); }
  }

  function duplicatePortTarget(key: string | undefined): { terminal: TerminalDefinition; component?: ComponentDefinition } | undefined {
    if (!key) return;
    if (interfaceComponent) {
      const terminal = previewPort(key);
      return canEditInterface && terminal && !portRestriction(terminal) ? { terminal, component: interfaceComponent } : undefined;
    }
    const target = editablePort(key);
    return target && !target.terminal.member_of ? target : undefined;
  }

  function duplicatePort(key: string | undefined): boolean {
    const target = duplicatePortTarget(key);
    if (!document || !target) return false;
    const { terminal, component } = target;
    const ports = component?.terminals ?? document.design.boundary_terminals;
    const id = uniqueSlug(`${terminal.label.replace(/[^A-Za-z0-9_]/g, "_")}_copy`, ports.flatMap(port => [port.id, port.label]));
    const copy = { ...terminal, id, label: id };
    const used = new Set([...ports.map(port => port.id), id]);
    const members = ports.filter(port => port.member_of === terminal.id).map(member => {
      const label = `${copy.label}${member.label.slice(terminal.label.length)}`;
      const memberId = uniqueSlug(label, used);
      used.add(memberId);
      return { ...member, id: memberId, label, member_of: id };
    });
    const operations: CircuitOperation[] = component ? [{
      type: "update_component", operation_id: operationId("duplicate_port"),
      component: { ...component, terminals: [...ports, copy, ...members] },
    }] : [copy, ...members].map(port => ({ type: "add_boundary_terminal", operation_id: operationId("duplicate_port"), terminal: port }));
    if (!mutateBatch(operations, `Duplicated port ${terminal.label} as ${copy.label}.`)) return false;
    if (!component) setSelection([{ kind: "boundary", id }]);
    maybeScheduleDynamicAutoLayout("Duplicated port");
    return true;
  }

  function splittablePort(key: string | undefined) {
    const port = terminals.find(item => item.id === key);
    const width = busPortWidth(port?.width, port?.wire_range);
    return port && width && width > 1 && !port.struct_type && !port.member_of
      && (port.kind === "boundary_port" || port.kind === "port") ? { port, width } : undefined;
  }

  function closePortEditor(restoreFocus: boolean): void {
    const anchor = portEditor?.anchor;
    setPortEditor(undefined);
    if (restoreFocus) requestAnimationFrame(() => {
      if (anchor?.isConnected) anchor.focus();
      else appRef.current?.querySelector<HTMLElement>('[data-testid="circuit-canvas"]')?.focus();
    });
  }

  function createNet(source: string, target: string, requestedName = "", lsb = sliceLsb, width = sliceWidth, lsbB = lsb): boolean {
    if (!document || !source || !target || source === target) return false;
    const label = requestedName.trim() || `${sourceBinding ? "net_" : "net "}${document.design.nets.length + 1}`;
    if (!isSourceIdentifier(label)) {
      const error = sourceBinding?.identifierHint ?? "Use a source-compatible connection name.";
      showConnectionError(error);
      return false;
    }
    const id = uniqueSlug(label, document.design.nets.map((item) => item.id));
    return applyConnection([
      connectionEndpoint(source, lsb, width, graph?.terminals.find(item => item.id === source)?.width),
      connectionEndpoint(target, lsbB, width, graph?.terminals.find(item => item.id === target)?.width),
    ], id, label);
  }

  function connectOnCanvas(from: string, to: string): void {
    if (!document || !canEditCircuit) return;
    const describe = (id: string) => {
      const terminal = graph?.terminals.find(item => item.id === id);
      return terminal && { ...terminal, label: circuitTerminalLabel(document, id) };
    };
    const first = describe(from);
    const second = describe(to);
    const issue = wholePortWidthIssue(first, second);
    if (issue && first && second && !first.struct_type && !second.struct_type && !first.member_of && !second.member_of
      && [first.kind, second.kind].every(kind => kind === "port" || kind === "boundary_port")) {
      const drives = (port: typeof first) => port.direction === "inout" || port.direction === (port.node_id ? "out" : "in");
      const receives = (port: typeof first) => port.direction === (port.node_id ? "in" : "out");
      const [driver, receiver] = drives(first) ? [first, second] : [second, first];
      const width = busPortWidth(driver.width, driver.wire_range);
      const destinationWidth = busPortWidth(receiver.width, receiver.wire_range);
      if (!drives(driver) || !receives(receiver)) {
        setConnectionAdvice(undefined);
        showConnectionError("Choose a driving source port and a receiving destination port.");
        return;
      }
      const anchor = canvasPortAnchor(receiver.id);
      if (width && destinationWidth && width < destinationWidth && anchor) {
        setConnectionAdvice(undefined);
        setPortEditor(undefined);
        setWireRange({ from: driver.id, to: receiver.id, width, destinationWidth, anchor });
        return;
      }
    }
    setConnectionAdvice(issue ? { documentId: document.document_id, from, to, message: issue } : undefined);
    if (issue) { setMessage(issue); setCanvasConnectionError(""); }
    else createNet(from, to, "", 0, 0);
  }

  function canvasPortAnchor(key: string): HTMLElement | undefined {
    return appRef.current?.querySelector<HTMLElement>(`[data-terminal-id="${CSS.escape(key)}"]`) ?? undefined;
  }

  function closeWireRange(restoreFocus: boolean): void {
    const anchor = wireRange?.anchor;
    setWireRange(undefined);
    if (restoreFocus && anchor?.isConnected) requestAnimationFrame(() => anchor.focus({ preventScroll: true }));
  }

  // Keep the current placement and unrelated routes when adding connections.
  function connectionGeometry(current: CircuitDocument): CircuitOperation[] {
    return layout ? [
      ...Object.entries(layout.layout.node_geometry).filter(([id]) => current.design.instances.some(item => item.id === id))
        .map(([id, value]): CircuitOperation => ({ operation_id: operationId("connection_geometry"), type: "set_instance_geometry", instance_id: id, geometry: value })),
      ...Object.entries(layout.layout.terminal_placements).filter(([id, value]) => value.locked === true && graph?.terminals.some(item => item.id === id))
        .map(([id, value]): CircuitOperation => ({ operation_id: operationId("connection_placement"), type: "set_terminal_placement", terminal_key: id, placement: value })),
      ...Object.entries(layout.layout.net_routes).filter(([id]) => current.design.nets.some(item => item.id === id))
        .map(([id, value]): CircuitOperation => ({ operation_id: operationId("connection_route"), type: "set_net_route", net_id: id, route: value })),
  ] : [];
  }

  function applyConnection(endpoints: NetEndpoint[], id: string, label: string, selectedNetId?: string): boolean {
    if (!document) return false;
    try {
      const operation = planConnection(document, endpoints, {
        operationId: operationId("net"), netId: id, label, existingNetId: selectedNetId,
        route: selectedNetId ? layout?.layout.net_routes[selectedNetId] : undefined,
      });
      if (!operation) {
        setConnectionError("");
        setMessage("These endpoints are already connected.");
        return true;
      }
      // Visible routes may not yet be materialized in the private draft.
      if (operation.type === "connect_endpoint") {
        const route = layout?.layout.net_routes[operation.net_id];
        if (route?.vertices.some(item => item.locked) || route?.segments.some(item => item.locked)) throw new Error("Unlock this net's route before adding an endpoint.");
      }
      const error = applyDraftOperations([...connectionGeometry(document), operation], operation.type === "connect_endpoint" ? "Endpoint added to the existing net." : `Created net “${label}”.`);
      if (error) { showConnectionError(error); return false; }
      setConnectionError("");
      setSelection([{ kind: "net", id: operation.type === "connect_endpoint" ? operation.net_id : id }]);
      maybeScheduleDynamicAutoLayout("Updated net");
      return true;
    } catch (reason) {
      const message = connectionErrorMessage(document, reason);
      if (reason instanceof ConnectionChoiceRequired) {
        setMessage(message);
        setConnectionError(message);
        setExistingNetId("");
        setEndpointA(endpointTerminalKey(endpoints[0]));
        setEndpointB(endpointTerminalKey(endpoints[1]));
        setDialog("connect");
      } else showConnectionError(message);
      return false;
    }
  }

  function moveNodes(changes: Record<string, NodeGeometry>): void {
    mutateBatch(Object.entries(changes).map(([instanceId, geometry]) => ({
        operation_id: operationId("move"),
        type: "set_instance_geometry",
        instance_id: instanceId,
        geometry,
      })), `Moved ${Object.keys(changes).length} selected instance${Object.keys(changes).length === 1 ? "" : "s"}.`);
  }

  function edgeIntersectsVisibleObject(x: number): boolean {
    if (!document) return false;
    return [
      ...Object.values(document.layout.instance_geometry),
      ...Object.values(layout?.boundary_geometry ?? {}),
    ].some((geometry) => x > geometry.x && x < geometry.x + geometry.width);
  }

  function addCycleEdgeAt(rawX: number): boolean {
    if (!document) return false;
    const x = Math.round(rawX / document.layout.grid_size) * document.layout.grid_size;
    if (edgeIntersectsVisibleObject(x)) {
      setMessage("Place the cycle edge between components; it cannot divide an object.");
      return false;
    }
    const id = uniqueSlug(`cycle_edge_${timing.cycle_edges.length + 1}`, timing.cycle_edges.map((edge) => edge.id));
    const created = mutate({ operation_id: operationId("cycle_edge"), type: "add_cycle_edge", edge: { id, x, locked: false } }, `Added cycle edge at x=${x}.`);
    if (created) setSelection([{ kind: "cycle-edge", id }]);
    return created;
  }

  function updateCycleEdge(edge: CycleEdgeMarkerV1): boolean {
    if (edgeIntersectsVisibleObject(edge.x)) {
      setMessage("The cycle edge cannot divide a component or boundary terminal.");
      return false;
    }
    return mutate({ operation_id: operationId("cycle_edge"), type: "update_cycle_edge", edge }, `Updated ${edge.label ?? "Timing relationship"}.`);
  }

  function setClockDomain(domain: ClockDomainV1): void {
    mutate({ operation_id: operationId("clock_domain"), type: "set_clock_domain", domain }, `Updated clock domain ${domain.label}.`);
  }

  function removeClockDomain(domainId: string): void {
    const domain = timing.clock_domains.find((item) => item.id === domainId);
    if (!domain) return;
    setConfirmation({
      title: "Remove clock domain?",
      message: `Remove “${domain.label}” and return its assigned objects to the default clock?`,
      confirmLabel: "Remove domain",
      onConfirm: () => { setConfirmation(undefined); mutate({ operation_id: operationId("clock_domain"), type: "remove_clock_domain", domain_id: domainId }, `Removed clock domain ${domain.label}.`); },
    });
  }

  function assignClockDomain(subjectKey: string, domainId?: string): void {
    mutate({ operation_id: operationId("clock_assignment"), type: "set_subject_clock_domain", subject_key: subjectKey, domain_id: domainId }, `Updated the selected object's clock domain.`);
  }

  function saveRoute(netId: string, route: NetRoute): void {
    mutate({
      operation_id: operationId("route"),
      type: "set_net_route",
      net_id: netId,
      route,
    }, `Updated route ${netId}.`);
  }

  function maybeScheduleDynamicAutoLayout(reason: string): void {
    const draft = draftRef.current;
    const layoutPrefs = preferencesRef.current.layout;
    if (!draft || !shouldRunDynamicAutoLayout(layoutPrefs, draft.document.design.instances.length)) return;
    if (dynamicLayoutTimerRef.current !== undefined) {
      window.clearTimeout(dynamicLayoutTimerRef.current);
    }
    activeLayoutTaskRef.current?.cancel();
    activeLayoutTaskRef.current = undefined;
    dynamicLayoutTimerRef.current = window.setTimeout(() => {
      dynamicLayoutTimerRef.current = undefined;
      void autoLayout(layoutPrefs.dynamic_preserve, `${reason} · dynamic layout`);
    }, 150);
  }

  async function autoLayout(preserveOverride?: "pinned" | "none", triggerLabel?: string): Promise<void> {
    if (dynamicLayoutTimerRef.current !== undefined) {
      window.clearTimeout(dynamicLayoutTimerRef.current);
      dynamicLayoutTimerRef.current = undefined;
    }
    const draft = draftRef.current ?? await startDraft();
    const targetDocument = draft?.document;
    const activeLease = currentLeaseRef.current;
    if (!targetDocument || !draft || !activeLease) return;
    const layoutPrefs = preferencesRef.current.layout;
    const requestId = ++arrangeRequestRef.current;
    const changeBefore = draftChangeRef.current;
    const leaseId = activeLease.lease_id;
    activeLayoutTaskRef.current?.cancel();
    setLayoutProgress("Starting layout…");
    try {
      const task = createLayoutTask(targetDocument, {
        layout: {
          preserveNodeGeometry: preserveOverride ?? "pinned",
          placementAlgorithm: layoutPrefs.arrange_placement,
          routingAlgorithm: layoutPrefs.arrange_routing,
          crossingAvoidance: layoutPrefs.crossing_avoidance,
          routingQuality: layoutPrefs.routing_quality,
        },
        onProgress: (phase, progress) => {
          if (arrangeRequestRef.current === requestId && draftRef.current === draft) setLayoutProgress(`${phase} · ${Math.round(progress * 100)}%`);
        },
      });
      activeLayoutTaskRef.current = task;
      const result = await task.result;
      if (arrangeRequestRef.current !== requestId || draftRef.current !== draft
        || currentLeaseRef.current?.lease_id !== leaseId || currentDocumentIdRef.current !== targetDocument.document_id
        || draftChangeRef.current !== changeBefore) return;
      const operations: CircuitOperation[] = [
        ...Object.entries(result.document.layout.instance_geometry).map(([instanceId, geometry]): CircuitOperation => ({
          operation_id: operationId("layout"),
          type: "set_instance_geometry",
          instance_id: instanceId,
          geometry,
        })),
        ...Object.entries(result.document.layout.terminal_placements).filter(([, placement]) => placement.locked === true).map(([terminalKey, placement]): CircuitOperation => ({
          operation_id: operationId("placement"),
          type: "set_terminal_placement",
          terminal_key: terminalKey,
          placement,
        })),
        ...Object.entries(result.document.layout.net_routes).map(([netId, route]): CircuitOperation => ({ operation_id: operationId("route"), type: "set_net_route", net_id: netId, route })),
        ...(result.document.timing?.cycle_edges ?? []).flatMap((edge): CircuitOperation[] => {
          const previous = timing.cycle_edges.find((item) => item.id === edge.id);
          return previous && previous.x !== edge.x ? [{ operation_id: operationId("cycle_edge"), type: "update_cycle_edge", edge }] : [];
        }),
      ];
      const statusMessage = triggerLabel
        ? `${triggerLabel} completed in ${result.elapsed_ms} ms.`
        : `Automatic layout completed in ${result.elapsed_ms} ms.`;
      if (mutateBatch(operations, statusMessage)) {
        pendingArrangeFitRef.current = { documentId: targetDocument.document_id, operations: JSON.stringify(draft.operations) };
        setLayout(undefined);
      }
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      if (draftRef.current === draft && arrangeRequestRef.current === requestId) setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (arrangeRequestRef.current === requestId) {
        activeLayoutTaskRef.current = undefined;
        setLayoutProgress("");
      }
    }
  }

  async function downloadCircuitDocument(value: CircuitDocument): Promise<void> {
    await files.write({
      suggestedName: circuitDocumentFilename(value),
      mediaType: "application/json",
      data: circuitDocumentFileContents(value),
    });
  }

  async function download(format: "json" | "svg" | "png"): Promise<void> {
    if (!snapshot || lease) {
      setMessage("Save or Cancel the private draft before downloading an authoritative file.");
      return;
    }
    if (format === "json") {
      await downloadCircuitDocument(snapshot.document);
      setMessage(`Downloaded ${circuitDocumentFilename(snapshot.document)}.`);
      return;
    }
    if (!layout) {
      setMessage("Wait for the visible circuit layout before exporting an image.");
      return;
    }
    try {
      const exportDocument: CircuitDocument = {
        ...snapshot.document,
        layout: {
          ...snapshot.document.layout,
          direction: layout.layout.direction,
          instance_geometry: structuredClone(layout.layout.node_geometry),
          terminal_placements: structuredClone(layout.layout.terminal_placements),
          net_routes: structuredClone(layout.layout.net_routes),
        },
      };
      const options = { boundaryGeometry: layout.boundary_geometry, containerGeometry: layout.container_geometry, container: containerPresentation, theme, showTimingOverlay: timingOverlayVisible };
      const stem = publicFilenameStem(snapshot.document.label || snapshot.document.design.label || "Circuit");
      if (format === "svg") {
        await files.write({ suggestedName: `${stem}.svg`, mediaType: "image/svg+xml", data: renderCircuitSvg(exportDocument, options) });
      } else {
        const png = await renderCircuitPng(exportDocument, options);
        await files.write({ suggestedName: `${stem}.png`, mediaType: "image/png", data: new Uint8Array(await png.arrayBuffer()) });
      }
      setMessage(`Exported ${format.toUpperCase()}.`);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function openCircuitFile(): Promise<void> {
    if (lease) {
      setMessage("Save or Cancel the private draft before opening another circuit file.");
      return;
    }

    setOpeningFile(true);
    try {
      const opened = await files.open();
      if (!opened) return;
      const parsed = parseCircuitDocumentJson(exportCircuitJson(opened.document));
      if (!parsed.valid) throw new Error(summarizeFileDiagnostics(parsed.diagnostics));
      const displayName = parsed.document.label;
      telemetry.event("documents", "file_opened", "Opened circuit file", "info", { filename: opened.displayName, document: parsed.document });
      let joined = false;
      let next: CircuitSnapshot | undefined;
      try {
        next = (await backend.create(parsed.document, operationId("open_file"))).snapshot;
      } catch (reason) {
        if (!isConflictError(reason)) throw reason;
        const existing = await backend.get(parsed.document.document_id);
        if (exportCircuitJson(existing.document) !== exportCircuitJson(parsed.document)) {
          setMessage(
            `Could not open ${displayName}: this source identity is already bound to different contents.`,
          );
          return;
        }
        next = existing;
        joined = true;
      }
      if (!next) {
        setMessage(`Could not open ${displayName}: the service rejected the document.`);
        return;
      }
      draftRef.current = undefined;
      setSourceBinding(undefined);
      setSourceEditAccess(undefined);
      setSnapshot(next);
      setDocument(next.document);
      setLease(undefined);
      setSelection([]);
      setLayout(undefined);
      setProposals(await backend.listProposals(next.document.document_id));
      setLinkedDocumentId(undefined);
      setParents([]);
      setReturnConfirm(undefined);
      setNavigationAlert("");
      onLaunchChange?.({ kind: "new", document: next.document });
      setParentRefreshNeeded(false);
      setSourceDescription(`Opened from ${displayName}; permanent changes are saved by downloading a new file.`);
      const warnings = parsed.diagnostics.filter((item) => item.severity === "warning");
      setMessage(
        `${joined ? "Joined matching session for" : "Opened"} ${displayName}`
        + (warnings.length ? ` with ${warnings.length} warning${warnings.length === 1 ? "" : "s"}.` : "."),
      );
    } catch (reason) {
      setMessage(`Could not open circuit file: ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setOpeningFile(false);
    }
  }

  function showHierarchyDocument(
    next: CircuitDocument,
    accepted?: CircuitSnapshot,
    binding?: CircuitSourceState,
    alertMessage = "",
  ): void {
    draftRef.current = undefined;
    currentLeaseRef.current = undefined;
    setLease(undefined);
    setRemoteLease(null);
    setLeaseLost(false);
    setStagedProposalId(undefined);
    setSvChoice(undefined);
    setDialog(undefined);
    setConfirmation(undefined);
    setReturnConfirm(undefined);
    setCatalogImportDialog(null);
    sourceSaveRef.current = undefined;
    transitionRequestRef.current = undefined;
    discardRequestRef.current = undefined;
    creationLeaseRef.current = undefined;
    arrangeRequestRef.current += 1;
    pendingArrangeFitRef.current = undefined;
    layoutGraphRef.current = undefined;
    setLayoutProgress("");
    currentSnapshotRef.current = accepted;
    currentDocumentIdRef.current = accepted?.document.document_id;
    setDocument(next);
    setSnapshot(accepted);
    sourceBindingRef.current = binding;
    setSourceBinding(binding);
    setSourceEditAccess(undefined);
    setParentRefreshNeeded(false);
    setLayout(undefined);
    setSelection([]);
    setFsmSelection(undefined);
    setFsmIssues([]);
    setProposals([]);
    setContextRequest(undefined);
    setSourceConflict(false);
    setSaveError("");
    setNavigationAlert(alertMessage);
    setSaved(false);
    setPortEditor(undefined);
    setCanvasConnectionError("");
    setPlacingCycleEdge(false);
    setMovingPort(undefined);
    fittedDocumentRef.current = undefined;
    setMessage(alertMessage || `Opened ${next.design.label}.`);
    setSourceDescription(binding?.label ?? (accepted ? "Independent Circuit" : "Read-only child Design from a provider."));
    if (accepted) onLaunchChange?.({ kind: "document", documentId: next.document_id });
  }

  async function refreshSystemVerilogParent(documentId: string): Promise<CircuitSnapshot> {
    const latest = await source?.reload(documentId);
    if (!latest?.accepted || !latest.snapshot || !latest.state) {
      throw new Error(latest?.diagnostics.map(issue => issue.message).join(" ") || "Could not refresh the parent Design.");
    }
    currentSnapshotRef.current = latest.snapshot;
    setSnapshot(latest.snapshot);
    setSourceBinding(latest.state);
    setDocument(latest.snapshot.document);
    setParentRefreshNeeded(false);
    return latest.snapshot;
  }

  function leaveSystemVerilog(next: () => void, confirmDiscard = true) {
    if (sourceBusy || transitioningRef.current) return;
    const leave = async () => {
      transitioningRef.current = true;
      setSourceBusy(true);
      try {
        if (activeSvEdit) await backend.releaseLease(activeSvEdit.documentId, activeSvEdit.lease.lease_id).catch(reason => {
          if (!isLeaseConflict(reason)) throw reason;
        });
        if (systemVerilog?.pending) setParentRefreshNeeded(true);
        setSystemVerilog(undefined);
      } catch (reason) {
        setSystemVerilog(current => current && { ...current, error: String(reason) });
        return;
      } finally {
        transitioningRef.current = false;
        setSourceBusy(false);
      }
      next();
    };
    if (svDirty && confirmDiscard) {
      setConfirmation({
        title: "Discard SystemVerilog changes?",
        message: systemVerilog?.pending ? "The save may already be in the Spec. Retry Save to Spec to confirm it, or discard this local draft."
          : "Copy any text you want to keep before discarding this draft.",
        confirmLabel: "Discard changes",
        destructive: true,
        onConfirm: () => { setConfirmation(undefined); void leave(); },
      });
    } else void leave();
  }

  async function openComponentSystemVerilog() {
    if (!snapshot || !source?.resolveComponentImplementation || !source.saveSystemVerilog || transitioningRef.current) return;
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      const implementation = await source.resolveComponentImplementation(snapshot.document.document_id);
      if (implementation.kind === "internal_design" || implementation.kind === "fsm") {
        if (!implementation.can_edit) {
          setMessage("Spec edit access is required to replace this implementation with SystemVerilog.");
          return;
        }
        setReplaceWithSvConfirm({ target: implementation, selfBound: true, existingKind: implementation.kind });
        return;
      }
      const nextState: SystemVerilogPanelState = {
        target: implementation,
        selfBound: true,
        content: implementation.kind === "systemverilog" ? implementation.section.content : "",
      };
      setSystemVerilog(nextState);
      if (implementation.kind === "unimplemented" && implementation.can_edit) {
        transitioningRef.current = false;
        setSourceBusy(false);
        await beginSystemVerilog(nextState, snapshot.document.document_id);
      }
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
  }

  async function beginSystemVerilog(state: SystemVerilogPanelState, parentId: string) {
    if (!source?.saveSystemVerilog || !state.target.can_edit || transitioningRef.current) return;
    if (!state.selfBound && !source.launchChildDesign) return;
    if ((state.target.kind === "internal_design" || state.target.kind === "fsm") && !state.pendingReplaceExisting) {
      setReplaceWithSvConfirm({
        target: state.target,
        instanceId: state.instanceId,
        selfBound: state.selfBound,
        existingKind: state.target.kind,
      });
      return;
    }
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      let targetDocId = parentId;
      if (state.selfBound) {
        targetDocId = parentId;
        if (lease?.lease_id) {
          setSystemVerilog({ ...state, error: undefined, edit: { documentId: targetDocId, lease } });
          return;
        }
      } else {
        targetDocId = await source.launchChildDesign!(parentId, state.instanceId!);
        const childBinding = await source.load(targetDocId);
        if (!childBinding || childBinding.revision !== state.target.source_revision_hash
          || !childBinding.capabilities.includes("edit-systemverilog")) {
          throw new Error("The Component changed. Open the latest source before editing.");
        }
      }
      const svLease = await backend.acquireLease(targetDocId, clientId);
      setSystemVerilog({ ...state, error: undefined, edit: { documentId: targetDocId, lease: svLease } });
    } catch (reason) {
      if (reason && typeof reason === "object" && "status" in reason && reason.status === 409) setParentRefreshNeeded(true);
      setSystemVerilog({ ...state, error: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
  }

  function cancelSystemVerilog() {
    if (!systemVerilog || !activeSvEdit) return;
    const { target, instanceId, selfBound } = systemVerilog;
    leaveSystemVerilog(() => {
      if (target.kind === "systemverilog") setSystemVerilog({ target, instanceId, selfBound, content: target.section.content });
    }, false);
  }

  async function saveSystemVerilog() {
    if (!systemVerilog || !activeSvEdit || !snapshot || !source?.saveSystemVerilog || sourceBusy || transitioningRef.current || systemVerilog.blocked) return;
    const request: SystemVerilogSave = systemVerilog.pending ?? {
      request_id: operationId("save_systemverilog"),
      base_source_revision_hash: systemVerilog.target.source_revision_hash,
      lease_id: activeSvEdit.lease.lease_id,
      content: systemVerilog.content,
      ...(systemVerilog.pendingReplaceExisting ? { replace_existing: systemVerilog.pendingReplaceExisting } : {}),
    };
    const rootId = snapshot.document.document_id;
    const selfBound = Boolean(systemVerilog.selfBound);
    transitioningRef.current = true;
    setSourceBusy(true);
    setSystemVerilog({ ...systemVerilog, pending: request, error: undefined });
    try {
      const result = await source.saveSystemVerilog(activeSvEdit.documentId, request);
      if (!result.accepted || !result.section) {
        const blocked = result.diagnostics.some(issue => ["source_read_only", "source_revision_conflict", "systemverilog_unavailable", "replacement_confirmation_required"].includes(issue.code));
        setSystemVerilog({ ...systemVerilog, pending: undefined, blocked, error: result.diagnostics.map(issue => issue.message).join(" ") || "The Spec service rejected the save." });
        return;
      }
      if (selfBound) {
        if (result.snapshot) {
          currentSnapshotRef.current = result.snapshot;
          setSnapshot(result.snapshot);
          setDocument(result.snapshot.document);
          draftRef.current = undefined;
          setLayout(undefined);
        }
        if (result.binding) {
          const nextBinding: CircuitSourceState = {
            ...sourceBinding!,
            revision: result.source_revision_hash,
            writable: result.binding.writable,
            editableDesignId: result.binding.editable_design_id,
            hasSv: result.binding.has_sv ?? true,
            interfacePreview: result.binding.source_entity.entity_kind === "component" && !result.binding.editable_design_id,
            capabilities: result.binding.capabilities,
            message: result.binding.message,
            metadata: result.binding,
          };
          setSourceBinding(nextBinding);
        }
        setLease(undefined);
        currentLeaseRef.current = undefined;
        setRemoteLease(null);
      }
      setSystemVerilog({
        instanceId: systemVerilog.instanceId,
        selfBound: systemVerilog.selfBound,
        content: result.section.content,
        target: { ...systemVerilog.target, kind: "systemverilog", section: result.section, source_revision_hash: result.source_revision_hash },
      });
      setMessage(systemVerilog.pendingReplaceExisting
        ? "Previous implementation deleted and SystemVerilog saved to Spec."
        : "SystemVerilog saved to Spec.");
      if (!selfBound) {
        setParentRefreshNeeded(true);
        try {
          await refreshSystemVerilogParent(rootId);
        } catch {
          setMessage("SystemVerilog saved to Spec. Open latest source to refresh the parent Design.");
        }
      }
    } catch (reason) {
      const blocked = isLeaseConflict(reason);
      setSystemVerilog({ ...systemVerilog, pending: blocked ? undefined : request, blocked,
        error: blocked ? "The edit lease ended. Your SystemVerilog draft is preserved." : "Could not confirm the save. Retry Save to Spec." });
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
  }

  useEffect(() => {
    if (!activeSvEdit) return;
    const { documentId, lease: svLease } = activeSvEdit;
    let active = true;
    const pause = () => setSystemVerilog(current => current?.edit?.lease.lease_id === svLease.lease_id && !current.pending
      ? { ...current, blocked: true, error: "Editing access ended. Your SystemVerilog draft is preserved." } : current);
    const renew = async () => {
      try {
        if (source?.checkAccess && !await source.checkAccess(documentId)) {
          if (active) pause();
          return;
        }
        await backend.renewLease(documentId, svLease.lease_id);
      } catch (reason) {
        if (active && isLeaseConflict(reason)) pause();
      }
    };
    const timer = window.setInterval(() => void renew(), 30_000);
    const release = () => backend.releaseLeaseOnExit?.(documentId, svLease.lease_id);
    window.addEventListener("pagehide", release);
    const keepDraft = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    if (svDirty) window.addEventListener("beforeunload", keepDraft);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("beforeunload", keepDraft);
    };
  }, [activeSvEdit, backend, source, svDirty]);

  function openLatestSystemVerilog() {
    if (!snapshot || !systemVerilog) return;
    const { instanceId, selfBound } = systemVerilog;
    leaveSystemVerilog(() => {
      if (selfBound || !instanceId) {
        void openComponentSystemVerilog();
      } else {
        void openSavedComponent(snapshot.document, instanceId, false, "resolve", true);
      }
    });
  }

  function openComponent(instanceId: string): void {
    if (!snapshot || !document || transitioningRef.current || sourceBusy || editingBusy || recovering) return;
    const instance = document.design.instances.find(item => item.id === instanceId);
    if (!instance) return;
    if (systemVerilog) {
      if (systemVerilog.instanceId !== instanceId) {
        leaveSystemVerilog(() => void openSavedComponent(snapshot.document, instanceId));
      }
      return;
    }
    const editing = Boolean(draftRef.current || currentLeaseRef.current);
    const hasUnsavedParentEdits = Boolean(draftRef.current?.dirty || sourceBinding?.pendingInternalDesign || sourceSaveRef.current);
    if (editing && !sourceBinding && hasUnsavedParentEdits) {
      setMessage("Save or cancel the private draft before opening a Component.");
      return;
    }
    if (editing && hasUnsavedParentEdits) {
      if (sourceConflict) {
        setMessage("Review the save conflict before opening this Component.");
        return;
      }
      setConfirmation({
        title: "Save changes and open Component?",
        message: "Save all changes in the parent draft before opening this Component.",
        confirmLabel: "Save to Spec and open",
        destructive: false,
        onConfirm: () => { setConfirmation(undefined); void save(undefined, instance.label); },
      });
      return;
    }
    void openSavedComponent(snapshot.document, instanceId, editing);
  }

  async function openSavedComponent(parentDocument: CircuitDocument, instanceId: string, releaseUnchangedDraft = false,
    destination: "resolve" | "topology" | "interface" = "resolve", refresh = parentRefreshNeeded): Promise<void> {
    const instance = parentDocument.design.instances.find(item => item.id === instanceId);
    if (!instance) return;
    transitioningRef.current = true;
    setSourceBusy(true);
    setNavigationAlert("");
    let topology: { child: CircuitSnapshot; binding: CircuitSourceState } | undefined;
    try {
      if (releaseUnchangedDraft) {
        await cancel(true);
        if (draftRef.current || currentLeaseRef.current) {
          throw new Error("Could not close the active draft before opening this Component.");
        }
      }
      const parent: HierarchyParentEntry = { documentId: parentDocument.document_id, instanceId, viewport, linked: Boolean(sourceBinding) };
      if (sourceBinding) {
        if (!source?.launchChildDesign) throw new Error("This host cannot open a linked child Design.");
        const refreshParent = async () => {
          const latest = await refreshSystemVerilogParent(parent.documentId);
          if (latest.document.design.instances.find(item => item.id === instanceId)?.component_id !== instance.component_id) {
            throw new Error("The Instance changed. Select it again in the latest parent Design.");
          }
        };
        if (refresh) await refreshParent();
        if (destination === "resolve" && source.resolveInstanceImplementation && source.saveSystemVerilog) {
          let implementation;
          try {
            implementation = await source.resolveInstanceImplementation(parent.documentId, instanceId);
          } catch (reason) {
            if (!reason || typeof reason !== "object" || !("status" in reason) || reason.status !== 409 || refresh) throw reason;
            await refreshParent();
            implementation = await source.resolveInstanceImplementation(parent.documentId, instanceId);
          }
          if (implementation.kind === "systemverilog") {
            setSelection([{ kind: "node", id: instanceId }]);
            setSystemVerilog({ instanceId, target: implementation, content: implementation.section.content });
            return;
          }
          if (implementation.can_edit) {
            setImplementationChoice({ instanceId, target: implementation });
            return;
          }
        }
        const childId = await source.launchChildDesign(parent.documentId, instanceId);
        const { child, binding } = await loadLinkedChildSnapshot({
          childId, parent, ancestors: parentsRef.current, backend, source,
        });
        showHierarchyDocument(child.document, child, binding);
        if (destination === "topology") topology = { child, binding };
      } else {
        const result = await backend.resolveComponentDesign(parent.documentId, instance.component_id);
        if (result.status !== "available" || !result.document) {
          throw new Error(result.message ?? "This Component has no internal Design.");
        }
        showHierarchyDocument(result.document);
      }
      setParents(current => [...current, parent]);
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setNavigationAlert(detail);
      setMessage(detail);
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
    if (topology) await createInternalDesign(true, topology.child, topology.binding);
  }

  function chooseImplementation(choice: "topology" | "systemverilog" | "interface") {
    if (!snapshot || !implementationChoice) return;
    const { instanceId, target } = implementationChoice;
    setImplementationChoice(undefined);
    if (choice === "systemverilog") {
      const state = { instanceId, target, content: "" };
      setSelection([{ kind: "node", id: instanceId }]);
      setSystemVerilog(state);
      void beginSystemVerilog(state, snapshot.document.document_id);
    } else void openSavedComponent(snapshot.document, instanceId, false, choice);
  }

  async function navigateToParent(): Promise<void> {
    const parent = parentsRef.current.at(-1);
    if (!parent || transitioningRef.current || sourceBusy || editingBusy || recovering) return;
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      const reloaded = await reloadParentSnapshot({ parent, backend, source });
      showHierarchyDocument(
        reloaded.snapshot.document,
        reloaded.snapshot,
        reloaded.binding,
        reloaded.warning ?? "",
      );
      fittedDocumentRef.current = `${reloaded.snapshot.document.document_id}:${reloaded.snapshot.document.design.id}`;
      setViewport(parent.viewport);
      if (reloaded.snapshot.document.design.instances.some(item => item.id === parent.instanceId)) {
        setSelection([{ kind: "node", id: parent.instanceId }]);
      }
      setParents(current => current.slice(0, -1));
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setNavigationAlert(detail);
      setMessage(detail);
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
  }

  async function releaseDraftAndNavigateToParent(): Promise<void> {
    if (transitioningRef.current || sourceBusy || editingBusy || recovering) return;
    let released = false;
    transitioningRef.current = true;
    setSourceBusy(true);
    try {
      await cancel(true);
      if (draftRef.current || currentLeaseRef.current) {
        throw new Error("Could not close the active draft before returning to the parent Design.");
      }
      released = true;
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setNavigationAlert(detail);
      setMessage(detail);
    } finally {
      transitioningRef.current = false;
      setSourceBusy(false);
    }
    if (released) {
      await navigateToParent();
    }
  }

  async function returnToParent(): Promise<void> {
    const parent = parentsRef.current.at(-1);
    if (!parent || transitioningRef.current || sourceBusy || editingBusy || recovering) return;
    const activeDraft = draftRef.current;
    const activeLease = currentLeaseRef.current ?? lease;
    const decision = decideReturnToParentAction({
      hasDraft: Boolean(activeDraft),
      hasLease: Boolean(activeLease),
      dirty: Boolean(activeDraft?.dirty),
      pendingInternalDesign: Boolean(sourceBinding?.pendingInternalDesign),
      pendingSave: Boolean(sourceSaveRef.current),
      sourceConflict,
      leaseLost,
      canSave: Boolean(canEditCircuit || (canEditFsm && editingFsm) || sourceSaveRef.current),
    });
    if (decision.kind === "navigate") {
      await navigateToParent();
      return;
    }
    if (decision.kind === "release_and_navigate") {
      await releaseDraftAndNavigateToParent();
      return;
    }
    setReturnConfirm({ canSave: decision.canSave });
  }

  function canStageProposal(proposal: CircuitProposal): boolean {
    if (!sourceBinding) return canEditCircuit;
    if (componentDefinitionLocked && proposal.batch?.operations.some(changesBoundaryDefinition)) return false;
    if (proposal.batch?.operations.every(operation => operation.type === "set_fsm")) return canEditFsm;
    return canEditCircuit || Boolean(canChangeInterface && interfaceComponent &&
      proposal.batch?.operations.every(operation =>
        operation.type === "update_component" && operation.component.id === interfaceComponent.id));
  }

  useEffect(() => {
    if (!snapshot || stagedProposalId) return;
    const documentId = snapshot.document.document_id;
    const delivered = proposals.filter(item => item.document_id === documentId && item.stage_on_delivery && item.batch);
    const proposal = delivered.find(item => item.status === "pending" && item.base_revision === snapshot.revision);
    if (!proposal) {
      if (delivered.some(item => item.status === "stale")) {
        setMessage("The approved proposal is based on an older Circuit revision. Request an updated proposal.");
      }
      return;
    }
    if (acquiringRef.current || editingBusy || transitioningRef.current || sourceBusy) return;
    if (!canStageProposal(proposal) || systemVerilog || draftRef.current?.dirty || draftRef.current?.canRedo) {
      proposalStageAttempt.current = undefined;
      setMessage("The approved proposal is waiting for edit access and a clear draft.");
      return;
    }
    const attempt = JSON.stringify([
      documentId, snapshot.revision, proposal.proposal_id, sourceBinding?.id, sourceEditAccess?.mode,
      remoteLease?.lease_id, lease?.lease_id, draftChangeRef.current,
    ]);
    if (proposalStageAttempt.current === attempt) return;
    proposalStageAttempt.current = attempt;
    void decideProposal(proposal.proposal_id, "accept");
  }, [snapshot, document, sourceBinding, sourceBusy, editingBusy, systemVerilog, canStartDraft,
    sourceEditAccess?.mode, lease, remoteLease, proposals, stagedProposalId]);

  async function decideProposal(proposalId: string, decision: "accept" | "reject"): Promise<boolean> {
    if (!document || !snapshot) return false;
    const proposal = proposals.find(item => item.proposal_id === proposalId);
    if (decision === "accept" && (sourceBinding || (proposal?.stage_on_delivery && proposal.batch))) {
      if (acquiringRef.current || stagedProposalId) return false;
      const existingDraft = draftRef.current;
      const existingLease = currentLeaseRef.current;
      if (sourceBusy || systemVerilog || leaseLost || (existingDraft
        && (!existingLease || existingDraft.dirty || existingDraft.canRedo))) {
        setMessage("Save or cancel the current draft before staging the proposal.");
        return false;
      }
      if (!proposal?.batch || proposal.base_revision !== snapshot.revision || proposal.status !== "pending") {
        setMessage("This proposal is out of date. Request an updated proposal.");
        return false;
      }
      if (!canStageProposal(proposal)) {
        setMessage("This view does not have edit access for the proposed changes.");
        return false;
      }
      const draft = new CircuitDraft(snapshot.document, snapshot.revision);
      const errors = draft.applyBatch(proposal.batch.operations, proposalId).filter(item => item.severity === "error");
      if (errors.length) {
        setMessage(errors.map(item => item.message).join(" · "));
        return false;
      }
      const status = sourceBinding ? "Save to Spec" : "Save circuit";
      const message = `Proposal staged in a private draft. Select ${status} to save it or Cancel changes to reject it.`;
      if (!existingLease) {
        if (!await startDraft(snapshot, draft, message)) return false;
      } else {
        acquiringRef.current = true;
        setEditingBusy(true);
        try {
          if (sourceBinding && source?.checkAccess && !await source.checkAccess(document.document_id)) return false;
          const current = await backend.getLease(document.document_id);
          if (current?.lease_id !== existingLease.lease_id || currentSnapshotRef.current?.revision !== snapshot.revision
            || currentDocumentIdRef.current !== document.document_id || draftRef.current !== existingDraft
            || existingDraft?.dirty || existingDraft?.canRedo) return false;
          draftRef.current = draft;
          setDocument(draft.document);
          draftChangeRef.current += 1;
          setMessage(message);
        } catch (reason) {
          setMessage(reason instanceof Error ? reason.message : String(reason));
          return false;
        } finally {
          acquiringRef.current = false;
          setEditingBusy(false);
        }
      }
      setStagedProposalId(proposalId);
      return true;
    }
    try {
      if (decision === "reject" && stagedProposalId === proposalId) {
        await cancelDraft();
      } else {
        const result = await backend.decideProposal(document.document_id, proposalId, decision);
        if (result?.snapshot) {
          setSnapshot(result.snapshot);
          setDocument(result.snapshot.document);
        }
      }
      const updated = await backend.listProposals(document.document_id);
      if (currentDocumentIdRef.current !== document.document_id) return true;
      setProposals(updated);
      setMessage(`Proposal ${decision === "accept" ? "accepted" : "rejected"}.`);
      return true;
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  function canRunTool(tool: CircuitToolContribution | undefined): boolean {
    return Boolean(snapshot && tool && !sourceBusy && !recovering &&
      (tool.allowWhileEditing || (!draftRef.current?.dirty && !sourceBinding?.pendingInternalDesign && !svDirty)));
  }

  function runTool(toolId: string): void {
    const tool = tools.find(item => item.id === toolId);
    if (!snapshot || !tool || !canRunTool(tool)) return;
    if (tool.allowWhileEditing && (hasChanges || svDirty)) {
      setMessage("Opened AI Assistant using the last saved version. Unsaved draft changes are not included.");
    }
    void Promise.resolve(tool.run({ backend, document: snapshot.document, snapshot })).catch((reason) => {
      setMessage(`${tool.label} failed: ${reason instanceof Error ? reason.message : String(reason)}`);
    });
  }

  const assistantTool = tools.find(item => item.id === "spec2gds.ai-assistant");
  const assistantHasUnsaved = Boolean(draftRef.current?.dirty || sourceBinding?.pendingInternalDesign || svDirty);
  const assistantTooltip = !assistantTool
    ? "AI Assistant service is unavailable."
    : !snapshot
      ? "Open a Design to launch AI Assistant."
      : assistantHasUnsaved
        ? "Opens AI Assistant using the last saved version. Unsaved draft changes are not included."
        : "Open AI Assistant for this Design.";

  const selectedItem = selection.length === 1 ? selection[0] : undefined;
  const selectedInstance = selectedItem?.kind === "node"
    ? document?.design.instances.find((item) => item.id === selectedItem.id)
    : undefined;
  const selectedBoundary = selectedItem?.kind === "boundary"
    ? document?.design.boundary_terminals.find((item) => item.id === selectedItem.id)
    : undefined;
  const selectedNet = selectedItem?.kind === "net"
    ? document?.design.nets.find((item) => item.id === selectedItem.id)
    : undefined;
  const selectedCycleEdge = selectedItem?.kind === "cycle-edge"
    ? timing.cycle_edges.find((edge) => edge.id === selectedItem.id)
    : undefined;
  const selectedTimingSubject = selectedItem?.kind === "node" ? `instance:${selectedItem.id}`
    : selectedItem?.kind === "boundary" ? `boundary:${selectedItem.id}`
      : undefined;
  const terminals = graph?.terminals ?? [];
  const selectedRoute = selectedNet && layout ? layout.layout.net_routes[selectedNet.id] : undefined;
  const selectedRouteLocked = Boolean(
    selectedRoute?.segments.some((segment) => segment.locked)
    || selectedRoute?.vertices.some((vertex) => vertex.locked),
  );

  const selectionItemForTarget = (target: CircuitCanvasContextTarget): CircuitCanvasSelection[number] | undefined => {
    if (target.kind === "node") return { kind: "node", id: target.nodeId };
    if (target.kind === "boundary") return { kind: "boundary", id: target.terminalId };
    if (target.kind === "terminal") return target.parent.kind === "node"
      ? { kind: "node", id: target.parent.id }
      : { kind: "boundary", id: target.parent.id };
    if (target.kind === "net" || target.kind === "route-segment" || target.kind === "route-vertex") return { kind: "net", id: target.netId };
    if (target.kind === "cycle-edge") return { kind: "cycle-edge", id: target.edgeId };
    return undefined;
  };
  const targetTerminalKey = (target: CircuitCanvasContextTarget | undefined): string | undefined => {
    if (!target) return undefined;
    if (target.kind === "terminal") return target.terminalId;
    if (target.kind === "boundary") return `boundary:${target.terminalId}`;
    return undefined;
  };
  const targetNetId = (target: CircuitCanvasContextTarget | undefined): string | undefined => {
    if (!target) return undefined;
    if (target.kind === "net" || target.kind === "route-segment" || target.kind === "route-vertex") return target.netId;
    const terminalKey = targetTerminalKey(target);
    return terminalKey ? document?.design.nets.find((net) => net.endpoints.some((endpoint) => endpointTerminalKey(endpoint) === terminalKey))?.id : undefined;
  };
  const contextTargetItem = contextRequest ? selectionItemForTarget(contextRequest.target) : undefined;
  const contextTargetSelected = Boolean(contextTargetItem && contextRequest?.selection.some((item) => item.kind === contextTargetItem.kind && item.id === contextTargetItem.id));
  const contextSelectionWide = Boolean(contextRequest && contextRequest.selection.length > 1 && (
    (contextRequest.keyboard && contextRequest.target.kind === "canvas")
    || (contextTargetSelected && ["node", "boundary", "net"].includes(contextRequest.target.kind))
  ));
  const contextTerminalKey = targetTerminalKey(contextRequest?.target);
  const contextNetId = targetNetId(contextRequest?.target);
  const contextNet = document?.design.nets.find((net) => net.id === contextNetId);
  const contextRoute = contextNetId ? layout?.layout.net_routes[contextNetId] : undefined;
  const contextPlacement = contextTerminalKey ? layout?.layout.terminal_placements[contextTerminalKey] : undefined;
  const contextRouteLocked = Boolean(contextRoute?.segments.some((segment) => segment.locked)
    || contextRoute?.vertices.some((vertex) => vertex.locked));
  const contextCycleEdgeId = contextRequest?.target.kind === "cycle-edge" ? contextRequest.target.edgeId : undefined;
  const effectiveLayoutNodeGeometry = layout?.layout.node_geometry ?? document?.layout.instance_geometry ?? {};

  function togglePinInstances(targetIds: string[]): void {
    if (!canEditCircuit || !document || !targetIds.length) return;
    const geometries = targetIds.flatMap((id) => {
      const geo = effectiveLayoutNodeGeometry[id];
      return geo ? [{ id, geo }] : [];
    });
    if (!geometries.length) return;
    const allPinned = geometries.every(({ geo }) => geo.pinned === true);
    const nextPinned = !allPinned;
    const ops: CircuitOperation[] = geometries.map(({ id, geo }) => ({
      operation_id: operationId("pin"),
      type: "set_instance_geometry",
      instance_id: id,
      geometry: { ...geo, pinned: nextPinned },
    }));
    mutateBatch(ops, nextPinned
      ? `Pinned ${geometries.length === 1 ? geometries[0].id : `${geometries.length} Instances`} (location and size locked).`
      : `Unpinned ${geometries.length === 1 ? geometries[0].id : `${geometries.length} Instances`}.`);
  }

  const contextEntries = contextRequest ? buildCircuitContextMenu({
    target: contextRequest.target,
    fsmMode: editingFsm,
    interfacePreview: Boolean(interfaceComponent),
    hasSelection: selection.length > 0,
    timingOverlayVisible,
    selectionWide: contextSelectionWide,
    inspectorOpen,
    terminalConnected: Boolean(contextNet),
    terminalSide: contextPlacement && contextTerminalKey?.startsWith("boundary:") ? oppositeTerminalSide(contextPlacement.side) : contextPlacement?.side,
    terminalPlacementLocked: contextPlacement?.locked,
    routeLocked: contextRouteLocked,
    cycleEdgeLocked: contextCycleEdgeId ? timing.cycle_edges.find((edge) => edge.id === contextCycleEdgeId)?.locked : undefined,
    instancePinned: contextRequest.target.kind === "node"
      ? effectiveLayoutNodeGeometry[contextRequest.target.nodeId]?.pinned === true
      : undefined,
  }) : [];

  function openCanvasContextMenu(request: CircuitCanvasContextMenuRequest): void {
    if (editingFsm && request.target.kind !== "canvas") setFsmSelection(fsmCommandSelection(request.target, fsmSelection));
    const item = selectionItemForTarget(request.target);
    const preservedSelection = item && !selection.some((selected) => selected.kind === item.kind && selected.id === item.id) ? [item] : selection;
    if (preservedSelection !== selection) setSelection(preservedSelection);
    setDialog(undefined);
    setMenubarDismissVersion((value) => value + 1);
    setContextRequest({ ...request, selection: preservedSelection });
  }

  function closeContextMenu(restoreFocus = true): void {
    const target = contextRequest?.focusTarget;
    setContextRequest(undefined);
    if (restoreFocus && target?.isConnected) requestAnimationFrame(() => (target as HTMLElement).focus?.({ preventScroll: true }));
  }

  function selectAllCanvas(): void {
    if (!graph) return;
    setSelection([
      ...graph.nodes.map((node) => ({ kind: "node" as const, id: node.id })),
      ...graph.terminals.filter((terminal) => !terminal.node_id).map((terminal) => ({ kind: "boundary" as const, id: terminal.id.replace(/^boundary:/, "") })),
      ...graph.nets.map((net) => ({ kind: "net" as const, id: net.id })),
    ]);
  }

  function createConnectionFromDialog(): boolean {
    if (existingNetId === "") { setConnectionError("Choose an existing net."); return false; }
    const created = existingNetId
      ? applyConnection([connectionEndpoint(endpointB, sliceLsbB, sliceWidth, graph?.terminals.find(item => item.id === endpointB)?.width)], "", "", existingNetId)
      : createNet(endpointA, endpointB, netName, sliceLsb, sliceWidth, sliceLsbB);
    if (!created) return false;
    setNetName("");
    setEndpointA("");
    setEndpointB("");
    setSliceLsb(0);
    setSliceLsbB(0);
    setSliceWidth(0);
    setExistingNetId(undefined);
    setConnectionError("");
    return true;
  }

  function deleteCurrentSelection(fallback?: CircuitCanvasSelection[number], selectionOverride?: CircuitCanvasSelection): boolean {
    const effectiveSelection = selectionOverride ?? selection;
    if (!document || (!effectiveSelection.length && !fallback)) return false;
    const captured = effectiveSelection.length ? [...effectiveSelection] : [fallback!];
    const applyDelete = () => {
      const selectedNetIds = new Set(captured.filter((item) => item.kind === "net").map((item) => item.id));
      const operations: CircuitOperation[] = [
        ...[...selectedNetIds].map((netId): CircuitOperation => ({ operation_id: operationId("delete_net"), type: "delete_net", net_id: netId })),
        ...captured.filter((item) => item.kind === "node").map((item): CircuitOperation => ({ operation_id: operationId("remove"), type: "remove_instance", instance_id: item.id, cascade: true })),
        ...captured.filter((item) => item.kind === "boundary").map((item): CircuitOperation => ({ operation_id: operationId("remove_boundary"), type: "remove_boundary_terminal", terminal_id: item.id, cascade: true })),
        ...captured.filter((item) => item.kind === "cycle-edge").map((item): CircuitOperation => ({ operation_id: operationId("remove_cycle_edge"), type: "remove_cycle_edge", edge_id: item.id })),
      ];
      const changed = mutateBatch(operations, `Deleted ${captured.length} selected item${captured.length === 1 ? "" : "s"} atomically.`);
      if (changed) {
        setSelection([]);
        if (captured.some((item) => item.kind === "node" || item.kind === "boundary" || item.kind === "net")) {
          maybeScheduleDynamicAutoLayout("Deleted selection");
        }
      }
      return changed;
    };
    const boundaryCount = captured.filter((item) => item.kind === "boundary").length;
    const edgeCount = captured.filter((item) => item.kind === "cycle-edge").length;
    if (boundaryCount || edgeCount) {
      setConfirmation({
        title: edgeCount ? "Delete selected cycle edge?" : "Delete selected boundary terminals?",
        message: edgeCount
          ? "Removing this edge renumbers following stages and reduces affected path latency by one cycle."
          : `This will delete ${boundaryCount} boundary terminal${boundaryCount === 1 ? "" : "s"} and explicitly cascade their connectivity. The complete selection is deleted as one undoable change.`,
        confirmLabel: "Delete selection",
        onConfirm: () => { setConfirmation(undefined); applyDelete(); },
      });
      return true;
    }
    return applyDelete();
  }

  function terminalContext(target: CircuitCanvasContextTarget | undefined) {
    const terminalKey = targetTerminalKey(target);
    if (!terminalKey || !graph || !layout) return undefined;
    const terminal = graph.terminals.find((item) => item.id === terminalKey);
    if (!terminal) return undefined;
    const parentTerminals = graph.terminals.filter((item) => terminal.node_id ? item.node_id === terminal.node_id : !item.node_id);
    const placement = layout.layout.terminal_placements[terminalKey];
    const sameSide = parentTerminals
      .filter((item) => layout.layout.terminal_placements[item.id]?.side === placement?.side)
      .sort((left, right) => (layout.layout.terminal_placements[left.id]?.order ?? 0) - (layout.layout.terminal_placements[right.id]?.order ?? 0));
    return { terminalKey, terminal, parentTerminals, placement, sameSide, index: sameSide.findIndex((item) => item.id === terminalKey) };
  }

  const collapsedStructPorts = useMemo(
    () => new Set(document?.layout.collapsed_struct_ports ?? []),
    [document?.layout.collapsed_struct_ports],
  );

  function toggleStructPort(terminalKey: string): void {
    if (!canEditCircuit || !document) return;
    const nextCollapsed = !collapsedStructPorts.has(terminalKey);
    mutate({
      operation_id: operationId("struct_collapse"),
      type: "set_struct_port_collapsed",
      terminal_key: terminalKey,
      collapsed: nextCollapsed,
    }, nextCollapsed ? `Collapsed structured port ${terminalKey}.` : `Expanded structured port ${terminalKey}.`);
  }

  function fitSizeToPorts(instanceId: string): void {
    if (!canEditCircuit || !document || !graph) return;
    const geo = effectiveLayoutNodeGeometry[instanceId];
    if (!geo || geo.pinned === true) return;
    const grid = document.layout.grid_size || 20;
    const instTerminals = graph.terminals.filter(t => t.node_id === instanceId && !(t.member_of && collapsedStructPorts.has(t.member_of)));
    const placements = layout?.layout.terminal_placements ?? document.layout.terminal_placements;
    const counts: Record<TerminalPlacement["side"], number> = { NORTH: 0, EAST: 0, SOUTH: 0, WEST: 0 };
    for (const t of instTerminals) {
      const s = placements[t.id]?.side ?? "SOUTH";
      counts[s] += 1;
    }
    const maxVert = Math.max(counts.EAST, counts.WEST);
    const maxHoriz = Math.max(counts.NORTH, counts.SOUTH);
    const snapUp = (v: number) => Math.ceil(v / grid) * grid;
    const nextWidth = Math.max(120, snapUp(requiredSideLength(maxHoriz)));
    const nextHeight = Math.max(80, snapUp(requiredSideLength(maxVert)));
    mutate({
      operation_id: operationId("fit_size"),
      type: "set_instance_geometry",
      instance_id: instanceId,
      geometry: { ...geo, width: nextWidth, height: nextHeight },
    }, `Resized ${instanceId} to fit all ports (${nextWidth}×${nextHeight}).`);
  }

  function reorderTerminal(terminalId: string, side: TerminalPlacement["side"], slotIndex: number, offset?: number): boolean {
    if (!canEditCircuit || !graph || !document) return false;
    const terminal = graph.terminals.find(item => item.id === terminalId);
    if (!terminal) return false;
    const parentTerminals = graph.terminals.filter(item => terminal.node_id ? item.node_id === terminal.node_id : !item.node_id);
    const groupParentId = terminal.member_of ?? (terminal.struct_type ? terminal.id : undefined);
    const groupItems = groupParentId
      ? [
          ...parentTerminals.filter(t => t.id === groupParentId),
          ...parentTerminals.filter(t => t.member_of === groupParentId).sort((a, b) => a.id.localeCompare(b.id)),
        ]
      : [terminal];
    const groupIdSet = new Set(groupItems.map(item => item.id));
    const currentPlacements: Record<string, TerminalPlacement> = {
      ...(layout?.layout.terminal_placements ?? {}),
      ...document.layout.terminal_placements,
    };
    const nextPlacements: Record<string, TerminalPlacement> = { ...currentPlacements };
    const othersOnSide = parentTerminals
      .filter(item => !groupIdSet.has(item.id) && currentPlacements[item.id]?.side === side)
      .sort((a, b) => (currentPlacements[a.id]?.order ?? 0) - (currentPlacements[b.id]?.order ?? 0) || a.id.localeCompare(b.id));
    const clampedIndex = Math.max(0, Math.min(othersOnSide.length, slotIndex));
    const mergedSide = [...othersOnSide.slice(0, clampedIndex), ...groupItems, ...othersOnSide.slice(clampedIndex)];
    mergedSide.forEach((item, idx) => {
      const before = currentPlacements[item.id];
      const moved = groupIdSet.has(item.id);
      const placementOffset = moved ? (item.id === (groupParentId ?? terminalId) ? offset : undefined) : before?.offset;
      nextPlacements[item.id] = {
        side, order: idx, locked: moved || Boolean(before?.locked),
        ...(placementOffset === undefined ? {} : { offset: placementOffset }),
      };
    });
    const normalized = normalizeSideOrders(parentTerminals, nextPlacements);
    // Keep locked=true on every port in the moved group, and preserve locked flags on others.
    const ops: CircuitOperation[] = parentTerminals
      .filter(item => {
        const before = currentPlacements[item.id];
        const after = normalized[item.id];
        return after && (!before || before.side !== after.side || before.order !== after.order || before.offset !== after.offset || (groupIdSet.has(item.id) && !before.locked));
      })
      .map(item => ({
        operation_id: operationId("placement"),
        type: "set_terminal_placement" as const,
        terminal_key: item.id,
        placement: {
          ...normalized[item.id],
          locked: groupIdSet.has(item.id) ? true : (currentPlacements[item.id]?.locked ?? false),
        },
      }));
    if (!ops.length) return false;
    return mutateBatch(ops, `Moved ${terminal.label} to ${side.toLowerCase()} slot ${clampedIndex}.`);
  }

  function setTerminalSide(target: CircuitCanvasContextTarget | undefined, side: TerminalPlacement["side"]): boolean {
    const context = terminalContext(target);
    if (!context) return false;
    const physicalSide = side;
    if (!context.terminal.node_id) side = oppositeTerminalSide(side);
    const othersCount = context.parentTerminals.filter(t => t.id !== context.terminalKey && (layout?.layout.terminal_placements[t.id]?.side === side)).length;
    const moved = reorderTerminal(context.terminalKey, side, othersCount);
    if (moved) setMessage(`Moved ${context.terminalKey} to the ${physicalSide.toLowerCase()} side.`);
    return moved;
  }

  function moveTerminalInOrder(target: CircuitCanvasContextTarget | undefined, delta: -1 | 1): boolean {
    const context = terminalContext(target);
    if (!context?.placement) return false;
    const targetIndex = context.index + delta;
    if (targetIndex < 0 || targetIndex >= context.sameSide.length) return false;
    return reorderTerminal(context.terminalKey, context.placement.side, targetIndex);
  }

  function setTerminalPlacementLocked(target: CircuitCanvasContextTarget | undefined, locked: boolean): boolean {
    const context = terminalContext(target);
    if (!context?.placement) return false;
    return mutate({ operation_id: operationId("placement"), type: "set_terminal_placement", terminal_key: context.terminalKey, placement: { ...context.placement, locked } }, `${locked ? "Locked" : "Unlocked"} ${context.terminalKey} placement.`);
  }

  function resetTerminalPlacement(target: CircuitCanvasContextTarget | undefined): boolean {
    const context = terminalContext(target);
    if (!context) return false;
    return mutate({ operation_id: operationId("placement"), type: "set_terminal_placement", terminal_key: context.terminalKey, placement: null }, `Reset ${document ? circuitTerminalLabel(document, context.terminalKey) : "Port"} to automatic placement.`);
  }

  function disconnectContextTerminal(target: CircuitCanvasContextTarget | undefined): boolean {
    const terminalKey = targetTerminalKey(target);
    const net = terminalKey ? document?.design.nets.find((item) => item.endpoints.some((endpoint) => endpointTerminalKey(endpoint) === terminalKey)) : undefined;
    const endpoint = net?.endpoints.find((item) => endpointTerminalKey(item) === terminalKey);
    if (!terminalKey || !net || !endpoint) return false;
    if (net.endpoints.length > 2) return mutate({ operation_id: operationId("disconnect"), type: "disconnect_endpoint", net_id: net.id, endpoint }, `Disconnected ${document ? circuitTerminalLabel(document, terminalKey) : "Port"} from ${net.label || "Net"}.`);
    setConfirmation({
      title: "Delete the connected net?",
      message: `Disconnecting ${document ? circuitTerminalLabel(document, terminalKey) : "Port"} would leave “${net.label || "Net"}” with fewer than two endpoints. Delete the whole net instead?`,
      confirmLabel: "Delete net",
      onConfirm: () => {
        setConfirmation(undefined);
        if (mutate({ operation_id: operationId("delete_net"), type: "delete_net", net_id: net.id }, `Deleted net ${net.label || "Net"}.`)) setSelection([]);
      },
    });
    return true;
  }

  function deleteBoundaryTarget(target: CircuitCanvasContextTarget | undefined): boolean {
    const item = target && selectionItemForTarget(target);
    if (!item || item.kind !== "boundary") return false;
    setConfirmation({
      title: "Delete boundary terminal?",
      message: `Delete boundary terminal “${document ? circuitTerminalLabel(document, `boundary:${item.id}`) : "Port"}” and explicitly cascade its connectivity?`,
      confirmLabel: "Delete boundary terminal",
      onConfirm: () => {
        setConfirmation(undefined);
        if (mutate({ operation_id: operationId("remove_boundary"), type: "remove_boundary_terminal", terminal_id: item.id, cascade: true }, "Deleted boundary terminal.")) setSelection([]);
      },
    });
    return true;
  }

  function showConnectionError(detail: string): void {
    setMessage(detail);
    if (dialog === "connect") setConnectionError(detail);
    else setCanvasConnectionError(detail);
  }

  function reportConnectionRejection(reason: "same_terminal" | "terminal_in_use" | "invalid_target"): void {
    showConnectionError(reason === "same_terminal"
      ? "Choose two different terminals."
      : reason === "terminal_in_use"
        ? "Choose the existing net to extend this connection."
        : "Drop the connection on another free terminal.");
  }

  function isCommandEnabled(invocation: CircuitActionInvocation): boolean {
    if (recovering || transitioningRef.current) return false;
    const actionId = invocation.commandId;
    if (actionId === "add-boundary-port") return editingFsm ? canAddFsmPort : interfaceComponent ? canEditInterface : canAddBoundaryPort;
    if (actionId === "edit-interface-port" || actionId === "delete-interface-port") {
      const port = previewPort(targetTerminalKey(invocation.target));
      return Boolean(canEditInterface && port && !portRestriction(port));
    }
    if (actionId === "create-fsm") return mayCreateFsm && !editingFsm && canStartDraft && !draftRef.current?.dirty;
    if (actionId === "open-systemverilog") return canOpenSystemVerilog && !systemVerilog && !sourceBusy && !editingBusy && !hasChanges && !sourceBinding?.pendingInternalDesign;
    if (editingFsm && !["save-document", "cancel-changes", "undo", "redo",
      "new-document", "open-document", "open-preferences", "getting-started", "about"].includes(actionId)) {
      return fsmCommandEnabled(actionId, document?.fsm?.graph, fsmCommandSelection(invocation.target, fsmSelection),
        canEditFsm, Boolean(snapshot?.document.fsm)) ?? false;
    }
    const contextualNetId = targetNetId(invocation.target) ?? selectedNet?.id;
    const contextualRoute = contextualNetId ? layout?.layout.net_routes[contextualNetId] : undefined;
    const contextualRouteLocked = Boolean(contextualRoute?.segments.some((segment) => segment.locked)
      || contextualRoute?.vertices.some((vertex) => vertex.locked));
    const terminal = terminalContext(invocation.target);
    const contextualInstanceId = invocation.target?.kind === "node" ? invocation.target.nodeId
      : invocation.target?.kind === "terminal" && invocation.target.parent.kind === "node" ? invocation.target.parent.id
        : selectedInstance?.id;
    const contextualInstance = document?.design.instances.find((instance) => instance.id === contextualInstanceId);
    const contextualCycleEdgeId = invocation.target?.kind === "cycle-edge" ? invocation.target.edgeId : selectedCycleEdge?.id;
    const contextualCycleEdge = timing.cycle_edges.find((edge) => edge.id === contextualCycleEdgeId);
    switch (actionId) {
      case "new-document": return !lease && !sourceBusy && !editingBusy && !draftRef.current && !openingFile;
      case "open-document": return !sourceBusy && !editingBusy && Boolean(snapshot) && !lease && !draftRef.current && !openingFile;
      case "save-document": if (systemVerilog) return svDirty && !systemVerilog.blocked && !sourceBusy;
        return Boolean(lease && (draftRef.current?.dirty || sourceBinding?.pendingInternalDesign || sourceSaveRef.current))
          && !sourceConflict && Boolean((canEditCircuit || canChangeInterface || canEditFsm && editingFsm || (sourceSaveRef.current && (editingFsm || sourceBinding?.writable || sourceBinding?.interfacePreview))) && !sourceBusy && (!sourceBinding || editingFsm || canChangeInterface || (layout && layoutGraphRef.current === graph)));
      case "cancel-changes": return Boolean(activeSvEdit || lease || draftRef.current) && !sourceBusy;
      case "download-json":
      case "export-svg":
      case "export-png": return Boolean(snapshot && layout && layoutGraphRef.current === graph) && !lease;
      case "create-internal-design": return Boolean(canStartDraft && !draftRef.current?.dirty && source?.prepareInternalDesign && sourceBinding?.capabilities.includes("create-internal-design") && !sourceBinding.pendingInternalDesign && !sourceBusy);
      case "undo": return Boolean((canEditCircuit || canEditFsm || canChangeInterface) && draftRef.current?.canUndo);
      case "redo": return Boolean((canEditCircuit || canEditFsm || canChangeInterface) && draftRef.current?.canRedo);
      case "delete-instance": return Boolean(contextualInstance && canEditCircuit);
      case "move-port": return Boolean(canEditCircuit && terminal);
      case "delete-selection": return Boolean(canEditCircuit && (selection.length || (invocation.target && selectionItemForTarget(invocation.target))));
      case "open-component-catalog": return Boolean(document);
      case "create-local-component": return Boolean(canEditCircuit && document);
      case "place-instance": return Boolean(canEditCircuit && (document?.components.length || canImportCatalog));
      case "review-proposals": return !systemVerilog && !parentRefreshNeeded && proposals.length > 0;
      case "open-child-design": return Boolean(snapshot && contextualInstance && (!leaseLost || sourceSaveRef.current)
        && !sourceBusy && !editingBusy && !sourceBinding?.interfacePreview
        && (sourceBinding || (!draftRef.current && !lease)));
      case "toggle-pin-instance": return Boolean(canEditCircuit && (contextualInstance || selection.some(item => item.kind === "node")));
      case "select-all": return Boolean(graph);
      case "clear-selection": return Boolean(graph);
      case "center-selection": return Boolean(selection.length || (invocation.target && invocation.target.kind !== "canvas"));
      case "concatenate-bus":
      case "replicate-bus":
      case "split-bus":
      case "open-connect": return Boolean(canEditCircuit);
      case "duplicate-port": return Boolean(duplicatePortTarget(targetTerminalKey(invocation.target)));
      case "split-port": return Boolean(canEditCircuit && !interfaceComponent && splittablePort(targetTerminalKey(invocation.target)));
      case "reroute-selected": return Boolean(canEditCircuit && contextualNetId && !contextualRouteLocked);
      case "lock-selected-route": return Boolean(canEditCircuit && contextualNetId && contextualRoute && !contextualRouteLocked);
      case "unlock-selected-route": return Boolean(canEditCircuit && contextualNetId && contextualRoute && contextualRouteLocked);
      case "arrange-all": return Boolean(canEditCircuit);
      case "add-cycle-edge": return Boolean(canEditCircuit && document);
      case "open-clock-settings": return Boolean(canEditCircuit && document);
      case "open-timing-analysis": return Boolean(document);
      case "edit-cycle-edge": return Boolean(canEditCircuit && contextualCycleEdge);
      case "lock-cycle-edge": return Boolean(canEditCircuit && contextualCycleEdge && !contextualCycleEdge.locked);
      case "unlock-cycle-edge": return Boolean(canEditCircuit && contextualCycleEdge?.locked);
      case "delete-cycle-edge": return Boolean(canEditCircuit && contextualCycleEdge);
      case "pan-up":
      case "pan-left":
      case "pan-down":
      case "pan-right":
      case "zoom-in":
      case "zoom-out":
      case "fit-circuit": return Boolean(graph && layout);
      case "run-primary-tool": return canRunTool(tools[0]);
      case "open-preferences":
      case "toggle-inspector":
      case "toggle-timing-overlay":
      case "getting-started":
      case "about": return true;
      case "pan-canvas": return false;
      case "add-bend-here": {
        if (!canEditCircuit || invocation.target?.kind !== "route-segment" || !contextualRoute || !invocation.circuitPoint) return false;
        return JSON.stringify(insertRouteBend(contextualRoute, invocation.target.segmentId, invocation.circuitPoint, document?.layout.grid_size ?? 20)) !== JSON.stringify(contextualRoute);
      }
      case "remove-bend": {
        if (!canEditCircuit || invocation.target?.kind !== "route-vertex" || invocation.target.vertexKind !== "bend" || !contextualRoute) return false;
        return JSON.stringify(removeRouteBend(contextualRoute, invocation.target.vertexId)) !== JSON.stringify(contextualRoute);
      }
      case "select-connected-net": return Boolean(contextualNetId);
      case "disconnect-port": return Boolean(canEditCircuit && contextualNetId && terminal);
      case "delete-boundary-terminal": return Boolean(canEditCircuit && boundaryPortsAvailable && invocation.target && selectionItemForTarget(invocation.target)?.kind === "boundary");
      case "terminal-side-north":
      case "terminal-side-east":
      case "terminal-side-south":
      case "terminal-side-west":
      case "terminal-lock-placement":
      case "terminal-unlock-placement": return Boolean(canEditCircuit && terminal);
      case "terminal-move-earlier": return Boolean(canEditCircuit && terminal && terminal.index > 0);
      case "terminal-move-later": return Boolean(canEditCircuit && terminal && terminal.index >= 0 && terminal.index < terminal.sameSide.length - 1);
      case "terminal-reset-placement": return Boolean(canEditCircuit && terminal && document?.layout.terminal_placements[terminal.terminalKey]);
      default: return false;
    }
  }

  function executeCircuitAction(invocation: CircuitActionInvocation): boolean {
    const actionId = invocation.commandId;
    if (actionId === "save-document" && invocation.source === "shortcut" && !systemVerilog) {
      const pendingDraft = acquiringDraftRef.current ?? (!lease && currentLeaseRef.current ? draftRef.current : undefined);
      if (pendingDraft?.dirty) {
        saveAfterAcquireRef.current = pendingDraft;
        return true;
      }
    }
    if (!isCommandEnabled(invocation)) return false;
    if (actionId === "create-fsm") { void createFsm(); return true; }
    if (actionId === "open-systemverilog") { void openComponentSystemVerilog(); return true; }
    if (editingFsm) {
      const handled = executeFsmCommand(invocation);
      if (handled !== undefined) return handled;
    }
    const contextualNetId = targetNetId(invocation.target) ?? selectedNet?.id;
    const contextualRoute = contextualNetId ? layout?.layout.net_routes[contextualNetId] : undefined;
    const contextualInstanceId = invocation.target?.kind === "node" ? invocation.target.nodeId
      : invocation.target?.kind === "terminal" && invocation.target.parent.kind === "node" ? invocation.target.parent.id
        : selectedInstance?.id;
    const contextualInstance = document?.design.instances.find((instance) => instance.id === contextualInstanceId);
    const contextualCycleEdgeId = invocation.target?.kind === "cycle-edge" ? invocation.target.edgeId : selectedCycleEdge?.id;
    const contextualCycleEdge = timing.cycle_edges.find((edge) => edge.id === contextualCycleEdgeId);
    switch (actionId) {
      case "new-document": if (systemVerilog) leaveSystemVerilog(newDocument); else newDocument(); return true;
      case "open-document": if (systemVerilog) leaveSystemVerilog(() => void openCircuitFile()); else void openCircuitFile(); return true;
      case "save-document": if (systemVerilog) void saveSystemVerilog(); else void save(); return true;
      case "cancel-changes": if (systemVerilog) void cancelSystemVerilog(); else void cancelDraft().catch(reason => setMessage(String(reason))); return true;
      case "download-json": void download("json"); return true;
      case "export-svg": void download("svg"); return true;
      case "export-png": void download("png"); return true;
      case "create-internal-design": void createInternalDesign(true); return true;
      case "undo": undoDraft("undo"); return true;
      case "redo": undoDraft("redo"); return true;
      case "delete-instance": {
        if (!contextualInstance) return false;
        if (canEditCircuit) return deleteCurrentSelection(undefined, [{ kind: "node", id: contextualInstance.id }]);
        return false;
      }
      case "move-port": {
        const terminal = terminalContext(invocation.target);
        if (!terminal) return false;
        setPlacingCycleEdge(false);
        setMovingPort(terminal.terminalKey);
        setMessage("Move the pointer along the boundary. Click to place the port or press Escape.");
        return true;
      }
      case "delete-selection": return deleteCurrentSelection(
        invocation.target ? selectionItemForTarget(invocation.target) : undefined,
        invocation.source === "context-menu" ? contextRequest?.selection : undefined,
      );
      case "open-preferences": if (systemVerilog) leaveSystemVerilog(() => setActivePage("actions")); else setActivePage("actions"); return true;
      case "open-component-catalog": setCatalogComponentId(undefined); setDialog("catalog"); return true;
      case "create-local-component":
        setInstancePlacementPoint(invocation.source === "context-menu" && invocation.target?.kind === "canvas" ? invocation.circuitPoint : undefined);
        setDialog("new-component");
        return true;
      case "place-instance":
        setCatalogComponentId(undefined);
        setInstancePlacementPoint(invocation.source === "context-menu" && invocation.target?.kind === "canvas" ? invocation.circuitPoint : undefined);
        setDialog("place-instance");
        return true;
      case "review-proposals": setDialog("proposals"); return true;
      case "open-child-design":
        if (!contextualInstance) return false;
        openComponent(contextualInstance.id);
        return true;
      case "toggle-pin-instance": {
        const ids = invocation.target?.kind === "node"
          ? [invocation.target.nodeId]
          : selection.filter(item => item.kind === "node").map(item => item.id);
        togglePinInstances(ids);
        return true;
      }
      case "select-all": selectAllCanvas(); return true;
      case "clear-selection":
        canvasRef.current?.cancelPendingConnection();
        setPlacingCycleEdge(false);
        setMovingPort(undefined);
        setSelection([]);
        return true;
      case "duplicate-port": return duplicatePort(targetTerminalKey(invocation.target));
      case "split-port": {
        const key = targetTerminalKey(invocation.target);
        const anchor = key && canvasPortAnchor(key);
        if (!key || !anchor) return false;
        setPortEditor(undefined);
        setWireRange(undefined);
        setSplitPort({ key, anchor });
        return true;
      }
      case "center-selection":
        if (invocation.source === "context-menu" && contextRequest?.selection.length) {
          setSelection(contextRequest.selection);
          requestAnimationFrame(() => canvasRef.current?.centerSelection());
        } else canvasRef.current?.centerSelection();
        return true;
      case "concatenate-bus":
      case "replicate-bus":
      case "split-bus": {
        const kind = actionId === "concatenate-bus" ? "concatenate" : actionId === "replicate-bus" ? "replicate" : "split";
        const selectedPort = selection.find(item => item.kind === "boundary");
        setBusDialog({ kind, initialPort: targetTerminalKey(invocation.target) ?? (selectedPort && `boundary:${selectedPort.id}`) });
        return true;
      }
      case "open-connect":
        setEndpointA(targetTerminalKey(invocation.target) ?? "");
        setEndpointB("");
        setSliceLsb(0); setSliceLsbB(0); setSliceWidth(0);
        setExistingNetId(undefined);
        setConnectionError("");
        setDialog("connect");
        return true;
      case "reroute-selected": {
        if (!graph || !layout || !contextualNetId) return false;
        const route = routeCircuitNets(graph, layout.layout, layout.boundary_geometry, [contextualNetId], false, {
          routingAlgorithm: preferencesRef.current.layout.arrange_routing,
          crossingAvoidance: preferencesRef.current.layout.crossing_avoidance,
          routingQuality: preferencesRef.current.layout.routing_quality,
        })[contextualNetId];
        if (route) saveRoute(contextualNetId, route);
        return Boolean(route);
      }
      case "lock-selected-route":
      case "unlock-selected-route":
        if (!contextualNetId || !contextualRoute) return false;
        saveRoute(contextualNetId, setAllRouteLocks(contextualRoute, actionId === "lock-selected-route"));
        return true;
      case "arrange-all": void autoLayout(); return true;
      case "add-cycle-edge":
        if (invocation.source === "context-menu" && invocation.circuitPoint) return addCycleEdgeAt(invocation.circuitPoint.x);
        setPlacingCycleEdge(true); setMessage("Click empty canvas to place a cycle edge. Press Escape to cancel."); return true;
      case "open-clock-settings": setDialog("clock-settings"); return true;
      case "open-timing-analysis": setActivePanel("timing"); setPreferences(current => ({ ...current, ui: { ...current.ui, inspector_open: true } })); return true;
      case "edit-cycle-edge":
        if (!contextualCycleEdge) return false;
        setSelection([{ kind: "cycle-edge", id: contextualCycleEdge.id }]); setDialog("cycle-edge"); return true;
      case "lock-cycle-edge": return contextualCycleEdge ? updateCycleEdge({ ...contextualCycleEdge, locked: true }) : false;
      case "unlock-cycle-edge": return contextualCycleEdge ? updateCycleEdge({ ...contextualCycleEdge, locked: false }) : false;
      case "delete-cycle-edge":
        if (!contextualCycleEdge) return false;
        return deleteCurrentSelection({ kind: "cycle-edge", id: contextualCycleEdge.id }, [{ kind: "cycle-edge", id: contextualCycleEdge.id }]);
      case "toggle-inspector":
        setPreferences((current) => ({ ...current, ui: { ...current.ui, inspector_open: !current.ui.inspector_open } }));
        return true;
      case "toggle-timing-overlay":
        setPreferences((current) => ({ ...current, ui: { ...current.ui, timing_overlay_visible: !current.ui.timing_overlay_visible } }));
        return true;
      case "pan-up":
      case "pan-left":
      case "pan-down":
      case "pan-right":
        canvasRef.current?.pan(actionId.slice("pan-".length) as "up" | "left" | "down" | "right");
        return true;
      case "zoom-in": canvasRef.current?.zoomIn(); return true;
      case "zoom-out": canvasRef.current?.zoomOut(); return true;
      case "fit-circuit": canvasRef.current?.fitView(); return true;
      case "run-primary-tool": if (tools[0]) runTool(tools[0].id); return true;
      case "getting-started": setDialog("getting-started"); return true;
      case "about": setDialog("about"); return true;
      case "pan-canvas": return false;
      case "add-bend-here":
        if (!contextualNetId || !contextualRoute || invocation.target?.kind !== "route-segment" || !invocation.circuitPoint) return false;
        saveRoute(contextualNetId, insertRouteBend(contextualRoute, invocation.target.segmentId, invocation.circuitPoint, document?.layout.grid_size ?? 20));
        return true;
      case "remove-bend":
        if (!contextualNetId || !contextualRoute || invocation.target?.kind !== "route-vertex") return false;
        saveRoute(contextualNetId, removeRouteBend(contextualRoute, invocation.target.vertexId));
        return true;
      case "select-connected-net":
        if (!contextualNetId) return false;
        setSelection([{ kind: "net", id: contextualNetId }]);
        return true;
      case "disconnect-port": return disconnectContextTerminal(invocation.target);
      case "add-boundary-port":
        setPortFormAnchor(invocation.clientPoint ?? invocation.trigger
          ?? (globalThis.document.activeElement instanceof HTMLElement ? globalThis.document.activeElement : undefined));
        if (interfaceComponent) setInterfacePortEdit({});
        else setPortDialogOpen(true);
        return true;
      case "edit-interface-port": {
        const terminal = previewPort(targetTerminalKey(invocation.target));
        if (!terminal) return false;
        setPortFormAnchor(canvasPortAnchor(targetTerminalKey(invocation.target) ?? "") ?? invocation.clientPoint);
        setInterfacePortEdit({ terminal });
        return true;
      }
      case "delete-interface-port": {
        const terminal = previewPort(targetTerminalKey(invocation.target));
        if (!terminal || !interfaceComponent) return false;
        setConfirmation({
          title: "Delete Component port?",
          message: "Delete " + terminal.label + " from the Component interface.",
          confirmLabel: "Delete port",
          onConfirm: () => {
            setConfirmation(undefined);
            applyDraftOperations([{
              operation_id: operationId("port"), type: "update_component", cascade: false,
              component: { ...interfaceComponent, terminals: interfaceComponent.terminals.filter(
                port => port.id !== terminal.id && port.member_of !== terminal.id,
              ) },
            }], "Port removal staged.");
          },
        });
        return true;
      }
      case "delete-boundary-terminal": return deleteBoundaryTarget(invocation.target);
      case "terminal-side-north": return setTerminalSide(invocation.target, "NORTH");
      case "terminal-side-east": return setTerminalSide(invocation.target, "EAST");
      case "terminal-side-south": return setTerminalSide(invocation.target, "SOUTH");
      case "terminal-side-west": return setTerminalSide(invocation.target, "WEST");
      case "terminal-move-earlier": return moveTerminalInOrder(invocation.target, -1);
      case "terminal-move-later": return moveTerminalInOrder(invocation.target, 1);
      case "terminal-lock-placement": return setTerminalPlacementLocked(invocation.target, true);
      case "terminal-unlock-placement": return setTerminalPlacementLocked(invocation.target, false);
      case "terminal-reset-placement": return resetTerminalPlacement(invocation.target);
      default: return false;
    }
  }

  useEffect(() => {
    const requestedDraft = saveAfterAcquireRef.current;
    if (!requestedDraft || acquiringRef.current) return;
    if (draftRef.current !== requestedDraft || leaseLost || sourceConflict) {
      saveAfterAcquireRef.current = undefined;
      return;
    }
    if (isCommandEnabled({ commandId: "save-document", source: "shortcut" })) {
      saveAfterAcquireRef.current = undefined;
      void save();
    }
  }, [document, editingBusy, layout, lease, leaseLost, sourceBinding, sourceBusy, sourceConflict]);

  actionExecutorRef.current = executeCircuitAction;

  const editedPort = portEditor?.documentId === document?.document_id && portEditor
    ? editablePort(portEditor.key) : undefined;
  const splitTarget = splitPort && splittablePort(splitPort.key);
  useEffect(() => {
    if (!editedPort || dialog || portDialogOpen || contextRequest || confirmation || activePage !== "canvas") setPortEditor(undefined);
  }, [Boolean(editedPort), dialog, portDialogOpen, contextRequest, confirmation, activePage]);

  useEffect(() => {
    if (!canEditCircuit || dialog || portDialogOpen || contextRequest || confirmation || activePage !== "canvas") {
      setWireRange(undefined);
      setSplitPort(undefined);
    }
  }, [canEditCircuit, dialog, portDialogOpen, contextRequest, confirmation, activePage]);

  useEffect(() => {
    if (activePage !== "canvas" || dialog || portDialogOpen || interfacePortEdit || portEditor || splitPort || wireRange || fsmTransitionDialog || confirmation || implementationChoice) return;
    const runShortcut = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".circuit-sv-editor")) return;
      if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable)) return;
      const action = circuitActionDefinitions.find((definition) => definition.id !== "pan-canvas"
        && keyboardEventMatches(event, actionBindings[definition.id].keyboard));
      if (!action || !actionExecutorRef.current({ commandId: action.id, source: "shortcut" })) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", runShortcut);
    return () => window.removeEventListener("keydown", runShortcut);
  }, [actionBindings, activePage, dialog, portDialogOpen, interfacePortEdit, portEditor, splitPort, wireRange, fsmTransitionDialog, confirmation, implementationChoice]);

  function actionForMouseShortcut(mouse: MouseShortcut): CircuitActionId | undefined {
    return circuitActionDefinitions.find((action) => actionBindings[action.id].mouse === mouse)?.id;
  }

  function runCanvasMouseShortcut(mouse: MouseShortcut, event: ReactMouseEvent): void {
    const actionId = actionForMouseShortcut(mouse);
    if (!actionId || !executeCircuitAction({ commandId: actionId, source: "mouse-binding" })) return;
    event.preventDefault();
  }

  function emptyCanvasPointer(event: ReactMouseEvent): boolean {
    return event.target instanceof Element && event.target.classList.contains("react-flow__pane");
  }

  // Preserve exact diagnostics for inspection; resolve presentation from this
  // selected document only, without turning labels into selection values.
  const readableMessage = (() => {
    let value = message;
    const labels = document ? [
      [document.document_id, document.label],
      ...document.components.map(item => [item.id, item.label]),
      ...document.design.nets.map(item => [item.id, item.label || "Connection"]),
    ] : [];
    for (const [key, label] of labels.sort((a, b) => b[0].length - a[0].length)) {
      if (key && label && key !== label) value = value.split(key).join(label);
    }
    return value.replace(/sha256:[a-f0-9]{16,}/gi, "source revision")
      .replace(/\b[a-f0-9]{24,}\b/gi, "internal reference");
  })();
  const hasChanges = Boolean(draftRef.current?.dirty || sourceBinding?.pendingInternalDesign);
  const saveLabel = sourceBinding ? sourceBinding.saveLabel ?? "Save to Spec" : "Save circuit";
  const saveState = sourceBusy ? savingRef.current ? "Saving…" : "Preparing…" : editingBusy ? "Checking edit access…"
    : saveError || sourceConflict ? draftRef.current ? "Save failed · Draft preserved" : "Saved · Download failed"
    : systemVerilog?.blocked ? "SystemVerilog draft preserved"
    : svDirty ? "Unsaved SystemVerilog"
    : activeSvEdit ? "SystemVerilog"
    : leaseLost ? "Editing access lost · Draft preserved"
    : sourceBinding?.pendingInternalDesign ? "Unsaved Design"
    : hasChanges ? "Unsaved changes"
    : saved ? "Saved"
    : snapshot && !canStartDraft ? "Editing unavailable"
    : canEditCircuit || canEditFsm || canChangeInterface ? "Ready"
    : !editingFsm && sourceBinding?.interfacePreview ? "Component preview"
    : snapshot ? "Editing unavailable" : "Opening…";
  const canCreateInternalDesign = Boolean(!editingFsm && sourceBinding?.capabilities.includes("create-internal-design") && source?.prepareInternalDesign && !sourceBinding.pendingInternalDesign);
  const boundSourceEntity = (sourceBinding?.metadata as { source_entity?: { entity_kind?: string }; enclosing_component?: { entity_id?: string } } | undefined);
  const isBoundComponent = Boolean((boundSourceEntity?.source_entity?.entity_kind === "component" || boundSourceEntity?.enclosing_component?.entity_id) && source?.resolveComponentImplementation && source?.saveSystemVerilog);
  const canOpenSystemVerilog = Boolean(isBoundComponent && (sourceBinding?.capabilities.includes("edit-systemverilog") || sourceBinding?.hasSv));
  const systemVerilogButtonLabel = sourceBinding?.hasSv
    ? "Open SV"
    : (sourceBinding?.editableDesignId || editingFsm || boundSourceEntity?.enclosing_component?.entity_id)
      ? "Replace with SV…"
      : "Add SV";
  const showComponentImplementationSection = Boolean(
    canCreateInternalDesign || (mayCreateFsm && !editingFsm) || (canOpenSystemVerilog && !systemVerilog),
  );
  const startDisabledReason = editingBusy || sourceBusy ? "Wait for the current action to finish."
    : draftRef.current && !lease ? "Download or discard the preserved draft first."
    : remoteLease && !lease ? "This circuit is in use. Select Take over editing to continue."
    : !canStartDraft ? sourceBinding?.message ?? "Circuit editing is unavailable." : undefined;
  const portFormHost = appRef.current?.querySelector<HTMLElement>(editingFsm ? ".fsm-canvas" : ".canvas-surface") ?? undefined;
  const editUnavailable = sourceBusy || editingBusy ? "Wait for the current action to finish."
    : startDisabledReason ?? sourceBinding?.message ?? "Editing is unavailable in this view.";
  const toolbarIssue = (commandId: CircuitCommandId, reason = editUnavailable) =>
    isCommandEnabled({ commandId, source: "toolbar" }) ? undefined : reason;
  const closeSidebar = () => {
    setPreferences(current => ({ ...current, ui: { ...current.ui, inspector_open: false } }));
    requestAnimationFrame(() => appRef.current?.querySelector<HTMLButtonElement>('[aria-label="Panels"]')?.focus());
  };
  const themeStyle = {
    ...circuitThemeCssProperties(theme),
    colorScheme: theme.color_scheme,
    ...(svPanelWidth ? { "--cd-sv-panel-width": `${svPanelWidth}px` } : {}),
  } as CSSProperties;

  return <main className="cd-app standalone-shell" data-theme={theme.id} ref={appRef} style={themeStyle}>
    <header className="topbar">
      <div className="brand"><span className="brand-mark">CD</span><h1>Circuit Designer</h1></div>
      <div className="circuit-menu-area">
        <CircuitMenuBar
          bindings={actionBindings}
          dismissVersion={menubarDismissVersion}
          inspectorOpen={inspectorOpen}
          timingOverlayVisible={timingOverlayVisible}
          isActionEnabled={(commandId) => isCommandEnabled({ commandId, source: "menubar" })}
          onAction={(commandId) => { executeCircuitAction({ commandId, source: "menubar" }); }}
          onOpenChange={(open) => { if (open) closeContextMenu(false); }}
          proposalCount={proposals.length}
          sourceBound={Boolean(sourceBinding)}
          fsmMode={editingFsm}
          createFsmAvailable={mayCreateFsm}
          systemVerilogAvailable={canOpenSystemVerilog}
          systemVerilogLabel={systemVerilogButtonLabel}
          sourceSaveLabel={sourceBinding?.saveLabel}
          createInternalDesignHint={sourceBinding?.pendingInternalDesign ? "Save or cancel the pending Design first."
            : !sourceBinding?.capabilities.includes("create-internal-design") ? sourceBinding?.interfacePreview ? "Spec edit access is required." : "Select a Component without an internal Design in Spec Editor."
            : !source?.prepareInternalDesign ? "Creation is unavailable in this view."
            : startDisabledReason}
          tools={tools}
          canRunTool={id => canRunTool(tools.find(item => item.id === id))}
          onRunTool={runTool}
        />
      </div>
      <button
        aria-label={`Switch theme (currently ${theme.id === "obsidian" ? "Dark" : "Light"})`}
        className="theme-quick-toggle"
        onClick={() => {
          const nextThemeId = theme.id === "obsidian" ? "blueprint-slate" : "obsidian";
          setPreferences((prev) => ({
            ...prev,
            ui: { ...prev.ui, theme_id: nextThemeId },
          }));
        }}
        title={`Switch to ${theme.id === "obsidian" ? "Blueprint Slate (Clean Light)" : "Obsidian (Dark Canvas)"}`}
        type="button"
      >
        <span aria-hidden="true">{theme.id === "obsidian" ? "☀️" : "🌙"}</span>
      </button>
      {assistantTool && (
        <button
          className="assistant-launch"
          type="button"
          disabled={!canRunTool(assistantTool)}
          title={assistantTooltip}
          onClick={() => runTool(assistantTool.id)}
        >
          AI Assistant <span aria-hidden="true">↗</span>
        </button>
      )}
      <div className="document-status" title={sourceBinding ? sourceDescription : `${document?.components.length ?? 0} Components · ${document?.design.instances.length ?? 0} instances · ${document?.design.nets.length ?? 0} nets`}>
        <strong>{document?.label ?? "Loading…"}</strong>
        {!sourceBinding && canEditCircuit && document && <button type="button" className="document-rename" aria-label="Rename circuit" title="Rename circuit" onClick={() => {
          const name = window.prompt("Document name", document.label);
          if (name?.trim()) mutate({ operation_id: operationId("rename_document"), type: "set_document_label", label: name }, "Document renamed.");
        }}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m10.5 2.5 3 3-7.5 7.5-4 1 1-4zM9 4l3 3" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" /></svg></button>}
        <small role="status" aria-label="Circuit save state">{saveState}</small>
      </div>
    </header>
    <div className="circuit-feedback">
    <div className="notice">
      <span className="local-dot" />
      {activePage === "actions" ? "Actions & shortcuts" : sourceBinding?.writable ? sourceBinding.label : sourceBinding ? "Source projection" : !snapshot && parents.length ? "Read-only child Design" : "Independent document"}
      <span className="notice-message" role="status">{activePage === "actions"
        ? `Shared preference file · ${preferenceStatus === "loading" ? "loading…" : preferenceStatus === "saving" ? "saving…" : preferenceStatus === "saved" ? "saved" : "save failed"}`
        : sourceConflict ? "Review the save conflict below before saving." : layoutProgress || readableMessage}</span>
      {readableMessage !== message && <details><summary>Technical details</summary><pre>{message}</pre><button type="button" onClick={() => void navigator.clipboard.writeText(message)}>Copy details</button></details>}
      {activePage === "canvas" && canEditCircuit && !sourceConflict && connectionAdvice?.documentId === document?.document_id
        && connectionAdvice?.message === message && <button type="button" onClick={() => {
          setEndpointA(connectionAdvice.from); setEndpointB(connectionAdvice.to); setExistingNetId(undefined);
          setNetName(""); setSliceLsb(0); setSliceLsbB(0); setSliceWidth(0); setConnectionError("");
          setConnectionBitsOpen(true); setConnectionAdvice(undefined); setDialog("connect");
        }}>Connect ports</button>}
      {!systemVerilog && !lease && remoteLease && !leaseLost && !draftRef.current && <button disabled={recovering} onClick={confirmTakeover} type="button">{recovering ? "Recovering…" : "Take over editing"}</button>}
      {sourceBinding && !systemVerilog && !lease && !draftRef.current && !svDirty && sourceEditAccess?.mode === "edit" && source?.releaseAccess && (
        <button disabled={sourceAccessBusy} onClick={() => void releaseSpecAccess()} type="button">Release editing</button>
      )}
      {sourceBinding && !systemVerilog && !lease && !remoteLease && !draftRef.current && !svDirty && sourceEditAccess?.mode === "read_only" && source?.takeoverAccess && (
        <button disabled={sourceAccessBusy} onClick={confirmSpecTakeover} type="button">
          {sourceEditAccess.holder?.context_fence ? "Take over editing" : "Acquire editing"}
        </button>
      )}
      {leaseLost && <span className="source-recovery">
        <button onClick={() => { if (document) void downloadCircuitDocument(document); }} type="button">Download Draft JSON</button>
        <button onClick={() => void cancel()} type="button">Discard preserved draft</button>
      </span>}
    </div>
    {(saveError || sourceConflict) && <div className="save-error" role="alert">
      <strong>{sourceConflict ? "The Spec changed. Your draft is safe." : draftRef.current ? "Save failed. Your draft is still open." : "The saved Circuit could not be downloaded."}</strong>
      {recoveryCollapsed && sourceConflict ? <button type="button" onClick={() => setRecoveryCollapsed(false)}>Review save conflict</button> : <>
        <p>{saveError}</p>
        {!!fsmIssues.length && <ul className="fsm-issues">{fsmIssues.map((issue, index) => <li key={index}>
          <button type="button" onClick={() => focusFsmIssue(issue.path)}>{issue.message}</button>
        </li>)}</ul>}
        {draftRef.current && !fsmIssues.length && <p>Save or cancel the draft before exporting the saved Circuit.</p>}
        {sourceConflict && <div className="recovery-actions">
          <button type="button" onClick={() => { setRecoveryCollapsed(true); canvasRef.current?.centerSelection(); }}>Keep editing draft</button>
          <button type="button" onClick={() => { if (document) void downloadCircuitDocument(document); }}>Download draft</button>
          <button type="button" disabled={sourceBusy} onClick={() => setConfirmation({
            title: "Open the latest Spec?", message: "This discards your unsaved draft and opens the latest Spec. Download the draft first if you need to keep it.", confirmLabel: "Discard draft and open latest",
            onConfirm: () => { setConfirmation(undefined); void reopenLatestSource(); },
          })}>Open latest Spec</button>
        </div>}
        {!draftRef.current && document && <button type="button" onClick={() => { void downloadCircuitDocument(document).then(() => setSaveError("")).catch(reason => setSaveError(String(reason))); }}>Retry download</button>}
      </>}
    </div>}
    {navigationAlert && <div className="save-error" role="alert">
      <strong>Parent navigation warning</strong>
      <p>{navigationAlert}</p>
      <button type="button" onClick={() => setNavigationAlert("")}>Dismiss</button>
    </div>}
    </div>
    {activePage === "actions" ? <ActionSettingsPage
      onClose={() => setActivePage("canvas")}
      onPreferencesChange={setPreferences}
      preferences={preferences}
      preferenceStatus={preferenceStatus}
    /> : <section className={`workspace${systemVerilog ? " workspace--systemverilog-open" : inspectorOpen ? " workspace--inspector-open" : ""}`}>
      <div className="stage">
        <div className="stage-tools">
        <div className="canvas-actions" aria-label="Circuit view controls">
          {!systemVerilog && parentRefreshNeeded && snapshot && <CircuitActionButton unavailable={sourceBusy ? "Wait for the current action to finish." : undefined} onClick={() => {
            setSourceBusy(true);
            void refreshSystemVerilogParent(snapshot.document.document_id)
              .catch(reason => setMessage(String(reason)))
              .finally(() => setSourceBusy(false));
          }}>Open latest source</CircuitActionButton>}
          {parents.length > 0 && <CircuitActionButton unavailable={sourceBusy || editingBusy || recovering ? "Wait for the current action to finish." : undefined}
            onClick={() => void returnToParent()}>Back to parent</CircuitActionButton>}
          {interfaceComponent && <>
            <CircuitActionButton unavailable={canEditInterface ? undefined : interfaceComponent.editable ? editUnavailable : "Unlock the Component definition to edit its ports."}
              onClick={event => openAddPort(event.currentTarget)}>Add port</CircuitActionButton>
            <CircuitActionButton unavailable={canChangeInterface ? undefined : editUnavailable}
              onClick={() => setComponentDefinitionLocked(interfaceComponent.id, interfaceComponent.editable)}>
              {interfaceComponent.editable ? "Lock Component definition" : "Unlock Component definition"}
            </CircuitActionButton>
          </>}
          {showComponentImplementationSection && <div className="canvas-actions__section canvas-actions__section--separated" role="group" aria-label="Component implementation">
            {canCreateInternalDesign && <CircuitActionButton unavailable={startDisabledReason ?? (draftRef.current?.dirty ? "Save or cancel the current changes first." : undefined)}
              onClick={() => void createInternalDesign(true)}>{sourceBusy ? "Preparing…" : "Add Circuit"}</CircuitActionButton>}
            {mayCreateFsm && !editingFsm && <CircuitActionButton
              unavailable={toolbarIssue("create-fsm", hasChanges ? "Save or cancel the current changes first." : editUnavailable)}
              onClick={() => executeCircuitAction({ commandId: "create-fsm", source: "toolbar" })}>Add FSM</CircuitActionButton>}
            {canOpenSystemVerilog && !systemVerilog && <CircuitActionButton
              unavailable={toolbarIssue("open-systemverilog", hasChanges ? "Save or cancel the current changes first." : editUnavailable)}
              onClick={() => executeCircuitAction({ commandId: "open-systemverilog", source: "toolbar" })}>{systemVerilogButtonLabel}</CircuitActionButton>}
          </div>}
          {editingFsm && document?.fsm && ([
            ["add-fsm-state", "Add state"], ["add-fsm-transition", "Add transition"],
            ["arrange-all", "Arrange"], ["fit-circuit", "Fit FSM"], ["toggle-inspector", "Panels"],
          ] as const).map(([commandId, label]) => <CircuitActionButton key={commandId}
            className={commandId === "add-fsm-state" ? "primary" : undefined}
            aria-expanded={commandId === "toggle-inspector" ? inspectorOpen : undefined}
            unavailable={toolbarIssue(commandId, commandId === "add-fsm-transition" && canEditFsm ? "Add a state first." : editUnavailable)}
            onClick={() => executeCircuitAction({ commandId, source: "toolbar" })}>{label}</CircuitActionButton>)}
          {!editingFsm && !systemVerilog && !sourceBinding?.interfacePreview && <>
            <CircuitActionButton unavailable={toolbarIssue("create-local-component")}
              onClick={() => executeCircuitAction({ commandId: "create-local-component", source: "toolbar" })}>Add new component</CircuitActionButton>
            <CircuitActionButton className="primary" unavailable={toolbarIssue("place-instance", canEditCircuit ? "Add a Component first." : editUnavailable)}
              onClick={() => executeCircuitAction({ commandId: "place-instance", source: "toolbar" })}>Place Instance</CircuitActionButton>
            <CircuitActionButton aria-label="Add port to Design" unavailable={canAddBoundaryPort ? undefined : addPortDisabledReason}
              onClick={event => openAddPort(event.currentTarget)}>Add port</CircuitActionButton>
            <CircuitActionButton unavailable={!canEditCircuit ? editUnavailable : terminals.length < 2 ? "Add at least two ports first." : undefined}
              onClick={() => executeCircuitAction({ commandId: "open-connect", source: "toolbar" })}>Connect ports</CircuitActionButton>
          </>}
          {editingFsm && document?.fsm && <CircuitActionButton aria-label="Add port to FSM" unavailable={canAddFsmPort ? undefined : editUnavailable}
            onClick={event => openAddPort(event.currentTarget)}>Add port</CircuitActionButton>}
          {!systemVerilog && <div className="canvas-actions__draft" role="group" aria-label="Draft controls">
            <CircuitActionButton unavailable={toolbarIssue("cancel-changes", !lease && !draftRef.current ? "There is no open draft." : editUnavailable)}
              onClick={() => executeCircuitAction({ commandId: "cancel-changes", source: "toolbar" })}>Cancel changes</CircuitActionButton>
            <CircuitActionButton
              className="primary"
              unavailable={!hasChanges ? "There are no changes to save." : toolbarIssue("save-document", sourceConflict ? "Review the save conflict first." : layoutProgress ? "Wait for layout to finish." : editUnavailable)}
              aria-describedby="save-destination"
              onClick={() => executeCircuitAction({ commandId: "save-document", source: "toolbar" })}
            >{savingRef.current ? "Saving…" : saveLabel}</CircuitActionButton>
            <span id="save-destination" className="sr-only">{sourceBinding ? "Save this draft to the linked Spec." : "Commit changes and download the circuit file."}</span>
          </div>}
          {!editingFsm && <><CircuitActionButton className="canvas-actions__view-start" unavailable={!layout ? "Wait for the circuit layout to finish." : undefined}
            onClick={() => executeCircuitAction({ commandId: "fit-circuit", source: "toolbar" })}>Fit circuit</CircuitActionButton>
          <CircuitActionButton unavailable={!canEditCircuit ? editUnavailable : !layout || layoutProgress ? "Wait for the circuit layout to finish." : undefined}
            onClick={() => executeCircuitAction({ commandId: "arrange-all", source: "toolbar" })}>Arrange</CircuitActionButton>
          {!systemVerilog && <button type="button" aria-label="Panels" aria-expanded={inspectorOpen} onClick={() => {
            if (inspectorOpen) closeSidebar();
            else setPreferences(current => ({ ...current, ui: { ...current.ui, inspector_open: true } }));
          }}>Panels</button>}</>}
        </div>
        {startDisabledReason && !lease && !systemVerilog && !parentRefreshNeeded && <p className="editing-guidance" id="editing-guidance">{startDisabledReason}</p>}
        {canCreateInternalDesign && !startDisabledReason && <p className="editing-guidance" id="editing-guidance">Create a private Design inside this Component. Use Save to Spec to keep it.</p>}

        </div>
        {canEditInterface && interfacePortEdit && interfaceComponent && document && (() => {
          const component = interfaceComponent;
          const port = interfacePortEdit.terminal;
          return <CircuitBoundaryPortDialog key={port?.id ?? "new"} defaultName="" initial={port} editableName
            anchor={portFormAnchor} host={portFormHost}
            identifierPattern={sourceIdentifierPattern} types={document.struct_types}
            onCancel={restore => closeAnchoredPortForm(() => setInterfacePortEdit(undefined), restore)} onCreate={(name, direction, width, binding) => {
              try {
                const label = cleanHumanName(name);
                if (!isSourceIdentifier(label)) return "Enter a valid port ID.";
                if (component.terminals.some(item => !item.member_of && item.id !== port?.id && item.label === label)) return "A port with this ID already exists.";
                const { struct_type: _type, struct_bindings: _bindings, struct_members: _members, ...base } = port ??
                  { id: uniqueSlug(label, component.terminals.map(item => item.id)), label, direction, width: 1, category: "port" as const };
                const updated: TerminalDefinition = { ...base, label, direction,
                  width: binding ? binding.struct_type : parseBoundaryPortWidth(width), ...binding,
                  ...(binding && port?.struct_members && binding.struct_type === port.struct_type ? { struct_members: port.struct_members } : {}) };
                const terminals = port ? component.terminals.map(item => item.id === port.id ? updated : item) : [...component.terminals, updated];
                return applyDraftOperations([{ operation_id: operationId("port"), type: "update_component",
                  component: { ...component, terminals }, cascade: false }], "Port change staged.");
              } catch (error) { return String(error); }
            }} />;
        })()}
        {editingFsm ? document?.fsm
          ? <FsmEditor ref={fsmCanvasRef} key={document.document_id} value={document.fsm} editable={canEditFsm} wheelBindings={wheelBindings}
              componentName={document.components[0]?.label ?? document.design.label} ports={fsmPorts}
              canAddPort={canAddFsmPort} onAddPort={openAddPort}
              panMouseButtons={panMouseButtons(actionBindings["pan-canvas"].mouse)}
              panActivationKeyCode={reactFlowKeyCode(actionBindings["pan-canvas"].keyboard)}
              onCanvasClick={event => { if (event.detail === 1 && emptyCanvasPointer(event)) runCanvasMouseShortcut("primary-click", event); }}
              onCanvasDoubleClick={event => { if (emptyCanvasPointer(event)) runCanvasMouseShortcut("primary-double-click", event); }}
              onCanvasAuxClick={event => { if (event.button === 1 && emptyCanvasPointer(event)) runCanvasMouseShortcut("middle-click", event); }}
              selection={fsmSelection} onSelect={setFsmSelection}
              onMove={(id: string, point: FsmPoint) => changeFsm(value => {
                if (value.graph.states[id]) value.points[id] = point;
              })}
              onConnect={addFsmTransition} onContextMenu={openCanvasContextMenu} />
          : <p className="editing-guidance">FSM removal is ready to save.</p>
          : <div
          className={`canvas-surface${placingCycleEdge ? " canvas-surface--placing-cycle-edge" : ""}`}
          onClick={(event) => {
            if (!placingCycleEdge && event.detail === 1 && emptyCanvasPointer(event)) runCanvasMouseShortcut("primary-click", event);
          }}
          onDoubleClick={(event) => {
            if (emptyCanvasPointer(event)) runCanvasMouseShortcut("primary-double-click", event);
          }}
          onAuxClick={(event) => {
            if (event.button === 1 && emptyCanvasPointer(event)) runCanvasMouseShortcut("middle-click", event);
          }}

        >
          {!layout && <div className="loading">Computing flattened canvas projection…</div>}
          {graph && layout && <CircuitDesignerCanvas
            ref={canvasRef}
            graph={graph}
            componentLabels={Object.fromEntries(document?.components.map(component => [component.id, component.label]) ?? [])}
            layout={layout.layout}
            boundaryGeometry={layout.boundary_geometry}
            containerGeometry={layout.container_geometry}
            container={containerPresentation}
            onAddBoundaryPort={openAddPort}
            onOpenAssistant={assistantTool ? () => runTool(assistantTool.id) : undefined}
            assistantDisabled={!snapshot}
            assistantTooltip={assistantTooltip}
            canAddBoundaryPort={canAddBoundaryPort}
            addBoundaryPortDisabledReason={addPortDisabledReason}
            editable={canEditCircuit}
            selection={selection}
            onSelectionChange={setSelection}
            onOpenInstance={id => {
              if (!sourceBinding && (draftRef.current || currentLeaseRef.current)) openComponent(id);
              else executeCircuitAction({ commandId: "open-child-design", source: "mouse-binding", target: { kind: "node", nodeId: id } });
            }}
            onNodeGeometryChanges={moveNodes}
            onTogglePinInstance={(nodeId) => togglePinInstances([nodeId])}
            onReorderTerminal={reorderTerminal}
            movingPort={canEditCircuit ? movingPort : undefined}
            onFinishPortMove={() => setMovingPort(undefined)}
            onToggleStructPort={toggleStructPort}
            collapsedStructPorts={collapsedStructPorts}
            onConnectTerminals={(source, target) => { setCanvasConnectionError(""); connectOnCanvas(source, target); }}
            onConnectionRejected={reportConnectionRejection}
            canEditPort={id => {
              const terminal = previewPort(id);
              return terminal ? canEditInterface && !portRestriction(terminal) : Boolean(editablePort(id));
            }}
            onEditPort={(key, anchor) => {
              const preview = previewPort(key);
              if (preview && canEditInterface && !portRestriction(preview)) {
                setPortFormAnchor(anchor);
                setInterfacePortEdit({ terminal: preview });
                return;
              }
              const target = editablePort(key);
              if (!document || !target) return;
              if (target.terminal.struct_type && key.startsWith("boundary:")) {
                setPortFormAnchor(anchor);
                setEditingBoundaryStruct(target.terminal.id);
                return;
              }
              const [parentId, terminalId] = key.split(":");
              setSelection([parentId === "boundary" ? { kind: "boundary", id: terminalId } : { kind: "node", id: parentId }]);
              setPortEditor({ key, anchor, documentId: document.document_id });
            }}
            onNetRouteChange={saveRoute}
            onContextMenuRequest={openCanvasContextMenu}
            fitViewOnInit={false}
            showInlineViewportControls={false}
            viewportPanMouseButtons={panMouseButtons(actionBindings["pan-canvas"].mouse)}
            viewportPanActivationKeyCode={reactFlowKeyCode(actionBindings["pan-canvas"].keyboard)}
            wheelBindings={wheelBindings}
            useDefaultEscapeBinding={false}
            timing={timing}
            timingAnalysis={timingAnalysis}
            onInspectTimingNet={netId => {
              setFocusedTimingNet(netId);
              setSelection([{ kind: "net", id: netId }]);
              setActivePanel("timing");
              setPreferences(current => ({ ...current, ui: { ...current.ui, inspector_open: true } }));
            }}
            showTimingOverlay={timingOverlayVisible}
            onCycleEdgeChange={updateCycleEdge}
            onCanvasPointClick={(point) => {
              if (!placingCycleEdge) return;
              if (addCycleEdgeAt(point.x)) setPlacingCycleEdge(false);
            }}
            viewport={viewport}
            onViewportChange={setViewport}
          />}
          {portEditor && editedPort && <CircuitPortEditor key={portEditor.key} anchor={portEditor.anchor}
            terminal={editedPort.terminal} componentName={editedPort.component?.label}
            onApply={fields => applyPortEdit(portEditor.key, fields)} onClose={closePortEditor} />}
          {wireRange && document && canEditCircuit && <CircuitWireRangePopover key={`${wireRange.from}:${wireRange.to}`}
            request={wireRange} document={document} ports={terminals} onClose={closeWireRange}
            onApply={offset => createNet(wireRange.from, wireRange.to, "", 0, wireRange.width, offset)} />}
          {splitPort && splitTarget && document && canEditCircuit && <CircuitSplitPortPopover key={splitPort.key}
            document={document} portKey={splitPort.key} width={splitTarget.width} anchor={splitPort.anchor}
            typeId={uniqueSlug(`${splitTarget.port.label.replace(/[^A-Za-z0-9_]/g, "_")}_t`, Object.keys(document.struct_types ?? {}))}
            sourceBound={Boolean(sourceBinding)}
            conversionIssue={!splitPort.key.startsWith("boundary:") || !boundaryPortsAvailable || splitTarget.port.direction === "inout"
              ? "Structured conversion is available for editable input or output Design boundary ports."
              : authoredInterfacePorts.find(port => port.name === splitTarget.port.label)?.structured_conversion_restriction}
            onClose={restoreFocus => {
              setSplitPort(undefined);
              if (restoreFocus && splitPort.anchor.isConnected) requestAnimationFrame(() => splitPort.anchor.focus({ preventScroll: true }));
            }} onApply={operation => applyDraftOperations([{ ...operation, operation_id: operationId("split_port") }],
              operation.type === "convert_boundary_port" ? "Converted port to a packed struct." : "Saved named wire ranges in the draft.")} />}
          {canvasConnectionError && dialog !== "connect" && <div className="circuit-connection-error">
            <div role="alert"><strong>Cannot connect ports</strong><p>{canvasConnectionError}</p></div>
            <button type="button" aria-label="Dismiss connection error" onClick={() => setCanvasConnectionError("")}>×</button>
          </div>}
          {layout && <details className="layout-time"><summary>Layout diagnostics</summary>Grid router · {layout.elapsed_ms} ms</details>}
        </div>}
      </div>
      {systemVerilog && snapshot ? <CircuitSystemVerilogPanel state={systemVerilog} busy={sourceBusy}
        matchesSaveShortcut={event => keyboardEventMatches(event, actionBindings["save-document"].keyboard)}
        parentRefreshNeeded={parentRefreshNeeded}
        colorScheme={theme.color_scheme}
        component={document?.components.find(item => item.id === systemVerilog.target.component_id)
          ?? (systemVerilog.instanceId
            ? document?.components.find(item => item.id === document.design.instances.find(inst => inst.id === systemVerilog.instanceId)?.component_id)
            : undefined)}
        structTypes={document?.struct_types}
        onWidthChange={setSvPanelWidth}
        onVerify={source?.verifyComponent
          ? () => source.verifyComponent!(snapshot.document.document_id, systemVerilog.target.component_id)
          : undefined}
        onChange={content => {
          if (systemVerilog.edit) setSystemVerilog(current => current && { ...current, content });
          else void beginSystemVerilog({ ...systemVerilog, content }, snapshot.document.document_id);
        }}
        onSave={() => void saveSystemVerilog()}
        onCancel={() => void cancelSystemVerilog()}
        onClose={() => leaveSystemVerilog(() => {
          const targetId = systemVerilog.instanceId;
          if (targetId) {
            requestAnimationFrame(() => appRef.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(targetId)}"]`)?.focus({ preventScroll: true }));
          }
        })}
        onInterface={!systemVerilog.selfBound && systemVerilog.instanceId
          ? () => leaveSystemVerilog(() => void openSavedComponent(snapshot.document, systemVerilog.instanceId!, false, "interface"))
          : undefined}
        onRefresh={openLatestSystemVerilog}
      /> : editingFsm ? document?.fsm && document.fsm_interface && <CircuitSidebar open={inspectorOpen}
        active={activePanel === "settings" ? "settings" : "inspector"} onSelect={setActivePanel} onClose={closeSidebar}
        inspector={<FsmInspector value={document.fsm} interfaceInfo={document.fsm_interface}
          editable={canEditFsm} onChange={saveFsmDraft} selection={fsmSelection} onSelect={setFsmSelection} />}
        settings={<FsmSettings value={document.fsm} interfaceInfo={document.fsm_interface} editable={canEditFsm}
          onAddPort={openAddPort}
          onChange={saveFsmDraft} />}
      /> : <CircuitSidebar open={inspectorOpen} active={activePanel} onSelect={setActivePanel} onClose={closeSidebar}
        inspector={<section className="inspector" aria-label="Inspector">
        {selection.length === 0 && <div className="empty-inspector"><span>⌁</span><p>Select an instance, boundary terminal, or net to inspect its properties.</p></div>}
        {selection.length > 1 && <div className="multi-inspector"><span className="kind">selection</span><h2>{selection.length} items selected</h2><p>{selection.filter((item) => item.kind === "node").length} instances · {selection.filter((item) => item.kind === "boundary").length} boundary terminals · {selection.filter((item) => item.kind === "net").length} nets</p></div>}
        {selectedInstance && document && <><span className="kind">instance</span><h2>{selectedInstance.label}</h2>
          <label>Instance name<input pattern={sourceIdentifierPattern} value={selectedInstance.label} onChange={(event) => {
            const label = event.target.value || selectedInstance.id;
            if (!isSourceIdentifier(label)) {
              setMessage(sourceBinding?.identifierHint ?? "Use a source-compatible instance name.");
              return;
            }
            mutate({ operation_id: operationId("label"), type: "update_instance", instance: { ...selectedInstance, label } }, "Instance name updated.");
          }} disabled={!canEditCircuit} /></label>
          <p className="draw-hint">Component: {document.components.find(component => component.id === selectedInstance.component_id)?.label}</p>
          {(() => {
            const instGeo = effectiveLayoutNodeGeometry[selectedInstance.id];
            const isPinned = instGeo?.pinned === true;
            const instTerminals = (graph?.terminals ?? []).filter(t => t.node_id === selectedInstance.id && !(t.member_of && collapsedStructPorts.has(t.member_of)));
            const placements = layout?.layout.terminal_placements ?? document.layout.terminal_placements;
            const sideCounts: Record<TerminalPlacement["side"], number> = { NORTH: 0, EAST: 0, SOUTH: 0, WEST: 0 };
            for (const t of instTerminals) sideCounts[placements[t.id]?.side ?? "SOUTH"] += 1;
            const collapsedSides = instGeo ? (["WEST", "EAST", "NORTH", "SOUTH"] as const).filter(s => isSideCollapsed(instGeo, s, sideCounts[s])) : [];
            const sideName = (s: TerminalPlacement["side"]) => s === "WEST" ? "Left" : s === "EAST" ? "Right" : s === "NORTH" ? "Top" : "Bottom";
            return <>
              <div className="inspector-pin-row">
                <button type="button" disabled={!canEditCircuit} onClick={() => togglePinInstances([selectedInstance.id])}>
                  {isPinned ? "Unpin Instance" : "Pin Instance"}
                </button>
                <small className="draw-hint">{isPinned ? "Location and size locked during Arrange and rerouting." : "Unpinned — Arrange can reposition."}</small>
              </div>
              {instGeo && <>
                <div className="inspector-size-row">
                  <label>Width
                    <input type="number" min={MIN_INSTANCE_WIDTH} step={document.layout.grid_size || 20}
                      disabled={!canEditCircuit || isPinned}
                      value={Math.round(instGeo.width)}
                      onChange={(event) => {
                        const val = Number(event.target.value);
                        if (!Number.isFinite(val) || val < MIN_INSTANCE_WIDTH) return;
                        mutate({ operation_id: operationId("resize"), type: "set_instance_geometry", instance_id: selectedInstance.id, geometry: { ...instGeo, width: val } }, "Instance width updated.");
                      }} />
                  </label>
                  <label>Height
                    <input type="number" min={MIN_INSTANCE_HEIGHT} step={document.layout.grid_size || 20}
                      disabled={!canEditCircuit || isPinned}
                      value={Math.round(instGeo.height)}
                      onChange={(event) => {
                        const val = Number(event.target.value);
                        if (!Number.isFinite(val) || val < MIN_INSTANCE_HEIGHT) return;
                        mutate({ operation_id: operationId("resize"), type: "set_instance_geometry", instance_id: selectedInstance.id, geometry: { ...instGeo, height: val } }, "Instance height updated.");
                      }} />
                  </label>
                </div>
                <button type="button" disabled={!canEditCircuit || isPinned} onClick={() => fitSizeToPorts(selectedInstance.id)}>
                  Fit size to ports
                </button>
                {collapsedSides.length > 0 && (
                  <p className="draw-hint">{collapsedSides.map(s => `${sideName(s)}: ${sideCounts[s]} ports collapsed`).join(" · ")} — enlarge Instance to expand.</p>
                )}
              </>}
            </>;
          })()}
          <CatalogProvenance
            component={document.components.find(component => component.id === selectedInstance.component_id)}
            mode="inspector"
          />
          <button type="button" onClick={() => { setCatalogComponentId(selectedInstance.component_id); setDialog("catalog"); }}>Component details</button>
          <p className="draw-hint">The instance name applies to this placement. The Component interface applies to every instance.</p>
          <details><summary>Technical details</summary><pre>{JSON.stringify(selectedInstance, null, 2)}</pre></details>
        </>}
        {selectedBoundary && <><span className="kind">Design port</span><h2>{selectedBoundary.label}</h2>
          {selectedBoundary.struct_type ? <>
            <p>{selectedBoundary.struct_type}</p>
            <dl>{Object.entries(selectedBoundary.struct_bindings ?? {}).map(([id, value]) => <div key={id}><dt>{id}</dt><dd>{value}</dd></div>)}</dl>
            <ol>{selectedBoundary.struct_members?.map(member => <li key={member.name}>{member.name}
              {member.left !== null && ` [${member.left}:${member.right}]`}</li>)}</ol>
            <button type="button" disabled={!canEditCircuit} onClick={event => {
              setPortFormAnchor(canvasPortAnchor(`boundary:${selectedBoundary.id}`) ?? event.currentTarget);
              setEditingBoundaryStruct(selectedBoundary.id);
            }}>Edit structured port</button>
          </> : !selectedBoundary.member_of ? <>
          <CircuitPortEditorForm key={JSON.stringify(selectedBoundary)} terminal={selectedBoundary}
            disabled={!editablePort(`boundary:${selectedBoundary.id}`)}
            onApply={fields => applyPortEdit(`boundary:${selectedBoundary.id}`, fields)} />
          </> : null}
          <details><summary>Technical details</summary><pre>{JSON.stringify(selectedBoundary, null, 2)}</pre></details>
        </>}
        {selectedNet && <><span className="kind">net</span><h2>{selectedNet.label || "Net"}</h2>
          <p className="draw-hint">{selectedRouteLocked ? "Route locked. Use Route → Unlock Selected Route before editing." : "Drag highlighted segments or handles to edit this route."}</p>
          <p className="draw-hint">{selectedNet.endpoints.map((endpoint) => document ? circuitEndpointLabel(document, endpoint) : "Port").join("\n")}</p>
          <details><summary>Technical details</summary><pre>{JSON.stringify(selectedNet, null, 2)}</pre></details>
        </>}
        {selectedCycleEdge && <><span className="kind">cycle edge</span><h2>{selectedCycleEdge.label ?? `Cycle edge ${timing.cycle_edges.findIndex((edge) => edge.id === selectedCycleEdge.id) + 1}`}</h2><code>x = {selectedCycleEdge.x}</code>
          <p className="draw-hint">Every same-domain path crossing this marker gains one cycle.</p>
          <button disabled={!canEditCircuit} onClick={() => setDialog("cycle-edge")} type="button">Edit edge</button>
          <button disabled={!canEditCircuit} onClick={() => updateCycleEdge({ ...selectedCycleEdge, locked: !selectedCycleEdge.locked })} type="button">{selectedCycleEdge.locked ? "Unlock edge" : "Lock edge"}</button>
        </>}
      </section>}
        ports={document && <CircuitPortsPanel
          document={document}
          terminals={terminals}
          placements={layout?.layout.terminal_placements}
          editable={canEditCircuit}
          collapsedStructPorts={collapsedStructPorts}
          onSelect={terminal => {
            setSelection([terminal.node_id ? { kind: "node", id: terminal.node_id } : { kind: "boundary", id: terminal.id.slice(9) }]);
            requestAnimationFrame(() => canvasRef.current?.centerSelection());
          }}
          onConnect={id => {
            setEndpointA(id); setEndpointB(""); setSliceLsb(0); setSliceLsbB(0); setSliceWidth(0);
            setExistingNetId(undefined); setConnectionError(""); setDialog("connect");
          }}
          onSetSide={(terminalId, visualSide) => {
            const terminal = terminals.find(t => t.id === terminalId);
            if (!terminal) return;
            const placementSide = !terminal.node_id ? oppositeTerminalSide(visualSide) : visualSide;
            const parentTerminals = terminals.filter(t => terminal.node_id ? t.node_id === terminal.node_id : !t.node_id);
            const othersCount = parentTerminals.filter(t => t.id !== terminalId && (layout?.layout.terminal_placements[t.id]?.side === placementSide)).length;
            reorderTerminal(terminalId, placementSide, othersCount);
          }}
          onMoveOrder={(terminalId, delta) => {
            const terminal = terminals.find(t => t.id === terminalId);
            if (!terminal) return;
            moveTerminalInOrder({
              kind: "terminal",
              terminalId,
              parent: terminal.node_id ? { kind: "node", id: terminal.node_id } : { kind: "boundary", id: terminalId.slice(9) },
            }, delta);
          }}
          onToggleLock={(terminalId) => {
            const current = layout?.layout.terminal_placements[terminalId];
            if (!current) return;
            const nextLocked = !(document.layout.terminal_placements[terminalId]?.locked === true);
            mutate({
              operation_id: operationId("lock_port"),
              type: "set_terminal_placement",
              terminal_key: terminalId,
              placement: { ...current, locked: nextLocked },
            }, nextLocked ? `Locked placement for ${terminalId}.` : `Unlocked placement for ${terminalId}.`);
          }}
          onResetPlacement={(terminalId) => {
            mutate({
              operation_id: operationId("reset_port"),
              type: "set_terminal_placement",
              terminal_key: terminalId,
              placement: null,
            }, `Reset placement for ${terminalId}.`);
          }}
          onToggleStructPort={toggleStructPort}
        />}
        timing={document && <TimingPanel document={document} timing={timing} analysis={timingAnalysis} focusedNetId={focusedTimingNet} onSelect={netId => {
          setFocusedTimingNet(undefined);
          setSelection([{ kind: "net", id: netId }]); requestAnimationFrame(() => canvasRef.current?.centerSelection());
        }} />}
      />}
    </section>}
    {fsmTransitionDialog && document?.fsm && <FsmTransitionDialog states={document.fsm.graph.states}
      initialSource={fsmTransitionDialog.source} onClose={() => setFsmTransitionDialog(undefined)}
      onCreate={(source, target) => { if (addFsmTransition(source, target)) setFsmTransitionDialog(undefined); }} />}
    {busDialog && document && <CircuitBusDialog {...busDialog} document={document} ports={terminals}
      onClose={() => setBusDialog(undefined)} onApply={request => {
        try {
          const { operations } = planBusConnection(document, request, operationId("bus"));
          return applyDraftOperations([...connectionGeometry(document), ...operations], "Connected bus ranges.");
        } catch (error) { return connectionErrorMessage(document, error); }
      }} />}
    <CircuitDialogs
      dialog={dialog}
      document={document}
      endpointA={endpointA}
      endpointB={endpointB}
      netName={netName}
      onClose={() => { setDialog(undefined); setInstancePlacementPoint(undefined); setConnectionBitsOpen(false); }}
      onCreateComponent={addLocalComponent}
      editable={canEditCircuit}
      catalogComponentId={catalogComponentId}
      catalogAdapter={source?.catalog}
      catalogUiUrl={catalogUiUrl}
      canImportFromSpecCatalog={canImportCatalog}
      onOpenSpecCatalogImport={() => {
        const returnDialog = dialog === "place-instance" ? "place-instance" : "catalog";
        setDialog(undefined);
        setCatalogImportDialog({ returnDialog });
      }}
      onChangeComponentLock={canEditCircuit ? setComponentDefinitionLocked : undefined}
      canRenameComponent={id => !sourceBinding || !snapshot?.document.components.some(item => item.id === id)}
      onRenameComponent={canEditCircuit ? (id, name) => { const component = document?.components.find(item => item.id === id); if (component) mutate({ operation_id: operationId("rename_component"), type: "update_component", component: { ...component, label: name } }, "Component renamed."); } : undefined}
      onPlaceInstance={placeInstance}
      onCreateConnection={createConnectionFromDialog}
      onDecideProposal={(proposalId, decision) => void decideProposal(proposalId, decision)}
      onEndpointAChange={value => { setEndpointA(value); setConnectionError(""); } }
      onEndpointBChange={value => { setEndpointB(value); setConnectionError(""); } }
      onNetNameChange={value => { setNetName(value); setConnectionError(""); } }
      onSliceLsbChange={value => { setSliceLsb(value); setConnectionError(""); } }
      onSliceLsbBChange={value => { setSliceLsbB(value); setConnectionError(""); } }
      onSliceWidthChange={value => { setSliceWidth(value); setConnectionError(""); } }
      proposals={proposals}
      stagedProposalId={stagedProposalId}
      sliceLsb={sliceLsb}
      sliceLsbB={sliceLsbB}
      sliceWidth={sliceWidth}
      sourceDescription={sourceDescription}
      existingNetId={existingNetId}
      connectionError={connectionError}
      initialConnectionAdvanced={connectionBitsOpen}
      onExistingNetChange={(id) => {
        setExistingNetId(id);
        setConnectionError("");
        setSliceWidth(0); setSliceLsb(0); setSliceLsbB(0);
      }}
      terminals={terminals.map(terminal => ({ ...terminal, label: document ? circuitTerminalLabel(document, terminal.id) : "Port" }))}
      timing={timing}
      timingAnalysis={timingAnalysis}
      selectedCycleEdge={selectedCycleEdge}
      selectedTimingSubject={selectedTimingSubject}
      onSetClockDomain={setClockDomain}
      onRemoveClockDomain={removeClockDomain}
      onAssignClockDomain={assignClockDomain}
      onUpdateCycleEdge={updateCycleEdge}
    />
    {contextRequest && <CircuitContextMenu<CircuitCommandId>
      entries={contextEntries}
      isCommandEnabled={(commandId) => isCommandEnabled({
        commandId,
        source: "context-menu",
        target: contextRequest.target,
        clientPoint: contextRequest.clientPoint,
        circuitPoint: contextRequest.flowPoint,
      })}
      onCommand={(commandId) => { executeCircuitAction({
        commandId,
        source: "context-menu",
        target: contextRequest.target,
        clientPoint: contextRequest.clientPoint,
        circuitPoint: contextRequest.flowPoint,
      }); }}
      onDismiss={closeContextMenu}
      point={contextRequest.clientPoint}
      portalContainer={appRef.current ?? undefined}
      shortcutFor={(commandId) => commandId in actionBindings
        && actionBindings[commandId as CircuitActionId].keyboard
        ? formatKeyboardShortcut(actionBindings[commandId as CircuitActionId].keyboard)
        : undefined}
    />}
    {portDialogOpen && <CircuitBoundaryPortDialog
      fsm={editingFsm}
      anchor={portFormAnchor} host={portFormHost}
      defaultName={uniqueSlug("port", editingFsm ? fsmPorts.map(port => port.id) : document?.design.boundary_terminals.flatMap(item => [item.id, item.label]) ?? [])}
      identifierPattern={sourceIdentifierPattern}
      types={sourceBinding && !editingFsm ? document?.struct_types : undefined}
      onCancel={restore => closeAnchoredPortForm(() => setPortDialogOpen(false), restore)}
      onCreate={editingFsm ? addFsmPort : addBoundaryPort}
    />}
    {svChoice && <CircuitSvDispositionDialog targetLabel={svChoice.targetLabel} onCancel={() => setSvChoice(undefined)} onSave={(choice) => void save(choice, svChoice.openInstanceName, svChoice.returnToParent)} />}
    {returnConfirm && <CircuitReturnToParentDialog
      canSave={returnConfirm.canSave}
      onCancel={() => setReturnConfirm(undefined)}
      onDiscard={() => { setReturnConfirm(undefined); void releaseDraftAndNavigateToParent(); }}
      onSave={() => { setReturnConfirm(undefined); void save(undefined, undefined, true); }}
    />}
    {catalogImportDialog && snapshot && source?.catalog && (
      <SourceCatalogImportDialog
        documentId={snapshot.document.document_id}
        catalogAdapter={source.catalog}
        importBlockedReason={catalogImportBlockedReason}
        onClose={() => {
          const next = catalogImportDialog.returnDialog;
          setCatalogImportDialog(null);
          setDialog(next);
        }}
        onCommitImport={async (requestId, payload) => {
          const activeSnapshot = currentSnapshotRef.current;
          if (!activeSnapshot || !source?.catalog) {
            return {
              accepted: false,
              revision: "",
              diagnostics: [{ severity: "error", code: "catalog_unavailable", message: "Spec Catalog bridge is unavailable." }],
            };
          }
          if (draftRef.current?.dirty || sourceBinding?.pendingInternalDesign || sourceSaveRef.current || sourceConflict || leaseLost) {
            return {
              accepted: false,
              revision: sourceBinding?.revision ?? "",
              diagnostics: [{ severity: "error", code: "lock_conflict", message: "Save to Spec or Cancel your unsaved draft before importing from Spec Catalog." }],
            };
          }
          const restoreEditing = Boolean(currentLeaseRef.current || draftRef.current);
          transitioningRef.current = true;
          setSourceBusy(true);
          try {
            if (restoreEditing) {
              await cancel(true);
              if (currentLeaseRef.current || draftRef.current) {
                return {
                  accepted: false,
                  revision: sourceBinding?.revision ?? "",
                  diagnostics: [{ severity: "error", code: "lock_conflict", message: "Could not release the active edit session before importing." }],
                };
              }
            }
            const result = await source.catalog.importPackage(activeSnapshot.document.document_id, requestId, payload);
            if (!result.accepted || !result.snapshot) {
              return result;
            }
            currentSnapshotRef.current = result.snapshot;
            setSnapshot(result.snapshot);
            setDocument(result.snapshot.document);
            if (result.state) setSourceBinding(result.state);
            setSelection([]);
            setLayout(undefined);
            if (restoreEditing || catalogImportDialog.returnDialog === "place-instance") {
              try {
                const nextLease = await backend.acquireLease(result.snapshot.document.document_id, clientId);
                draftRef.current = new CircuitDraft(result.snapshot.document, result.snapshot.revision);
                setLease(nextLease);
                currentLeaseRef.current = nextLease;
                setRemoteLease(nextLease);
                setLeaseLost(false);
              } catch { /* Imported cleanly even if re-acquiring the edit lease fails. */ }
            }
            setCatalogComponentId(result.importedComponentId ?? undefined);
            const returnDialog = catalogImportDialog.returnDialog;
            setCatalogImportDialog(null);
            setDialog(returnDialog);
            setMessage(result.reused
              ? "Reused the unchanged catalog Component in Spec."
              : "Imported Component into Spec and refreshed Circuit palette.");
            return result;
          } finally {
            transitioningRef.current = false;
            setSourceBusy(false);
          }
        }}
      />
    )}
    {implementationChoice && <CircuitImplementationDialog componentName={implementationChoice.target.component_name}
      onChoose={chooseImplementation} onCancel={() => setImplementationChoice(undefined)} />}
    {replaceWithSvConfirm && snapshot && <CircuitReplaceWithSvDialog
      componentName={replaceWithSvConfirm.target.component_name}
      existingKind={replaceWithSvConfirm.existingKind}
      onCancel={() => setReplaceWithSvConfirm(undefined)}
      onConfirm={() => {
        const pending = replaceWithSvConfirm;
        setReplaceWithSvConfirm(undefined);
        const state: SystemVerilogPanelState = {
          target: pending.target,
          instanceId: pending.instanceId,
          selfBound: pending.selfBound,
          pendingReplaceExisting: pending.existingKind,
          content: "",
        };
        setSystemVerilog(state);
        void beginSystemVerilog(state, snapshot.document.document_id);
      }}
    />}
    {editingBoundaryStruct && document && <CircuitBoundaryPortDialog
      defaultName=""
      anchor={portFormAnchor} host={portFormHost}
      types={document.struct_types}
      initial={document.design.boundary_terminals.find(item => item.id === editingBoundaryStruct)}
      onCancel={restore => closeAnchoredPortForm(() => setEditingBoundaryStruct(undefined), restore)}
      onCreate={(_name, direction, _width, binding) => {
        const value = document.design.boundary_terminals.find(item => item.id === editingBoundaryStruct);
        if (!value || !binding) return "Select a structured boundary port.";
        const updated = { ...value, ...binding, direction };
        if (!mutate({ operation_id: operationId("boundary"), type: "update_boundary_terminal",
          terminal: updated, cascade: false }, `Updated boundary port ${value.label}.`)) return "The port could not be updated.";
        return undefined;
      }}
    />}
    {confirmation && <CircuitConfirmationDialog
      confirmLabel={confirmation.confirmLabel}
      destructive={confirmation.destructive}
      message={confirmation.message}
      onCancel={() => { confirmation.onCancel?.(); setConfirmation(undefined); }}
      onConfirm={confirmation.onConfirm}
      title={confirmation.title}
    />}
  </main>;
}
