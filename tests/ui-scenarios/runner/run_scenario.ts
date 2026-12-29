/** Isolated integration scenarios; run separately from non-UI acceptance. */
import { DEFAULT_PROVIDER, resolveLiveScenarioEnvironment } from "../focused-lists/provider_patch.js";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, globSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type { Page, Request } from "@playwright/test";
import { generatedSpecReceipt, assertEvaluationCreationFlow, assertEvaluationInterface } from "./generalization_state.js";
import { expectedBrowserFailure } from "./browser_failures.js";
import { modelFixture, componentDescription } from "./model_fixture.js";
import type { SmokeCase } from "./smoke_flow.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = join(root, "circuit-designer/.playwright-browsers");
const { chromium, expect } = await import("@playwright/test");
const { runSmoke, smokeCases } = await import("./smoke_flow.js");
const args = process.argv.slice(2);
function option(name: string, fallback: string): string {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}
const scenario = option("--scenario", "automatic");
assert.ok(["automatic", "restricted", "live", "binding", "repeated", "architecture", "generalization", "smoke", "shared-web-launch"].includes(scenario), "Unknown named scenario");
const smokeCase = scenario === "smoke" ? option("--smoke-case", "") : "";
if (scenario === "smoke" && !smokeCases.includes(smokeCase as SmokeCase)) throw new Error("Choose one of the three smoke cases.");
const restricted = scenario === "restricted" || smokeCase === "restricted-description";
const presentation = args.includes("--presentation");
assert.ok(!presentation || scenario === "automatic", "Presentation capture uses the automatic scenario.");
const documentTitle = presentation ? "IRQ signal pipeline" : scenario === "architecture" ? "Architecture lifecycle" : "Iterative scenario";
const approval = option("--approval-mode", restricted ? "review" : "automatic");
assert.equal(approval, restricted ? "review" : "automatic", "Scenario requires its matching approval mode");
const liveModel = args.includes("--live-model");
if (scenario === "smoke" && !liveModel) throw new Error("Smoke checks require --live-model; fixture responses do not establish live inference.");
if (scenario === "generalization" && !liveModel) throw new Error("Generalization requires --live-model; fixture responses cannot measure inference quality.");
const evalCases = JSON.parse(readFileSync(join(root, "tests/evaluation/rtl/cases.json"), "utf8")).cases;
const evalCase = scenario === "generalization" ? evalCases.find((item: any) => item.id === option("--eval-case", "")) : null;
if (scenario === "generalization" && !evalCase) throw new Error("Choose --eval-case from the portable evaluation manifest.");
const liveRoute = liveModel ? resolveLiveScenarioEnvironment() : undefined;
const liveRuntime = liveRoute && {
  provider: liveRoute.provider,
  model: liveRoute.model,
  ...(liveRoute.provider === "amazon-bedrock"
    ? { region: liveRoute.locationLabel }
    : { base_url: liveRoute.locationLabel }),
};
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const output = resolve(option("--output", join(root, "tests/ui-scenarios/results", `${scenario}-${runId}`)));
mkdirSync(output, { recursive: true });
const isolated = mkdtempSync(join(tmpdir(), "spec2gds-ui-"));
const requestedDocumentId = `scenario_${Date.now()}`;
let documentId = requestedDocumentId;
let packagePath = join(isolated, "packages", `${documentId}.spec`);
mkdirSync(dirname(packagePath), { recursive: true });
const children = new Set<ChildProcess>();
const failures: any[] = [], records: any[] = [];
const evaluationStages: Record<string, any> = { creation: { status: "unverified" }, simulation: { status: "unverified" }, refinement: { status: "unverified" } };
let evaluationStage = "creation";
let stopping = false;

