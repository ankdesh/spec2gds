/** Playwright UI driver for browser capability and Spec Editor / Circuit Designer integration cases. */
import assert from "node:assert/strict";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  jsonFetch,
  openSpecDocument,
  queryAssistantDb,
  readSessionTelemetry,
  type CaseHarnessStack,
} from "../focused-lists/harness_env.js";

const UI_WAIT_TIMEOUT_MS = 120_000;
const READY_TIMEOUT_MS = 30_000;
const POLL_DELAY_MS = 250;

/** Drives real Chromium interactions across AI Assistant, Spec Editor, and Circuit Designer. */
export class CapabilityUiDriver {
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

  recordedSessions(): string[] {
    const db = queryAssistantDb(this.stack.assistantStateDir);
    return [...new Set(db.bindings.map((b) => String(b.session_id ?? b.sessionId)).filter(Boolean))];
  }

  async openAssistantUrl(page: Page, url: string): Promise<void> {
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    assert.ok(response?.ok(), `Assistant launch HTTP ${response?.status()}`);
    await this.waitForAssistantReady(page);
  }

  async waitForAssistantReady(page: Page): Promise<void> {
    await expect
      .poll(
        async () => {
          const html = page.locator("html");
          const state = await html.getAttribute("data-spec2gds-launch");
          if (state === "error") {
            throw new Error(`Assistant launch: ${await html.getAttribute("data-spec2gds-launch-error")}`);
          }
          return state;
        },
        { timeout: READY_TIMEOUT_MS },
      )
      .toBe("ready");
    await page.waitForSelector('[data-composer-input][contenteditable="true"]', { timeout: READY_TIMEOUT_MS });
  }

  private async currentFlow(page: Page): Promise<{ id?: string; status: string; error: string } | undefined> {
    const dock = page.locator("[data-s2g-flow-id]").last();
    const value = await dock.evaluateAll((elements) =>
      elements
        .map((element) => ({
          id: element.getAttribute("data-s2g-flow-id") ?? undefined,
          status: element.getAttribute("data-s2g-flow-status") ?? "",
          error: element.getAttribute("data-s2g-flow-error") ?? "",
        }))
        .at(-1),
    );
    return value?.id && !this.earlierFlows.get(page)?.has(value.id) ? value : undefined;
  }

