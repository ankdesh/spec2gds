/** Reusable Spec and Circuit fixture seeders and CLI helpers for capability suite cases. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { jsonFetch, releaseSpecEditLock, REPO_ROOT, type CaseHarnessStack } from "../focused-lists/harness_env.js";

const CLI_TIMEOUT_MS = 180_000;
const PAGED_MARKER_TOKEN = "END_OF_PAGED_DESCRIPTION_MARKER_9481";

export interface SeededDocument {
  readonly document_id: string;
  readonly owner_document_key: string;
  readonly source_revision_hash: string;
  readonly edit_access: { mode?: string; context_id: string; participant_id: string };
  readonly snapshot: Record<string, any>;
}

/** Seed custom Spec documents beyond the four presets in harness_env.ts without duplicating base helpers. */
export async function seedCustomSpec(
  specUrl: string,
  specPath: string,
  kind:
    | "large_paged"
    | "metadata_rich_adder"
    | "irq_component"
    | "unused_port"
    | "two_leaves_no_design"
    | "two_leaves_with_composite"
    | "add64_wrapper_ports",
  options: { readonly keepEditLock?: boolean } = {},
): Promise<SeededDocument> {
  const created = await jsonFetch(`${specUrl}/documents/create`, {
    path: specPath,
    document_id: `doc_${kind}_${randomUUID().slice(0, 8)}`,
    title: `Capability Seed ${kind}`,
  });
  assert.equal(created.status, 200, `Failed creating custom spec (${kind}): ${JSON.stringify(created.data)}`);
  let doc = { ...created.data, snapshot: created.data.snapshot ?? created.data };
  const headers = {
    "X-Spec-Edit-Context": doc.edit_access.context_id,
    "X-Spec-Participant": doc.edit_access.participant_id,
  };
  const tx = async (operations: Record<string, any>[]) => {
    const res = await jsonFetch(
      `${specUrl}/transactions?owner_document_key=${encodeURIComponent(doc.owner_document_key)}`,
      { expected_source_revision_hash: doc.snapshot.source_revision_hash, operations },
      headers,
    );
    assert.equal(res.status, 200, `Custom seed tx (${kind}) failed: ${JSON.stringify(res.data)}`);
    doc = { ...doc, snapshot: res.data.snapshot };
    return doc.snapshot;
  };

  if (kind === "large_paged") {
    await tx([{ type: "create_entity", kind: "component", name: "large_paged_comp" }]);
    const ref = doc.snapshot.components[0].ref;
    const filler = "Paged verification specification segment covering deterministic pipeline invariants. ".repeat(485);
    await tx([
      {
        type: "set_entity_metadata",
        entity: ref,
        description: `${filler}${PAGED_MARKER_TOKEN}`,
      },
      {
        type: "add_component_port",
        component: ref,
        port: { family: "wire", name: "clk", direction: "in", range: null },
      },
      {
        type: "add_component_port",
        component: ref,
        port: { family: "wire", name: "q", direction: "out", range: "7:0" },
      },
      {
        type: "upsert_entity_section",
        parent: ref,
        section_type: "sv",
        payload: { content: "assign q = 8'h00;" },
      },
    ]);
  } else if (kind === "metadata_rich_adder" || kind === "unused_port") {
    await tx([{ type: "create_entity", kind: "component", name: "adder8" }]);
    const ref = doc.snapshot.components[0].ref;
    const ops: Record<string, any>[] = [
      {
        type: "set_entity_metadata",
        entity: ref,
        display_name: "Rich Display Adder",
        description: "8-bit combinational unsigned adder.",
      },
      { type: "add_component_port", component: ref, port: { family: "wire", name: "a", direction: "in", range: "7:0" } },
      { type: "add_component_port", component: ref, port: { family: "wire", name: "b", direction: "in", range: "7:0" } },
      { type: "add_component_port", component: ref, port: { family: "wire", name: "sum", direction: "out", range: "8:0" } },
      { type: "upsert_entity_section", parent: ref, section_type: "sv", payload: { content: "assign sum = {1'b0, a} + {1'b0, b};" } },
    ];
    if (kind === "unused_port") {
      ops.push({ type: "add_component_port", component: ref, port: { family: "wire", name: "spare_flag", direction: "in", range: null } });
    }
    await tx(ops);
  } else if (kind === "irq_component") {
    await tx([{ type: "create_entity", kind: "component", name: "smoke_core" }]);
    const ref = doc.snapshot.components[0].ref;
    await tx([
      {
        type: "set_entity_metadata",
        entity: ref,
        display_name: "Smoke core",
        description: "Baseline smoke description.",
      },
      {
        type: "add_component_port",
        component: ref,
        port: { family: "wire", name: "irq", direction: "out", range: "7:0", description: "Smoke check output." },
      },
      {
        type: "upsert_entity_section",
        parent: ref,
        section_type: "sv",
        payload: { content: "assign irq = '0;" },
      },
    ]);
  } else if (kind === "two_leaves_no_design" || kind === "two_leaves_with_composite") {
    const createOps: Record<string, any>[] = [
      { type: "create_entity", kind: "component", name: "inc8" },
      { type: "create_entity", kind: "component", name: "inv8" },
    ];
    if (kind === "two_leaves_with_composite") {
      createOps.push({ type: "create_entity", kind: "component", name: "pipe_comp" });
    }
    await tx(createOps);
    const incRef = doc.snapshot.components.find((c: any) => c.display_name === "inc8" || c.ref.entity_id.includes("inc8")).ref;
    const invRef = doc.snapshot.components.find((c: any) => c.display_name === "inv8" || c.ref.entity_id.includes("inv8")).ref;
    const detailOps: Record<string, any>[] = [
      { type: "set_entity_metadata", entity: incRef, description: "8-bit incrementer." },
      { type: "add_component_port", component: incRef, port: { family: "wire", name: "x", direction: "in", range: "7:0" } },
      { type: "add_component_port", component: incRef, port: { family: "wire", name: "y", direction: "out", range: "7:0" } },
      { type: "upsert_entity_section", parent: incRef, section_type: "sv", payload: { content: "assign y = x + 8'd1;" } },
      { type: "set_entity_metadata", entity: invRef, description: "8-bit bitwise inverter." },
      { type: "add_component_port", component: invRef, port: { family: "wire", name: "d", direction: "in", range: "7:0" } },
      { type: "add_component_port", component: invRef, port: { family: "wire", name: "q", direction: "out", range: "7:0" } },
      { type: "upsert_entity_section", parent: invRef, section_type: "sv", payload: { content: "assign q = ~d;" } },
    ];
    if (kind === "two_leaves_with_composite") {
      const pipeRef = doc.snapshot.components.find(
        (c: any) => c.display_name === "pipe_comp" || c.ref.entity_id.includes("pipe_comp"),
      ).ref;
      detailOps.push(
        { type: "set_entity_metadata", entity: pipeRef, description: "Composite pipeline shell." },
        { type: "add_component_port", component: pipeRef, port: { family: "wire", name: "din", direction: "in", range: "7:0" } },
        { type: "add_component_port", component: pipeRef, port: { family: "wire", name: "dout", direction: "out", range: "7:0" } },
      );
    }
    await tx(detailOps);
  } else if (kind === "add64_wrapper_ports") {
    await tx([
      { type: "create_entity", kind: "component", name: "add32" },
      { type: "create_entity", kind: "design", name: "add64_wrap" },
    ]);
    const add32Ref = doc.snapshot.components.find((c: any) => c.display_name === "add32" || c.ref.entity_id.includes("add32")).ref;
    const designRef = doc.snapshot.designs.find((d: any) => d.display_name === "add64_wrap" || d.ref.entity_id.includes("add64_wrap")).ref;
    await tx([
      { type: "set_entity_metadata", entity: add32Ref, description: "32-bit unsigned adder with carry-in and carry-out." },
      { type: "add_component_port", component: add32Ref, port: { family: "wire", name: "a", direction: "in", range: "31:0" } },
      { type: "add_component_port", component: add32Ref, port: { family: "wire", name: "b", direction: "in", range: "31:0" } },
      { type: "add_component_port", component: add32Ref, port: { family: "wire", name: "cin", direction: "in", range: null } },
      { type: "add_component_port", component: add32Ref, port: { family: "wire", name: "sum", direction: "out", range: "31:0" } },
      { type: "add_component_port", component: add32Ref, port: { family: "wire", name: "cout", direction: "out", range: null } },
      { type: "upsert_entity_section", parent: add32Ref, section_type: "sv", payload: { content: "assign {cout, sum} = {1'b0, a} + {1'b0, b} + {32'd0, cin};" } },
      { type: "set_entity_metadata", entity: designRef, description: "64-bit ripple-carry wrapper using two add32 instances." },
      {
        type: "set_design_interface",
        design: designRef,
        ports: [
          { name: "in_a", direction: "in", range: "63:0" },
          { name: "in_b", direction: "in", range: "63:0" },
          { name: "cin", direction: "in", range: "" },
          { name: "sum_out", direction: "out", range: "63:0" },
          { name: "cout", direction: "out", range: "" },
        ],
        parameters: [],
      },
    ]);
  }

  if (!options.keepEditLock) {
    await releaseSpecEditLock(specUrl, doc.owner_document_key, doc.edit_access);
  }

  return {
    document_id: doc.snapshot.document_id ?? doc.document_id,
    owner_document_key: doc.owner_document_key,
    source_revision_hash: doc.snapshot.source_revision_hash,
    edit_access: doc.edit_access,
    snapshot: doc.snapshot,
  };
}

