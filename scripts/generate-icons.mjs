import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceLogo = join(root, "assets", "logo-dark.png");
const sizes = [16, 32, 48, 128];

await access(sourceLogo);

for (const size of sizes) {
  const output = join(root, "assets", `icon-${size}.png`);
  const result = spawnSync("sips", [
    "--resampleHeightWidth",
    String(size),
    String(size),
    sourceLogo,
    "--out",
    output
  ], { encoding: "utf8" });

  if (result.status !== 0) {
    throw new Error(`Could not generate ${output}: ${result.stderr || result.stdout}`);
  }
}

console.log("Generated Chrome extension icons from assets/logo-dark.png.");
