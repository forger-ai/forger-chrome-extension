const CHANNEL = "dev";
const NATIVE_HOST = "com.forger.chrome_extension";
const SESSION_KEY = "forgerChromeExtensionSessions";
const HEARTBEAT_INTERVAL_MS = 25_000;
const RECONNECT_DELAY_MS = 2_000;
const TAB_LOAD_TIMEOUT_MS = 20_000;
const MANAGED_TAB_BANNER_ID = "forger-managed-tab-banner";
const MANAGED_TAB_BANNER_HEIGHT_PX = 30;
const MANAGED_TAB_BANNER_FALLBACK_TEXT = "This window is being controlled by Forger.";
const MANAGED_TAB_BANNER_RETRY_DELAYS_MS = [250, 1_000, 2_500];

let nativePort = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let storageArea = null;
let localSessionCache = {};
let lastConnectionAttemptAt = null;
let lastConnectedAt = null;
let lastDisconnectReason = null;

connectNativeHost();

chrome.runtime.onStartup?.addListener(connectNativeHost);
chrome.runtime.onInstalled?.addListener(connectNativeHost);
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete") {
    void injectBannerForManagedTab(tabId, tab);
  }
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void injectBannerForManagedTab(tabId);
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "forger_status") {
    sendResponse(buildExtensionStatus());
    return false;
  }

  if (message?.type === "forger_reconnect") {
    reconnectNow();
    sendResponse(buildExtensionStatus());
    return false;
  }

  return false;
});

function connectNativeHost() {
  if (nativePort) {
    return;
  }

  lastConnectionAttemptAt = new Date().toISOString();
  try {
    nativePort = chrome.runtime.connectNative(NATIVE_HOST);
  } catch (error) {
    lastDisconnectReason = normalizeError(error).message;
    scheduleReconnect();
    return;
  }

  nativePort.onMessage.addListener((message) => {
    void handleNativeMessage(message);
  });
  nativePort.onDisconnect.addListener(() => {
    lastDisconnectReason = chrome.runtime.lastError?.message || "Native host disconnected.";
    nativePort = null;
    stopHeartbeat();
    scheduleReconnect();
  });

  postNative({
    type: "hello",
    extensionId: chrome.runtime.id,
    channel: CHANNEL,
    timestamp: new Date().toISOString()
  });
  lastConnectedAt = new Date().toISOString();
  lastDisconnectReason = null;
  startHeartbeat();
}

function reconnectNow() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch (_error) {
      nativePort = null;
    }
  }
  nativePort = null;
  stopHeartbeat();
  connectNativeHost();
}

function buildExtensionStatus() {
  return {
    connected: Boolean(nativePort),
    channel: CHANNEL,
    extensionId: chrome.runtime.id,
    nativeHost: NATIVE_HOST,
    lastConnectionAttemptAt,
    lastConnectedAt,
    lastDisconnectReason,
    nextRetryScheduled: Boolean(reconnectTimer)
  };
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNativeHost();
  }, RECONNECT_DELAY_MS);
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    postNative({
      type: "heartbeat",
      extensionId: chrome.runtime.id,
      channel: CHANNEL,
      timestamp: new Date().toISOString()
    });
  }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function postNative(message) {
  if (!nativePort) {
    return;
  }

  try {
    nativePort.postMessage(message);
  } catch (_error) {
    nativePort = null;
    stopHeartbeat();
    scheduleReconnect();
  }
}

async function handleNativeMessage(message) {
  const requestId = message?.requestId;

  if (!requestId) {
    postNative({
      requestId: null,
      success: false,
      error: "Missing requestId."
    });
    return;
  }

  try {
    const data = await executeCommand(message);
    postNative({ requestId, success: true, data });
  } catch (error) {
    postNative({
      requestId,
      success: false,
      error: normalizeError(error)
    });
  }
}

