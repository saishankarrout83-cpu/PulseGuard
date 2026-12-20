"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

const statusDot = document.getElementById("statusDot");
const statusReason = document.getElementById("statusReason");
const effectivePill = document.getElementById("effectivePill");
const batteryText = document.getElementById("batteryText");
const siteHostEl = document.getElementById("siteHost");
const siteSubEl = document.getElementById("siteSub");
const toggleSiteBtn = document.getElementById("toggleSiteBtn");
const mSmooth = document.getElementById("mSmooth");
const mLongTasks = document.getElementById("mLongTasks");
const mThrottled = document.getElementById("mThrottled");
const mSaved = document.getElementById("mSaved");
const detailLine = document.getElementById("detailLine");
const exportBtn = document.getElementById("exportBtn");
const exportMsg = document.getElementById("exportMsg");

let currentConfig = null;
let currentTabId = null;
let currentHost = "";
let lastSnapshot = null;

function renderConfig() {
  if (!currentConfig) return;
  document.querySelectorAll(".segmented button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === currentConfig.mode);
  });
  document.querySelectorAll(".checks input[data-feat]").forEach((cb) => {
    const key = cb.dataset.feat;
    cb.checked = Boolean(currentConfig.features?.[key]);
  });
}

function renderStatus(status) {
  lastSnapshot = status || null;
  if (!status) {
    effectivePill.textContent = (currentConfig?.mode || "AUTO").toUpperCase();
    statusDot.className = `dot ${currentConfig?.mode || ""}`;
    statusReason.textContent = "Not active on this browser page";
    siteHostEl.textContent = "Internal / restricted page";
    siteSubEl.textContent = "Open any http(s) site to inspect";
    toggleSiteBtn.disabled = true;
    return;
  }

  currentHost = status.host || "";
  const eff = status.effectiveMode || "off";
  effectivePill.textContent = eff.toUpperCase();
  statusDot.className = `dot ${eff}`;
  statusReason.textContent = status.autoReason || "";

  if (status.battery) {
    batteryText.textContent = `${status.battery.level}%${
      status.battery.charging ? " ⚡" : ""
    }`;
  } else {
    batteryText.textContent = "";
  }

  if (currentHost) {
    siteHostEl.textContent = currentHost;
    toggleSiteBtn.disabled = false;
    toggleSiteBtn.textContent = status.disabled ? "Resume" : "Pause";
    toggleSiteBtn.classList.toggle("paused", Boolean(status.disabled));
    siteSubEl.textContent = status.disabled
      ? "Paused on this site"
      : "Protected on this site";
  }

  const m = status.metrics || {};
  mSmooth.textContent = m.smoothPct != null ? `${m.smoothPct}%` : "Scroll page";
  mLongTasks.textContent = String(m.longTasks ?? 0);
  mThrottled.textContent = String(
    (m.rafThrottled ?? 0) + (m.intervalDelayed ?? 0)
  );
  mSaved.textContent = String(
    (m.videosPaused ?? 0) +
      (m.facadesCreated ?? 0) +
      (m.imagesDeferred ?? 0) +
      (m.sectionsDeferred ?? 0) +
      (m.animationsTagged ?? 0) +
      (m.heavyFxTagged ?? 0)
  );
  detailLine.textContent = `Blocking: ${m.longTaskMs ?? 0} ms · Anim: ${
    m.animationsTagged ?? 0
  } · Videos: ${m.videosPaused ?? 0} · Embeds: ${m.facadesCreated ?? 0}`;
}

async function fetchTabStatus() {
  if (currentTabId == null) {
    renderStatus(null);
    return;
  }
  try {
    const res = await ext.tabs.sendMessage(currentTabId, {
      type: "PG_GET_STATUS"
    });
    renderStatus(res);
  } catch {
    renderStatus(null);
  }
}

async function saveConfig(next) {
  const res = await ext.runtime.sendMessage({
    type: "PG_SET_CONFIG",
    config: next
  });
  if (res && res.config) {
    currentConfig = res.config;
    renderConfig();
    setTimeout(fetchTabStatus, 120);
  }
}

async function init() {
  const cfgRes = await ext.runtime.sendMessage({ type: "PG_GET_CONFIG" });
  currentConfig = cfgRes?.config || null;
  renderConfig();

  const tabs = await ext.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs && tabs[0];
  currentTabId = activeTab?.id ?? null;

  await fetchTabStatus();
  setInterval(fetchTabStatus, 1500);
}

document.querySelectorAll(".segmented button").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!currentConfig) return;
    saveConfig({ ...currentConfig, mode: btn.dataset.mode });
  });
});

document.querySelectorAll(".checks input[data-feat]").forEach((cb) => {
  cb.addEventListener("change", () => {
    if (!currentConfig) return;
    saveConfig({
      ...currentConfig,
      features: {
        ...currentConfig.features,
        [cb.dataset.feat]: cb.checked
      }
    });
  });
});

toggleSiteBtn.addEventListener("click", async () => {
  if (!currentHost) return;
  const res = await ext.runtime.sendMessage({
    type: "PG_TOGGLE_HOST",
    host: currentHost
  });
  if (res && res.config) {
    currentConfig = res.config;
    setTimeout(fetchTabStatus, 120);
  }
});

exportBtn.addEventListener("click", async () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    config: currentConfig,
    tabStatus: lastSnapshot
  };
  const json = JSON.stringify(payload, null, 2);
  try {
    await navigator.clipboard.writeText(json);
    exportMsg.textContent = "Copied!";
  } catch {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulseguard-snapshot-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    exportMsg.textContent = "Saved!";
  }
  setTimeout(() => (exportMsg.textContent = ""), 2000);
});

init();
