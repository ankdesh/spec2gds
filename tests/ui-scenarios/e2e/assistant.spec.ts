/** Additional native-shell cases use the real Harness and a scripted model. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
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
