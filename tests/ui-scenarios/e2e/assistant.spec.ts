/** Additional native-shell cases use the real Harness and a scripted model. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test, expect } from "@playwright/test";
import { root, stop } from "./fixtures.js";

for (const mode of ["automatic", "restricted", "shared-web-launch"]) {
  const title = mode === "shared-web-launch"
    ? "opens the Assistant from both editors without sign-in"
    : `native ${mode} saving preserves a large proposal on disk and checks its receipt`;
  test(title, async ({}, info) => {
    test.setTimeout(660_000);
    const output = info.outputPath("native");
    const log = createWriteStream(info.outputPath("native.log"));
    const scenarioArgs = mode === "shared-web-launch" ? [] : ["--large-proposal", "--assistant-presentation-checks"];
    const child = spawn(process.execPath, ["--import", "tsx", "runner/run_scenario.ts", "--scenario", mode,
      ...scenarioArgs, "--output", output], {
      cwd: `${root}/tests/ui-scenarios`, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.pipe(log, { end: false }); child.stderr?.pipe(log, { end: false });
    const timeout = setTimeout(() => void stop(child), 600_000);
    try {
      const [code, signal] = await once(child, "exit");
      expect(signal, "Native flow was interrupted").toBeNull();
      expect(code, `See native.log and the saved source evidence in ${output}`).toBe(0);
    } finally { clearTimeout(timeout); await stop(child); log.end(); }
  });
}

test("@editing-fixes previews, approves, and expands a stored Circuit proposal", async ({ page }) => {
  const assistant = join(root, "ai-assistant");
  const requireAssistant = createRequire(join(assistant, "package.json"));
  const scripts = new Map([
    ["/react.js", join(dirname(requireAssistant.resolve("react/package.json")), "umd/react.development.js")],
    ["/react-dom.js", join(dirname(requireAssistant.resolve("react-dom/package.json")), "umd/react-dom.development.js")],
    ["/client.js", join(assistant, "bundles/web/lib/client.js")],
  ]);
  const { base_document, candidate, diff } = JSON.parse(
    readFileSync(new URL("./fixtures/add64-circuit-preview.json", import.meta.url), "utf8"),
  );
  const review = {
    domain: "circuit", state: "ready", version: 1, serviceResult: {}, proposalId: "adder", sessionId: "fixture",
    artifact: { title: "Add 64-bit wrapper" },
    presentation: { previewAvailable: true, groups: [] },
    preview: { base_document, snapshot: { document: candidate }, diff },
  };
  await page.route("http://assistant.test/**", async route => {
    const pathname = new URL(route.request().url()).pathname;
    const script = scripts.get(pathname);
    if (script) return route.fulfill({ path: script, contentType: "text/javascript" });
    if (pathname === "/spec2gds-api/bindings/fixture/reviews/adder") return route.fulfill({ json: { review } });
    if (pathname === "/spec2gds-api/reviews/adder/actions") {
      expect(route.request().postDataJSON()).toEqual({ action: "send" });
      review.state = "sent";
      review.version += 1;
      review.serviceResult = { stage_on_delivery: true };
      return route.fulfill({ json: { review } });
    }
    if (pathname === "/spec2gds-api/workspaces") return route.fulfill({ json: { workspaces: [] } });
    if (pathname !== "/") return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <div id="review" style="width:520px"></div>
      <script src="/react.js"></script><script src="/react-dom.js"></script>
      <script>
      window.__ModuleLoader__ = { load(definition) {
        definition.factory(() => React).apply({
          uiSession: { registerNewSessionHandler() {} },
          uiConversation: { events: { register() {} } },
          slots: {
            inject(name, register) { if (name === "conversation.chat.turnTail") register(); },
            register(_options, Component) {
              ReactDOM.createRoot(document.querySelector("#review")).render(React.createElement(Component, {
                matched: { reviewReference: { proposalId: "adder", sessionId: "fixture" } }
              }));
            }
          }
        });
      } };
      </script><script src="/client.js"></script>` });
  });

  await page.goto("http://assistant.test/");
  const comparison = page.getByRole("region", { name: "Circuit schematic comparison" });
  const showChanges = async () => {
    await expect(page.getByRole("heading", { name: "Add 64-bit wrapper" })).toBeVisible();
    await expect(comparison).toHaveCount(0);
    await page.getByText("Show changes", { exact: true }).click();
  };
  await showChanges();
  await page.getByRole("button", { name: "Send to Circuit Designer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to Circuit Designer" })).toBeVisible();
  const after = comparison.locator(":scope > .s2g-diff").getByRole("img", { name: "After Circuit schematic" });
  await expect(comparison.getByText("No circuit elements")).toBeVisible();
  await expect.poll(() => after.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(await comparison.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(520);

  const topology = await after.evaluate(async (img: HTMLImageElement) => {
    const svg = new DOMParser().parseFromString(await (await fetch(img.src)).text(), "image/svg+xml");
    const select = (selector: string, attribute: string) =>
      [...new Set([...svg.querySelectorAll(selector)].map(element => element.getAttribute(attribute)))];
    return {
      frame: svg.querySelectorAll("[data-design-frame]").length,
      instances: select('[data-circuit-change="added"] [data-instance-id]', "data-instance-id"),
      boundaries: svg.querySelectorAll("[data-boundary-id]").length,
      nets: select('[data-circuit-change="added"] [data-net-id]', "data-net-id"),
    };
  });
  expect(topology.frame).toBe(1);
  expect(topology.instances).toEqual(["inst_u_low", "inst_u_high"]);
  expect(topology.boundaries).toBe(5);
  expect(topology.nets).toHaveLength(9);

  const expand = comparison.getByRole("button", { name: "Expand schematic" });
  await expand.focus();
  await expand.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Expanded Circuit schematic" });
  await expect(dialog.getByRole("img", { name: "After Circuit schematic" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(expand).toBeFocused();

  await page.reload();
  await showChanges();
  await expect(after).toBeVisible();

  review.preview.base_document = candidate;
  await page.reload();
  await showChanges();
  await expect(comparison.locator(":scope > .s2g-diff").getByRole("img")).toHaveCount(2);

  review.preview.base_document = undefined;
  await page.reload();
  await showChanges();
  await expect(comparison.getByText("Schematic unavailable")).toBeVisible();
  await expect(after).toBeVisible();
});
