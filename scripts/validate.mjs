import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_EXTENSION_ID = "kidpoeebnnmcdiodakpdedmebbfhnaba";
const REQUIRED_PERMISSIONS = new Set([
  "tabs",
  "windows",
  "scripting",
  "storage",
  "nativeMessaging"
]);
const REQUIRED_HOST_PERMISSIONS = new Set([
  "http://*/*",
  "https://*/*"
]);

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifestPath = join(root, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

assert(manifest.manifest_version === 3, "manifest_version must be 3.");
assert(manifest.background?.service_worker === "src/background.js", "background service worker path is wrong.");
assert(manifest.background?.type === "module", "background service worker must be a module.");
assert(manifest.action?.default_popup === "popup.html", "action default popup is required.");
assert(manifest.default_locale === "en", "default_locale must be en.");
assert(typeof manifest.key === "string" && manifest.key.length > 0, "manifest key is required for a stable dev ID.");

for (const permission of REQUIRED_PERMISSIONS) {
  assert(manifest.permissions?.includes(permission), `Missing permission: ${permission}`);
}

for (const permission of REQUIRED_HOST_PERMISSIONS) {
  assert(manifest.host_permissions?.includes(permission), `Missing host permission: ${permission}`);
}

const actualExtensionId = extensionIdFromManifestKey(manifest.key);
assert(
  actualExtensionId === EXPECTED_EXTENSION_ID,
  `Stable extension ID changed. Expected ${EXPECTED_EXTENSION_ID}, got ${actualExtensionId}.`
);

const background = await readFile(join(root, manifest.background.service_worker), "utf8");
for (const expected of [
  "com.forger.chrome_extension",
  "chrome.runtime.connectNative",
  "open_dedicated_tab",
  "get_current_url",
  "navigate",
  "get_html",
  "wait_for_selector",
  "input_text",
  "submit_form",
  "get_styles",
  "set_styles",
  "close_window",
  "managedTabBannerText",
  "chrome.i18n",
  "ensureManagedTabBanner",
  "execCommand",
  "Text input did not update the target element.",
  "close_session"
]) {
  assert(background.includes(expected), `Background script is missing ${expected}.`);
}

for (const expectedFile of [
  "assets/logo-dark.png",
  "assets/logo-light.png",
  "_locales/en/messages.json",
  "_locales/es/messages.json",
  "popup.html",
  "src/popup.css",
  "src/popup.js",
  "assets/icon-16.png",
  "assets/icon-32.png",
  "assets/icon-48.png",
  "assets/icon-128.png"
]) {
  await access(join(root, expectedFile));
}

console.log(`Validation passed. Stable extension ID: ${EXPECTED_EXTENSION_ID}`);

function extensionIdFromManifestKey(key) {
  const der = Buffer.from(key, "base64");
  const digest = createHash("sha256").update(der).digest().subarray(0, 16);
  const alphabet = "abcdefghijklmnop";
  let id = "";

  for (const byte of digest) {
    id += alphabet[byte >> 4] + alphabet[byte & 0xf];
  }

  return id;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