async function executeCommand(command) {
  const action = command?.action;
  const payload = command?.payload ?? {};

  switch (action) {
    case "open_dedicated_tab":
      return openDedicatedTab(command.sessionId, payload);
    case "get_current_url":
      return getCurrentUrl(command.sessionId);
    case "navigate":
      return navigate(command.sessionId, payload);
    case "get_html":
      return getHtml(command.sessionId, payload);
    case "wait_for_selector":
      return waitForSelector(command.sessionId, payload);
    case "click":
      return runDomAction(command.sessionId, "click", payload);
    case "focus":
      return runDomAction(command.sessionId, "focus", payload);
    case "hover":
      return runDomAction(command.sessionId, "hover", payload);
    case "input_text":
      return runDomAction(command.sessionId, "input_text", payload);
    case "submit_form":
      return runDomAction(command.sessionId, "submit_form", payload);
    case "get_styles":
      return runDomAction(command.sessionId, "get_styles", payload);
    case "set_styles":
      return runDomAction(command.sessionId, "set_styles", payload);
    case "close_window":
      return closeWindow(command.sessionId);
    case "close_session":
      return closeSession(command.sessionId);
    default:
      throw new Error(`Unsupported action: ${String(action)}`);
  }
}

async function openDedicatedTab(sessionId, payload) {
  const url = payload.url ? normalizeHttpUrl(payload.url) : "https://www.google.com/";
  const windowOptions = stripUndefined({
    url,
    focused: payload.focused !== false,
    type: "normal",
    width: numberOrUndefined(payload.width),
    height: numberOrUndefined(payload.height)
  });
  const createdWindow = await chromeCall((callback) => chrome.windows.create(windowOptions, callback));
  const tab = createdWindow.tabs?.[0];

  if (!createdWindow.id || !tab?.id) {
    throw new Error("Chrome did not return a dedicated tab.");
  }

  const resolvedSessionId = sessionId || createSessionId();
  await saveSession(resolvedSessionId, {
    windowId: createdWindow.id,
    tabId: tab.id
  });

  await waitForTabComplete(tab.id);
  await injectManagedTabBanner(tab.id);
  queueManagedTabBannerReinjection(tab.id);

  return {
    sessionId: resolvedSessionId,
    windowId: createdWindow.id,
    tabId: tab.id,
    url
  };
}

async function getCurrentUrl(sessionId) {
  const tab = sessionId ? await getSessionTab(sessionId) : await getActiveTab();

  return {
    sessionId: sessionId || null,
    windowId: tab.windowId,
    tabId: tab.id,
    url: tab.url || null,
    title: tab.title || null
  };
}

async function navigate(sessionId, payload) {
  const url = normalizeHttpUrl(payload.url);
  const tab = sessionId ? await getSessionTab(sessionId) : await getActiveTab();
  await chromeCall((callback) => chrome.tabs.update(tab.id, { url, active: payload.active !== false }, callback));
  await waitForTabComplete(tab.id);
  const updatedTab = await getTab(tab.id);
  await injectManagedTabBanner(updatedTab.id);
  queueManagedTabBannerReinjection(updatedTab.id);

  return {
    sessionId: sessionId || null,
    windowId: updatedTab.windowId,
    tabId: updatedTab.id,
    url: updatedTab.url || url
  };
}

async function getHtml(sessionId, payload) {
  const tab = sessionId ? await getSessionTab(sessionId) : await getActiveTab();
  validateScriptableTab(tab);
  await injectManagedTabBanner(tab.id);
  const [result] = await chromeCall((callback) => chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (selector) => {
      if (typeof selector === "string" && selector.trim()) {
        const element = document.querySelector(selector);
        if (!element) {
          throw new Error(`No element found for selector: ${selector}`);
        }
        return element.outerHTML;
      }
      return document.documentElement.outerHTML;
    },
    args: [payload.selector]
  }, callback));

  return {
    sessionId: sessionId || null,
    windowId: tab.windowId,
    tabId: tab.id,
    html: result?.result ?? ""
  };
}

async function waitForSelector(sessionId, payload) {
  const tab = sessionId ? await getSessionTab(sessionId) : await getActiveTab();
  validateScriptableTab(tab);
  await injectManagedTabBanner(tab.id);

  const [result] = await chromeCall((callback) => chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: waitForDomSelector,
    args: [payload]
  }, callback));

  return {
    sessionId: sessionId || null,
    windowId: tab.windowId,
    tabId: tab.id,
    url: tab.url || null,
    title: tab.title || null,
    ...(result?.result ?? {})
  };
}

