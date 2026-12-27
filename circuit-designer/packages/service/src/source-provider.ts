/** Authenticated callback bridge to the source owner for projected circuits.
 * Circuit preview and source preview have different validation scopes. Only an
 * explicit source commit may save the package; failed responses preserve the
 * authored base revision so callers cannot treat uncertainty as a fresh save. */
import {
  CircuitBackendError,
  type CircuitCatalogImportResponse,
  type CircuitDocument,
  type CircuitOperationBatch,
  type CircuitSourceBindingV1,
  type CircuitSourceSyncResult,
  type SystemVerilogSave,
  type SystemVerilogSection,
} from "@spec2gds/circuit-core";

export type { CircuitSourceBindingV1, CircuitSourceSyncResult } from "@spec2gds/circuit-core";

export interface SourceBindingRegistration {
  binding: CircuitSourceBindingV1;
  callback_url: string;
  token: string;
  allow_non_loopback?: boolean;
  recovery?: { expected_lease_id: string; owner_id: string };
}

export interface CircuitSourceSyncRequest {
  request_id: string;
  base_source_revision_hash: string;
  candidate_document: CircuitDocument;
}

export class HttpSourceDesignProvider {
  constructor(
    private readonly callback: URL,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async browseCatalog(pathAndQuery: string): Promise<Record<string, unknown>> {
    return this.requestCatalogJson(`catalog/${pathAndQuery}`, {
      method: "GET",
      failureContext: "from catalog",
    });
  }

  async importCatalog(
    _binding: CircuitSourceBindingV1,
    body: { request_id: string; base_source_revision_hash: string; commit: boolean; request: Record<string, unknown> },
  ): Promise<CircuitCatalogImportResponse> {
    return await this.requestCatalogJson("catalog/import", {
      method: "POST",
      body,
      failureContext: "during catalog import",
    }) as unknown as CircuitCatalogImportResponse;
  }

  private async requestCatalogJson(
    relativePath: string,
    options: { method: "GET" | "POST"; body?: Record<string, unknown>; failureContext: string },
  ): Promise<Record<string, unknown>> {
    const endpoint = new URL(relativePath, `${this.callback.toString().replace(/\/?$/, "/")}`);
    const response = await this.fetchImpl(endpoint, {
      method: options.method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        Accept: "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    const payload = await response.json().catch(() => undefined) as Record<string, unknown> | undefined;
    if (!response.ok || !payload) {
      const detail = typeof payload?.detail === "string"
        ? payload.detail
        : Array.isArray(payload?.detail)
          ? payload.detail.map((d) => (d && typeof d === "object" && "msg" in d ? String(d.msg) : JSON.stringify(d))).join("; ")
          : `Spec service returned HTTP ${response.status} ${options.failureContext}.`;
      throw new CircuitBackendError("provider_failed", detail);
    }
    return payload;
  }

  async status(): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(new URL("status", `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST", headers: { Authorization: `Bearer ${this.token}` },
    });
    if (response.status === 423) return { mode: "read_only" };
    if (!response.ok) throw new Error(`Spec edit status returned HTTP ${response.status}.`);
    return await response.json() as Record<string, unknown>;
  }

  async renew(): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(new URL("renew", `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST", headers: { Authorization: `Bearer ${this.token}` },
    });
    if (response.status === 423) {
      const payload = await response.json().catch(() => undefined) as { detail?: { holder?: unknown } } | undefined;
      return { mode: "read_only", ...(payload?.detail && "holder" in payload.detail ? { holder: payload.detail.holder } : {}) };
    }
    if (!response.ok) throw new Error(`Spec edit access returned HTTP ${response.status}.`);
    return await response.json() as Record<string, unknown>;
  }

  async release(): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(new URL("release", `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST", headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!response.ok) throw new Error(`Spec edit release returned HTTP ${response.status}.`);
    return await response.json() as Record<string, unknown>;
  }

  async takeover(expectedContextFence?: string | null): Promise<{ status: number; payload: Record<string, unknown> }> {
    const response = await this.fetchImpl(new URL("takeover", `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ expected_context_fence: expectedContextFence ?? null }),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.status === 409) return { status: 409, payload };
    if (!response.ok) throw new Error(`Spec edit takeover returned HTTP ${response.status}.`);
    return { status: response.status, payload };
  }

