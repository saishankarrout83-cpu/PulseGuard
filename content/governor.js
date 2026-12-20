(() => {
  "use strict";

  if (globalThis.__PULSEGUARD_GOVERNOR__) return;
  globalThis.__PULSEGUARD_GOVERNOR__ = true;

  const ext = globalThis.browser ?? globalThis.chrome;
  const host = (location.hostname || "").toLowerCase();

  const EMBED_PATTERNS = [
    { re: /(^|\.)youtube\.com\/embed\//i, label: "YouTube Video" },
    { re: /(^|\.)youtube-nocookie\.com\/embed\//i, label: "YouTube Video" },
    { re: /(^|\.)player\.vimeo\.com\/video\//i, label: "Vimeo Video" },
    { re: /(^|\.)google\.com\/maps\/embed/i, label: "Google Maps" },
    { re: /(^|\.)platform\.twitter\.com\/embed/i, label: "X / Twitter Embed" },
    { re: /(^|\.)tiktok\.com\/embed/i, label: "TikTok Embed" },
    { re: /(^|\.)instagram\.com\/.*\/embed/i, label: "Instagram Embed" },
    { re: /(^|\.)open\.spotify\.com\/embed/i, label: "Spotify Embed" },
    { re: /(^|\.)widget\.intercom\.io/i, label: "Intercom Chat" },
    { re: /(^|\.)js\.driftt\.com/i, label: "Drift Chat" },
    { re: /(^|\.)embed\.tawk\.to/i, label: "Tawk.to Chat" }
  ];

  const DEFAULT_CONFIG = {
    mode: "auto",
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

  let config = structuredClone(DEFAULT_CONFIG);
  let effectiveMode = "balanced";
  let autoReason = "Normal conditions";
  let batteryState = null;
  let heavyPageEscalated = false;

  const metrics = {
    longTasks: 0,
    longTaskMs: 0,
    layoutShift: 0,
    scrollFrames: 0,
    droppedFrames: 0,
    videosPaused: 0,
    facadesCreated: 0,
    imagesDeferred: 0,
    sectionsDeferred: 0,
    animationsTagged: 0,
    heavyFxTagged: 0,
    scrollBoosts: 0,
    rafCalls: 0,
    rafThrottled: 0,
    intervalCalls: 0,
    intervalDelayed: 0
  };

  // Elements inside interactive navigation/overlay chrome should never be altered
  const PROTECTED_CHROME_SELECTOR =
    "header, nav, [role='menu'], [role='menubar'], [role='menuitem'], [role='dialog'], [role='alertdialog'], [role='listbox'], [role='tooltip'], [aria-modal='true']";

  function isProtectedChrome(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.closest(PROTECTED_CHROME_SELECTOR)) return true;
    return false;
  }

  function clearAppliedTags() {
    document
      .querySelectorAll(
        "[data-pg-anim-infinite], [data-pg-heavy-fx], [data-pg-heavy-shadow], [data-pg-defer]"
      )
      .forEach((el) => {
        delete el.dataset.pgAnimInfinite;
        delete el.dataset.pgHeavyFx;
        delete el.dataset.pgHeavyShadow;
        delete el.dataset.pgDefer;
      });
    if (document.documentElement) {
      delete document.documentElement.dataset.pgScrolling;
    }
  }

  const recentLongTaskTimestamps = [];

  function isHostDisabled() {
    if (!host) return false;
    return config.disabledHosts.some(
      (h) => host === h || host.endsWith("." + h)
    );
  }

  function resolveEffectiveMode() {
    if (isHostDisabled()) {
      autoReason = "Paused on this site";
      return "off";
    }
    if (config.mode !== "auto") {
      autoReason = `Manual (${config.mode})`;
      return config.mode;
    }

    if (
      batteryState &&
      !batteryState.charging &&
      batteryState.level <= config.batteryThreshold
    ) {
      autoReason = `Low battery (${Math.round(batteryState.level * 100)}%)`;
      return "eco";
    }

    const conn = navigator.connection;
    if (
      conn &&
      (conn.saveData ||
        conn.effectiveType === "slow-2g" ||
        conn.effectiveType === "2g")
    ) {
      autoReason = `Slow network / Save-Data`;
      return "eco";
    }

    if (
      globalThis.matchMedia &&
      globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      autoReason = "Reduced motion preference";
      return "eco";
    }

    if (heavyPageEscalated) {
      autoReason = "Heavy main-thread activity detected";
      return "eco";
    }

    autoReason = "Normal conditions";
    return "balanced";
  }

  function applyRootState() {
    const el = document.documentElement;
    if (!el || !el.dataset) return;
    const prevMode = effectiveMode;
    effectiveMode = resolveEffectiveMode();
    if (prevMode !== effectiveMode) {
      scannedElements = new WeakSet();
      if (effectiveMode === "off") {
        clearAppliedTags();
      }
    }
    el.dataset.pgMode = effectiveMode;
    el.dataset.pgScrollBoost = config.features.scrollBoost ? "1" : "0";
    el.dataset.pgTimers = config.features.timerTamer ? "1" : "0";
    el.dataset.pgHidden = document.hidden ? "1" : "0";
  }

  async function initBatteryMonitor() {
    if (typeof navigator.getBattery !== "function") return;
    try {
      batteryState = await navigator.getBattery();
      const onChange = () => {
        applyRootState();
        runOptimizations();
      };
      batteryState.addEventListener("levelchange", onChange);
      batteryState.addEventListener("chargingchange", onChange);
      applyRootState();
    } catch {
      // Battery API unavailable or blocked
    }
  }

  // ---- Scroll-Time Relief & Frame-Drop Measurement ----
  let scrollTimeout = null;
  let isScrolling = false;
  let lastFrameTs = 0;
  let scrollRafId = null;

  function sampleScrollFrame(ts) {
    if (!isScrolling) {
      scrollRafId = null;
      return;
    }
    if (lastFrameTs > 0) {
      const delta = ts - lastFrameTs;
      // Ignore huge pauses (>250ms) when browser throttles or tab switches
      if (delta < 250) {
        metrics.scrollFrames += 1;
        if (delta > 20) {
          metrics.droppedFrames += 1;
        }
      }
    }
    lastFrameTs = ts;
    scrollRafId = requestAnimationFrame(sampleScrollFrame);
  }

  function onScroll() {
    const el = document.documentElement;
    if (!isScrolling) {
      isScrolling = true;
      lastFrameTs = 0;
      if (el && effectiveMode !== "off" && config.features.scrollBoost) {
        el.dataset.pgScrolling = "1";
        metrics.scrollBoosts += 1;
      }
      if (!scrollRafId) {
        scrollRafId = requestAnimationFrame(sampleScrollFrame);
      }
    }
    clearTimeout(scrollTimeout);
    scrollTimeout = setTimeout(() => {
      isScrolling = false;
      if (el) delete el.dataset.pgScrolling;
    }, 150);
  }

  globalThis.addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("visibilitychange", () => {
    applyRootState();
    if (document.hidden && effectiveMode !== "off" && config.features.mediaFreeze) {
      document.querySelectorAll("video").forEach((v) => {
        if (!v.paused && v.muted) {
          v.pause();
          v.dataset.pgPausedByUs = "1";
          metrics.videosPaused += 1;
        }
      });
    }
  });

  // ---- Performance Observers (Long Tasks + CLS) ----
  function recordLongTask(duration) {
    metrics.longTasks += 1;
    metrics.longTaskMs += Math.round(duration);
    const now = performance.now();
    recentLongTaskTimestamps.push(now);
    while (
      recentLongTaskTimestamps.length > 0 &&
      now - recentLongTaskTimestamps[0] > 10000
    ) {
      recentLongTaskTimestamps.shift();
    }
    if (
      config.mode === "auto" &&
      !heavyPageEscalated &&
      recentLongTaskTimestamps.length >= 4
    ) {
      heavyPageEscalated = true;
      applyRootState();
      runOptimizations();
    }
  }

  try {
    const ltObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        recordLongTask(entry.duration);
      }
    });
    ltObserver.observe({ type: "longtask", buffered: true });
  } catch {
    // Fallback main-thread stall detector for browsers without Long Tasks API (e.g. Firefox)
    let expected = performance.now() + 250;
    setInterval(() => {
      if (document.hidden) {
        expected = performance.now() + 250;
        return;
      }
      const now = performance.now();
      const lag = now - expected;
      if (lag > 60) {
        recordLongTask(lag);
      }
      expected = now + 250;
    }, 250);
  }

  try {
    const clsObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          metrics.layoutShift += entry.value || 0;
        }
      }
    });
    clsObserver.observe({ type: "layout-shift", buffered: true });
  } catch {
    // Layout Shift API unsupported
  }

  // ---- Offscreen Video Freezer ----
  const watchedVideos = new WeakSet();
  let videoObserver = null;

  function ensureVideoObserver() {
    if (videoObserver || typeof IntersectionObserver !== "function") return;
    videoObserver = new IntersectionObserver(
      (entries) => {
        if (effectiveMode === "off" || !config.features.mediaFreeze) return;
        for (const entry of entries) {
          const video = entry.target;
          if (!entry.isIntersecting) {
            const safeToPause =
              effectiveMode === "eco" ? video.muted || video.autoplay : video.muted;
            if (!video.paused && safeToPause) {
              video.pause();
              video.dataset.pgPausedByUs = "1";
              metrics.videosPaused += 1;
            }
          } else if (
            video.dataset.pgPausedByUs === "1" &&
            effectiveMode === "balanced" &&
            video.muted
          ) {
            delete video.dataset.pgPausedByUs;
            video.play().catch(() => {});
          }
        }
      },
      { threshold: 0.05 }
    );
  }

  function processVideos(root = document) {
    if (effectiveMode === "off" || !config.features.mediaFreeze) return;
    ensureVideoObserver();
    if (!videoObserver) return;
    root.querySelectorAll("video").forEach((video) => {
      if (watchedVideos.has(video)) return;
      watchedVideos.add(video);
      if (effectiveMode === "eco" && video.autoplay && video.muted) {
        video.removeAttribute("autoplay");
        video.preload = "none";
      }
      videoObserver.observe(video);
    });
  }

  // ---- Click-to-Load Facades ----
  function matchEmbed(src) {
    if (!src) return null;
    for (const pattern of EMBED_PATTERNS) {
      if (pattern.re.test(src)) return pattern.label;
    }
    return null;
  }

  function createFacade(iframe, label) {
    const facade = document.createElement("div");
    facade.dataset.pgFacade = "1";
    const rect = iframe.getBoundingClientRect();
    if (rect.height > 120) {
      facade.style.height = `${Math.round(rect.height)}px`;
    }

    const title = document.createElement("div");
    title.className = "pg-facade-title";
    title.textContent = `${label} paused by PulseGuard`;

    const sub = document.createElement("div");
    sub.className = "pg-facade-sub";
    sub.textContent = "Click to load this heavy embed only when you need it.";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pg-facade-btn";
    btn.textContent = "Load embed";

    btn.addEventListener("click", () => {
      const restored = iframe.cloneNode(true);
      restored.dataset.pgAllowed = "1";
      facade.replaceWith(restored);
    });

    facade.append(title, sub, btn);
    return facade;
  }

  function processIframes(root = document) {
    if (effectiveMode === "off") return;
    root.querySelectorAll("iframe").forEach((iframe) => {
      if (iframe.dataset.pgAllowed === "1") return;
      const src = iframe.getAttribute("src") || "";

      if (config.features.facades) {
        const label = matchEmbed(src);
        if (label) {
          const rect = iframe.getBoundingClientRect();
          const shouldDefer =
            effectiveMode === "eco" || rect.top > window.innerHeight * 0.6;
          if (shouldDefer) {
            const facade = createFacade(iframe, label);
            iframe.replaceWith(facade);
            metrics.facadesCreated += 1;
            return;
          }
        }
      }

      if (!iframe.hasAttribute("loading")) {
        iframe.setAttribute("loading", "lazy");
      }
    });
  }

  // ---- Lazy-load offscreen images ----
  function processImages(root = document) {
    if (effectiveMode === "off") return;
    const vh = window.innerHeight || 800;
    root.querySelectorAll("img:not([loading])").forEach((img) => {
      const rect = img.getBoundingClientRect();
      if (rect.top > vh * 1.15) {
        img.setAttribute("loading", "lazy");
        img.setAttribute("decoding", "async");
        metrics.imagesDeferred += 1;
      }
    });
  }

  // ---- Selective Safe Tagging: Infinite Animations & Heavy Non-Chrome FX ----
  let scannedElements = new WeakSet();

  function tagBloatElements() {
    if (effectiveMode === "off" || !document.body) return;
    // Cap per-pass work so PulseGuard itself never causes a long task
    const candidates = document.body.querySelectorAll(
      "div, section, article, span, figure, aside, li, i, svg"
    );
    let inspected = 0;
    const maxInspect = 450;

    for (const el of candidates) {
      if (inspected >= maxInspect) break;
      if (scannedElements.has(el)) continue;
      if (el.dataset && el.dataset.pgFacade === "1") continue;
      scannedElements.add(el);
      if (isProtectedChrome(el)) continue;

      inspected += 1;
      const style = getComputedStyle(el);

      // Pause ONLY infinite decorative animations (finite UI/menu transitions stay untouched)
      if (
        style.animationName &&
        style.animationName !== "none" &&
        style.animationIterationCount === "infinite"
      ) {
        if (!el.dataset.pgAnimInfinite) {
          el.dataset.pgAnimInfinite = "1";
          metrics.animationsTagged += 1;
        }
      }

      // Skip fixed/sticky overlays for backdrop-filter / shadow softening
      if (style.position === "fixed" || style.position === "sticky") continue;

      if (effectiveMode === "eco") {
        const bf = style.backdropFilter || style.webkitBackdropFilter || "none";
        if (bf !== "none" && bf !== "") {
          if (!el.dataset.pgHeavyFx) {
            el.dataset.pgHeavyFx = "1";
            metrics.heavyFxTagged += 1;
          }
        }
        if (style.boxShadow && style.boxShadow !== "none") {
          if (!el.dataset.pgHeavyShadow) {
            el.dataset.pgHeavyShadow = "1";
            metrics.heavyFxTagged += 1;
          }
        }
      }
    }
  }

  // ---- Safe Below-the-Fold Section Deferral (Eco Mode) ----
  function deferOffscreenSections() {
    if (effectiveMode !== "eco" || !config.features.deferSections) return;
    const vh = window.innerHeight || 800;
    document.querySelectorAll("section, article, footer").forEach((el) => {
      if (el.dataset.pgDefer === "1") return;
      if (isProtectedChrome(el)) return;
      if (
        el.querySelector(
          "input:focus, textarea:focus, [contenteditable='true'], header, nav, [role='menu'], [role='dialog']"
        )
      ) {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.top <= vh * 1.2 || rect.height < 260) return;
      const style = getComputedStyle(el);
      if (style.position === "fixed" || style.position === "sticky") return;
      el.dataset.pgDefer = "1";
      metrics.sectionsDeferred += 1;
    });
  }

  let optScheduled = false;
  function runOptimizations() {
    if (optScheduled || !document.body) return;
    optScheduled = true;
    const run = () => {
      optScheduled = false;
      if (effectiveMode === "off") return;
      tagBloatElements();
      processVideos(document);
      processIframes(document);
      processImages(document);
      deferOffscreenSections();
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run, { timeout: 600 });
    } else {
      setTimeout(run, 150);
    }
  }

  function startDomObserver() {
    if (!document.body || typeof MutationObserver !== "function") return;
    const mo = new MutationObserver((mutations) => {
      if (effectiveMode === "off") return;
      for (const m of mutations) {
        if (m.addedNodes.length === 0) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.dataset && node.dataset.pgFacade === "1") continue;
          runOptimizations();
          return;
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  function readTimerStats() {
    try {
      globalThis.dispatchEvent(new Event("pg-flush-stats"));
      const raw = document.documentElement?.dataset?.pgTimerStats;
      if (!raw) return;
      const parsed = JSON.parse(raw);
      metrics.rafCalls = Number(parsed.rafCalls) || 0;
      metrics.rafThrottled = Number(parsed.rafThrottled) || 0;
      metrics.intervalCalls = Number(parsed.intervalCalls) || 0;
      metrics.intervalDelayed = Number(parsed.intervalDelayed) || 0;
    } catch {
      // Ignore parse failures
    }
  }

  async function loadConfig() {
    try {
      const data = await ext.storage.local.get("pgConfig");
      const stored = data.pgConfig || {};
      config = {
        mode: ["off", "balanced", "eco", "auto"].includes(stored.mode)
          ? stored.mode
          : DEFAULT_CONFIG.mode,
        batteryThreshold:
          typeof stored.batteryThreshold === "number"
            ? stored.batteryThreshold
            : DEFAULT_CONFIG.batteryThreshold,
        disabledHosts: Array.isArray(stored.disabledHosts)
          ? stored.disabledHosts
          : [],
        features: {
          ...DEFAULT_CONFIG.features,
          ...(stored.features || {})
        }
      };
    } catch {
      config = structuredClone(DEFAULT_CONFIG);
    }
    applyRootState();
  }

  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;

    if (message.type === "PG_CONFIG_UPDATED" && message.config) {
      config = {
        ...DEFAULT_CONFIG,
        ...message.config,
        features: {
          ...DEFAULT_CONFIG.features,
          ...(message.config.features || {})
        }
      };
      if (config.mode !== "auto") {
        heavyPageEscalated = false;
      }
      applyRootState();
      scannedElements = new WeakSet();
      if (effectiveMode === "off") {
        clearAppliedTags();
      } else {
        runOptimizations();
      }
      sendResponse({ ok: true, effectiveMode });
      return false;
    }

    if (message.type === "PG_GET_STATUS") {
      readTimerStats();
      const smoothPct =
        metrics.scrollFrames > 0
          ? Math.max(
              0,
              Math.round(
                ((metrics.scrollFrames - metrics.droppedFrames) /
                  metrics.scrollFrames) *
                  100
              )
            )
          : null;
      sendResponse({
        host,
        disabled: isHostDisabled(),
        mode: config.mode,
        effectiveMode,
        autoReason,
        battery: batteryState
          ? {
              level: Math.round(batteryState.level * 100),
              charging: batteryState.charging
            }
          : null,
        metrics: {
          ...metrics,
          layoutShift: Number(metrics.layoutShift.toFixed(3)),
          smoothPct
        }
      });
      return false;
    }

    return false;
  });

  // Boot sequence
  loadConfig().then(() => {
    initBatteryMonitor();
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        runOptimizations();
        startDomObserver();
      });
    } else {
      runOptimizations();
      startDomObserver();
    }
    globalThis.addEventListener("load", runOptimizations, { once: true });
  });
})();
