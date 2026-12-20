/** Spec Editor host: coherent Spec service views, drafts, menus and service launches.
 * The visible document and a permanently bound Assistant package are distinct.
 * Spec service events invalidate projections; request ordering prevents a late response
 * for an older selection/revision from replacing the current view. */
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";

import {
  A2UIDocumentSurface,
  OptionsMenu,
  SPEC_OPEN_CIRCUIT_EVENT,
  type SpecDocumentCommandController,
  type SpecDocumentEditController,
  type SpecOpenCircuitEventDetail,
  type SpecSourceLocation,
} from "@spec2gds/document-a2ui-react";
import {
  SpecEditorHttpError,
  SpecEditorHttpClient,
  formatSpecEditCountdown,
  formatSpecEditParticipants,
  type A2UIDocumentBatch,
  type ActivityState,
  type ComponentInstanceInput,
  type ComponentPortInput,
  type ComponentPortUpdateInput,
  type DocumentSnapshot,
  type DocumentView,
  type EditorTransactionOperation,
  type EntityMetadataInput,
  type EntityAction,
  type EntityActivity,
  type EntityRef,
  type NarrativeBlock,
  type SourceChangeEvent,
  type SpecEditAccess,
  type SpecEditHolder,
} from "@spec2gds/document-core";

import { publicFilenameStem } from "@spec2gds/circuit-core";

import { UtilitySidebar, type UtilityTab } from "./UtilitySidebar";
import { NotificationToast } from "./NotificationToast";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { collectFindings } from "./diagnostics";
import { CatalogDialog } from "./CatalogDialog";
import { InstanceImplementationDialog } from "./InstanceImplementationDialog";
import EditorMenuBar, { PathDialog, type EditorView } from "./EditorMenuBar";
import { acceptsView, draftRevisions, saveBaseRevision } from "./revision-guards";
import { browserRandomUuid } from "@spec2gds/circuit-app-react";
import { BrowserLogger } from "@spec2gds/observability/browser";
import {
  applySpecEditorTheme,
  loadSpecEditorPreferences,
  saveSpecEditorPreferences,
  type SpecEditorThemeId,
} from "./preferences";

