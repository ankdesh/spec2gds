import { useEffect, useRef, useState } from "react";
import {
  SpecEditorHttpClient,
  SpecEditorHttpError,
  type CatalogReplacementPreview,
  type CatalogReplacementRequest,
  type DocumentSnapshot,
  type EntityRef,
  type FunctionalComponentDetail,
} from "@spec2gds/document-core";
import "./catalog.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function InstanceImplementationDialog({
  client,
  documentKey,
  snapshot,
  designRef,
  instanceName,
  onClose,
  onReplaced,
}: {
  client: SpecEditorHttpClient;
  documentKey: string;
  snapshot: DocumentSnapshot;
  designRef: EntityRef;
  instanceName: string;
  onClose: () => void;
  onReplaced: (nextSnapshot: DocumentSnapshot, preview: CatalogReplacementPreview) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const mounted = useRef(false);

  const [baseRevision, setBaseRevision] = useState(snapshot.source_revision_hash);
  const [fcDetail, setFcDetail] = useState<FunctionalComponentDetail | null>(null);
  const [targetImplId, setTargetImplId] = useState("");
  const [preview, setPreview] = useState<CatalogReplacementPreview | null>(null);
  const [previewKey, setPreviewKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [action, setAction] = useState<"review" | "apply" | "refresh" | null>(null);
  const [staleSpec, setStaleSpec] = useState(false);

  const design = snapshot.designs.find((item) => item.ref.entity_id === designRef.entity_id);
  const instance = design?.instances?.find((item) => item.name === instanceName);
  const currentComponent = instance ? snapshot.components.find((item) => item.vlnv === instance.component_vlnv) : undefined;
  const origin = currentComponent
    ? snapshot.catalog_origins?.find((item) => item.root.entity_id === currentComponent.ref.entity_id)
    : undefined;

  const fcId = origin?.functional_component_id ?? null;
  const contractVersion = origin?.contract_version ?? null;
  const currentImplId = origin?.implementation_id ?? null;
  const eligible = Boolean(instance && currentComponent && origin && fcId && contractVersion);

  const selectedImpl = fcDetail?.implementations.find((item) => item.id === targetImplId);
  const isSameAsCurrent = Boolean(selectedImpl && selectedImpl.id === currentImplId);
  const busy = action !== null;
  const inputsKey = JSON.stringify([designRef.entity_id, instanceName, targetImplId, baseRevision]);
  const canApply = Boolean(selectedImpl && !isSameAsCurrent && preview && previewKey === inputsKey);

  useEffect(() => {
    mounted.current = true;
    const element = dialog.current!;
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    element.showModal();
    return () => {
      mounted.current = false;
      element.close();
      document.documentElement.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => setBaseRevision(snapshot.source_revision_hash), [snapshot.source_revision_hash]);

  useEffect(() => {
    if (!eligible || !fcId) return;
    let current = true;
    setLoading(true);
    setLoadError("");
    void client
      .getFunctionalComponent(fcId)
      .then((fc) => {
        if (!current) return;
        setFcDetail(fc);
        const firstAlternative = fc.implementations.find((item) => item.id !== currentImplId);
        setTargetImplId(firstAlternative?.id ?? fc.implementations[0]?.id ?? "");
      })
      .catch((error) => {
        if (current) setLoadError(message(error));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [client, eligible, fcId, currentImplId]);

  const buildRequest = (): CatalogReplacementRequest => ({
    design: designRef,
    instance_name: instanceName,
    functional_component_id: fcId!,
    contract_version: contractVersion!,
    target_implementation_id: selectedImpl!.id,
    target_component_key: selectedImpl!.release.key,
    target_version: selectedImpl!.release.version,
    target_package_sha256: selectedImpl!.release.package_sha256,
    expected_source_revision_hash: baseRevision,
  });

  const review = async () => {
    if (!selectedImpl || isSameAsCurrent || pending.current) return;
    pending.current = true;
    setAction("review");
    setActionError("");
    setStaleSpec(false);
    const key = inputsKey;
    try {
      const result = await client.previewCatalogReplacement(buildRequest(), documentKey);
      if (mounted.current) {
        setPreview(result);
        setPreviewKey(key);
      }
    } catch (error) {
      if (mounted.current) {
        setActionError(message(error));
        setStaleSpec(error instanceof SpecEditorHttpError && error.status === 409);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setAction(null);
    }
  };

  const apply = async () => {
    if (!canApply || pending.current) return;
    pending.current = true;
    setAction("apply");
    setActionError("");
    try {
      const result = await client.commitCatalogReplacement(buildRequest(), documentKey);
      if (mounted.current) await onReplaced(result.snapshot, result.preview);
    } catch (error) {
      if (mounted.current) {
        setActionError(message(error));
        setPreview(null);
        setPreviewKey("");
        setStaleSpec(error instanceof SpecEditorHttpError && error.status === 409);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setAction(null);
    }
  };

  const refresh = async () => {
    if (pending.current) return;
    pending.current = true;
    setAction("refresh");
    try {
      const view = await client.getDocumentView(documentKey);
      if (mounted.current) {
        setBaseRevision(view.source_revision_hash);
        setPreview(null);
        setPreviewKey("");
        setActionError("");
        setStaleSpec(false);
      }
    } catch (error) {
      if (mounted.current) setActionError(message(error));
    } finally {
      pending.current = false;
      if (mounted.current) setAction(null);
    }
  };

  return (
    <dialog
      className="spec-catalog-dialog"
      ref={dialog}
      aria-modal="true"
      aria-labelledby="uarch-dialog-title"
      aria-describedby="uarch-dialog-description"
      onCancel={(event) => {
        if (pending.current) event.preventDefault();
        else onClose();
      }}
    >
      <header className="spec-catalog-header">
        <div>
          <h2 id="uarch-dialog-title">Change uArch implementation</h2>
          <p id="uarch-dialog-description">
            Switch instance <code>{instanceName}</code> to another verified uArch implementation under the same Functional Component contract.
          </p>
        </div>
        <button
          aria-label="Close uArch switcher"
          className="spec-catalog-close"
          type="button"
          disabled={busy}
          onClick={() => {
            if (!pending.current) onClose();
          }}
        >
          ×
        </button>
      </header>
      <div className="spec-catalog-detail-scroll">
        {!eligible ? (
          <div className="spec-catalog-error" role="alert">
            <p>
              Instance <code>{instanceName}</code> does not reference an unmodified catalog Component with a Functional Component contract and cannot switch uArch implementations automatically.
            </p>
          </div>
        ) : loadError ? (
          <div className="spec-catalog-error" role="alert">
            <p>{loadError}</p>
          </div>
        ) : loading || !fcDetail ? (
          <p className="spec-catalog-muted" role="status">
            Loading Functional Component contract and uArch implementations…
          </p>
        ) : (
          <>
            <div className="spec-catalog-badges">
              <span>Functional Component: {fcDetail.name}</span>
              <span>Contract v{fcDetail.contract_version}</span>
              <span>Current uArch: {currentImplId ?? "unknown"}</span>
              <span>Protocol: {fcDetail.contract.protocol || "none"}</span>
            </div>
            {instance?.parameter_values.length ? (
              <p className="spec-catalog-notice">
                Instance parameters to preserve:{" "}
                {instance.parameter_values.map(([name, val]) => `${name}=${val}`).join(", ")}
              </p>
            ) : null}

            {actionError && (
              <div className="spec-catalog-error" role="alert">
                <p>{actionError}</p>
                {staleSpec && (
                  <button type="button" disabled={busy} onClick={() => void refresh()}>
                    Refresh Spec
                  </button>
                )}
              </div>
            )}

            {preview && previewKey === inputsKey && (
              <section className="spec-catalog-preview" aria-label="Replacement preview">
                <h4>Replacement preview</h4>
                <p role="status">
                  Ready to switch <code>{preview.instance_name}</code> from <code>{preview.from_component_vlnv}</code> to{" "}
                  <code>{preview.target_component_vlnv}</code>.
                </p>
                <p>
                  {preview.import_required
                    ? "Target uArch Component release will be imported into this Spec automatically."
                    : "Existing uArch Component definition in this Spec will be reused."}
                </p>
                <p>
                  Preserved connections: {preview.preserved_connections_count} · Preserved parameters:{" "}
                  {Object.entries(preview.preserved_parameter_values)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(", ") || "Default"}
                </p>
              </section>
            )}

            <section className="spec-catalog-section" aria-label="Available uArch implementations">
              <h4>
                uArch Implementations <span>{fcDetail.implementations.length}</span>
              </h4>
              <div className="spec-catalog-impl-list" role="radiogroup" aria-label="Target uArch implementation">
                {fcDetail.implementations.map((impl) => {
                  const isCurrent = impl.id === currentImplId;
                  const isSelected = targetImplId === impl.id;
                  return (
                    <label className="spec-catalog-impl-option" data-selected={isSelected} key={impl.id}>
                      <input
                        type="radio"
                        name="target-uarch-impl"
                        checked={isSelected}
                        disabled={busy || isCurrent}
                        onChange={() => {
                          setTargetImplId(impl.id);
                          setPreview(null);
                          setPreviewKey("");
                          setActionError("");
                        }}
                      />
                      <div>
                        <div className="spec-catalog-impl-title">
                          <strong>{impl.name}</strong>
                          {impl.is_default && <span className="spec-catalog-badge-default">Default</span>}
                          {isCurrent && <span className="spec-catalog-badge-default">Current</span>}
                        </div>
                        <p className="spec-catalog-impl-meta">
                          <code>{impl.release.id}</code> v{impl.release.version} · {impl.functional_status.replaceAll("_", " ")} · {impl.notes}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>
      <footer className="spec-catalog-footer">
        <p>
          <strong>{instanceName}</strong>
          <span>{selectedImpl ? `Target: ${selectedImpl.name} (${selectedImpl.release.id})` : "Choose an alternative uArch implementation"}</span>
        </p>
        <div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!pending.current) onClose();
            }}
          >
            Cancel
          </button>
          {eligible && (
            <button
              className="spec-catalog-primary"
              type="button"
              disabled={busy || loading || !selectedImpl || isSameAsCurrent}
              onClick={() => void (canApply ? apply() : review())}
            >
              {action === "apply" ? "Switching…" : action === "review" ? "Checking…" : action === "refresh" ? "Refreshing…" : canApply ? "Apply uArch swap" : "Review swap"}
            </button>
          )}
        </div>
      </footer>
    </dialog>
  );
}
