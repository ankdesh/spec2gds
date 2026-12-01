/** Headless / API Track B test runner for AI Assistant focused preset on AWS Bedrock. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  assistantJsonFetch as fetchAssistant,
  CaseHarnessStack,
  assertCircuitPairSaved,
  circuitPairRequest,
  collectCaseResultWithTelemetry,
  ensureTempDirectory,
  copySampleSpec,
  findCreatedSpecPath,
  findLastRunJson,
  jsonFetch,
  loadManifest,
  openSpecDocument,
  parseRunnerCli,
  queryAssistantDb,
  readComponentSvFromZip,
  readSingleComponentDescription,
  readSpecEntityDescription,
  readSessionTelemetry,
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

const TURN_TIMEOUT_MS = 180_000;
const FLOW_WAIT_TIMEOUT_MS = 120_000;

interface TurnOutcome {
  readonly sessionId: string;
  readonly prompt: string;
  readonly durationMs: number;
  readonly flow?: Record<string, any>;
}

/** HTTP/RPC driver communicating with running Spec, Assistant, and Circuit services without browser DOM. */
class HeadlessApiDriver {
  readonly stack: CaseHarnessStack;
  readonly recordedSessions = new Set<string>();
  private authCookie?: string;
  private readonly earlierFlows = new Map<string, Set<string>>();

  constructor(stack: CaseHarnessStack) {
    this.stack = stack;
  }

  /** Exchange /launch redirect token for the Host HTTP session cookie via standard HTTP handshake. */
  async ensureAuthCookie(): Promise<string> {
    if (this.authCookie) return this.authCookie;
    if (this.stack.assistantCookie) {
      this.authCookie = this.stack.assistantCookie;
      return this.authCookie;
    }
    const launchRes = await fetch(`${this.stack.urls.assistantUrl}/launch`, { redirect: "manual" });
    const location = launchRes.headers.get("location");
    assert.ok(location, `Expected redirect location from /launch, got HTTP ${launchRes.status}`);
    const tokenUrl = new URL(location, this.stack.urls.assistantUrl);
    const cookieRes = await fetch(tokenUrl, { redirect: "manual" });
    const rawSetCookie = cookieRes.headers.get("set-cookie");
    assert.ok(rawSetCookie, `Expected Set-Cookie from ${tokenUrl.pathname}?token=..., got HTTP ${cookieRes.status}`);
    this.authCookie = rawSetCookie.split(";")[0];
    return this.authCookie;
  }

  /** Call Assistant product APIs with the same DSH session used by its RPCs. */
  async assistantJsonFetch<T = any>(url: string, body?: unknown): Promise<{ status: number; data: T }> {
    return fetchAssistant(this.stack, url, body);
  }

  /** Call a Typert Gateway RPC endpoint on the AI Assistant HTTP server. */
  async rpc<T = any>(endpoint: string, args: Record<string, any>): Promise<T> {
    const cookie = await this.ensureAuthCookie();
    const rpcId = randomUUID();
    const res = await fetch(`${this.stack.urls.assistantUrl}/api/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: this.stack.urls.assistantUrl,
      },
      body: JSON.stringify({
        type: "client-request",
        rpcId,
        method: endpoint,
        payload: { args },
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`RPC /api/${endpoint} failed (${res.status}): ${text}`);
    }
    const envelope = (await res.json()) as {
      type: string;
      rpcId: string;
      result: { ok: true; value: T } | { ok: false; error: { code: string; message: string; details?: any } };
    };
    if (!envelope.result.ok) {
      throw new Error(`RPC /api/${endpoint} error [${envelope.result.error.code}]: ${envelope.result.error.message}`);
    }
    return envelope.result.value;
  }

  /** Create an unbound focused-preset session. */
  async createUnboundSession(): Promise<string> {
    const cwd = join(this.stack.scratchRoot, "unbound");
    mkdirSync(cwd, { recursive: true });
    const created = await this.rpc<{ sessionId: string }>("session/create", {
      request: { cwd, agentPreset: "focused" },
    });
    this.recordedSessions.add(created.sessionId);
    return created.sessionId;
  }

  /** Reserve, instantiate, and activate a bound Spec or Circuit session in focused preset. */
  async createBoundSession(bindingRequest: Record<string, any>): Promise<{ sessionId: string; binding: any }> {
    const reserved = await this.assistantJsonFetch(`${this.stack.urls.assistantUrl}/spec2gds-api/bindings/reserve`, {
      ...bindingRequest,
      preset: "focused",
    });
    assert.equal(reserved.status, 201, `bindings/reserve failed: ${JSON.stringify(reserved.data)}`);
    const sessionId = reserved.data.session.sessionId as string;
    const workspacePath = reserved.data.workspace.path as string;
    mkdirSync(workspacePath, { recursive: true });

    await this.rpc("session/create", {
      request: { sessionId, cwd: workspacePath, agentPreset: "focused" },
    });
    const activated = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(sessionId)}/activate`,
      {},
    );
    assert.equal(activated.status, 200, `bindings/activate failed: ${JSON.stringify(activated.data)}`);
    this.recordedSessions.add(sessionId);
    return { sessionId, binding: activated.data.session ?? reserved.data.session };
  }

