# PulseGuard — Energy & Smoothness Governor

A lightweight, zero-dependency **Manifest V3** browser extension for **PC and Android** that reduces GPU/CPU churn, keeps scrolling smooth, freezes offscreen bloat, and reports live runtime metrics.

## Features (Starter MVP)

- **Scroll-Time Relief:** Temporarily pauses non-essential CSS animations and transitions while you actively scroll.
- **Offscreen Video Freezer:** Uses `IntersectionObserver` to pause muted/autoplay videos scrolled out of view and disables unnecessary autoplay in Eco mode.
- **Click-to-Load Embed Facades:** Replaces heavy third-party iframes (YouTube, Vimeo, Google Maps, X/Twitter, TikTok, Instagram, Spotify, chat widgets) with lightweight tap-to-load placeholders.
- **Eco GPU & Layout Relief:** Strips expensive `backdrop-filter` blurs, heavy `box-shadow`s, and applies safe `content-visibility: auto` to below-the-fold sections.
- **Timer & rAF Tamer (`MAIN` world):** Safely throttles `requestAnimationFrame` and clamps fast `setInterval` timers in hidden tabs and Eco mode (with full `clearInterval` / `cancelAnimationFrame` support).
- **Adaptive Auto Mode:** Escalates from **Balanced → Eco** automatically on low battery (`navigator.getBattery()`), Save-Data / 2G links, `prefers-reduced-motion`, or repeated main-thread stalls (>50 ms).
- **Live Metrics & JSON Export:** Tracks smooth-scroll %, main-thread stalls, throttled `rAF`/timer calls, layout shift (CLS), and paused media/embeds—and copies/downloads a JSON snapshot for benchmarking.

---

## Project Structure

```text
pulseguard/
├── manifest.json            # Single MV3 manifest (Chromium + Firefox Desktop/Android)
├── background.js            # Storage defaults, badge updates, per-site toggles
├── content/
│   ├── eco-styles.css       # Lightweight GPU/animation/scroll relief + facade UI
│   ├── timer-tamer.js       # MAIN world: throttles rAF & setInterval + counts wakeups
│   └── governor.js          # ISOLATED world: observers, facades, auto mode, telemetry
├── popup/
│   ├── popup.html / .css / .js
├── icons/
│   └── icon-{16,48,128}.png
└── demo/
    └── bloated-page.html    # Self-contained stress-test page for before/after demos
```

---

## How to Load & Test

### 1. Chrome / Edge / Brave (Desktop)
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `d:\Projects\pulseguard`.
4. Pin **PulseGuard** to the toolbar and open any website.

> Note: Chromium may show a harmless warning for `browser_specific_settings` or `background.scripts`—those keys exist so the same `manifest.json` also works natively in Firefox.

### 2. Firefox (Desktop)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**
3. Select `d:\Projects\pulseguard\manifest.json`.

### 3. Firefox for Android
Using Mozilla's official `web-ext` CLI (with USB debugging enabled on your phone):
```bash
npm install -g web-ext
adb devices
web-ext run -s d:\Projects\pulseguard -t firefox-android --adb-device <YOUR_DEVICE_ID>
```
*(Or package it with `web-ext build`, sign it as an unlisted add-on on AMO, and install the `.xpi` via Firefox Nightly / Android Settings → About Firefox → debug menu.)*

---

## Testing With the Included Stress-Test Page

Content scripts run on `http://*/*` and `https://*/*` by default, so serve `demo/` locally:

```bash
cd d:\Projects\pulseguard\demo
python -m http.server 8080
```

Then visit `http://localhost:8080/bloated-page.html` and test:
1. Switch between **Off**, **Balanced**, **Eco**, and **Auto** in the popup.
2. Scroll quickly and watch **Smooth Scroll %** and **rAF / Timers Cut**.
3. Click **Trigger 180ms Main-Thread Stall** 4 times in **Auto** mode to watch PulseGuard automatically escalate to **Eco**.
4. Switch away from the tab for 5 seconds and return—notice the hidden-tab throttling kept `rAF` and `setInterval` wakeups down.
5. Click **Export JSON Snapshot** to save metrics for your report.

---

## Suggested Benchmarking Plan (For College Report)

Pick 5 real-world heavy sites (news, e-commerce, blog with embeds, social feed, recipe site) and compare **Off vs. Balanced vs. Eco**:
- **Scroll smoothness:** `smoothPct` during a consistent 10-second scroll test.
- **Main-thread stalls:** `longTasks` count and `longTaskMs` blocking time.
- **Timer/rAF wakeups:** `rafCalls` vs `rafThrottled` and `intervalDelayed` over 60 seconds idle (visible + hidden tab).
- **Power proxy:** CPU % in Browser Task Manager (`Shift+Esc` in Chrome) or Firefox Profiler power track.
