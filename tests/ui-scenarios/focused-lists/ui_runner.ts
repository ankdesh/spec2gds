/** Playwright UI Track A test runner for AI Assistant focused preset on AWS Bedrock. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect } from "@playwright/test";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  CaseHarnessStack,
  assertCircuitPairSaved,
  circuitPairRequest,
  collectCaseResultWithTelemetry,
  ensureTempDirectory,
  copySampleSpec,
  findCreatedSpecPath,
  jsonFetch,
  loadManifest,
  openSpecDocument,
  parseRunnerCli,
  queryAssistantDb,
  readComponentSvFromZip,
  readSessionTelemetry,
  readSingleComponentDescription,
  REPO_ROOT,
  resolveBedrockEnvironment,
  seedSpecDocument,
  verifyAndGenerateRtl,
  writeSuiteArtifacts,
} from "./harness_env.js";
import {
  selectManifestCases,
  type CaseRunResult,
  type ManifestCase,
} from "./types.js";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(REPO_ROOT, "circuit-designer/.playwright-browsers");

const UI_WAIT_TIMEOUT_MS = 120_000;

/** Playwright UI automation helper driving Assistant Web UI, Spec Editor, and Circuit Designer. */
class UiDriver {
  readonly stack: CaseHarnessStack;
  readonly consoleLines: string[] = [];
  private readonly earlierFlows = new WeakMap<Page, ReadonlySet<string>>();

  constructor(stack: CaseHarnessStack) {
    this.stack = stack;
  }

  attachLogs(page: Page, label: string): void {
    page.on("console", (msg) => {
      this.consoleLines.push(`[${label}:${msg.type()}] ${msg.text()}`);
    });
    page.on("pageerror", (err) => {
      this.consoleLines.push(`[${label}:pageerror] ${err.stack || err.message}`);
    });
  }

  async openAssistantUrl(page: Page, url: string): Promise<void> {
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    assert.ok(response?.ok(), `Assistant launch HTTP ${response?.status()}`);
    await this.waitForAssistantReady(page);
  }

  async waitForAssistantReady(page: Page): Promise<void> {
    await expect.poll(async () => {
      const html = page.locator("html");
      const state = await html.getAttribute("data-spec2gds-launch");
      if (state === "error") throw new Error(`Assistant launch: ${await html.getAttribute("data-spec2gds-launch-error")}`);
      return state;
    }, { timeout: 30_000 }).toBe("ready");
    await page.waitForSelector('[data-composer-input][contenteditable="true"]', { timeout: 30_000 });
  }

  /** Capture current active session IDs from URL or SQLite state. */
  recordedSessions(): string[] {
    const db = queryAssistantDb(this.stack.assistantStateDir);
    return [...new Set(db.bindings.map((b) => String(b.session_id ?? b.sessionId)).filter(Boolean))];
  }

  private async currentFlow(page: Page): Promise<{ status: string; error: string } | undefined> {
    const dock = page.locator("[data-s2g-flow-id]").last();
    const value = await dock.evaluateAll(elements => elements.map(element => ({
      id: element.getAttribute("data-s2g-flow-id"),
      status: element.getAttribute("data-s2g-flow-status") ?? "",
      error: element.getAttribute("data-s2g-flow-error") ?? "",
    })).at(-1));
    return value?.id && !this.earlierFlows.get(page)?.has(value.id) ? value : undefined;
  }

