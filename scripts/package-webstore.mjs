import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "./build.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
const staging = await mkdtemp(join(tmpdir(), "forger-chrome-webstore-"));

try {
  await cp(dist, staging, { recursive: true });

  const manifestPath = join(staging, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  delete manifest.key;
  assert(!manifest.name.includes("Dev"), "Web Store manifest name must not include Dev.");
  assert(!/development/i.test(manifest.description), "Web Store description must not mention development.");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const backgroundPath = join(staging, "src", "background.js");
  const background = await readFile(backgroundPath, "utf8");
  const productionBackground = background.replace('const CHANNEL = "dev";', 'const CHANNEL = "production";');
  assert(productionBackground !== background, "Could not switch extension channel to production.");
  await writeFile(backgroundPath, productionBackground);

  const zipName = `${slugify(manifest.name)}-${manifest.version}-webstore.zip`;
  const zipPath = join(root, zipName);
  await rm(zipPath, { force: true });

  const result = spawnSync("zip", ["-r", zipPath, "."], {
    cwd: staging,
    encoding: "utf8"
  });

  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "zip failed.");
  }

  console.log(result.stdout.trim());
  console.log(`Packaged ${manifest.name} ${manifest.version} for Chrome Web Store: ${zipName}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
