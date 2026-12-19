/** Headless API driver for one-shot AI Assistant capability checks against real services. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  assistantJsonFetch as fetchAssistant,
  jsonFetch,
  readSessionTelemetry,
  type CaseHarnessStack,
} from "../focused-lists/harness_env.js";

const TURN_TIMEOUT_MS = 180_000;
const FLOW_WAIT_TIMEOUT_MS = 120_000;
const POLL_DELAY_MS = 250;

export interface HeadlessTurnOutcome {
  readonly sessionId: string;
  readonly prompt: string;
  readonly durationMs: number;
  readonly flow?: Record<string, any>;
  readonly assistantText: string;
}

/** HTTP/RPC driver communicating with running Spec, Assistant, and Circuit services without browser DOM. */
export class CapabilityHeadlessDriver {
  readonly stack: CaseHarnessStack;
  readonly recordedSessions = new Set<string>();
  private readonly earlierFlows = new Map<string, Set<string>>();

  constructor(stack: CaseHarnessStack) {
    this.stack = stack;
  }

  /** Call Assistant product HTTP APIs from the configured Assistant origin. */
  async assistantJsonFetch<T = any>(url: string, body?: unknown): Promise<{ status: number; data: T }> {
    return fetchAssistant(this.stack, url, body);
  }

  /** Call a Typert Gateway RPC endpoint on the AI Assistant server. */
  async rpc<T = any>(endpoint: string, args: Record<string, any>): Promise<T> {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const rpcId = randomUUID();
      const res = await fetch(`${this.stack.urls.assistantUrl}/api/${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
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
        throw new Error(`RPC /api/${endpoint} failed (${res.status}): ${await res.text()}`);
      }
      const envelope = (await res.json()) as {
        result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } };
      };
      if (!envelope.result.ok) {
        const transient = envelope.result.error.code === "gateway/service-unavailable"
          || /sessionController.*unavailable/i.test(envelope.result.error.message);
        if (transient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        throw new Error(`RPC /api/${endpoint} error [${envelope.result.error.code}]: ${envelope.result.error.message}`);
      }
      return envelope.result.value;
    }
    throw new Error(`RPC /api/${endpoint} failed after ${maxAttempts} attempts`);
  }

  /** Create an unbound focused-preset conversation. */
  async createUnboundSession(): Promise<string> {
    const cwd = join(this.stack.scratchRoot, "unbound");
    mkdirSync(cwd, { recursive: true });
    const created = await this.rpc<{ sessionId: string }>("session/create", {
      request: { cwd, agentPreset: "focused" },
    });
    this.recordedSessions.add(created.sessionId);
    return created.sessionId;
  }

  /** Reserve, create, and activate a bound Spec or Circuit conversation in focused preset. */
  async createBoundSession(bindingRequest: Record<string, any>): Promise<{ sessionId: string; binding: any }> {
    const reserved = await this.assistantJsonFetch(`${this.stack.urls.assistantUrl}/spec2gds-api/bindings/reserve`, {
      ...bindingRequest,
      preset: "focused",
    });
    assert.equal(reserved.status, 201, `bindings/reserve failed: ${JSON.stringify(reserved.data)}`);
    const sessionId = String(reserved.data.session.sessionId);
    const workspacePath = String(reserved.data.workspace.path);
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

  /** Read the final assistant text message from JSONL events for a session. */
  latestAssistantText(sessionId: string): string {
    const telemetry = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]);
    const msgs = telemetry.events.filter((e) => e.type === "assistant/message");
    const last = msgs.at(-1);
    const content = last?.data?.message?.content ?? last?.data?.content ?? [];
    if (!Array.isArray(content)) return "";
    return content
      .filter((block: any) => block?.type === "text" && typeof block.text === "string")
      .map((block: any) => String(block.text))
      .join("\n");
  }

  /** Send one prompt turn and wait until the turn settles or enters a flow wait. */
  async sendTurn(
    sessionId: string,
    prompt: string,
    options: { readonly allowClarification?: boolean; readonly allowNonCompletedStop?: boolean } = {},
  ): Promise<HeadlessTurnOutcome> {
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
      const flowRes = await this.assistantJsonFetch(flowUrl);
      const flows: any[] = Array.isArray(flowRes.data?.flows) ? flowRes.data.flows : [];
      const activeWait = flows.find((item) => !earlier.has(item.id) && item.status === "waiting");

      const currentTelemetry = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]);
      if (!options.allowClarification && currentTelemetry.clarificationCount > beforeTelemetry.clarificationCount) {
        throw new Error(`Spurious clarification detected (ask_user_question invoked) during turn: "${prompt}"`);
      }

      if (currentTelemetry.turns.length > beforeTurnEnds || activeWait) {
        await new Promise((done) => setTimeout(done, POLL_DELAY_MS));
        const latestFlowsRes = await this.assistantJsonFetch(flowUrl);
        const latestFlows: any[] = Array.isArray(latestFlowsRes.data?.flows) ? latestFlowsRes.data.flows : [];
        const tailTurn = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]).turns.at(-1);
        if (!options.allowNonCompletedStop && tailTurn?.stopReason && tailTurn.stopReason !== "completed") {
          throw new Error(`Assistant turn: ${tailTurn.stopReason} — ${tailTurn.error ?? "no diagnostic"}`);
        }
        return {
          sessionId,
          prompt,
          durationMs: Date.now() - startMs,
          flow: latestFlows.filter((item) => !earlier.has(item.id)).at(-1),
          assistantText: this.latestAssistantText(sessionId),
        };
      }
      await new Promise((done) => setTimeout(done, POLL_DELAY_MS));
    }
    throw new Error(`Timed out waiting for turn settlement on session ${sessionId}`);
  }

  /** Poll /spec2gds-api/flows/:sessionId until the target flow reaches a desired state. */
  async waitForFlowState(
    sessionId: string,
    predicate: (flow: any) => boolean,
    options: { readonly executionId?: string; readonly allowTerminalFailure?: boolean } = {},
  ): Promise<any> {
    const deadline = Date.now() + FLOW_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const res = await this.assistantJsonFetch(
        `${this.stack.urls.assistantUrl}/spec2gds-api/flows/${encodeURIComponent(sessionId)}`,
      );
      const flows: any[] = Array.isArray(res.data?.flows) ? res.data.flows : [];
      const latest = flows
        .filter((flow) =>
          options.executionId ? flow.id === options.executionId : !this.earlierFlows.get(sessionId)?.has(flow.id),
        )
        .at(-1);
      if (latest && predicate(latest)) return latest;
      if (
        !options.allowTerminalFailure &&
        latest &&
        ["failed", "cancelled", "needs-reconcile"].includes(latest.status)
      ) {
        throw new Error(`Assistant flow: ${latest.id} ${latest.status} — ${latest.error ?? "no diagnostic"}`);
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    const tail = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]).turns.at(-1);
    throw new Error(
      `Timed out waiting for flow on conversation ${sessionId}: ${tail?.error ?? tail?.stopReason ?? "no diagnostic"}`,
    );
  }

  /** Approve pending architecture review and wait for downstream completion or restricted wait. */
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
      (item) =>
        ["succeeded", "cancelled"].includes(item.status) ||
        (restricted && item.pending?.request?.kind === "spec-receipt"),
      { executionId: flow.id },
    );
  }

  /** Revise pending architecture review with feedback and await replacement review. */
  async reviseArchitecture(sessionId: string, flow: any, feedback: string): Promise<any> {
    const reviewId = flow?.pending?.request?.review_id ?? flow?.pending?.review_id;
    assert.ok(reviewId, `Expected pending architecture review_id on flow ${JSON.stringify(flow)}`);
    const res = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/architecture-reviews/${encodeURIComponent(reviewId)}/revise`,
      { sessionId, flowRevision: flow.revision, feedback },
    );
    assert.equal(res.status, 200, `Architecture revise failed: ${JSON.stringify(res.data)}`);
    return await this.waitForFlowState(
      sessionId,
      (item) =>
        item.status === "waiting" &&
        (item.pending?.request?.review_id ?? item.pending?.review_id) &&
        (item.pending?.request?.review_id ?? item.pending?.review_id) !== reviewId,
    );
  }