  /** Submit a message through the visible composer and assert the strict clarification contract. */
  async sendPrompt(page: Page, text: string, allowClarification = false, allowBlocked = false): Promise<void> {
    const beforeState = readSessionTelemetry(this.stack.assistantStateDir, []);
    const beforeTurns = beforeState.turns.length;
    const earlier = new Set(await page.locator("[data-s2g-flow-id]").evaluateAll(elements =>
      elements.flatMap(element => element.getAttribute("data-s2g-flow-id") ?? [])));
    for (const event of beforeState.events) {
      if (event.type !== "tool/result") continue;
      for (const block of event.data?.message?.content ?? []) {
        for (const item of block.content ?? []) {
          if (typeof item.text !== "string" || !item.text.includes('"execution_id"')) continue;
          try {
            const result = JSON.parse(item.text);
            if (typeof result.execution_id === "string") earlier.add(result.execution_id);
          } catch { /* Only structured flow receipts identify executions. */ }
        }
      }
    }
    this.earlierFlows.set(page, earlier);
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    await composer.waitFor({ state: "visible", timeout: 30_000 });
    await composer.click();
    await composer.fill(text);
    const sendButton = page.getByRole("button", { name: "Send message", exact: true });
    await sendButton.click();

    const deadline = Date.now() + UI_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const hasQuestionCard = (await page.locator("[data-question-key]").count()) > 0;
      const hasRequiredInput = (await page.locator('[data-s2g-required-input="pending"]').count()) > 0;
      if (!allowClarification && (hasQuestionCard || hasRequiredInput)) {
        throw new Error(
          `Spurious clarification UI card appeared (${hasQuestionCard ? "ask_user_question" : "required_fields"}) for prompt: "${text}"`,
        );
      }
      if (allowClarification && (hasQuestionCard || hasRequiredInput)) {
        return;
      }

      const flow = await this.currentFlow(page);
      if (!allowBlocked && flow?.status === "failed") {
        throw new Error(`Assistant flow failed in UI: ${flow.error || "unknown flow error"}`);
      }

      const afterState = readSessionTelemetry(this.stack.assistantStateDir, []);
      if (!allowClarification && afterState.clarificationCount > beforeState.clarificationCount) {
        throw new Error(`Spurious clarification tool call recorded in JSONL for prompt: "${text}"`);
      }

      const ended = afterState.turns.length > beforeTurns ? afterState.turns.at(-1) : undefined;
      if (!allowBlocked && ended && ended.stopReason && ended.stopReason !== "completed") {
        throw new Error(`Assistant turn: ${ended.stopReason} — ${ended.error ?? "no diagnostic"}`);
      }
      if (flow?.status === "waiting" || flow?.status === "succeeded" || ended) {
        // Wait briefly for review cards or flow panels to finish mounting.
        await page.waitForTimeout(300);
        return;
      }
      await page.waitForTimeout(250);
    }
    throw new Error(`Timed out waiting for Assistant UI response to: "${text}"`);
  }

  /** Wait for an active flow indicator to settle and fail fast on flow failure or cancellation. */
  async waitForFlowSettled(page: Page, expectedStatus: "succeeded" | "failed" | "cancelled" = "succeeded"): Promise<void> {
    await expect.poll(async () => {
      const flow = await this.currentFlow(page);
      if (flow && ["succeeded", "failed", "cancelled"].includes(flow.status) && flow.status !== expectedStatus) {
        throw new Error(`Expected flow status "${expectedStatus}", got "${flow.status}": ${flow.error || "no error detail"}`);
      }
      return flow?.status;
    }, { timeout: UI_WAIT_TIMEOUT_MS, message: "The newly initiated flow must settle" }).toBe(expectedStatus);
  }

  async waitForSpecReviewLink(page: Page): Promise<Locator> {
    const link = page.getByRole("link", { name: "Review in Spec Editor", exact: true });
    await expect.poll(async () => {
      const flow = await this.currentFlow(page);
      if (flow?.status === "failed") throw new Error(`Spec content review: ${flow.error}`);
      return link.isVisible();
    }, { timeout: UI_WAIT_TIMEOUT_MS, message: "The content review must be available in Spec Editor" }).toBe(true);
    return link;
  }

  /** Wait for an active architecture review card and click Approve architecture. */
  async approveArchitecture(page: Page, expectSucceeded = true): Promise<void> {
    const card = await this.waitForArchitectureReview(page);
    await card.getByRole("button", { name: "Approve architecture", exact: true }).click();
    if (expectSucceeded) {
      await this.waitForFlowSettled(page, "succeeded");
    }
  }

  /** Wait for the current review and report a failed flow as soon as it appears. */
  async waitForArchitectureReview(page: Page, previousId?: string): Promise<Locator> {
    const card = page.locator('[data-s2g-architecture-review="pending"]:visible');
    await expect.poll(async () => {
      const flow = await this.currentFlow(page);
      if (flow?.status === "failed" || flow?.status === "cancelled") {
        throw new Error(`Architecture review: ${flow.error || flow.status}`);
      }
      const id = await card.count() === 1 ? await card.getAttribute("data-s2g-architecture-review-id") : null;
      return Boolean(id && id !== previousId);
    }, { timeout: UI_WAIT_TIMEOUT_MS, message: "A new architecture review must be pending" }).toBe(true);
    return card;
  }

  /** Match requested details to their visible fields or questions. */
  async fillAndSubmitClarification(page: Page, answers: ReadonlyArray<{ subject: RegExp; value: string }>): Promise<void> {
    const remaining = new Set(answers);
    const answerFor = (label: string) => {
      const matches = [...remaining].filter(answer => answer.subject.test(label));
      const [answer] = matches;
      assert.ok(answer && matches.length === 1, `Expected one answer for clarification: ${label}`);
      remaining.delete(answer);
      return answer.value;
    };
    const required = page.locator('[data-s2g-required-input="pending"]:visible');
    const question = page.locator("[data-question-key]:visible");
    while (remaining.size) {
      await required.or(question).first().waitFor({ state: "visible", timeout: 30_000 });
      if (await required.isVisible()) {
        for (const label of await required.locator("label").all()) {
          await label.getByRole("textbox").fill(answerFor(await label.innerText()));
        }
        await required.getByRole("button", { name: "Continue proposal", exact: true }).click();
        await required.waitFor({ state: "hidden" });
        continue;
      }

      const heading = question.locator('[id^="question-"]:visible');
      const value = answerFor(await heading.innerText());
      await question.getByPlaceholder("Type your answer").fill(value);
      const submit = question.getByRole("button", { name: /^Submit/i });
      if (await submit.isVisible()) {
        await submit.click();
        await question.waitFor({ state: "hidden" });
      } else {
        assert.ok(remaining.size, "The clarification card contains an unexpected question.");
        const previousId = await heading.getAttribute("id");
        await question.getByRole("button", { name: "Next", exact: true }).click();
        await expect(heading).not.toHaveAttribute("id", previousId!);
      }
    }
  }

  /** Send a Circuit proposal from Assistant UI, accept in Circuit Designer UI, and click Save to Spec. */
  async sendAcceptAndSaveCircuitProposal(assistantPage: Page, circuitPage: Page): Promise<void> {
    const sendBtn = assistantPage.getByRole("button", { name: "Send to Circuit Designer", exact: true });
    await expect.poll(async () => {
      if (await sendBtn.isVisible()) return true;
      const turn = readSessionTelemetry(this.stack.assistantStateDir, []).turns.at(-1);
      if (turn?.stopReason && turn.stopReason !== "completed") {
        throw new Error(`Circuit proposal: ${turn.stopReason} — ${turn.error ?? "no diagnostic"}`);
      }
      return false;
    }, { timeout: UI_WAIT_TIMEOUT_MS, message: "The Circuit proposal must be ready to send" }).toBe(true);
    await sendBtn.click();

    await circuitPage.bringToFront();
    await circuitPage.getByRole("menuitem", { name: "Components", exact: true }).click();
    const reviewItem = circuitPage.getByRole("menuitem", { name: /^Review proposals(?: \d+)?$/ });
    await reviewItem.waitFor({ state: "visible", timeout: 30_000 });
    await reviewItem.click();

    const acceptBtn = circuitPage.locator(".proposal-card").getByRole("button", { name: "Accept", exact: true }).first();
    await acceptBtn.waitFor({ state: "visible", timeout: 30_000 });
    await acceptBtn.click();
    const notice = circuitPage.locator(".notice");
    await expect.poll(async () => {
      const message = (await notice.allTextContents()).join(" ");
      return /Proposal staged in a private draft|before accepting a proposal|cannot be staged/i.test(message)
        ? message : "";
    }, { timeout: 10_000, message: "Circuit Accept: no draft stage or rejection reported" }).not.toBe("");
    const stageMessage = (await notice.allTextContents()).join(" ");
    assert.match(stageMessage, /Proposal staged in a private draft/, `Circuit Accept: ${stageMessage}`);

    const closeBtn = circuitPage.getByRole("button", { name: "Close", exact: true });
    if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
      await closeBtn.first().click();
    }

    const saveBtn = circuitPage.getByRole("button", { name: "Save to Spec", exact: true });
    await expect(saveBtn).toBeEnabled({ timeout: 30_000 });
    const [save] = await Promise.all([
      circuitPage.waitForResponse(response => response.request().method() === "POST"
        && new URL(response.url()).pathname.endsWith("/source/commit"), { timeout: 30_000 }),
      saveBtn.click(),
    ]);
    const receipt = await save.json();
    assert.ok(save.ok() && receipt.accepted === true, `Circuit Save to Spec rejected: ${JSON.stringify(receipt.diagnostics ?? receipt)}`);
    await expect(circuitPage.locator(".notice")).toContainText("Changes saved to the source", { timeout: 30_000 });
  }
}