async function runDomAction(sessionId, action, payload) {
  const tab = sessionId ? await getSessionTab(sessionId) : await getActiveTab();
  validateScriptableTab(tab);
  await injectManagedTabBanner(tab.id);

  const [result] = await chromeCall((callback) => chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: performDomAction,
    args: [action, payload]
  }, callback));

  return {
    sessionId: sessionId || null,
    windowId: tab.windowId,
    tabId: tab.id,
    result: result?.result ?? null
  };
}

async function injectManagedTabBanner(tabId) {
  const tab = await getTab(tabId);
  validateScriptableTab(tab);
  await chromeCall((callback) => chrome.scripting.executeScript({
    target: { tabId },
    func: ensureManagedTabBanner,
    args: [MANAGED_TAB_BANNER_ID, getManagedTabBannerText()]
  }, callback));
}

function queueManagedTabBannerReinjection(tabId) {
  for (const delayMs of MANAGED_TAB_BANNER_RETRY_DELAYS_MS) {
    setTimeout(() => {
      void injectBannerForManagedTab(tabId);
    }, delayMs);
  }
}

async function injectBannerForManagedTab(tabId, knownTab) {
  try {
    const sessions = await loadSessions();
    const isManaged = Object.values(sessions).some((session) => session?.tabId === tabId);
    if (!isManaged) {
      return;
    }
    const tab = knownTab?.id ? knownTab : await getTab(tabId);
    validateScriptableTab(tab);
    await chromeCall((callback) => chrome.scripting.executeScript({
      target: { tabId },
      func: ensureManagedTabBanner,
      args: [MANAGED_TAB_BANNER_ID, getManagedTabBannerText()]
    }, callback));
  } catch (_error) {
    // Some pages and transient tab states cannot be scripted. The next command/navigation retries.
  }
}

async function closeSession(sessionId) {
  if (!sessionId) {
    throw new Error("close_session requires sessionId.");
  }

  const sessions = await loadSessions();
  const session = sessions[sessionId];

  if (!session) {
    return { sessionId, closed: false };
  }

  try {
    await getTab(session.tabId);
    await chromeCall((callback) => chrome.tabs.remove(session.tabId, callback));
  } catch (_error) {
    // The browser may already have closed the tab. Removing stale session state is still valid.
  }

  delete sessions[sessionId];
  await persistSessions(sessions);

  return { sessionId, closed: true };
}

async function closeWindow(sessionId) {
  if (!sessionId) {
    throw new Error("close_window requires sessionId.");
  }

  const sessions = await loadSessions();
  const session = sessions[sessionId];

  if (!session) {
    return { sessionId, closed: false };
  }

  try {
    await chromeCall((callback) => chrome.windows.remove(session.windowId, callback));
  } catch (_error) {
    // The window may already be gone. Removing stale session state is still valid.
  }

  for (const [storedSessionId, storedSession] of Object.entries(sessions)) {
    if (storedSession?.windowId === session.windowId) {
      delete sessions[storedSessionId];
    }
  }
  await persistSessions(sessions);

  return { sessionId, windowId: session.windowId, closed: true };
}

async function getSessionTab(sessionId) {
  if (!sessionId) {
    throw new Error("Missing sessionId.");
  }

  const sessions = await loadSessions();
  const session = sessions[sessionId];

  if (!session) {
    throw new Error(`Unknown sessionId: ${sessionId}`);
  }

  const tab = await getTab(session.tabId);

  if (tab.windowId !== session.windowId) {
    delete sessions[sessionId];
    await persistSessions(sessions);
    throw new Error(`Session ${sessionId} points to a stale tab.`);
  }

  return tab;
}

async function saveSession(sessionId, session) {
  const sessions = await loadSessions();
  sessions[sessionId] = session;
  await persistSessions(sessions);
}

async function loadSessions() {
  const area = await getStorageArea();
  const result = await storageGet(area, SESSION_KEY);
  localSessionCache = result?.[SESSION_KEY] ?? localSessionCache ?? {};
  return { ...localSessionCache };
}

async function persistSessions(sessions) {
  localSessionCache = { ...sessions };
  const area = await getStorageArea();
  await storageSet(area, { [SESSION_KEY]: localSessionCache });
}

async function getStorageArea() {
  if (storageArea) {
    return storageArea;
  }

  storageArea = chrome.storage.session ?? chrome.storage.local;
  return storageArea;
}

