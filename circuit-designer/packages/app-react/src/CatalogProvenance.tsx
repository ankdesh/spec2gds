import { useEffect, useState } from "react";
import type { CircuitCatalogFunctionalComponentDetail, ComponentDefinition } from "@spec2gds/circuit-core";
import type { CircuitSourceCatalogAdapter } from "./adapters";

export interface CatalogComponentProvenance {
  catalogKey?: string;
  catalogVersion?: string;
  functionalComponentId?: string;
  functionalComponentName?: string;
  implementationId?: string;
  implementationName?: string;
  implementationType?: string;
  contractVersion?: string;
  category?: string;
  functionalStatus?: string;
  selectedViaDefault?: boolean;
}

function scalarString(properties: Record<string, unknown>, key: string): string | undefined {
  const value = properties[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Read Spec Catalog provenance scalars attached by the Spec adapter. */
export function extractCatalogProvenance(component?: ComponentDefinition): CatalogComponentProvenance | null {
  const props = component?.appearance?.properties;
  if (!props) return null;
  const catalogKey = scalarString(props, "catalog_key");
  const functionalComponentId = scalarString(props, "functional_component_id");
  const implementationId = scalarString(props, "implementation_id");
  if (!catalogKey && !functionalComponentId && !implementationId) {
    return null;
  }
  return {
    catalogKey,
    catalogVersion: scalarString(props, "catalog_version"),
    functionalComponentId,
    functionalComponentName: scalarString(props, "functional_component_name"),
    implementationId,
    implementationName: scalarString(props, "catalog_impl_name"),
    implementationType: scalarString(props, "catalog_impl_type"),
    contractVersion: scalarString(props, "contract_version"),
    category: scalarString(props, "catalog_category"),
    functionalStatus: scalarString(props, "functional_status"),
    selectedViaDefault: typeof props.selected_via_default === "boolean" ? props.selected_via_default : undefined,
  };
}

export function formatCatalogStatusLabel(status?: string): { tone: "pass" | "fail" | "incomplete" | "unreported"; label: string } {
  switch (status) {
    case "reported_pass":
    case "reported_passing":
      return { tone: "pass", label: "Verified Passing" };
    case "reported_fail":
    case "reported_failing":
      return { tone: "fail", label: "Failing" };
    case "reported_incomplete":
      return { tone: "incomplete", label: "Incomplete" };
    default:
      return { tone: "unreported", label: status || "Unreported" };
  }
}

export function CatalogProvenance({
  component,
  mode,
  documentId,
  catalogAdapter,
  catalogUiUrl,
}: {
  component?: ComponentDefinition;
  mode: "inspector" | "detail";
  documentId?: string;
  catalogAdapter?: CircuitSourceCatalogAdapter;
  catalogUiUrl?: string;
}) {
  const provenance = extractCatalogProvenance(component);
  const [fcDetail, setFcDetail] = useState<CircuitCatalogFunctionalComponentDetail | null>(null);

  useEffect(() => {
    setFcDetail(null);
    const fcId = provenance?.functionalComponentId;
    if (mode !== "detail" || !fcId || !documentId || !catalogAdapter) return;
    let active = true;
    void catalogAdapter.getFunctionalComponent(documentId, fcId)
      .then((detail) => { if (active) setFcDetail(detail); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [mode, documentId, catalogAdapter, provenance?.functionalComponentId]);

  if (!provenance) return null;
  const status = formatCatalogStatusLabel(provenance.functionalStatus);
  const fcDisplay = provenance.functionalComponentName || provenance.functionalComponentId;
  const implDisplay = provenance.implementationName || provenance.implementationId;
  const contractSummary = fcDetail?.summary || (typeof fcDetail?.contract?.behavior === "string" ? fcDetail.contract.behavior : undefined);

  if (mode === "inspector") {
    return (
      <section className="cd-catalog-provenance cd-catalog-provenance--compact" aria-label="Catalog provenance">
        <div className="cd-catalog-provenance__head">
          <span>Spec Catalog</span>
          <span className={`cd-catalog-badge cd-catalog-badge--${status.tone}`}>{status.label}</span>
        </div>
        {fcDisplay && (
          <p className="cd-catalog-provenance__line">
            <strong>Functional Component:</strong> {fcDisplay}
            {provenance.contractVersion ? ` (contract v${provenance.contractVersion})` : ""}
          </p>
        )}
        {(implDisplay || provenance.catalogVersion) && (
          <p className="cd-catalog-provenance__line">
            <strong>uArch Implementation:</strong> {implDisplay ?? "Release"}
            {provenance.catalogVersion ? ` · v${provenance.catalogVersion}` : ""}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="cd-catalog-provenance" aria-label="Spec Catalog provenance">
      <div className="cd-catalog-provenance__head">
        <h3>Spec Catalog provenance</h3>
        <span className={`cd-catalog-badge cd-catalog-badge--${status.tone}`}>{status.label}</span>
      </div>
      <dl className="cd-catalog-provenance__grid">
        {fcDisplay && <>
          <dt>Functional Component</dt>
          <dd>{fcDisplay}{provenance.contractVersion ? ` · Contract v${provenance.contractVersion}` : ""}</dd>
        </>}
        {implDisplay && <>
          <dt>uArch Implementation</dt>
          <dd>
            {implDisplay}
            {provenance.implementationType ? ` (${provenance.implementationType})` : ""}
            {provenance.selectedViaDefault ? " · default" : ""}
          </dd>
        </>}
        {provenance.catalogVersion && <>
          <dt>Release version</dt>
          <dd>{provenance.catalogVersion}</dd>
        </>}
        {provenance.category && <>
          <dt>Category</dt>
          <dd>{provenance.category}</dd>
        </>}
        {provenance.catalogKey && <>
          <dt>Catalog key</dt>
          <dd><code>{provenance.catalogKey}</code></dd>
        </>}
      </dl>
      {contractSummary && (
        <p className="cd-catalog-provenance__summary">{contractSummary}</p>
      )}
      {catalogUiUrl && (
        <p className="cd-catalog-provenance__link">
          <a href={catalogUiUrl} target="_blank" rel="noopener noreferrer">Open Spec Catalog ↗</a>
        </p>
      )}
    </section>
  );
}
