// Handles AppConsent banners rendered in about:srcdoc / about:blank frames.
// Le Figaro uses this pattern, so match_about_blank is required in the manifest.

(function () {
  const MANUAL_CONSENT_OPEN_KEY = '__emc_manual_consent_open__';
  const MANUAL_CONSENT_SUPPRESS_MS = 120000;

  function referrerHost() {
    try { return new URL(document.referrer).hostname; } catch (_) { return 'unknown'; }
  }

  function isAppConsentFrame() {
    return (
      document.querySelector('.button__refuseAll') !== null ||
      document.querySelector('.button__skip') !== null ||
      /continue without accepting|refuse all/i.test(document.body?.innerText ?? '')
    );
  }

  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  }

  function clickSelector(selectors) {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el && isVisible(el)) {
        el.click();
        return true;
      }
    }
    return false;
  }

  async function waitForDismissal(timeoutMs = 4000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const buttons = Array.from(document.querySelectorAll('.button__refuseAll, .button__skip, .button__acceptAll'))
        .filter(isVisible);
      if (buttons.length === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  async function run() {
    // This script runs in every frame (all_frames + match_about_blank), so the cheap
    // DOM check comes first and storage is only touched once a frame actually looks
    // like an AppConsent UI. Ordinary ad/video frames do no storage I/O at all.
    let gatePromise = null;
    const loadSettingsIfAllowed = () => {
      gatePromise ??= (async () => {
        if (await isDisabledForTopSite()) return null;
        if (await isManualConsentOpenSuppressed(referrerHost())) return null;
        const settings = await chrome.storage.sync.get({
          globalPreference: 'reject_all',
          onboardingComplete: false,
        });
        return settings.onboardingComplete ? settings : null;
      })().catch(() => null);
      return gatePromise;
    };

    const rejectSelectors = [
      '.button__refuseAll',
      '.button__skip',
    ];
    const acceptSelectors = [
      '.button__acceptAll',
    ];

    const report = (settings) => {
      try {
        const site = referrerHost();
        isManualConsentOpenSuppressed(site).then((suppressed) => {
          if (suppressed) return;
          chrome.runtime.sendMessage({
            type: 'ACTION_FIRED',
            site,
            method: 'appconsent:frame',
            preference: settings.globalPreference,
          });
        });
      } catch (_) {}
    };

    let stopped = false;
    let running = false;
    let observer = null;
    const stop = () => {
      stopped = true;
      try { observer?.disconnect(); } catch (_) {}
    };

    const attemptHandle = async () => {
      if (!isAppConsentFrame()) return false;
      const settings = await loadSettingsIfAllowed();
      if (!settings) {
        stop();
        return false;
      }
      const topSite = referrerHost();
      if (topSite === 'www.lefigaro.fr' && settings.globalPreference !== 'accept_all') {
        return false;
      }
      const selectors = settings.globalPreference === 'accept_all' ? acceptSelectors : rejectSelectors;
      if (!clickSelector(selectors)) return false;
      if (!(await waitForDismissal())) return false;
      report(settings);
      return true;
    };

    if (await attemptHandle()) return;
    if (stopped) return;

    // isAppConsentFrame() reads document.body.innerText (forces layout), so mutations
    // are coalesced to at most one check per 250 ms, trailing check guaranteed.
    let timer = null;
    let lastRun = 0;
    const tick = async () => {
      timer = null;
      lastRun = Date.now();
      if (stopped || running) return;
      running = true;
      try {
        if (await attemptHandle()) stop();
      } finally {
        running = false;
      }
    };
    observer = new MutationObserver(() => {
      if (stopped || timer) return;
      timer = setTimeout(tick, Math.max(0, lastRun + 250 - Date.now()));
    });
    const root = document.body ?? document.documentElement;
    if (!root) return;
    observer.observe(root, { childList: true, subtree: true });
    setTimeout(stop, 10000);
  }

  async function isDisabledForTopSite() {
    const domain = referrerHost();
    if (!domain || domain === 'unknown') return false;
    const { siteOverrides } = await chrome.storage.local.get({ siteOverrides: {} });
    return Boolean(siteOverrides?.[domain]?.disabled);
  }

  async function isManualConsentOpenSuppressed(site) {
    try {
      const result = await chrome.storage.local.get({ [MANUAL_CONSENT_OPEN_KEY]: null });
      const payload = result?.[MANUAL_CONSENT_OPEN_KEY];
      // Absent marker is the normal case: return without a storage write. Only a stale
      // marker that actually exists is removed.
      if (!payload) return false;
      if (!payload.timestamp || Date.now() - payload.timestamp >= MANUAL_CONSENT_SUPPRESS_MS) {
        await chrome.storage.local.remove(MANUAL_CONSENT_OPEN_KEY);
        return false;
      }
      return !payload.site || payload.site === site || payload.site === window.location.hostname;
    } catch (_) {
      return false;
    }
  }

  run();
})();