async function freePort(): Promise<number> {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  await new Promise<void>(done => server.close(() => done())); return address.port;
}
function start(name: string, command: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const log = createWriteStream(join(output, `${name}.log`), { flags: "a" });
  const child = spawn(command, argv, { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  let stdoutPending = "", stderrPending = "";
  const record = (stream: "stdout" | "stderr", chunk: Buffer) => {
    const pending = stream === "stdout" ? stdoutPending + chunk.toString("utf8") : stderrPending + chunk.toString("utf8");
    const lines = pending.split("\n");
    if (stream === "stdout") stdoutPending = lines.pop() ?? ""; else stderrPending = lines.pop() ?? "";
    for (const line of lines) {
      log.write(line.replace(/([?&]token=)[^\s&#]+/g, "$1[REDACTED]") + "\n");
    }
  };
  child.stdout?.on("data", chunk => record("stdout", chunk));
  child.stderr?.on("data", chunk => record("stderr", chunk));
  child.on("error", error => failures.push({ type: "process", name, error: String(error) }));
  child.on("exit", () => {
    if (stdoutPending) log.write(stdoutPending.replace(/([?&]token=)[^\s&#]+/g, "$1[REDACTED]"));
    if (stderrPending) log.write(stderrPending.replace(/([?&]token=)[^\s&#]+/g, "$1[REDACTED]"));
    log.end();
  });
  return child;
}
async function stop(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  const signal = (value: NodeJS.Signals) => {
    try { if (process.platform === "win32") child.kill(value); else process.kill(-child.pid!, value); }
    catch (error: any) { if (error.code !== "ESRCH") throw error; }
  };
  if (child.exitCode !== null || child.signalCode !== null) { signal("SIGKILL"); children.delete(child); return; }
  const exited = once(child, "exit");
  signal("SIGTERM"); const timer = setTimeout(() => signal("SIGKILL"), 5_000);
  try { await exited; } finally { clearTimeout(timer); signal("SIGKILL"); children.delete(child); }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
  stopping = true; void Promise.all([...children].map(stop)).finally(() => { process.exitCode = 1; });
});
const editGrants = new Map<string, any>();
async function json(url: string, body?: unknown): Promise<any> {
  const parsed = new URL(url);
  const key = parsed.searchParams.get("owner_document_key") || parsed.searchParams.get("service_document_key");
  const grant = key && editGrants.get(key);
  const headers = { "Content-Type": "application/json", ...(grant?.context_id ? { "X-Spec-Edit-Context": grant.context_id, "X-Spec-Participant": grant.participant_id } : {}) };
  const response = await fetch(url, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
  const value = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${url}: ${JSON.stringify(value)}`);
  if (value.owner_document_key && value.edit_access) editGrants.set(value.owner_document_key, { ...value.edit_access, path: value.source_path });
  return value;
}
async function healthy(url: string, child: ChildProcess): Promise<void> {
  await expect.poll(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Service stopped before readiness: ${url}`);
    try {
      const response = await fetch(url);
      return response.ok;
    } catch { return false; }
  }, { timeout: 120_000 }).toBe(true);
}
async function openAssistant(page: Page, assistant: string, createUnboundSession: boolean): Promise<void> {
  const startupPaths = ["/api/dynamicCordisRunner/syncInspectManifest", "/api/settings/describe", "/api/session/modelCatalog", "/spec2gds-api/workspaces"];
  const startupResponses = Promise.all(startupPaths.map(path => page.waitForResponse(response => new URL(response.url()).pathname === path, { timeout: 30_000 })));
  await page.goto(`${assistant}/${createUnboundSession ? "#spec2gds_unbound=1" : ""}`, { waitUntil: "domcontentloaded" });
  const responses = await startupResponses;
  for (const response of responses) assert.ok(response.ok(), `DSH startup request failed (${response.status()}): ${new URL(response.url()).pathname}`);
}
async function openEditor(page: Page, owner: string, path: string): Promise<void> {
  const selected = [...editGrants].find(([, grant]) => grant.path === path && grant.context_id);
  if (selected || page.url() === "about:blank") {
    await page.goto(selected ? `${owner}/editor?owner_document_key=${encodeURIComponent(selected[0])}&edit_context_id=${encodeURIComponent(selected[1].context_id || "")}` : `${owner}/editor`);
    if (selected) { await expect(page.locator(".spec-paper")).toBeVisible(); return; }
  }
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Open Spec/ }).click();
  await page.getByText("More options", { exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill(path);
  await page.getByRole("button", { name: "Open Spec", exact: true }).click();
  await expect(page.locator(".spec-paper")).toBeVisible();
}
async function launchFromEditor(page: Page, route: string, documentId: string): Promise<Page> {
  const fromCircuit = route === "/launch/circuit";
  if (fromCircuit) await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const control = page.getByRole(fromCircuit ? "menuitem" : "button", { name: "AI Assistant", exact: true });
  await expect(control).toBeEnabled();
  const [popup, response] = await Promise.all([
    page.context().waitForEvent("page"),
    page.context().waitForEvent("response", reply => new URL(reply.url()).pathname === route),
    control.click(),
  ]);
  assert.equal(response.status(), 303);
  assert.equal(new URL(response.url()).searchParams.get("document_id"), documentId);
  await expect(popup.locator("html")).toHaveAttribute("data-spec2gds-launch", "ready", { timeout: 30_000 });
  assert.deepEqual(await page.context().cookies(popup.url()), []);
  return popup;
}
async function prompt(page: Page, message: string): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-spec2gds-launch", "ready", { timeout: 30_000 });
  const input = page.locator("[data-composer-input][contenteditable='true']");
  await expect(input).toBeVisible(); await input.fill(message);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
}

/** Check the shipped product slots in the real Harness shell, including replay. */
async function checkAssistantPresentation(page: Page, output: string, flowTitle: string, showOpenSpecButton: boolean): Promise<void> {
  const brand = page.locator('.s2g-brand');
  await expect(brand).toHaveText('spec2hw AI Assistant');
  const brandBounds = await brand.evaluate(element => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const label = text.getBoundingClientRect();
    const button = element.closest('button')!.getBoundingClientRect();
    return { height: label.height, top: label.top, bottom: label.bottom, left: label.left, right: label.right,
      buttonTop: button.top, buttonBottom: button.bottom, buttonLeft: button.left, buttonRight: button.right };
  });
  assert.ok(brandBounds.height <= 24 && brandBounds.top >= brandBounds.buttonTop && brandBounds.bottom <= brandBounds.buttonBottom
    && brandBounds.left >= brandBounds.buttonLeft && brandBounds.right <= brandBounds.buttonRight,
    'The Assistant brand must fit on one line within the sidebar header.');
  const completed = page.locator('[data-s2g-flow-status="succeeded"]').last();
  await expect(completed).toBeVisible();
  await expect(completed).toContainText(flowTitle);
  if (showOpenSpecButton) await expect(page.getByRole("button", { name: "Open Spec conversation", exact: true })).toBeVisible();
  for (const name of ["Technical details", "System prompt", "Context injection", "Decision details"]) await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  await expect(page.getByText("Into the Unknown", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume editing", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save to Spec", exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("tree", { name: "Sessions", exact: true })
    .getByText(showOpenSpecButton ? "Create a new spec document" : /Create timer_core with scalar clk/).click();
  await expect(page.locator('[data-s2g-flow-status="succeeded"]').last()).toContainText(flowTitle);
  if (showOpenSpecButton) await expect(page.getByRole("button", { name: "Open Spec conversation", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await completed.evaluate(element => ({ width: element.clientWidth, content: element.scrollWidth }));
  assert.ok(bounds.content <= bounds.width + 1, "The completed flow dock must fit a narrow viewport.");
  await page.screenshot({ path: join(output, "assistant-flow-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
}
function savedSnapshot(path: string): any {
  const saved = spawnSync("uv", ["run", "--no-sync", "--project", root, "python", "-c",
    "import json,sys; from spec2gds.spec.spec_format.v1_api import V1Session,_snapshot; print(json.dumps(_snapshot(V1Session(sys.argv[1]))))", path], { cwd: root, encoding: "utf8" });
  assert.equal(saved.status, 0, saved.stderr); return JSON.parse(saved.stdout);
}
function savedComponentDescriptions(path: string): Record<string, string> {
  const script = ["import json,sys", "from pathlib import Path", "from spec2gds.spec.spec_format.archive import SpecPackage",
    "from spec2gds.spec.spec_format.ipxact import parse_xml,IPXACT_NAMESPACE",
    "package=SpecPackage.from_bytes(Path(sys.argv[1]).read_bytes())",
    "print(json.dumps({entry.entity_id: parse_xml(package.files[entry.path]).findtext('{'+IPXACT_NAMESPACE+'}description') or '' for entry in package.manifest.documents if entry.kind=='component'}))"].join("; ");
  const saved = spawnSync("uv", ["run", "--no-sync", "--project", root, "python", "-c", script, path], { cwd: root, encoding: "utf8" });
  assert.equal(saved.status, 0, saved.stderr);
  return JSON.parse(saved.stdout);
}

async function savedCreationReceipt(): Promise<any> {
  let receipt: any;
  await expect.poll(() => {
    const database = new DatabaseSync(join(isolated, "assistant-state/assistant.sqlite3"), { readOnly: true });
    try {
      const matches = database.prepare("SELECT request_json FROM source_creation_requests").all()
        .map((row: any) => JSON.parse(row.request_json)).filter((item: any) => item.originalRequest?.includes(requestedDocumentId));
      assert.ok(matches.length <= 1, "One saved creation receipt must identify this Spec.");
      receipt = matches[0];
      return receipt && ["created", "reserved", "bound"].includes(receipt.status);
    } finally { database.close(); }
  }).toBe(true);
  assert.equal(receipt.title, documentTitle);
  records.push({ saved_creation_receipt: receipt });
  return receipt;
}

async function createdSnapshot(service: string): Promise<any> {
  const receipt = await savedCreationReceipt();
  const binding = receipt.reservation?.session;
  assert.ok(binding?.editContextId, "Wait for the completed file binding before opening a linked editor.");
  editGrants.set(receipt.serviceDocumentKey, { context_id: binding.editContextId, participant_id: binding.editParticipantId, path: receipt.destination });
  return json(`${service}/documents/snapshot?owner_document_key=${encodeURIComponent(receipt.serviceDocumentKey)}`);
}

async function run(): Promise<void> {
  // Allocate sequentially so ephemeral ports are distinct within this run.
  const ports = new Set<number>();
  while (ports.size < 4) ports.add(await freePort());
  const [ownerPort, assistantPort, circuitPort, circuitUiPort] = [...ports];
  const owner = `http://127.0.0.1:${ownerPort}`, assistant = `http://127.0.0.1:${assistantPort}`;
  const config = JSON.parse(readFileSync(join(root, "config/services.json"), "utf8"));
  config.public_host = "127.0.0.1";
  config.spec_editor.spec_root = dirname(packagePath);
  for (const [name, port, uiPort] of [["spec_editor", ownerPort, ownerPort], ["ai_assistant", assistantPort, assistantPort], ["circuit_designer", circuitPort, circuitUiPort]] as const) {
    config[name].service.host = config[name].ui.host = "127.0.0.1";
    config[name].service.port = port; config[name].ui.port = uiPort;
  }
  config.logging.enabled = false; config.logging.file = join(isolated, "events.jsonl");
  config.activities.scratch_root = join(isolated, "generated");
  config.circuit_designer.preferences_file = join(isolated, "circuit-preferences.json");
  const configPath = join(isolated, "services.json"); writeFileSync(configPath, JSON.stringify(config));
  const fixture = liveModel ? null : await modelFixture(documentId, { title: documentTitle, largeProposal: args.includes("--large-proposal"), presentation, readOnly: scenario === "shared-web-launch" });
  const env = { ...process.env,
    SPEC2GDS_SERVICE_CONFIG: "/missing/obsolete-services.json", SPEC2GDS_PUBLIC_HOST: "obsolete.invalid",
    SPEC_SERVICE_HOST: "obsolete.invalid", SPEC_SERVICE_PORT: "9", AGENT_SPEC_PORT: "9",
    CIRCUIT_DESIGNER_PORT: "9", CIRCUIT_DESIGNER_UI_PORT: "9", CIRCUIT_DESIGNER_SERVICE_ORIGIN: "http://obsolete.invalid:9",
    ASSISTANT_HOST: "obsolete.invalid", ASSISTANT_PORT: "9", AI_ASSISTANT_URL: "http://obsolete.invalid:9",
    SPEC_SERVICE_ALLOWLIST: "http://obsolete.invalid:9", CIRCUIT_SERVICE_ALLOWLIST: "http://obsolete.invalid:9",
    VITE_AI_ASSISTANT_UI_URL: "http://obsolete.invalid:9", VITE_CIRCUIT_DESIGNER_SERVICE_URL: "http://obsolete.invalid:9",
    SPEC_EDITOR_STATE_ROOT: join(isolated, "owner-state"), ASSISTANT_STATE: join(isolated, "assistant-state"),
    SPEC2GDS_SCRATCH_ROOT: join(isolated, "workspaces"), SPEC_DOCUMENT_ROOT: dirname(packagePath),
    ASSISTANT_PROFILE: "spec2gds-web",
    SPEC2GDS_SESSION_COMPRESSION: "none", ASSISTANT_MAX_STEPS_PER_TURN: scenario === "smoke" ? "6" : process.env.ASSISTANT_MAX_STEPS_PER_TURN || (liveModel ? "12" : "5"),
    ASSISTANT_MAX_OUTPUT_TOKENS: scenario === "smoke" ? "4096" : process.env.ASSISTANT_MAX_OUTPUT_TOKENS || (liveModel ? "8192" : "1200"),
    ASSISTANT_MODEL_PROVIDER: fixture ? "openai" : liveRoute?.provider || DEFAULT_PROVIDER,
    ...(liveRuntime?.region ? { AWS_REGION: liveRuntime.region } : {}),
    ...(fixture ? { OPENAI_API_KEY: "local-fixture", OPENAI_BASE_URL: fixture.url, OPENAI_MODEL: "gpt-4o-mini", OPENAI_API: "openai-completions" } : {}) };
  const ownerArgs = ["run", "--no-sync", "spec2gds-spec-service", "--service-config", configPath, ...(approval === "review" ? ["--require-human-approval"] : [])];
  let ownerProcess = start("owner", "uv", ownerArgs, root, env);
  const assistantProcess = start("assistant", process.execPath, ["scripts/dev.mjs", "--service-config", configPath, "--no-open"], join(root, "ai-assistant"), env);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await Promise.all([healthy(`${owner}/health`, ownerProcess), healthy(`${assistant}/readyz`, assistantProcess)]);
    if (presentation || scenario === "shared-web-launch") {
      const circuitService = start("circuit-service", "npm", ["run", "service", "--", "--service-config", configPath], join(root, "circuit-designer"), env);
      const uiMode = process.env.CIRCUIT_DESIGNER_UI_MODE ?? (existsSync(join(root, "circuit-designer/apps/standalone/dist/index.html")) ? "preview" : "dev");
      const uiScript = uiMode === "dev" ? "dev:standalone" : "preview:standalone";
      const circuitUi = start("circuit-ui", "npm", ["run", uiScript, "--", "--service-config", configPath], join(root, "circuit-designer"), env);
      await healthy(`http://127.0.0.1:${circuitUiPort}/api/circuit-designer/v1/health`, circuitUi);
    }
    assert.equal((await json(`${owner}/assistant/capabilities`)).approval_policy, approval);
    if (!process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = join(root, "circuit-designer/.playwright-browsers");
    browser = await chromium.launch({ headless: !args.includes("--headed"), args: ["--no-sandbox"] });
    const context = await browser.newContext({ viewport: { width: presentation ? 1600 : 1440, height: 900 }, deviceScaleFactor: presentation ? 1.5 : 1, colorScheme: "light" });
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    const conversation = await context.newPage(), editor = await context.newPage();
    const captures: Array<{ file: string; app: string; caption: string }> = [];
    const capture = async (page: Page, file: string, app: string, caption: string) => {
      if (!presentation) return;
      await page.screenshot({ path: join(output, file), fullPage: false });
      captures.push({ file, app, caption });
    };
    const architectureCapture = async (file: string, caption: string) => {
      if (!presentation) return;
      const card = conversation.locator('[data-s2g-architecture-review="pending"]').last();
      // A capture must wait for the asynchronous review, within the flow's UI budget.
      await expect(card).toBeVisible({ timeout: 60_000 });
      for (const detail of await card.locator("details").all()) {
        const label = (await detail.locator("summary").innerText()).trim();
        if (await detail.getAttribute("open") !== null && label !== "concrete configuration") await detail.locator("summary").click();
      }
      await card.getByRole("button", { name: "Approve architecture", exact: true }).evaluate(element => element.scrollIntoView({ block: "center" }));
      await capture(conversation, file, "AI Assistant", caption);
    };
    const confirmations: string[] = [];
    const observePage = (page: Page) => {
      let documentGeneration = 0;
      const requestDocuments = new WeakMap<Request, number>();
      page.on("request", request => {
        requestDocuments.set(request, documentGeneration);
      });
      let navigationPending = false;
      const supersededReads: Array<{ type: string; url: string; message: string; expected: boolean }> = [];
      page.on("request", request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigationPending = true;
      });
      page.on("framenavigated", frame => {
        if (frame !== page.mainFrame()) return;
        documentGeneration++;
        if (navigationPending) {
          for (const failure of supersededReads.splice(0)) failure.expected = true;
        }
        navigationPending = false;
      });
      page.setDefaultTimeout(60_000);
      page.on("pageerror", error => failures.push({ type: "pageerror", message: String(error) }));
      page.on("console", message => {
        if (message.type() !== "error") return;
        const url = message.location().url;
        const expected = expectedBrowserFailure("console", url, message.text(), { stopping, serviceUrl: owner, scenario });
        failures.push({ type: "console", message: message.text(), url, expected });
      });
      page.on("requestfailed", request => {
        const url = request.url(), message = request.failure()?.errorText ?? "";
        const documentChanged = (requestDocuments.get(request) ?? documentGeneration) < documentGeneration;
        const expected = expectedBrowserFailure("network", url, message, { stopping, serviceUrl: owner, scenario, documentChanged });
        const failure = { type: "network", url, message, expected };
        if (!expected && navigationPending && expectedBrowserFailure("network", url, message,
          { stopping, serviceUrl: owner, scenario, documentChanged: true })) supersededReads.push(failure);
        failures.push(failure);
      });
    };
    [conversation, editor].forEach(observePage);
    await conversation.exposeFunction("recordConfirmation", (text: string) => confirmations.push(text));
    await conversation.addInitScript(() => document.addEventListener("click", event => {
      const target = (event.target as Element).closest("button");
      if (target && /Approve architecture|Approve and apply|Continue proposal|Create specification and continue/.test(target.textContent ?? "")) void (window as any).recordConfirmation(target.textContent);
    }));
    try {
      if (scenario === "shared-web-launch") {
        cpSync(join(root, "samples/hierarchical_add_invert8/hierarchy.spec"), packagePath);
        const opened = await json(`${owner}/documents/open`, { path: packagePath });
        await openEditor(editor, owner, packagePath);
        const specAssistant = await launchFromEditor(editor, "/launch/spec-document", opened.document_id);
        await prompt(specAssistant, "Describe the current specification without changing it.");
        await expect(specAssistant.getByText("Read-only analysis is complete.", { exact: false })).toBeVisible({ timeout: 30_000 });
        const designId = opened.designs[0].ref.entity_id;
        const designCard = editor.locator(`#design-${designId.replaceAll("_", "-")}`);
        const circuitPopup = editor.context().waitForEvent("page");
        await designCard.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
        await editor.getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
        const circuit = await circuitPopup;
        await expect(circuit.getByTestId("circuit-canvas")).toBeVisible({ timeout: 30_000 });
        const circuitUrl = new URL(circuit.url());
        const circuitContext = await browser.newContext();
        try {
          const circuitEditor = await circuitContext.newPage();
          await circuitEditor.goto(circuitUrl.href);
          await expect(circuitEditor.getByTestId("circuit-canvas")).toBeVisible({ timeout: 30_000 });
          const circuitDocumentId = circuitUrl.searchParams.get("document_id");
          assert.ok(circuitDocumentId, "Circuit Designer URL must identify its document");
          const circuitAssistant = await launchFromEditor(circuitEditor, "/launch/circuit", circuitDocumentId);
          await prompt(circuitAssistant, "Describe the current circuit without changing it.");
          await expect(circuitAssistant.getByText("Read-only analysis is complete.", { exact: false })).toBeVisible({ timeout: 30_000 });
        } finally {
          await circuitContext.close();
        }
        return;
      }
      await openAssistant(conversation, assistant, ["automatic", "architecture", "generalization", "smoke"].includes(scenario));
      if (scenario === "smoke") {
        records.push({ runtime: { ...liveRuntime,
          output_token_limit: 4096, step_limit: 6, evidence: "live-model/real-services" } });
        await runSmoke({ caseId: smokeCase as SmokeCase, serviceUrl: owner, assistantUrl: assistant,
          packagePath, documentId, conversation, editor, records, json, openEditor, prompt, savedSnapshot });
        await conversation.screenshot({ path: join(output, "assistant.png"), fullPage: true });
        await editor.screenshot({ path: join(output, "editor.png"), fullPage: true });
        assert.deepEqual(failures.filter(failure => !failure.expected), [], "Unexpected browser failures must fail smoke checks.");
        return;
      }
      if (scenario === "architecture") {
        const request = `Create a new spec document ${documentId} titled Architecture lifecycle. Add timer_core with scalar clk and rst_n inputs and an 8-bit irq output replicating clk & rst_n.`;
        await prompt(conversation, request);
        await expect(conversation.locator('[data-s2g-architecture-review="pending"]')).toBeVisible();
        assert.deepEqual(readdirSync(dirname(packagePath)).filter(name => name.endsWith(".spec")), [], "No package before architecture approval.");
        await conversation.reload();
        // DSH restores the workspace landing view after a reload. Reopen the
        // source chat from the sidebar before checking the durable review.
        await conversation.getByText("Create a new spec document", { exact: true }).click();
        const pending = conversation.locator('[data-s2g-architecture-review="pending"]').last();
        await expect(pending).toBeVisible();
        await pending.getByRole("textbox").fill("Keep the cohesive component and clarify its purpose.");
        await pending.getByRole("button", { name: "Revise architecture", exact: true }).click();

        await expect(conversation.locator('[data-s2g-architecture-review="pending"]')).toBeVisible();
        assert.deepEqual(readdirSync(dirname(packagePath)).filter(name => name.endsWith(".spec")), []);
        await conversation.locator('[data-s2g-architecture-review="pending"]').getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(conversation.locator('[data-s2g-flow-status="cancelled"]')).toHaveCount(1);
        assert.deepEqual(readdirSync(dirname(packagePath)).filter(name => name.endsWith(".spec")), [], "Cancellation creates no content.");
        await prompt(conversation, request);
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => {
          try { return (await createdSnapshot(owner)).components.length; }
          catch { return 0; }
        }).toBe(1);
        const created = await createdSnapshot(owner);
        const creation = await savedCreationReceipt(); packagePath = creation.destination; documentId = creation.documentId;
        assert.equal(packagePath, created.source_path);
        assert.equal(created.document_id, documentId);
        assert.equal(created.name, "Architecture lifecycle");
        assert.ok(existsSync(packagePath));
        assert.deepEqual(readdirSync(dirname(packagePath)).filter(name => name.endsWith(".spec")), [basename(packagePath)]);
        const snapshot = savedSnapshot(packagePath);
        const database = new DatabaseSync(join(isolated, "assistant-state/assistant.sqlite3"), { readOnly: true });
        try {
          const reviews = database.prepare("SELECT record_json FROM architecture_reviews ORDER BY rowid").all().map((row: any) => JSON.parse(row.record_json));
          assert.deepEqual(reviews.map((item: any) => item.status), ["revised", "cancelled", "approved"]);
          assert.ok(reviews[1].originalRequest.startsWith(reviews[0].originalRequest));
          assert.match(reviews[1].originalRequest, /Designer revision:/);
          records.push({ architecture_reviews: reviews, snapshot });
        } finally { database.close(); }
        await conversation.screenshot({ path: join(output, "assistant.png"), fullPage: true });
        assert.deepEqual(fixture?.failures || [], []);
        assert.deepEqual(failures.filter(failure => !failure.expected), []);
        return;
      }
      if (evalCase) {
        records.push({ runtime: { ...liveRuntime,
          output_token_limit: Number(env.ASSISTANT_MAX_OUTPUT_TOKENS), step_limit: Number(env.ASSISTANT_MAX_STEPS_PER_TURN) } });
        await prompt(conversation, evalCase.request);
        const architectureCard = conversation.locator('[data-s2g-architecture-review="pending"]').last();
        await expect.poll(async () => {
          const flow = conversation.locator(".s2g-flow-approval").last();
          if (await flow.count()) assertEvaluationCreationFlow(await flow.getAttribute("data-s2g-flow-definition"), await flow.getAttribute("data-s2g-flow-status"), await flow.getAttribute("data-s2g-flow-error"));
          const modelSessions = join(isolated, "assistant-state/harness-dsh-ui/sessions");
          for (const file of globSync("**/session.v4.jsonl", { cwd: modelSessions })) {
            for (const line of readFileSync(join(modelSessions, file), "utf8").split("\n").slice(0, -1)) {
              if (!line.includes('"ask_user_question"')) continue;
              const event = JSON.parse(line);
              assert.ok(event.type !== "tool/call" || event.data?.name !== "ask_user_question",
                "Evaluation creation asked for clarification before presenting the architecture.");
            }
          }
          return architectureCard.isVisible();
        }, { timeout: 60_000 }).toBe(true);
        const approvalResponse = conversation.waitForResponse(response => response.request().method() === "POST"
          && response.url().startsWith(`${assistant}/spec2gds-api/architecture-reviews/`)
          && response.url().endsWith("/approve"));
        await architectureCard.getByRole("button", { name: "Approve architecture", exact: true }).click();
        const approvedResponse = await approvalResponse;
        assert.ok(approvedResponse.ok(), "The architecture decision must be saved by the Assistant service.");
        const architectureReview = (await approvedResponse.json()).architecture_review;
        assert.equal(architectureReview.status, "approved");
        assertEvaluationInterface(architectureReview.plan, evalCase.ports, architectureReview.elaborations);
        records.push({ approved_architecture: architectureReview });
        let generatedPackage = "";
        await expect.poll(() => {
          const packages = readdirSync(dirname(packagePath)).filter(name => name.endsWith(".spec"));
          if (packages.length === 1) generatedPackage = join(dirname(packagePath), packages[0]);
          return Boolean(generatedPackage);
        }, { timeout: 120_000 }).toBe(true);
        let creation: any;
        await expect.poll(() => {
          const database = new DatabaseSync(join(isolated, "assistant-state/assistant.sqlite3"), { readOnly: true });
          try {
            creation = generatedSpecReceipt(database.prepare("SELECT request_json FROM source_creation_requests").all()
              .map((row: any) => JSON.parse(row.request_json)), generatedPackage, architectureReview.reviewId);
            return Boolean(creation);
          } finally { database.close(); }
        }).toBe(true);
        records.push({ saved_creation_receipt: creation });
        const generatedKey = creation.serviceDocumentKey;
        const generatedSnapshot = () => json(`${owner}/documents/snapshot?owner_document_key=${encodeURIComponent(generatedKey)}`);
        let generated: any;
        await expect.poll(async () => {
          const failed = conversation.locator('[data-s2g-flow-status="failed"]');
          if (await failed.count()) throw new Error("The content flow failed: " + await failed.getAttribute("data-s2g-flow-error"));
          generated = await generatedSnapshot();
          assert.equal(generated.document_id, creation.documentId);
          assert.equal(generated.owner_document_key, generatedKey);
          return generated.components.length;
        }, { timeout: 120_000 }).toBeGreaterThan(0);
        await expect(conversation.locator('[data-s2g-flow-status="succeeded"]')).toHaveCount(1);
        // The first receipt can precede conversation reservation. Read the
        // completed binding after the flow succeeds instead of reusing it.
        {
          const database = new DatabaseSync(join(isolated, "assistant-state/assistant.sqlite3"), { readOnly: true });
          try {
            creation = generatedSpecReceipt(database.prepare("SELECT request_json FROM source_creation_requests").all()
              .map((row: any) => JSON.parse(row.request_json)), generatedPackage, architectureReview.reviewId);
          } finally { database.close(); }
          const binding = creation?.reservation?.session;
          assert.ok(binding?.editContextId, "The completed creation must retain its edit context.");
          editGrants.set(generatedKey, { context_id: binding.editContextId, participant_id: binding.editParticipantId, path: generatedPackage });
        }
        await expect.poll(async () => {
          const snap = await generatedSnapshot();
          return snap.components.every((item: any) => snap.entity_sections.some((section: any) => section.parent.entity_id === item.ref.entity_id)
            || snap.component_compositions?.some((composition: any) => composition.component.entity_id === item.ref.entity_id));
        }, { timeout: 120_000 }).toBe(true);
        generated = await generatedSnapshot();
        const saved = savedSnapshot(generatedPackage);
        assert.equal(saved.source_revision_hash, generated.source_revision_hash, "The generated Spec must be saved before launching RTL generation.");
        assert.deepEqual(saved.components, generated.components);
        assert.deepEqual(saved.entity_sections, generated.entity_sections);
        assert.deepEqual(saved.designs, generated.designs);
        records.push({ saved_generated_spec: saved });
        evaluationStages.creation = { status: "passed", source_revision_hash: saved.source_revision_hash };
        evaluationStage = "simulation";
        const used = new Set(generated.designs.flatMap((design: any) => design.instances.map((instance: any) => instance.component_vlnv)));
        const roots = generated.components.filter((component: any) => !used.has(component.vlnv));
        assert.equal(roots.length, 1, "Evaluation needs one uninstantiated public component target; ambiguous roots require review.");
        const targetId = roots[0].ref.entity_id;
        await openEditor(editor, owner, generatedPackage);
        const section = editor.locator(`#component-${targetId.replaceAll("_", "-")}`);
        await section.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
        await editor.getByRole("menu").getByRole("menuitem", { name: "Verify Component", exact: true }).click();
        await expect(editor.locator(".app-toast")).toContainText("Lint passed");
        await section.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
        await editor.getByRole("menu").getByRole("menuitem", { name: /Generate RTL/ }).click();
        let execution: any;
        await expect.poll(async () => {
          execution = (await json(`${owner}/executions?owner_document_key=${encodeURIComponent(generatedKey)}`)).executions.filter((item: any) => item.activity_id === "rtl.generate").at(-1);
          return execution?.status;
        }).toBe("succeeded");
        generated = await generatedSnapshot();
        assert.equal(execution.source_revision_hash, generated.source_revision_hash);
        const activityReport = await json(`${owner}/artifacts/${execution.artifact_ids[0]}/content?owner_document_key=${encodeURIComponent(generatedKey)}`);
        assert.equal(activityReport.source_revision_hash, generated.source_revision_hash);
        assert.equal(activityReport.target.entity_id, targetId);
        const evalArgs = ["run", "--no-sync", "python", "scripts/rtl_evaluation.py", "--project", execution.workspace_output_path,
          "--case", evalCase.id, "--source-revision", generated.source_revision_hash, "--output", join(output, "functional")];
        const benchmarkRoot = option("--benchmark-root", "");
        if (benchmarkRoot) evalArgs.push("--benchmark-root", benchmarkRoot);
        const evaluated = spawnSync("uv", evalArgs, { cwd: root, encoding: "utf8", timeout: 180_000 });
        writeFileSync(join(output,"functional-command.log"), evaluated.stdout + evaluated.stderr);
        const functional = JSON.parse(readFileSync(join(output,"functional/evaluation-report.json"),"utf8"));
        evaluationStages.simulation = { ...functional.simulation, lint: functional.lint.status, compilation: functional.compilation.status };
        records.push({ case: evalCase, snapshot: generated, ui_activity_execution: execution, ui_activity_report: activityReport, functional,
          inference_quality: { functional_behavior: functional.simulation.status, document_quality: "requires rubric review", criteria: evalCase.quality_criteria } });
        cpSync(execution.workspace_output_path, join(output, "generated-project"), { recursive: true });
        records.push({ generated_project_evidence: join(output, "generated-project") });
        assert.equal(functional.simulation.status,"passed",JSON.stringify(functional));
        evaluationStage = "refinement";
        const bodiesBefore = generated.entity_sections.filter((section: any) => section.section_type === "sv");
        const descriptionsBefore = savedComponentDescriptions(generatedPackage);
        records.push({ original_descriptions: descriptionsBefore });
        await conversation.getByRole("button", { name: "Open Spec conversation", exact: true }).click();
        await prompt(conversation, evalCase.refinement);
        await expect.poll(async () => {
          const failed = conversation.locator('[data-s2g-flow-status="failed"]');
          if (await failed.count()) throw new Error("The refinement flow failed: " + await failed.getAttribute("data-s2g-flow-error"));
          return (await generatedSnapshot()).source_revision_hash;
        }, { timeout: 120_000 }).not.toBe(generated.source_revision_hash);
        await expect(conversation.locator('[data-s2g-flow-status="succeeded"]')).toHaveCount(1);
        const refined = await generatedSnapshot();
        assert.deepEqual(refined.entity_sections.filter((section: any) => section.section_type === "sv"), bodiesBefore,
          "Explanation refinement must preserve the SV section.");
        assert.deepEqual(refined.components, generated.components, "Explanation refinement must preserve interfaces.");
        assert.deepEqual(refined.designs, generated.designs, "Explanation refinement must preserve wiring.");
        {
          const descriptionsAfter = savedComponentDescriptions(generatedPackage);
          assert.deepEqual(Object.keys(descriptionsAfter).sort(), Object.keys(descriptionsBefore).sort());
          for (const [id, original] of Object.entries(descriptionsBefore)) {
            assert.ok(original.trim(), "The initial Component must have a saved explanation.");
            assert.ok(descriptionsAfter[id].includes(original), "Append refinement must preserve the original explanation verbatim.");
            assert.ok(descriptionsAfter[id].length > original.length, "The requested explanation must be appended and saved.");
          }
          records.push({ refined_descriptions: descriptionsAfter });
        }
        const database = new DatabaseSync(join(isolated, "assistant-state/assistant.sqlite3"), { readOnly: true });
        try { records.push({ architecture_reviews: database.prepare("SELECT record_json FROM architecture_reviews ORDER BY rowid").all()
          .map((row: any) => JSON.parse(row.record_json)), refinement: refined, narrative: refined.narrative }); }
        finally { database.close(); }
        await conversation.screenshot({ path: join(output,"assistant.png"),fullPage:true });
        await editor.screenshot({ path: join(output,"editor.png"),fullPage:true });
        assert.deepEqual(failures.filter(failure => !failure.expected), [], "Unexpected browser failures must fail generalization.");
        evaluationStages.refinement = { status: "passed", source_revision_hash: refined.source_revision_hash };
        return;
      }
      let initial: any;
      if (scenario === "automatic") {
        await prompt(conversation, `Create a new spec document ${documentId} titled ${documentTitle}. Add timer_core with scalar clk and rst_n inputs and an 8-bit irq output replicating clk & rst_n combinationally.`);
        if (presentation) await expect(conversation.locator('[data-s2g-architecture-review="pending"]')).toBeVisible();
        await expect(conversation.getByRole("heading", { name: "Configuration", exact: true })).toHaveCount(0);
      const interfaceTables = conversation.getByRole("region", { name: "Port interface", exact: true });
      await expect(interfaceTables.last().getByRole("columnheader", { name: "Port ID", exact: true })).toBeVisible();
      await expect(interfaceTables.last().getByRole("row", { name: /irq/ })).toContainText("out · 7:0");
      await architectureCapture("01_ai_assistant_architecture.png", "Review the Components, Design, concrete widths, and signal connection before creating the Spec.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => {
          try { initial = await createdSnapshot(owner); return true; }
          catch { return false; }
        }).toBe(true);
      } else {
        initial = await json(`${owner}/documents/create`, { path: packagePath, document_id: documentId, title: "Iterative scenario" });
        const query = new URLSearchParams({ service_base_url: owner, document_id: documentId, owner_document_key: initial.owner_document_key, edit_context_id: initial.edit_access?.context_id || "" });
        await conversation.goto(`${assistant}/launch/spec-document?${query}`);
        await prompt(conversation, "Create timer_core with scalar clk and rst_n inputs and an 8-bit irq output that replicates clk & rst_n combinationally.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
      }
      if (scenario === "automatic") { const creation = await savedCreationReceipt(); packagePath = creation.destination; documentId = creation.documentId; } else packagePath = initial.source_path;
      assert.equal(packagePath, initial.source_path);
      assert.equal(initial.document_id, documentId);
      assert.equal(initial.name, documentTitle);
      assert.ok(existsSync(packagePath));
      const key = initial.owner_document_key;
      const scoped = (path: string) => `${owner}${path}${path.includes("?") ? "&" : "?"}owner_document_key=${encodeURIComponent(key)}`;
      const snapshot = () => json(scoped("/documents/snapshot"));
      const history = () => json(scoped("/assistant/history?limit=25"));
      if (scenario === "restricted") {
        const link=conversation.getByRole("link",{name:"Review in Spec Editor",exact:true});
        if (!(await link.count())) await conversation.getByRole("tree", { name: "Sessions", exact: true }).getByText(/Create timer_core with scalar clk/).click();
        await expect(link).toBeVisible();
        if(args.includes("--large-proposal")){
          await conversation.reload();
          if (!(await link.count())) await conversation.getByRole("tree", { name: "Sessions", exact: true }).getByText(/Create timer_core with scalar clk/).click();
          await expect(link).toBeVisible();
          const database=new DatabaseSync(join(isolated,"assistant-state/assistant.sqlite3"),{readOnly:true});
          try {const review=database.prepare("SELECT preview_json FROM reviews ORDER BY rowid DESC LIMIT 1").get() as any;
            assert.ok(Buffer.byteLength(review.preview_json)>50000);records.push({large_preview_bytes:Buffer.byteLength(review.preview_json)});
          }finally{database.close();}
        }
        assert.equal((await snapshot()).source_revision_hash,initial.source_revision_hash);
        await editor.goto(await link.getAttribute("href") || ""); await editor.locator(".activity-history .activity-item").filter({ hasText: "ready · Proposal" }).getByRole("button", { name: "Options for Assistant submission", exact: true }).click(); await editor.getByRole("menuitem", { name: "Approve", exact: true }).click();
      }
      await expect.poll(async () => (await snapshot()).components.length).toBe(1);
      const componentId = (await snapshot()).components[0].ref.entity_id;
      assert.match(componentId, /^component_timer_core_/);
      await expect(conversation.locator('[data-s2g-flow-status="succeeded"]')).toHaveCount(1);
      if (args.includes("--assistant-presentation-checks")) await checkAssistantPresentation(conversation, output,
        scenario === "restricted" ? "Add Component" : "Create Spec and Component", scenario === "automatic");
      if(scenario === "automatic") await conversation.getByRole("button",{name:"Open Spec conversation",exact:true}).click();
      assert.equal((await history()).items.length, 1, "Creation must submit exactly once.");
      if (presentation) {
        await prompt(conversation, "Add irq_pipeline as an entry Design with stage_a and stage_b instances of the existing timer_core Component. Connect stage_a.irq[0] to stage_b.clk. Describe the pipeline, and use the display name IRQ logic for timer_core.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => (await snapshot()).designs.length).toBe(1);
        await expect(conversation.locator('[data-s2g-flow-status="succeeded"]')).toHaveCount(1);
      }
      let current = await snapshot();
      if (args.includes("--large-proposal")) {
        const saved = spawnSync("uv", ["run", "--no-sync", "--project", root, "python", "-c",
          "import json,sys,zipfile,xml.etree.ElementTree as E; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([e.text or '' for n in z.namelist() if n.startswith('ipxact/components/') and n.endswith('.xml') for e in E.fromstring(z.read(n)).iter() if e.tag.rsplit('}',1)[-1]=='description']))", packagePath], { cwd: root, encoding: "utf8" });
        assert.equal(saved.status, 0, saved.stderr);
        assert.ok(JSON.parse(saved.stdout).includes(componentDescription(true)), "The complete IP-XACT description must be saved.");
      }
      records.push({ snapshot: current, history: await history() });
      await capture(conversation, "02_ai_assistant_saved_proposal.png", "AI Assistant", "AI Assistant prepares typed changes; the Spec service applies the approved proposal automatically.");
      await openEditor(editor, owner, packagePath);
      await expect(editor.locator(`#component-${componentId.replaceAll("_", "-")}`)).toBeVisible();
      await editor.evaluate(() => window.scrollTo(0, 0));
      await capture(editor, "03_spec_editor_initial_spec.png", "Spec Editor", "The saved Spec has a readable document overview and a Contents list for the reusable Component and two-stage Design.");
      if (presentation) {
        await editor.locator(`#component-${componentId.replaceAll("_", "-")}`).evaluate(element => element.scrollIntoView({ block: "start" }));
        await capture(editor, "03b_spec_editor_component.png", "Spec Editor", "The Component combines an 8-bit IRQ interface, an explanation, and its SystemVerilog content in one Spec.");
      }
      const componentView = editor.locator(`#component-${componentId.replaceAll("_", "-")}`);
      await expect(componentView.getByRole("columnheader", { name: "Port name (optional)", exact: true })).toHaveCount(0);
      await expect(componentView.locator(".spec-port-row", { hasText: "irq" })).toContainText("Replicated input conjunction");
      assert.equal(current.components[0].ports.find((port: any) => port.name === "irq").range, "7:0");
      assert.equal(current.entity_sections[0].content, "assign irq = {8{clk & rst_n}};");
      if (scenario === "restricted") {
        await prompt(conversation, "Refine irq to 16 bits.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => (await history()).items.length).toBe(2);
        const pending = (await history()).items[0];
        await json(scoped(`/assistant/proposals/${pending.proposal_id}/reject`), {});
        assert.equal((await snapshot()).source_revision_hash, current.source_revision_hash);
        await expect(conversation.locator('[data-s2g-flow-status="failed"]')).toHaveCount(1);
        await prompt(conversation, "Refine irq to 16 bits again.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => (await history()).items.length).toBe(3);
        const stale = (await history()).items[0];
        await json(scoped("/transactions"), { expected_source_revision_hash: current.source_revision_hash, operations: [{ type: "set_document_title", title: "Human revision" }] });
        const grant = editGrants.get(key);
        const response = await fetch(scoped(`/assistant/proposals/${stale.proposal_id}/approve`), { method: "POST", headers: { "X-Spec-Edit-Context": grant.context_id, "X-Spec-Participant": grant.participant_id } });
        assert.equal(response.status, 409);
      } else {
        if (scenario === "live") {
          const component = editor.locator(`#component-${componentId.replaceAll("_", "-")}`);
          await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
          await editor.getByRole("menu").getByRole("menuitem", { name: "Edit text…" }).click();
          await component.getByLabel("Component explanation").fill("Preserve this exact draft.");
        }
        let bKey: string | undefined;
        if (scenario === "binding") {
          const copied = join(isolated, "packages", "copied.spec"); cpSync(packagePath, copied);
          const b = await json(`${owner}/documents/open`, { path: copied }); bKey = b.owner_document_key;
          assert.notEqual(key, bKey); await openEditor(editor, owner, copied);
        }
        await prompt(conversation, `Refine timer_core irq to 16 bits and update its SystemVerilog section to assign irq = {16{clk & rst_n}};${presentation ? " Update its explanation to match the 16-bit interface." : ""}`);
        await architectureCapture("04_ai_assistant_refinement.png", "Review the proposed refinement from an 8-bit IRQ interface to a 16-bit interface.");
        await conversation.getByRole("button", { name: "Approve architecture", exact: true }).last().click();
        await expect.poll(async () => (await snapshot()).components[0].ports.find((port: any) => port.name === "irq").range).toBe("15:0");
        current = await snapshot(); assert.equal(current.entity_sections[0].content, "assign irq = {16{clk & rst_n}};");
        if (scenario === "live") {
          const component = editor.locator(`#component-${componentId.replaceAll("_", "-")}`);
          await expect(component.getByLabel("Component explanation")).toHaveValue("Preserve this exact draft.");
          await expect(editor.getByText(/Saved updates are pending/)).toBeVisible();
          await component.getByRole("button", { name: "Save to Spec" }).click();
          await expect(component.getByRole("alert")).toContainText("preserved draft");
          await component.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(editor.locator(".spec-paper")).toContainText("15:0", { timeout: 5_000 });
        } else if (scenario === "binding") {
          assert.equal((await json(`${owner}/documents/snapshot?owner_document_key=${bKey}`)).components[0].ports.find((port: any) => port.name === "irq").range, "7:0");
          await expect(editor.locator(".spec-paper")).toContainText("7:0");
          stopping = true; await stop(ownerProcess);
          ownerProcess = start("owner", "uv", ownerArgs, root, env);
          await healthy(`${owner}/health`, ownerProcess); stopping = false;
          assert.equal((await snapshot()).source_revision_hash, current.source_revision_hash);
          await openEditor(editor, owner, packagePath);
          await expect(editor.locator(".spec-paper")).toContainText("15:0", { timeout: 5_000 });
        } else await expect(editor.locator(".spec-paper")).toContainText("15:0", { timeout: 5_000 });
        if (presentation) {
          if (await editor.getByRole("button", { name: "Close side panel", exact: true }).isVisible()) await editor.getByRole("button", { name: "Close side panel", exact: true }).click();
          await editor.locator(`#component-${componentId.replaceAll("_", "-")}`).evaluate(element => element.scrollIntoView({ block: "start" }));
          await capture(editor, "05_spec_editor_refined_spec.png", "Spec Editor", "The saved Component now has a 16-bit IRQ port and matching SystemVerilog content.");
          assert.equal(current.designs.length, 1);
          const designId = current.designs[0].ref.entity_id;
          const designCard = editor.locator(`#design-${designId.replaceAll("_", "-")}`);
          await designCard.scrollIntoViewIfNeeded();
          await capture(editor, "06_spec_editor_topology.png", "Spec Editor", "Spec Editor derives a circuit preview from two instances and the declared bit-zero connection.");
          const popup = context.waitForEvent("page");
          await designCard.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
          await editor.getByRole("menu").getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
          const circuit = await popup;
          observePage(circuit);
          await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
          await expect(circuit.locator(".react-flow__node")).toHaveCount(2);
          await circuit.getByRole("menuitem", { name: "View", exact: true }).click();
          await circuit.getByRole("menuitem", { name: "Fit circuit", exact: true }).click();
          await circuit.getByTestId("circuit-canvas").locator(".react-flow__viewport").evaluate(async element => {
            let previous = "";
            for (let frame = 0; frame < 40; frame++) {
              await new Promise(requestAnimationFrame);
              const current = element.getAttribute("style") ?? "";
              if (frame > 15 && current === previous) return;
              previous = current;
            }
          });
          await capture(circuit, "07_circuit_designer_bound_design.png", "Circuit Designer", "Circuit Designer opens the exact Design from the Spec, including two Component instances and the selected wire connection.");
          await circuit.getByRole("menuitem", { name: "Edit", exact: true }).click();
          await circuit.getByRole("menuitem", { name: "Begin editing", exact: true }).click();
          await expect(circuit.getByRole("status", { name: "Circuit save state" })).toHaveText("Editing · No changes");
          await capture(circuit, "08_circuit_designer_private_draft.png", "Circuit Designer", "Begin editing creates a private Circuit draft while keeping the saved Spec as its source.");

        }
        if (scenario === "repeated") {
          for (let index = 2; index < 100; index++) {
            current = await snapshot();
            const artifact = { proposal_id: `iteration_${index}`, document_id: documentId, scope: "document", target: null,
              base_source_revision_hash: current.source_revision_hash, title: `Iteration ${index}`, summary: `Iteration ${index}`, rationale: "Repeated refinement", assumptions: [],
              operations: [{ operation_id: "metadata", type: "set_entity_metadata", entity: current.components[0].ref, description: `Iteration ${index}` }] };
            const first = await json(scoped("/assistant/proposals/submit"), artifact);
            assert.equal((await json(scoped("/assistant/proposals/submit"), artifact)).source_revision_hash, first.source_revision_hash);
          }
          let count = 0, before: number | null = null;
          do { const page = await json(scoped(`/assistant/history?limit=25${before === null ? "" : `&before=${before}`}`)); count += page.items.length; before = page.next_cursor; } while (before !== null);
          assert.equal(count, 100);
          if (await editor.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await editor.locator("#editor-activity-trigger").click();
          await expect(editor.getByText("AI Assistant submission history", { exact: true })).toBeVisible();
          assert.ok(await editor.locator(".activity-item").count() <= 75);
        }
      }
      // Capture the execution queued by the UI; never substitute a CLI run.
      await openEditor(editor, owner, packagePath);
      const component = editor.locator(`#component-${componentId.replaceAll("_", "-")}`);
      await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
      await editor.getByRole("menu").getByRole("menuitem", { name: "Verify Component", exact: true }).click();
      await expect(editor.locator(".app-toast")).toContainText("Lint passed");
      await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
      await capture(editor, "09_spec_editor_activity.png", "Spec Editor", "Launch the registered rtl.generate Activity for the approved Component.");
      await editor.getByRole("menu").getByRole("menuitem", { name: /Generate RTL/ }).click();
      let launched: any;
      await expect.poll(async () => {
        const executions = (await json(scoped("/executions"))).executions;
        launched = executions.filter((item: any) => item.activity_id === "rtl.generate").at(-1);
        return launched?.status;
      }).toBe("succeeded");
      current = await snapshot();
      assert.equal(launched.source_revision_hash, current.source_revision_hash);
      assert.ok(launched.artifact_ids.length);
      const report = await json(scoped(`/artifacts/${launched.artifact_ids[0]}/content`));
      assert.equal(report.source_revision_hash, current.source_revision_hash);
      assert.equal(report.target.entity_id, componentId);
      assert.equal(report.activity_version, "1.3.0");
      assert.ok(existsSync(join(launched.workspace_output_path, "generation-manifest.json")));
      assert.ok(existsSync(join(launched.workspace_output_path, "rtl/components/timer_core.sv")));
      assert.ok(existsSync(join(launched.workspace_output_path, "sim/smoke_tb.sv")));
      records.push({ ui_activity_execution: launched, ui_activity_report: report });
      current = await snapshot(); const disk = savedSnapshot(packagePath);
      assert.equal(disk.source_revision_hash, current.source_revision_hash);
      assert.deepEqual(disk.components, current.components); assert.deepEqual(disk.entity_sections, current.entity_sections);
      records.push({ snapshot: current, history: await history(), disk });
      if (approval === "automatic") assert.ok(confirmations.every(label => label === "Approve architecture"), "Automatic owner must require only architecture decisions, with no final save confirmation");
      await conversation.screenshot({ path: join(output, "assistant.png"), fullPage: true });
      await editor.screenshot({ path: join(output, "editor.png"), fullPage: true });
      if (presentation) {
        if (await editor.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await editor.locator("#editor-activity-trigger").click();
        await editor.locator(".utility-heading").getByRole("button", { name: "Options", exact: true }).click();
        await editor.getByRole("menuitem", { name: "Refresh", exact: true }).click();
        await expect(editor.getByText("succeeded", { exact: true })).toBeVisible();
        await editor.getByRole("heading", { name: "Action executions" }).evaluate(element => element.scrollIntoView({ block: "start" }));
      }
      await capture(editor, "10_spec_editor_activity_result.png", "Spec Editor", "The Activity succeeds and records the source revision and generated RTL artifacts.");
      if (presentation) {
        writeFileSync(join(output, "screenshots.json"), JSON.stringify(captures, null, 2));
        writeFileSync(join(output, "screenshots.md"), "# IRQ signal pipeline: UI capture\n\nThis run uses a deterministic model fixture. The UI, services, Spec, Circuit projection, and Activity execution are real.\n\n" + captures.map(item => `- [${item.file}](${item.file}) — **${item.app}:** ${item.caption}`).join("\n") + "\n");
      }
      assert.deepEqual(fixture?.failures || [], [], "The model fixture must not hide malformed results.");
      assert.deepEqual(failures.filter(failure => !failure.expected), [], "Unexpected console, page, process, and network failures must fail the scenario");
    } catch (error) {
      if (evalCase) evaluationStages[evaluationStage] = { ...evaluationStages[evaluationStage],
        ...(evaluationStage === "simulation" ? {} : { status: "failed" }),
        stage_status: "failed", error: error instanceof Error ? error.message : String(error) };
      await Promise.allSettled([conversation.screenshot({ path: join(output, "failed-assistant.png"), fullPage: true }), editor.screenshot({ path: join(output, "failed-editor.png"), fullPage: true })]);
      throw error;
    } finally {
      await context.tracing.stop({ path: join(output, "trace.zip") });
      writeFileSync(join(output, "records.json"), JSON.stringify({ scenario, approval, documentId, records, failures, confirmations }, null, 2));
      if (evalCase) writeFileSync(join(output, "evaluation-stages.json"), JSON.stringify(evaluationStages, null, 2));
    }
  } finally {
    await browser?.close(); stopping = true; await Promise.all([...children].map(stop));
    if (fixture) { writeFileSync(join(output, "model-fixture-failures.json"), JSON.stringify(fixture.failures, null, 2)); writeFileSync(join(output, "model-requests.json"), JSON.stringify(fixture.requests, null, 2)); await fixture.close(); }
    const sessions = join(isolated, "assistant-state/harness-dsh-ui/sessions");
    if (existsSync(sessions)) cpSync(sessions, join(output, "model-sessions"), { recursive: true });
    const flowDatabase = join(isolated, "assistant-state/harness-dsh-ui/event-systems.sqlite3");
    if (existsSync(flowDatabase)) cpSync(flowDatabase, join(output, "flow-ledger.sqlite3"));
    if (existsSync(dirname(packagePath))) cpSync(dirname(packagePath), join(output, "packages"), { recursive: true });
    rmSync(isolated, { recursive: true, force: true });
  }
}
await run();
console.log(`Scenario ${scenario} passed. Artifacts: ${output}`);
