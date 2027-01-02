/** Spec Editor & Circuit Designer UI integration and extended metadata/CLI capability handlers (Groups 14-16). */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import {
  assertCircuitPairSaved,
  CaseHarnessStack,
  circuitPairRequest,
  findCreatedSpecPath,
  findLastRunJson,
  jsonFetch,
  openSpecDocument,
  queryAssistantDb,
  readComponentSvFromZip,
  readSingleComponentDescription,
  REPO_ROOT,
  seedSpecDocument,
  verifyAndGenerateRtl,
  copySampleSpec,
} from "../focused-lists/harness_env.js";
import type { CapabilityCaseHandler } from "./cases_spec.js";
import { createStandaloneCircuit, launchCircuitForDesign, runExternalCli } from "./fixtures.js";
import { CapabilityUiDriver } from "./ui_driver.js";

export const INTEGRATION_CASE_HANDLERS: Record<string, CapabilityCaseHandler> = {
  async "CAP-INT-SE-01"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-01 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_se_01.spec");
      await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "SE Header Launch");
      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await driver.openSpecInEditor(editorPage, specPath);

      const [popup, launchRes] = await Promise.all([
        editorPage.waitForEvent("popup", { timeout: 30_000 }),
        editorPage.context().waitForEvent("response", {
          predicate: (r) => new URL(r.url()).pathname === "/launch/spec-document",
          timeout: 30_000,
        }),
        editorPage.getByRole("button", { name: /AI Assistant/i }).click(),
      ]);
      driver.attachLogs(popup, "assistant-popup");
      assert.equal(launchRes.status(), 303);
      await driver.waitForAssistantReady(popup);

      const noticeText = (await editorPage.locator(".notice, .app-toast, [role='status']").allTextContents()).join(" ");
      assert.doesNotMatch(
        noticeText,
        /read-only AI Assistant/i,
        `AS-29 ui_contract_mismatch: Spec Editor displayed "${noticeText.trim()}" for a writable document launch (see App.tsx#L617).`,
      );
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Launched /launch/spec-document from Spec Editor and verified AS-29 notice wording.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-02"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-02 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_se_02.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "SE Entity Launch", { keepEditLock: true });
      const compId = seeded.snapshot.components[0].ref.entity_id;
      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await driver.openSpecInEditor(editorPage, specPath, seeded.edit_access.context_id);

      const card = editorPage.locator(`#component-${compId.replaceAll("_", "-")}`);
      await card.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
      const [popup] = await Promise.all([
        editorPage.waitForEvent("popup", { timeout: 30_000 }),
        editorPage.getByRole("menu").getByRole("menuitem", { name: "Explore with AI Assistant", exact: true }).click(),
      ]);
      driver.attachLogs(popup, "assistant-entity");
      await driver.waitForAssistantReady(popup);

      await driver.sendPrompt(
        popup,
        'Update only the description of adder8 to "Saved via entity-scoped Spec Editor launch." using flow_edit_spec.',
      );
      await driver.waitForFlowSettled(popup, "succeeded");
      assert.equal(readSingleComponentDescription(specPath), "Saved via entity-scoped Spec Editor launch.");
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Launched entity-scoped Assistant from Component menu and saved description back to Spec.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-03"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-03 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      requireHumanApproval: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const page = await ctx.browserContext.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Cap Restricted SE" with a combinational priority encoder Component "prio_enc4". Inputs: req[3:0]. Outputs: code[1:0] (index of highest set req bit), valid (1 when any req bit is set).',
      );
      await driver.approveArchitecture(page, false);

      const reviewLink = await driver.waitForSpecReviewLink(page);
      const [editorPage] = await Promise.all([
        ctx.browserContext.waitForEvent("page", { timeout: 30_000 }),
        reviewLink.click(),
      ]);
      driver.attachLogs(editorPage, "spec-editor");
      const item = editorPage.locator(".activity-history .activity-item").first();
      await item.waitFor({ state: "visible", timeout: 30_000 });
      await item.locator('button[aria-label="Options for Assistant submission"]').click();
      await editorPage.getByRole("menuitem", { name: "Details and diff", exact: true }).click();
      await expect(editorPage.getByText(/Before|After/i).first()).toBeVisible({ timeout: 10_000 });
      const closeBtn = editorPage.getByRole("button", { name: "Close", exact: true });
      if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
        await closeBtn.first().click();
      }
      await item.locator('button[aria-label="Options for Assistant submission"]').click();
      await editorPage.getByRole("menuitem", { name: "Approve", exact: true }).click();

      await page.bringToFront();
      await driver.waitForFlowSettled(page, "succeeded");
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true);
      return {
        sessionIds: driver.recordedSessions(),
        specPath: destPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Inspected Details & diff, approved restricted submission in Spec Editor, and synced Saved state.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-04"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-04 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      requireHumanApproval: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const page = await ctx.browserContext.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Cap Rejected SE" with a 4-bit adder Component "add4" (inputs a[3:0], b[3:0]; outputs sum[3:0], cout).',
      );
      await driver.approveArchitecture(page, false);
      const reviewLink = await driver.waitForSpecReviewLink(page);
      const [editorPage] = await Promise.all([
        ctx.browserContext.waitForEvent("page", { timeout: 30_000 }),
        reviewLink.click(),
      ]);
      driver.attachLogs(editorPage, "spec-editor");
      const item = editorPage.locator(".activity-history .activity-item").first();
      await item.waitFor({ state: "visible", timeout: 30_000 });
      await item.locator('button[aria-label="Options for Assistant submission"]').click();
      await editorPage.getByRole("menuitem", { name: "Reject", exact: true }).click();

      await page.bringToFront();
      await page.waitForSelector('[data-s2g-flow-status="failed"], [data-s2g-flow-status="cancelled"]', { timeout: 120_000 });
      return {
        sessionIds: driver.recordedSessions(),
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Rejected submission in Spec Editor and verified Assistant synced failure without saving.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-05"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-05 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_se_05.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "SSE Live Update", { keepEditLock: true });
      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await driver.openSpecInEditor(editorPage, specPath, seeded.edit_access.context_id);

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(seeded.document_id)}&owner_document_key=${encodeURIComponent(seeded.owner_document_key)}&edit_context_id=${encodeURIComponent(seeded.edit_access.context_id)}`,
      );
      const marker = "Live SSE synchronized description.";
      await driver.sendPrompt(assistantPage, `Update adder8 description to "${marker}" using flow_edit_spec.`);
      await driver.waitForFlowSettled(assistantPage, "succeeded");

      await expect(editorPage.getByText(marker, { exact: true })).toBeVisible({ timeout: 30_000 });
      await editorPage.getByRole("button", { name: /^Activity/i }).click();
      await expect(editorPage.getByText(/Accepted AI Assistant changes/i)).toBeVisible({ timeout: 30_000 });
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Spec Editor live-refreshed via SSE showing updated description and Accepted AI Assistant changes.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-06"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-06 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_se_06.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "Draft Preservation", { keepEditLock: true });
      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const opened = await driver.openSpecInEditor(editorPage, specPath, seeded.edit_access.context_id);

      const compCard = editorPage.locator(`#component-${opened.snapshot.components[0].ref.entity_id.replaceAll("_", "-")}`);
      await compCard.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
      await editorPage.getByRole("menuitem", { name: "Edit text…" }).click();
      const draftInput = compCard.getByLabel("Component explanation");
      const privateText = "Unsaved designer draft survives Assistant commit";
      await draftInput.fill(privateText);

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(opened.document_id)}&owner_document_key=${encodeURIComponent(opened.owner_document_key)}&edit_context_id=${encodeURIComponent(opened.edit_access.context_id)}`,
      );
      await driver.sendPrompt(assistantPage, 'Update the Spec document title to "Concurrent Assistant Title" via flow_edit_spec.');
      await driver.waitForFlowSettled(assistantPage, "succeeded");

      await editorPage.bringToFront();
      const saveBtn = compCard.getByRole("button", { name: "Save to Spec", exact: true });
      await saveBtn.click();
      await expect(compCard.getByRole("alert")).toContainText("preserved draft");
      await expect(draftInput).toHaveValue(privateText);
      await editorPage.getByRole("button", { name: "Use reviewed revision for next save" }).click();
      await saveBtn.click();
      await expect(compCard).toContainText(privateText);
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Preserved Spec Editor private draft across concurrent Assistant save and succeeded on explicit retry.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-07"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-07 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const page = await ctx.browserContext.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(page, 'Create an empty Spec file titled "Handoff Control" using flow_create_empty_spec.');
      await driver.waitForFlowSettled(page, "succeeded");
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);

      const openBtn = page.getByRole("button", { name: "Open Spec conversation", exact: true });
      await openBtn.waitFor({ state: "visible", timeout: 30_000 });
      await openBtn.click();
      await driver.waitForAssistantReady(page);
      await driver.sendPrompt(page, 'Update the document title to "Handoff Control v2" via flow_edit_spec.');
      await driver.waitForFlowSettled(page, "succeeded");

      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const opened = await driver.openSpecInEditor(editorPage, destPath);
      assert.equal(opened.snapshot.narrative?.title, "Handoff Control v2");
      return {
        sessionIds: driver.recordedSessions(),
        specPath: destPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Used Open Spec conversation handoff and saved follow-up title visible in Spec Editor.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-08"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-08 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const pathA = join(stack.specRoot, "int_se08_a.spec");
      const pathB = join(stack.specRoot, "int_se08_b.spec");
      const specA = await seedSpecDocument(stack.urls.specUrl, pathA, "single_adder", "Spec A", { keepEditLock: true });
      await seedSpecDocument(stack.urls.specUrl, pathB, "single_adder", "Spec B");

      const editorB = await ctx.browserContext.newPage();
      driver.attachLogs(editorB, "editor-b");
      await driver.openSpecInEditor(editorB, pathB);
      const bytesBBefore = readFileSync(pathB);

      const assistantA = await ctx.browserContext.newPage();
      driver.attachLogs(assistantA, "assistant-a");
      await driver.openAssistantUrl(
        assistantA,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(specA.document_id)}&owner_document_key=${encodeURIComponent(specA.owner_document_key)}&edit_context_id=${encodeURIComponent(specA.edit_access.context_id)}`,
      );
      await driver.sendPrompt(assistantA, 'Add scalar output port overflow to adder8 via flow_edit_spec and assign overflow = sum[8]; in adder8 SystemVerilog.');
      const review = assistantA.locator('[data-s2g-architecture-review="pending"]:visible');
      await review.waitFor({ state: "visible", timeout: 120_000 });
      const reviewId = await review.getAttribute("data-s2g-architecture-review-id");

      await assistantA.reload({ waitUntil: "domcontentloaded" });
      await driver.waitForAssistantReady(assistantA);
      await expect(review).toHaveAttribute("data-s2g-architecture-review-id", reviewId!);
      await driver.approveArchitecture(assistantA, true);

      assert.ok(readFileSync(pathB).equals(bytesBBefore), "Spec B must stay untouched.");
      return {
        sessionIds: driver.recordedSessions(),
        specPath: pathA,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Reloaded Assistant mid-review preserving binding to Spec A and leaving Spec B untouched.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-SE-09"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-SE-09 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({ runDir: ctx.runDir, provider: ctx.provider, model: ctx.model });
    const driver = new CapabilityUiDriver(stack);
    try {
      const page = await ctx.browserContext.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec file titled "Cap SE Verify Adder" containing leaf Component "adder8" with inputs a[7:0], b[7:0], scalar cin and outputs sum[7:0], scalar cout. Assign {cout, sum} = {1\'b0, a} + {1\'b0, b} + {8\'b0, cin}.',
      );
      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);

      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const opened = await driver.openSpecInEditor(editorPage, destPath);
      const comp = opened.snapshot.components[0];
      const executionId = await driver.verifyAndGenerateInSpecEditorUi(editorPage, "component", comp.ref.entity_id);
      await verifyAndGenerateRtl({
        executionId,
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: ctx.runDir,
        testbenchFixtureCase: "adder_8",
      });
      return {
        sessionIds: driver.recordedSessions(),
        specPath: destPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Triggered Spec Editor Verify Component + Generate RTL and passed Verilator adder_8 simulation.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-01"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-01 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_cd_01.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "CD Tools Launch", { keepEditLock: true });
      const circuitPage = await ctx.browserContext.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      await driver.openDesignInCircuitUi(circuitPage, seeded, seeded.snapshot.designs[0].ref.entity_id);

      await circuitPage.getByRole("menuitem", { name: "Tools", exact: true }).click();
      const [popup] = await Promise.all([
        circuitPage.waitForEvent("popup", { timeout: 30_000 }),
        circuitPage.getByRole("menuitem", { name: "AI Assistant", exact: true }).click(),
      ]);
      driver.attachLogs(popup, "assistant-circuit");
      await driver.waitForAssistantReady(popup);
      await driver.sendPrompt(popup, "Explain the available components in this Circuit without creating any proposal.");
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Launched bound AI Assistant directly from Circuit Designer Tools -> AI Assistant menu.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-02"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-02 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const { documentId, editorUrl } = await createStandaloneCircuit(stack, "standalone_cap_cd02", "Standalone CD02");
      const circuitPage = await ctx.browserContext.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      await circuitPage.goto(editorUrl, { waitUntil: "domcontentloaded" });
      await circuitPage.getByTestId("circuit-canvas").waitFor({ state: "visible", timeout: 30_000 });

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );
      await driver.sendPrompt(
        assistantPage,
        "Add a local component 'buf4' (4-bit input d, 4-bit output q) and place one instance 'u_buf' of buf4.",
      );
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);
      await expect(circuitPage.locator(".react-flow__node")).toHaveCount(1, { timeout: 15_000 });
      const download = circuitPage.waitForEvent("download");
      await circuitPage.getByRole("button", { name: "Save circuit", exact: true }).click();
      await download;
      await expect(circuitPage.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
      return {
        sessionIds: driver.recordedSessions(),
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "The accepted proposal appeared in Circuit Designer and Save circuit committed it.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-03"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-03 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_cd_03.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Stage Without Save", { keepEditLock: true });
      const revBefore = seeded.source_revision_hash;
      const circuitPage = await ctx.browserContext.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await driver.openDesignInCircuitUi(circuitPage, seeded, seeded.snapshot.designs[0].ref.entity_id);

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );
      await driver.sendPrompt(assistantPage, circuitPairRequest);
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);

      await expect(circuitPage.locator(".notice")).toContainText("Proposal staged in a private draft");
      await expect(circuitPage.getByRole("button", { name: "Save to Spec", exact: true })).toBeEnabled();
      const specAfterAccept = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      assert.equal(specAfterAccept.data.source_revision_hash, revBefore, "Accept must NOT save to Spec yet.");
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Staged Circuit draft in UI and confirmed .spec stayed untouched prior to Save to Spec.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-04"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-04 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_cd_04.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Cancel Draft", { keepEditLock: true });
      const revBefore = seeded.source_revision_hash;
      const circuitPage = await ctx.browserContext.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await driver.openDesignInCircuitUi(circuitPage, seeded, seeded.snapshot.designs[0].ref.entity_id);

      const assistantPage = await ctx.browserContext.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );
      await driver.sendPrompt(assistantPage, circuitPairRequest);
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);

      await circuitPage.getByRole("menuitem", { name: "File", exact: true }).click();
      await circuitPage.getByRole("menuitem", { name: "Cancel changes", exact: true }).click();
      await expect(circuitPage.getByRole("button", { name: "Save to Spec", exact: true })).toBeDisabled({ timeout: 15_000 });
      const specAfterCancel = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      assert.equal(specAfterCancel.data.source_revision_hash, revBefore, "Cancel must leave Spec unchanged.");
      const proposalsAfter = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal(proposalsAfter.data.proposals?.length, 0, "Cancel must reject the staged proposal.");
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Cancel changes rejected the staged Circuit proposal and left the Spec unchanged.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-05"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-05 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_cd_05.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "CD Save To Spec", { keepEditLock: true });
      const svBefore = readComponentSvFromZip(specPath);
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
      await driver.sendPrompt(assistantPage, circuitPairRequest);
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);
      await driver.saveCircuitToSpec(circuitPage);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const updated = afterSnap.data.designs.find((d: any) => d.ref.entity_id === design.ref.entity_id);
      assertCircuitPairSaved(updated);
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore, "Circuit Save to Spec must preserve leaf SV.");

      const editorPage = await ctx.browserContext.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await driver.openSpecInEditor(editorPage, specPath, seeded.edit_access.context_id);
      await expect(editorPage.getByRole("cell", { name: "u_add", exact: true }).first()).toBeVisible({ timeout: 15_000 });
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Completed Assistant -> Circuit Designer Accept -> Save to Spec -> Spec Editor sync with leaf SV preserved.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-INT-CD-06"(ctx) {
    assert.ok(ctx.browserContext, "CAP-INT-CD-06 requires BrowserContext.");
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    const driver = new CapabilityUiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "int_cd_06.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "CD Stale Source", { keepEditLock: true });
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
      await driver.sendPrompt(assistantPage, circuitPairRequest);
      await driver.sendCircuitProposalToDesigner(assistantPage, circuitPage);
      await driver.waitForStagedCircuitProposal(circuitPage);

      const bump = await jsonFetch(
        `${stack.urls.specUrl}/transactions?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
        {
          expected_source_revision_hash: seeded.source_revision_hash,
          operations: [{ type: "set_document_title", title: "External Spec Advance" }],
        },
        {
          "X-Spec-Edit-Context": seeded.edit_access.context_id,
          "X-Spec-Participant": seeded.edit_access.participant_id,
        },
      );
      assert.equal(bump.status, 200);

      const saveBtn = circuitPage.getByRole("button", { name: "Save to Spec", exact: true });
      const [save] = await Promise.all([
        circuitPage.waitForResponse(
          (response) =>
            response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/source/commit"),
          { timeout: 30_000 },
        ),
        saveBtn.click(),
      ]);
      const receipt = await save.json().catch(() => ({}));
      assert.ok(!save.ok() || receipt.accepted === false, `Stale Save to Spec must be rejected, got ${save.status()} ${JSON.stringify(receipt)}`);
      await expect(circuitPage.getByText("The Spec changed. Your draft is safe.")).toBeVisible({ timeout: 10_000 });
      await expect(circuitPage.getByRole("button", { name: "Keep editing draft", exact: true })).toBeVisible({ timeout: 10_000 });
      return {
        sessionIds: driver.recordedSessions(),
        specPath,
        consoleLogs: driver.consoleLines,
        actualOutcomeSummary: "Rejected stale Save to Spec cleanly while preserving Circuit Designer staged draft.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-EXT-01"(ctx) {
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
      withCircuit: true,
    });
    try {
      const specPath = join(stack.specRoot, "ext_01.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Metadata Check", { keepEditLock: true });
      const { documentId } = await launchCircuitForDesign(stack, seeded, seeded.snapshot.designs[0].ref.entity_id);

      const specMeta = await jsonFetch(`${stack.urls.specUrl}/assistant/integration-metadata`);
      const circuitMeta = await jsonFetch(`${stack.urls.circuitUrl}/api/circuit-designer/v1/assistant/integration-metadata`);
      assert.equal(specMeta.status, 200);
      assert.equal(circuitMeta.status, 200);
      assert.equal(specMeta.data.service_kind, "spec");
      assert.equal(circuitMeta.data.service_kind, "circuit");
      assert.equal(specMeta.data.interface_version, "1.0.0");
      assert.equal(circuitMeta.data.interface_version, "1.0.0");

      const specSchema = await jsonFetch(
        `${stack.urls.specUrl}/assistant/operation-schema?document_id=${encodeURIComponent(seeded.document_id)}&owner_document_key=${encodeURIComponent(seeded.owner_document_key)}&scope=document`,
      );
      const circuitSchema = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/assistant/operation-schema?document_id=${encodeURIComponent(documentId)}&scope=document`,
      );
      assert.equal(specSchema.status, 200);
      assert.equal(circuitSchema.status, 200);
      assert.match(String(specSchema.data.digest), /^sha256:/);
      assert.match(String(circuitSchema.data.digest), /^sha256:/);

      return {
        sessionIds: [],
        specPath,
        actualOutcomeSummary: "Verified live Spec & Circuit integration-metadata and operation-schema digests.",
      };
    } finally {
      await stack.stop();
    }
  },

  async "CAP-EXT-02"(ctx) {
    const stack = await CaseHarnessStack.start({
      runDir: ctx.runDir,
      provider: ctx.provider,
      model: ctx.model,
    });
    try {
      const specPath = copySampleSpec(
        ctx.testCase.sample_spec ?? "samples/minimal/single_component_with_rtl.spec",
        join(stack.specRoot, "ext_cli.spec"),
      );
      const svBefore = readComponentSvFromZip(specPath);
      const cli = await runExternalCli(
        resolve(REPO_ROOT, ".venv/bin/spec2gds-assistant"),
        [specPath, "--service-url", stack.urls.specUrl, "--preset", "focused", "--", ctx.testCase.prompt],
        stack.cliEnv(),
      );
      const lastRun = findLastRunJson(specPath);
      const receiptWait = cli.status === 2
        && lastRun.flow?.status === "waiting"
        && lastRun.flow?.pending?.request?.kind === "spec-receipt";
      assert.ok(
        receiptWait || (cli.status === 0 && lastRun.flow?.status === "succeeded"),
        `spec2gds-assistant CLI failed (${cli.status}): ${cli.stderr || cli.stdout}`,
      );
      const applied = (lastRun.proposals ?? []).filter((p: any) => p.state === "applied");
      assert.equal(applied.length, 1, "Expected exactly one applied proposal in CLI last-run.json.");
      assert.equal(lastRun.schema_version, "spec2gds.assistant-workspace-run.v2");
      assert.match(readSingleComponentDescription(specPath), /CLI single-shot check\./);
      assert.deepEqual(readComponentSvFromZip(specPath), svBefore);
      const sessionIds = typeof lastRun.session_id === "string" ? [lastRun.session_id] : [];
      return {
        sessionIds,
        specPath,
        actualOutcomeSummary: "spec2gds-assistant CLI appended note, wrote last-run.json, and preserved SV bytes.",
      };
    } finally {
      await stack.stop();
    }
  },
};
