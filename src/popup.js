const statusPill = document.getElementById("statusPill");
const statusLabel = document.getElementById("statusLabel");
const versionValue = document.getElementById("versionValue");
const lastEventValue = document.getElementById("lastEventValue");
const refreshButton = document.getElementById("refreshButton");

versionValue.textContent = chrome.runtime.getManifest().version;

refreshButton.addEventListener("click", () => {
  setLoading();
  chrome.runtime.sendMessage({ type: "forger_reconnect" }, renderStatus);
});

chrome.runtime.sendMessage({ type: "forger_status" }, renderStatus);

function setLoading() {
  statusPill.className = "status-pill status-idle";
  statusLabel.textContent = "Checking";
}

function renderStatus(status) {
  if (chrome.runtime.lastError || !status) {
    statusPill.className = "status-pill status-error";
    statusLabel.textContent = "Unavailable";
    lastEventValue.textContent = chrome.runtime.lastError?.message || "Background unavailable";
    return;
  }

  statusPill.className = `status-pill ${status.connected ? "status-connected" : "status-disconnected"}`;
  statusLabel.textContent = status.connected ? "Connected" : "Waiting";
  lastEventValue.textContent = formatLastEvent(status);
}

function formatLastEvent(status) {
  if (status.connected && status.lastConnectedAt) {
    return `Connected ${formatTime(status.lastConnectedAt)}`;
  }

  if (status.lastDisconnectReason) {
    return status.lastDisconnectReason;
  }

  if (status.lastConnectionAttemptAt) {
    return `Last attempt ${formatTime(status.lastConnectionAttemptAt)}`;
  }

  return status.nextRetryScheduled ? "Retry scheduled" : "-";
}

function formatTime(value) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }).format(new Date(value));
  } catch (_error) {
    return value;
  }
}
