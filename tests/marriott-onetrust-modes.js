#!/usr/bin/env node
// marriott.com — all four preference modes, against the REAL OneTrust SDK.
//
// Why this exists, and why it is not another hand-written fixture:
//
// marriott.com is unreachable from this harness (Akamai: 403 headless, and a 200 that is
// still the denial page when headed — unchanged by disabling automation flags, spoofing
// navigator.webdriver, or retrying). Nine earlier iterations were therefore written blind
// against a stub, and each one passed while the live site stayed broken.
//
// cdn.cookielaw.org has no such protection. So this serves Marriott's OWN OneTrust bootstrap
// markup plus the REAL vendor SDK and Marriott's REAL published domain config, under the real
// hostname, with the real unpacked extension. The bug that finally surfaced this way — a bulk
// RejectAll()/Accept() cannot express a mixed preference, so those profiles were written
// wrong and then re-applied on every single page view forever — is structurally invisible to
// a stub whose UpdateConsent is a plain setter.
//
// Usage: node tests/marriott-onetrust-modes.js [--mode=custom]

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'marriott-live');
const VENDOR_DIR = path.join(FIXTURE_DIR, 'vendor');
const BROWSER_HOME_DIR = path.join(ROOT, '.tmp-browser-home-marriott-modes');

const DOMAIN_SCRIPT = 'f6f2227d-5318-43ca-8e66-30acdeffa99f-test';
// Seed set only — NOT the complete list. OneTrust resolves which per-ruleset `en.json` to
// fetch from the visitor's geolocation, so that path is not stable across machines or over
// time: a run from a different region asks for a different ruleset UUID. Pinning one meant
// the request 404'd, the SDK threw on `IsGPPEnabled`, and `window.OneTrust` never existed —
// every mode then failed with an empty cookie. Anything not listed here is fetched live and
// cached on first request instead (see the cdn.cookielaw.org route below).
const VENDOR_FILES = [
  'scripttemplates/otSDKStub.js',
  'scripttemplates/202411.2.0/otBannerSdk.js',
  `consent/${DOMAIN_SCRIPT}/${DOMAIN_SCRIPT}.json`,
  'scripttemplates/202411.2.0/assets/otCenterRounded.json',
  'scripttemplates/202411.2.0/assets/v2/otPcTab.json',
  'scripttemplates/202411.2.0/assets/otCommonStyles.css',
];

// Marriott's group ids are numeric, and there is no "_BG" group at all — the CCPA sale
// opt-out lives inside category 4 ("Advertising, Sale, and Share Cookies").
const MODES = [
  {
    name: 'reject_all',
    globalPreference: 'reject_all',
    categoryPreferences: { functional: false, analytics: false, advertising: false, ccpaDoNotSell: true, uncategorized: 'reject' },
    expected: { 1: true, 3: false, 4: false, 6: false },
  },
  {
    name: 'accept_all',
    globalPreference: 'accept_all',
    categoryPreferences: { functional: true, analytics: true, advertising: true, ccpaDoNotSell: false, uncategorized: 'accept' },
    expected: { 1: true, 3: true, 4: true, 6: true },
  },
  {
    name: 'accept_all + CCPA do-not-sell',
    globalPreference: 'accept_all',
    categoryPreferences: { functional: true, analytics: true, advertising: true, ccpaDoNotSell: true, uncategorized: 'accept' },
    expected: { 1: true, 3: true, 4: false, 6: true },
  },
  {
    name: 'custom (functional on, analytics/advertising off)',
    globalPreference: 'custom',
    categoryPreferences: { functional: true, analytics: false, advertising: false, ccpaDoNotSell: true, uncategorized: 'reject' },
    expected: { 1: true, 3: true, 4: false, 6: false },
  },
];

const argMode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) ?? null;

function download(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36' } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`${res.statusCode} for ${url}`));
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { fs.writeFileSync(dest, Buffer.concat(chunks)); resolve(); });
    }).on('error', reject);
  });
}

