import { assistantActions, integrationMetadata } from "../src/assistant-integration";
import { afterEach, describe, expect, it } from "vitest";
import { CircuitDraft, simpleDocumentFixture } from "@spec2gds/circuit-core";
import { CircuitDesignerService } from "../src/server";
import { EphemeralCircuitSessionBackend } from "../src/session-backend";
import { StructuredLogger } from "@spec2gds/observability/node";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

let service: CircuitDesignerService | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
});

describe("Circuit Designer REST service", () => {
  it("exports integration metadata without an open document or Spec service", async () => {
    service = new CircuitDesignerService();
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    const response = await fetch(`${base}/assistant/integration-metadata`);
    expect(response.status).toBe(200);
    const metadata = await response.json();
    expect(metadata).toEqual(integrationMetadata());
    expect(metadata.service_kind).toBe("circuit");
    const fixture = JSON.parse(readFileSync(new URL("../../../../ai-assistant/tests/fixtures/circuit-integration-metadata.json", import.meta.url), "utf8"));
    expect(metadata).toEqual(fixture);
    for (const action of Object.values(assistantActions)) {
      const path = action.path.replace(/\{\w+\}/g, "missing");
      const result = await fetch(base + path, { method: action.method,
        ...(action.method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}) });
      const body = await result.text();
      expect(body).not.toContain("Unknown endpoint.");
    }
  });

  it("resolves document names through this owner and rejects unknown choices", async () => {
    const document = simpleDocumentFixture();
    document.label = "Straße timer";
    service = new CircuitDesignerService({ backend: new EphemeralCircuitSessionBackend({ documents: [document] }) });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/resolve`;
    const selected = await fetch(`${base}?name=${encodeURIComponent("STRASSE timer")}`);
    expect(selected.status).toBe(200);
    expect(await selected.json()).toMatchObject({ document_id: document.document_id, label: "Straße timer" });
    const unknown = await fetch(`${base}?name=missing`);
    expect(unknown.status).toBe(422);
    expect(JSON.stringify(await unknown.json())).toContain("Straße timer");
    expect((await fetch(base)).status).toBe(422);
  });

  it("accepts browser events into the trusted combined-log contract", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "spec2gds-service-log-")), "combined.jsonl");
    const logger = new StructuredLogger("circuit-designer", {
      enabled: true, level: "debug", file, maxBytes: 100_000,
      viewerHost: "127.0.0.1", viewerPort: 6014,
    });
    service = new CircuitDesignerService({ logger });
    const port = await service.listen();
    const response = await fetch(`http://127.0.0.1:${port}/api/circuit-designer/v1/logs/events`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: "browser-1",
        events: [{ component: "canvas", event: "selected", message: "Selected block", details: { id: "producer_0" } }],
      }),
    });
    expect(response.status).toBe(204);
    const record = JSON.parse(readFileSync(file, "utf8"));
    expect(record).toMatchObject({ application: "circuit-designer", origin: "browser", session_id: "browser-1" });
  });

  it("boots without shared configuration and exposes portable capabilities", async () => {
    service = new CircuitDesignerService();
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;

    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({
      status: "ok",
      service: "circuit_designer",
    });
    expect(await (await fetch(`${base}/capabilities`)).json()).toMatchObject({
      schema_version: 1,
      service: "circuit_designer",
      capabilities: expect.arrayContaining(["canonical-documents", "source-bindings", "exports"]),
      integrations: { service_directory: false },
    });
    expect((await fetch(`${base}/services`)).status).toBe(404);
  });

  it("publishes a document-bound logical operation schema", async () => {
    service = new CircuitDesignerService({ backend: new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] }) });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/assistant/operation-schema`;
    const response = await fetch(`${base}?document_id=fixture_simple&scope=document`);
    expect(response.status).toBe(200);
    const contract = await response.json() as { schema_version: number; digest: string; operation_schema: { $schema: string; oneOf: unknown[]; $defs: Record<string, unknown> } };
    expect(contract.schema_version).toBe(1);
    expect(contract.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(contract.operation_schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(contract.operation_schema.oneOf).toHaveLength(14);
    expect(contract.operation_schema.$defs).not.toHaveProperty("SetInstanceGeometryOperation");
    expect(contract.operation_schema.$defs).toHaveProperty("AddInstanceOperation");
    expect((await fetch(`${base}?document_id=missing&scope=document`)).status).toBe(404);
    expect((await fetch(`${base}?document_id=fixture_simple&scope=entity`)).status).toBe(400);
  });

  it("retains the legacy service-directory endpoint when a host supplies one", async () => {
    const location = { service_url: "http://127.0.0.1:1", ui_url: "http://127.0.0.1:2" };
    const specLocation = { service_url: "http://172.24.32.126:6010", ui_url: "http://172.24.32.126:6010/editor" };
    service = new CircuitDesignerService({
      serviceDirectory: {
        schema_version: 2,
        services: { spec_editor: specLocation, circuit_designer: location, ai_assistant: location },
        logging: { enabled: false, level: "info" },
      },
    });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    expect(await (await fetch(`${base}/services`)).json()).toMatchObject({ services: { ai_assistant: location } });
    expect(await (await fetch(`${base}/capabilities`)).json()).toMatchObject({
      integrations: {
        service_directory: true,
        callback_provider_allowlist: ["172.24.32.126"],
      },
    });
  });

  it("loads defaults and atomically persists a shared preference file", async () => {
    const directory = mkdtempSync(join(tmpdir(), "spec2gds-preferences-"));
    const preferencesPath = join(directory, "nested", "preferences.json");
    service = new CircuitDesignerService({ preferencesPath });
    let port = await service.listen();
    let base = `http://127.0.0.1:${port}/api/circuit-designer/v1/preferences`;
    const initial = await (await fetch(base)).json() as {
      persisted: boolean;
      preferences: { ui: { inspector_open: boolean }; action_bindings: Record<string, { keyboard: string }> };
    };
    expect(initial.persisted).toBe(false);
    expect(initial.preferences.ui.inspector_open).toBe(false);
    expect(initial.preferences.action_bindings["new-document"].keyboard).toBe("Mod+N");

    const changed = {
      ...initial.preferences,
      ui: { inspector_open: true },
      action_bindings: {
        ...initial.preferences.action_bindings,
        "fit-circuit": { keyboard: "F", mouse: "none" },
      },
    };
    expect((await fetch(base, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed),
    })).status).toBe(200);
    expect(JSON.parse(readFileSync(preferencesPath, "utf8"))).toMatchObject(changed);
    expect(readdirSync(join(directory, "nested"))).toEqual(["preferences.json"]);

    await service.close();
    service = new CircuitDesignerService({ preferencesPath });
    port = await service.listen();
    base = `http://127.0.0.1:${port}/api/circuit-designer/v1/preferences`;
    const reloaded = await (await fetch(base)).json() as { persisted: boolean; preferences: typeof changed };
    expect(reloaded.persisted).toBe(true);
    expect(reloaded.preferences.ui.inspector_open).toBe(true);
    expect(reloaded.preferences.action_bindings["fit-circuit"].keyboard).toBe("F");
  });

  it("reports malformed and unsupported preference files without overwriting them", async () => {
    const directory = mkdtempSync(join(tmpdir(), "spec2gds-invalid-preferences-"));
    const preferencesPath = join(directory, "preferences.json");
    writeFileSync(preferencesPath, "{broken", "utf8");
    service = new CircuitDesignerService({ preferencesPath });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/preferences`;
    const malformed = await fetch(base);
    expect(malformed.status).toBe(400);
    expect((await malformed.json() as { message: string }).message).toContain("not valid JSON");
    expect(readFileSync(preferencesPath, "utf8")).toBe("{broken");

    const rejected = await fetch(base, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schema_version: 9, ui: {}, action_bindings: {} }),
    });
    expect(rejected.status).toBe(400);
    expect(readFileSync(preferencesPath, "utf8")).toBe("{broken");

    const oversized = await fetch(base, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schema_version: 1, padding: "x".repeat(262_144) }),
    });
    expect(oversized.status).toBe(400);
    expect((await oversized.json() as { message: string }).message).toContain("256 KiB");
    expect(readFileSync(preferencesPath, "utf8")).toBe("{broken");
  });

  it("uses ephemeral process memory by default", async () => {
    const document = simpleDocumentFixture();
    service = new CircuitDesignerService();
    let port = await service.listen();
    let base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    expect((await fetch(`${base}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: "ephemeral_1", document }),
    })).status).toBe(200);
    await service.close();

    service = new CircuitDesignerService();
    port = await service.listen();
    base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    expect((await fetch(`${base}/documents/${document.document_id}`)).status).toBe(404);
  });

  it("lists documents and creates a canonical empty document for assistant discovery", async () => {
    service = new CircuitDesignerService();
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    expect(await (await fetch(`${base}/documents`)).json()).toEqual({ documents: [] });

    const created = await fetch(`${base}/documents/empty`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_id: "assistant_design", label: "Assistant design" }),
    });
    expect(created.status).toBe(200);
    expect(await (await fetch(`${base}/documents`)).json()).toMatchObject({
      documents: [{ document_id: "assistant_design", label: "Assistant design" }],
    });
    expect(await (await fetch(`${base}/documents/assistant_design`)).json()).toMatchObject({
      document: { document_id: "assistant_design", label: "Assistant design" },
    });
  });

  it("creates, reads, commits, and maps revision conflicts", async () => {
    const backend = new EphemeralCircuitSessionBackend();
    service = new CircuitDesignerService({ backend });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1`;
    const document = simpleDocumentFixture();

    const created = await fetch(`${base}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: "create_1", document }),
    });
    expect(created.status).toBe(200);
    const snapshot = await (await fetch(`${base}/documents/fixture_simple`)).json() as { revision: string };
    expect(snapshot.revision).toBe("1");

    const conflict = await fetch(`${base}/documents/fixture_simple/operations/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch: {
          request_id: "move_1",
          expected_revision: "stale",
          operations: [{
            operation_id: "move",
            type: "set_instance_geometry",
            instance_id: "producer_0",
            geometry: { x: 10, y: 10, width: 180, height: 100 },
          }],
        },
      }),
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json() as { status: string }).status).toBe("conflict");
  });

  it("maps manual lock conflicts to HTTP 423", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    service = new CircuitDesignerService({ backend });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple`;
    const lease = await (await fetch(`${base}/lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner_id: "canvas" }),
    })).json() as { lease_id: string };
    expect(lease.lease_id).toBeTruthy();

    const locked = await fetch(`${base}/operations/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch: {
          request_id: "move_1",
          expected_revision: "1",
          operations: [{
            operation_id: "move",
            type: "set_instance_geometry",
            instance_id: "producer_0",
            geometry: { x: 10, y: 10, width: 180, height: 100 },
          }],
        },
      }),
    });
    expect(locked.status).toBe(423);
  });

  it("accepts a proposal create request and owns its server state", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    service = new CircuitDesignerService({
      backend,
      now: () => new Date("2026-07-30T00:00:00.000Z"),
    });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple`;
    const response = await fetch(`${base}/proposals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        proposal_id: "external_proposal",
        document_id: "fixture_simple",
        base_revision: "1",
        title: "Move the producer",
        summary: "A reviewable external change.",
        rationale: "Keep the blocks visually separated.",
        assumptions: ["The current revision is still active."],
        batch: {
          request_id: "external_batch",
          expected_revision: "1",
          operations: [{
            operation_id: "external_move",
            type: "set_instance_geometry",
            instance_id: "producer_0",
            geometry: { x: 60, y: 60, width: 180, height: 100 },
          }],
        },
        status: "accepted",
        diagnostics: [{ severity: "error", code: "forged", message: "ignore me" }],
        created_at: "forged",
      }),
    });
    expect(response.status).toBe(201);
    const proposal = await response.json() as {
      status: string;
      created_at: string;
      diagnostics: Array<{ code: string }>;
      assumptions: string[];
    };
    expect(proposal.status).toBe("pending");
    expect(proposal.created_at).not.toBe("forged");
    expect(proposal.diagnostics.map((item) => item.code)).not.toContain("forged");
    expect(proposal.assumptions).toEqual(["The current revision is still active."]);
  });

  it("rejects non-loopback provider callbacks by default", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    service = new CircuitDesignerService({ backend });
    const port = await service.listen();
    const response = await fetch(
      `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple/provider`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_url: "https://provider.example/child" }),
      },
    );
    expect(response.status).toBe(400);
    expect((await response.json() as { message: string }).message).toContain("not loopback");
  });

  it("commits source-bound drafts through the provider before replacing the session", async () => {
    let authorization = "";
    const providerCalls: string[] = [];
    let rejectNextCommit = true;
    const provider = createServer((request, response) => {
      authorization = String(request.headers.authorization ?? "");
      providerCalls.push(request.url ?? "");
      if (request.url === "/source/status") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ mode: "edit" }));
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { candidate_document: ReturnType<typeof simpleDocumentFixture> };
        response.setHeader("Content-Type", "application/json");
        if (request.url === "/source/resolve") {
          response.end(JSON.stringify({ accepted: true, source_revision_hash: "sha256:base", document: simpleDocumentFixture(), diagnostics: [] }));
          return;
        }
        if (request.url === "/source/commit" && rejectNextCommit) {
          rejectNextCommit = false;
          response.end(JSON.stringify({ accepted: false, source_revision_hash: "sha256:base", diagnostics: [] }));
          return;
        }
        response.end(JSON.stringify({
          accepted: true,
          source_revision_hash: "sha256:next",
          document: body.candidate_document,
          diagnostics: [],
        }));
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const providerAddress = provider.address();
    const providerPort = typeof providerAddress === "object" && providerAddress ? providerAddress.port : 0;
    try {
      const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
      service = new CircuitDesignerService({ backend });
      const port = await service.listen();
      const documentBase = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple`;
      expect((await fetch(`${documentBase}/source-binding`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_url: `http://127.0.0.1:${providerPort}/source/`,
          token: "secret-token",
          binding: {
            schema_version: 1,
            binding_id: "source_fixture",
            source_document_id: "spec_fixture",
            source_entity: { document_id: "spec_fixture", entity_id: "design_fixture", entity_kind: "design" },
            editable_design_id: "design_fixture",
            base_source_revision_hash: "sha256:base",
            writable: true,
            capabilities: ["topology", "layout"],
            omitted_bus_items: [],
            omitted_ports: [],
          },
        }),
      })).status).toBe(200);
      let lease = await (await fetch(`${documentBase}/lock`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner_id: "test" }),
      })).json() as { lease_id: string };
      const savedBinding = await (await fetch(`${documentBase}/source-binding`)).json();
      expect((await fetch(`${documentBase}/source-binding`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_url: `http://127.0.0.1:${providerPort}/source/`, token: "replacement-token",
          binding: { ...savedBinding, binding_id: "replacement" } }),
      })).status).toBe(423);
      expect(await (await fetch(`${documentBase}/source-binding`)).json()).toEqual(savedBinding);
      const commitBody = {
        lease_id: lease.lease_id,
        batch: {
          request_id: "source_move",
          expected_revision: "1",
          operations: [{
            operation_id: "move",
            type: "set_instance_geometry" as const,
            instance_id: "producer_0",
            geometry: { x: 40, y: 60, width: 180, height: 100, pinned: true },
          }],
        },
      };
      const submitted = await fetch(`${documentBase}/proposals`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposal_id: "source_proposal", document_id: "fixture_simple", base_revision: "1",
          title: "Move the producer", summary: "Stage the producer movement.", batch: commitBody.batch,
        }),
      });
      expect(submitted.status).toBe(201);
      expect((await fetch(`${documentBase}/proposals/source_proposal/decision`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "accept" }),
      })).status).toBe(400);
      expect((await fetch(`${documentBase}/operations/commit`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batch: commitBody.batch, lease_id: lease.lease_id }),
      })).status).toBe(400);
      expect((await fetch(documentBase, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "bypass", expected_revision: "1", document: simpleDocumentFixture() }),
      })).status).toBe(400);
      expect((await (await fetch(`${documentBase}/proposals`)).json() as { proposals: unknown[] }).proposals).toHaveLength(1);
      const firstDraft = new CircuitDraft(simpleDocumentFixture(), "1");
      expect(firstDraft.applyBatch(commitBody.batch.operations).filter(item => item.severity === "error")).toEqual([]);
      expect((await (await fetch(documentBase)).json() as { revision: string }).revision).toBe("1");
      firstDraft.cancel();
      await fetch(`${documentBase}/lock/${lease.lease_id}`, { method: "DELETE" });
      const reloaded = await fetch(`${documentBase}/source/reload`, { method: "POST" });
      expect((await reloaded.json() as { snapshot: { revision: string } }).snapshot.revision).toBe("1");
      expect((await (await fetch(`${documentBase}/proposals`)).json() as { proposals: unknown[] }).proposals).toHaveLength(1);
      lease = await (await fetch(`${documentBase}/lock`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner_id: "test" }),
      })).json() as { lease_id: string };
      commitBody.lease_id = lease.lease_id;
      const retryDraft = new CircuitDraft(simpleDocumentFixture(), "1");
      expect(retryDraft.applyBatch(commitBody.batch.operations).filter(item => item.severity === "error")).toEqual([]);
      expect(retryDraft.document.layout.instance_geometry.producer_0.x).toBe(40);
      const failed = await fetch(`${documentBase}/source/commit`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...commitBody, proposal_id: "source_proposal", batch: { ...commitBody.batch, request_id: "source_move_failed" } }),
      });
      expect((await failed.json() as { accepted: boolean }).accepted).toBe(false);
      expect((await (await fetch(documentBase)).json() as { revision: string }).revision).toBe("1");
      expect((await (await fetch(`${documentBase}/proposals`)).json() as { proposals: unknown[] }).proposals).toHaveLength(1);
      expect((await (await fetch(`${documentBase}/lock`)).json() as { lease: unknown }).lease).not.toBeNull();
      const response = await fetch(`${documentBase}/source/commit`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...commitBody, proposal_id: "source_proposal" }),
      });
      expect(response.status).toBe(200);
      const saved = await response.json() as { accepted: boolean; snapshot: { document: ReturnType<typeof simpleDocumentFixture> } };
      expect(saved.accepted).toBe(true);
      expect(saved.snapshot.document.layout.instance_geometry.producer_0.x).toBe(40);
      expect(authorization).toBe("Bearer secret-token");
      expect(providerCalls).toEqual(["/source/status", "/source/resolve", "/source/status", "/source/preview", "/source/commit", "/source/preview", "/source/commit"]);
      expect((await (await fetch(`${documentBase}/proposals`)).json() as { proposals: unknown[] }).proposals).toHaveLength(0);
      expect((await (await fetch(`${documentBase}/lock`)).json() as { lease: unknown }).lease).toBeNull();
      expect((await (await fetch(`${documentBase}/source-binding`)).json() as { base_source_revision_hash: string }).base_source_revision_hash).toBe("sha256:next");
      const replay = await fetch(`${documentBase}/source/commit`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...commitBody, proposal_id: "source_proposal" }),
      });
      expect(replay.status).toBe(200);
      expect((await replay.json() as { accepted: boolean }).accepted).toBe(true);
      expect(providerCalls).toEqual(["/source/status", "/source/resolve", "/source/status", "/source/preview", "/source/commit", "/source/preview", "/source/commit"]);
    } finally {
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  });

  it("exports a deterministic PNG from canonical geometry", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    service = new CircuitDesignerService({ backend });
    const port = await service.listen();
    const response = await fetch(
      `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple/exports`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format: "png" }),
      },
    );
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect([...new Uint8Array(await response.arrayBuffer()).slice(0, 8)])
      .toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("uses the enclosing Component title in source exports and keeps interface previews frameless", async () => {
    const documents = ["preview", "internal"].map(id => ({ ...simpleDocumentFixture(), document_id: id }));
    service = new CircuitDesignerService({ backend: new EphemeralCircuitSessionBackend({ documents }) });
    const port = await service.listen();
    const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents`;
    for (const document of documents) {
      const internal = document.document_id === "internal";
      const registered = await fetch(`${base}/${document.document_id}/source-binding`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_url: `http://127.0.0.1:${port}/source/`, token: "export-test", binding: {
          schema_version: 1, binding_id: document.document_id, source_document_id: "spec",
          source_entity: { document_id: "spec", entity_id: "component", entity_kind: "component" },
          source_entity_name: "Arithmetic block", base_source_revision_hash: "base", writable: false,
          capabilities: [], omitted_bus_items: [], omitted_ports: [],
          ...(internal ? { editable_design_id: "internal", enclosing_component: { entity_id: "component", name: "Arithmetic block" } } : {}),
        } }),
      });
      expect(registered.status).toBe(200);
      const exported = await fetch(`${base}/${document.document_id}/exports`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format: "svg" }),
      });
      expect(exported.status).toBe(200);
      const svg = await exported.text();
      if (internal) {
        expect(svg).toContain('data-design-frame=');
        expect(svg).toContain('<title>Arithmetic block</title>');
      } else expect(svg).not.toContain('data-design-frame=');
    }
  });

  it("proxies Spec Catalog browse/import via source provider and rejects commit during active edit lease", async () => {
    const providerCalls: string[] = [];
    let currentDoc = simpleDocumentFixture();
    const provider = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      providerCalls.push(`${req.method} ${url.pathname}${url.search}`);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      if (url.pathname === "/source/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ mode: "edit" }));
        return;
      }
      if (url.pathname === "/source/catalog/functional-components") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ total: 1, items: [{ id: "multiply", name: "Multiply", category: "arithmetic", summary: "Mul", contract_version: "1.0.0", implementation_count: 1 }] }));
        return;
      }
      if (url.pathname === "/source/catalog/import") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { commit: boolean };
        if (!body.commit) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ accepted: true, source_revision_hash: "sha256:base", preview: { can_import: true, reused: false, root: { document_id: "spec", entity_kind: "component", entity_id: "comp_new" }, conflicts: [], warnings: [] }, diagnostics: [] }));
          return;
        }
        currentDoc = {
          ...currentDoc,
          components: [...currentDoc.components, {
            id: "catalog_mul",
            label: "Multiply",
            origin: "provider",
            editable: false,
            terminals: [],
            parameters: [],
            appearance: { renderer_key: "generic", properties: { functional_component_id: "multiply", implementation_id: "multiply_operator" } },
          }],
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          accepted: true,
          source_revision_hash: "sha256:after_import",
          document: currentDoc,
          binding: {
            schema_version: 1, binding_id: "b1", source_document_id: "spec",
            source_entity: { document_id: "spec", entity_id: "design_top", entity_kind: "design" },
            editable_design_id: "design_top", base_source_revision_hash: "sha256:after_import", writable: true,
            capabilities: ["topology", "catalog-import"], omitted_bus_items: [], omitted_ports: [],
          },
          reused: false,
          imported_component_id: "catalog_mul",
          diagnostics: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", () => resolve()));
    const providerPort = (provider.address() as { port: number }).port;
    try {
      service = new CircuitDesignerService({ backend: new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] }) });
      const port = await service.listen();
      const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/fixture_simple`;
      const reg = await fetch(`${base}/source-binding`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_url: `http://127.0.0.1:${providerPort}/source/`,
          token: "catalog-token",
          binding: {
            schema_version: 1, binding_id: "b1", source_document_id: "spec",
            source_entity: { document_id: "spec", entity_id: "design_top", entity_kind: "design" },
            editable_design_id: "design_top", base_source_revision_hash: "sha256:base", writable: true,
            capabilities: ["topology", "catalog-import"], omitted_bus_items: [], omitted_ports: [],
          },
        }),
      });
      expect(reg.status).toBe(200);

      const listRes = await fetch(`${base}/source/catalog/functional-components?q=mul`);
      expect(listRes.status).toBe(200);
      expect((await listRes.json() as { total: number }).total).toBe(1);

      const leaseRes = await fetch(`${base}/lock`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner_id: "ui" }),
      });
      const lease = await leaseRes.json() as { lease_id: string };

      const blocked = await fetch(`${base}/source/catalog/import`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "r1", commit: true, request: { component_key: "k", version: "1.0.0", package_sha256: "sha256:a" } }),
      });
      expect(blocked.status).toBe(423);

      await fetch(`${base}/lock/${encodeURIComponent(lease.lease_id)}`, { method: "DELETE" });

      const committed = await fetch(`${base}/source/catalog/import`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "r2", commit: true, request: { component_key: "k", version: "1.0.0", package_sha256: "sha256:a" } }),
      });
      expect(committed.status).toBe(200);
      const body = await committed.json() as { accepted: boolean; imported_component_id: string; snapshot: { document: { components: Array<{ id: string }> } } };
      expect(body.accepted).toBe(true);
      expect(body.imported_component_id).toBe("catalog_mul");
      expect(body.snapshot.document.components.some((c) => c.id === "catalog_mul")).toBe(true);
      expect(providerCalls).toContain("GET /source/catalog/functional-components?q=mul");
    } finally {
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  });

  it("proxies source edit-access status, release, and fenced takeover with local lease guards", async () => {
    const doc = simpleDocumentFixture();
    const binding = {
      schema_version: 1 as const,
      binding_id: "b-access",
      source_document_id: "spec",
      source_entity: { document_id: "spec", entity_id: "design_top", entity_kind: "design" as const },
      editable_design_id: "design_top",
      base_source_revision_hash: "sha256:base",
      writable: true,
      capabilities: ["topology"],
      omitted_bus_items: [],
      omitted_ports: [],
    };
    const holder = {
      context_fence: "fence-spec",
      expires_at: Date.now() / 1000 + 240,
      seconds_remaining: 240,
      participants: [{ kind: "assistant", label: "AI Assistant · Add3", acquired_at: 1, last_seen_at: 1, expires_at: 2 }],
    };
    const calls: string[] = [];
    let hasAccess = false;
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : {};
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/source/status") {
        res.end(JSON.stringify({ mode: hasAccess ? "edit" : "read_only", holder }));
        return;
      }
      if (req.url === "/source/release") {
        res.end(JSON.stringify({ accepted: true, mode: "read_only", edit_access: { mode: "read_only", holder: null }, binding: { ...binding, writable: false, capabilities: [] } }));
        return;
      }
      if (req.url === "/source/takeover") {
        if (body.expected_context_fence !== "fence-spec") {
          res.statusCode = 409;
          res.end(JSON.stringify({ detail: { code: "EDIT_ACCESS_CONFLICT", message: "Changed.", holder } }));
          return;
        }
        res.end(JSON.stringify({
          accepted: true,
          source_revision_hash: "sha256:base",
          edit_access: { mode: "edit", holder: { ...holder, context_fence: "fence-circuit" } },
          document: doc,
          binding: { ...binding, writable: true, capabilities: ["topology"] },
          diagnostics: [],
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: "not found" }));
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const providerPort = (provider.address() as { port: number }).port;
    try {
      service = new CircuitDesignerService({ backend: new EphemeralCircuitSessionBackend({ documents: [doc] }) });
      const port = await service.listen();
      const base = `http://127.0.0.1:${port}/api/circuit-designer/v1/documents/${encodeURIComponent(doc.document_id)}`;
      expect((await fetch(`${base}/source-binding`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_url: `http://127.0.0.1:${providerPort}/source/`, token: "tok", binding }),
      })).status).toBe(200);

      const statusRes = await fetch(`${base}/source/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toMatchObject({ mode: "read_only", holder: { context_fence: "fence-spec" } });

      const conflict = await fetch(`${base}/source/takeover`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected_context_fence: "wrong" }),
      });
      expect(conflict.status).toBe(409);
      expect((await conflict.json() as { detail: { holder: { context_fence: string } } }).detail.holder.context_fence).toBe("fence-spec");

      const blocked = await fetch(`${base}/lock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner_id: "tab1" }) });
      expect(blocked.status).toBe(423);
      hasAccess = true;
      const leaseRes = await fetch(`${base}/lock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner_id: "tab1" }) });
      const lease = await leaseRes.json() as { lease_id: string };
      expect((await fetch(`${base}/source/release`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(423);
      await fetch(`${base}/lock/${encodeURIComponent(lease.lease_id)}`, { method: "DELETE" });

      const released = await fetch(`${base}/source/release`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(released.status).toBe(200);
      expect((await released.json() as { binding: { writable: boolean } }).binding.writable).toBe(false);

      const taken = await fetch(`${base}/source/takeover`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected_context_fence: "fence-spec" }),
      });
      expect(taken.status).toBe(200);
      expect((await taken.json() as { binding: { writable: boolean }; edit_access: { mode: string } })).toMatchObject({
        binding: { writable: true },
        edit_access: { mode: "edit" },
      });
      expect(calls).toEqual(["POST /source/status", "POST /source/takeover", "POST /source/status", "POST /source/status", "POST /source/release", "POST /source/takeover"]);
    } finally {
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  });
});
