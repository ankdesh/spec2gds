import { describe, expect, it, vi } from "vitest";
import { SpecEditorHttpClient, type A2UIDocumentBatch } from "../src/index";

describe("SpecEditorHttpClient", () => {
  it("loads the shared service directory", async () => {
    const directory = {
      schema_version: 2,
      services: {
        spec_editor: { service_url: "http://127.0.0.1:6010", ui_url: "http://127.0.0.1:6010/editor" },
        circuit_designer: { service_url: "http://127.0.0.1:6011/api/circuit-designer/v1", ui_url: "http://127.0.0.1:6012" },
        ai_assistant: { service_url: "http://127.0.0.1:6013", ui_url: "http://127.0.0.1:6013" },
      },
      logging: { enabled: false, level: "info" as const },
    } as const;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(directory), { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(new SpecEditorHttpClient("/api").getServiceDirectory()).resolves.toEqual(directory);
    expect(fetchMock).toHaveBeenCalledWith("/api/services", { headers: expect.any(Headers) });
    vi.unstubAllGlobals();
  });

  it("creates a new package at an explicit path", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ document_id: "new_spec" }), { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new SpecEditorHttpClient("/api");
    await client.createDocument("/tmp/new.spec", "New accelerator", "creation-retry");
    expect(fetchMock).toHaveBeenCalledWith("/api/documents/create", {
      method: "POST",
      headers: expect.any(Headers),
      body: JSON.stringify({ path: "/tmp/new.spec", title: "New accelerator", request_id: "creation-retry" }),
    });
    vi.unstubAllGlobals();
  });

  it("browses directories on the specification server", async () => {
    const listing = {
      path: "C:\\Users\\designer",
      parent: "C:\\Users",
      home: "C:\\Users\\designer",
      separator: "\\" as const,
      roots: ["C:\\"],
      directories: [{ name: "Specs", path: "C:\\Users\\designer\\Specs" }],
      specifications: [{ name: "design.spec", path: "C:\\Users\\designer\\design.spec" }],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(listing), { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(new SpecEditorHttpClient("/api").browseDirectories("C:\\Users\\designer"))
      .resolves.toEqual(listing);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/filesystem/directories?path=C%3A%5CUsers%5Cdesigner",
      { headers: expect.any(Headers) },
    );
    vi.unstubAllGlobals();
  });

  it("creates a directory on the specification server", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ path: "/srv/specs/new-project" }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await new SpecEditorHttpClient("/api").createDirectory("/srv/specs", "new-project");
    expect(fetchMock).toHaveBeenCalledWith("/api/filesystem/directories", {
      method: "POST",
      headers: expect.any(Headers),
      body: JSON.stringify({ parent: "/srv/specs", name: "new-project" }),
    });
    vi.unstubAllGlobals();
  });

  it("opens a package and reads an A2UI batch without renderer dependencies", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ document_id: "demo" }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        protocol_version: "v0.9",
        catalog_id: "urn:spec2gds:a2ui:document:v1",
        surface_id: "spec-document-demo",
        source_revision_hash: "sha256:test",
        messages: [],
      } satisfies A2UIDocumentBatch), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new SpecEditorHttpClient("/api");
    await client.openDocument("/tmp/demo.spec");
    const batch = await client.getA2UIBatch();
    expect(batch.catalog_id).toBe("urn:spec2gds:a2ui:document:v1");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/documents/a2ui", { headers: expect.any(Headers) });
    vi.unstubAllGlobals();
  });

  it("submits typed optimistic editor transactions", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ committed: true, snapshot: { source_revision_hash: "sha256:next" } }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new SpecEditorHttpClient("/api");
    await client.applyTransaction("sha256:base", [{
      type: "create_entity",
      kind: "component",
      name: "timer",
    }]);
    expect(fetchMock).toHaveBeenCalledWith("/api/transactions", {
      method: "POST",
      headers: expect.any(Headers),
      body: JSON.stringify({
        expected_source_revision_hash: "sha256:base",
        operations: [{ type: "create_entity", kind: "component", name: "timer" }],
      }),
    });
    vi.unstubAllGlobals();
  });

  it("launches a selected source design through the editor-side adapter", async () => {
    const launch = {
      document_id: "spec_demo_design_top_1234",
      entity_id: "design_top",
      entity_kind: "design" as const,
      editor_url: "http://127.0.0.1:6012?document_id=spec_demo_design_top_1234",
      reused_session: false,
      omitted_bus_items: ["control_bus"],
      omitted_ports: ["service"],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(launch), { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new SpecEditorHttpClient("/api");
    client.bindDocument("exact_package");
    await expect(client.launchCircuitDesigner("design", "design_top")).resolves.toEqual(launch);
    expect(fetchMock).toHaveBeenCalledWith("/api/circuit-designer/launch?owner_document_key=exact_package", {
      method: "POST",
      headers: expect.any(Headers),
      body: JSON.stringify({ entity_kind: "design", entity_id: "design_top" }),
    });
    vi.unstubAllGlobals();
  });

  it("launches an entity-bound assistant chat and exposes source events", async () => {
    const target = {
      document_id: "spec_demo",
      entity_id: "component_leaf",
      entity_kind: "component" as const,
    };
    const launch = {
      assistant_url: "http://127.0.0.1:6013/launch/spec?document_id=spec_demo",
      target,
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(launch), { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new SpecEditorHttpClient("/api");
    await expect(client.launchAssistant(target)).resolves.toEqual(launch);
    expect(client.eventsUrl()).toBe("/api/events?cursor=0");
    expect(fetchMock).toHaveBeenCalledWith("/api/assistant/launch", {
      method: "POST",
      headers: expect.any(Headers),
      body: JSON.stringify({ entity_kind: "component", entity_id: "component_leaf" }),
    });
    vi.unstubAllGlobals();
  });
});

describe("hosted edit participation", () => {
  it("carries the exact binding and edit context on writes and event streams", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ committed: true }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new SpecEditorHttpClient("/api");
    client.bindDocument("file-a");
    client.setEditAccess({ mode: "edit", context_id: "context-a", participant_id: "tab-a", expires_at: 100 });
    await client.applyTransaction("sha256:base", []);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("owner_document_key=file-a");
    expect(new Headers(init.headers).get("X-Spec-Edit-Context")).toBe("context-a");
    expect(new Headers(init.headers).get("X-Spec-Participant")).toBe("tab-a");
    expect(client.eventsUrl()).toContain("edit_context_id=context-a");
    expect(client.eventsUrl()).toContain("edit_participant_id=tab-a");
    vi.unstubAllGlobals();
  });

  it("queries functional components and previews or commits catalog replacements", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 1, items: [] }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "multiply", implementations: [] }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ instance_name: "u0", checks: [] }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ committed: true, snapshot: {}, preview: {} }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new SpecEditorHttpClient("/api");
    client.bindDocument("doc-k");
    await client.listFunctionalComponents({ q: "mult", category: "arithmetic" });
    await client.getFunctionalComponent("multiply");
    const req = {
      design: { document_id: "d1", entity_kind: "design" as const, entity_id: "design_top" },
      instance_name: "u0",
      functional_component_id: "multiply",
      contract_version: "1.0.0",
      target_implementation_id: "multiply_shift_add",
      target_component_key: "k2",
      target_version: "1.0.0",
      target_package_sha256: "sha256:" + "0".repeat(64),
      expected_source_revision_hash: "sha256:" + "1".repeat(64),
    };
    await client.previewCatalogReplacement(req, "doc-k");
    await client.commitCatalogReplacement(req, "doc-k");
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/catalog/functional-components?q=mult&category=arithmetic", { headers: expect.any(Headers) });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/catalog/functional-components/multiply", { headers: expect.any(Headers) });
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/catalog/replacements/preview?owner_document_key=doc-k", expect.objectContaining({ method: "POST" }));
    expect(fetchMock).toHaveBeenNthCalledWith(4, "/api/catalog/replacements?owner_document_key=doc-k", expect.objectContaining({ method: "POST" }));
    vi.unstubAllGlobals();
  });
});