async function getActiveTab() {
  const [tab] = await chromeCall((callback) => chrome.tabs.query({ active: true, currentWindow: true }, callback));

  if (!tab?.id) {
    throw new Error("No active tab is available.");
  }

  return tab;
}

async function getTab(tabId) {
  return chromeCall((callback) => chrome.tabs.get(tabId, callback));
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timeout = setTimeout(() => finish(new Error("Timed out waiting for tab to load.")), TAB_LOAD_TIMEOUT_MS);

    function finish(error) {
      if (done) {
        return;
      }

      done = true;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(listener);
      error ? reject(error) : resolve();
    }

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        finish();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
    getTab(tabId)
      .then((tab) => {
        if (tab.status === "complete") {
          finish();
        }
      })
      .catch(finish);
  });
}

function normalizeHttpUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("URL must be a non-empty string.");
  }

  let url;
  try {
    url = new URL(value);
  } catch (_error) {
    throw new Error("URL is invalid.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Only http and https URLs are allowed.");
  }

  if (isRestrictedUrl(url.href)) {
    throw new Error("Restricted Chrome URLs are not allowed.");
  }

  return url.href;
}

function validateScriptableTab(tab) {
  if (!tab?.id) {
    throw new Error("Tab is unavailable.");
  }

  if (!tab.url) {
    throw new Error("Tab URL is unavailable.");
  }

  normalizeHttpUrl(tab.url);
}

function isRestrictedUrl(url) {
  const parsed = new URL(url);
  return (
    parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore")
  ) || parsed.hostname === "chromewebstore.google.com";
}