export const LARGE_PAGED_MARKER = PAGED_MARKER_TOKEN;

/** Open a Design in Circuit service via Spec /circuit-designer/launch and return its Circuit document_id. */
export async function launchCircuitForDesign(
  stack: CaseHarnessStack,
  source: { owner_document_key: string; edit_access: { context_id: string; participant_id: string } },
  designId: string,
): Promise<{ documentId: string; editorUrl: string }> {
  const res = await jsonFetch(
    `${stack.urls.specUrl}/circuit-designer/launch?owner_document_key=${encodeURIComponent(source.owner_document_key)}`,
    { entity_kind: "design", entity_id: designId },
    { "X-Spec-Edit-Context": source.edit_access.context_id, "X-Spec-Participant": source.edit_access.participant_id },
  );
  assert.equal(res.status, 200, `Circuit launch failed: ${JSON.stringify(res.data)}`);
  assert.equal(res.data.source_binding?.writable, true, "Circuit launch: Spec edit access is required.");
  const editorUrl = String(res.data.editor_url);
  const documentId = new URL(editorUrl).searchParams.get("document_id");
  assert.ok(documentId, `Missing document_id in editor_url: ${editorUrl}`);
  return { documentId, editorUrl };
}

/** Execute a standalone Circuit Designer document with empty initial topology and return its document_id. */
export async function createStandaloneCircuit(
  stack: CaseHarnessStack,
  documentId: string,
  label: string,
): Promise<{ documentId: string; editorUrl: string }> {
  const res = await jsonFetch(
    `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/empty`,
    { document_id: documentId, label, request_id: `standalone-${randomUUID().slice(0, 8)}` },
  );
  assert.equal(res.status, 200, `Create standalone Circuit failed: ${JSON.stringify(res.data)}`);
  return {
    documentId,
    editorUrl: `${stack.urls.circuitUiUrl}/?document_id=${encodeURIComponent(documentId)}`,
  };
}

/** Run an external CLI process (such as spec2gds-assistant) with explicit timeout capture. */
export function runExternalCli(
  command: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolveResult, reject) => {
    execFile(
      command,
      [...args],
      { cwd: REPO_ROOT, env, encoding: "utf8", timeout: CLI_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolveResult({ status: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
  });
}