  /** Cancel an active/waiting flow execution. */
  async cancelFlow(sessionId: string, flow: any): Promise<any> {
    const res = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/flow-runs/${encodeURIComponent(flow.id)}/cancel`,
      { sessionId, revision: flow.revision },
    );
    assert.equal(res.status, 200, `Flow cancel failed: ${JSON.stringify(res.data)}`);
    return await this.waitForFlowState(sessionId, (item) => item.status === "cancelled", {
      executionId: flow.id,
      allowTerminalFailure: true,
    });
  }

  /** Fetch ready Circuit proposal from Assistant reviews and return it. */
  async getReadyCircuitProposal(sessionId: string): Promise<any> {
    const reviewsRes = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/bindings/${encodeURIComponent(sessionId)}/reviews`,
    );
    assert.equal(reviewsRes.status, 200, `Failed fetching Circuit reviews: ${JSON.stringify(reviewsRes.data)}`);
    const reviewItems: any[] = reviewsRes.data.reviews ?? reviewsRes.data.proposals ?? [];
    const proposal = reviewItems.find((p: any) => p.state === "ready");
    const turn = readSessionTelemetry(this.stack.assistantStateDir, [sessionId]).turns.at(-1);
    assert.ok(proposal, `Circuit proposal: ${turn?.error ?? JSON.stringify(reviewsRes.data)}`);
    return proposal;
  }

  /** Send a ready Circuit proposal, acquire lease, and Save to Spec via Circuit API. */
  async sendAcceptAndSaveCircuitProposal(sessionId: string, circuitDocumentId: string): Promise<{
    proposalId: string;
    circuitProposalId: string;
    commitResult: any;
  }> {
    const proposal = await this.getReadyCircuitProposal(sessionId);
    const sendRes = await this.assistantJsonFetch(
      `${this.stack.urls.assistantUrl}/spec2gds-api/reviews/${encodeURIComponent(proposal.proposalId)}/actions`,
      { action: "send" },
    );
    assert.equal(sendRes.status, 200, `Send Circuit proposal failed: ${JSON.stringify(sendRes.data)}`);

    const listRes = await jsonFetch(
      `${this.stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(circuitDocumentId)}/proposals`,
    );
    assert.equal(listRes.status, 200, `Failed listing Circuit proposals: ${JSON.stringify(listRes.data)}`);
    const cdProposal = (listRes.data.proposals ?? []).at(-1);
    assert.ok(cdProposal?.batch, `Circuit proposal missing batch: ${JSON.stringify(listRes.data)}`);

    const lockRes = await jsonFetch(
      `${this.stack.urls.circuitUrl}/api/circuit-designer/v1/documents/${encodeURIComponent(circuitDocumentId)}/lock`,
      { owner_id: `cap-headless-${randomUUID().slice(0, 8)}`, ttl_seconds: 120 },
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
