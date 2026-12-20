(() => {
  "use strict";

  if (globalThis.__PULSEGUARD_TIMER_TAMER__) return;
  globalThis.__PULSEGUARD_TIMER_TAMER__ = true;

  const nativeRAF = globalThis.requestAnimationFrame.bind(globalThis);
  const nativeCAF = globalThis.cancelAnimationFrame.bind(globalThis);
  const nativeSetInterval = globalThis.setInterval.bind(globalThis);
  const nativeClearInterval = globalThis.clearInterval.bind(globalThis);
  const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
  const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis);

  const stats = {
    rafCalls: 0,
    rafThrottled: 0,
    intervalCalls: 0,
    intervalDelayed: 0
  };

  let lastStatFlush = 0;

  function getState() {
    const el = document.documentElement;
    if (!el || !el.dataset) {
      return { mode: "balanced", timersEnabled: true, hidden: document.hidden };
    }
    return {
      mode: el.dataset.pgMode || "balanced",
      timersEnabled: el.dataset.pgTimers !== "0",
      hidden: document.hidden || el.dataset.pgHidden === "1"
    };
  }

  function flushStats(force = false) {
    const el = document.documentElement;
    if (!el || !el.dataset) return;
    const now = performance.now();
    if (!force && now - lastStatFlush < 600) return;
    lastStatFlush = now;
    try {
      el.dataset.pgTimerStats = JSON.stringify(stats);
    } catch {
      // Ignore if dataset write fails
    }
  }

  // Listen for immediate stat refresh requests from ISOLATED world
  globalThis.addEventListener("pg-flush-stats", () => flushStats(true));

  // Throttle requestAnimationFrame in hidden tabs or Eco mode (~30 FPS cap)
  let lastRafRun = 0;
  let nextFakeRafId = 8000000;
  const rafMap = new Map();

  globalThis.requestAnimationFrame = function pgRequestAnimationFrame(callback) {
    stats.rafCalls += 1;
    const { mode, timersEnabled, hidden } = getState();

    if (mode === "off" || !timersEnabled || typeof callback !== "function") {
      flushStats();
      return nativeRAF(callback);
    }

    const now = performance.now();
    const minInterval = hidden ? 1000 : mode === "eco" ? 33 : 0;

    if (minInterval > 0 && now - lastRafRun < minInterval) {
      stats.rafThrottled += 1;
      flushStats();
      const wait = Math.max(1, minInterval - (now - lastRafRun));
      const fakeId = nextFakeRafId++;
      const entry = { timeoutId: null, nativeId: null, cancelled: false };
      rafMap.set(fakeId, entry);
      entry.timeoutId = nativeSetTimeout(() => {
        if (entry.cancelled) return;
        lastRafRun = performance.now();
        entry.nativeId = nativeRAF((ts) => {
          rafMap.delete(fakeId);
          if (!entry.cancelled) callback(ts);
        });
      }, wait);
      return fakeId;
    }

    lastRafRun = now;
    flushStats();
    return nativeRAF(callback);
  };

  globalThis.cancelAnimationFrame = function pgCancelAnimationFrame(id) {
    const entry = rafMap.get(id);
    if (entry) {
      entry.cancelled = true;
      if (entry.timeoutId != null) nativeClearTimeout(entry.timeoutId);
      if (entry.nativeId != null) nativeCAF(entry.nativeId);
      rafMap.delete(id);
      return;
    }
    return nativeCAF(id);
  };

  // Wrapper map so clearInterval works cleanly on delayed intervals
  let nextFakeId = 9000000;
  const intervalMap = new Map();

  function scheduleIntervalTick(fakeId, fn, requestedDelay, args) {
    const entry = intervalMap.get(fakeId);
    if (!entry || entry.cancelled) return;

    const { mode, timersEnabled, hidden } = getState();
    let delay = requestedDelay;

    if (mode !== "off" && timersEnabled) {
      if (hidden && delay < 1000) {
        delay = 1000;
        stats.intervalDelayed += 1;
      } else if (mode === "eco" && delay < 100) {
        delay = 150;
        stats.intervalDelayed += 1;
      }
    }

    entry.timeoutId = nativeSetTimeout(() => {
      if (entry.cancelled) return;
      stats.intervalCalls += 1;
      flushStats();
      try {
        if (typeof fn === "function") {
          fn(...args);
        }
      } finally {
        scheduleIntervalTick(fakeId, fn, requestedDelay, args);
      }
    }, delay);
  }

  globalThis.setInterval = function pgSetInterval(fn, delay = 0, ...args) {
    const { mode, timersEnabled } = getState();
    const numericDelay = Number(delay) || 0;

    // Only intercept string-free function callbacks when governor is active and delay is fast
    if (
      mode === "off" ||
      !timersEnabled ||
      typeof fn !== "function" ||
      numericDelay >= 1000
    ) {
      stats.intervalCalls += 1;
      flushStats();
      return nativeSetInterval(fn, numericDelay, ...args);
    }

    const fakeId = nextFakeId++;
    intervalMap.set(fakeId, { timeoutId: null, cancelled: false });
    scheduleIntervalTick(fakeId, fn, Math.max(0, numericDelay), args);
    return fakeId;
  };

  globalThis.clearInterval = function pgClearInterval(id) {
    const entry = intervalMap.get(id);
    if (entry) {
      entry.cancelled = true;
      if (entry.timeoutId != null) {
        nativeClearTimeout(entry.timeoutId);
      }
      intervalMap.delete(id);
      return;
    }
    return nativeClearInterval(id);
  };
})();
