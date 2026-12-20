"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

const DEFAULT_CONFIG = {
  mode: "auto", // "off" | "balanced" | "eco" | "auto"
  batteryThreshold: 0.3,
  disabledHosts: [],
  features: {
    scrollBoost: true,
    mediaFreeze: true,
    facades: true,
    timerTamer: true,
    deferSections: true
  }
};

function mergeConfig(stored) {
  const base = stored || {};
  return {
    mode: ["off", "balanced", "eco", "auto"].includes(base.mode)
      ? base.mode
      : DEFAULT_CONFIG.mode,
    batteryThreshold:
      typeof base.batteryThreshold === "number"
        ? Math.min(0.8, Math.max(0.05, base.batteryThreshold))
        : DEFAULT_CONFIG.batteryThreshold,
    disabledHosts: Array.isArray(base.disabledHosts) ? base.disabledHosts : [],
    features: {
      ...DEFAULT_CONFIG.features,
      ...(base.features || {})
    }
  };
}

async function getConfig() {
  const data = await ext.storage.local.get("pgConfig");
  return mergeConfig(data.pgConfig);
}

async function saveConfig(next) {
  const merged = mergeConfig(next);
  await ext.storage.local.set({ pgConfig: merged });
  await updateGlobalBadge(merged);
  return merged;
}

async function updateGlobalBadge(config) {
  if (!ext.action || !ext.action.setBadgeText) return;
  const labelMap = {
    off: "",
    balanced: "BAL",
    eco: "ECO",
    auto: "AUTO"
  };
  const colorMap = {
    off: "#64748b",
    balanced: "#0284c7",
    eco: "#059669",
    auto: "#0d9488"
  };
  try {
    await ext.action.setBadgeText({ text: labelMap[config.mode] ?? "" });
    await ext.action.setBadgeBackgroundColor({
      color: colorMap[config.mode] ?? "#0f172a"
    });
  } catch {
    // Ignore on platforms where badge styling is unavailable
  }
}

async function notifyAllTabs(config) {
  try {
    const tabs = await ext.tabs.query({});
    for (const tab of tabs) {
      if (tab.id == null) continue;
      try {
        await ext.tabs.sendMessage(tab.id, { type: "PG_CONFIG_UPDATED", config });
      } catch {
        // Tab has no content script (e.g., chrome://, about:, PDF viewer)
      }
    }
  } catch {
    // Ignore if tab enumeration is restricted
  }
}

ext.runtime.onInstalled.addListener(async () => {
  const existing = await ext.storage.local.get("pgConfig");
  const config = mergeConfig(existing.pgConfig);
  await ext.storage.local.set({ pgConfig: config });
  await updateGlobalBadge(config);
});

ext.runtime.onStartup.addListener(async () => {
  const config = await getConfig();
  await updateGlobalBadge(config);
});

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "PG_GET_CONFIG") {
    getConfig().then((config) => sendResponse({ config }));
    return true;
  }

  if (message.type === "PG_SET_CONFIG") {
    saveConfig(message.config).then(async (config) => {
      await notifyAllTabs(config);
      sendResponse({ config });
    });
    return true;
  }

  if (message.type === "PG_TOGGLE_HOST") {
    const host = String(message.host || "").toLowerCase();
    if (!host) {
      sendResponse({ ok: false });
      return false;
    }
    getConfig().then(async (config) => {
      const set = new Set(config.disabledHosts);
      if (set.has(host)) {
        set.delete(host);
      } else {
        set.add(host);
      }
      const updated = await saveConfig({
        ...config,
        disabledHosts: Array.from(set)
      });
      await notifyAllTabs(updated);
      sendResponse({ ok: true, config: updated, disabled: set.has(host) });
    });
    return true;
  }

  return false;
});
