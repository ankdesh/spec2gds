/** Shared isolated runtime, AWS Bedrock patch provisioning, spec seeding, and diagnostic archival. */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyFailureCues,
  summarizeResults,
  VALID_LIST_IDS,
  type CaseRunResult,
  type CaseRunTelemetry,
  type CliSelectionOptions,
  type ListId,
  type ManifestCase,
  type ManifestDocument,
  type SuiteSummary,
  type Track,
  type TurnTelemetry,
} from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../../..");
export const UI_SCENARIOS_ROOT = resolve(HERE, "..");
export const MANIFEST_PATH = resolve(HERE, "manifest.json");
export const DEFAULT_BEDROCK_MODEL = "qwen.qwen3-coder-next";
export const READY_POLL_TIMEOUT_MS = 45_000;
export const POLL_INTERVAL_MS = 150;
export const DEFAULT_MAX_STEPS_PER_TURN = 3;

export interface ServiceUrls {
  readonly specUrl: string;
  readonly assistantUrl: string;
  readonly circuitUrl: string;
  readonly circuitUiUrl: string;
}

export interface ManagedProcess {
  readonly name: string;
  readonly pid: number;
  authenticatedEntryUrl(): string | undefined;
  stop(): Promise<void>;
}

export interface ParsedSessionTelemetry {
  readonly sessionIds: readonly string[];
  readonly events: readonly Record<string, any>[];
  readonly turns: readonly TurnTelemetry[];
  readonly totalSteps: number;
  readonly clarificationCount: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
}

export interface AssistantDbSnapshot {
  readonly bindings: readonly Record<string, any>[];
  readonly architectureReviews: readonly Record<string, any>[];
  readonly reviews: readonly Record<string, any>[];
  readonly proposalInputs: readonly Record<string, any>[];
  readonly creationRequests: readonly Record<string, any>[];
}

/** Load and validate the canonical focused-preset test manifest. */
export function loadManifest(): ManifestDocument {
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as ManifestDocument;
}

/** Parse shared CLI flags for both ui_runner.ts and headless_runner.ts. */
export function parseRunnerCli(track: Track, argv: readonly string[]): CliSelectionOptions {
  const lists: ListId[] = [];
  const caseIds: string[] = [];
  let repeats: number | undefined;
  let model: string | undefined;
  let outputDir = resolve(REPO_ROOT, "temp", `TEMP_focused_eval_${track}_${Date.now()}`);
  let headed = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") continue;
    if (token === "--headed") {
      headed = true;
      continue;
    }
    if (["--list", "--case", "--repeats", "--model", "--output"].includes(token)) {
      const value = argv[++index];
      if (!value) throw new Error(`${token} requires a value`);
      if (token === "--list") {
        for (const item of value.split(",")) {
          const trimmed = item.trim() as ListId;
          if (!VALID_LIST_IDS.includes(trimmed)) {
            throw new Error(`Invalid --list value: ${item}`);
          }
          lists.push(trimmed);
        }
      } else if (token === "--case") {
        for (const item of value.split(",")) {
          caseIds.push(item.trim());
        }
      } else if (token === "--repeats") {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new Error(`--repeats must be a positive integer, got ${value}`);
        }
        repeats = parsed;
      } else if (token === "--model") {
        model = value.trim();
      } else if (token === "--output") {
        outputDir = isAbsolute(value) ? value : resolve(UI_SCENARIOS_ROOT, value);
      }
      continue;
    }
    throw new Error(`Unsupported CLI option: ${token}`);
  }

  return {
    track,
    lists: lists.length > 0 ? lists : ["list1", "list2", "list3"],
    caseIds,
    repeats,
    model,
    outputDir,
    headed,
  };
}

/** Resolve and validate the Bedrock model and ambient AWS credentials fail-early. */
export function resolveBedrockEnvironment(modelOverride?: string): {
  readonly model: string;
  readonly region: string;
} {
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "";
  if (!region) {
    throw new Error("AWS_REGION or AWS_DEFAULT_REGION must be set for AWS Bedrock evaluation runs.");
  }
  const hasAuth = Boolean(
    process.env.AWS_BEARER_TOKEN_BEDROCK ||
      process.env.AWS_PROFILE ||
      (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY),
  );
  if (!hasAuth) {
    throw new Error(
      "AWS Bedrock credentials are required (AWS_ACCESS_KEY_ID+AWS_SECRET_ACCESS_KEY, AWS_BEARER_TOKEN_BEDROCK, or AWS_PROFILE).",
    );
  }
  const model = modelOverride || process.env.BEDROCK_MODEL || DEFAULT_BEDROCK_MODEL;
  return { model, region };
}

/** Enforce repository temp/TEMP_* path hygiene per AGENTS.md. */
export function ensureTempDirectory(dirPath: string): string {
  const resolved = resolve(dirPath);
  const tempRoot = resolve(REPO_ROOT, "temp");
  const rel = relative(tempRoot, resolved);
  if (!rel.startsWith("TEMP_") || isAbsolute(rel)) {
    throw new Error(`Temporary output directory must stay inside <repo>/temp/: ${resolved}`);
  }
  mkdirSync(resolved, { recursive: true });
  return resolved;
}

/** Write a runner-local Harness --patch JSON file configuring amazon-bedrock without modifying OpenAI defaults. */
export function writeBedrockPatchFile(
  directory: string,
  model: string,
  options: {
    readonly specDocumentRoot: string;
    readonly specAllowlist: string;
    readonly circuitAllowlist: string;
  },
): string {
  mkdirSync(directory, { recursive: true });
  const patchPath = join(directory, "bedrock.patch.yml");
  const patches = [
    {
      id: "agent-default-model",
      config: {
        provider: "amazon-bedrock",
        model,
      },
    },
    {
      id: "llm-pi-ai",
      config: {
        providers: {
          "amazon-bedrock": { retryPolicy: { mode: "normal", maxRetries: 0 } },
        },
      },
    },
    {
      id: "spec2gds-assistant",
      config: {
        provider: "amazon-bedrock",
        model,
        stateRoot: { __jsExpr: "process.env.ASSISTANT_STATE || dshHomePath('product')" },
        scratchRoot: { __jsExpr: "process.env.SPEC2GDS_SCRATCH_ROOT || dshHomePath('workspaces')" },
        specDocumentRoot: options.specDocumentRoot,
        specAllowlist: options.specAllowlist,
        circuitAllowlist: options.circuitAllowlist,
        requestTimeoutMs: { __jsExpr: "Number(process.env.ASSISTANT_OWNER_TIMEOUT_MS || 30000)" },
        maxStepsPerTurn: { __jsExpr: "Number(process.env.ASSISTANT_MAX_STEPS_PER_TURN || 3)" },
        maxOutputTokens: { __jsExpr: "Number(process.env.ASSISTANT_MAX_OUTPUT_TOKENS || 16384)" },
        flowReceiptPollMillis: 1000,
        interactiveForms: {
          __jsExpr:
            "process.env.ASSISTANT_INTERACTIVE_FORMS !== undefined ? process.env.ASSISTANT_INTERACTIVE_FORMS !== 'false' : (process.env.ASSISTANT_PROFILE || 'spec2gds-web') === 'spec2gds-web'",
        },
        execution: {
          goal: {
            maxRounds: 8,
            maxRequests: 32,
            maxTokens: 300000,
            maxActiveMillis: 1800000,
            maxMembers: 1,
            maxConcurrency: 1,
            maxPending: 100,
            maxEvents: 256,
            maxPayloadBytes: 131072,
            maxDepth: 16,
          },
          orchestrated: {
            maxRounds: 8,
            maxRequests: 48,
            maxTokens: 500000,
            maxActiveMillis: 2700000,
            maxMembers: 7,
            maxConcurrency: 3,
            maxPending: 1000,
            maxEvents: 1000,
            maxPayloadBytes: 131072,
            maxDepth: 16,
          },
        },
      },
    },
  ];
  writeFileSync(patchPath, JSON.stringify(patches, null, 2) + "\n", "utf8");
  return patchPath;
}