async function ensureVendorAssets() {
  const missing = VENDOR_FILES.filter((rel) => !fs.existsSync(path.join(VENDOR_DIR, rel)));
  if (!missing.length) return;
  console.log(`Downloading ${missing.length} OneTrust vendor file(s) to ${path.relative(ROOT, VENDOR_DIR)}/ (cached, gitignored)…`);
  for (const rel of missing) {
    await download(`https://cdn.cookielaw.org/${rel}`, path.join(VENDOR_DIR, rel));
  }
}

function prepareExtensionLaunchDir() {
  const launchDir = path.join(os.tmpdir(), 'emc-marriott-modes-ext');
  try { fs.rmSync(launchDir, { force: true }); } catch (_) {}
  try { fs.symlinkSync(ROOT, launchDir); return launchDir; } catch (_) { return ROOT; }
}

async function launchWithExtension(userDataDir) {
  const ext = prepareExtensionLaunchDir();
  fs.mkdirSync(BROWSER_HOME_DIR, { recursive: true });
  const opts = {
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
    env: { ...process.env, HOME: BROWSER_HOME_DIR },
    viewport: { width: 1280, height: 900 },
  };
  try { return await chromium.launchPersistentContext(userDataDir, { ...opts, channel: 'chromium' }); }
  catch (_) { return await chromium.launchPersistentContext(userDataDir, opts); }
}

const contentType = (f) => f.endsWith('.js') ? 'application/javascript'
  : f.endsWith('.json') ? 'application/json'
  : f.endsWith('.css') ? 'text/css' : 'application/octet-stream';

const snapshot = (page) => page.evaluate(() => {
  const ck = (n) => document.cookie.split('; ').find((p) => p.startsWith(n + '='))?.slice(n.length + 1) ?? null;
  const raw = decodeURIComponent(ck('OptanonConsent') || '');
  const vis = (el) => {
    if (!el) return 'absent';
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    return (cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0) ? 'VISIBLE' : 'hidden';
  };
  return {
    groups: (raw.match(/groups=([^&]*)/) || [])[1] ?? null,
    interactionCount: (raw.match(/interactionCount=(\d+)/) || [])[1] ?? null,
    pc: vis(document.getElementById('onetrust-pc-sdk')),
    banner: vis(document.getElementById('onetrust-banner-sdk')),
  };
}).catch((e) => ({ error: e.message }));

function parseGroups(groups) {
  return Object.fromEntries((groups ?? '').split(',').filter(Boolean).map((pair) => {
    const [k, v] = pair.split(':');
    return [k, v === '1'];
  }));
}