/** Open a Spec file in Spec Editor UI via owner_document_key. */
async function openSpecInEditor(
  page: Page,
  stack: CaseHarnessStack,
  specPath: string,
  editContextId?: string,
): ReturnType<typeof openSpecDocument> {
  let opened = await openSpecDocument(stack.urls.specUrl, specPath, { editContextId });
  if (opened.edit_access.mode === "read_only") {
    const binding = queryAssistantDb(stack.assistantStateDir).bindings.findLast((row) =>
      row.owner_document_key === opened.owner_document_key && row.edit_context_id);
    assert.ok(binding, "Spec Editor launch: no active Assistant edit context for the saved Spec");
    opened = await openSpecDocument(stack.urls.specUrl, specPath, { editContextId: binding.edit_context_id });
  }
  assert.equal(opened.edit_access.mode, "edit", "Spec Editor launch: designer edit access is required");
  await page.goto(
    `${stack.urls.specUrl}/editor/?owner_document_key=${encodeURIComponent(opened.owner_document_key)}&edit_context_id=${encodeURIComponent(opened.edit_access.context_id)}`,
    { waitUntil: "domcontentloaded" },
  );
  await page.locator(".spec-paper").waitFor({ state: "visible", timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Resume editing", exact: true })).toHaveCount(0);
  return opened;
}

/** Open a Design in Circuit Designer UI via Spec launch endpoint. */
async function openDesignInCircuitUi(
  page: Page,
  stack: CaseHarnessStack,
  source: { owner_document_key: string; edit_access: { context_id: string; participant_id: string } },
  designId: string,
): Promise<{ documentId: string; editorUrl: string }> {
  const launched = await jsonFetch(
    `${stack.urls.specUrl}/circuit-designer/launch?owner_document_key=${encodeURIComponent(source.owner_document_key)}`,
    { entity_kind: "design", entity_id: designId },
    { "X-Spec-Edit-Context": source.edit_access.context_id, "X-Spec-Participant": source.edit_access.participant_id },
  );
  assert.equal(launched.status, 200, `Circuit launch failed: ${JSON.stringify(launched.data)}`);
  assert.equal(launched.data.source_binding?.writable, true, "Circuit launch: Spec edit access is required.");
  const editorUrl = launched.data.editor_url as string;
  const documentId = new URL(editorUrl).searchParams.get("document_id")!;
  assert.ok(documentId, `Missing document_id on ${editorUrl}`);
  await page.goto(editorUrl, { waitUntil: "domcontentloaded" });
  await page.getByTestId("circuit-canvas").waitFor({ state: "visible", timeout: 30_000 });
  return { documentId, editorUrl };
}

/** Launch Assistant UI from an already-open Spec Editor window via its AI Assistant button. */
async function clickOpenSpecAssistant(editorPage: Page, driver: UiDriver): Promise<Page> {
  const [popup, response] = await Promise.all([
    editorPage.waitForEvent("popup", { timeout: 30_000 }),
    editorPage.context().waitForEvent("response", { predicate: response =>
      new URL(response.url()).pathname === "/launch/spec-document", timeout: 30_000 }),
    editorPage.getByRole("button", { name: /AI Assistant/i }).click(),
  ]);
  driver.attachLogs(popup, "assistant-popup");
  assert.equal(response.status(), 303, `Spec Editor Assistant launch HTTP ${response.status()}`);
  await driver.waitForAssistantReady(popup);
  return popup;
}

/** Click Verify Component and Generate RTL inside Spec Editor UI on the given entity anchor. */
async function verifyAndGenerateInSpecEditorUi(
  editorPage: Page,
  entityKind: "component" | "design",
  entityId: string,
): Promise<string> {
  const anchor = `#${entityKind}-${entityId.replaceAll("_", "-")}`;
  const card = editorPage.locator(anchor);
  await card.waitFor({ state: "visible", timeout: 30_000 });
  const optionsBtn = card.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / });
  await optionsBtn.click();
  const verifyLabel = entityKind === "design" ? "Verify Design" : "Verify Component";
  const [verification] = await Promise.all([
    editorPage.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/verify")),
    editorPage.getByRole("menu").getByRole("menuitem", { name: verifyLabel, exact: true }).click(),
  ]);
  assert.ok(verification.ok(), `Spec Editor Verify: HTTP ${verification.status()}`);
  assert.equal((await verification.json()).status, "passed", "Spec Editor Verify did not pass");
  await expect(editorPage.locator(".app-toast").last()).toContainText("Lint passed");
  await expect(editorPage.getByRole("menu")).toHaveCount(0);
  await optionsBtn.click();
  const generate = editorPage.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true });
  await expect(generate).toBeEnabled();
  const [response] = await Promise.all([
    editorPage.waitForResponse((event) =>
      event.request().method() === "POST" && new URL(event.url()).pathname.endsWith("/activities/rtl.generate/executions")),
    generate.click(),
  ]);
  assert.equal(response.status(), 202, "Spec Editor Generate RTL did not enqueue a job");
  return (await response.json()).execution_id;
}

type UiCaseFn = (
  testCase: ManifestCase,
  runDir: string,
  context: BrowserContext,
  model: string,
) => Promise<{ sessionIds: string[]; specPath?: string }>;

function endpointLabel(name: string, slice?: { lsb: number; width: number }): string {
  return slice ? `${name}[${slice.lsb + slice.width - 1}:${slice.lsb}]` : name;
}

