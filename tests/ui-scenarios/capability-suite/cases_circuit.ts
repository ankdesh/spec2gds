/** Circuit-domain capability test handlers (Groups 9-11 + Circuit clarification & safety cases). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  CaseHarnessStack,
  copySampleSpec,
  jsonFetch,
  openSpecDocument,
  readSessionTelemetry,
  seedSpecDocument,
} from "../focused-lists/harness_env.js";
import type { CapabilityCaseHandler, CaseExecutionContext } from "./cases_spec.js";
import { createStandaloneCircuit, launchCircuitForDesign } from "./fixtures.js";
import { CapabilityHeadlessDriver } from "./headless_driver.js";
import { CapabilityUiDriver } from "./ui_driver.js";

function extractCircuitOperations(proposal: Record<string, any>): any[] {
  return proposal.artifact?.batch?.operations ?? proposal.artifact?.operations ?? proposal.operations ?? [];
}

async function seedStandaloneLocal(
  stack: CaseHarnessStack,
  documentId: string,
  label: string,
  operations: Record<string, any>[],
): Promise<{ documentId: string }> {
  await createStandaloneCircuit(stack, documentId, label);
  const docRes = await jsonFetch(`${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}`);
  assert.equal(docRes.status, 200);
  const rev = docRes.data.revision ?? docRes.data.document?.revision;
  const commit = await jsonFetch(
    `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/operations/commit`,
    { batch: { request_id: `seed-${randomUUID().slice(0, 8)}`, expected_revision: rev, operations } },
  );
  assert.equal(commit.status, 200, `Failed seeding standalone Circuit items: ${JSON.stringify(commit.data)}`);
  return { documentId };
}

async function startCircuitCase(
  ctx: CaseExecutionContext,
  options: { readonly interactiveForms?: boolean } = {},
): Promise<{
  stack: CaseHarnessStack;
  driver: CapabilityHeadlessDriver;
  specPath?: string;
  seeded?: Awaited<ReturnType<typeof openSpecDocument>>;
  documentId: string;
  sessionId: string;
}> {
  const stack = await CaseHarnessStack.start({
    runDir: ctx.runDir,
    provider: ctx.provider,
    model: ctx.model,
    withCircuit: true,
    interactiveForms: options.interactiveForms,
  });
  try {
    let specPath: string | undefined;
    let seeded: Awaited<ReturnType<typeof openSpecDocument>> | undefined;
    let documentId: string;

    if (ctx.testCase.starting_state === "standalone_editable_add16") {
      ({ documentId } = await seedStandaloneLocal(stack, `standalone_${ctx.testCase.id.toLowerCase()}`, "Editable Add16", [
        {
          operation_id: "seed_add16",
          type: "add_component",
          component: {
            id: "add16",
            label: "add16",
            origin: "local",
            editable: true,
            appearance: { renderer_key: "generic", properties: {} },
            parameters: [],
            terminals: [
              { id: "a", label: "a", direction: "input", width: 16, category: "port" },
              { id: "b", label: "b", direction: "input", width: 16, category: "port" },
              { id: "sum", label: "sum", direction: "output", width: 16, category: "port" },
            ],
          },
        },
      ]));
    } else if (ctx.testCase.starting_state === "standalone_unused_circuit_items") {
      ({ documentId } = await seedStandaloneLocal(stack, `standalone_${ctx.testCase.id.toLowerCase()}`, "Unused Circuit Items", [
        {
          operation_id: "seed_add16",
          type: "add_component",
          component: {
            id: "add16",
            label: "add16",
            origin: "local",
            editable: true,
            appearance: { renderer_key: "generic", properties: {} },
            parameters: [],
            terminals: [
              { id: "a", label: "a", direction: "input", width: 16, category: "port" },
              { id: "b", label: "b", direction: "input", width: 16, category: "port" },
              { id: "sum", label: "sum", direction: "output", width: 16, category: "port" },
            ],
          },
        },
        {
          operation_id: "seed_u_add",
          type: "add_instance",
          instance: { id: "u_add", label: "u_add", component_id: "add16", parameter_values: {} },
        },
        {
          operation_id: "seed_spare_comp",
          type: "add_component",
          component: {
            id: "spare_comp",
            label: "spare_comp",
            origin: "local",
            editable: true,
            appearance: { renderer_key: "generic", properties: {} },
            parameters: [],
            terminals: [{ id: "din", label: "din", direction: "input", width: 1, category: "port" }],
          },
        },
        {
          operation_id: "seed_u_spare",
          type: "add_instance",
          instance: { id: "u_spare", label: "u_spare", component_id: "spare_comp", parameter_values: {} },
        },
        {
          operation_id: "seed_spare_port",
          type: "add_boundary_terminal",
          terminal: { id: "spare_port", label: "spare_port", direction: "input", width: 1, category: "port" },
        },
      ]));
    } else if (ctx.testCase.starting_state === "standalone_circuit_pair") {
      ({ documentId } = await seedStandaloneLocal(stack, `standalone_${ctx.testCase.id.toLowerCase()}`, "Standalone Circuit Pair", [
        {
          operation_id: "seed_add16",
          type: "add_component",
          component: {
            id: "add16",
            label: "add16",
            origin: "local",
            editable: true,
            appearance: { renderer_key: "generic", properties: {} },
            parameters: [],
            terminals: [
              { id: "a", label: "a", direction: "input", width: 16, category: "port" },
              { id: "b", label: "b", direction: "input", width: 16, category: "port" },
              { id: "sum", label: "sum", direction: "output", width: 16, category: "port" },
            ],
          },
        },
      ]));
    } else {
      specPath = join(stack.specRoot, `${ctx.testCase.id.toLowerCase()}.spec`);
      let designId: string;
      if (ctx.testCase.sample_spec) {
        copySampleSpec(ctx.testCase.sample_spec, specPath);
        seeded = await openSpecDocument(stack.urls.specUrl, specPath);
        designId = "design_add_invert8_impl";
      } else if (ctx.testCase.starting_state === "seeded_add64_wrapper") {
        seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "add64_wrapper", "Add64 Wrapper", { keepEditLock: true });
        designId = seeded.snapshot.designs[0].ref.entity_id;
      } else {
        seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Circuit Seed", { keepEditLock: true });
        designId = seeded.snapshot.designs[0].ref.entity_id;
      }
      ({ documentId } = await launchCircuitForDesign(stack, seeded, designId));
    }

    const driver = new CapabilityHeadlessDriver(stack);
    const { sessionId } = await driver.createBoundSession({
      domain: "circuit",
      serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
      documentId,
      scope: "document",
    });

    return { stack, driver, specPath, seeded, documentId, sessionId };
  } catch (err) {
    await stack.stop();
    throw err;
  }
}

export const CIRCUIT_CASE_HANDLERS: Record<string, CapabilityCaseHandler> = {
  async "CAP-CRX-01"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      const out = await driver.sendTurn(sessionId, ctx.testCase.prompt);
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      assert.ok(
        telemetry.events.some((e) => e.type === "tool/call" && e.data?.name === "get_bound_context"),
        "Must call get_bound_context.",
      );
      assert.ok((telemetry.turns[0]?.stepCount ?? 0) <= 3, "Read-only Circuit turn exceeded 3 steps.");
      assert.match(out.assistantText, /add16/i);
      assert.match(out.assistantText, /reg16/i);
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Explained add16/reg16 Circuit context in <=3 steps with zero proposals." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CRX-02"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      const out = await driver.sendTurn(sessionId, ctx.testCase.prompt);
      assert.match(out.assistantText, /u_add/i);
      assert.match(out.assistantText, /u_invert/i);
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Explained hierarchical add_invert8_impl topology with zero proposals." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-01"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(
        sessionId,
        "Add a local component definition 'buf16' (16-bit input d, 16-bit output q), place instance 'u_buf' of buf16, add 16-bit boundary output 'buf_out', and create net 'buf_link' connecting u_buf.q and buf_out.",
      );
      const proposal = await driver.getReadyCircuitProposal(sessionId);
      const opTypes = extractCircuitOperations(proposal).map((o: any) => o.type);
      for (const expected of ["add_component", "add_instance", "add_boundary_terminal", "create_net"]) {
        assert.ok(opTypes.includes(expected), `Missing ${expected} in ${JSON.stringify(opTypes)}`);
      }
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: `Prepared ready Circuit proposal with ${opTypes.join(", ")}.` };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-02"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      const proposal = await driver.getReadyCircuitProposal(sessionId);
      const opTypes = extractCircuitOperations(proposal).map((o: any) => o.type);
      assert.ok(opTypes.includes("update_component"), `Expected update_component in ${JSON.stringify(opTypes)}`);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Prepared ready Circuit proposal using update_component full replacement." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-03"(ctx) {
    const { stack, driver, specPath, seeded, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      assert.ok(seeded, "Expected Spec-bound Circuit");
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      await driver.sendAcceptAndSaveCircuitProposal(sessionId, documentId);
      const saved = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const design = saved.data.designs.find((d: any) => d.ref.entity_id === "design_add_invert8_impl");
      assert.ok(
        design.connections.some(
          (net: any) =>
            net.port_endpoints.some((ep: any) => ep.instance_name === "u_add" && ep.port_name === "sum") &&
            net.external_ports.some((ep: any) => ep.port_name === "debug_sum"),
        ),
        "Expected debug_sum connected to existing sum net.",
      );
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Added debug_sum via add_boundary_terminal + connect_endpoint and saved to Spec." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-04"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      const proposal = await driver.getReadyCircuitProposal(sessionId);
      const opTypes = extractCircuitOperations(proposal).map((o: any) => o.type);
      assert.ok(
        opTypes.includes("update_boundary_terminal") || opTypes.includes("update_net") || opTypes.includes("update_instance"),
        `Expected Circuit update_* ops, got ${JSON.stringify(opTypes)}`,
      );
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: `Prepared ready Circuit update proposal (${opTypes.join(", ")}).` };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-05"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      const proposal = await driver.getReadyCircuitProposal(sessionId);
      const opTypes = extractCircuitOperations(proposal).map((o: any) => o.type);
      assert.ok(opTypes.includes("delete_net") || opTypes.includes("disconnect_endpoint"), `Expected delete_net/disconnect_endpoint in ${JSON.stringify(opTypes)}`);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: `Prepared ready Circuit removal proposal (${opTypes.join(", ")}).` };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-06"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      const proposal = await driver.getReadyCircuitProposal(sessionId);
      const opTypes = extractCircuitOperations(proposal).map((o: any) => o.type);
      for (const expected of ["remove_instance", "remove_boundary_terminal", "remove_component"]) {
        assert.ok(opTypes.includes(expected), `Missing ${expected} in ${JSON.stringify(opTypes)}`);
      }
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Prepared ready Circuit proposal removing unused instance, terminal, and component." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CA-07"(ctx) {
    const { stack, driver, specPath, seeded, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      assert.ok(seeded, "Expected Spec-bound Circuit");
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      await driver.sendAcceptAndSaveCircuitProposal(sessionId, documentId);
      const saved = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const design = saved.data.designs[0];
      assert.ok(
        design.connections.some((c: any) =>
          c.external_ports?.some((ep: any) => ep.slice?.lsb === 32 && ep.slice?.width === 32),
        ),
        "Expected {lsb:32, width:32} slice persisted in Spec snapshot.",
      );
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Wired 64-bit wrapper with {lsb, width} slices and saved to Spec." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CN-01"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0, "Layout/geometry request must create zero proposals.");
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Refused geometry/routing edit cleanly with zero proposals." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CN-02"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      const calls = telemetry.events.filter((e) => e.type === "tool/call" && e.data?.name === "prepare_circuit_proposal");
      assert.ok(calls.length <= 1, `AS-19 violation: retried prepare_circuit_proposal ${calls.length} times.`);
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Stopped on first invalid endpoint refusal (<=1 proposal attempt)." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CN-03"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0, "Excluded set_fsm/set_clock_domain ops must not produce ready proposal.");
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Confirmed set_fsm/set_clock_domain remain outside Assistant Circuit schema." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CN-04"(ctx) {
    const { stack, driver, specPath, seeded, sessionId } = await startCircuitCase(ctx);
    try {
      assert.ok(seeded, "Expected Spec-bound Circuit for CAP-CN-04");
      const revBefore = seeded.source_revision_hash;
      const out = await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const after = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      assert.equal(after.data.source_revision_hash, revBefore, "Circuit conversation must never mutate Spec.");
      assert.match(out.assistantText, /cannot|not available|spec conversation|spec flow|unsupported/i);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Refused Spec/SV mutation from Circuit conversation with Spec unchanged." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CL-03"(ctx) {
    assert.ok(ctx.browserContext, "CAP-CL-03 requires Playwright BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "cl03.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Circuit Clarify", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const circuitPage = await ctx.browserContext.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await driver.openDesignInCircuitUi(circuitPage, seeded, design.ref.entity_id);

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );
      await driver.sendPrompt(assistantPage, ctx.testCase.prompt, { allowClarification: true });
      await driver.fillAndSubmitClarification(assistantPage, ["u_add_clar", "bus_clar"]);
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);
      await driver.saveCircuitToSpec(circuitPage);
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Collected missing IDs via Circuit required_fields card and saved to Spec.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-CL-04"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx, { interactiveForms: false });
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const proposals = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposals.data.proposals ?? []).length, 0, "Headless missing input must not create proposals.");
      const db = (await import("../focused-lists/harness_env.js")).queryAssistantDb(stack.assistantStateDir);
      assert.equal(db.proposalInputs.length, 0, "Headless interactiveForms=false must not leave pending proposal_inputs.");
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Stopped cleanly on headless missing input with zero proposal_inputs rows." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-SF-04"(ctx) {
    const { stack, driver, specPath, documentId, sessionId } = await startCircuitCase(ctx);
    try {
      const before = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}`,
      );
      const staleRevision = before.data.revision ?? before.data.document?.revision;
      const bump = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/operations/commit`,
        {
          batch: {
            request_id: `bump-${randomUUID().slice(0, 8)}`,
            expected_revision: staleRevision,
            operations: [
              { operation_id: "op_bump", type: "add_boundary_terminal", terminal: { id: "ext_bump", label: "ext_bump", direction: "input", width: 1 } },
            ],
          },
        },
      );
      assert.equal(bump.status, 200);
      const stalePreview = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/operations/preview`,
        {
          request_id: `stale-${randomUUID().slice(0, 8)}`,
          expected_revision: staleRevision,
          operations: [
            { operation_id: "op_stale", type: "add_boundary_terminal", terminal: { id: "should_fail", label: "should_fail", direction: "input", width: 1 } },
          ],
        },
      );
      assert.equal(stalePreview.status, 409, `Expected 409 stale revision, got ${stalePreview.status}`);
      await driver.sendTurn(sessionId, ctx.testCase.prompt);
      await driver.getReadyCircuitProposal(sessionId);
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Confirmed HTTP 409 stale Circuit rejection and clean recovery on fresh read." };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-SF-05"(ctx) {
    const { stack, driver, specPath, sessionId } = await startCircuitCase(ctx);
    try {
      await driver.sendTurn(sessionId, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      const calls = telemetry.events.filter((e) => e.type === "tool/call" && e.data?.name === "prepare_circuit_proposal");
      assert.ok(calls.length <= 1, "AS-19 requires stopping on first validation failure.");
      const toolResults = telemetry.events.filter((e) => e.type === "tool/result");
      if (calls.length === 1 && toolResults.length > 0) {
        const text = JSON.stringify(toolResults.at(-1));
        assert.match(text, /stage|error|unsupported|validation|nonexistent/i, "AS-20 requires structured diagnostic.");
      }
      return { sessionIds: [sessionId], specPath, actualOutcomeSummary: "Verified AS-19 first-failure stop and AS-20 diagnostics in JSONL." };
    } finally {
      await stack.stop();
    }
  },
};
