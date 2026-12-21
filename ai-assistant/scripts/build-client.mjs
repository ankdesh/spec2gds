import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const circuitPackages = resolve(root, "../circuit-designer/packages");
const output = resolve(root, "bundles/web/lib");
// Remove the browser entry from the pre-migration server output.
rmSync(resolve(root, "lib/client.js"), { force: true });
mkdirSync(output, { recursive: true });

await build({
  entryPoints: [resolve(root, "client/index.js")],
  outfile: resolve(output, "client.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  inject: [resolve(circuitPackages, "layout/src/proposal-preview.ts")],
  alias: { "@spec2gds/circuit-core": resolve(circuitPackages, "core/src/rendering.ts") },
});
copyFileSync(resolve(root, "client/host.js"), resolve(output, "index.js"));