async function runMode(mode) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emc-marriott-modes-'));
  const browser = await launchWithExtension(userDataDir);
  try {
    const deadline = Date.now() + 10000;
    let sw = null;
    while (!sw && Date.now() < deadline) {
      sw = browser.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
      if (!sw) await new Promise((r) => setTimeout(r, 150));
    }
    if (!sw) throw new Error('extension service worker never appeared');
    await sw.evaluate((d) => new Promise((res) => {
      chrome.storage.sync.set(d, () => chrome.storage.local.set({ siteOverrides: {}, unsupportedSites: {} }, res));
    }), {
      globalPreference: mode.globalPreference,
      onboardingComplete: true,
      showBadgeCount: true,
      categoryPreferences: mode.categoryPreferences,
      milestonesShown: [],
    });

    const page = await browser.newPage();
    // Only Marriott's own HTML is substituted. Everything OneTrust is the real vendor build.
    await page.route('https://www.marriott.com/**', (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith('.mi') || u.pathname === '/') {
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(FIXTURE_DIR, 'index.html'), 'utf8') });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    // Fetch-through cache: serve from disk when we have it, otherwise download it once and
    // keep it. Replaces a fixed allowlist that 404'd whenever OneTrust asked for a path we
    // had not predicted — most often the geolocation-selected ruleset's `en.json`, whose
    // UUID differs by region. A 404 there is not a soft failure: the SDK throws and
    // `window.OneTrust` is never defined, so every assertion fails with an empty cookie.
    await page.route('https://cdn.cookielaw.org/**', async (route) => {
      const url = route.request().url();
      const rel = decodeURIComponent(new URL(url).pathname).replace(/^\//, '');
      const f = path.join(VENDOR_DIR, rel);
      if (!fs.existsSync(f)) {
        try {
          await download(url, f);
        } catch (e) {
          return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
        }
      }
      return route.fulfill({ status: 200, contentType: contentType(rel), body: fs.readFileSync(f) });
    });

    let pcEverOpened = false;
    await page.exposeFunction('__otPcOpened', () => { pcEverOpened = true; });
    await page.addInitScript(`(() => {
      setInterval(() => {
        const el = document.getElementById('onetrust-pc-sdk');
        if (!el) return;
        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
        if (cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0) window.__otPcOpened();
      }, 100);
    })();`);

    await page.goto('https://www.marriott.com/default.mi', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(15000);
    const first = await snapshot(page);

    await page.goto('https://www.marriott.com/reservation/rateListMenu.mi', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(10000);
    const second = await snapshot(page);

    // Same-document route change — the originally reported trigger ("click the logo").
    await page.click('#site-logo').catch(() => {});
    await page.waitForTimeout(10000);
    const third = await snapshot(page);

    const activity = await sw.evaluate(() => new Promise((r) => chrome.storage.local.get({ stats: { recentActivity: [] } }, r)));
    const actions = (activity.stats?.recentActivity ?? []).filter((e) => /marriott/.test(e.site));

    // 1. The preference must be applied on the FIRST page, not eventually.
    const got = parseGroups(first.groups);
    const matches = Object.entries(mode.expected).every(([k, v]) => got[k] === v);
    if (!matches) {
      return { ok: false, detail: `page 1 groups ${JSON.stringify(got)} != expected ${JSON.stringify(mode.expected)}` };
    }
    // 2. It must not drift or be re-applied on later pages. A climbing interactionCount is
    //    OneTrust's own evidence that consent was written again.
    if (second.groups !== first.groups || third.groups !== first.groups) {
      return { ok: false, detail: `consent drifted across pages: ${first.groups} -> ${second.groups} -> ${third.groups}` };
    }
    if (second.interactionCount !== first.interactionCount || third.interactionCount !== first.interactionCount) {
      return { ok: false, detail: `re-applied on later pages: interactionCount ${first.interactionCount} -> ${second.interactionCount} -> ${third.interactionCount}` };
    }
    // 3. Never open a modal the site did not ask for, and never leave one on screen.
    if (pcEverOpened) return { ok: false, detail: 'opened the preference center — the site was not asking' };
    if (third.pc === 'VISIBLE' || third.banner === 'VISIBLE') {
      return { ok: false, detail: `left a surface on screen after the route change (pc=${third.pc}, banner=${third.banner})` };
    }
    // 4. Never recorded more than once. Zero is legitimate: Marriott's own default is
    //    all-categories-on, which IS the accept_all target, so on that mode there can be
    //    genuinely nothing to do — and claiming a "cookie eaten" for work that never
    //    happened would be the dishonest direction. The invariant that matters is that a
    //    single decision is never re-consumed on later pages.
    if (actions.length > 1) {
      return { ok: false, detail: `${actions.length} recorded actions (re-consuming a saved choice): ${actions.map((a) => a.method).join(', ')}` };
    }
    const recorded = actions.length ? `1 action (${actions[0].method})` : '0 actions (site default already matched)';
    return { ok: true, detail: `groups ${first.groups}; interactionCount steady at ${first.interactionCount}; no modal opened; ${recorded}` };
  } finally {
    await browser.close().catch(() => {});
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

(async () => {
  await ensureVendorAssets();
  const modes = argMode ? MODES.filter((m) => m.name.includes(argMode)) : MODES;
  if (!modes.length) { console.error(`No mode matching --mode=${argMode}`); process.exit(1); }

  console.log('marriott.com preference matrix (real OneTrust SDK + real domain config, real extension)\n');
  let failed = false;
  for (const mode of modes) {
    try {
      const r = await runMode(mode);
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${mode.name}  —  ${r.detail}`);
      if (!r.ok) failed = true;
    } catch (e) {
      failed = true;
      console.log(`FAIL  ${mode.name}  —  threw: ${e.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
})();
