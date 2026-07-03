# Forger Chrome Extension

Chrome MV3 extension for the Forger browser bridge.

## Dev Identity

- Expected extension ID: `kidpoeebnnmcdiodakpdedmebbfhnaba`
- Channel sent to the native host: `dev`
- Native host name: `com.forger.chrome_extension`

The stable ID comes from the public `key` in `manifest.json`. Do not replace that key unless the native host allowlist and any development setup that references the extension ID are updated at the same time.

## Local Development

```sh
npm test
npm run build
```

Then load the generated `dist/` directory in Chrome:

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Choose Load unpacked.
4. Select this repository's `dist/` directory.

Chrome native messaging also requires a local native host manifest for `com.forger.chrome_extension` that allows extension origin `chrome-extension://kidpoeebnnmcdiodakpdedmebbfhnaba/`.

## Chrome Web Store Package

```sh
npm run package:webstore
```

This creates `forger-browser-bridge-0.1.0-webstore.zip`.

The Web Store package removes the development-only `manifest.key` field and changes the extension channel to `production` in the packaged background script. Desktop must be configured with the Chrome Web Store extension ID through `FORGER_CHROME_EXTENSION_ID` so the native messaging allowlist accepts the published extension.

## Icons

The extension keeps the Forger logo references in `assets/logo-light.png` and `assets/logo-dark.png`.

- `logo-dark.png` is the white logo used for the dark popup and generated Chrome toolbar icons.
- `logo-light.png` is the dark logo reference for light surfaces.

Run `npm run generate:icons` to regenerate `assets/icon-*.png` from `assets/logo-dark.png`.

## Native Message Contract

On connection, the extension sends:

```json
{
  "type": "hello",
  "extensionId": "kidpoeebnnmcdiodakpdedmebbfhnaba",
  "channel": "dev",
  "timestamp": "2026-06-22T00:00:00.000Z"
}
```

It then sends periodic heartbeat messages with the same `extensionId` and `channel`.

The native host sends command messages:

```json
{
  "requestId": "request-1",
  "action": "navigate",
  "sessionId": "optional-session-id",
  "payload": {
    "url": "https://example.com/"
  }
}
```

The extension responds:

```json
{
  "requestId": "request-1",
  "success": true,
  "data": {}
}
```

Failures use:

```json
{
  "requestId": "request-1",
  "success": false,
  "error": "Only http and https URLs are allowed."
}
```

## Actions

- `open_dedicated_tab`: opens a new Chrome window and tab, stores `sessionId -> windowId/tabId`, and returns the resolved session. Payload supports `url`, `focused`, `width`, and `height`.
- `get_current_url`: returns the current URL for a session tab, or the active tab when `sessionId` is omitted.
- `navigate`: navigates a session tab, or the active tab when `sessionId` is omitted. Requires `payload.url`.
- `get_html`: returns `document.documentElement.outerHTML` for the target tab.
- `wait_for_selector`: waits until a selector is attached, visible, hidden, or detached.
- `click`: clicks an element found by `payload.selector` or `payload.x`/`payload.y`.
- `focus`: focuses an element found by `payload.selector` or `payload.x`/`payload.y`.
- `hover`: dispatches mouse hover events on an element found by `payload.selector` or `payload.x`/`payload.y`.
- `input_text`: writes and verifies text on an input, textarea, or contenteditable element. For contenteditable editors it uses browser editor insertion before falling back to direct DOM replacement. Requires `payload.text` plus `payload.selector` or `payload.x`/`payload.y`.
- `submit_form`: submits the form found by `payload.selector`, or the closest parent form of the selected element. Optionally accepts `payload.submitSelector` for a specific submit button inside the form.
- `get_styles`: returns selected computed and inline CSS styles for an element. Optionally accepts `payload.properties`.
- `set_styles`: applies allowed inline CSS properties to an element and returns previous styles so the caller can restore them. Intended for temporary highlighting, not arbitrary page scripting.
- `close_window`: closes the dedicated Chrome window associated with the session and removes stored mappings for that window.
- `close_session`: closes the stored session tab and removes the session mapping.

The extension only accepts `http://` and `https://` URLs. Chrome internal pages and Chrome Web Store URLs are rejected before navigation or script execution.
