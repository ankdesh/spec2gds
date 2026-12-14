import { useEffect, useRef, useState } from "react";
import type {
  CircuitCatalogCapabilities,
  CircuitCatalogComponentSummary,
  CircuitCatalogFunctionalComponentDetail,
  CircuitCatalogFunctionalComponentItem,
  CircuitCatalogImportPreview,
  CircuitCatalogImportRequestPayload,
  CircuitCatalogVersionDetails,
} from "@spec2gds/circuit-core";
import type {
  CircuitSourceCatalogAdapter,
  CircuitSourceCatalogImportClientResult,
} from "./adapters";
import { browserRandomUuid } from "./browser-id";
import { formatCatalogStatusLabel } from "./CatalogProvenance";
import { CircuitModal } from "./CircuitDialogs";
import { MarkdownText } from "./MarkdownText";

type BrowseMode = "hierarchy" | "releases";
const PAGE_LIMIT = 12;

export function SourceCatalogImportDialog({
  documentId,
  catalogAdapter,
  importBlockedReason,
  onClose,
  onCommitImport,
}: {
  documentId: string;
  catalogAdapter: CircuitSourceCatalogAdapter;
  importBlockedReason?: string;
  onClose: () => void;
  onCommitImport: (
    requestId: string,
    payload: CircuitCatalogImportRequestPayload,
  ) => Promise<CircuitSourceCatalogImportClientResult>;
}) {
  const [capabilities, setCapabilities] = useState<CircuitCatalogCapabilities | null>(null);
  const [mode, setMode] = useState<BrowseMode>("hierarchy");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [offset, setOffset] = useState(0);

  const [fcItems, setFcItems] = useState<CircuitCatalogFunctionalComponentItem[]>([]);
  const [releaseItems, setReleaseItems] = useState<CircuitCatalogComponentSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState("");

  const [selectedFcId, setSelectedFcId] = useState("");
  const [fcDetail, setFcDetail] = useState<CircuitCatalogFunctionalComponentDetail | null>(null);
  const [selectedImplId, setSelectedImplId] = useState("");

  const [selectedKey, setSelectedKey] = useState("");
  const [version, setVersion] = useState("");
  const [versions, setVersions] = useState<string[]>([]);
  const [versionDetails, setVersionDetails] = useState<CircuitCatalogVersionDetails | null>(null);
  const [detailError, setDetailError] = useState("");

  const [preview, setPreview] = useState<CircuitCatalogImportPreview | null>(null);
  const [previewKey, setPreviewKey] = useState("");
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [renamedCopy, setRenamedCopy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");

  const listSeq = useRef(0);
  const fcSeq = useRef(0);
  const versionSeq = useRef(0);
  const previewSeq = useRef(0);

  useEffect(() => {
    let active = true;
    void catalogAdapter.capabilities(documentId)
      .then((caps) => {
        if (!active) return;
        setCapabilities(caps);
        if (caps.hierarchy_supported === false) {
          setMode("releases");
        }
      })
      .catch(() => {
        if (active) setCapabilities({ hierarchy_supported: true });
      });
    return () => { active = false; };
  }, [catalogAdapter, documentId]);

  const categories = mode === "hierarchy"
    ? (capabilities?.hierarchy_categories ?? capabilities?.categories ?? [])
    : (capabilities?.exact_release_categories ?? capabilities?.categories ?? []);

  useEffect(() => {
    const seq = ++listSeq.current;
    setLoadingList(true);
    setListError("");
    const load = async () => {
      if (mode === "hierarchy") {
        const res = await catalogAdapter.listFunctionalComponents(documentId, {
          q: q.trim() || undefined,
          category: category || undefined,
          limit: PAGE_LIMIT,
          offset,
        });
        if (listSeq.current !== seq) return;
        setFcItems(res.items);
        setTotal(res.total);
        if (!res.items.some((item) => item.id === selectedFcId)) {
          setSelectedFcId(res.items[0]?.id ?? "");
        }
      } else {
        const res = await catalogAdapter.listComponents(documentId, {
          q: q.trim() || undefined,
          category: category || undefined,
          limit: PAGE_LIMIT,
          offset,
        });
        if (listSeq.current !== seq) return;
        setReleaseItems(res.items);
        setTotal(res.total);
        if (!res.items.some((item) => item.key === selectedKey)) {
          setSelectedKey(res.items[0]?.key ?? "");
        }
      }
    };
    void load()
      .catch((reason) => {
        if (listSeq.current === seq) {
          setListError(reason instanceof Error ? reason.message : String(reason));
        }
      })
      .finally(() => {
        if (listSeq.current === seq) setLoadingList(false);
      });
  }, [catalogAdapter, documentId, mode, q, category, offset]);

  useEffect(() => {
    if (mode !== "hierarchy" || !selectedFcId) {
      if (mode === "hierarchy") {
        setFcDetail(null);
        setSelectedImplId("");
      }
      return;
    }
    const seq = ++fcSeq.current;
    setDetailError("");
    void catalogAdapter.getFunctionalComponent(documentId, selectedFcId)
      .then((detail) => {
        if (fcSeq.current !== seq) return;
        setFcDetail(detail);
        const preferred = detail.implementations.find((item) => item.is_default) ?? detail.implementations[0];
        setSelectedImplId(preferred?.id ?? "");
        setSelectedKey(preferred?.release.key ?? "");
        setVersion(preferred?.release.version ?? "");
        setVersions(preferred ? [preferred.release.version] : []);
      })
      .catch((reason) => {
        if (fcSeq.current === seq) {
          setDetailError(reason instanceof Error ? reason.message : String(reason));
        }
      });
  }, [catalogAdapter, documentId, mode, selectedFcId]);

  const activeImpl = mode === "hierarchy" && fcDetail
    ? fcDetail.implementations.find((item) => item.id === selectedImplId) ?? fcDetail.implementations[0]
    : undefined;

  useEffect(() => {
    if (mode !== "hierarchy" || !activeImpl) return;
    setSelectedKey(activeImpl.release.key);
    setVersion(activeImpl.release.version);
    setVersions([activeImpl.release.version]);
  }, [mode, activeImpl?.release.key, activeImpl?.release.version]);

  useEffect(() => {
    if (mode !== "releases" || !selectedKey) {
      if (mode === "releases") {
        setVersions([]);
        setVersion("");
        setVersionDetails(null);
      }
      return;
    }
    const seq = ++fcSeq.current;
    setDetailError("");
    void catalogAdapter.getComponent(documentId, selectedKey)
      .then((comp) => {
        if (fcSeq.current !== seq) return;
        const available = comp.versions.map((item) => ("version" in item ? item.version : String(item)));
        setVersions(available);
        setVersion((current) => (available.includes(current) ? current : available[0] || ""));
      })
      .catch((reason) => {
        if (fcSeq.current === seq) {
          setDetailError(reason instanceof Error ? reason.message : String(reason));
        }
      });
  }, [catalogAdapter, documentId, mode, selectedKey]);

  useEffect(() => {
    if (!selectedKey || !version) {
      setVersionDetails(null);
      return;
    }
    const seq = ++versionSeq.current;
    setDetailError("");
    void catalogAdapter.getVersion(documentId, selectedKey, version)
      .then((details) => {
        if (versionSeq.current !== seq) return;
        setVersionDetails(details);
        setRenames({});
        setRenamedCopy(false);
        setImportError("");
      })
      .catch((reason) => {
        if (versionSeq.current === seq) {
          setVersionDetails(null);
          setDetailError(reason instanceof Error ? reason.message : String(reason));
        }
      });
  }, [catalogAdapter, documentId, selectedKey, version]);

  const activeRequest: CircuitCatalogImportRequestPayload | null = versionDetails
    ? {
        component_key: versionDetails.key,
        version: versionDetails.version,
        package_sha256: versionDetails.package_sha256,
        expected_source_revision_hash: "",
        renames,
        renamed_copy: renamedCopy,
        ...(mode === "hierarchy" && fcDetail && activeImpl
          ? {
              functional_component_id: fcDetail.id,
              contract_version: fcDetail.contract_version,
              implementation_id: activeImpl.id,
              selected_via_default: activeImpl.is_default,
            }
          : {}),
      }
    : null;

  const requestKey = JSON.stringify(activeRequest);

  useEffect(() => {
    if (!activeRequest) {
      setPreview(null);
      setPreviewKey("");
      return;
    }
    const seq = ++previewSeq.current;
    const keySnapshot = requestKey;
    void catalogAdapter.previewImport(documentId, `preview_${browserRandomUuid()}`, activeRequest)
      .then((res) => {
        if (previewSeq.current !== seq) return;
        if (res.preview) {
          setPreview(res.preview);
          setPreviewKey(keySnapshot);
        } else if (!res.accepted) {
          setPreview(null);
          setImportError(res.diagnostics.map((d) => d.message).join(" · ") || "Could not review catalog import.");
        }
      })
      .catch((reason) => {
        if (previewSeq.current === seq) {
          setPreview(null);
          setImportError(reason instanceof Error ? reason.message : String(reason));
        }
      });
  }, [catalogAdapter, documentId, requestKey]);

  const canImport = Boolean(
    !importing
    && !importBlockedReason
    && activeRequest
    && preview?.can_import
    && previewKey === requestKey,
  );

  async function handleImport(): Promise<void> {
    if (!activeRequest || !canImport) return;
    setImporting(true);
    setImportError("");
    try {
      const result = await onCommitImport(`import_${browserRandomUuid()}`, activeRequest);
      if (!result.accepted) {
        if (result.preview) {
          setPreview(result.preview);
          setPreviewKey(requestKey);
        }
        setImportError(result.diagnostics.map((d) => d.message).join(" · ") || "Catalog import could not be committed.");
      }
    } catch (reason) {
      setImportError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setImporting(false);
    }
  }

  return (
    <CircuitModal onClose={onClose} title="Import from Spec Catalog">
      <div className="cd-source-catalog">
        <div className="cd-source-catalog__toolbar">
          {capabilities?.hierarchy_supported !== false && (
            <div className="cd-source-catalog__modes" role="group" aria-label="Catalog view mode">
              <button
                type="button"
                className={mode === "hierarchy" ? "primary" : undefined}
                aria-pressed={mode === "hierarchy"}
                onClick={() => { setMode("hierarchy"); setOffset(0); setCategory(""); }}
              >
                Functional Components
              </button>
              <button
                type="button"
                className={mode === "releases" ? "primary" : undefined}
                aria-pressed={mode === "releases"}
                onClick={() => { setMode("releases"); setOffset(0); setCategory(""); }}
              >
                All releases
              </button>
            </div>
          )}
          <input
            type="search"
            value={q}
            onChange={(event) => { setQ(event.target.value); setOffset(0); }}
            placeholder={mode === "hierarchy" ? "Search Functional Components…" : "Search releases…"}
            aria-label="Search Spec Catalog"
          />
          <select
            value={category}
            onChange={(event) => { setCategory(event.target.value); setOffset(0); }}
            aria-label="Filter by category"
          >
            <option value="">All categories</option>
            {categories.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
          </select>
        </div>

        <div className="cd-source-catalog__body">
          <div className="cd-source-catalog__list">
            {loadingList && <p>Loading catalog…</p>}
            {listError && <p role="alert">{listError}</p>}
            {!loadingList && !listError && mode === "hierarchy" && fcItems.map((fc) => {
              const badge = formatCatalogStatusLabel(fc.default_release?.functional_status ?? undefined);
              return (
                <button
                  key={fc.id}
                  type="button"
                  className={`cd-source-catalog__item${fc.id === selectedFcId ? " is-selected" : ""}`}
                  onClick={() => setSelectedFcId(fc.id)}
                >
                  <strong>{fc.name}</strong>
                  <span>{fc.category} · {fc.implementation_count} uArch · {badge.label}</span>
                </button>
              );
            })}
            {!loadingList && !listError && mode === "releases" && releaseItems.map((comp) => {
              const badge = formatCatalogStatusLabel(comp.functional_status);
              return (
                <button
                  key={comp.key}
                  type="button"
                  className={`cd-source-catalog__item${comp.key === selectedKey ? " is-selected" : ""}`}
                  onClick={() => setSelectedKey(comp.key)}
                >
                  <strong>{comp.id}</strong>
                  <span>{comp.category} · v{comp.version} · {badge.label}</span>
                </button>
              );
            })}
            {!loadingList && !listError && total === 0 && <p>No matching Components found.</p>}
            {total > PAGE_LIMIT && (
              <div className="cd-source-catalog__pager">
                <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}>Previous</button>
                <span>{offset + 1}–{Math.min(offset + PAGE_LIMIT, total)} of {total}</span>
                <button type="button" disabled={offset + PAGE_LIMIT >= total} onClick={() => setOffset(offset + PAGE_LIMIT)}>Next</button>
              </div>
            )}
          </div>

          <div className="cd-source-catalog__detail">
            {detailError && <p role="alert">{detailError}</p>}
            {mode === "hierarchy" && fcDetail && (
              <>
                <header>
                  <h3>{fcDetail.name}</h3>
                  <p>{fcDetail.category} · Contract v{fcDetail.contract_version}</p>
                  {fcDetail.summary && <MarkdownText className="cd-source-catalog__markdown" content={fcDetail.summary} />}
                </header>
                {fcDetail.narrative && (
                  <details>
                    <summary>Narrative &amp; usage</summary>
                    <MarkdownText className="cd-source-catalog__markdown" content={fcDetail.narrative} />
                  </details>
                )}
                <fieldset className="cd-source-catalog__impls">
                  <legend>Select uArch Implementation</legend>
                  {fcDetail.implementations.map((impl) => {
                    const badge = formatCatalogStatusLabel(impl.functional_status);
                    return (
                      <label key={impl.id} className="cd-source-catalog__impl">
                        <input
                          type="radio"
                          name="cd-uarch-impl"
                          checked={impl.id === (activeImpl?.id ?? "")}
                          onChange={() => setSelectedImplId(impl.id)}
                        />
                        <span>
                          <strong>{impl.name}</strong>{impl.is_default ? " (default)" : ""} — v{impl.release.version} · {badge.label}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              </>
            )}

            {mode === "releases" && versionDetails && (
              <header>
                <h3>{versionDetails.id}</h3>
                {versions.length > 1 && (
                  <label>
                    Version
                    <select value={version} onChange={(event) => setVersion(event.target.value)}>
                      {versions.map((ver) => <option key={ver} value={ver}>{ver}</option>)}
                    </select>
                  </label>
                )}
                {versionDetails.summary && <MarkdownText className="cd-source-catalog__markdown" content={versionDetails.summary} />}
              </header>
            )}

            {versionDetails?.ports && versionDetails.ports.length > 0 && (
              <details open>
                <summary>Ports ({versionDetails.ports.length})</summary>
                <ul className="catalog-ports">
                  {versionDetails.ports.map((port) => (
                    <li key={port.name}>
                      <strong>{port.name}</strong>
                      <span>{port.direction} · {port.width ?? 1} bit</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {preview && (preview.conflicts?.length ?? 0) > 0 && (
              <section className="cd-source-catalog__conflicts">
                <p role="alert">Name conflict detected in the Spec. Rename conflicting entities or import a renamed copy:</p>
                {preview.conflicts.map((conflict) => (
                  <label key={conflict.entity_id}>
                    Rename {conflict.name}
                    <input
                      value={renames[conflict.entity_id] ?? ""}
                      placeholder={`New name for ${conflict.name}`}
                      onChange={(event) => setRenames((current) => ({ ...current, [conflict.entity_id]: event.target.value }))}
                    />
                  </label>
                ))}
                <label className="cd-source-catalog__checkbox">
                  <input
                    type="checkbox"
                    checked={renamedCopy}
                    onChange={(event) => setRenamedCopy(event.target.checked)}
                  />
                  <span>Import renamed copy even if identical</span>
                </label>
              </section>
            )}

            {preview?.warnings && preview.warnings.length > 0 && (
              <ul className="cd-source-catalog__warnings">
                {preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            )}

            {preview?.reused && (
              <p>This Component release is already present in the Spec; importing will select it in the Circuit palette.</p>
            )}
          </div>
        </div>

        {importBlockedReason && <p role="alert">{importBlockedReason}</p>}
        {importError && <p role="alert">{importError}</p>}

        <div className="circuit-dialog__actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="primary"
            disabled={!canImport}
            onClick={() => void handleImport()}
          >
            {importing ? "Importing…" : preview?.reused ? "Use existing in Spec" : "Import into Spec"}
          </button>
        </div>
      </div>
    </CircuitModal>
  );
}