/** Allocate four free ephemeral ports on 127.0.0.1 for an isolated service stack. */
export async function allocatePorts(): Promise<{
  readonly specPort: number;
  readonly assistantPort: number;
  readonly circuitPort: number;
  readonly circuitUiPort: number;
}> {
  const grab = (): Promise<number> =>
    new Promise((resolvePort, rejectPort) => {
      const server = createServer();
      server.once("error", rejectPort);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        server.close((err) => (err ? rejectPort(err) : resolvePort(port)));
      });
    });

  const [specPort, assistantPort, circuitPort, circuitUiPort] = await Promise.all([
    grab(),
    grab(),
    grab(),
    grab(),
  ]);
  return { specPort, assistantPort, circuitPort, circuitUiPort };
}

async function pollUntilReady(url: string, label: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_POLL_TIMEOUT_MS;
  let lastError = "";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`${label} exited prematurely with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok || (options.allowUnauthorized === true && response.status === 401)) return;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((done) => setTimeout(done, POLL_INTERVAL_MS));
  }
  throw new Error(`${label} did not become ready at ${url}: ${lastError}`);
}

function spawnServiceProcess(
  name: string,
  command: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
  logPath: string,
): ManagedProcess {
  writeFileSync(logPath, "", "utf8");
  const child = spawn(command, [...args], {
    cwd,
    env: { ...process.env, ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let pending = "";
  let entryUrl: string | undefined;
  const append = (chunk: Buffer): void => {
    pending += chunk.toString("utf8");
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const match = line.match(/dsh web:\s+(https?:\/\/\S+)/);
      if (match) entryUrl = match[1];
      try {
        appendFileSync(logPath, line.replace(/([?&]token=)[^\s&#]+/g, "$1[REDACTED]") + "\n");
      } catch {
        // Ignore write errors during teardown
      }
    }
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);

  return {
    name,
    pid: child.pid ?? -1,
    authenticatedEntryUrl: () => entryUrl,
    async stop(): Promise<void> {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolveStop) => {
        const timer = setTimeout(() => {
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
          resolveStop();
        }, 4000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveStop();
        });
        try {
          if (child.pid) process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      });
    },
  };
}

/** Isolated service stack managing Spec Editor, AI Assistant, Circuit Designer API, and Circuit UI. */
export class CaseHarnessStack {
  readonly runDir: string;
  readonly specRoot: string;
  readonly assistantStateDir: string;
  readonly scratchRoot: string;
  readonly docRoot: string;
  readonly logsDir: string;
  readonly patchPath: string;
  readonly configPath: string;
  readonly urls: ServiceUrls;
  readonly model: string;
  readonly requireHumanApproval: boolean;
  readonly interactiveForms: boolean;

  private specProc?: ManagedProcess;
  private assistantProc?: ManagedProcess;
  assistantCookie?: string;
  private circuitProc?: ManagedProcess;
  private circuitUiProc?: ManagedProcess;
  private readonly specPort: number;
  private readonly assistantPort: number;
  private readonly circuitPort: number;
  private readonly circuitUiPort: number;

  private constructor(params: {
    runDir: string;
    patchPath: string;
    configPath: string;
    urls: ServiceUrls;
    ports: { specPort: number; assistantPort: number; circuitPort: number; circuitUiPort: number };
    model: string;
    requireHumanApproval: boolean;
    interactiveForms: boolean;
  }) {
    this.runDir = params.runDir;
    this.specRoot = join(this.runDir, "spec-root");
    this.assistantStateDir = join(this.runDir, "assistant-state");
    this.scratchRoot = join(this.runDir, "assistant-scratch");
    this.docRoot = join(this.runDir, "assistant-docs");
    this.logsDir = join(this.runDir, "service-logs");
    this.patchPath = params.patchPath;
    this.configPath = params.configPath;
    this.urls = params.urls;
    this.specPort = params.ports.specPort;
    this.assistantPort = params.ports.assistantPort;
    this.circuitPort = params.ports.circuitPort;
    this.circuitUiPort = params.ports.circuitUiPort;
    this.model = params.model;
    this.requireHumanApproval = params.requireHumanApproval;
    this.interactiveForms = params.interactiveForms;
  }

  /** Allocate workspace directories, service config, Bedrock patch overlay, and start all requested services. */
  static async start(options: {
    runDir: string;
    model: string;
    requireHumanApproval?: boolean;
    interactiveForms?: boolean;
    withCircuit?: boolean;
  }): Promise<CaseHarnessStack> {
    const runDir = ensureTempDirectory(options.runDir);
    const ports = await allocatePorts();
    const specRoot = join(runDir, "spec-root");
    const assistantStateDir = join(runDir, "assistant-state");
    const scratchRoot = join(runDir, "assistant-scratch");
    const docRoot = join(runDir, "assistant-docs");
    const logsDir = join(runDir, "service-logs");
    const generatedDir = join(runDir, "generated");
    for (const dir of [specRoot, assistantStateDir, scratchRoot, docRoot, logsDir, generatedDir]) {
      mkdirSync(dir, { recursive: true });
    }

    const urls: ServiceUrls = {
      specUrl: `http://127.0.0.1:${ports.specPort}`,
      assistantUrl: `http://127.0.0.1:${ports.assistantPort}`,
      circuitUrl: `http://127.0.0.1:${ports.circuitPort}`,
      circuitUiUrl: `http://127.0.0.1:${ports.circuitUiPort}`,
    };

    const baseConfig = JSON.parse(readFileSync(resolve(REPO_ROOT, "config/services.json"), "utf8"));
    baseConfig.public_host = "127.0.0.1";
    baseConfig.spec_editor = {
      ...baseConfig.spec_editor,
      spec_root: specRoot,
      service: { scheme: "http", host: "127.0.0.1", port: ports.specPort },
      ui: { scheme: "http", host: "127.0.0.1", port: ports.specPort },
    };
    baseConfig.ai_assistant = {
      ...baseConfig.ai_assistant,
      service: { scheme: "http", host: "127.0.0.1", port: ports.assistantPort, base_path: "" },
      ui: { scheme: "http", host: "127.0.0.1", port: ports.assistantPort, base_path: "" },
    };
    baseConfig.circuit_designer = {
      ...baseConfig.circuit_designer,
      service: { scheme: "http", host: "127.0.0.1", port: ports.circuitPort, base_path: "/api/circuit-designer/v1" },
      ui: { scheme: "http", host: "127.0.0.1", port: ports.circuitUiPort, base_path: "" },
      preferences_file: join(runDir, "circuit-preferences.json"),
    };
    baseConfig.activities = {
      ...baseConfig.activities,
      scratch_root: generatedDir,
    };
    baseConfig.logging = {
      ...baseConfig.logging,
      enabled: true,
      file: join(logsDir, "spec2gds-events.jsonl"),
    };
    const configPath = join(runDir, "services.json");
    writeFileSync(configPath, JSON.stringify(baseConfig, null, 2), "utf8");
    const patchPath = writeBedrockPatchFile(runDir, options.model, {
      specDocumentRoot: specRoot,
      specAllowlist: urls.specUrl,
      circuitAllowlist: `${urls.circuitUrl}/api/circuit-designer/v1`,
    });

    const stack = new CaseHarnessStack({
      runDir,
      patchPath,
      configPath,
      urls,
      ports,
      model: options.model,
      requireHumanApproval: Boolean(options.requireHumanApproval),
      interactiveForms: options.interactiveForms ?? true,
    });

    try {
      await stack.startSpecService();
      if (options.withCircuit) {
        await stack.startCircuitServices();
      }
      await stack.startAssistantService();
      return stack;
    } catch (error) {
      await stack.stop().catch(() => undefined);
      throw error;
    }
  }

  async startSpecService(): Promise<void> {
    const specBin = resolve(REPO_ROOT, ".venv/bin/spec2gds-spec-service");
    const args = [
      "--service-config",
      this.configPath,
      "--host",
      "127.0.0.1",
      "--port",
      String(this.specPort),
      ...(this.requireHumanApproval ? ["--require-human-approval"] : []),
    ];
    this.specProc = spawnServiceProcess(
      "spec-service",
      specBin,
      args,
      REPO_ROOT,
      { SPEC_EDITOR_STATE_ROOT: join(this.runDir, "spec-state") },
      join(this.logsDir, "spec-service.log"),
    );
    await pollUntilReadyWithLog(`${this.urls.specUrl}/health`, "Spec service", join(this.logsDir, "spec-service.log"), this.specProc);
  }

  async restartSpecService(): Promise<void> {
    await this.specProc?.stop();
    await this.startSpecService();
  }

  async startCircuitServices(): Promise<void> {
    const nodeBin = process.execPath;
    const nodeDir = dirname(nodeBin);
    const serviceEntry = resolve(REPO_ROOT, "circuit-designer/packages/service/dist/bin.js");
    const useDist = existsSync(serviceEntry);
    this.circuitProc = spawnServiceProcess(
      "circuit-service",
      useDist ? nodeBin : "npm",
      useDist
        ? [serviceEntry, "--service-config", this.configPath]
        : ["run", "service", "--", "--service-config", this.configPath],
      resolve(REPO_ROOT, "circuit-designer"),
      { PATH: `${nodeDir}:${process.env.PATH ?? ""}` },
      join(this.logsDir, "circuit-service.log"),
    );
    await pollUntilReadyWithLog(
      `${this.urls.circuitUrl}/api/circuit-designer/v1/health`,
      "Circuit service",
      join(this.logsDir, "circuit-service.log"),
      this.circuitProc,
    );

    this.circuitUiProc = spawnServiceProcess(
      "circuit-ui",
      "npm",
      ["run", "preview:standalone", "--", "--service-config", this.configPath],
      resolve(REPO_ROOT, "circuit-designer"),
      { PATH: `${nodeDir}:${process.env.PATH ?? ""}` },
      join(this.logsDir, "circuit-ui.log"),
    );
    await pollUntilReadyWithLog(
      `${this.urls.circuitUiUrl}/`,
      "Circuit UI",
      join(this.logsDir, "circuit-ui.log"),
      this.circuitUiProc,
    );
  }

  async restartAssistantFromCli(eventsPath: string): Promise<void> {
    const stateDir = dirname(dirname(eventsPath));
    assert.ok(relative(join(this.specRoot, ".spec2gds", "assistant"), stateDir).match(/^[a-z0-9]+$/),
      "CLI evidence points outside the isolated Assistant state directory");
    await this.assistantProc?.stop();
    await this.startAssistantService(stateDir);
  }

  async startAssistantService(stateDir = this.assistantStateDir): Promise<void> {
    const nodeBin = process.execPath;
    const nodeDir = dirname(nodeBin);
    this.assistantProc = spawnServiceProcess(
      "ai-assistant",
      nodeBin,
      ["scripts/dev.mjs", "--service-config", this.configPath, "--no-open"],
      resolve(REPO_ROOT, "ai-assistant"),
      {
        PATH: `${nodeDir}:${process.env.PATH ?? ""}`,
        SPEC2GDS_TEST_PATCH: this.patchPath,
        AWS_MAX_ATTEMPTS: "1",
        ASSISTANT_STATE: stateDir,
        SPEC2GDS_SCRATCH_ROOT: this.scratchRoot,
        SPEC_DOCUMENT_ROOT: this.docRoot,
        ASSISTANT_MAX_STEPS_PER_TURN: String(DEFAULT_MAX_STEPS_PER_TURN),
        ASSISTANT_INTERACTIVE_FORMS: this.interactiveForms ? "true" : "false",
      },
      join(this.logsDir, "ai-assistant.log"),
    );
    await pollUntilReadyWithLog(
      `${this.urls.assistantUrl}/readyz`,
      "AI Assistant",
      join(this.logsDir, "ai-assistant.log"),
      this.assistantProc,
      { allowUnauthorized: true },
    );
    const entryDeadline = Date.now() + 30_000;
    while (!this.assistantProc.authenticatedEntryUrl() && Date.now() < entryDeadline) {
      await new Promise((done) => setTimeout(done, POLL_INTERVAL_MS));
    }
    const entryUrl = this.assistantProc.authenticatedEntryUrl();
    assert.ok(entryUrl, "DSH did not publish its signed browser entry URL");
    const login = await fetch(entryUrl, { redirect: "manual" });
    assert.equal(login.status, 303, "DSH must exchange its signed browser entry URL for a session cookie");
    const cookie = (login.headers.getSetCookie?.()[0] ?? login.headers.get("set-cookie"))?.split(";", 1)[0];
    assert.ok(cookie, "Authenticated DSH entry must issue a browser session cookie");
    this.assistantCookie = cookie;
    const readyRes = await fetch(`${this.urls.assistantUrl}/readyz`, { headers: { cookie } });
    const ready = (await readyRes.json()) as {
      status?: string;
      modelConfigured?: boolean;
      provider?: string;
      model?: string;
    };
    assert.equal(ready.status, "ready", `Assistant /readyz not ready: ${JSON.stringify(ready)}`);
    assert.equal(
      ready.modelConfigured,
      true,
      `Assistant /readyz reported modelConfigured=false: ${JSON.stringify(ready)}`,
    );
    assert.equal(ready.provider, "amazon-bedrock", "Assistant readiness must confirm the Bedrock overlay");
    assert.equal(ready.model, this.model, "Assistant readiness must confirm the selected model");
  }

  async stop(): Promise<void> {
    await Promise.all([
      this.assistantProc?.stop(),
      this.circuitUiProc?.stop(),
      this.circuitProc?.stop(),
      this.specProc?.stop(),
    ]);
  }

  /** Build environment variables so external CLIs (`request.mjs`, `spec2gds-assistant`) talk to this isolated stack + Bedrock patch. */
  cliEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
    const nodeDir = dirname(process.execPath);
    return {
      ...process.env,
      PATH: `${nodeDir}:${process.env.PATH ?? ""}`,
      SPEC2GDS_TEST_PATCH: this.patchPath,
      AWS_MAX_ATTEMPTS: "1",
      ASSISTANT_STATE: this.assistantStateDir,
      SPEC2GDS_SCRATCH_ROOT: this.scratchRoot,
      SPEC_DOCUMENT_ROOT: this.docRoot,
      ASSISTANT_MAX_STEPS_PER_TURN: String(DEFAULT_MAX_STEPS_PER_TURN),
      ...extra,
    };
  }
}