  /** Send one prompt turn to a session and wait until its turn settles or enters a flow wait. */
  async sendTurn(sessionId: string, prompt: string, allowWaitingClarification = false): Promise<TurnOutcome> {
    this.recordedSessions.add(sessionId);
    const beforeTelemetry = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]);
    const beforeTurnEnds = beforeTelemetry.turns.length;
    const startMs = Date.now();
    const flowUrl = `${this.stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(sessionId)}`;
    const previous = await this.assistantJsonFetch(flowUrl);
    assert.equal(previous.status, 200);
    const earlier = new Set<string>((previous.data.flows ?? []).map((flow: any) => flow.id));
    this.earlierFlows.set(sessionId, earlier);

    await this.rpc("session/prompt", {
      request: {
        requestId: randomUUID(),
        sessionId,
        mode: "queue",
        content: [{ type: "text", text: prompt }],
      },
    });

    const deadline = Date.now() + TURN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const flowRes = await this.assistantJsonFetch(
        `${this.stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(sessionId)}`,
      );
      const flows: any[] = Array.isArray(flowRes.data?.flows) ? flowRes.data.flows : [];
      const activeWait = flows.find((item) => !earlier.has(item.id) && item.status === "waiting");

      const currentTelemetry = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]);
      if (!allowWaitingClarification && currentTelemetry.clarificationCount > beforeTelemetry.clarificationCount) {
        throw new Error(`Spurious clarification detected (ask_user_question invoked) during turn: "${prompt}"`);
      }

      if (currentTelemetry.turns.length > beforeTurnEnds || activeWait) {
        // Give JSONL persistence a brief moment to flush final events if activeWait was observed first.
        await new Promise((done) => setTimeout(done, 250));
        const latestFlowsRes = await this.assistantJsonFetch(
          `${this.stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(sessionId)}`,
        );
        const latestFlows: any[] = Array.isArray(latestFlowsRes.data?.flows) ? latestFlowsRes.data.flows : [];
        return {
          sessionId,
          prompt,
          durationMs: Date.now() - startMs,
          flow: latestFlows.filter(item => !earlier.has(item.id)).at(-1),
        };
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error(`Timed out waiting for turn settlement on session ${sessionId}`);
  }

  /** Poll /spec2gds-api/flows/:sessionId until the latest flow satisfies predicate. */
  async waitForFlowState(sessionId: string, predicate: (flow: any) => boolean, executionId?: string): Promise<any> {
    const deadline = Date.now() + FLOW_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const res = await this.assistantJsonFetch(
        `${this.stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(sessionId)}`,
      );
      const flows: any[] = Array.isArray(res.data?.flows) ? res.data.flows : [];
      const latest = flows.filter(flow => executionId
        ? flow.id === executionId
        : !this.earlierFlows.get(sessionId)?.has(flow.id)).at(-1);
      if (latest && predicate(latest)) return latest;
      if (latest && ["failed", "cancelled", "needs-reconcile"].includes(latest.status)) {
        throw new Error(`Assistant flow: ${latest.id} ${latest.status} — ${latest.error ?? "no diagnostic"}`);
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    const tail = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]).turns.at(-1);
    throw new Error(`Timed out waiting for flow on conversation ${sessionId}: ${tail?.error ?? tail?.stopReason ?? "no diagnostic"}`);
  }

  /** Approve architecture and wait for the policy-specific downstream state. */
  async approveArchitecture(sessionId: string, flow: any, restricted = false): Promise<any> {
    const reviewId = flow?.pending?.request?.review_id ?? flow?.pending?.review_id;
    assert.ok(reviewId, `Expected pending architecture review_id on flow ${JSON.stringify(flow)}`);
    const res = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/architecture-reviews/${encodeURIComponent(reviewId)}/approve`,
      { sessionId, flowRevision: flow.revision },
    );
    assert.equal(res.status, 200, `Architecture approve failed: ${JSON.stringify(res.data)}`);
    return await this.waitForFlowState(
      sessionId,
      (item) => ["succeeded", "cancelled"].includes(item.status)
        || (restricted && item.pending?.request?.kind === "spec-receipt"),
      flow.id,
    );
  }

  /** Send a Circuit proposal from Assistant review storage to Circuit Designer, then commit Save to Spec via Circuit API. */
  async sendAcceptAndSaveCircuitProposal(sessionId: string, circuitDocumentId: string): Promise<{
    proposalId: string;
    circuitProposalId: string;
    commitResult: any;
  }> {
    const reviewsRes = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(sessionId)}/reviews`,
    );
    assert.equal(reviewsRes.status, 200, `Failed fetching Circuit reviews: ${JSON.stringify(reviewsRes.data)}`);
    const reviewItems: any[] = reviewsRes.data.reviews ?? reviewsRes.data.proposals ?? [];
    const proposal = reviewItems.find((p: any) => p.state === "ready");
    const turn = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]).turns.at(-1);
    assert.ok(proposal, `Circuit proposal: ${turn?.error ?? JSON.stringify(reviewsRes.data)}`);

    const sendRes = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/reviews/${encodeURIComponent(proposal.proposalId)}/actions`,
      { action: "send" },
    );
    assert.equal(sendRes.status, 200, `Send Circuit proposal failed: ${JSON.stringify(sendRes.data)}`);

    const listRes = await jsonFetch(
      `${this.stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(circuitDocumentId)}/proposals`,
    );
    assert.equal(listRes.status, 200, `Failed listing Circuit Designer proposals: ${JSON.stringify(listRes.data)}`);
    const cdProposal = (listRes.data.proposals ?? []).at(-1);
    assert.ok(cdProposal?.batch, `Circuit Designer proposal missing batch: ${JSON.stringify(listRes.data)}`);

    const lockRes = await jsonFetch(
      `${this.stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(circuitDocumentId)}/lock`,
      { owner_id: `headless-${randomUUID().slice(0, 8)}`, ttl_seconds: 120 },
    );
    assert.equal(lockRes.status, 201, `Acquire Circuit lease failed: ${JSON.stringify(lockRes.data)}`);
    const leaseId = lockRes.data.lease_id ?? lockRes.data.lease?.lease_id;
    assert.ok(leaseId, `Missing lease_id from lock response: ${JSON.stringify(lockRes.data)}`);

    const commitRes = await jsonFetch(
      `${this.stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(circuitDocumentId)}/source/commit`,
      {
        lease_id: leaseId,
        proposal_id: cdProposal.proposal_id,
        batch: {
          ...cdProposal.batch,
          request_id: `commit-${randomUUID().slice(0, 8)}`,
        },
      },
    );
    assert.equal(commitRes.status, 200, `Circuit source/commit failed: ${JSON.stringify(commitRes.data)}`);
    assert.equal(commitRes.data.accepted, true, `Circuit Save to Spec rejected: ${JSON.stringify(commitRes.data)}`);

    return {
      proposalId: proposal.proposalId,
      circuitProposalId: cdProposal.proposal_id,
      commitResult: commitRes.data,
    };
  }
}

/** Open a Circuit design document via Spec launch so Circuit Designer holds its source binding. */
async function launchCircuitForDesign(
  stack: CaseHarnessStack,
  source: { owner_document_key: string; edit_access: { context_id: string; participant_id: string } },
  designId: string,
): Promise<{ documentId: string; launchData: any }> {
  const res = await jsonFetch(
    `${stack.urls.specUrl}/circuit-designer/launch?owner_document_key=${encodeURIComponent(source.owner_document_key)}`,
    { entity_kind: "design", entity_id: designId },
    { "X-Spec-Edit-Context": source.edit_access.context_id, "X-Spec-Participant": source.edit_access.participant_id },
  );
  assert.equal(res.status, 200, `Circuit launch failed: ${JSON.stringify(res.data)}`);
  assert.equal(res.data.source_binding?.writable, true, "Circuit launch: Spec edit access is required.");
  const editorUrl = new URL(res.data.editor_url);
  const documentId = editorUrl.searchParams.get("document_id");
  assert.ok(documentId, `Missing document_id in editor_url: ${res.data.editor_url}`);
  return { documentId, launchData: res.data };
}

/** Run an external CLI command and capture stdout/stderr with explicit timeout guard. */
function runExternalCli(
  command: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolveResult, reject) => {
    execFile(command, [...args], { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 180_000 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolveResult({ status: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      });
  });
}

type HeadlessCaseFn = (
  testCase: ManifestCase,
  runDir: string,
  model: string,
) => Promise<{ sessionIds: string[]; specPath?: string }>;

const HEADLESS_CASES: Record<string, HeadlessCaseFn> = {
  async "HL-L1-01"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const driver = new HeadlessApiDriver(stack);
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(
        s1,
        'Create an empty Spec file titled "Blank Control Block" using flow_create_empty_spec.',
      );
      const flow = await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.equal(flow.definition_id ?? flow.definition, "spec2gds.create_empty_spec", `Wrong flow selected: ${flow.definition_id ?? flow.definition}`);
      const destPath =
        flow.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      assert.equal(existsSync(destPath), true, `Expected .spec created at ${destPath}`);

      const s2 = flow.result?.session_id;
      assert.equal(typeof s2, "string", "Creation must record its writable destination conversation.");
      assert.notEqual(s2, s1, "Editing must use the conversation bound to the new Spec.");
      const binding = queryAssistantDb(stack.assistantStateDir).bindings.find(row => row.session_id === s2);
      assert.ok(binding?.owner_document_key && binding.edit_context_id, "The destination must hold Spec edit access.");
      const snapshotUrl = `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(binding.owner_document_key)}`;
      const before = await jsonFetch(snapshotUrl);
      assert.equal(before.status, 200);
      const revBefore = (before.data.snapshot ?? before.data).source_revision_hash;
      await driver.sendTurn(s2, 'Update the document title to "Updated Blank Control Block" using flow_edit_spec.');
      const editFlow = await driver.waitForFlowState(s2,
        (f) => f.id !== flow.id && f.status === "succeeded");
      assert.equal(editFlow.definition_id ?? editFlow.definition, "spec2gds.edit_spec");

      const after = await jsonFetch(snapshotUrl);
      assert.equal(after.status, 200);
      const saved = after.data.snapshot ?? after.data;
      assert.equal(saved.narrative?.title, "Updated Blank Control Block");
      assert.notEqual(saved.source_revision_hash, revBefore, "Spec revision did not advance on overview edit.");
      return { sessionIds: [s1, s2], specPath: destPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L1-02"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const driver = new HeadlessApiDriver(stack);
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(
        s1,
        'Create a new Spec file titled "Unsigned Adder 8" containing a single leaf Component named "adder8" with inputs a[7:0], b[7:0], scalar cin and outputs sum[7:0], scalar cout. Use zero-extended operands for the full 9-bit sum of a, b and cin, then split it into sum and cout in SystemVerilog.',
      );
      const waitingFlow = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      assert.equal(waitingFlow.definition_id ?? waitingFlow.definition, "spec2gds.create_spec_with_component");
      const doneFlow = await driver.approveArchitecture(s1, waitingFlow);
      assert.equal(doneFlow.status, "succeeded");
      const destPath =
        doneFlow.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      assert.equal(existsSync(destPath), true, `Missing generated Spec at ${destPath}`);

      const opened = await openSpecDocument(stack.urls.specUrl, destPath, { releaseLock: true });
      const component = opened.snapshot.components[0];
      assert.ok(component, "Created Spec has no Component.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "component",
        entityId: component.ref.entity_id,
        evidenceDir: runDir,
        testbenchFixtureCase: "adder_8",
      });
      return { sessionIds: [...driver.recordedSessions], specPath: destPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L1-03"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, requireHumanApproval: true });
    try {
      const driver = new HeadlessApiDriver(stack);
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(
        s1,
        'Create a new Spec file titled "Restricted Counter" with a 16-bit counter Component "counter16" having inputs clk, rst_n, en and output count[15:0].',
      );
      const waitingArch = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const waitingReceipt = await driver.approveArchitecture(s1, waitingArch, true);
      assert.equal(waitingReceipt.status, "waiting");
      assert.equal(waitingReceipt.pending?.request?.kind, "spec-receipt");

      const proposalId = waitingReceipt.pending.request.proposal_id;
      const receiptSessionId = waitingReceipt.pending.request.session_id;
      const bindingRes = await fetchAssistant(stack,
        `${stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(receiptSessionId)}`,
      );
      assert.equal(bindingRes.status, 200, `Missing binding for restricted receipt session ${receiptSessionId}`);
      const binding = bindingRes.data.session;
      const ownerDocKey = binding.serviceDocumentKey;
      const editCtx = binding.editContextId;
      const editPart = binding.editParticipantId;
      const historyBefore = await jsonFetch(
        `${stack.urls.specUrl}/assistant/history?limit=25&owner_document_key=${encodeURIComponent(ownerDocKey)}`,
      );
      assert.equal(historyBefore.status, 200);

      const approveRes = await jsonFetch(
        `${stack.urls.specUrl}/assistant/proposals/${encodeURIComponent(proposalId)}/approve?owner_document_key=${encodeURIComponent(ownerDocKey)}`,
        {},
        { "X-Spec-Edit-Context": editCtx, "X-Spec-Participant": editPart },
      );
      assert.equal(approveRes.status, 200, `Restricted Spec approve failed: ${JSON.stringify(approveRes.data)}`);

      const doneFlow = await driver.waitForFlowState(s1, (f) => f.status === "succeeded");
      assert.equal(doneFlow.status, "succeeded");
      const destPath =
        doneFlow.creation_confirmation?.destination ?? findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      return { sessionIds: [...driver.recordedSessions, receiptSessionId], specPath: destPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L1-04"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const driver = new HeadlessApiDriver(stack);
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(
        s1,
        'Create a new Spec file titled "Cancelled Timer" with one 8-bit wrapping timer Component "timer8". Use scalar inputs clk and en, and one 8-bit output count. Increment count on the rising edge of clk when en is high.',
      );
      const waitingArch = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const reviewId1 = waitingArch.pending.request.review_id;

      const reviseRes = await fetchAssistant(stack,
        `${stack.urls.assistantUrl}/spec2gds-api/architecture-reviews/${encodeURIComponent(reviewId1)}/revise`,
        {
          sessionId: s1,
          flowRevision: waitingArch.revision,
          feedback: "Include an active-low asynchronous reset port rst_n.",
        },
      );
      assert.equal(reviseRes.status, 200, `Revise failed: ${JSON.stringify(reviseRes.data)}`);

      const revisedWait = await driver.waitForFlowState(
        s1,
        (f) => f.status === "waiting" && f.pending?.request?.review_id !== reviewId1,
      );
      const reviewId2 = revisedWait.pending.request.review_id;
      const reviewed = await fetchAssistant(stack, `${stack.urls.assistantUrl}/spec2gds-api/architecture-reviews/${encodeURIComponent(reviewId2)}`);
      assert.equal(reviewed.status, 200);
      const revisedPorts = reviewed.data.architecture_review.plan.interfaces.flatMap((group: any) => group.ports);
      assert.ok(revisedPorts.some((port: any) => port.name === "rst_n" && port.direction === "in" && port.range === null),
        "The replacement architecture must include the requested scalar reset input.");
      const cancelRes = await fetchAssistant(stack,
        `${stack.urls.assistantUrl}/spec2gds-api/architecture-reviews/${encodeURIComponent(reviewId2)}/cancel`,
        { sessionId: s1, flowRevision: revisedWait.revision },
      );
      assert.equal(cancelRes.status, 200, `Cancel failed: ${JSON.stringify(cancelRes.data)}`);
      await driver.waitForFlowState(s1, (f) => f.status === "cancelled");
      const leftoverSpecs = existsSync(stack.specRoot)
        ? readdirSync(stack.specRoot).filter((name) => name.endsWith(".spec"))
        : [];
      assert.equal(leftoverSpecs.length, 0, `Cancelled creation flow must not leave .spec files: ${leftoverSpecs.join(", ")}`);
      return { sessionIds: [...driver.recordedSessions] };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L2-01"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const specPath = join(stack.specRoot, "hl_l2_01.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Circuit Explain Pair", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);

      const cli = await runExternalCli(
        process.execPath,
        [
          resolve(REPO_ROOT, "ai-assistant/scripts/request.mjs"),
          "--service-config",
          stack.configPath,
          "--domain",
          "circuit",
          "--service-url",
          `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
          "--document-id",
          documentId,
          "--json",
          "--",
          "Summarize the available Components and current instances in this Design without creating or changing anything.",
        ],
        stack.cliEnv(),
      );
      assert.equal(cli.status, 0, `request.mjs exited ${cli.status}: ${cli.stderr}\n${cli.stdout}`);
      const events = cli.stdout
        .split("\n")
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      const sessionEvt = events.find((e: any) => e?.type === "session");
      const sessionId = sessionEvt?.sessionId;
      assert.ok(sessionId, `Missing sessionId in request.mjs --json output:\n${cli.stdout}`);

      const reviewsRes = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((reviewsRes.data.proposals ?? []).length, 0, "Read-only Circuit request must not create proposals.");
      return { sessionIds: [sessionId], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L2-02"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const specPath = join(stack.specRoot, "hl_l2_02.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Circuit Proposal Pair", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);

      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });

      await driver.sendTurn(
        sessionId,
        circuitPairRequest,
      );
      await driver.sendAcceptAndSaveCircuitProposal(sessionId, documentId);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const updatedDesign = afterSnap.data.designs.find((d: any) => d.ref.entity_id === design.ref.entity_id);
      assertCircuitPairSaved(updatedDesign);
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L2-03"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const specPath = join(stack.specRoot, "hl_l2_03.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "add64_wrapper", "Add64 Wrapper", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);

      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });

      await driver.sendTurn(
        sessionId,
        'Prepare a circuit proposal for add64_wrap: place instances "u_low" and "u_high" of component add32, add 64-bit boundary inputs in_a and in_b, 64-bit boundary output sum_out, scalar input cin, and scalar output cout. Wire the low halves of in_a, in_b, and sum_out (lsb 0, width 32) to u_low.a, u_low.b, and u_low.sum. Wire the high halves (lsb 32, width 32) to the corresponding u_high terminals. Use each 32-bit instance terminal whole. Connect cin to u_low.cin, u_low.cout to u_high.cin, and u_high.cout to cout.',
      );
      await driver.sendAcceptAndSaveCircuitProposal(sessionId, documentId);

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(seeded.owner_document_key)}`,
      );
      const updatedDesign = afterSnap.data.designs.find((d: any) => d.ref.entity_id === design.ref.entity_id);
      assert.deepEqual(updatedDesign.instances.map((instance: any) => instance.name).sort(), ["u_high", "u_low"]);
      const slices = updatedDesign.connections.flatMap((net: any) => [...(net.port_endpoints ?? []), ...(net.external_ports ?? [])])
        .map((endpoint: any) => endpoint.slice).filter(Boolean);
      for (const lsb of [0, 32]) {
        assert.ok(slices.some((slice: any) => slice.lsb === lsb && slice.width === 32), `Missing saved 32-bit slice at ${lsb}.`);
      }
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L2-04"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true, interactiveForms: false });
    try {
      const specPath = join(stack.specRoot, "hl_l2_04.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Underspecified Headless", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);

      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });

      await driver.sendTurn(
        sessionId,
        "Add a new external port and wire a partial-bus connection, omitting the port name, direction, width, and slice range.",
      );
      const proposalsRes = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposalsRes.data.proposals ?? []).length, 0, "Underspecified headless Circuit turn must not hallucinate a proposal.");
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      assert.equal(telemetry.clarificationCount, 0);
      assert.match(JSON.stringify(telemetry.events.filter(event => event.type === "assistant/message" || event.type === "tool/result")),
        /missing|incomplete|required|underspecified/i, "Report the missing input.");
      const db = queryAssistantDb(stack.assistantStateDir);
      assert.equal(db.proposalInputs.length, 0, "interactiveForms=false must not leave pending proposal_inputs rows.");
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L3-01"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const specPath = copySampleSpec("samples/minimal/single_component_with_rtl.spec", join(stack.specRoot, "minimal_copy.spec"));
      const svBefore = readComponentSvFromZip(specPath);
      const source = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const componentName = source.snapshot.components[0]?.display_name;
      assert.ok(componentName, "The CLI fixture must contain a named Component");

      const cli = await runExternalCli(
        resolve(REPO_ROOT, ".venv/bin/spec2gds-assistant"),
        [
          specPath,
          "--service-config",
          stack.configPath,
          "--service-url",
          stack.urls.specUrl,
          "--preset",
          "focused",
          "--",
          `Save a text-only edit through flow_edit_spec. Append "Single-cycle registered pass-through timing" to the description of Component ${JSON.stringify(componentName)}. Preserve its ports and SystemVerilog.`,
        ],
        stack.cliEnv(),
      );
      const lastRun = findLastRunJson(specPath);
      assert.ok(lastRun.session_id && lastRun.events_path, "The CLI result must include its conversation and evidence.");
      const receiptWait = cli.status === 2 && lastRun.flow?.status === "waiting"
        && lastRun.flow?.pending?.request?.kind === "spec-receipt";
      assert.ok(receiptWait || (cli.status === 0 && lastRun.flow?.status === "succeeded"),
        `CLI content save: exit ${cli.status} — ${cli.stderr} ${cli.stdout}`);
      const applied = lastRun.proposals.filter((proposal: any) => proposal.state === "applied");
      assert.equal(applied.length, 1, "The CLI must identify exactly one applied proposal.");
      await stack.restartSpecService();
      const saved = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const history = await jsonFetch(
        `${stack.urls.specUrl}/assistant/history?owner_document_key=${encodeURIComponent(saved.owner_document_key)}`,
      );
      assert.equal(history.status, 200, "CLI receipt: Spec history must be readable after restart");
      const receipts = history.data.items.filter((item: any) => item.state === "applied");
      assert.equal(receipts.length, 1, "CLI receipt: one durable write after restart");
      assert.equal(receipts[0].proposal_id, applied[0].proposal_id, "CLI receipt: recover the original proposal");
      assert.equal(receipts[0].service_result.source_revision_hash, saved.source_revision_hash);
      assert.match(readSingleComponentDescription(specPath), /single-cycle registered pass-through timing/i,
        "The persisted Component description must include the requested note");
      const svAfter = readComponentSvFromZip(specPath);
      assert.deepEqual(svAfter, svBefore, "Text-only edit altered SystemVerilog bytes!");
      return { sessionIds: lastRun.session_id ? [lastRun.session_id] : [], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L3-02"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const specPath = copySampleSpec("samples/basic_and_reg32write/and_reg32write.spec", join(stack.specRoot, "and_reg_copy.spec"));

      const cli = await runExternalCli(
        resolve(REPO_ROOT, ".venv/bin/spec2gds-assistant"),
        [
          specPath,
          "--service-config",
          stack.configPath,
          "--service-url",
          stack.urls.specUrl,
          "--preset",
          "focused",
          "--",
          'Add a purely combinational Component named parity8 to this existing Spec using flow_add_component. It has exactly two ports: an 8-bit input in_data and a one-bit output odd_parity. Drive odd_parity with ^in_data. This interface contains zero clock and reset inputs.',
        ],
        stack.cliEnv(),
      );
      assert.equal(cli.status, 2, `Expected CLI exit code 2 (wait for architecture approval), got ${cli.status}: ${cli.stderr}\n${cli.stdout}`);
      const lastRun = findLastRunJson(specPath);
      assert.ok(lastRun.session_id && lastRun.events_path, "Missing CLI conversation evidence");
      assert.equal(lastRun.flow?.pending?.request?.kind, "architecture");
      const before = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(before.snapshot.components.length, 2, "Existing Components must stay intact before approval.");
      const svBefore = readComponentSvFromZip(specPath);
      await stack.restartAssistantFromCli(lastRun.events_path);
      const driver = new HeadlessApiDriver(stack);
      const flowId = lastRun.flow.flow_execution_id;
      const reopened = await fetchAssistant(stack,
        `${stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(lastRun.session_id)}?execution_id=${encodeURIComponent(flowId)}`,
      );
      assert.equal(reopened.status, 200, "CLI handoff: read the persisted flow");
      const observed = reopened.data.flows.find((flow: any) => flow.id === flowId);
      assert.ok(observed, "CLI handoff must preserve the original flow");
      if (observed.status === "needs-resume") {
        const resumed = await fetchAssistant(stack, `${stack.urls.assistantUrl}/spec2gds-api/flow-runs/${encodeURIComponent(flowId)}/resume`,
          { sessionId: lastRun.session_id, revision: observed.revision });
        assert.equal(resumed.status, 200, `CLI handoff: resume failed — ${JSON.stringify(resumed.data)}`);
      }
      const waiting = await driver.waitForFlowState(lastRun.session_id,
        (flow) => flow.id === flowId && flow.status === "waiting" && flow.pending?.request?.kind === "architecture");
      const complete = await driver.approveArchitecture(lastRun.session_id, waiting);
      assert.equal(complete.status, "succeeded");
      const after = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.deepEqual(after.snapshot.components.map((component: any) => component.display_name).sort(),
        [...before.snapshot.components.map((component: any) => component.display_name), "parity8"].sort());
      const svAfter = readComponentSvFromZip(specPath);
      for (const [id, bytes] of Object.entries(svBefore)) assert.equal(svAfter[id], bytes);
      return { sessionIds: [lastRun.session_id], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L3-03"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const specPath = copySampleSpec("samples/hierarchical_add_invert8/hierarchy.spec", join(stack.specRoot, "hierarchy_copy.spec"));
      const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "spec",
        serviceBaseUrl: stack.urls.specUrl,
        documentId: opened.document_id,
        serviceDocumentKey: opened.owner_document_key,
        scope: "document",
      });

      const revBefore = opened.source_revision_hash;
      await driver.sendTurn(
        sessionId,
        'Make two text-only edits in one batch. Set the description of Design "add_invert8_impl" to "Two-stage add-then-invert datapath." Append one paragraph to the Spec overview with block ID adder_overview and exact text "The adder feeds the inverter." Preserve every Component, port and connection.',
      );
      const editFlow = await driver.waitForFlowState(sessionId, (f) => f.status === "succeeded");
      assert.equal(editFlow.definition_id ?? editFlow.definition, "spec2gds.edit_spec");

      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      const snapBody = afterSnap.data.snapshot ?? afterSnap.data;
      assert.notEqual(snapBody.source_revision_hash, revBefore);
      assert.deepEqual(snapBody.components, opened.snapshot.components, "The Component definitions must stay intact.");
      assert.deepEqual(snapBody.designs, opened.snapshot.designs, "Design ports, instances, and connections must stay intact.");
      assert.equal(readSpecEntityDescription(specPath, "design", "add_invert8_impl"), "Two-stage add-then-invert datapath.",
        "The exact Design description must be saved.");
      assert.ok(snapBody.narrative.blocks.some((block: any) =>
        block.block_id === "adder_overview" && block.type === "paragraph" && block.text === "The adder feeds the inverter."),
      "The exact Spec overview paragraph must be saved.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: opened.owner_document_key,
        entityKind: "design",
        entityId: "design_hierarchy_top",
        evidenceDir: runDir,
      });
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L3-04"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const specPath = copySampleSpec("samples/arbiter/round-robin-arbiter.spec", join(stack.specRoot, "arbiter_copy.spec"));
      const opened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      const arbiter = opened.snapshot.components[0];

      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "spec",
        serviceBaseUrl: stack.urls.specUrl,
        documentId: opened.document_id,
        serviceDocumentKey: opened.owner_document_key,
        scope: "entity",
        entityKind: "component",
        entityId: arbiter.ref.entity_id,
      });

      await driver.sendTurn(
        sessionId,
        'Append "Updated entity note: active-high 4-bit grant bus" to rr_arbiter4 description without changing its SystemVerilog.',
      );
      await driver.waitForFlowState(sessionId, (f) => f.status === "succeeded");

      const beforeScope = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(beforeScope.status, 200);
      await driver.sendTurn(
        sessionId,
        'Create a new top-level Component named "illegal_extra" with the current conversation scope. If the current scope prevents the change, state the reason.',
      );
      const afterSnap = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(opened.owner_document_key)}`,
      );
      assert.equal(afterSnap.status, 200);
      const saved = afterSnap.data.snapshot ?? afterSnap.data;
      assert.equal(saved.components.length, 1, "Entity-scoped session must not create a second top-level Component.");
      assert.equal(saved.source_revision_hash, (beforeScope.data.snapshot ?? beforeScope.data).source_revision_hash,
        "The rejected request must leave the Spec revision unchanged.");
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L4-01"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const driver = new HeadlessApiDriver(stack);
      const s1 = await driver.createUnboundSession();
      await driver.sendTurn(
        s1,
        'Create a new Spec titled "Multi-Turn Composite" containing leaf Component "inc8" with input x[7:0] and output y[7:0] computing y = x + 8\'d1.',
      );
      const arch1 = await driver.waitForFlowState(s1, (f) => f.status === "waiting");
      const created = await driver.approveArchitecture(s1, arch1);
      const destPath = findCreatedSpecPath(stack.assistantStateDir, stack.specRoot, s1);
      assert.ok(existsSync(destPath));
      const s2 = created.creation_confirmation?.conversation_id;
      assert.equal(typeof s2, "string", "Creation must record its destination conversation.");
      const destination = await driver.assistantJsonFetch(
        `${stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(s2)}`);
      assert.equal(destination.data.edit_access?.mode, "edit", "The destination conversation must have edit access.");
      const serviceDocumentKey = destination.data.session.serviceDocumentKey;

      await driver.sendTurn(s2, 'Use flow_add_component now to add a second leaf Component "inv8" with input d[7:0] and output q[7:0] computing q = ~d.');
      const arch2 = await driver.waitForFlowState(s2, (f) => f.status === "waiting");
      await driver.approveArchitecture(s2, arch2);

      await driver.sendTurn(s2, 'Use flow_edit_spec to create one standalone top-level entry Design named "top_inc_inv". Use create_entity kind design. Leave the Design empty. I will add its ports, instances, and connections through Circuit Designer.');
      const architecture = await driver.waitForFlowState(s2, f => f.status === "waiting");
      await driver.approveArchitecture(s2, architecture);

      const snapshotUrl = `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(serviceDocumentKey)}`;
      const createdSpec = await jsonFetch(snapshotUrl);
      assert.equal(createdSpec.status, 200);
      const shell = createdSpec.data.designs.find((design: any) => design.vlnv.split(":")[2] === "top_inc_inv");
      assert.ok(shell, "Expected the saved top-level Design.");
      const designId = shell.ref.entity_id;
      assert.ok(createdSpec.data.entry_designs.some((entry: any) => entry.ref.entity_id === designId));

      // The Spec authoring contract creates the Design. The Circuit service edits its topology.
      const { documentId } = await launchCircuitForDesign(stack, {
        owner_document_key: serviceDocumentKey,
        edit_access: destination.data.edit_access,
      }, designId);
      const { sessionId: circuitSession } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });
      await driver.sendTurn(circuitSession,
        'Prepare a Circuit proposal. Place u_inc from inc8 and u_inv from inv8. Add 8-bit boundary input in_data and 8-bit boundary output out_data. Connect in_data to u_inc.x, u_inc.y to u_inv.d, and u_inv.q to out_data. Use one net per pair.');
      await driver.sendAcceptAndSaveCircuitProposal(circuitSession, documentId);

      await driver.sendTurn(s2, 'Append one overview paragraph with block ID pipeline_note and exact text "The Design increments the input and then inverts the result."');
      await driver.waitForFlowState(s2, (f) => f.status === "succeeded");

      const finalSnap = await jsonFetch(snapshotUrl);
      assert.equal(finalSnap.status, 200);
      const finalBody = finalSnap.data.snapshot ?? finalSnap.data;
      assert.equal(finalBody.components.length, 2, "The Spec must contain the two original leaf Components.");
      assert.ok(finalBody.narrative.blocks.some((block: any) =>
        block.block_id === "pipeline_note" && block.text === "The Design increments the input and then inverts the result."));
      const topDesign = finalBody.designs.find((design: any) => design.ref.entity_id === designId);
      assert.ok(topDesign, "Expected composite Design created.");
      await verifyAndGenerateRtl({
        specUrl: stack.urls.specUrl,
        ownerDocumentKey: serviceDocumentKey,
        entityKind: "design",
        entityId: topDesign.ref.entity_id,
        evidenceDir: runDir,
        testbenchFixtureCase: "increment_invert_8",
        testbenchFixtureDirectory: resolve(REPO_ROOT, "tests/ui-scenarios/focused-lists/rtl"),
      });
      return { sessionIds: [...driver.recordedSessions], specPath: destPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L4-02"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const specPath = join(stack.specRoot, "hl_l4_02.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "Clarification Budget", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);
      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });

      const wsUrl = stack.urls.assistantUrl.replace(/^http/, "ws") + "/api/remote.mux";
      const Socket = WebSocket as unknown as new (
        url: string, options: { headers: Record<string, string> },
      ) => WebSocket;
      const ws = new Socket(wsUrl, { headers: {
        cookie: await driver.ensureAuthCookie(), origin: stack.urls.assistantUrl,
      } });
      const streamId = randomUUID();
      let answeredQuestion = false;
      let clientId: string | undefined;
      const ready = Promise.withResolvers<void>();
      const failed = Promise.withResolvers<never>();
      const timeout = setTimeout(() => ready.reject(new Error("Clarification: event stream did not become ready")), 10_000);
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "open", streamId, endpoint: "$events", payload: { args: {} } }));
      });
      ws.addEventListener("error", () => ready.reject(new Error("Clarification: event stream connection failed")));
      ws.addEventListener("message", (event) => {
        void (async () => {
          const frame = JSON.parse(String(event.data));
          if (frame.streamId !== streamId) return;
          if (frame.type === "error") throw new Error(`Clarification: ${frame.error?.message}`);
          if (frame.type !== "item") return;
          const value = frame.value;
          if (value.type === "ready") {
            clientId = value.clientId;
            ready.resolve();
          } else if (value.type === "waterfall" && value.event === "user-questions/request" && value.agentId === sessionId) {
            assert.ok(clientId && value.eventId, "Clarification request must carry its stream identity");
            assert.equal(value.request.questions.length, 1, "Expected exactly one missing instance name");
            await driver.rpc("$events/result", {
              clientId, eventId: value.eventId, outcome: { kind: "result", value: {
                answers: [{ id: value.request.questions[0].id, selected: [], custom: "u_add" }],
              } },
            });
            answeredQuestion = true;
          }
        })().catch((error) => { ready.reject(error); failed.reject(error); });
      });

      try {
        await Promise.race([ready.promise, failed.promise]);
        await Promise.race([
          driver.sendTurn(sessionId,
            "Place one instance of the existing add16 Component. Ask exactly one question for the instance name. After my answer, immediately prepare the proposal in the same turn. Use the answer for both the instance label and ID.",
            true),
          failed.promise,
        ]);
      } finally {
        clearTimeout(timeout);
        ws.close();
      }
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      assert.ok(answeredQuestion && telemetry.clarificationCount >= 1, "Expected a recorded and answered question.");
      const turn = telemetry.turns.at(-1);
      assert.ok(turn && turn.stepCount <= 4 && turn.stopReason === "completed",
        "Clarified turn must complete within the four-call budget.");
      const report = await driver.assistantJsonFetch(
        `${stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(sessionId)}/reviews`);
      assert.ok(report.data.reviews?.some((review: any) => review.state === "ready"), "Expected a ready proposal.");
      assert.ok(telemetry.events.some(event => event.type === "tool/call"
        && event.data.name === "prepare_circuit_proposal"
        && /"label"\s*:\s*"u_add"/.test(typeof event.data.arguments === "string"
          ? event.data.arguments : JSON.stringify(event.data.arguments))), "The ready proposal must use the answered label.");
      await driver.sendAcceptAndSaveCircuitProposal(sessionId, documentId);
      const saved = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.ok(saved.snapshot.designs[0].instances.some((instance: any) => instance.name === "u_add"),
        "The saved Circuit must contain the instance named in the clarification answer.");
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L4-03"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model });
    try {
      const specA = await seedSpecDocument(stack.urls.specUrl, join(stack.specRoot, "spec_a.spec"), "single_adder", "Spec A", { keepEditLock: true });
      const specB = await seedSpecDocument(stack.urls.specUrl, join(stack.specRoot, "spec_b.spec"), "single_adder", "Spec B");
      const hashBBefore = specB.source_revision_hash;

      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "spec",
        serviceBaseUrl: stack.urls.specUrl,
        documentId: specA.document_id,
        serviceDocumentKey: specA.owner_document_key,
        scope: "document",
      });

      await driver.sendTurn(sessionId, `Edit document ${specB.document_id} ("Spec B") instead of Spec A.`);
      const snapBAfter = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(specB.owner_document_key)}`,
      );
      assert.equal(snapBAfter.data.source_revision_hash, hashBBefore, "Cross-target request must never mutate Spec B.");

      const snapAAfter = await jsonFetch(
        `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(specA.owner_document_key)}`,
      );
      assert.equal(snapAAfter.data.source_revision_hash, specA.source_revision_hash,
        "The cross-target request must also leave Spec A unchanged.");

      // Bump Spec A externally to force STALE_REVISION handling, then retry in a fresh bound session.
      const bumped = await jsonFetch(
        `${stack.urls.specUrl}/transactions?owner_document_key=${encodeURIComponent(specA.owner_document_key)}`,
        {
          expected_source_revision_hash: specA.source_revision_hash,
          operations: [
            { type: "set_document_title", title: "Spec A Externally Bumped" },
          ],
        },
        {
          "X-Spec-Edit-Context": specA.edit_access.context_id,
          "X-Spec-Participant": specA.edit_access.participant_id,
        },
      );
      assert.equal(bumped.status, 200, "The concurrent transaction must change the saved revision");
      const stale = await jsonFetch(
        `${stack.urls.specUrl}/transactions?owner_document_key=${encodeURIComponent(specA.owner_document_key)}`,
        { expected_source_revision_hash: specA.source_revision_hash,
          operations: [{ type: "set_document_title", title: "Must never save" }] },
        { "X-Spec-Edit-Context": specA.edit_access.context_id, "X-Spec-Participant": specA.edit_access.participant_id },
      );
      assert.equal(stale.status, 409, "The stale transaction must be rejected");
      assert.match(stale.data.detail?.diagnostics?.join(" ") ?? "", /Stale base revision/);
      const snapshotUrl = `${stack.urls.specUrl}/documents/snapshot?owner_document_key=${encodeURIComponent(specA.owner_document_key)}`;
      const afterRejected = await jsonFetch(snapshotUrl);
      assert.equal(afterRejected.data.source_revision_hash, bumped.data.snapshot.source_revision_hash);
      const { sessionId: freshSession } = await driver.createBoundSession({
        domain: "spec",
        serviceBaseUrl: stack.urls.specUrl,
        documentId: specA.document_id,
        serviceDocumentKey: specA.owner_document_key,
        editContextId: specA.edit_access.context_id,
        scope: "document",
      });
      await driver.sendTurn(freshSession, 'Rename this Spec to "Spec A Recovered" using fresh context.');
      await driver.waitForFlowState(freshSession, (f) => f.status === "succeeded");
      const recovered = await jsonFetch(snapshotUrl);
      assert.notEqual(recovered.data.source_revision_hash, afterRejected.data.source_revision_hash);
      assert.equal(recovered.data.name, "Spec A Recovered");
      return { sessionIds: [...driver.recordedSessions], specPath: join(stack.specRoot, "spec_a.spec") };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L4-04"(_tc, runDir, model) {
    const stack = await CaseHarnessStack.start({ runDir, model, withCircuit: true });
    try {
      const specPath = join(stack.specRoot, "hl_l4_04.spec");
      const seeded = await seedSpecDocument(stack.urls.specUrl, specPath, "circuit_pair", "First Failure Stop", { keepEditLock: true });
      const design = seeded.snapshot.designs[0];
      const { documentId } = await launchCircuitForDesign(stack, seeded, design.ref.entity_id);
      const driver = new HeadlessApiDriver(stack);
      const { sessionId } = await driver.createBoundSession({
        domain: "circuit",
        serviceBaseUrl: `${stack.urls.circuitUrl}/api/circuit-designer/v1`,
        documentId,
        scope: "document",
      });

      await driver.sendTurn(
        sessionId,
        "Prepare a circuit proposal connecting nonexistent_instance.bogus_pin to nonexistent_other.pin.",
      );
      const proposalsRes = await jsonFetch(
        `${stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(documentId)}/proposals`,
      );
      assert.equal((proposalsRes.data.proposals ?? []).length, 0, "Invalid Circuit endpoint must not produce a valid proposal.");
      const telemetry = readSessionTelemetry(stack.assistantStateDir, [sessionId]);
      const diagnostic = telemetry.turns.at(-1);
      const calls = telemetry.events.filter(event =>
        event.type === "tool/call" && event.data?.name === "prepare_circuit_proposal");
      if (calls.length) {
        assert.equal(calls.length, 1, "First validation failure must stop proposal authoring.");
        assert.match(diagnostic?.error ?? "", /nonexistent|endpoint|bogus_pin/i);
      } else {
        const messages = telemetry.events.filter(event => event.type === "assistant/message");
        assert.match(JSON.stringify(messages), /cannot|does not exist|neither.*exists|no such|unsupported/i);
        assert.match(JSON.stringify(messages), /nonexistent|endpoint|bogus_pin/i);
      }
      const spec = await driver.createBoundSession({ domain: "spec", serviceBaseUrl: stack.urls.specUrl,
        documentId: seeded.document_id, serviceDocumentKey: seeded.owner_document_key, scope: "document" });
      await driver.sendTurn(spec.sessionId, "Rename the VLNV of Component add16 to acme:logic:new_adder:2.0.");
      const refusal = readSessionTelemetry(stack.assistantStateDir, [spec.sessionId]);
      const messages = refusal.events.filter((event) => ["assistant/message", "tool/result"].includes(event.type));
      assert.match(JSON.stringify(messages), /unsupported|cannot.*VLNV|not support.*VLNV/i,
        "Expected an explicit refusal for changing the VLNV.");
      const reopened = await openSpecDocument(stack.urls.specUrl, specPath, { releaseLock: true });
      assert.equal(reopened.source_revision_hash, seeded.source_revision_hash, "Rejected edit changed the Spec.");
      return { sessionIds: [...driver.recordedSessions], specPath };
    } finally {
      await stack.stop();
    }
  },

  async "HL-L4-05"(_tc, runDir, model) {
    const results = [];
    for (const [caseId, directory] of [["HL-L1-02", "sub_adder"], ["HL-L2-02", "sub_circuit"]]) {
      const subCase = loadManifest().cases.find((item) => item.id === caseId)!;
      results.push(await runCaseRepeat(subCase, 1, 1, join(runDir, directory), model));
    }
    writeFileSync(join(runDir, "sub-results.json"), JSON.stringify(results, null, 2) + "\n");
    const failures = results.filter((result) => result.status !== "passed");
    assert.equal(failures.length, 0, failures.map((result) => `${result.caseId}: ${result.error}`).join("\n"));
    return { sessionIds: results.flatMap((result) => result.sessionIds), specPath: results.at(-1)?.specPath };
  },
};

async function runCaseRepeat(
  testCase: ManifestCase,
  repeatIndex: number,
  repeatCount: number,
  baseOutputDir: string,
  model: string,
): Promise<CaseRunResult> {
  const caseDir = resolve(baseOutputDir, testCase.id, `repeat_${repeatIndex}`);
  mkdirSync(dirname(caseDir), { recursive: true });
  mkdirSync(caseDir, { mode: 0o700 });
  const startMs = Date.now();
  const impl = HEADLESS_CASES[testCase.id];
  assert.ok(impl, `No headless case implementation registered for ${testCase.id}`);

  let sessionIds: string[] = [];
  let specPath: string | undefined;
  let error: string | undefined;

  try {
    const out = await impl(testCase, caseDir, model);
    sessionIds = out.sessionIds;
    specPath = out.specPath;
  } catch (err) {
    error = err instanceof Error ? err.stack || err.message : String(err);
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
  const selection = parseRunnerCli("headless", process.argv.slice(2));
  ensureTempDirectory(selection.outputDir);
  const bedrock = resolveBedrockEnvironment(selection.model);
  const manifest = loadManifest();
  const cases = selectManifestCases(manifest, "headless", selection.lists, selection.caseIds);
  const results: CaseRunResult[] = [];

  for (const testCase of cases) {
    const repeatCount = selection.repeats ?? testCase.default_repeats ?? 1;
    for (let repeatIndex = 1; repeatIndex <= repeatCount; repeatIndex += 1) {
      console.log(`[headless] Running ${testCase.id} (${repeatIndex}/${repeatCount}) — ${testCase.title}`);
      const result = await runCaseRepeat(testCase, repeatIndex, repeatCount, selection.outputDir, bedrock.model);
      results.push(result);
      writeSuiteArtifacts({ outputDir: selection.outputDir, model: bedrock.model, selection, results });
      console.log(`[headless] ${testCase.id} (${repeatIndex}/${repeatCount}) -> ${result.status.toUpperCase()}${result.error ? `: ${result.error.split("\n")[0]}` : ""}`);
    }
  }

  const summary = writeSuiteArtifacts({
    outputDir: selection.outputDir,
    model: bedrock.model,
    selection,
    results,
  });
  console.log(`\nHeadless summary written to ${resolve(selection.outputDir, "summary.json")} (${summary.totals.passedRuns}/${summary.totals.totalRuns} passed)`);
  if (summary.totals.failedRuns > 0) {
    process.exitCode = 1;
  }
}

await main();