  verifyComponent(binding: CircuitSourceBindingV1, componentId?: string): Promise<Response> {
    return this.fetchImpl(new URL("verify", `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({
        base_source_revision_hash: binding.base_source_revision_hash,
        ...(componentId ? { component_id: componentId } : {}),
      }),
    });
  }

  resolveComponent(route: "component-implementation"): Promise<Response> {
    return this.fetchImpl(new URL(route, `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({}),
    });
  }

  resolveInstance(binding: CircuitSourceBindingV1, instanceId: string, route: "child-design" | "instance-implementation"): Promise<Response> {
    return this.fetchImpl(new URL(route, `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ instance_id: instanceId, base_source_revision_hash: binding.base_source_revision_hash }),
    });
  }

  resolve(binding: CircuitSourceBindingV1): Promise<CircuitSourceSyncResult> {
    return this.call("resolve", {
      request_id: `resolve:${Date.now()}`,
      base_source_revision_hash: binding.base_source_revision_hash,
    });
  }

  transition(binding: CircuitSourceBindingV1, action: "prepare" | "discard", requestId: string): Promise<CircuitSourceSyncResult> {
    return this.call(`internal-design/${action}`, { request_id: requestId, base_source_revision_hash: binding.base_source_revision_hash });
  }

  preview(binding: CircuitSourceBindingV1, requestId: string, candidate: CircuitDocument, svDisposition?: "retain_narrative" | "remove"): Promise<CircuitSourceSyncResult> {
    return this.call("preview", {
      request_id: requestId,
      base_source_revision_hash: binding.base_source_revision_hash,
      candidate_document: candidate,
      ...(svDisposition ? { sv_disposition: svDisposition } : {}),
    });
  }

  commit(binding: CircuitSourceBindingV1, requestId: string, candidate: CircuitDocument, svDisposition?: "retain_narrative" | "remove", sharedInterfaceApproval?: string): Promise<CircuitSourceSyncResult> {
    return this.call("commit", {
      request_id: requestId,
      base_source_revision_hash: binding.base_source_revision_hash,
      candidate_document: candidate,
      ...(sharedInterfaceApproval ? { shared_interface_approval: sharedInterfaceApproval } : {}),
      ...(svDisposition ? { sv_disposition: svDisposition } : {}),
    });
  }

  saveSystemVerilog(request: Omit<SystemVerilogSave, "lease_id">) {
    return this.call("systemverilog", request, true);
  }

  private async call(action: string, body: Record<string, unknown> | Omit<SystemVerilogSave, "lease_id">, preserveUncertainty = false): Promise<CircuitSourceSyncResult & { section?: SystemVerilogSection }> {
    const response = await this.fetchImpl(new URL(action, `${this.callback.toString().replace(/\/?$/, "/")}`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
    });
    const value = await response.json().catch(() => undefined) as (CircuitSourceSyncResult & { section?: SystemVerilogSection }) | undefined;
    if (!response.ok || !value || typeof value.accepted !== "boolean" || typeof value.source_revision_hash !== "string") {
      if (preserveUncertainty) throw new Error("Could not confirm the SystemVerilog save from the Spec service.");
      return {
        accepted: false,
        source_revision_hash: body.base_source_revision_hash as string,
        diagnostics: [{
          severity: "error",
          code: response.status === 409 ? "source_revision_conflict" : "source_provider_http_error",
          message: `Source provider returned HTTP ${response.status}.`,
        }],
      };
    }
    return value;
  }
}

export interface StoredSourceBinding {
  binding: CircuitSourceBindingV1;
  provider: HttpSourceDesignProvider;
}

export interface SourceCommitBody {
  batch: CircuitOperationBatch;
  lease_id: string;
  proposal_id?: string;
  shared_interface_approval?: string;
  sv_disposition?: "retain_narrative" | "remove";
}