async function pollUntilReadyWithLog(
  url: string,
  label: string,
  logPath: string,
  proc: ManagedProcess,
  options: { allowUnauthorized?: boolean } = {},
): Promise<void> {
  const deadline = Date.now() + READY_POLL_TIMEOUT_MS;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok || (options.allowUnauthorized === true && response.status === 401)) return;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    try {
      process.kill(proc.pid, 0);
    } catch {
      const tail = existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-1500) : "";
      throw new Error(`${label} died during startup. Last log:\n${tail}`);
    }
    await new Promise((done) => setTimeout(done, POLL_INTERVAL_MS));
  }
  const tail = existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-1500) : "";
  throw new Error(`${label} timed out at ${url}: ${lastError}\n${tail}`);
}

/** Issue a JSON HTTP request to a service endpoint and throw on non-OK HTTP status unless allowed. */
export async function jsonFetch<T = any>(
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: T }> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data };
}

/** Call the protected Assistant product API with the harness DSH cookie. */
export async function assistantJsonFetch<T = any>(
  stack: CaseHarnessStack,
  url: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  assert.ok(stack.assistantCookie, "DSH did not issue a browser session cookie");
  return jsonFetch(url, body, {
    Cookie: stack.assistantCookie,
    Origin: stack.urls.assistantUrl,
  });
}