function createSessionId() {
  return `session_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function numberOrUndefined(value) {
  return Number.isFinite(value) ? value : undefined;
}

function stripUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entryValue]) => entryValue !== undefined));
}

function chromeCall(call) {
  return new Promise((resolve, reject) => {
    call((result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }

      resolve(result);
    });
  });
}

function storageGet(area, key) {
  return new Promise((resolve, reject) => {
    area.get(key, (result) => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve(result);
    });
  });
}

function storageSet(area, value) {
  return new Promise((resolve, reject) => {
    area.set(value, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

function normalizeError(error) {
  if (error && typeof error === "object") {
    return {
      code: typeof error.code === "string" ? error.code : "chrome_extension_action_failed",
      message: typeof error.message === "string" ? error.message : String(error)
    };
  }

  if (error instanceof Error) {
    return {
      code: typeof error.code === "string" ? error.code : "chrome_extension_action_failed",
      message: error.message
    };
  }

  return {
    code: "chrome_extension_action_failed",
    message: String(error)
  };
}

function getManagedTabBannerText() {
  return chrome.i18n?.getMessage?.("managedTabBannerText") || MANAGED_TAB_BANNER_FALLBACK_TEXT;
}

async function waitForDomSelector(payload) {
  const selector = typeof payload?.selector === "string" ? payload.selector.trim() : "";
  const state = typeof payload?.state === "string" && ["attached", "visible", "hidden", "detached"].includes(payload.state)
    ? payload.state
    : "visible";
  const timeoutMs = Number.isFinite(payload?.timeoutMs)
    ? Math.max(1, Math.min(60000, Math.floor(payload.timeoutMs)))
    : 10000;

  if (!selector) {
    throw codedError("chrome_extension_wait_invalid_selector", "wait_for_selector requires payload.selector.");
  }

  const startedAt = Date.now();
  const firstMatch = evaluateSelectorState(selector, state);
  if (firstMatch.matched) {
    return {
      matched: true,
      state,
      selector,
      elapsedMs: Date.now() - startedAt,
      target: firstMatch.target
    };
  }

  return await new Promise((resolve, reject) => {
    let done = false;
    let observer = null;
    const timeout = setTimeout(() => finish(evaluateSelectorState(selector, state)), timeoutMs);
    const interval = setInterval(check, 100);

    function cleanup() {
      clearTimeout(timeout);
      clearInterval(interval);
      observer?.disconnect();
    }

    function finish(result) {
      if (done) {
        return;
      }
      done = true;
      cleanup();
      if (result.matched) {
        resolve({
          matched: true,
          state,
          selector,
          elapsedMs: Date.now() - startedAt,
          target: result.target
        });
        return;
      }
      reject(codedError(
        "chrome_extension_wait_timeout",
        `Timed out waiting for selector "${selector}" to become ${state}.`
      ));
    }

    function check() {
      const result = evaluateSelectorState(selector, state);
      if (result.matched) {
        finish(result);
      }
    }

    try {
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true,
        characterData: true
      });
    } catch (_error) {
      // Interval polling still covers documents where observers cannot attach.
    }
    check();
  });
}

function evaluateSelectorState(selector, state) {
  const element = document.querySelector(selector);
  if (state === "detached") {
    return { matched: !element, target: null };
  }
  if (!element) {
    return { matched: false, target: null };
  }
  const target = describeDomTarget({
    element,
    ...elementCenter(element)
  });
  if (state === "attached") {
    return { matched: true, target };
  }
  const visible = isElementVisible(element);
  if (state === "visible") {
    return { matched: visible, target: { ...target, visible } };
  }
  if (state === "hidden") {
    return { matched: !visible, target: { ...target, visible } };
  }
  return { matched: false, target };
}

function isElementVisible(element) {
  const style = window.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== "none"
    && style.visibility !== "hidden"
    && style.visibility !== "collapse"
    && rect.width > 0
    && rect.height > 0;
}

function elementCenter(element) {
  const rect = element.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2
  };
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function performDomAction(action, payload) {
  const target = findDomTarget(payload);

  if (action === "focus") {
    resolveEditableTarget(target.element).focus();
    return describeDomTarget(target);
  }

  if (action === "hover") {
    dispatchMouseEvent(target.element, "mouseover", target);
    dispatchMouseEvent(target.element, "mouseenter", target);
    dispatchMouseEvent(target.element, "mousemove", target);
    return describeDomTarget(target);
  }

  if (action === "click") {
    resolveEditableTarget(target.element).focus?.();
    target.element.click();
    return describeDomTarget(target);
  }

  if (action === "input_text") {
    if (typeof payload?.text !== "string") {
      throw new Error("input_text requires payload.text.");
    }

    const editable = resolveEditableTarget(target.element);
    editable.focus();
    setElementText(editable, payload.text);
    await waitForDomUpdate();

    if (!getElementText(editable).includes(payload.text)) {
      throw new Error("Text input did not update the target element.");
    }

    return {
      ...describeDomTarget(target),
      textLength: payload.text.length,
      writtenText: getElementText(editable).slice(0, 500)
    };
  }

  if (action === "submit_form") {
    const form = target.element instanceof HTMLFormElement ? target.element : target.element.closest?.("form");
    if (!form) {
      throw new Error("No parent form found for target element.");
    }
    const submitter = findFormSubmitter(form, payload);
    if (submitter && !submitter.disabled) {
      submitter.click();
    } else if (typeof form.requestSubmit === "function") {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }
    return {
      ...describeDomTarget({ ...target, element: form }),
      submitted: true,
      submitterDisabled: submitter?.disabled ?? null
    };
  }

  if (action === "get_styles") {
    return {
      ...describeDomTarget(target),
      styles: readElementStyles(target.element, payload?.properties)
    };
  }

  if (action === "set_styles") {
    const styles = sanitizeStyles(payload?.styles);
    const previousStyles = readElementStyles(target.element, Object.keys(styles));
    for (const [property, value] of Object.entries(styles)) {
      target.element.style.setProperty(property, value);
    }
    return {
      ...describeDomTarget(target),
      previousStyles,
      styles: readElementStyles(target.element, Object.keys(styles))
    };
  }

  throw new Error(`Unsupported DOM action: ${String(action)}`);
}

function findDomTarget(payload) {
  if (typeof payload?.selector === "string" && payload.selector.trim()) {
    const element = document.querySelector(payload.selector);

    if (!element) {
      throw new Error(`No element found for selector: ${payload.selector}`);
    }

    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = element.getBoundingClientRect();

    return {
      element,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };
  }

  if (Number.isFinite(payload?.x) && Number.isFinite(payload?.y)) {
    const element = document.elementFromPoint(payload.x, payload.y);

    if (!element) {
      throw new Error(`No element found at coordinates: ${payload.x}, ${payload.y}`);
    }

    return {
      element,
      x: payload.x,
      y: payload.y
    };
  }

  throw new Error("DOM actions require payload.selector or payload.x/payload.y.");
}

function dispatchMouseEvent(element, type, target) {
  element.dispatchEvent(new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: target.x,
    clientY: target.y,
    view: window
  }));
}

function resolveEditableTarget(element) {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element.isContentEditable) {
    return element;
  }

  const editableParent = element.closest?.("input, textarea, [contenteditable='true'], [contenteditable='plaintext-only']");
  return editableParent || element;
}

function setElementText(element, text) {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    setNativeInputValue(element, text);
    dispatchTextInputEvents(element, text);
    return true;
  }

  if (element.isContentEditable) {
    replaceContentEditableText(element, text);
    dispatchTextInputEvents(element, text);
    return true;
  }

  throw new Error("Target element does not accept text input.");
}

function setNativeInputValue(element, text) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

  if (descriptor?.set) {
    descriptor.set.call(element, text);
    return;
  }

  element.value = text;
}

function replaceContentEditableText(element, text) {
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);

  let inserted = false;
  try {
    inserted = document.execCommand?.("insertText", false, text) === true;
  } catch (_error) {
    inserted = false;
  }

  if (inserted && getElementText(element).includes(text)) {
    return;
  }

  element.replaceChildren();
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  element.appendChild(paragraph);
}

function dispatchTextInputEvents(element, text) {
  try {
    element.dispatchEvent(new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data: text,
      inputType: "insertText"
    }));
  } catch (_error) {
    // Older pages can reject constructed InputEvent options. The regular input event below is still useful.
  }

  try {
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      data: text,
      inputType: "insertText"
    }));
  } catch (_error) {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function getElementText(element) {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return element.value;
  }

  return element.textContent || "";
}

function waitForDomUpdate() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function ensureManagedTabBanner(bannerId, message) {
  if (!document.documentElement) {
    return { inserted: false };
  }

  const existing = document.getElementById(bannerId);
  if (existing) {
    const existingText = existing.shadowRoot?.querySelector("[data-forger-managed-tab-banner-text]");
    if (existingText) {
      existingText.textContent = message;
    }
    reserveManagedTabBannerSpace(bannerId);
    installManagedTabBannerGuard(bannerId, existing);
    return { inserted: false, updated: true };
  }

  const host = document.createElement("div");
  host.id = bannerId;
  Object.assign(host.style, {
    position: "fixed",
    top: "0",
    left: "0",
    right: "0",
    width: "100%",
    height: `${MANAGED_TAB_BANNER_HEIGHT_PX}px`,
    boxSizing: "border-box",
    zIndex: "2147483647",
    pointerEvents: "none",
    contain: "layout style paint"
  });
  const shadow = host.attachShadow({ mode: "open" });
  const banner = document.createElement("div");
  banner.textContent = message;
  banner.setAttribute("data-forger-managed-tab-banner-text", "true");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  banner.setAttribute("style", [
    "all: initial",
    "box-sizing: border-box",
    `height: ${MANAGED_TAB_BANNER_HEIGHT_PX}px`,
    "width: 100%",
    "padding: 6px 12px",
    "display: flex",
    "align-items: center",
    "justify-content: center",
    "background: #1b232b",
    "color: #ffffff",
    "border-bottom: 1px solid rgba(221, 120, 43, 0.72)",
    "box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18)",
    "font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    "font-size: 12px",
    "font-weight: 600",
    "line-height: 16px",
    "letter-spacing: 0",
    "text-align: center",
    "white-space: nowrap",
    "overflow: hidden",
    "text-overflow: ellipsis"
  ].join(";"));
  shadow.appendChild(banner);
  document.documentElement.appendChild(host);
  reserveManagedTabBannerSpace(bannerId);
  installManagedTabBannerGuard(bannerId, host);
  return { inserted: true };
}

function installManagedTabBannerGuard(bannerId, host) {
  const stateKey = "__forgerManagedTabBannerState";
  const previousState = window[stateKey];
  previousState?.observer?.disconnect?.();

  const ensureAttached = () => {
    if (!document.documentElement) {
      return;
    }
    const current = document.getElementById(bannerId);
    if (!current) {
      document.documentElement.appendChild(host);
      return;
    }
    if (current.parentElement !== document.documentElement) {
      document.documentElement.appendChild(current);
    }
    reserveManagedTabBannerSpace(bannerId);
  };

  const observer = new MutationObserver(ensureAttached);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window[stateKey] = { observer };
  ensureAttached();
}

function reserveManagedTabBannerSpace(bannerId) {
  if (!document.body) {
    return;
  }

  const stateKey = "__forgerManagedTabBannerBodyOffset";
  const currentBody = document.body;
  const state = window[stateKey];
  if (!state || state.body !== currentBody) {
    window[stateKey] = {
      body: currentBody,
      originalPaddingTop: currentBody.style.paddingTop || "",
      originalScrollPaddingTop: document.documentElement.style.scrollPaddingTop || ""
    };
  }

  const activeState = window[stateKey];
  currentBody.style.paddingTop = `calc(${activeState.originalPaddingTop || "0px"} + ${MANAGED_TAB_BANNER_HEIGHT_PX}px)`;
  document.documentElement.style.scrollPaddingTop = `calc(${activeState.originalScrollPaddingTop || "0px"} + ${MANAGED_TAB_BANNER_HEIGHT_PX}px)`;
}

function findFormSubmitter(form, payload) {
  if (typeof payload?.submitSelector === "string" && payload.submitSelector.trim()) {
    const selected = form.querySelector(payload.submitSelector);
    if (selected instanceof HTMLButtonElement || selected instanceof HTMLInputElement) {
      return selected;
    }
    throw new Error(`No submit button found for selector: ${payload.submitSelector}`);
  }

  return form.querySelector("button[type='submit'], input[type='submit'], button:not([type]), [role='button'][type='submit']");
}

const ALLOWED_STYLE_PROPERTIES = new Set([
  "background-color",
  "border",
  "border-color",
  "border-radius",
  "box-shadow",
  "color",
  "filter",
  "font-weight",
  "opacity",
  "outline",
  "outline-color",
  "outline-offset",
  "outline-style",
  "outline-width",
  "text-decoration",
  "transform",
  "transition",
  "z-index"
]);

const READABLE_STYLE_PROPERTIES = new Set([
  ...ALLOWED_STYLE_PROPERTIES,
  "cursor",
  "display",
  "height",
  "left",
  "margin",
  "padding",
  "pointer-events",
  "position",
  "top",
  "visibility",
  "width"
]);

function sanitizeStyles(styles) {
  if (!styles || typeof styles !== "object" || Array.isArray(styles)) {
    throw new Error("set_styles requires a styles object.");
  }

  const entries = Object.entries(styles).map(([property, value]) => {
    const normalizedProperty = normalizeStyleProperty(property);
    if (!ALLOWED_STYLE_PROPERTIES.has(normalizedProperty)) {
      throw new Error(`CSS property is not allowed: ${property}`);
    }
    if (typeof value !== "string" || value.length > 300 || /[<>{}]/.test(value)) {
      throw new Error(`CSS value is not allowed for property: ${property}`);
    }
    return [normalizedProperty, value.trim()];
  });

  if (entries.length === 0) {
    throw new Error("set_styles requires at least one style property.");
  }

  return Object.fromEntries(entries);
}

function readElementStyles(element, properties) {
  const computed = window.getComputedStyle(element);
  const requestedProperties = Array.isArray(properties) && properties.length > 0
    ? properties.map(normalizeStyleProperty).filter((property) => READABLE_STYLE_PROPERTIES.has(property))
    : [
        "background-color",
        "border",
        "box-shadow",
        "color",
        "display",
        "opacity",
        "outline",
        "visibility",
        "z-index"
      ];

  return Object.fromEntries(requestedProperties.map((property) => [
    property,
    {
      inline: element.style.getPropertyValue(property) || null,
      computed: computed.getPropertyValue(property) || null
    }
  ]));
}

function normalizeStyleProperty(property) {
  return String(property).trim().replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`).toLowerCase();
}

function describeDomTarget(target) {
  const rect = target.element.getBoundingClientRect();

  return {
    tagName: target.element.tagName.toLowerCase(),
    id: target.element.id || null,
    className: typeof target.element.className === "string" ? target.element.className || null : null,
    text: target.element.textContent?.trim().slice(0, 200) || null,
    visible: isElementVisible(target.element),
    disabled: "disabled" in target.element ? target.element.disabled === true : false,
    rect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height
    }
  };
}
