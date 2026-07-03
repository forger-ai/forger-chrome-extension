import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "./generate-icons.mjs";
import "./validate.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "src"), { recursive: true });
await mkdir(join(dist, "assets"), { recursive: true });
await cp(join(root, "manifest.json"), join(dist, "manifest.json"));
await cp(join(root, "_locales"), join(dist, "_locales"), { recursive: true });
await cp(join(root, "popup.html"), join(dist, "popup.html"));
await cp(join(root, "src", "background.js"), join(dist, "src", "background.js"));
await cp(join(root, "src", "popup.css"), join(dist, "src", "popup.css"));
await cp(join(root, "src", "popup.js"), join(dist, "src", "popup.js"));
await cp(join(root, "assets"), join(dist, "assets"), { recursive: true });

const manifest = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
console.log(`Built ${manifest.name} ${manifest.version} into dist/.`);