function text(value: unknown, fallback = "—"): string {
  if (typeof value === "string") return value || fallback;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export default function App() {
  const client = useMemo(
    () => new SpecEditorHttpClient(import.meta.env.DEV ? "/api" : ""),
    [],
  );
  const [path, setPath] = useState("");
  const [copyDialog, setCopyDialog] = useState(false);
  const [copiedLink, setCopiedLink] = useState("");
  const [takeoverDialog, setTakeoverDialog] = useState<SpecEditHolder | null>(null);
  const [accessBusy, setAccessBusy] = useState(false);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [editAccess, setEditAccess] = useState<SpecEditAccess>(client.editAccess);
  const canEdit = editAccess.mode === "edit";
  const persistAccess = useCallback((key: string, access: typeof client.editAccess) => {
    client.setEditAccess(access);
    setEditAccess(access);
    window.sessionStorage.setItem("spec2gds.spec.selection", JSON.stringify({ key, access }));
    const url = new URL(window.location.href);
    url.searchParams.set("owner_document_key", key);
    url.searchParams.delete("edit_context_id");
    window.history.replaceState({}, "", url);
  }, [client]);
  const updateAccessHolder = useCallback((key: string, holder: SpecEditHolder | null | undefined) => {
    if (activeKey.current !== key) return;
    const current = client.editAccess;
    const next: SpecEditAccess = {
      ...current,
      holder: holder ?? null,
      other_participants: current.mode === "edit" && holder
        ? Math.max(0, holder.participants.length - 1)
        : 0,
    };
    client.setEditAccess(next);
    setEditAccess(next);
    window.sessionStorage.setItem("spec2gds.spec.selection", JSON.stringify({ key, access: next }));
  }, [client]);
  const [catalogDocument, setCatalogDocument] = useState<{ key: string; revision: string } | null>(null);
  const [replacementTarget, setReplacementTarget] = useState<{ key: string; design: EntityRef; instanceName: string } | null>(null);
  const [snapshot, setSnapshot] = useState<DocumentSnapshot | null>(null);
  const [reportSnapshot, setReportSnapshot] = useState<DocumentSnapshot | null>(null);
  const [sourceLocation, setSourceLocation] = useState<SpecSourceLocation | null>(null);
  const [selectedReport, setSelectedReport] = useState<EntityRef | null>(null);
  const replaceSnapshot = useCallback((value: DocumentSnapshot) => { setSnapshot(value); setReportSnapshot(value); }, []);
  const executionStates = useRef(new Map<string, string>());
  const previousBinding = useRef<string | null>(null);
  const [batch, setBatch] = useState<A2UIDocumentBatch | null>(null);
  const [activity, setActivity] = useState<ActivityState>({
    executions: [],
    artifacts: [],
    proposals: [],
    assistant_changes: [],
  });
  const [view, setView] = useState<EditorView>(() => new URLSearchParams(window.location.search).get("view") === "activity" ? "activity" : "document");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const notificationId = useRef(0);
  const [notification, setNotification] = useState<{ id: number; message: string; details?: UtilityTab; target?: EntityRef } | null>(null);
  const setNotice = useCallback((update: SetStateAction<string>, details?: UtilityTab, target?: EntityRef) => {
    const id = ++notificationId.current;
    setNotification(current => {
      const message = typeof update === "function" ? update(current?.message ?? "") : update;
      return message ? { id, message, details, target } : null;
    });
  }, []);
  const closePanel = useCallback((restoreFocus = true) => {
    setView("document");
    if (restoreFocus) requestAnimationFrame(() => document.getElementById(`editor-${view}-trigger`)?.focus());
  }, [view]);
  useEffect(() => {
    const key = snapshot?.owner_document_key ?? null;
    if (previousBinding.current && previousBinding.current !== key) {
      setView("document"); setSelectedReport(null); setSourceLocation(null); setNotice("");
      executionStates.current.clear();
    }
    previousBinding.current = key;
  }, [snapshot?.owner_document_key, setNotice]);
  const commandPending = useRef(false);
  const assistantPending = useRef(false);
  const [launchingCircuit, setLaunchingCircuit] = useState(false);
  const [launchingAssistant, setLaunchingAssistant] = useState(false);
  const [externalChange, setExternalChange] = useState<SourceChangeEvent | null>(null);
  const [inlineEditActive, setInlineEditActive] = useState(false);
  const documentEpoch = useRef(0);
  const activeKey = useRef<string | null>(null);
  const currentRevision = useRef("");
  const editing = useRef(false);
  const draftRevision = useRef<string | null>(null);
  const reviewedRevision = useRef<string | null>(null);
  const [reviewSource, setReviewSource] = useState<DocumentSnapshot | null>(null);
  const [approvalPolicy, setApprovalPolicy] = useState<"automatic" | "review">("review");
  const [syncState, setSyncState] = useState("Disconnected");
  const eventCursor = useRef(0);
  const [viewCursor, setViewCursor] = useState(0);
  const viewRequest = useRef(0);
  const [browserLogger, setBrowserLogger] = useState<BrowserLogger | null>(null);
  const [preferences, setPreferences] = useState(loadSpecEditorPreferences);
  const themeId = preferences.theme_id;

  useEffect(() => {
    applySpecEditorTheme(themeId);
  }, [themeId]);

  const selectTheme = useCallback((nextThemeId: SpecEditorThemeId) => {
    setPreferences((prev) => {
      const next = { ...prev, theme_id: nextThemeId };
      saveSpecEditorPreferences(next);
      return next;
    });
  }, []);

  const toggleTheme = useCallback(() => {
    setPreferences((prev) => {
      const nextThemeId = prev.theme_id === "obsidian" ? "clean" : "obsidian";
      const next = { ...prev, theme_id: nextThemeId };
      saveSpecEditorPreferences(next);
      return next;
    });
  }, []);

  const loadView = useCallback(async () => {
    const request = ++viewRequest.current;
    const epoch = documentEpoch.current;
    const key = activeKey.current;
    if (!key) return;
    let next: DocumentView;
    try { next = await client.getDocumentView(key); }
    catch (caught) {
      if (epoch !== documentEpoch.current || key !== activeKey.current) return;
      throw caught;
    }
    if (!acceptsView({ request, epoch, key }, {
      request: viewRequest.current, epoch: documentEpoch.current, key: activeKey.current,
    })) return;
    eventCursor.current = next.event_cursor;
    setViewCursor(next.event_cursor);
    setApprovalPolicy(next.approval_policy);
    setActivity(next.activity);
    setReportSnapshot(next.snapshot);
    for (const execution of next.activity.executions) {
      const id = text(execution.execution_id, "");
      const status = text(execution.status, "unknown");
      const previous = executionStates.current.get(id);
      if (previous && previous !== status) setNotice(`${text(execution.title, "Activity")} ${status}.`, "activity");
      executionStates.current.set(id, status);
    }
    if (next.snapshot.edit_access) persistAccess(key, next.snapshot.edit_access);
    if (editing.current) {
      if (next.source_revision_hash !== currentRevision.current) {
        setExternalChange({ sequence: next.event_cursor, owner_document_key: key,
          document_id: next.snapshot.document_id, source_revision_hash: next.source_revision_hash,
          origin: "external", affected_entities: [] });
        setSyncState("Saved updates pending · draft preserved");
      }
      return;
    }
    currentRevision.current = next.source_revision_hash;
    replaceSnapshot(next.snapshot);
    setBatch(next.a2ui);
    setExternalChange(null);
    setSyncState("Up to date");
  }, [client, persistAccess]);

  const initialDocumentKey = useRef(new URLSearchParams(window.location.search).get("owner_document_key"));
  useEffect(() => {
    let disposed = false;
    const instance = browserRandomUuid();
    let saved: { key: string; access: typeof client.editAccess } | null = null;
    try { saved = JSON.parse(window.sessionStorage.getItem("spec2gds.spec.selection") || "null"); } catch { /* A damaged selection must not stop the editor. */ }
    const key = initialDocumentKey.current || saved?.key;
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("spec2gds.spec.tabs");
    let duplicate = false;
    channel?.addEventListener("message", event => {
      const message = event.data;
      if (message.kind === "claim" && message.instance !== instance && message.participant && message.participant === client.editAccess.participant_id) {
        channel.postMessage({ kind: "occupied", instance: message.instance });
      }
      if (message.kind === "occupied" && message.instance === instance) duplicate = true;
    });
    channel?.postMessage({ kind: "claim", instance, participant: saved?.access.participant_id });
    const timer = window.setTimeout(() => {
      if (disposed || !key) return;
      initialDocumentKey.current = null;
      activeKey.current = key;
      client.bindDocument(key);
      const linkedContext = new URLSearchParams(window.location.search).get("edit_context_id");
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const mayResume = navigation?.type === "reload" || navigation?.type === "back_forward";
      // Each page load has its own participant. A late release from the old
      // page must not remove the participant that now holds the reloaded view.
      if (!duplicate && mayResume && saved?.key === key) client.setEditAccess({ ...saved.access, participant_id: undefined });
      else if (linkedContext) client.setEditAccess({ mode: "read_only", context_id: linkedContext });
      void client.editAccessAction("acquire").then(access => {
        if (disposed) return;
        persistAccess(key, access);
        return loadView();
      }).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
    }, 200);
    return () => { disposed = true; window.clearTimeout(timer); channel?.close(); };
  }, [client, loadView, persistAccess]);

  useEffect(() => {
    if (!snapshot || !editAccess.holder?.expires_at) return;
    setClockMs(Date.now());
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [snapshot?.owner_document_key, editAccess.holder?.expires_at]);

  useEffect(() => {
    if (!snapshot || editAccess.mode !== "edit") return;
    const key = snapshot.owner_document_key;
    const renew = () => void client.editAccessAction("renew").then(access => {
      if (activeKey.current === key) persistAccess(key, access);
    }).catch(caught => {
      if (activeKey.current !== key) return;
      if (caught instanceof SpecEditorHttpError && caught.status === 423) {
        const detail = record(caught.detail);
        persistAccess(key, { mode: "read_only", holder: (detail.holder as SpecEditHolder | null | undefined) ?? null });
        setError("Edit access expired. Your draft is preserved. Resume editing, take over editing, or create a copy.");
        return;
      }
      if ((client.editAccess.expires_at || 0) * 1000 <= Date.now()) {
        persistAccess(key, { mode: "read_only", holder: client.editAccess.holder ?? null });
        setError("Edit access expired. Your draft is preserved. Resume editing, take over editing, or create a copy.");
      }
    });
    const timer = window.setInterval(renew, 30_000);
    const resume = () => { if (document.visibilityState === "visible") renew(); };
    const release = () => client.releaseEditAccess();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", release);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", resume); window.removeEventListener("pagehide", release); };
  }, [client, snapshot?.owner_document_key, editAccess.mode, editAccess.context_id, persistAccess]);
  useEffect(() => { if (snapshot?.source_path) setPath(snapshot.source_path); }, [snapshot?.source_path]);

  const editingChanged = useCallback((value: boolean) => {
    editing.current = value;
    setInlineEditActive(value);
    const revisions = draftRevisions(value, currentRevision.current);
    draftRevision.current = revisions.draft;
    reviewedRevision.current = revisions.reviewed;
    if (!value) {
      setReviewSource(null);
      void loadView().catch(caught => setError(String(caught)));
    }
  }, [loadView]);

  const refreshActivity = useCallback(async () => {
    await loadView();
  }, [loadView]);

  useEffect(() => {
    void client.getServiceDirectory()
      .then((directory) => {
        setBrowserLogger(new BrowserLogger(`${import.meta.env.DEV ? "/api" : ""}/logs/events`, directory.logging));
      })
      .catch(() => undefined);
  }, [client]);

  useEffect(() => browserLogger?.captureGlobalErrors(), [browserLogger]);

  const openDocument = useCallback(async (nextPath: string) => {
    if (!nextPath) return false;
    if (editing.current) { setError("Save or cancel your draft before opening another Spec."); return false; }
    const epoch = ++documentEpoch.current;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const nextSnapshot = await client.openDocument(nextPath);
      if (epoch !== documentEpoch.current) return false;
      if (activeKey.current !== nextSnapshot.owner_document_key) client.releaseEditAccess();
      activeKey.current = nextSnapshot.owner_document_key;
      persistAccess(nextSnapshot.owner_document_key, nextSnapshot.edit_access || { mode: "read_only" });
      client.bindDocument(nextSnapshot.owner_document_key);
      await loadView();
      if (epoch !== documentEpoch.current) return false;
      setPath(nextSnapshot.source_path || nextPath);
      setNotice(nextSnapshot.open_notice ?? "");
      setView("document");
      setExternalChange(null);
      browserLogger?.event("documents", "opened", "Opened specification", "info", { path: nextPath, snapshot: nextSnapshot });
      return true;
    } catch (caught) {
      if (epoch === documentEpoch.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
        browserLogger?.event("documents", "open_failed", "Could not open specification", "error", { path: nextPath, error: String(caught) });
      }
      return false;
    } finally {
      if (epoch === documentEpoch.current) setLoading(false);
    }
  }, [browserLogger, client, loadView]);

  const closeDocument = useCallback(async () => {
    if (!snapshot || loading) return;
    if (editing.current) { setError("Save or cancel your draft before closing this Spec."); return; }
    setLoading(true); setError("");
    try {
      if (client.editAccess.mode === "edit") await client.editAccessAction("end-session");
      ++documentEpoch.current; ++viewRequest.current;
      activeKey.current = null; initialDocumentKey.current = null; client.bindDocument("");
      client.setEditAccess({ mode: "read_only" }); setEditAccess({ mode: "read_only" });
      window.sessionStorage.removeItem("spec2gds.spec.selection");
      const url = new URL(window.location.href);
      ["owner_document_key", "service_document_key", "edit_context_id", "view"].forEach(key => url.searchParams.delete(key));
      window.history.replaceState({}, "", url);
      setSnapshot(null); setReportSnapshot(null); setBatch(null); setPath("");
      setSelectedReport(null); setSourceLocation(null); setReviewSource(null); setExternalChange(null);
      setActivity({ executions: [], artifacts: [], proposals: [], assistant_changes: [] });
      setCatalogDocument(null); setCopyDialog(false); setCopiedLink(""); setNotice(""); setView("document");
      currentRevision.current = ""; eventCursor.current = 0; setViewCursor(0); setSyncState("Disconnected");
    } catch (caught) { setError(`Could not confirm closure. Retry Close Spec. ${caught instanceof Error ? caught.message : String(caught)}`); }
    finally { setLoading(false); }
  }, [client, snapshot, loading, setNotice]);

  useEffect(() => {
    if (!snapshot) return;
    const key = snapshot.owner_document_key;
    const epoch = documentEpoch.current;
    const events = new EventSource(client.activityEventsUrl());
    const updateExecution = (event: MessageEvent<string>) => {
      if (epoch !== documentEpoch.current || key !== activeKey.current) return;
      try {
        const execution = JSON.parse(event.data) as Record<string, unknown>;
        const executionId = text(execution.execution_id, "");
        if (!executionId) return;
        setActivity((current) => {
          const existing = current.executions.findIndex(
            (item) => text(record(item).execution_id, "") === executionId,
          );
          const executions = [...current.executions];
          if (existing >= 0) executions[existing] = execution;
          else executions.push(execution);
          return { ...current, executions };
        });
        const status = text(execution.status, "unknown");
        if (executionStates.current.get(executionId) !== status) {
          executionStates.current.set(executionId, status);
          setNotice(`${text(execution.title, "Activity")} ${status}.`, "activity");
        }
        if (["succeeded", "failed", "cancelled"].includes(status)) {
          void refreshActivity().catch(caught => {
            if (epoch === documentEpoch.current && key === activeKey.current) {
              setError(`The job finished, but its results could not refresh: ${caught instanceof Error ? caught.message : String(caught)}`);
            }
          });
        }
      } catch {
        // Reconnect recovery fetches the authoritative execution list.
      }
    };
    events.addEventListener("activity.execution.changed", updateExecution as EventListener);
    events.onerror = () => void refreshActivity().catch(() => {
      if (epoch === documentEpoch.current && key === activeKey.current) setSyncState("Disconnected · reconnecting");
    });
    return () => events.close();
  }, [client, refreshActivity, snapshot?.owner_document_key, documentEpoch.current]);

  const pendingCreation = useRef<{ path: string; title: string; requestId: string } | null>(null);
  const createDocument = useCallback(async (nextPath: string, title: string) => {
    if (!nextPath || !title.trim()) return false;
    if (editing.current) { setError("Save or cancel your draft before creating another specification."); return false; }
    const epoch = ++documentEpoch.current;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const name = title.trim();
      if (pendingCreation.current?.path !== nextPath || pendingCreation.current.title !== name) {
        pendingCreation.current = { path: nextPath, title: name, requestId: browserRandomUuid() };
      }
      const nextSnapshot = await client.createDocument(nextPath, name, pendingCreation.current.requestId);
      if (epoch !== documentEpoch.current) return false;
      if (activeKey.current !== nextSnapshot.owner_document_key) client.releaseEditAccess();
      activeKey.current = nextSnapshot.owner_document_key;
      persistAccess(nextSnapshot.owner_document_key, nextSnapshot.edit_access || { mode: "read_only" });
      client.bindDocument(nextSnapshot.owner_document_key);
      await loadView();
      if (epoch !== documentEpoch.current) return false;
      setPath(nextPath);
      setView("document");
      setExternalChange(null);
      setNotice("Created a new .spec file.");
      browserLogger?.event("documents", "created", "Created specification", "info", { path: nextPath, title, snapshot: nextSnapshot });
      return true;
    } catch (caught) {
      if (epoch === documentEpoch.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
        browserLogger?.event("documents", "create_failed", "Could not create specification", "error", { path: nextPath, title, error: String(caught) });
      }
      return false;
    } finally {
      if (epoch === documentEpoch.current) setLoading(false);
    }
  }, [browserLogger, client, loadView]);

  useEffect(() => {
    if (!snapshot) return;
    const key = snapshot.owner_document_key;
    const epoch = documentEpoch.current;
    const source = new EventSource(client.eventsUrl(eventCursor.current));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (epoch === documentEpoch.current) void loadView().catch(() => setSyncState("Reconnecting"));
      }, 100);
    };
    const onChange = (event: MessageEvent<string>) => {
      try {
        const change = JSON.parse(event.data) as SourceChangeEvent;
        if (epoch !== documentEpoch.current || change.owner_document_key !== key) return;
        if (change.source_revision_hash !== currentRevision.current && editing.current) {
          setExternalChange(change);
          setSyncState("Saved updates pending · draft preserved");
        } else if (!editing.current) {
          schedule();
        }
      } catch {
        schedule(); // Recover from authoritative state, rather than trusting notifications.
      }
    };
    source.addEventListener("source.changed", onChange as EventListener);
    source.addEventListener("edit-access.ended", event => {
      if (activeKey.current !== key) return;
      let payload: Partial<SpecEditAccess> = {};
      try { payload = JSON.parse((event as MessageEvent<string>).data) as Partial<SpecEditAccess>; } catch { /* Fall back to generic ended state. */ }
      persistAccess(key, {
        mode: "read_only",
        holder: payload.holder ?? null,
        ended_reason: payload.ended_reason,
        ended_by_label: payload.ended_by_label,
      });
      if (payload.ended_reason === "taken_over") {
        setError(`Editing was taken over by ${payload.ended_by_label || "another editor"}. Your draft is preserved.`);
      } else {
        setError("This Spec’s editing session ended. Your draft is preserved. Resume editing to request new access.");
      }
    });
    source.addEventListener("edit-access.changed", event => {
      if (activeKey.current !== key) return;
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as { holder?: SpecEditHolder | null };
        updateAccessHolder(key, payload.holder ?? null);
      } catch { /* Ignore malformed event payload and wait for next authoritative refresh. */ }
    });
    source.addEventListener("source.resync", onChange as EventListener);
    source.addEventListener("assistant.submission.changed", schedule);
    source.addEventListener("source.unavailable", () => setSyncState("Bound package unavailable"));
    source.onopen = () => { setSyncState(editing.current ? "Editing draft" : "Synchronizing"); schedule(); };
    source.onerror = () => setSyncState("Disconnected · reconnecting");
    return () => { source.close(); if (timer) clearTimeout(timer); };
  }, [client, loadView, snapshot?.owner_document_key, editAccess.context_id, updateAccessHolder, persistAccess, documentEpoch.current]);

  const releaseEditing = async (endAll = false) => {
    if (!snapshot || accessBusy) return;
    if (editing.current) {
      setError("Save or cancel your draft before releasing edit access.");
      return;
    }
    const key = snapshot.owner_document_key;
    setAccessBusy(true);
    setError("");
    try {
      const next = await client.editAccessAction(endAll ? "end-session" : "release");
      if (activeKey.current !== key) return;
      persistAccess(key, next);
      setNotice(
        endAll
          ? "Editing session ended for all linked apps."
          : next.holder
            ? `Released this tab’s edit access. Still held by ${formatSpecEditParticipants(next.holder)}.`
            : "Edit access released.",
      );
      await loadView();
    } catch (caught) {
      if (activeKey.current === key) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setAccessBusy(false);
    }
  };

  const confirmTakeover = async () => {
    if (!snapshot || !takeoverDialog || accessBusy) return;
    const key = snapshot.owner_document_key;
    const expectedFence = takeoverDialog.context_fence;
    setAccessBusy(true);
    setError("");
    try {
      const next = await client.editAccessAction("takeover", { expected_context_fence: expectedFence });
      if (activeKey.current !== key) return;
      persistAccess(key, next);
      setTakeoverDialog(null);
      setNotice("Editing taken over. You now hold exclusive edit access.");
      await loadView();
    } catch (caught) {
      if (activeKey.current !== key) return;
      if (caught instanceof SpecEditorHttpError && caught.status === 409) {
        const detail = record(caught.detail);
        const freshHolder = (detail.holder as SpecEditHolder | null | undefined) ?? null;
        persistAccess(key, { mode: "read_only", holder: freshHolder });
        setTakeoverDialog(null);
      }
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setAccessBusy(false);
    }
  };

  const executeAction = async (ref: EntityRef, action: EntityAction) => {
    const key = snapshot?.owner_document_key;
    const epoch = documentEpoch.current;
    const execution = await client.executeEntityAction(ref, action.action_id);
    if (activeKey.current !== key || epoch !== documentEpoch.current) return;
    await refreshActivity();
    if (activeKey.current !== key || epoch !== documentEpoch.current) return;
    setNotice(`${action.title} ${text(execution.status, "completed")}.`, "activity");
  };

  const reviewProposal = async (proposalId: string, decision: "accept" | "reject") => {
    if (!snapshot) return;
    const key = snapshot.owner_document_key;
    const epoch = documentEpoch.current;
    try {
      await client.reviewProposal(
        proposalId,
        decision,
        snapshot.source_revision_hash,
      );
      if (activeKey.current !== key || epoch !== documentEpoch.current) return;
      await refreshActivity();
      if (activeKey.current !== key || epoch !== documentEpoch.current) return;
      setNotice(`Proposal ${decision === "accept" ? "accepted" : "rejected"}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const launchCircuitDesigner = useCallback(async (
    entityKind: "component" | "design",
    entityId: string,
  ) => {
    if (launchingCircuit) return;
    const pendingWindow = window.open("about:blank", "_blank");
    if (pendingWindow) {
      pendingWindow.opener = null;
      pendingWindow.document.title = "Opening Circuit Designer…";
      pendingWindow.document.body.textContent = "Projecting the selected design…";
    }
    setLaunchingCircuit(true);
    setError("");
    try {
      const launch = await client.launchCircuitDesigner(entityKind, entityId);
      if (pendingWindow) pendingWindow.location.replace(launch.editor_url);
      else window.open(launch.editor_url, "_blank", "noopener,noreferrer");
      const omittedBuses = launch.omitted_bus_items.length;
      const omittedPorts = launch.omitted_ports.length;
      const entity = [...(snapshot?.designs ?? []), ...(snapshot?.components ?? [])]
        .find((item) => item.ref.entity_id === entityId);
      setNotice(
        `Opened ${entity?.display_name || entityName(entity?.vlnv)} in Circuit Designer`
        + (omittedBuses || omittedPorts
          ? `; omitted ${[
            omittedBuses ? `${omittedBuses} bus item${omittedBuses === 1 ? "" : "s"}` : "",
            omittedPorts ? `${omittedPorts} non-wire port${omittedPorts === 1 ? "" : "s"}` : "",
          ].filter(Boolean).join(" and ")} from the wire-only projection.`
          : "."),
      );
    } catch (caught) {
      if (caught instanceof SpecEditorHttpError && caught.status === 423 && caught.detail && typeof caught.detail === "object" && "editor_url" in caught.detail && typeof caught.detail.editor_url === "string") {
        if (pendingWindow) pendingWindow.location.replace(caught.detail.editor_url);
        else window.open(caught.detail.editor_url, "_blank", "noopener,noreferrer");
        setNotice("Opened the existing Circuit read-only. Review its draft lock before taking over editing.");
        return;
      }
      pendingWindow?.close();
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLaunchingCircuit(false);
    }
  }, [client, launchingCircuit, snapshot]);

  useEffect(() => {
    const onOpenCircuit = (event: Event) => {
      const { entityRef } = (event as CustomEvent<SpecOpenCircuitEventDetail>).detail;
      if (entityRef.entity_kind === "design" || entityRef.entity_kind === "component") {
        void launchCircuitDesigner(entityRef.entity_kind, entityRef.entity_id);
      }
    };
    window.addEventListener(SPEC_OPEN_CIRCUIT_EVENT, onOpenCircuit);
    return () => window.removeEventListener(SPEC_OPEN_CIRCUIT_EVENT, onOpenCircuit);
  }, [launchCircuitDesigner]);

  const executeActivity = async (ref: EntityRef, item: EntityActivity) => {
    if (!snapshot) return;
    const epoch = documentEpoch.current;
    try {
      await client.launchEntityActivity(ref, item.definition.activity_id, snapshot.source_revision_hash);
    } finally {
      if (activeKey.current === snapshot.owner_document_key && epoch === documentEpoch.current) await loadView();
    }
    if (activeKey.current !== snapshot.owner_document_key || epoch !== documentEpoch.current) return;
    setNotice(`${item.definition.title || "Activity"} queued.`, "activity");
  };

  const cancelActivity = async (executionId: string) => {
    try {
      await client.cancelExecution(executionId);
      await refreshActivity();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const launchAssistant = async (target: EntityRef) => {
    if (assistantPending.current) return;
    assistantPending.current = true;
    const pendingWindow = window.open("about:blank", "_blank");
    if (pendingWindow) {
      pendingWindow.opener = null;
      pendingWindow.document.title = "Opening AI Assistant…";
      pendingWindow.document.body.textContent = "Creating a new AI Assistant conversation for this Component or Design…";
    }
    setLaunchingAssistant(true);
    setError("");
    try {
      const launch = await client.launchAssistant(target);
      if (pendingWindow) pendingWindow.location.replace(launch.assistant_url);
      else window.open(launch.assistant_url, "_blank", "noopener,noreferrer");
      setNotice(`Opened a new AI Assistant conversation for ${referenceName(snapshot, target)}.`);
    } catch (caught) {
      pendingWindow?.close();
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      assistantPending.current = false;
      setLaunchingAssistant(false);
    }
  };

  const launchDocumentAssistant = async () => {
    if (assistantPending.current) return;
    assistantPending.current = true;
    const pendingWindow = window.open("about:blank", "_blank");
    if (pendingWindow) {
      pendingWindow.opener = null;
      pendingWindow.document.title = "Opening AI Assistant…";
      pendingWindow.document.body.textContent = snapshot
        ? "Connecting to the active Spec…"
        : "Opening the AI Assistant without a specification…";
    }
    setLaunchingAssistant(true);
    setError("");
    try {
      const launch = await client.launchDocumentAssistant(snapshot !== null);
      if (pendingWindow) pendingWindow.location.replace(launch.assistant_url);
      else window.open(launch.assistant_url, "_blank", "noopener,noreferrer");
      setNotice(launch.scope === "document"
        ? `Opened a new AI Assistant conversation for ${snapshot?.narrative.title || "this specification"}.`
        : "Opened the AI Assistant without an attached specification.");
    } catch (caught) {
      pendingWindow?.close();
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      assistantPending.current = false;
      setLaunchingAssistant(false);
    }
  };

  const refreshExternalChange = async () => {
    setError("");
    try {
      if (editing.current) {
        const key = activeKey.current;
        const epoch = documentEpoch.current;
        const latest = await client.getDocumentView(key);
        if (epoch === documentEpoch.current && editing.current) setReviewSource(latest.snapshot);
      } else {
        await loadView();
        setNotice("Loaded the latest saved specification.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const commitEditorOperations = useCallback(async (
    operations: EditorTransactionOperation[],
    successNotice: string,
  ) => {
    if (!snapshot) throw new Error("No specification is open.");
    const epoch = documentEpoch.current;
    const key = snapshot.owner_document_key;
    try {
      const base = saveBaseRevision(reviewedRevision.current, draftRevision.current, snapshot.source_revision_hash);
      const result = await client.applyTransaction(base, operations, "authoring");
      if (epoch !== documentEpoch.current || key !== activeKey.current) return;
      ++viewRequest.current;
      currentRevision.current = result.snapshot.source_revision_hash;
      draftRevision.current = result.snapshot.source_revision_hash;
      reviewedRevision.current = null;
      replaceSnapshot(result.snapshot);
      setExternalChange(null);
      setError("");
      setNotice(successNotice);
      try {
        const savedView = await client.getDocumentView(key);
        if (epoch !== documentEpoch.current || key !== activeKey.current) return;
        ++viewRequest.current;
        currentRevision.current = savedView.source_revision_hash;
        eventCursor.current = savedView.event_cursor;
        setViewCursor(savedView.event_cursor);
        replaceSnapshot(savedView.snapshot);
        setBatch(savedView.a2ui);
        setActivity(savedView.activity);
        setApprovalPolicy(savedView.approval_policy);
        setSyncState("Up to date");
        setExternalChange(null);
      } catch (refreshError) {
        if (epoch !== documentEpoch.current || key !== activeKey.current) return;
        setError(
          `The change was saved, but the document view could not refresh: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`,
        );
      }
    } catch (caught) {
      if (epoch !== documentEpoch.current || key !== activeKey.current) return;
      if (caught instanceof SpecEditorHttpError && caught.status === 409) {
        const latest = await client.getSnapshot();
        if (epoch !== documentEpoch.current || key !== activeKey.current) return;
        reviewedRevision.current = null;
        setReviewSource(latest);
        setExternalChange({ sequence: eventCursor.current, document_id: latest.document_id,
          owner_document_key: latest.owner_document_key, source_revision_hash: latest.source_revision_hash,
          origin: "external", affected_entities: [] });
        throw new Error("The saved source changed. Review the current source below before resubmitting your preserved draft.");
      }
      throw caught;
    }
  }, [client, snapshot]);

  const editController = useMemo<SpecDocumentEditController | undefined>(() => {
    if (!snapshot) return undefined;
    return {
      browseCatalog() {
        if (editing.current || commandPending.current) { setError("Save or cancel the current draft first."); return; }
        setCatalogDocument({ key: snapshot.owner_document_key, revision: snapshot.source_revision_hash });
      },
      changeInstanceImplementation(design: EntityRef, instanceName: string) {
        if (editing.current || commandPending.current) { setError("Save or cancel the current draft first."); return; }
        setReplacementTarget({ key: snapshot.owner_document_key, design, instanceName });
      },
      async updateDocumentTitle(title: string) {
        await commitEditorOperations(
          [{ type: "set_document_title", title }],
          `Spec name changed to ${title} and saved automatically.`,
        );
      },
      source: snapshot,
      async applyOperations(operations: EditorTransactionOperation[]) {
        await commitEditorOperations(operations, "Changes saved to Spec. Verify the updated hardware when ready.");
      },
      async addComponentPorts(ref: EntityRef, values: ComponentPortInput[]) {
        await commitEditorOperations(values.map(port => ({ type: "add_component_port" as const, component: ref, port })), "Ports saved to Spec.");
      },
      async verify(ref: EntityRef) {
        const key = snapshot.owner_document_key;
        setNotice("");
        const epoch = documentEpoch.current;
        const result = await client.verifyComponent(ref, snapshot.source_revision_hash);
        const next = await client.getDocumentView(key);
        if (epoch === documentEpoch.current && activeKey.current === key && currentRevision.current === next.source_revision_hash) {
          replaceSnapshot(next.snapshot); setBatch(next.a2ui);
          setNotice(result.source_revision_hash !== next.source_revision_hash ? "Verification is out of date. Verify the current saved source."
            : result.status === "passed" ? "Lint passed. Functional simulation is unverified."
            : result.status === "failed" ? "Lint failed. Your saved text is preserved. Review the verification diagnostics."
            : "Not verified. Review the verification details before generating RTL.", "diagnostics", ref);
        }
      },
      async createEntity(kind: "component" | "design", name: string, entryDesign = true) {
        await commitEditorOperations(
          [{ type: "create_entity", kind, name, ...(kind === "design" ? { entry_design: entryDesign } : {}) }],
          `${kind === "component" ? "Component" : entryDesign ? "Entry Design" : "Design"} ${name} created and saved automatically.`,
        );
      },
      async addComponentInstance(design: EntityRef, value: ComponentInstanceInput) {
        await commitEditorOperations(
          [{ type: "upsert_instance", design, instance: value }],
          `Component instance ${value.name} added and saved automatically.`,
        );
      },
      componentInstanceOptions() {
        return snapshot.components.map((component) => ({
          label: component.display_name || entityName(component.vlnv),
          vlnv: component.vlnv,
        }));
      },
      async updateEntityMetadata(ref: EntityRef, value: EntityMetadataInput) {
        await commitEditorOperations(
          [{ type: "set_entity_metadata", entity: ref, ...value }],
          `${ref.entity_kind === "component" ? "Component" : "Design"} details saved automatically.`,
        );
      },
      async renameNarrativeSection(blockId: string, name: string) {
        const find = (blocks: DocumentSnapshot["narrative"]["blocks"]): DocumentSnapshot["narrative"]["blocks"][number] | undefined => {
          for (const block of blocks) {
            if (block.block_id === blockId) return block;
            const nested = find(block.children);
            if (nested) return nested;
          }
          return undefined;
        };
        const block = find(snapshot.narrative.blocks);
        if (!block || block.type !== "section") throw new Error("The section is no longer available. Refresh the source.");
        await commitEditorOperations([{ type: "upsert_narrative_block", block: { ...block, text: name } }], `Section renamed to ${name}.`);
      },
      async upsertOverviewNarrative(text: string) {
        const findOverviewBlock = (blocks: DocumentSnapshot["narrative"]["blocks"]): DocumentSnapshot["narrative"]["blocks"][number] | undefined => {
          for (const block of blocks) {
            if (!block.entity_refs?.length && (block.type === "paragraph" || !block.type)) return block;
          }
          return undefined;
        };
        const existing = findOverviewBlock(snapshot.narrative.blocks);
        const blockId = existing?.block_id || "overview_text";
        const trimmed = text.trim();
        if (!trimmed && existing) {
          await commitEditorOperations(
            [{ type: "delete_narrative_block", block_id: existing.block_id }],
            "Overview text removed and saved automatically.",
          );
        } else if (trimmed) {
          const block: NarrativeBlock = {
            block_id: blockId,
            type: "paragraph",
            text: trimmed,
            inlines: [],
            children: [],
            ordered: false,
            rows: [],
            asset_id: "",
            alt_text: "",
            caption: "",
            entity_refs: [],
            renderer_id: "",
            options: {},
          };
          await commitEditorOperations(
            [{ type: "upsert_narrative_block", block }],
            "Overview text saved to Spec.",
          );
        }
      },
      async resolvePackedPort(ref: EntityRef, typeId: string, bindings: Record<string, string>) {
        return (await client.resolvePackedPort(ref, snapshot.source_revision_hash, typeId, bindings)).members;
      },
      async addComponentPort(ref: EntityRef, value: ComponentPortInput) {
        await commitEditorOperations(
          [{ type: "add_component_port", component: ref, port: value }],
          `Port ${value.name} added and saved automatically.`,
        );
      },
      async updateComponentPort(ref: EntityRef, name: string, value: ComponentPortUpdateInput) {
        await commitEditorOperations(
          [{ type: "update_component_port", component: ref, name, port: value }],
          `Port ${name} updated and saved automatically.`,
        );
      },
      async upsertEntitySection(ref: EntityRef, content: string, sectionId?: string) {
        await commitEditorOperations(
          [{
            type: "upsert_entity_section",
            parent: ref,
            section_type: "sv",
            type_version: 1,
            section_id: sectionId,
            payload: { content },
          }],
          "SystemVerilog section saved. Use Verify Component or Verify Design to run lint.",
        );
      },
      async deleteEntitySection(ref: EntityRef, sectionId?: string) {
        await commitEditorOperations(
          [{ type: "delete_entity_section", parent: ref, section_type: "sv", section_id: sectionId }],
          "SystemVerilog section deleted and saved automatically.",
        );
      },
      portEditingAvailability() {
        return { enabled: true, reason: "" };
      },
    };
  }, [commitEditorOperations, snapshot, client, loadView]);

  const commandController = useMemo<SpecDocumentCommandController | undefined>(() => {
    if (!snapshot) return undefined;
    const key = snapshot.owner_document_key;
    const revision = snapshot.source_revision_hash;
    const assertCurrent = (ref: EntityRef) => {
      if (activeKey.current !== key || currentRevision.current !== revision || ref.document_id !== snapshot.document_id) {
        throw new Error("The Spec changed. Open the current Section menu again.");
      }
    };
    const run = async (ref: EntityRef, invoke: () => Promise<void>) => {
      assertCurrent(ref);
      if (commandPending.current) throw new Error("Wait for the current command to finish.");
      commandPending.current = true;
      try { await invoke(); }
      catch (caught) {
        if (activeKey.current === key) {
          if (caught instanceof SpecEditorHttpError && record(caught.detail).verification) {
            setNotice(caught.message, "diagnostics", ref);
          } else setError(caught instanceof Error ? caught.message : String(caught));
        }
        throw caught;
      } finally { commandPending.current = false; }
    };
    return {
      revisionKey: `${key}:${revision}:${JSON.stringify(snapshot.verifications ?? [])}`,
      async loadCommands(ref) {
        assertCurrent(ref);
        const [actions, activities] = await Promise.all([client.listEntityActions(ref), client.listEntityActivities(ref)]);
        assertCurrent(ref);
        return { actions: actions.actions, activities: activities.activities };
      },
      explore: ref => run(ref, () => launchAssistant(ref)),
      executeAction: (ref, action) => run(ref, () => executeAction(ref, action)),
      launchActivity: (ref, item) => run(ref, () => executeActivity(ref, item)),
    };
  }, [client, snapshot]);

  const copySuggestion = useCallback(() => client.suggestCopy(), [client]);
  const copyRequest = useRef<{ path: string; title: string; id: string } | null>(null);
  const copyDocument = async (destination: string, title: string) => {
    if (!snapshot) return false;
    const separateTab = editing.current ? window.open("about:blank", "_blank") : null;
    if (separateTab) separateTab.opener = null;
    try {
      if (!copyRequest.current || copyRequest.current.path !== destination || copyRequest.current.title !== title) copyRequest.current = { path: destination, title, id: browserRandomUuid() };
      const copied = await client.copyDocument(snapshot, destination, title, copyRequest.current.id);
      if (editing.current) {
        const url = `${window.location.pathname}?owner_document_key=${encodeURIComponent(copied.owner_document_key)}&edit_context_id=${encodeURIComponent(copied.edit_access?.context_id || "")}`;
        if (separateTab) separateTab.location.replace(url);
        else setCopiedLink(url);
        setNotice("Copied the saved design. Your original draft is preserved in this tab.");
        return true;
      }
      client.releaseEditAccess();
      activeKey.current = copied.owner_document_key;
      client.bindDocument(copied.owner_document_key);
      persistAccess(copied.owner_document_key, copied.edit_access || { mode: "read_only" });
      ++documentEpoch.current;
      editing.current = false;
      setInlineEditActive(false);
      await loadView();
      setPath(copied.source_path || destination);
      setNotice("Created a separate copy of the saved design content.");
      return true;
    } catch (caught) { separateTab?.close(); setError(caught instanceof Error ? caught.message : String(caught)); return false; }
  };

  const diagnosticCount = collectFindings(reportSnapshot).length;
  const activityCount = activity.executions.filter(item => ["queued", "running"].includes(text(item.status))).length
    + (activity.pending_review_count ?? activity.proposals.filter(item => item.review_status === "pending").length);

  return (
    <div className="app-shell" data-theme={themeId}>
      <EditorMenuBar
        dialogError={error}
        activityCount={activityCount}
        diagnosticCount={diagnosticCount}
        launchingAssistant={launchingAssistant}
        launchingCircuit={launchingCircuit}
        loading={loading}
        onBrowseDirectories={(directory) => client.browseDirectories(directory)}
        onCreate={createDocument}
        onCopy={copyDocument}
        onCopySuggestion={copySuggestion}
        onCreateDirectory={(parent, name) => client.createDirectory(parent, name)}
        onError={setError}
        onOpen={openDocument}
        onOpenAssistant={launchDocumentAssistant}
        onClose={closeDocument}
        onOpenCircuit={launchCircuitDesigner}
        onSelectTheme={selectTheme}
        onToggleTheme={toggleTheme}
        onViewChange={next => setView(current => current === next ? "document" : next)}
        path={path}
        snapshot={snapshot}
        themeId={themeId}
        view={view}
      />

      {copiedLink && <div className="app-notice"><a href={copiedLink} target="_blank" rel="noopener noreferrer">Open the saved copy</a></div>}
      {copyDialog && <PathDialog error={error} onClearError={() => setError("")} initialTitle={`${snapshot?.narrative.title || "Spec"} copy`} restoreFocusId="spec-create-copy-trigger" initialPath={path.replace(/\.spec$/i, "-copy.spec")} loading={loading} mode="copy" onSuggest={copySuggestion} onBrowseDirectories={directory => client.browseDirectories(directory)} onCreateDirectory={(parent, name) => client.createDirectory(parent, name)} onClose={() => { setError(""); setCopyDialog(false); }} onSubmit={copyDocument} />}
      {snapshot && !canEdit && <div className="app-refresh-notice" role="status">
        <span>
          {editAccess.holder
            ? <>This Spec is read-only. Held by <strong>{formatSpecEditParticipants(editAccess.holder)}</strong> ({formatSpecEditCountdown(editAccess.holder.expires_at, clockMs)}). This Spec is still in use.{editAccess.ended_reason === "taken_over" ? ` Previous session was taken over by ${editAccess.ended_by_label || "another editor"}.` : ""}</>
            : <>This Spec is read-only. No active editor — select Resume editing to edit, or create a copy.{editAccess.ended_reason === "taken_over" ? ` Previous session was taken over by ${editAccess.ended_by_label || "another editor"}.` : ""}</>}
        </span>
        <div className="app-refresh-notice__actions">
          <button disabled={accessBusy} type="button" onClick={() => {
            setAccessBusy(true);
            void client.editAccessAction("acquire").then(access => {
              persistAccess(snapshot.owner_document_key, access);
              if (access.mode === "read_only") {
                setError(
                  access.holder
                    ? `This Spec is still in use by ${formatSpecEditParticipants(access.holder)}. Take over editing or create a copy.`
                    : "This Spec is still in use. Create a copy to edit it.",
                );
              } else {
                setError("");
                void loadView();
              }
            }).catch(caught => setError(String(caught))).finally(() => setAccessBusy(false));
          }}>Resume editing</button>
          {editAccess.holder?.context_fence && <button disabled={accessBusy} type="button" onClick={() => { setError(""); setTakeoverDialog(editAccess.holder ?? null); }}>Take over editing</button>}
          <button id="spec-create-copy-trigger" type="button" onClick={() => { setError(""); setCopyDialog(true); }}>Create Copy…</button>
        </div>
      </div>}
      {takeoverDialog && <div className="spec-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !accessBusy) setTakeoverDialog(null); }}>
        <div aria-labelledby="takeover-dialog-title" aria-modal="true" className="spec-confirm-dialog" role="dialog">
          <h2 id="takeover-dialog-title">Take over editing?</h2>
          <p>Currently held by <strong>{formatSpecEditParticipants(takeoverDialog)}</strong> ({formatSpecEditCountdown(takeoverDialog.expires_at, clockMs)}).</p>
          <p>Taking over ends that editing session immediately. Unsaved drafts in other tabs or apps are preserved there, but cannot be saved with the old access.</p>
          <div className="spec-confirm-dialog__actions">
            <button disabled={accessBusy} type="button" onClick={() => setTakeoverDialog(null)}>Cancel</button>
            <button disabled={accessBusy} type="button" onClick={() => void confirmTakeover()}>{accessBusy ? "Taking over…" : "Take over editing"}</button>
          </div>
        </div>
      </div>}
      {notification && <NotificationToast key={notification.id} message={notification.message} onDismiss={() => setNotice("")}
        onDetails={notification.details ? () => { setSelectedReport(notification.target ?? null); setView(notification.details!); setNotice(""); } : undefined} />}
      {snapshot && <div className="spec-status-bar" aria-label="Spec status">
        <span role="status">{syncState}</span>
        {canEdit && <div className="spec-status-bar__access">
          <span>
            Editing
            {editAccess.holder?.participants && editAccess.holder.participants.length > 1
              ? ` · Session: ${formatSpecEditParticipants(editAccess.holder)}`
              : ""}
            {editAccess.holder?.expires_at ? ` · ${formatSpecEditCountdown(editAccess.holder.expires_at, clockMs)}` : ""}
          </span>
          <button disabled={accessBusy} type="button" onClick={() => void releaseEditing(false)}>Release editing</button>
          {(editAccess.other_participants ?? 0) > 0 && (
            <button disabled={accessBusy} type="button" onClick={() => void releaseEditing(true)}>End session for all apps</button>
          )}
        </div>}
      </div>}
      {externalChange && (
        <div className="app-refresh-notice" role="status">
          <span>Saved updates are pending. Your draft and its original revision are preserved.</span>
          <button type="button" onClick={() => void refreshExternalChange()}>{inlineEditActive ? "Review current source" : "Refresh"}</button>
        </div>
      )}
      {reviewSource && <aside className="app-refresh-notice">
        <details open><summary>Review saved source</summary>
          <details><summary>Technical details</summary><code>{reviewSource.source_revision_hash}</code></details>
          <p>Draft began at {draftRevision.current}. Compare the saved values with your draft before saving again.</p>
          <pre style={{ maxHeight: 300, overflow: "auto" }}>{JSON.stringify(reviewSource, null, 2)}</pre>
        </details>
        <button type="button" onClick={() => {
          reviewedRevision.current = reviewSource.source_revision_hash;
          setReviewSource(null);
          setNotice("Current source reviewed. Save your draft to resubmit against that revision, or cancel to load it.");
        }}>Use reviewed revision for next save</button>
      </aside>}
      {error && <div className="app-error" role="alert">{error}<button aria-label="Dismiss error" onClick={() => setError("")}>×</button></div>}

      {catalogDocument && <CatalogDialog key={catalogDocument.key} client={client} documentKey={catalogDocument.key} revision={catalogDocument.revision}
        onClose={() => { setCatalogDocument(null); setTimeout(() => document.querySelector<HTMLButtonElement>("#components .spec-options-trigger")?.focus(), 0); }}
        onImported={async (root, reused) => {
          if (activeKey.current !== catalogDocument.key) throw new Error("The active Spec changed. Reopen the catalog from that Spec.");
          await loadView(); setCatalogDocument(null); setNotice(reused ? "Reused the unchanged catalog Component." : "Component imported and saved to Spec.");
          setTimeout(() => { const section = document.getElementById(`component-${root.entity_id.replaceAll("_", "-")}`) ?? document.getElementById(root.entity_id); section?.scrollIntoView({ block: "start" }); section?.querySelector<HTMLElement>("h2,h3")?.focus(); }, 100);
        }} />}
      {replacementTarget && snapshot && <InstanceImplementationDialog
        key={`${replacementTarget.key}-${replacementTarget.design.entity_id}-${replacementTarget.instanceName}`}
        client={client}
        documentKey={replacementTarget.key}
        snapshot={snapshot}
        designRef={replacementTarget.design}
        instanceName={replacementTarget.instanceName}
        onClose={() => setReplacementTarget(null)}
        onReplaced={async (nextSnapshot, preview) => {
          if (activeKey.current !== replacementTarget.key) throw new Error("The active Spec changed. Reopen the instance action from that Spec.");
          replaceSnapshot(nextSnapshot);
          await loadView();
          setReplacementTarget(null);
          setNotice(`Switched ${preview.instance_name} to ${preview.target_implementation_name} and saved to Spec.`);
        }} />}
      <main className={view === "document" ? "editor-main" : "editor-main editor-main--with-panel"}>
        <div className="editor-document" id="editor-document-pane">
        {loading && <LoadingState />}
        {batch && <div hidden={loading}>
          <A2UIDocumentSurface
            batch={batch}
            editController={canEdit || inlineEditActive ? editController : undefined}
            commandController={canEdit ? commandController : undefined}
            onEditingChange={editingChanged}
            diagnosticsMode="external"
            sourceLocation={sourceLocation}
          />
        </div>}
        {!loading && !batch && !error && (
          <div className="empty-state">
            <h1>Start a specification</h1>
            <p>Use <strong>File → New Spec</strong> or <strong>File → Open Spec</strong> with a server-local <code>.spec</code> path.</p>
          </div>
        )}
        </div>
        {view !== "document" && <UtilitySidebar tab={view} onTab={setView} onClose={closePanel}>
          {view === "diagnostics" ? <DiagnosticsPanel snapshot={reportSnapshot} selectedTarget={selectedReport} onNavigate={location => {
            if (window.innerWidth < 1280) closePanel(false);
            setSourceLocation({ ...location });
          }} /> : <>
            <details><summary>Review policy</summary><p>{approvalPolicy === "automatic" ? "Automatic submission" : "Designer approval required"}</p></details>
            <ActivityView history={<AssistantHistory key={snapshot?.owner_document_key} client={client} documentKey={snapshot?.owner_document_key ?? ""} revision={`${reportSnapshot?.source_revision_hash ?? ""}:${viewCursor}`} onChanged={loadView} />}
              activity={activity} client={client} snapshot={reportSnapshot} onCancel={cancelActivity} onRefresh={refreshActivity} onReview={reviewProposal} />
          </>}
        </UtilitySidebar>}
      </main>


    </div>
  );
}

function AssistantHistory({ client, documentKey, revision, onChanged }: {
  client: SpecEditorHttpClient; documentKey: string; revision: string; onChanged: () => Promise<void>;
}) {
  const [page, setPage] = useState<{ items: Array<Record<string, unknown>>; next_cursor: number | null }>({ items: [], next_cursor: null });
  const [details, setDetails] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  const fetchPage = useCallback(async (before?: number) => {
    const token = ++epoch.current;
    try {
      const value = await client.getAssistantHistory(before);
      if (token === epoch.current) { setPage(value); setError(""); setDetails(null); }
    } catch (caught) { if (token === epoch.current) setError(String(caught)); }
  }, [client]);
  useEffect(() => { if (documentKey) void fetchPage(); return () => { ++epoch.current; }; }, [documentKey, revision, fetchPage]);
  const decide = async (id: string, decision: "approve" | "reject") => {
    const token = epoch.current;
    try {
      await client.decideAssistantSubmission(id, decision);
      if (token !== epoch.current) return;
      await onChanged(); await fetchPage();
    }
    catch (caught) { if (token === epoch.current) setError(String(caught)); }
  };
  return <UtilityPanel title="AI Assistant submission history" count={page.items.length}>
    {error && <p role="alert">{error}</p>}
    <button onClick={() => void fetchPage()}>Latest submissions</button>
    {page.items.map(item => <article className="activity-item" key={text(item.proposal_id)}>
      <strong>{text(item.title)}</strong><p>{text(item.summary)}</p>
      <p>{text(item.state)} · Proposal {String(item.ordinal)} · {text(item.created_at)}</p>
      <details><summary>Technical details</summary><p>Proposal {text(item.proposal_id)} · conversation {text(item.session_id)}</p><small>Base {text(item.base_source_revision_hash)} → saved {text(record((item.service_result ?? item.owner_result)).source_revision_hash)}</small></details>
      <OptionsMenu label="Assistant submission" triggerLabel="Options for Assistant submission"><button role="menuitem" onClick={() => {
        const token = epoch.current;
        void client.getAssistantSubmission(text(item.proposal_id)).then(value => {
          if (token === epoch.current) setDetails(value);
        }).catch(caught => { if (token === epoch.current) setError(String(caught)); });
      }}>Details and diff</button>
      {item.state === "ready" && <>
        <button role="menuitem" onClick={() => void decide(text(item.proposal_id), "approve")}>Approve</button>
        <button role="menuitem" onClick={() => void decide(text(item.proposal_id), "reject")}>Reject</button>
      </>}
      </OptionsMenu>
    </article>)}
    {details && <pre style={{ maxHeight: 400, overflow: "auto" }}>{JSON.stringify(details, null, 2)}</pre>}
    {page.next_cursor !== null && <button onClick={() => void fetchPage(page.next_cursor!)}>Older submissions</button>}
    {!page.items.length && <p>No AI Assistant submissions.</p>}
  </UtilityPanel>;
}

function referenceName(snapshot: DocumentSnapshot | null, ref: EntityRef): string {
  const entity = [...(snapshot?.components ?? []), ...(snapshot?.designs ?? [])].find(item => item.ref.entity_id === ref.entity_id);
  if (entity) return entity.display_name || entityName(entity.vlnv);
  const find = (blocks: DocumentSnapshot["narrative"]["blocks"]): string => {
    for (const block of blocks) {
      if (block.block_id === ref.entity_id) return block.text.split("\n")[0] || "Note";
      const name = find(block.children); if (name) return name;
    }
    return "";
  };
  return find(snapshot?.narrative.blocks ?? []) || ref.entity_kind.replaceAll("_", " ");
}

function entityName(vlnv?: string): string {
  return vlnv?.split(":")[2] || "source";
}

function TechnicalDetails({ value }: { value: unknown }) {
  const content = JSON.stringify(value, null, 2);
  return <details><summary>Technical details</summary><pre>{content}</pre><OptionsMenu label="Technical details" triggerLabel="Options for Technical details"><button role="menuitem" type="button" onClick={() => void navigator.clipboard.writeText(content)}>Copy details</button></OptionsMenu></details>;
}

function LoadingState() {
  return (
    <div className="loading-state" role="status">
      <span />
      <p>Validating package and composing A2UI document…</p>
    </div>
  );
}

function ActivityView({
  history,
  activity,
  client,
  snapshot,
  onCancel,
  onRefresh,
  onReview,
}: {
  history: React.ReactNode;
  activity: ActivityState;
  client: SpecEditorHttpClient;
  snapshot: DocumentSnapshot | null;
  onCancel: (id: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onReview: (id: string, decision: "accept" | "reject") => Promise<void>;
}) {
  const rtlProjectArtifactIds = new Set(activity.artifacts.map(record)
    .filter((item) => item.role === "rtl.project_zip" && item.media_type === "application/zip")
    .map((item) => text(item.artifact_id, "")));
  return (
    <div className="utility-page">
      <header className="utility-heading">
        <h1>Activity</h1>
        <OptionsMenu label="Activity"><button role="menuitem" type="button" onClick={onRefresh}>Refresh</button></OptionsMenu>
      </header>
      <div className="activity-grid">
        <UtilityPanel title="Action executions" count={activity.executions.length}>
          {activity.executions.slice().reverse().map((value) => {
            const item = record(value);
            const report = record(item.report);
            const diagnostics = Array.isArray(item.presentation_diagnostics) ? item.presentation_diagnostics : Array.isArray(item.diagnostics) ? item.diagnostics : [];
            const activityExecution = text(item.execution_type, "action") === "activity";
            const executionId = text(item.execution_id);
            const status = text(item.status, "unknown");
            const rtlSucceeded = activityExecution && item.activity_id === "rtl.generate" && status === "succeeded";
            const artifactIds = Array.isArray(item.artifact_ids) ? item.artifact_ids : [];
            const projectArtifactId = rtlSucceeded && artifactIds.find((id) => typeof id === "string" && rtlProjectArtifactIds.has(id));
            const cancelling = Boolean(item.cancel_requested) && ["queued", "running"].includes(status);
            const warnings = Array.isArray(item.presentation_warnings) ? item.presentation_warnings : Array.isArray(report.warnings) ? report.warnings : [];
            const files = Array.isArray(report.files) ? report.files : [];
            return (
              <article className="activity-item" key={executionId}>
                <span className={`status status--${cancelling ? "running" : status}`}>
                  {cancelling ? "cancelling" : status}
                </span>
                <strong>{text(item.title, activityExecution ? "Activity" : "Action")}</strong>
                <p>{text(item.target_name, "")}</p>
                <TechnicalDetails value={item} />
                <p>{text(item.presentation_summary, text(report.summary, text(diagnostics[0], "No report summary")))}</p>
                {rtlSucceeded && snapshot && (projectArtifactId ? (
                  <p><a href={client.artifactContentUrl(projectArtifactId, snapshot.owner_document_key)} download>Download RTL project</a></p>
                ) : <p>Generate RTL again to download a ZIP.</p>)}
                {activityExecution && text(item.workspace_output_path, "") && (
                  <div className="activity-output"><CopyPathButton path={text(item.workspace_output_path)} /><details><summary>Server path</summary><code>{text(item.workspace_output_path)}</code></details></div>
                )}
                {activityExecution && text(report.top_module, "") && (
                  <p>Top module: <code>{text(report.top_module)}</code> · {files.length} generated files</p>
                )}
                {activityExecution && text(report.top_module, "") && <p>RTL generation: {status}. Generated-project lint and functional simulation require separate checks.</p>}
                {warnings.map((warning, index) => <p className="activity-warning" key={index}>{String(warning)}</p>)}
                {activityExecution && ["queued", "running"].includes(status) && (
                  <OptionsMenu label={text(item.title, "Activity execution")}><button role="menuitem" disabled={cancelling} onClick={() => void onCancel(executionId)}>
                      {cancelling ? "Cancelling…" : "Cancel"}</button></OptionsMenu>
                )}
              </article>
            );
          })}
          {!activity.executions.length && <p className="empty-copy">Run an action from a document section.</p>}
        </UtilityPanel>
        <UtilityPanel title="Artifacts" count={activity.artifacts.length}>
          {activity.artifacts.slice().reverse().map((value) => {
            const item = record(value);
            return (
              <article className="activity-item" key={text(item.artifact_id)}>
                <strong>{item.role === "spec.summary" && item.media_type === "application/json" ? "Target Section details" : item.role === "rtl.project_zip" ? "RTL project ZIP" : text(item.role, "Artifact")}</strong>
                <TechnicalDetails value={item} />
                <p>{text(item.media_type)} · {text(item.size, "0")} bytes</p>
                {["spec.summary", "rtl.generation_report"].includes(String(item.role)) && item.media_type === "application/json" && snapshot && <a
                  href={client.artifactContentUrl(text(item.artifact_id), snapshot.owner_document_key)}
                  download={`${publicFilenameStem(referenceName(snapshot, (item.source_entities as EntityRef[] | undefined)?.[0] ?? { document_id: snapshot.document_id, entity_kind: "component", entity_id: "target" }), "target")}-section-details.json`}
                >{item.role === "spec.summary" ? "Download JSON" : "Download report"}</a>}
              </article>
            );
          })}
          {!activity.artifacts.length && <p className="empty-copy">No generated artifacts.</p>}
        </UtilityPanel>
        <UtilityPanel title="Change proposals" count={activity.proposals.length}>
          {activity.proposals.slice().reverse().map((value) => {
            const item = record(value);
            const proposalId = text(item.proposal_id);
            const status = text(item.review_status, "pending");
            const operations = Array.isArray(item.operations) ? item.operations : [];
            return (
              <article className="activity-item" key={proposalId}>
                <span className={`status status--${status}`}>{status}</span>
                <strong>{text(item.rationale, "Change proposal")}</strong>
                <small>{operations.length} proposed {operations.length === 1 ? "operation" : "operations"}</small>
                {status === "pending" && (
                  <div className="button-row">
                    <OptionsMenu label="Change proposal"><button role="menuitem" onClick={() => onReview(proposalId, "accept")}>Accept</button>
                    <button role="menuitem" className="secondary" onClick={() => onReview(proposalId, "reject")}>Reject</button></OptionsMenu>
                  </div>
                )}
              </article>
            );
          })}
          {!activity.proposals.length && <p className="empty-copy">No proposals awaiting review.</p>}
        </UtilityPanel>
        <UtilityPanel title="Accepted AI Assistant changes" count={activity.assistant_changes.length}>
          {activity.assistant_changes.slice().reverse().map((value) => {
            const item = record(value);
            const target = record(item.target);
            const documentScope = text(item.scope) === "document";
            const operations = Array.isArray(item.operations) ? item.operations : [];
            return (
              <article className="activity-item" key={text(item.proposal_id)}>
                <span className="status status--succeeded">accepted</span>
                <strong>
                  {documentScope
                    ? snapshot?.narrative.title || "Specification"
                    : referenceName(snapshot, target as unknown as EntityRef)}
                </strong>
                <TechnicalDetails value={item} />
                <p>{operations.length} applied {operations.length === 1 ? "operation" : "operations"}</p>
              </article>
            );
          })}
          {!activity.assistant_changes.length && <p className="empty-copy">No AI Assistant changes have been applied.</p>}
        </UtilityPanel>
      </div>
      <div className="activity-history">{history}</div>
    </div>
  );
}

function UtilityPanel({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <details className="utility-panel" open={count > 0}>
      <summary><h2>{title}</h2> <span>{count}</span></summary>
      <div>{children}</div>
    </details>
  );
}

function CopyPathButton({ path }: { path: string }) {
  const [message, setMessage] = useState("");
  return <><OptionsMenu label="Activity output" triggerLabel="Options for Activity output"><button role="menuitem" type="button" onClick={async () => {
    try { await navigator.clipboard.writeText(path); setMessage("Copied"); }
    catch { setMessage("Could not copy. Select the path to copy it."); }
  }}>Copy path</button></OptionsMenu><span role="status">{message}</span></>;
}