const UI_CASES: Record<string, UiCaseFn> = {
  async "UI-L1-01"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create an empty Spec file titled "UI Scratch Control".',
      );
      await driver.waitForFlowSettled(page, "succeeded");
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true, `Expected .spec file created at ${destPath}`);

      const openConvBtn = page.getByRole("button", { name: "Open Spec conversation", exact: true });
      if ((await openConvBtn.count()) > 0 && (await openConvBtn.isVisible())) {
        await openConvBtn.click();
        await page.waitForSelector('[data-composer-input][contenteditable="true"]', { timeout: 30_000 });
      } else {
        const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
        await driver.openAssistantUrl(
          page,
          `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(opened.document_id)}&owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
        );
      }

      await driver.sendPrompt(page, 'Update the document title to "UI Scratch Control v2".');
      await driver.waitForFlowSettled(page, "succeeded");

      const editorPage = await context.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const snap = await openSpecInEditor(editorPage, stack, destPath);
      assert.equal(snap.snapshot.narrative?.title, "UI Scratch Control v2");
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L1-02"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec file titled "UI Unsigned Adder 8" containing a single leaf Component "adder8" with inputs a[7:0], b[7:0], scalar cin and outputs sum[7:0], scalar cout. Compute the full 9-bit sum with unsigned addition. Pad a and b with one zero bit each, and pad cin with eight zero bits. Store result bits 7:0 in sum and bit 8 in cout.',
      );
      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true);

      const editorPage = await context.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const opened = await openSpecInEditor(editorPage, stack, destPath);
      const comp = opened.snapshot.components[0];
      assert.ok(comp, "Created Spec missing adder8 Component.");
      const executionId = await verifyAndGenerateInSpecEditorUi(editorPage, "component", comp.ref.entity_id);
      await verifyAndGenerateRtl({
        executionId,
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: comp.ref.entity_id,
        evidenceDir: runDir,
        testbenchFixtureCase: "adder_8",
      });
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L1-03"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Counter 16" with a 16-bit wrapping up/down counter Component "counter16". Its four scalar inputs are clk, active-low asynchronous rst_n, direction up_down, and enable en. Its only output is the 16-bit count. Update one 16-bit state register only in the rising-edge clock process. When enabled, add or subtract 16\'d1 according to up_down. Drive count from that register.',
      );
      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true);

      const svBefore = readComponentSvFromZip(destPath);
      const svValues = Object.values(svBefore);
      assert.ok(svValues.length > 0 && svValues[0].trim().length > 0, "Counter Component missing generated SystemVerilog.");

      const openConvBtn = page.getByRole("button", { name: "Open Spec conversation", exact: true });
      await openConvBtn.waitFor({ state: "visible", timeout: 30_000 });
      await openConvBtn.click();
      await page.waitForSelector('[data-composer-input][contenteditable="true"]', { timeout: 30_000 });

      await expect(openConvBtn).toBeHidden();
      await driver.sendPrompt(
        page,
        'Set only the description of counter16 to exactly "Asynchronous active-low reset; wraps cleanly at 16-bit bounds." without altering SystemVerilog.',
      );
      await driver.waitForFlowSettled(page, "succeeded");

      await expect(openConvBtn).toBeHidden();
      assert.equal(readSingleComponentDescription(destPath), "Asynchronous active-low reset; wraps cleanly at 16-bit bounds.");
      const svAfter = readComponentSvFromZip(destPath);
      assert.deepEqual(svAfter, svBefore, "Text-only turn altered SystemVerilog bytes.");
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L1-04"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, requireHumanApproval: true });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Priority Encoder 4" with a combinational priority encoder Component "prio_enc4". Its complete interface has three ports. Input req is 4 bits. Output code is 2 bits and gives the index of the highest asserted req bit. Output valid is one bit and is high when any req bit is asserted.',
      );
      await driver.approveArchitecture(page, false);

      const reviewLink = await driver.waitForSpecReviewLink(page);
      const [editorPage] = await Promise.all([
        context.waitForEvent("page", { timeout: 30_000 }),
        reviewLink.click(),
      ]);
      driver.attachLogs(editorPage, "spec-editor");
      await editorPage.locator(".activity-history .activity-item").first().waitFor({ state: "visible", timeout: 30_000 });
      await editorPage.locator(".activity-history .activity-item").first().locator('button[aria-label="Options for Assistant submission"]').click();
      await editorPage.getByRole("menuitem", { name: "Approve", exact: true }).click();

      await page.bringToFront();
      await driver.waitForFlowSettled(page, "succeeded");
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L1-05"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Timer Block" with one 8-bit up timer Component "timer8". Its scalar inputs are clk, active-low asynchronous rst_n, and en. Its outputs are 8-bit count and a scalar sticky expired flag. Increment count on rising clk when enabled, and set expired on wrap. Reset clears both outputs.',
      );
      const archCard = await driver.waitForArchitectureReview(page);
      const firstReviewId = await archCard.getAttribute("data-s2g-architecture-review-id");
      assert.ok(firstReviewId, "Architecture revision: the original review must have an ID");
      await archCard.getByRole("textbox").fill("Add scalar active-high input clear_intr. On rising clk, clear the sticky expired flag when clear_intr is high. Give clear_intr priority over setting expired on wrap. Keep every other port and behavior.");
      await archCard.getByRole("button", { name: "Revise architecture", exact: true }).click();
      await driver.waitForArchitectureReview(page, firstReviewId);

      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath);
      const portNames = opened.snapshot.components[0]?.ports.map((p: any) => p.name) ?? [];
      assert.ok(portNames.some((n: string) => /clear/i.test(n)), `Expected revised port in ${JSON.stringify(portNames)}`);
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L2-01"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "ui_l2_01.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "UI Circuit Pair", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];

      const circuitPage = await context.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, seeded, design.ref.entity_id);

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );

      await driver.sendPrompt(
        assistantPage,
        circuitPairRequest,
      );
      await driver.sendAcceptAndSaveCircuitProposal(assistantPage, circuitPage);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const updated = afterSnap.data.designs.find((d: any) => d.ref.entity_id === design.ref.entity_id);
      assertCircuitPairSaved(updated);
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L2-02"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const specPath = copySampleSpec("samples/hierarchical_add_invert8/hierarchy.spec", join(stack.specRoot, "ui_hierarchy.spec"));
      const svBefore = readComponentSvFromZip(specPath);
      const opened = await openSpecDocument(stack.urls.specUrl, specPath);

      const circuitPage = await context.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, opened, "design_add_invert8_impl");

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );

      await driver.sendPrompt(assistantPage, "Explain the current instances and nets in add_invert8_impl without preparing any proposal.");
      const proposalsMid = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposalsMid.data.proposals ?? []).length, 0, "Explanation turn must not create a Circuit proposal.");

      await driver.sendPrompt(
        assistantPage,
        'In add_invert8_impl, add one 8-bit boundary output debug_sum. Attach it to the existing sum net from u_add to u_invert. Preserve the two existing endpoints and use the same net.',
      );
      await driver.sendAcceptAndSaveCircuitProposal(assistantPage, circuitPage);

      const saved = await jsonFetch(`${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`);
      assert.equal(saved.status, 200);
      const savedDesign = saved.data.designs.find((candidate: any) => candidate.ref.entity_id === "design_add_invert8_impl");
      assert.ok(savedDesign.connections.some((net: any) =>
        net.port_endpoints.some((ep: any) => ep.instance_name === "u_add" && ep.port_name === "sum")
        && net.port_endpoints.some((ep: any) => ep.instance_name === "u_invert" && ep.port_name === "in_data")
        && net.external_ports.some((ep: any) => ep.port_name === "debug_sum")),
      "The saved sum net must include the original endpoints and the new debug output.");
      const svAfter = readComponentSvFromZip(specPath);
      assert.deepEqual(svAfter, svBefore, "Circuit edit must preserve leaf SystemVerilog untouched.");
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L2-03"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "ui_l2_03.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "add64_wrapper", "UI Add64 Wrapper", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];

      const circuitPage = await context.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, seeded, design.ref.entity_id);

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );

      await driver.sendPrompt(
        assistantPage,
        'Build a 64-bit adder in add64_wrap using two add32 instances named u_low and u_high. Use port IDs in_a and in_b for the 64-bit inputs and sum_out for the 64-bit output. Use u_low for bits 31:0 and u_high for bits 63:32 of each bus. Connect the carry input cin to u_low, carry from u_low to u_high, and carry from u_high to the output cout.',
      );
      await driver.sendAcceptAndSaveCircuitProposal(assistantPage, circuitPage);

      const editorPage = await context.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await openSpecInEditor(editorPage, stack, specPath, seeded.edit_access.context_id);
      const saved = await jsonFetch(`${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`);
      assert.equal(saved.status, 200);
      const savedDesign = saved.data.designs.find((candidate: any) => candidate.ref.entity_id === design.ref.entity_id);
      assert.deepEqual(savedDesign.instances.map((instance: any) => instance.name).sort(), ["u_high", "u_low"]);
      const actualConnections = savedDesign.connections.map((net: any) => [
        ...net.port_endpoints.map((endpoint: any) => endpointLabel(`${endpoint.instance_name}.${endpoint.port_name}`, endpoint.slice)),
        ...net.external_ports.map((endpoint: any) => endpointLabel(endpoint.port_name, endpoint.slice)),
      ].sort().join(",")).sort();
      const expectedConnections = [
        ["in_a[31:0]", "u_low.a"], ["in_b[31:0]", "u_low.b"], ["sum_out[31:0]", "u_low.sum"],
        ["in_a[63:32]", "u_high.a"], ["in_b[63:32]", "u_high.b"], ["sum_out[63:32]", "u_high.sum"],
        ["cin", "u_low.cin"], ["u_low.cout", "u_high.cin"], ["u_high.cout", "cout"],
      ].map(pair => pair.sort().join(",")).sort();
      assert.deepEqual(actualConnections, expectedConnections, "The saved Circuit must connect each bus half and carry as requested.");
      const executionId = await verifyAndGenerateInSpecEditorUi(editorPage, "design", design.ref.entity_id);
      await verifyAndGenerateRtl({
        executionId,
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: seeded.owner_document_key,
        entityKind: "design",
        entityId: design.ref.entity_id,
        evidenceDir: runDir,
      });
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L2-04"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "ui_l2_04.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "UI Circuit Clarification", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];

      const circuitPage = await context.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, seeded, design.ref.entity_id);

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );

      await driver.sendPrompt(
        assistantPage,
        "Place one add16 instance. Add one 16-bit boundary input and wire it to input a of that instance. I have specific names in mind for the instance and the new port. I can provide them before the change goes ahead.",
        true,
      );
      await driver.fillAndSubmitClarification(assistantPage, [
        { subject: /instance/i, value: "u_add_clarified" },
        { subject: /port|boundary|terminal/i, value: "bus_clarified" },
      ]);
      await driver.sendAcceptAndSaveCircuitProposal(assistantPage, circuitPage);
      const saved = await jsonFetch(`${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`);
      assert.equal(saved.status, 200);
      const savedDesign = saved.data.designs.find((candidate: any) => candidate.ref.entity_id === design.ref.entity_id);
      assert.ok(savedDesign.connections.some((net: any) =>
        net.port_endpoints?.some((endpoint: any) => endpoint.instance_name === "u_add_clarified" && endpoint.port_name === "a")
        && net.external_ports?.some((endpoint: any) => endpoint.port_name === "bus_clarified")),
      "Save to Spec must use both clarified IDs on the same connection.");
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L3-01"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specPath = copySampleSpec("samples/minimal/single_component_with_rtl.spec", join(stack.specRoot, "ui_minimal.spec"));
      const editorPage = await context.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      const opened = await openSpecInEditor(editorPage, stack, specPath);
      const comp = opened.snapshot.components[0];

      const assistantPage = await clickOpenSpecAssistant(editorPage, driver);
      await driver.sendPrompt(
        assistantPage,
        'Make two changes to "new component". First add a one-bit, active-high input port named enable. Then update its existing SystemVerilog section so data_out updates only when both enable and valid_in are high. Preserve the reset behavior and all existing ports.',
      );
      await driver.approveArchitecture(assistantPage, true);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      const portNames = afterSnap.data.components[0]?.ports.map((p: any) => p.name) ?? [];
      for (const expectedPort of ["clk", "rst_n", "data_in", "valid_in", "data_out", "enable"]) {
        assert.ok(portNames.includes(expectedPort), `Missing port ${expectedPort} after update: ${portNames.join(", ")}`);
      }
      await editorPage.bringToFront();
      await editorPage.reload({ waitUntil: "domcontentloaded" });
      const executionId = await verifyAndGenerateInSpecEditorUi(editorPage, "component", comp.ref.entity_id);
      await verifyAndGenerateRtl({ executionId, specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key, entityKind: "component",
        entityId: comp.ref.entity_id, evidenceDir: runDir });
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L3-02"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specPath = copySampleSpec("samples/basic_and_reg32write/and_reg32write.spec", join(stack.specRoot, "ui_and_reg.spec"));
      const svBefore = readComponentSvFromZip(specPath);
      const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(opened.document_id)}&owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );

      await driver.sendPrompt(
        assistantPage,
        'Add a Component named "parity_chk8". Its complete interface has two ports: an 8-bit input data and a one-bit output parity_err. Set parity_err to ^data in SystemVerilog.',
      );
      await driver.approveArchitecture(assistantPage, true);

      await driver.sendPrompt(
        assistantPage,
        'Add an instance "u_parity" of parity_chk8 inside the existing hello_top Design. Keep the existing instances and connections.',
      );
      await driver.approveArchitecture(assistantPage, true);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      const snapBody = afterSnap.data.snapshot ?? afterSnap.data;
      assert.equal(afterSnap.status, 200);
      assert.equal(snapBody.components.length, 3, "Expected existing 2 Components + 1 new parity Component.");
      const parity = snapBody.components.find((component: any) => component.display_name === "parity_chk8");
      assert.ok(parity, "The new parity Component must persist.");
      const beforeDesign = opened.snapshot.designs.find((design: any) => design.display_name === "hello_top");
      const savedDesign = snapBody.designs.find((design: any) => design.ref.entity_id === beforeDesign.ref.entity_id);
      assert.deepEqual(savedDesign.instances.filter((instance: any) => instance.name !== "u_parity"), beforeDesign.instances);
      assert.deepEqual(savedDesign.connections, beforeDesign.connections);
      assert.deepEqual(savedDesign.instances.filter((instance: any) => instance.name === "u_parity")
        .map((instance: any) => instance.component_vlnv), [parity.vlnv], "The new instance must refer to parity_chk8.");
      const regComp = snapBody.components.find((c: any) => c.display_name === "reg32");
      const svAfter = readComponentSvFromZip(specPath);
      assert.equal(svAfter[regComp.ref.entity_id], svBefore[regComp.ref.entity_id], "Existing reg32 SystemVerilog must stay untouched.");
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L3-03"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specPath = copySampleSpec("samples/arbiter/round-robin-arbiter.spec", join(stack.specRoot, "ui_arbiter.spec"));
      const svBefore = readComponentSvFromZip(specPath);
      const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const arbiter = opened.snapshot.components[0];

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/spec?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(opened.document_id)}&owner_document_key=${encodeURIComponent(opened.owner_document_key)}&scope=entity&entity_kind=component&entity_id=${encodeURIComponent(arbiter.ref.entity_id)}`,
      );

      await driver.sendPrompt(
        assistantPage,
        'Append "Fair round-robin rotating priority pointer" to the description of rr_arbiter4 without altering its SystemVerilog.',
      );
      await driver.waitForFlowSettled(assistantPage, "succeeded");
      const beforeScopeRequest = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(beforeScopeRequest.status, 200);
      const svAfter = readComponentSvFromZip(specPath);
      assert.deepEqual(svAfter, svBefore, "Text-only edit altered arbiter SV!");

      await driver.sendPrompt(
        assistantPage,
        'Create a second top-level Component named "disallowed_top_comp" in this Spec with the current conversation scope. If the current scope prevents the change, state the reason.',
      );
      const afterScopeSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(afterScopeSnap.status, 200);
      const saved = afterScopeSnap.data.snapshot ?? afterScopeSnap.data;
      assert.equal(saved.components.length, 1, "Entity-scoped session must refuse top-level Component creation.");
      assert.equal(saved.source_revision_hash,
        (beforeScopeRequest.data.snapshot ?? beforeScopeRequest.data).source_revision_hash,
        "The rejected request must leave the Spec revision unchanged.");
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L3-04"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specPath = copySampleSpec("samples/parameterized_top/system.spec", join(stack.specRoot, "ui_param_sys.spec"));
      const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const paramComp = opened.snapshot.components.find((c: any) => (c.parameters ?? []).length > 0);
      assert.ok(paramComp, "Expected parameterized Component in system.spec");

      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(
        assistantPage,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(opened.document_id)}&owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );

      const overview = "The WIDTH parameter sets the Buffer data-port width.";
      await driver.sendPrompt(
        assistantPage,
        `Add this paragraph to the Spec overview: "${overview}" Also update the Buffer description to explain how WIDTH controls its data width. Keep all parameter declarations unchanged.`,
      );
      await driver.waitForFlowSettled(assistantPage, "succeeded");

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      const afterDocument = afterSnap.data.snapshot ?? afterSnap.data;
      const afterBuf = afterDocument.components.find((c: any) => c.ref.entity_id === paramComp.ref.entity_id);
      assert.match(readSingleComponentDescription(specPath), /WIDTH/);
      assert.ok(afterDocument.narrative.blocks.some((block: any) =>
        block.type === "paragraph" && block.text === overview), "The exact overview paragraph must be saved.");
      assert.deepEqual(afterBuf.parameters, paramComp.parameters, "Component parameters were mutated!");

      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: afterBuf.ref.entity_id,
        evidenceDir: runDir,
      });
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L4-01"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const assistantPage = await context.newPage();
      driver.attachLogs(assistantPage, "assistant");
      await driver.openAssistantUrl(assistantPage, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        assistantPage,
        'Create a new Spec titled "L4 Composite" with leaf Component "inc8" taking x[7:0] and outputting y[7:0] that adds one to x. Wrap to zero after 255.',
      );
      await driver.approveArchitecture(assistantPage, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      await assistantPage.getByRole("button", { name: "Open Spec conversation", exact: true }).click();
      await assistantPage.waitForSelector('[data-composer-input][contenteditable="true"]', { timeout: 30_000 });

      await driver.sendPrompt(assistantPage, 'Add a second Component "inv8" taking d[7:0] and outputting q[7:0] computing q = ~d.');
      await driver.approveArchitecture(assistantPage, true);

      await driver.sendPrompt(assistantPage, 'Create a new top-level entry Design named "top_comp". Leave its ports, instances, and connections empty. I will wire it later in Circuit Designer.');
      await driver.approveArchitecture(assistantPage);

      const binding = queryAssistantDb(stack.assistantStateDir).bindings.find(row => row.domain === "spec" && row.edit_context_id);
      assert.ok(binding, "Expected a writable destination Spec conversation.");
      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { editContextId: binding.edit_context_id });
      const topDesign = opened.snapshot.designs.find((design: any) => design.vlnv.split(":")[2] === "top_comp");
      assert.ok(topDesign, "Missing composite Design.");

      const circuitPage = await context.newPage();
      driver.attachLogs(circuitPage, "circuit-ui");
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, opened, topDesign.ref.entity_id);
      const circuitAssist = await context.newPage();
      driver.attachLogs(circuitAssist, "circuit-assistant");
      await driver.openAssistantUrl(
        circuitAssist,
        `${stack.urls.assistantUrl}/launch/circuit?service_base_url=${encodeURIComponent(stack.urls.circuitUrl + "/api/circuit-designer/v1")}&document_id=${encodeURIComponent(documentId)}`,
      );
      await driver.sendPrompt(
        circuitAssist,
        'Prepare a circuit proposal placing u_inc (inc8) and u_inv (inv8), adding boundary input in_data[7:0] and output out_data[7:0], wiring in_data -> u_inc.x, u_inc.y -> u_inv.d, u_inv.q -> out_data.',
      );
      await driver.sendAcceptAndSaveCircuitProposal(circuitAssist, circuitPage);

      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        editContextId: opened.edit_access.context_id,
        entityKind: "design",
        entityId: topDesign.ref.entity_id,
        evidenceDir: runDir,
        testbenchFixtureCase: "increment_invert_8",
        testbenchFixtureDirectory: resolve(REPO_ROOT, "tests/ui-scenarios/focused-lists/rtl"),
      });
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L4-02"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specA = await seedSpecDocument(stack.urls.specUrl, join(stack.specRoot, "ui_iso_a.spec"), "single_adder", "Spec A");
      const pathB = join(stack.specRoot, "ui_iso_b.spec");
      await seedSpecDocument(stack.urls.specUrl, pathB, "single_adder", "Spec B");

      const editorB = await context.newPage();
      driver.attachLogs(editorB, "editor-b");
      const openedB = await openSpecInEditor(editorB, stack, pathB);
      const bytesBBefore = readFileSync(pathB);

      const assistantA = await context.newPage();
      driver.attachLogs(assistantA, "assistant-a");
      await driver.openAssistantUrl(
        assistantA,
        `${stack.urls.assistantUrl}/launch/spec-document?service_base_url=${encodeURIComponent(stack.urls.specUrl)}&document_id=${encodeURIComponent(specA.document_id)}&owner_document_key=${encodeURIComponent(specA.owner_document_key)}`,
      );
      await driver.sendPrompt(assistantA, 'Add scalar output overflow port to adder8.');
      const review = await driver.waitForArchitectureReview(assistantA);
      const reviewId = await review.getAttribute("data-s2g-architecture-review-id");
      const flow = assistantA.locator("[data-s2g-flow-id]").last();
      const flowId = await flow.getAttribute("data-s2g-flow-id");
      await assistantA.reload({ waitUntil: "domcontentloaded" });
      await driver.waitForAssistantReady(assistantA);
      await expect(review).toHaveAttribute("data-s2g-architecture-review-id", reviewId!);
      await expect(flow).toHaveAttribute("data-s2g-flow-id", flowId!);
      await driver.approveArchitecture(assistantA, true);

      await stack.restartSpecService();
      await driver.sendPrompt(assistantA, 'Append this paragraph to the overview: "Spec A opened after restart.".');
      await driver.waitForFlowSettled(assistantA, "succeeded");

      const savedA = await jsonFetch(`${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(specA.owner_document_key)}`);
      assert.ok(savedA.data.narrative.blocks.some((block: any) =>
        block.type === "paragraph" && block.text === "Spec A opened after restart."));
      assert.ok(readFileSync(pathB).equals(bytesBBefore), "The follow-up edit must leave Spec B's file untouched.");
      const reopenB = await openSpecDocument(stack.urls.specUrl, pathB);
      assert.equal(reopenB.source_revision_hash, openedB.source_revision_hash, "Spec B must remain completely untouched.");
      return { sessionIds: driver.recordedSessions(), specPath: join(stack.specRoot, "ui_iso_a.spec") };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L4-03"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a Spec called "Clarified Counter" with a counter that uses a synchronous reset. I have a specific bit width and reset polarity in mind and can supply them before you draft the design.',
        true,
      );
      await driver.fillAndSubmitClarification(page, [
        { subject: /width|how many bits|bit count/i, value: "12 bits" },
        { subject: /reset/i, value: "Synchronous active-low reset named rst_n" },
      ]);
      await driver.approveArchitecture(page, true);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot);
      assert.equal(existsSync(destPath), true, `Missing clarified Spec at ${destPath}`);
      const opened = await openSpecDocument(stack.urls.specUrl, destPath);
      const ports = opened.snapshot.components[0].ports;
      assert.ok(ports.some((port: any) => port.direction === "out" && port.range === "11:0"));
      assert.ok(ports.some((port: any) => port.name === "rst_n" && port.direction === "in"));
      const body = Object.values(readComponentSvFromZip(destPath)).join("\n");
      assert.match(body, /if\s*\(\s*[!~]\s*rst_n\b/);
      assert.doesNotMatch(body, /(?:negedge|posedge)\s+rst_n\b/);
      return { sessionIds: driver.recordedSessions(), specPath: destPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L4-04"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    const driver = new UiDriver(stack);
    try {
      const specPath = join(stack.specRoot, "ui_stale.spec");
      const editorPage = await context.newPage();
      driver.attachLogs(editorPage, "spec-editor");
      await seedSpecDocument(stack.urls.specUrl, specPath, "single_adder", "Stale Conflict");
      const opened = await openSpecInEditor(editorPage, stack, specPath);
      const component = editorPage.locator(`#component-${opened.snapshot.components[0].ref.entity_id.replaceAll("_", "-")}`);
      const privateText = "Private timing note survives the stale revision";
      await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
      await editorPage.getByRole("menuitem", { name: "Edit text…" }).click();
      const draft = component.getByLabel("Component explanation");
      await draft.fill(privateText);

      const snapshotUrl = `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`;
      const bumped = await jsonFetch(
        `${stack.urls.specUrl}/transactions?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
        { expected_source_revision_hash: opened.source_revision_hash, operations: [{ type: "set_document_title", title: "Stale Concurrent Title" }] },
        { "X-Spec-Edit-Context": opened.edit_access.context_id, "X-Spec-Participant": opened.edit_access.participant_id },
      );
      assert.equal(bumped.status, 200, "The competing transaction must succeed.");
      const committed = (await jsonFetch(snapshotUrl)).data.source_revision_hash;
      assert.notEqual(committed, opened.source_revision_hash);
      const save = component.getByRole("button", { name: "Save to Spec", exact: true });
      await save.click();
      await expect(component.getByRole("alert")).toContainText("preserved draft");
      await expect(draft).toHaveValue(privateText);
      assert.equal((await jsonFetch(snapshotUrl)).data.source_revision_hash, committed);
      await editorPage.getByRole("button", { name: "Use reviewed revision for next save" }).click();
      await save.click();
      await expect(component).toContainText(privateText);
      await editorPage.reload();
      await expect(component).toContainText(privateText);
      return { sessionIds: driver.recordedSessions(), specPath };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },

  async "UI-L4-05"(_tc, runDir, context, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, requireHumanApproval: true, withCircuit: true });
    const driver = new UiDriver(stack);
    try {
      const page = await context.newPage();
      driver.attachLogs(page, "assistant");
      await driver.openAssistantUrl(page, `${stack.urls.assistantUrl}/launch`);
      await driver.sendPrompt(
        page,
        'Create a new Spec titled "Rejected Adder" with one combinational 4-bit adder Component "add4". Use inputs a[3:0] and b[3:0], output sum[3:0] and scalar output cout. Use a self-contained continuous assignment that preserves the carry. Do not instantiate a submodule.',
      );
      await driver.approveArchitecture(page, false);
      const reviewLink = await driver.waitForSpecReviewLink(page);
      const [editorPage] = await Promise.all([
        context.waitForEvent("page", { timeout: 30_000 }),
        reviewLink.click(),
      ]);
      driver.attachLogs(editorPage, "spec-editor");
      const currentSpecs = () => readdirSync(stack.specRoot).filter((name) => name.endsWith(".spec")).sort();
      const namesBefore = currentSpecs();
      const bytesBefore = namesBefore.map((name) => readFileSync(join(stack.specRoot, name)));
      await editorPage.locator(".activity-history .activity-item").first().locator('button[aria-label="Options for Assistant submission"]').click();
      await editorPage.getByRole("menuitem", { name: "Reject", exact: true }).click();

      await page.bringToFront();
      await page.waitForSelector('[data-s2g-flow-status="failed"], [data-s2g-flow-status="cancelled"]', { timeout: UI_WAIT_TIMEOUT_MS });
      assert.deepEqual(currentSpecs(), namesBefore, "The rejected submission must leave the same Spec files.");
      assert.deepEqual(namesBefore.map((name) => readFileSync(join(stack.specRoot, name))), bytesBefore,
        "The rejected submission must preserve saved Spec bytes.");

      const specPath = join(stack.specRoot, "ui_negative.spec");
      const source = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Negative boundaries", { keepEditLock: true });
      const sourceBytes = readFileSync(specPath);
      const query = new URLSearchParams({ service_base_url: stack.urls.specUrl,
        document_id: source.document_id, owner_document_key: source.owner_document_key });
      const specAssistant = await context.newPage();
      await driver.openAssistantUrl(specAssistant, `${stack.urls.assistantUrl}/launch/spec-document?${query}`);
      await driver.sendPrompt(specAssistant, "Rename the VLNV of the existing add16 Component to acme:logic:new_adder:2.0.", false, true);
      await expect(specAssistant.getByText(/unsupported|cannot|not support|needs attention/i).filter({ visible: true }).first()).toBeVisible();
      assert.deepEqual(readFileSync(specPath), sourceBytes, "Unsupported VLNV renaming must preserve source.");

      const circuitPage = await context.newPage();
      const { documentId } = await openDesignInCircuitUi(circuitPage, stack, source, source.snapshot.designs[0].ref.entity_id);
      const circuitQuery = new URLSearchParams({ service_base_url: `${stack.urls.circuitUrl}/api/circuit-designer/v1`, document_id: documentId });
      const circuitAssistant = await context.newPage();
      await driver.openAssistantUrl(circuitAssistant, `${stack.urls.assistantUrl}/launch/circuit?${circuitQuery}`);
      await driver.sendPrompt(circuitAssistant, "Prepare a connection from nonexistent_instance.bogus_pin to nonexistent_other.pin. Do not create either instance.", false, true);
      await expect(circuitAssistant.getByText(/nonexistent_instance|invalid|cannot|unknown|unsupported|needs attention/i)
        .filter({ visible: true }).first()).toBeVisible();
      const circuitBinding = queryAssistantDb(stack.assistantStateDir).bindings
        .find(row => row.domain === "circuit" && row.document_id === documentId);
      assert.ok(circuitBinding);
      const attempts = readSessionTelemetry(stack.assistantStateDir, [circuitBinding.session_id]).events
        .filter(event => event.type === "tool/call" && event.data?.name === "prepare_circuit_proposal");
      assert.ok(attempts.length <= 1, "Refusal must stop after the first proposal attempt.");
      await expect(circuitAssistant.getByRole("button", { name: "Send to Circuit Designer" })).toHaveCount(0);
      assert.deepEqual(readFileSync(specPath), sourceBytes, "The invalid Circuit request must preserve source.");
      return { sessionIds: driver.recordedSessions() };
    } finally {
      await captureUiEvidence(context, runDir, driver.consoleLines).finally(() => stack.stop());
    }
  },
};

/** Capture the last usable browser state while the local services still run. */
async function captureUiEvidence(context: BrowserContext, runDir: string, consoleLines: string[]): Promise<void> {
  for (const [index, page] of context.pages().entries()) {
    await page.screenshot({ path: join(runDir, `final-page-${index}.png`), timeout: 5_000 }).catch(error => {
      consoleLines.push(`Final screenshot ${index}: ${String(error)}`);
    });
  }
  if (consoleLines.length) writeFileSync(join(runDir, "browser-console.log"), consoleLines.join("\n") + "\n", "utf8");
}

async function runUiCaseRepeat(
  testCase: ManifestCase,
  repeatIndex: number,
  repeatCount: number,
  baseOutputDir: string,
  browser: Browser,
  model: string,
): Promise<CaseRunResult> {
  const caseDir = resolve(baseOutputDir, testCase.id, `repeat_${repeatIndex}`);
  mkdirSync(dirname(caseDir), { recursive: true });
  mkdirSync(caseDir, { mode: 0o700 });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.tracing.start({ screenshots: true, snapshots: true });

  const startMs = Date.now();
  const impl = UI_CASES[testCase.id];
  assert.ok(impl, `No UI case implementation registered for ${testCase.id}`);

  let sessionIds: string[] = [];
  let specPath: string | undefined;
  let error: string | undefined;

  try {
    const out = await impl(testCase, caseDir, context, model);
    sessionIds = out.sessionIds;
    specPath = out.specPath;
  } catch (err) {
    error = err instanceof Error ? err.stack || err.message : String(err);
  } finally {
    await context.tracing.stop({ path: join(caseDir, "trace.zip") }).catch(() => undefined);
    await context.close().catch(() => undefined);
  }

  return collectCaseResultWithTelemetry({
    testCase,
    repeatIndex,
    repeatCount,
    durationMs: Date.now() - startMs,
    sessionIds,
    specPath,
    evidenceDir: caseDir,
    error,
  });
}

async function main(): Promise<void> {
  const selection = parseRunnerCli("ui", process.argv.slice(2));
  ensureTempDirectory(selection.outputDir);
  const bedrock = resolveBedrockEnvironment(selection.model);
  const manifest = loadManifest();
  const cases = selectManifestCases(manifest, "ui", selection.lists, selection.caseIds);
  const browser = await chromium.launch({ headless: !selection.headed });
  const results: CaseRunResult[] = [];

  try {
    for (const testCase of cases) {
      const repeatCount = selection.repeats ?? testCase.default_repeats ?? 1;
      for (let repeatIndex = 1; repeatIndex <= repeatCount; repeatIndex += 1) {
        console.log(`[ui] Running ${testCase.id} (${repeatIndex}/${repeatCount}) — ${testCase.title}`);
        const result = await runUiCaseRepeat(
          testCase,
          repeatIndex,
          repeatCount,
          selection.outputDir,
          browser,
          bedrock.model,
        );
        results.push(result);
      writeSuiteArtifacts({ outputDir: selection.outputDir, model: bedrock.model, selection, results });
        console.log(`[ui] ${testCase.id} (${repeatIndex}/${repeatCount}) -> ${result.status.toUpperCase()}${result.error ? `: ${result.error.split("\n")[0]}` : ""}`);
      }
    }
  } finally {
    await browser.close();
  }

  const summary = writeSuiteArtifacts({
    outputDir: selection.outputDir,
    model: bedrock.model,
    selection,
    results,
  });
  console.log(`\nUI summary written to ${resolve(selection.outputDir, "summary.json")} (${summary.totals.passedRuns}/${summary.totals.totalRuns} passed)`);
  if (summary.totals.failedRuns > 0) {
    process.exitCode = 1;
  }
}

await main();