  async sendPrompt(
    page: Page,
    text: string,
    options: { readonly allowClarification?: boolean; readonly allowBlocked?: boolean } = {},
  ): Promise<void> {
    const beforeState = readSessionTelemetry(this.stack.assistantStateDir, []);
    const beforeTurns = beforeState.turns.length;
    const earlier = new Set(
      await page
        .locator("[data-s2g-flow-id]")
        .evaluateAll((elements) => elements.flatMap((el) => el.getAttribute("data-s2g-flow-id") ?? [])),
    );
    for (const event of beforeState.events) {
      if (event.type !== "tool/result") continue;
      for (const block of event.data?.message?.content ?? []) {
        for (const item of block.content ?? []) {
          if (typeof item.text !== "string" || !item.text.includes('"execution_id"')) continue;
          try {
            const parsed = JSON.parse(item.text);
            if (typeof parsed.execution_id === "string") earlier.add(parsed.execution_id);
          } catch {
            // Non-JSON tool output
          }
        }
      }
    }
    this.earlierFlows.set(page, earlier);

    const composer = page.locator('[data-composer-input][contenteditable="true"]').first();
    await composer.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await composer.click();
    await composer.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();

    const deadline = Date.now() + UI_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const hasQuestionCard = (await page.locator("[data-question-key]").count()) > 0;
      const hasRequiredInput = (await page.locator('[data-s2g-required-input="pending"]').count()) > 0;
      if (!options.allowClarification && (hasQuestionCard || hasRequiredInput)) {
        throw new Error(
          `Spurious clarification UI card appeared (${hasQuestionCard ? "ask_user_question" : "required_fields"}) for prompt: "${text}"`,
        );
      }
      if (options.allowClarification && (hasQuestionCard || hasRequiredInput)) {
        return;
      }

      const flow = await this.currentFlow(page);
      if (!options.allowBlocked && flow?.status === "failed") {
        throw new Error(`Assistant flow failed in UI: ${flow.error || "unknown flow error"}`);
      }

      const afterState = readSessionTelemetry(this.stack.assistantStateDir, []);
      if (!options.allowClarification && afterState.clarificationCount > beforeState.clarificationCount) {
        throw new Error(`Spurious clarification tool call recorded in JSONL for prompt: "${text}"`);
      }

      const ended = afterState.turns.length > beforeTurns ? afterState.turns.at(-1) : undefined;
      if (!options.allowBlocked && ended && ended.stopReason && ended.stopReason !== "completed") {
        throw new Error(`Assistant turn: ${ended.stopReason} — ${ended.error ?? "no diagnostic"}`);
      }
      if (flow?.status === "waiting" || flow?.status === "succeeded" || ended) {
        await page.waitForTimeout(300);
        return;
      }
      await page.waitForTimeout(POLL_DELAY_MS);
    }
    throw new Error(`Timed out waiting for Assistant UI response to: "${text}"`);
  }

  async waitForFlowSettled(
    page: Page,
    expectedStatus: "succeeded" | "failed" | "cancelled" = "succeeded",
  ): Promise<void> {
    await expect
      .poll(
        async () => {
          const flow = await this.currentFlow(page);
          if (flow && ["succeeded", "failed", "cancelled"].includes(flow.status) && flow.status !== expectedStatus) {
            throw new Error(
              `Expected flow status "${expectedStatus}", got "${flow.status}": ${flow.error || "no error detail"}`,
            );
          }
          return flow?.status;
        },
        { timeout: UI_WAIT_TIMEOUT_MS, message: `Flow must settle to ${expectedStatus}` },
      )
      .toBe(expectedStatus);
  }

  async approveArchitecture(page: Page, expectSucceeded = true): Promise<void> {
    const approveBtn = page
      .locator('[data-s2g-architecture-review="pending"]:visible')
      .getByRole("button", { name: "Approve architecture", exact: true });
    await expect
      .poll(
        async () => {
          const flow = await this.currentFlow(page);
          if (flow?.status === "failed") throw new Error(`Architecture review: ${flow.error}`);
          return approveBtn.isVisible();
        },
        { timeout: UI_WAIT_TIMEOUT_MS },
      )
      .toBe(true);
    await approveBtn.click();
    if (expectSucceeded) {
      await this.waitForFlowSettled(page, "succeeded");
    }
  }

  async waitForSpecReviewLink(page: Page): Promise<Locator> {
    const link = page.getByRole("link", { name: "Review in Spec Editor", exact: true });
    await expect
      .poll(
        async () => {
          const flow = await this.currentFlow(page);
          if (flow?.status === "failed") throw new Error(`Spec content review: ${flow.error}`);
          return link.isVisible();
        },
        { timeout: UI_WAIT_TIMEOUT_MS, message: "Review in Spec Editor link must appear" },
      )
      .toBe(true);
    return link;
  }

  async fillAndSubmitClarification(page: Page, answers: readonly string[]): Promise<void> {
    const anyCard = page.locator('[data-s2g-required-input="pending"], [data-question-key]').first();
    await anyCard.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    const reqInput = page.locator('[data-s2g-required-input="pending"]');
    if ((await reqInput.count()) > 0) {
      const inputs = reqInput.locator("input, textarea, select");
      const count = await inputs.count();
      for (let i = 0; i < count; i += 1) {
        const el = inputs.nth(i);
        const tag = await el.evaluate((node) => node.tagName.toLowerCase());
        const val = answers[i] ?? answers[0] ?? "u_inst";
        if (tag === "select") {
          const opts = await el.locator("option").allTextContents();
          if (opts.length > 0) await el.selectOption({ index: opts.length > 1 ? 1 : 0 });
        } else {
          await el.fill(val);
        }
      }
      await page.getByRole("button", { name: "Continue proposal", exact: true }).click();
      return;
    }

    const qCard = page.locator("[data-question-key]");
    await qCard.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    for (let i = 0; i < answers.length; i += 1) {
      const customBox = qCard.getByPlaceholder("Type your answer");
      if ((await customBox.count()) > 0) {
        await customBox.first().fill(answers[i]);
      } else {
        const optionButtons = qCard.locator("button").filter({ hasNotText: /^(Next|Submit|Skip|Approve|Refuse)$/ });
        if ((await optionButtons.count()) > 0) await optionButtons.first().click();
      }
      const submitBtn = qCard.getByRole("button", { name: /^Submit/i });
      if (await submitBtn.isVisible()) {
        assert.equal(i, answers.length - 1, "Question card has fewer questions than expected.");
        await submitBtn.click();
        await qCard.waitFor({ state: "hidden" });
        return;
      }
      await qCard.getByRole("button", { name: "Next", exact: true }).click();
    }
    throw new Error("Question card still needs an answer before submission.");
  }

  async openSpecInEditor(page: Page, specPath: string, editContextId?: string): ReturnType<typeof openSpecDocument> {
    let opened = await openSpecDocument(this.stack.urls.specUrl, specPath, { editContextId });
    if (opened.edit_access.mode === "read_only") {
      const binding = queryAssistantDb(this.stack.assistantStateDir).bindings.findLast(
        (row) => row.owner_document_key === opened.owner_document_key && row.edit_context_id,
      );
      assert.ok(binding, "Spec Editor launch: no active Assistant edit context for the saved Spec");
      opened = await openSpecDocument(this.stack.urls.specUrl, specPath, { editContextId: binding.edit_context_id });
    }
    assert.equal(opened.edit_access.mode, "edit", "Spec Editor launch: designer edit access is required");
    await page.goto(
      `${this.stack.urls.specUrl}/editor/?owner_document_key=${encodeURIComponent(opened.owner_document_key)}&edit_context_id=${encodeURIComponent(opened.edit_access.context_id)}`,
      { waitUntil: "domcontentloaded" },
    );
    await page.locator(".spec-paper").waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    return opened;
  }

  async openDesignInCircuitUi(
    page: Page,
    source: { owner_document_key: string; edit_access: { context_id: string; participant_id: string } },
    designId: string,
  ): Promise<{ documentId: string; editorUrl: string }> {
    const launched = await jsonFetch(
      `${this.stack.urls.specUrl}/circuit-designer/launch?owner_document_key=${encodeURIComponent(source.owner_document_key)}`,
      { entity_kind: "design", entity_id: designId },
      {
        "X-Spec-Edit-Context": source.edit_access.context_id,
        "X-Spec-Participant": source.edit_access.participant_id,
      },
    );
    assert.equal(launched.status, 200, `Circuit launch failed: ${JSON.stringify(launched.data)}`);
    assert.equal(launched.data.source_binding?.writable, true, "Circuit launch: Spec edit access is required.");
    const editorUrl = String(launched.data.editor_url);
    const documentId = new URL(editorUrl).searchParams.get("document_id")!;
    assert.ok(documentId, `Missing document_id on ${editorUrl}`);
    await page.goto(editorUrl, { waitUntil: "domcontentloaded" });
    await page.getByTestId("circuit-canvas").waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    return { documentId, editorUrl };
  }

  async sendCircuitProposalToDesigner(assistantPage: Page, circuitPage: Page): Promise<void> {
    const sendBtn = assistantPage.getByRole("button", { name: "Send to Circuit Designer", exact: true });
    await expect
      .poll(
        async () => {
          if (await sendBtn.isVisible()) return true;
          const turn = readSessionTelemetry(this.stack.assistantStateDir, []).turns.at(-1);
          if (turn?.stopReason && turn.stopReason !== "completed") {
            throw new Error(`Circuit proposal: ${turn.stopReason} — ${turn.error ?? "no diagnostic"}`);
          }
          return false;
        },
        { timeout: UI_WAIT_TIMEOUT_MS, message: "Send to Circuit Designer button must appear" },
      )
      .toBe(true);
    await sendBtn.click();

    await circuitPage.bringToFront();
    await circuitPage.getByRole("menuitem", { name: "Components", exact: true }).click();
    const reviewItem = circuitPage.getByRole("menuitem", { name: /^Review proposals(?: \d+)?$/ });
    await reviewItem.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await reviewItem.click();
  }

  async acceptStagedCircuitProposal(circuitPage: Page): Promise<void> {
    const acceptBtn = circuitPage.locator(".proposal-card").getByRole("button", { name: "Accept", exact: true }).first();
    await acceptBtn.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await acceptBtn.click();
    const notice = circuitPage.locator(".notice");
    await expect
      .poll(
        async () => {
          const message = (await notice.allTextContents()).join(" ");
          return /Proposal staged in a private draft|accepted|cannot be staged/i.test(message) ? message : "";
        },
        { timeout: 15_000, message: "Circuit Accept must report staging or acceptance" },
      )
      .not.toBe("");
    const closeBtn = circuitPage.getByRole("button", { name: "Close", exact: true });
    if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
      await closeBtn.first().click();
    }
  }

  async saveCircuitToSpec(circuitPage: Page): Promise<Record<string, any>> {
    const saveBtn = circuitPage.getByRole("button", { name: "Save to Spec", exact: true });
    await expect(saveBtn).toBeEnabled({ timeout: READY_TIMEOUT_MS });
    const [save] = await Promise.all([
      circuitPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/source/commit"),
        { timeout: READY_TIMEOUT_MS },
      ),
      saveBtn.click(),
    ]);
    const receipt = await save.json();
    assert.ok(save.ok() && receipt.accepted === true, `Circuit Save to Spec rejected: ${JSON.stringify(receipt)}`);
    await expect(circuitPage.locator(".notice")).toContainText("Changes saved to the source", {
      timeout: READY_TIMEOUT_MS,
    });
    return receipt;
  }

  async verifyAndGenerateInSpecEditorUi(
    editorPage: Page,
    entityKind: "component" | "design",
    entityId: string,
  ): Promise<string> {
    const card = editorPage.locator(`#${entityKind}-${entityId.replaceAll("_", "-")}`);
    await card.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    const optionsBtn = card.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / });
    await optionsBtn.click();
    const verifyLabel = entityKind === "design" ? "Verify Design" : "Verify Component";
    const [verification] = await Promise.all([
      editorPage.waitForResponse(
        (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/verify"),
      ),
      editorPage.getByRole("menu").getByRole("menuitem", { name: verifyLabel, exact: true }).click(),
    ]);
    assert.ok(verification.ok(), `Spec Editor Verify HTTP ${verification.status()}`);
    assert.equal((await verification.json()).status, "passed", "Spec Editor Verify did not pass");
    await expect(editorPage.locator(".app-toast").last()).toContainText("Lint passed");
    await expect(editorPage.getByRole("menu")).toHaveCount(0);

    await optionsBtn.click();
    const generate = editorPage.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true });
    await expect(generate).toBeEnabled();
    const [response] = await Promise.all([
      editorPage.waitForResponse(
        (event) =>
          event.request().method() === "POST" &&
          new URL(event.url()).pathname.endsWith("/activities/rtl.generate/executions"),
      ),
      generate.click(),
    ]);
    assert.equal(response.status(), 202, "Spec Editor Generate RTL did not enqueue a job");
    return (await response.json()).execution_id;
  }
}
