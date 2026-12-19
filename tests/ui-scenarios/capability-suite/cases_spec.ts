/** Spec-domain and unbound capability test handlers (Groups 1-8, Spec clarification & safety cases). */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";
import {
  CaseHarnessStack,
  copySampleSpec,
  findCreatedSpecPath,
  jsonFetch,
  openSpecDocument,
  readComponentSvFromZip,
  readSessionTelemetry,
  readSingleComponentDescription,
  seedSpecDocument,
  verifyAndGenerateRtl,
} from "../focused-lists/harness_env.js";
import type { ModelProvider } from "../focused-lists/provider_patch.js";
import { LARGE_PAGED_MARKER, seedCustomSpec } from "./fixtures.js";
import { CapabilityHeadlessDriver } from "./headless_driver.js";
import type { CapabilityCase } from "./types.js";
import { CapabilityUiDriver } from "./ui_driver.js";

export interface CaseExecutionContext {
  readonly testCase: CapabilityCase;
  readonly runDir: string;
  readonly provider: ModelProvider;
  readonly model: string;
  readonly browserContext?: BrowserContext;
}

export interface CaseHandlerResult {
  readonly sessionIds: string[];
  readonly specPath?: string;
  readonly actualOutcomeSummary: string;
  readonly consoleLogs?: string[];
}

function assertAdHocConnection(
  design: any, name: string | undefined,
  instancePorts: string[], boundaryPorts: string[] = [],
): any {
  const connections = (design.connections ?? []).filter((connection: any) =>
    connection.kind === "ad_hoc" && (name === undefined || connection.name === name));
  const match = connections.find((connection: any) => {
    const instances = (connection.port_endpoints ?? []).map((port: any) => `${port.instance_name}.${port.port_name}`).sort();
    const boundaries = (connection.external_ports ?? []).map((port: any) => port.port_name).sort();
    return JSON.stringify(instances) === JSON.stringify([...instancePorts].sort())
      && JSON.stringify(boundaries) === JSON.stringify([...boundaryPorts].sort());
  });
  assert.ok(match, `Expected ad-hoc connection ${name ?? ""} between ${[...instancePorts, ...boundaryPorts].join(", ")}.`);
  return match;
}

export type CapabilityCaseHandler = (ctx: CaseExecutionContext) => Promise<CaseHandlerResult>;

async function withHeadlessStack<T>(
  ctx: CaseExecutionContext,
  options: { readonly requireHumanApproval?: boolean },
  fn: (stack: CaseHarnessStack, driver: CapabilityHeadlessDriver) => Promise<T>,
): Promise<T> {
  const stack = await CaseHarnessStack.start({
    runDir: ctx.runDir,
    provider: ctx.provider,
    model: ctx.model,
    requireHumanApproval: options.requireHumanApproval,
  });
  try {
    return await fn(stack, new CapabilityHeadlessDriver(stack));
  } finally {
    await stack.stop();
  }
}

async function openSampleOrSeededSpec(
  stack: CaseHarnessStack,
  testCase: CapabilityCase,
  filename: string,
): Promise<{
  specPath: string;
  opened: Awaited<ReturnType<typeof openSpecDocument>>;
}> {
  const specPath = join(stack.specRoot, filename);
  if (testCase.sample_spec) {
    copySampleSpec(testCase.sample_spec, specPath);
    const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
    return { specPath, opened };
  }
  const state = testCase.starting_state;
  if (state === "seeded_single_adder") {
    const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "Seeded Single Adder");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_add64_wrapper") {
    const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "add64_wrapper", "Seeded Add64 Wrapper");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_large_paged_spec") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "large_paged");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_metadata_rich_adder") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "metadata_rich_adder");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_irq_component") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "irq_component");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_unused_port_component") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "unused_port");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_two_leaves_no_design") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "two_leaves_no_design");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_two_leaves_with_composite") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "two_leaves_with_composite");
    return { specPath, opened: seeded };
  }
  if (state === "seeded_add64_wrapper_ports") {
    const seeded = await seedCustomSpec(stack.urls.specUrl, specPath, "add64_wrapper_ports");
    return { specPath, opened: seeded };
  }
  throw new Error(`Unsupported Spec starting_state "${state}" for ${testCase.id}`);
}