/** Copy a tracked sample .spec into the isolated run workspace so originals stay untouched. */
export function copySampleSpec(sampleRelativePath: string, destinationPath: string): string {
  const src = resolve(REPO_ROOT, sampleRelativePath);
  if (!existsSync(src)) throw new Error(`Sample .spec missing: ${src}`);
  mkdirSync(dirname(destinationPath), { recursive: true });
  copyFileSync(src, destinationPath);
  return destinationPath;
}

/** Release a Spec edit lock acquired during test setup so AI Assistant can acquire write access cleanly. */
export async function releaseSpecEditLock(
  specUrl: string,
  ownerDocumentKey: string,
  editAccess?: { context_id?: string; participant_id?: string },
): Promise<void> {
  if (!editAccess?.context_id || !editAccess?.participant_id) return;
  await jsonFetch(
    `${specUrl}/documents/edit-access/end-session?owner_document_key=${encodeURIComponent(ownerDocumentKey)}`,
    { context_id: editAccess.context_id, participant_id: editAccess.participant_id },
  );
}

/** Open an existing Spec document and return a normalized snapshot envelope. */
export async function openSpecDocument(
  specUrl: string,
  specPath: string,
  options: { readonly releaseLock?: boolean; readonly editContextId?: string } = {},
): Promise<{
  document_id: string;
  owner_document_key: string;
  source_revision_hash: string;
  edit_access: { mode?: string; context_id: string; participant_id: string };
  snapshot: Record<string, any>;
}> {
  const opened = await jsonFetch(`${specUrl}/documents/open`, { path: specPath, context_id: options.editContextId });
  assert.equal(opened.status, 200, `Failed opening spec ${specPath}: ${JSON.stringify(opened.data)}`);
  const snapshot = opened.data.snapshot ?? opened.data;
  if (options.releaseLock) {
    await releaseSpecEditLock(specUrl, opened.data.owner_document_key, opened.data.edit_access);
  }
  return {
    document_id: snapshot.document_id ?? opened.data.document_id,
    owner_document_key: opened.data.owner_document_key,
    source_revision_hash: snapshot.source_revision_hash,
    edit_access: opened.data.edit_access,
    snapshot,
  };
}

export const circuitPairRequest = 'Place u_add from add16 and u_reg from reg16. Add 16-bit boundary inputs a and b, scalar inputs clk, rst_n and en, and 16-bit boundary output q. Use one distinct net for each pair: a to u_add.a, b to u_add.b, u_add.sum to u_reg.d, clk to u_reg.clk, rst_n to u_reg.rst_n, en to u_reg.en, and u_reg.q to q.';

export function assertCircuitPairSaved(design: {
  instances: { name: string }[];
  connections: { port_endpoints: { instance_name: string; port_name: string }[]; external_ports: { port_name: string }[] }[];
}): void {
  assert.deepEqual(design.instances.map(instance => instance.name).sort(), ["u_add", "u_reg"]);
  const actual = design.connections.map(net => [
    ...net.port_endpoints.map(endpoint => `${endpoint.instance_name}.${endpoint.port_name}`),
    ...net.external_ports.map(endpoint => `boundary.${endpoint.port_name}`),
  ].sort().join(",")).sort();
  const expected = [
    ["boundary.a", "u_add.a"], ["boundary.b", "u_add.b"], ["u_add.sum", "u_reg.d"],
    ["boundary.clk", "u_reg.clk"], ["boundary.rst_n", "u_reg.rst_n"], ["boundary.en", "u_reg.en"],
    ["u_reg.q", "boundary.q"],
  ].map(pair => pair.sort().join(",")).sort();
  assert.deepEqual(actual, expected, "The Spec must contain exactly the seven requested connections.");
}

interface SeedComponentSpec {
  readonly name: string;
  readonly description: string;
  readonly ports: ReadonlyArray<{ readonly name: string; readonly direction: "in" | "out"; readonly range: string | null }>;
  readonly systemverilog: string;
}