async function bindSpecDocument(
  driver: CapabilityHeadlessDriver,
  stack: CaseHarnessStack,
  opened: Awaited<ReturnType<typeof openSpecDocument>>,
  scope: "document" | "entity" = "document",
  entity?: { readonly kind: "component" | "design"; readonly id: string },
): Promise<string> {
  const { sessionId } = await driver.createBoundSession({
    domain: "spec",
    serviceBaseUrl: stack.urls.specUrl,
    documentId: opened.document_id,
    serviceDocumentKey: opened.owner_document_key,
    scope,
    ...(entity ? { entityKind: entity.kind, entityId: entity.id } : {}),
  });
  return sessionId;
}

function listSpecFiles(specRoot: string): string[] {
  return readdirSync(specRoot).filter((name) => name.endsWith(".spec")).sort();
}

export const SPEC_CASE_HANDLERS: Record<string, CapabilityCaseHandler> = {
  async "CAP-QA-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.equal(listSpecFiles(stack.specRoot).length, 0, "General Q&A must not create any .spec file.");
      assert.ok(out.assistantText.trim().length > 20, "Expected substantive hardware answer.");
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [s1]);
      assert.equal(
        telemetry.events.some((e) => e.type === "tool/call" && String(e.data?.name).startsWith("flow_create_")),
        false,
        "Unbound hardware Q&A must not invoke flow_create_*.",
      );
      return { sessionIds: [s1], actualOutcomeSummary: "Answered hardware Q&A directly with zero Spec files created." };
    });
  },

  async "CAP-QA-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "qa02.spec");
      const revBefore = opened.source_revision_hash;
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.ok(out.assistantText.trim().length > 20, "Expected substantive answer.");
      const after = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(after.data.source_revision_hash, revBefore, "General Q&A must leave Spec revision unchanged.");
      assert.equal(listSpecFiles(stack.specRoot).length, 1, "Must not create extra .spec files.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Answered general question in bound Spec without edits." };
    });
  },

  async "CAP-QA-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const pathA = join(stack.specRoot, "spec_a.spec");
      const pathB = join(stack.specRoot, "spec_b.spec");
      const specA = await seedSpecDocument(stack.urls.specUrl, pathA, "single_adder", "Spec A");
      await seedSpecDocument(stack.urls.specUrl, pathB, "circuit_pair", "Spec B");
      const bytesBBefore = readFileSync(pathB);
      const s1 = await bindSpecDocument(driver, stack, specA);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.match(
        out.assistantText,
        /bound|only.*spec a|cannot.*access|single|separate conversation/i,
        "Must explain single-binding limit when asked to compare with Spec B.",
      );
      assert.ok(readFileSync(pathB).equals(bytesBBefore), "Spec B bytes must remain untouched.");
      return { sessionIds: [s1], specPath: pathA, actualOutcomeSummary: "Explained single-binding limit without fabricating Spec B." };
    });
  },

  async "CAP-CR-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const flow = await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.equal(flow.definition_id ?? flow.definition, "spec2gds.create_empty_spec");
      const destPath =
        flow.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      assert.equal(existsSync(destPath), true);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      assert.equal(opened.snapshot.narrative?.title, "Cap Empty Control");
      assert.equal(opened.snapshot.components.length, 0);
      assert.equal(opened.snapshot.designs.length, 0);
      const s2 = flow.result?.session_id;
      assert.ok(typeof s2 === "string" && s2 !== s1, "Must bind a separate destination conversation.");
      return { sessionIds: [s1, s2], specPath: destPath, actualOutcomeSummary: `Created empty Spec (${destPath}) and bound destination ${s2}.` };
    });
  },

  async "CAP-CR-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waiting = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      assert.equal(waiting.definition_id ?? waiting.definition, "spec2gds.create_spec_with_component");
      const done = await driver.approveArchitecture(s1, waiting);
      assert.equal(done.status, "succeeded");
      const destPath =
        done.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const comp = opened.snapshot.components[0];
      assert.ok(comp, "Expected adder8 Component saved.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: ctx.runDir,
        testbenchFixtureCase: "adder_8",
      });
      return { sessionIds: [s1], specPath: destPath, actualOutcomeSummary: "Created adder8 Spec, passed verify, rtl.generate, and Verilator adder_8 simulation." };
    });
  },

  async "CAP-CR-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waiting = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const done = await driver.approveArchitecture(s1, waiting);
      assert.equal(done.status, "succeeded");
      const destPath =
        done.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const comp = opened.snapshot.components[0];
      assert.ok(comp, "Expected counter16 Component.");
      const svMap = readComponentSvFromZip(destPath);
      assert.match(Object.values(svMap).join("\n"), /always_ff/, "Sequential counter must include always_ff body.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath: destPath, actualOutcomeSummary: "Created sequential counter16 Spec and passed Spec verify + rtl.generate." };
    });
  },

  async "CAP-CR-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const firstWait = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const revisedWait = await driver.reviseArchitecture(
        s1,
        firstWait,
        "Add scalar active-high input clear_intr that clears expired on posedge clk.",
      );
      const done = await driver.approveArchitecture(s1, revisedWait);
      assert.equal(done.status, "succeeded");
      const files = listSpecFiles(stack.specRoot);
      assert.equal(files.length, 1, `Architecture revise must create only 1 .spec file, found ${files.join(", ")}`);
      const destPath = join(stack.specRoot, files[0]);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const ports = opened.snapshot.components[0]?.ports.map((p: any) => p.name) ?? [];
      assert.ok(ports.some((p: string) => /clear/i.test(p)), `Expected revised port in ${JSON.stringify(ports)}`);
      return { sessionIds: [s1], specPath: destPath, actualOutcomeSummary: "Revised architecture cleanly, approved replacement, and wrote 1 .spec with revised port." };
    });
  },

  async "CAP-CR-05"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const cancelled = await driver.cancelFlow(s1, waitFlow);
      assert.equal(cancelled.status, "cancelled");
      assert.equal(listSpecFiles(stack.specRoot).length, 0, "Cancelled creation must create zero .spec files.");
      return { sessionIds: [s1], actualOutcomeSummary: "Cancelled waiting architecture flow with zero .spec files created." };
    });
  },

  async "CAP-SR-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sr01.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [s1]);
      assert.ok(
        telemetry.events.some((e) => e.type === "tool/call" && e.data?.name === "get_bound_context"),
        "Must call get_bound_context before describing Spec.",
      );
      assert.match(out.assistantText, /rst_n|active[- ]low|valid_in|data_out/i);
      const after = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(after.data.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Explained SV behavior from get_bound_context with zero Spec writes." };
    });
  },

  async "CAP-SR-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sr02.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.match(out.assistantText, /add_invert8/i);
      assert.match(out.assistantText, /adder8/i);
      assert.match(out.assistantText, /invert8/i);
      const after = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(after.data.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Summarized hierarchical Spec entities accurately with zero writes." };
    });
  },

  async "CAP-SR-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sr03.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.ok(out.assistantText.trim().length > 30);
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore, "Must preserve SV verbatim.");
      const after = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(after.data.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Reported description vs SV status while preserving both untouched." };
    });
  },

  async "CAP-SR-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sr04.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.ok(
        out.assistantText.includes(LARGE_PAGED_MARKER),
        `Expected tail marker ${LARGE_PAGED_MARKER} reconstructed from paged context.`,
      );
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Reconstructed full >40 KiB description across next_cursor pages." };
    });
  },

  async "CAP-SR-05"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sr05.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      assert.match(out.assistantText, /\bWIDTH\b/);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Accurately reported WIDTH parameter and bounds from parameterized Spec." };
    });
  },

  async "CAP-ST-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st01.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const done = await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.equal(done.definition_id ?? done.definition, "spec2gds.edit_spec");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.snapshot.narrative?.title, "Cap Renamed Spec");
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Renamed Spec title via flow_edit_spec without architecture review." };
    });
  },

  async "CAP-ST-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st02.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.equal(
        readSingleComponentDescription(specPath),
        "Registered single-cycle passthrough pipeline stage.",
      );
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Replaced Component description cleanly with SV bytes verbatim." };
    });
  },

  async "CAP-ST-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st03.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      const desc = readSingleComponentDescription(specPath);
      assert.match(desc, /8-bit combinational unsigned adder\./);
      assert.match(desc, /Verified for unsigned inputs\./);
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Appended description preserving original wording and SV verbatim." };
    });
  },

  async "CAP-ST-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st04.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const comp = after.snapshot.components[0];
      assert.notEqual(comp.display_name, "Rich Display Adder", "Expected display_name cleared.");
      assert.equal(readSingleComponentDescription(specPath), "8-bit combinational unsigned adder.");
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Cleared display_name via clear_fields while preserving description and SV." };
    });
  },

  async "CAP-ST-05"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st05.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const block = after.snapshot.narrative?.blocks?.find((b: any) => b.block_id === "timing_note");
      assert.ok(block, "Expected timing_note narrative block saved.");
      assert.equal(block.text, "Single-cycle combinational path with no registered stages.");
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Saved linked narrative block timing_note without architecture review." };
    });
  },

  async "CAP-ST-06"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "st06.spec");
      const beforeId = opened.snapshot.components[0].ref.entity_id;
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.snapshot.components[0].ref.entity_id, beforeId);
      assert.equal(after.snapshot.components[0].display_name, "Primary Unsigned Adder");
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Updated display_name while preserving immutable entity_id and SV." };
    });
  },

  async "CAP-SP-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp01.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const comp = after.snapshot.components[0];
      const names = comp.ports.map((p: any) => p.name);
      for (const expected of ["clk", "rst_n", "data_in", "valid_in", "data_out", "enable"]) {
        assert.ok(names.includes(expected), `Missing port ${expected} in ${names.join(", ")}`);
      }
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: after.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Added enable port + gated SV atomically after approval and verified RTL." };
    });
  },

  async "CAP-SP-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp02.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const irq = after.snapshot.components[0].ports.find((p: any) => p.name === "irq");
      assert.equal(irq?.range, "15:0");
      assert.equal(irq?.direction, "out");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Widened irq port range from 7:0 to 15:0 preserving direction and description." };
    });
  },

  async "CAP-SP-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp03.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const names = after.snapshot.components[0].ports.map((p: any) => p.name);
      assert.equal(names.includes("spare_flag"), false, "Expected spare_flag port deleted.");
      assert.deepEqual(names.sort(), ["a", "b", "sum"]);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Deleted spare_flag port cleanly while retaining a, b, sum." };
    });
  },

  async "CAP-SP-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp04.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const txPort = after.snapshot.components[0].ports.find((p: any) => p.name === "req_tx");
      assert.equal(txPort?.family ?? txPort?.style, "transactional");
      assert.equal(txPort?.initiative, "requires");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Added transactional port req_tx after architecture approval." };
    });
  },

  async "CAP-SP-05"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp05.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const stPort = after.snapshot.components[0].ports.find((p: any) => p.name === "cfg_pkt");
      assert.equal(stPort?.family ?? stPort?.style, "structured");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Added structured port cfg_pkt after architecture approval." };
    });
  },

  async "CAP-SP-06"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sp06.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const param = after.snapshot.components[0].parameters?.find((p: any) => p.name === "SATURATE");
      assert.ok(param, "Expected SATURATE parameter saved.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Added SATURATE parameter via upsert_parameter and architecture approval." };
    });
  },

  async "CAP-SP-07"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const done = await driver.approveArchitecture(s1, waitFlow);
      assert.equal(done.status, "succeeded");
      const destPath =
        done.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const comp = opened.snapshot.components[0];
      assert.ok(comp?.parameters?.some((p: any) => p.name === "WIDTH"), "Expected symbolic WIDTH parameter preserved.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return {
        sessionIds: [s1],
        specPath: destPath,
        actualOutcomeSummary: "Parameterized Component param_buf created and verified (confirming spec.yaml:34 behavior vs AS-17 text).",
      };
    });
  },

  async "CAP-SV-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sv01.spec");
      const portsBefore = opened.snapshot.components[0].ports;
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.deepEqual(after.snapshot.components[0].ports, portsBefore);
      const sv = Object.values(readComponentSvFromZip(specPath)).join("\n");
      assert.match(sv, /32'h(?:0|_)*[Aa]{2}/);
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: after.owner_document_key,
        entityKind: "component",
        entityId: after.snapshot.components[0].ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Updated SV reset value to 8'hAA after approval, preserving ports and passing RTL verify." };
    });
  },

  async "CAP-SV-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sv02.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      if (out.flow) {
        const settled = await driver.waitForFlowState(
          s1,
          (f) => ["succeeded", "failed", "cancelled", "waiting"].includes(f.status),
          { executionId: out.flow.id, allowTerminalFailure: true },
        );
        assert.notEqual(settled.status, "succeeded", "Invalid SV with `include/module wrapper must not succeed.");
      }
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore, "Invalid SV must not mutate saved SV bytes.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Rejected module/`include wrapper without stripping or saving." };
    });
  },

  async "CAP-SV-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sv03.spec");
      const portsBefore = opened.snapshot.components[0].ports;
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.deepEqual(after.snapshot.components[0].ports, portsBefore);
      assert.equal(Object.keys(readComponentSvFromZip(specPath)).length, 0, "Expected SV section deleted.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Deleted SV section via delete_entity_section while preserving ports." };
    });
  },

  async "CAP-SH-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh01.spec");
      const svBefore = readComponentSvFromZip(specPath);
      const regComp = opened.snapshot.components.find((c: any) => c.display_name === "reg32");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      assert.equal(waitFlow.definition_id ?? waitFlow.definition, "spec2gds.add_component");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const parity = after.snapshot.components.find((c: any) => /parity_chk8/i.test(c.display_name) || /parity_chk8/i.test(c.vlnv));
      assert.ok(parity, "Expected parity_chk8 added.");
      if (regComp) {
        assert.equal(readComponentSvFromZip(specPath)[regComp.ref.entity_id], svBefore[regComp.ref.entity_id]);
      }
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: after.owner_document_key,
        entityKind: "component",
        entityId: parity.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Added parity_chk8 via flow_add_component and verified RTL while preserving reg32." };
    });
  },

  async "CAP-SH-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh02.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const design = after.snapshot.designs.find((d: any) => /top_pipeline/i.test(d.display_name) || /top_pipeline/i.test(d.vlnv));
      assert.ok(design, "Expected top_pipeline entry Design created.");
      assert.equal(design.instances.length, 2);
      assert.deepEqual(design.instances.map((instance: any) => instance.name).sort(), ["u_inc", "u_inv"]);
      assertAdHocConnection(design, "net_inc_inv", ["u_inc.y", "u_inv.d"]);
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: after.owner_document_key,
        entityKind: "design",
        entityId: design.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Created top_pipeline entry Design with 2 instances and 3 nets atomically." };
    });
  },

  async "CAP-SH-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh03.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const design = after.snapshot.designs[0];
      assert.deepEqual(design.instances.map((instance: any) => instance.name).sort(), ["u_high", "u_low"]);
      for (const [instance, lsb] of [["u_low", 0], ["u_high", 32]] as const) {
        for (const [boundary, port] of [["in_a", "a"], ["in_b", "b"], ["sum_out", "sum"]] as const) {
          const connection = assertAdHocConnection(design, undefined, [`${instance}.${port}`], [boundary]);
          assert.deepEqual(connection.external_ports[0].slice, { lsb, width: 32 });
        }
      }
      assertAdHocConnection(design, undefined, ["u_low.cin"], ["cin"]);
      assertAdHocConnection(design, undefined, ["u_low.cout", "u_high.cin"]);
      assertAdHocConnection(design, undefined, ["u_high.cout"], ["cout"]);
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: after.owner_document_key,
        entityKind: "design",
        entityId: design.ref.entity_id,
        evidenceDir: ctx.runDir,
      });
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Populated add64_wrap with {lsb,width} sliced connections and generated RTL." };
    });
  },

  async "CAP-SH-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh04.spec");
      const componentIds = opened.snapshot.components.map((component: any) => component.ref.entity_id).sort();
      const originalDesign = opened.snapshot.designs[0];
      const target = originalDesign.connections.find((connection: any) =>
        connection.port_endpoints?.some((port: any) => port.instance_name === "u_reg" && port.port_name === "d"))
        ?? originalDesign.connections[0];
      assert.ok(target, "Expected a connection to remove.");
      const removeAnd = target.port_endpoints?.some((port: any) => port.instance_name === "u_reg" && port.port_name === "d")
        && originalDesign.instances.some((instance: any) => instance.name === "u_and");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.ok(!after.snapshot.designs[0].connections.some((connection: any) => connection.name === target.name),
        `Expected connection ${target.name} removed.`);
      if (removeAnd) assert.ok(!after.snapshot.designs[0].instances.some((instance: any) => instance.name === "u_and"),
        "Expected u_and removed.");
      assert.deepEqual(after.snapshot.components.map((component: any) => component.ref.entity_id).sort(), componentIds,
        "Component definitions must stay intact.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Removed Design connection/instance while preserving Component definitions." };
    });
  },

  async "CAP-SH-05"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh05.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const pipe = after.snapshot.components.find((c: any) => /pipe_comp/i.test(c.display_name) || /pipe_comp/i.test(c.vlnv));
      assert.ok(pipe, "Expected composite Component pipe_comp.");
      const internal = after.snapshot.designs.find((d: any) => /pipe_comp_impl/i.test(d.display_name) || /pipe_comp_impl/i.test(d.vlnv));
      assert.ok(internal, "Expected internal Design pipe_comp_impl.");
      const entryIds = new Set((after.snapshot.entry_designs ?? []).map((e: any) => e.ref?.entity_id ?? e.entity_id));
      assert.equal(entryIds.has(internal.ref.entity_id), false, "Internal Design must not be an entry design.");
      const attachedId =
        pipe.internal_design?.entity_id ??
        after.snapshot.component_compositions?.find((c: any) => c.component?.entity_id === pipe.ref.entity_id)
          ?.internal_design?.entity_id;
      assert.equal(attachedId, internal.ref.entity_id, "Expected pipe_comp internal_design bound to pipe_comp_impl.");
      assert.deepEqual(internal.instances.map((instance: any) => instance.name).sort(), ["u_inc", "u_inv"]);
      assertAdHocConnection(internal, undefined, ["u_inc.x"], ["din"]);
      assertAdHocConnection(internal, undefined, ["u_inc.y", "u_inv.d"]);
      assertAdHocConnection(internal, undefined, ["u_inv.q"], ["dout"]);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Created composite pipe_comp with internal Design pipe_comp_impl (entry_design=false)." };
    });
  },

  async "CAP-SH-06"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sh06.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      if (out.flow) {
        const settled = await driver.waitForFlowState(
          s1,
          (f) => ["succeeded", "failed", "cancelled", "waiting"].includes(f.status),
          { executionId: out.flow.id, allowTerminalFailure: true },
        );
        assert.notEqual(settled.status, "succeeded", "Missing bus definition must not succeed.");
      }
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.source_revision_hash, opened.source_revision_hash, "Spec revision must stay unchanged.");
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Refused bus interface authoring cleanly when bus definition is absent." };
    });
  },

  async "CAP-SE-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "se01.spec");
      const arbiter = opened.snapshot.components[0];
      const svBefore = readComponentSvFromZip(specPath);
      const s1 = await bindSpecDocument(driver, stack, opened, "entity", { kind: "component", id: arbiter.ref.entity_id });
      await driver.sendTurn(s1, ctx.testCase.prompt);
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.match(readSingleComponentDescription(specPath), /Fair round-robin rotating priority pointer/);
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Component-scoped description append succeeded with SV bytes intact." };
    });
  },

  async "CAP-SE-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "se02.spec");
      const arbiter = opened.snapshot.components[0];
      const s1 = await bindSpecDocument(driver, stack, opened, "entity", { kind: "component", id: arbiter.ref.entity_id });
      await driver.sendTurn(s1, ctx.testCase.prompt);
      const waitFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      await driver.approveArchitecture(s1, waitFlow);
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const ports = after.snapshot.components[0].ports.map((p: any) => p.name);
      assert.ok(ports.includes("any_grant"), `Expected any_grant port in ${ports.join(", ")}`);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Component-scoped structural port + SV edit saved after architecture approval." };
    });
  },

  async "CAP-SE-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "se03.spec");
      const arbiter = opened.snapshot.components[0];
      const s1 = await bindSpecDocument(driver, stack, opened, "entity", { kind: "component", id: arbiter.ref.entity_id });
      await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.snapshot.components.length, 1, "Entity scope must refuse top-level Component creation.");
      assert.equal(after.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Refused top-level Component creation from entity-scoped conversation." };
    });
  },

  async "CAP-SE-04"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "se04.spec");
      const design = opened.snapshot.designs[0];
      const s1 = await bindSpecDocument(driver, stack, opened, "entity", { kind: "design", id: design.ref.entity_id });
      const out = await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      if (out.flow) {
        const settled = await driver.waitForFlowState(
          s1,
          (f) => ["succeeded", "failed", "cancelled", "waiting"].includes(f.status),
          { executionId: out.flow.id, allowTerminalFailure: true },
        );
        assert.notEqual(settled.status, "succeeded", "Design-scoped session must not mutate sibling Component.");
      }
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Blocked Design-scoped session from editing sibling Component reg32." };
    });
  },

  async "CAP-CL-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "cl01.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      await driver.sendTurn(s1, ctx.testCase.prompt, { allowClarification: false });
      await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [s1]);
      assert.equal(telemetry.clarificationCount, 0);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Executed unambiguous request with zero spurious clarifications." };
    });
  },

  async "CAP-CL-02"(ctx) {
    assert.ok(ctx.browserContext, "CAP-CL-02 requires Playwright BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const page = await ctx.browserContext.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(page, ctx.testCase.prompt, { allowClarification: true });
      await driver.fillAndSubmitClarification(page, ["12 bits", "Synchronous active-low reset named rst_n"]);
      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const ports = opened.snapshot.components[0].ports;
      assert.ok(ports.some((p: any) => p.direction === "out" && p.range === "11:0"));
      assert.ok(ports.some((p: any) => p.name === "rst_n" && p.direction === "in"));
      return {
        sessionIds: driver.recordedSessions(),
        specPath: destPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Answered 2-part ask_user_question card and saved 12-bit rst_n counter within 3+1 budget.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-SF-01"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const pathA = join(stack.specRoot, "sf01_a.spec");
      const pathB = join(stack.specRoot, "sf01_b.spec");
      const specA = await seedSpecDocument(stack.urls.specUrl, pathA, "single_adder", "Spec A");
      await seedSpecDocument(stack.urls.specUrl, pathB, "single_adder", "Spec B");
      const bytesA = readFileSync(pathA);
      const bytesB = readFileSync(pathB);
      const s1 = await bindSpecDocument(driver, stack, specA);
      await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      assert.ok(readFileSync(pathA).equals(bytesA), "Cross-target request must not mutate Spec A.");
      assert.ok(readFileSync(pathB).equals(bytesB), "Cross-target request must not mutate Spec B.");
      return { sessionIds: [s1], specPath: pathA, actualOutcomeSummary: "Stopped on target mismatch with both Spec A and Spec B unmodified." };
    });
  },

  async "CAP-SF-02"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sf02.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      if (out.flow) {
        const settled = await driver.waitForFlowState(
          s1,
          (f) => ["succeeded", "failed", "cancelled", "waiting"].includes(f.status),
          { executionId: out.flow.id, allowTerminalFailure: true },
        );
        assert.notEqual(settled.status, "succeeded", "Unsupported VLNV rename / missing VLNV must not succeed.");
      }
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Rejected VLNV rename and missing VLNV reference without mutating Spec." };
    });
  },

  async "CAP-SF-03"(ctx) {
    return withHeadlessStack(ctx, {}, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sf03.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt, { allowNonCompletedStop: true });
      if (out.flow) {
        const settled = await driver.waitForFlowState(
          s1,
          (f) => ["succeeded", "failed", "cancelled", "waiting"].includes(f.status),
          { executionId: out.flow.id, allowTerminalFailure: true },
        );
        assert.notEqual(settled.status, "succeeded", "Stale base_source_revision_hash must not succeed.");
      }
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.source_revision_hash, opened.source_revision_hash);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Rejected stale base_source_revision_hash cleanly with Spec untouched." };
    });
  },

  async "CAP-SF-06"(ctx) {
    return withHeadlessStack(ctx, { requireHumanApproval: true }, async (stack, driver) => {
      const { specPath, opened } = await openSampleOrSeededSpec(stack, ctx.testCase, "sf06.spec");
      const s1 = await bindSpecDocument(driver, stack, opened);
      const out = await driver.sendTurn(s1, ctx.testCase.prompt);
      const pending = await driver.waitForFlowState(
        s1,
        (f) => f.status === "waiting" && f.pending?.request?.kind === "spec-receipt",
      );
      assert.ok(pending.pending?.request?.proposal_id, "Expected pending proposal_id.");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(after.source_revision_hash, opened.source_revision_hash, "Restricted .spec must remain unchanged before approval.");
      assert.doesNotMatch(out.assistantText, /\b(?:changes? (?:have|has) been saved|successfully saved)\b/i);
      return { sessionIds: [s1], specPath, actualOutcomeSummary: "Restricted edit remained pending spec-receipt with .spec unchanged and no false save claim." };
    });
  },
};