const SEED_MODES: Record<
  "single_adder" | "circuit_pair" | "add64_wrapper" | "custom_title",
  {
    readonly components: readonly SeedComponentSpec[];
    readonly designs: ReadonlyArray<{ readonly name: string; readonly description: string }>;
  }
> = {
  custom_title: { components: [], designs: [] },
  single_adder: {
    components: [
      {
        name: "adder8",
        description: "8-bit combinational unsigned adder.",
        ports: [
          { name: "a", direction: "in", range: "7:0" },
          { name: "b", direction: "in", range: "7:0" },
          { name: "sum", direction: "out", range: "8:0" },
        ],
        systemverilog: "assign sum = {1'b0, a} + {1'b0, b};",
      },
    ],
    designs: [],
  },
  circuit_pair: {
    components: [
      {
        name: "add16",
        description: "16-bit unsigned adder.",
        ports: [
          { name: "a", direction: "in", range: "15:0" },
          { name: "b", direction: "in", range: "15:0" },
          { name: "sum", direction: "out", range: "15:0" },
        ],
        systemverilog: "assign sum = a + b;",
      },
      {
        name: "reg16",
        description: "16-bit synchronous register with active-low reset and enable.",
        ports: [
          { name: "clk", direction: "in", range: null },
          { name: "rst_n", direction: "in", range: null },
          { name: "en", direction: "in", range: null },
          { name: "d", direction: "in", range: "15:0" },
          { name: "q", direction: "out", range: "15:0" },
        ],
        systemverilog: "always_ff @(posedge clk or negedge rst_n) begin\n  if (!rst_n) q <= 16'd0;\n  else if (en) q <= d;\nend",
      },
    ],
    designs: [{ name: "top_design", description: "Entry wrapper design for 16-bit add-and-register pipeline." }],
  },
  add64_wrapper: {
    components: [
      {
        name: "add32",
        description: "32-bit unsigned adder with carry-in and carry-out.",
        ports: [
          { name: "a", direction: "in", range: "31:0" },
          { name: "b", direction: "in", range: "31:0" },
          { name: "cin", direction: "in", range: null },
          { name: "sum", direction: "out", range: "31:0" },
          { name: "cout", direction: "out", range: null },
        ],
        systemverilog: "assign {cout, sum} = {1'b0, a} + {1'b0, b} + {32'd0, cin};",
      },
    ],
    designs: [{ name: "add64_wrap", description: "64-bit ripple-carry wrapper using two add32 instances." }],
  },
};

/** Seed a clean Spec document with full Component ports and SystemVerilog, then release its setup lock. */
export async function seedSpecDocument(
  specUrl: string,
  specPath: string,
  mode: "single_adder" | "circuit_pair" | "add64_wrapper" | "custom_title",
  title = "Seeded Test Spec",
  options: { readonly keepEditLock?: boolean } = {},
): Promise<{
  document_id: string;
  owner_document_key: string;
  source_revision_hash: string;
  edit_access: { mode?: string; context_id: string; participant_id: string };
  snapshot: Record<string, any>;
}> {
  const created = await jsonFetch(`${specUrl}/documents/create`, {
    path: specPath,
    document_id: `doc_${mode}_${randomUUID().slice(0, 8)}`,
    title,
  });
  assert.equal(created.status, 200, `Failed creating spec document: ${JSON.stringify(created.data)}`);
  let doc = { ...created.data, snapshot: created.data.snapshot ?? created.data };
  const headers = {
    "X-Spec-Edit-Context": doc.edit_access.context_id,
    "X-Spec-Participant": doc.edit_access.participant_id,
  };

  const def = SEED_MODES[mode];
  if (def.components.length > 0 || def.designs.length > 0) {
    const createOps = [
      ...def.components.map((comp) => ({ type: "create_entity", kind: "component", name: comp.name })),
      ...def.designs.map((design) => ({ type: "create_entity", kind: "design", name: design.name })),
    ];
    const tx1 = await jsonFetch(
      `${specUrl}/transactions?owner_document_key=${encodeURIComponent(doc.owner_document_key)}`,
      { expected_source_revision_hash: doc.snapshot.source_revision_hash, operations: createOps },
      headers,
    );
    assert.equal(tx1.status, 200, `Seed entities (${mode}) failed: ${JSON.stringify(tx1.data)}`);
    doc = { ...doc, snapshot: tx1.data.snapshot };

    const detailOps: Record<string, any>[] = [];
    for (const compSpec of def.components) {
      const createdComp = doc.snapshot.components.find(
        (c: any) => c.display_name === compSpec.name || String(c.ref?.entity_id).includes(compSpec.name),
      );
      assert.ok(createdComp?.ref, `Seeded component ${compSpec.name} not found in snapshot`);
      detailOps.push({
        type: "set_entity_metadata",
        entity: createdComp.ref,
        short_description: compSpec.description,
      });
      for (const port of compSpec.ports) {
        detailOps.push({
          type: "add_component_port",
          component: createdComp.ref,
          port: { family: "wire", name: port.name, direction: port.direction, range: port.range },
        });
      }
      detailOps.push({
        type: "upsert_entity_section",
        parent: createdComp.ref,
        section_type: "sv",
        payload: { content: compSpec.systemverilog },
      });
    }
    for (const designSpec of def.designs) {
      const createdDesign = doc.snapshot.designs.find(
        (d: any) => d.display_name === designSpec.name || String(d.ref?.entity_id).includes(designSpec.name),
      );
      if (createdDesign?.ref) {
        detailOps.push({
          type: "set_entity_metadata",
          entity: createdDesign.ref,
          short_description: designSpec.description,
        });
      }
    }
    if (detailOps.length > 0) {
      const tx2 = await jsonFetch(
        `${specUrl}/transactions?owner_document_key=${encodeURIComponent(doc.owner_document_key)}`,
        { expected_source_revision_hash: doc.snapshot.source_revision_hash, operations: detailOps },
        headers,
      );
      assert.equal(tx2.status, 200, `Seed ports/SV (${mode}) failed: ${JSON.stringify(tx2.data)}`);
      doc = { ...doc, snapshot: tx2.data.snapshot };
    }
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

/** Read raw SystemVerilog section map (`entity_id -> sv text`) directly from a .spec archive without locking. */
export function readComponentSvFromZip(specPath: string): Record<string, string> {
  const py = [
    "import json, sys, zipfile",
    "with zipfile.ZipFile(sys.argv[1]) as z:",
    "  idx = json.loads(z.read('annotations/entity-sections/index.json')) if 'annotations/entity-sections/index.json' in z.namelist() else {'sections': []}",
    "  out = {}",
    "  for s in idx.get('sections', []):",
    "    owner = s.get('parent') or s.get('owner') or {}",
    "    eid = owner.get('entity_id')",
    "    if eid and s.get('media_type') == 'text/x-systemverilog' and s.get('path') in z.namelist():",
    "      out[eid] = z.read(s['path']).decode('utf-8')",
    "  print(json.dumps(out))",
  ].join("\n");
  const res = spawnSync(resolve(REPO_ROOT, ".venv/bin/python"), ["-c", py, specPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`Failed reading SV sections from ${specPath}: ${res.stderr}`);
  }
  return JSON.parse(res.stdout) as Record<string, string>;
}

/** Read the saved description from the sole Component in a minimal test fixture. */
export function readSingleComponentDescription(specPath: string): string {
  return readSpecEntityDescription(specPath, "component");
}

export function readSpecEntityDescription(specPath: string, kind: "component" | "design", name?: string): string {
  const script = [
    "import sys, zipfile, xml.etree.ElementTree as ET",
    "with zipfile.ZipFile(sys.argv[1]) as archive:",
    "  entries = [ET.fromstring(archive.read(n)) for n in archive.namelist() if n.startswith(f'ipxact/{sys.argv[2]}s/') and n.endswith('.xml')]",
    "  if sys.argv[3]: entries = [node for node in entries if node.findtext('{*}name') == sys.argv[3]]",
    "  if len(entries) != 1: raise ValueError('Expected one matching IP-XACT definition in the fixture')",
    "  print(entries[0].findtext('{*}description', default=''))",
  ].join("\n");
  const result = spawnSync(resolve(REPO_ROOT, ".venv/bin/python"), ["-c", script, specPath, kind, name ?? ""], {
    cwd: REPO_ROOT, encoding: "utf8",
  });
  assert.equal(result.status, 0, `CLI content: could not read saved description — ${result.stderr}`);
  return result.stdout.trim();
}

/** Locate the most recent last-run.json emitted by spec2gds-assistant under <specDir>/.spec2gds/assistant/. */
export function findLastRunJson(specPath: string): Record<string, any> {
  const assistantRoot = join(dirname(specPath), ".spec2gds", "assistant");
  assert.equal(existsSync(assistantRoot), true, `Missing CLI assistant state directory: ${assistantRoot}`);
  const matches: string[] = [];
  for (const entry of readdirSync(assistantRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(assistantRoot, entry.name, "last-run.json");
    if (existsSync(candidate)) matches.push(candidate);
  }
  assert.ok(matches.length > 0, `Missing last-run.json under ${assistantRoot}`);
  return JSON.parse(readFileSync(matches[0], "utf8")) as Record<string, any>;
}

/** Query assistant.sqlite3 deterministically via Python stdlib sqlite3. */
export function queryAssistantDb(stateDir: string): AssistantDbSnapshot {
  const dbPath = join(stateDir, "assistant.sqlite3");
  if (!existsSync(dbPath)) {
    return { bindings: [], architectureReviews: [], reviews: [], proposalInputs: [], creationRequests: [] };
  }
  const py = [
    "import json, sqlite3, sys",
    "conn = sqlite3.connect(sys.argv[1])",
    "conn.row_factory = sqlite3.Row",
    "tables = {r[0] for r in conn.execute(\"SELECT name FROM sqlite_master WHERE type='table'\")}",
    "def rows(t): return [dict(r) for r in conn.execute(f'SELECT * FROM {t}')] if t in tables else []",
    "print(json.dumps({",
    "  'bindings': rows('bindings'),",
    "  'architectureReviews': rows('architecture_reviews'),",
    "  'reviews': rows('reviews'),",
    "  'proposalInputs': rows('proposal_inputs'),",
    "  'creationRequests': rows('source_creation_requests'),",
    "}))",
  ].join("\n");
  const result = spawnSync(resolve(REPO_ROOT, ".venv/bin/python"), ["-c", py, dbPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`Failed querying ${dbPath}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout) as AssistantDbSnapshot;
}

/** Resolve the created .spec file path from creation receipts or the run's specRoot directory. */
export function findCreatedSpecPath(stateDir: string, specRoot: string, sourceSessionId?: string): string {
  const db = queryAssistantDb(stateDir);
  for (const row of db.creationRequests) {
    if (sourceSessionId && row.source_session_id !== sourceSessionId) continue;
    try {
      const parsed = JSON.parse(String(row.request_json ?? "{}")) as { destination?: string };
      if (parsed.destination && existsSync(parsed.destination)) return parsed.destination;
    } catch {
      // Fall through to specRoot scan
    }
  }
  if (existsSync(specRoot)) {
    const specs = readdirSync(specRoot).filter((name) => name.endsWith(".spec"));
    if (specs.length > 0) return join(specRoot, specs[0]);
  }
  throw new Error(`No created .spec file found in ${specRoot}`);
}

/** Find and parse all JSONL events for one or more session IDs under ASSISTANT_STATE. */
export function readSessionTelemetry(stateDir: string, sessionIds: readonly string[]): ParsedSessionTelemetry {
  const matchingFiles: string[] = [];

  const scan = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (/^session\.v[34]\.jsonl(?:\.zstd)?$/.test(entry.name)) {
        if (sessionIds.length === 0 || sessionIds.some((id) => entry.name.includes(id) || full.includes(id))) {
          matchingFiles.push(full);
        }
      }
    }
  };
  scan(stateDir);

  const events: Record<string, any>[] = [];
  for (const file of matchingFiles) {
    let raw = "";
    if (file.endsWith(".zstd")) {
      const dec = spawnSync("zstd", ["-dc", file], { encoding: "utf8" });
      if (dec.status === 0) raw = dec.stdout;
    } else {
      raw = readFileSync(file, "utf8");
    }
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch {
        // Ignore partial line
      }
    }
  }

  let clarificationCount = 0;
  let totalSteps = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const discoveredSessionIds = new Set<string>();
  const turns: TurnTelemetry[] = [];
  let currentPrompt = "";
  let turnStartMs = 0;
  let turnSteps = 0;
  let turnClarifications = 0;
  let turnIn = 0;
  let turnOut = 0;
  let turnErr: string | undefined;
  let toolArgumentFailure = false;

  for (const event of events) {
    const type = event.type;
    if (type === "session" && typeof event.id === "string") {
      discoveredSessionIds.add(event.id);
    } else if (type === "turn/start") {
      currentPrompt = String(event.data?.prompt ?? event.prompt ?? "");
      turnStartMs = Number(event.time ?? Date.now());
      turnSteps = 0;
      turnClarifications = 0;
      turnIn = 0;
      turnOut = 0;
      turnErr = undefined;
      toolArgumentFailure = false;
    } else if (type === "user/message") {
      const content = event.data?.content;
      if (Array.isArray(content)) {
        const text = content.filter((item: any) => item?.type === "text").map((item: any) => item.text ?? "").join("\n");
        if (text) currentPrompt = text;
      }
    } else if (type === "llm/request" || type === "step/start") {
      turnSteps += 1;
      totalSteps += 1;
    } else if (type === "tool/call" && event.data?.name === "ask_user_question") {
      clarificationCount += 1;
      turnClarifications += 1;
    } else if (type === "assistant/message" || type === "usage") {
      const usage = event.usage ?? event.data?.usage ?? event.data?.message?.usage;
      if (usage) {
        const inTok = Number(usage.inputTokens ?? usage.input ?? 0);
        const outTok = Number(usage.outputTokens ?? usage.output ?? 0);
        turnIn += inTok;
        turnOut += outTok;
        totalInputTokens += inTok;
        totalOutputTokens += outTok;
      }
    } else if (type === "tool/result") {
      const message = event.data?.message;
      for (const block of message?.content ?? []) {
        const items = block.type === "tool-result" ? block.content ?? [] : [block];
        for (const item of items) {
          const text = item.type === "text" ? item.text : "";
          if (!text) continue;
          const isError = message.isError === true || block.isError === true;
          if (isError && /missing required|must be|invalid (?:json|argument)|unexpected property/i.test(text)) {
            toolArgumentFailure = true;
          }
          let diagnostic = isError || text.startsWith("Error:") ? text : undefined;
          if (!diagnostic && text.startsWith("{")) {
            try {
              const result = JSON.parse(text);
              if (result.success === false && result.error) diagnostic = JSON.stringify(result.error);
            } catch { /* Keep non-JSON tool text available in the recorded events. */ }
          }
          if (diagnostic) turnErr = turnErr ? `${turnErr}\n${diagnostic}` : diagnostic;
        }
      }
    } else if (type === "error") {
      turnErr = String(event.message ?? event.data?.message ?? JSON.stringify(event));
    } else if (type === "turn/end") {
      const reason = event.data?.reason;
      const reasonErr =
        reason && typeof reason === "object" && reason.kind && reason.kind !== "completed"
          ? `${reason.kind}${reason.message ? `: ${reason.message}` : ""}`
          : undefined;
      turns.push({
        turnIndex: turns.length + 1,
        prompt: currentPrompt,
        stepCount: Number(event.data?.steps ?? turnSteps),
        clarificationCount: turnClarifications,
        clarificationDetected: turnClarifications > 0,
        stopReason: reason?.kind,
        toolArgumentFailure,
        error: turnErr ?? (event.data?.error ? String(event.data.error) : reasonErr),
        durationMs: Number(event.data?.durationMs ?? Math.max(0, Number(event.time ?? turnStartMs) - turnStartMs)),
        inputTokens: turnIn,
        outputTokens: turnOut,
      });
    }
  }

  return {
    sessionIds: [...discoveredSessionIds],
    events,
    turns,
    totalSteps: totalSteps || turns.reduce((acc, t) => acc + t.stepCount, 0),
    clarificationCount,
    totalInputTokens,
    totalOutputTokens,
  };
}

/** Run Spec service verification and rtl.generate, plus optional Verilator simulation, on an entity. */
export async function verifyAndGenerateRtl(params: {
  specUrl: string;
  ownerDocumentKey: string;
  entityKind: "component" | "design";
  entityId: string;
  evidenceDir: string;
  testbenchFixtureCase?: string;
  testbenchFixtureDirectory?: string;
  executionId?: string;
  editContextId?: string;
}): Promise<{ verification: Record<string, any>; execution: Record<string, any>; verilator?: Record<string, any> }> {
  const keyQ = `owner_document_key=${encodeURIComponent(params.ownerDocumentKey)}`;
  const snapRes = await jsonFetch(`${params.specUrl}/documents/snapshot?${keyQ}`);
  assert.equal(snapRes.status, 200, "Failed fetching Spec snapshot before RTL verify");
  const expectedHash = snapRes.data.source_revision_hash;

  const verifyRes = await jsonFetch(
    `${params.specUrl}/entities/${params.entityKind}/${encodeURIComponent(params.entityId)}/verify?${keyQ}`,
    { expected_source_revision_hash: expectedHash },
  );
  assert.equal(verifyRes.status, 200, `Spec verify failed: ${JSON.stringify(verifyRes.data)}`);
  assert.equal(verifyRes.data.status, "passed", `Entity verification did not pass: ${JSON.stringify(verifyRes.data)}`);

  let execId = params.executionId;
  if (!execId) {
    const binding = queryAssistantDb(join(params.evidenceDir, "assistant-state")).bindings
      .findLast((row) => row.owner_document_key === params.ownerDocumentKey && row.edit_context_id);
    const grant = await jsonFetch(`${params.specUrl}/documents/edit-access/acquire?${keyQ}`, {
      context_id: params.editContextId ?? binding?.edit_context_id,
      participant_id: `focused-rtl:${randomUUID()}`,
    });
    assert.equal(grant.data.mode, "edit", "RTL generation: the Spec did not grant designer edit access");
    const launchRes = await jsonFetch(
      `${params.specUrl}/entities/${params.entityKind}/${encodeURIComponent(params.entityId)}/activities/rtl.generate/executions?${keyQ}`,
      { expected_source_revision_hash: expectedHash },
      { "X-Spec-Edit-Context": grant.data.context_id, "X-Spec-Participant": grant.data.participant_id },
    );
    assert.equal(launchRes.status, 202, `rtl.generate enqueue failed: ${JSON.stringify(launchRes.data)}`);
    execId = launchRes.data.execution_id;
  }
  assert.ok(execId, "RTL generation did not return an execution ID");
  const deadline = Date.now() + 30_000;
  let execution: Record<string, any> | undefined;
  while (Date.now() < deadline) {
    const statusRes = await jsonFetch(`${params.specUrl}/executions/${encodeURIComponent(execId)}?${keyQ}`);
    if (statusRes.status === 200 && ["succeeded", "failed", "cancelled"].includes(statusRes.data.status)) {
      execution = statusRes.data;
      break;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  assert.ok(execution, `rtl.generate timed out waiting for execution ${execId}`);
  assert.equal(execution.status, "succeeded", `rtl.generate failed: ${JSON.stringify(execution)}`);
  assert.equal(execution.source_revision_hash, expectedHash, "RTL execution used a different Spec revision");

  const projectRoot = execution.workspace_output_path || execution.workspace_dir || execution.output_dir;
  assert.ok(projectRoot && existsSync(join(projectRoot, "generation-manifest.json")),
    "RTL generation evidence is missing its project manifest");
  let verilator: Record<string, any> | undefined;
  if (params.testbenchFixtureCase) {
    const output = join(params.evidenceDir, "verilator");
    const process = spawnSync(resolve(REPO_ROOT, ".venv/bin/python"), [
      resolve(REPO_ROOT, "scripts/rtl_evaluation.py"), "--project", projectRoot,
      "--case", params.testbenchFixtureCase, "--source-revision", expectedHash, "--output", output,
      ...(params.testbenchFixtureDirectory ? ["--fixtures", params.testbenchFixtureDirectory] : []),
    ], { cwd: REPO_ROOT, encoding: "utf8", timeout: 240_000 });
    assert.equal(process.status, 0, `RTL simulation failed: ${process.error ?? process.stderr ?? process.stdout}`);
    verilator = JSON.parse(readFileSync(join(output, "evaluation-report.json"), "utf8"));
    assert.equal(verilator?.simulation?.status, "passed", "RTL simulation evidence did not pass");
  }
  return { verification: verifyRes.data, execution, verilator };
}

/** Collect final JSONL telemetry for a case and enforce the strict clarification contract. */
export function collectCaseResultWithTelemetry(params: {
  testCase: ManifestCase;
  repeatIndex: number;
  repeatCount: number;
  durationMs: number;
  sessionIds: readonly string[];
  specPath?: string;
  evidenceDir: string;
  error?: string;
}): CaseRunResult {
  let finalError = params.error;
  let telemetry: CaseRunTelemetry = {
    available: false,
    turns: [],
    totalSteps: 0,
    spuriousClarifications: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };

  const stateDirs = [join(params.evidenceDir, "assistant-state"),
    join(params.evidenceDir, "spec-root", ".spec2gds", "assistant"),
    ...["sub_adder/HL-L1-02", "sub_circuit/HL-L2-02"].map((child) =>
      join(params.evidenceDir, child, "repeat_1", "assistant-state"))];
  let sessionIds = [...params.sessionIds];
  for (const stateDir of stateDirs.filter(existsSync)) {
    const parsed = readSessionTelemetry(stateDir, params.sessionIds);
    if (params.sessionIds.length === 0) {
      sessionIds = [...new Set([...sessionIds, ...parsed.sessionIds])];
    }
    telemetry = {
      available: telemetry.available || parsed.turns.length > 0,
      turns: [...telemetry.turns, ...parsed.turns],
      totalSteps: telemetry.totalSteps + parsed.totalSteps,
      spuriousClarifications: telemetry.spuriousClarifications +
        (params.testCase.clarification === "none" ? parsed.clarificationCount : 0),
      totalInputTokens: telemetry.totalInputTokens + parsed.totalInputTokens,
      totalOutputTokens: telemetry.totalOutputTokens + parsed.totalOutputTokens,
    };
    if (!finalError && params.testCase.clarification === "none" && parsed.clarificationCount > 0) {
      finalError = `Strict clarification contract violated: ${parsed.clarificationCount} spurious clarification(s) recorded.`;
    }
  }

  return buildCaseResult({
    testCase: params.testCase,
    repeatIndex: params.repeatIndex,
    repeatCount: params.repeatCount,
    durationMs: params.durationMs,
    sessionIds,
    specPath: params.specPath,
    evidenceDir: params.evidenceDir,
    error: finalError,
    telemetry,
  });
}

/** Build a CaseRunResult cleanly with normalized telemetry and classified failure cues. */
export function buildCaseResult(params: {
  testCase: ManifestCase;
  repeatIndex: number;
  repeatCount: number;
  durationMs: number;
  sessionIds: readonly string[];
  specPath?: string;
  evidenceDir: string;
  error?: string;
  telemetry: CaseRunTelemetry;
}): CaseRunResult {
  const status = params.error ? "failed" : "passed";
  const failureCuesDetected = classifyFailureCues(
    params.error,
    params.telemetry,
    params.testCase.clarification,
  );
  return {
    caseId: params.testCase.id,
    track: params.testCase.track,
    list: params.testCase.list,
    title: params.testCase.title,
    repeatIndex: params.repeatIndex,
    repeatCount: params.repeatCount,
    status,
    failureCuesDetected,
    firstFailureStage: params.error
      ? (params.telemetry.turns.some((turn) => turn.toolArgumentFailure) ? "tool arguments"
        : /^(?:Error|AssertionError(?: \[ERR_ASSERTION\])?): ([^:\n]+):/.exec(params.error)?.[1] ?? failureCuesDetected[0])
      : undefined,
    expectedFailureCues: params.testCase.failure_cues,
    error: params.error,
    durationMs: params.durationMs,
    sessionIds: params.sessionIds,
    specPath: params.specPath,
    evidenceDir: relative(REPO_ROOT, params.evidenceDir),
    telemetry: params.telemetry,
  };
}

/** Write summary.json and a human-actionable failure-cues.md report into the output directory. */
export function writeSuiteArtifacts(options: {
  outputDir: string;
  model: string;
  selection: CliSelectionOptions;
  results: readonly CaseRunResult[];
}): SuiteSummary {
  const outDir = ensureTempDirectory(options.outputDir);
  const { totals, aggregateMetrics } = summarizeResults(options.results);
  const summary: SuiteSummary = {
    generatedAt: new Date().toISOString(),
    preset: "focused",
    provider: "amazon-bedrock",
    model: options.model,
    track: options.selection.track,
    selectedLists: options.selection.lists,
    selectedCases: options.selection.caseIds,
    repeatsOverride: options.selection.repeats,
    totals,
    aggregateMetrics,
    results: options.results,
  };
  writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");

  const lines: string[] = [
    `# Focused Preset Evaluation Cues (${options.selection.track.toUpperCase()})`,
    "",
    `- Generated: ${summary.generatedAt}`,
    `- Provider / Model: \`amazon-bedrock\` / \`${options.model}\``,
    `- Pass rate: **${totals.passedRuns}/${totals.totalRuns}** (${(aggregateMetrics.passRate * 100).toFixed(1)}%)`,
    `- Step-limit failures: ${aggregateMetrics.stepLimitCount}`,
    `- Max-token failures: ${aggregateMetrics.maxTokensCount}`,
    `- ToolArgsError failures: ${aggregateMetrics.toolArgsErrorCount}`,
    `- Spurious clarifications: ${aggregateMetrics.spuriousClarificationCount}`,
    `- Runs with unavailable turn telemetry: ${aggregateMetrics.telemetryUnavailableRuns}`,
    `- Observed tokens (in / out): ${aggregateMetrics.totalInputTokens} / ${aggregateMetrics.totalOutputTokens}`,
    "",
    "## Failures & Improvement Cues",
    "",
  ];

  const failures = options.results.filter((item) => item.status === "failed");
  if (failures.length === 0) {
    lines.push("All executed cases passed with zero detected failure cues.");
  } else {
    for (const item of failures) {
      lines.push(`### ${item.caseId} (repeat ${item.repeatIndex}/${item.repeatCount}) — ${item.title}`);
      lines.push(`- **Detected cues**: ${item.failureCuesDetected.map((c) => `\`${c}\``).join(", ") || "none"}`);
      lines.push(`- **Expected cues**: ${item.expectedFailureCues.map((c) => `\`${c}\``).join(", ")}`);
      lines.push(`- **Sessions**: ${item.sessionIds.join(", ") || "none"}`);
      lines.push(`- **Evidence**: \`${item.evidenceDir}\``);
      lines.push(`- **Error**: ${item.error ?? "unknown"}`);
      lines.push("");
    }
  }

  writeFileSync(join(outDir, "failure-cues.md"), lines.join("\n"), "utf8");
  return summary;
}
