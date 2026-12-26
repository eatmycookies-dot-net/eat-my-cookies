# CMP Impact Map

Use this document before making changes to understand which sites a code path touches,
and which sites to re-test after a change lands.

---

## File → CMP family → Sites affected

### Universal files (touch every site)

| File | When it runs | What it does |
|------|-------------|--------------|
| `content/tcf-interceptor.js` | `document_start` MAIN | Intercepts `window.__tcfapi` for GDPR TCF v2.2 |
| `content/gcm-injector.js` | `document_start` MAIN | Sets Google Consent Mode v2 defaults |
| `content/cmp-api-handler.js` | `document_idle` MAIN | Calls CMP JS APIs (OneTrust, Cookiebot, Didomi, etc.) |
| `content/dom-handler.js` | `document_idle` ISOLATED | CSS-selector fallback using `rules/cmps.json` |
| `content/heuristic.js` | `document_idle` ISOLATED | Text-pattern fallback for unrecognized banners |
| `content/main.js` | `document_idle` ISOLATED | Coordinator: loads prefs, routes to tiers, reports stats |

**Any change to these files can affect every site. Minimum retest set: one site per CMP family (see table below).**

**Manual settings/open invariant (added August 8, 2026):** If the user clicks a footer or privacy/settings link to inspect a CMP surface, automation must stand down. `content/main.js` records a short-lived `__emc_manual_consent_open__` marker for trusted user clicks on cookie/privacy/settings/preferences/choices openers, and the coordinator plus ConsentManager, Sourcepoint, and AppConsent frame handlers check that marker before taking action or reporting a count. Retests for any CMP handler that can reopen settings should prove that a manual opener remains inspectable and does not create another recent activity entry.

**"Short-lived" was not actually short (fixed 2026-08-10).** `MANUAL_CONSENT_SUPPRESS_MS` is 120000 (2 minutes) — reported by a user unable to iteratively test the Fides work above: every reload-and-retest cycle where they clicked a privacy link to check state re-armed a fresh 2-minute lockout, since the check was a blind timer with no awareness of whether the manually-opened panel was still actually open. Verified live this wasn't a logic bug in the expiry check itself — seeding a genuinely stale (130s old) marker and loading the page correctly cleared it and applied consent normally — the problem was that a full page reload doesn't invalidate the marker early even though it destroys whatever panel was open along with the rest of the old document.

Fixed in `content/main.js` (the only one of the four duplicated copies of this guard that matters for Fides, since its UI renders in the top frame, not an iframe) by stamping each marker with `CURRENT_PAGE_LOAD_ID` — a fresh random value generated once per content-script injection (i.e. once per navigation) — and treating a marker whose `pageLoadId` doesn't match the page currently running it as proof a reload happened since, clearing it immediately regardless of how much of the 120s window remains. A marker set and checked within the *same* page instance still gets the full window, preserving the original protection for someone genuinely still reading the panel. Live-verified: a marker seeded with a foreign `pageLoadId` at 0ms old (simulating "set by a page instance before this reload") was correctly ignored and consent applied normally, despite being nowhere near the 120s timestamp threshold. Also added proactive self-cleanup (a `setTimeout` at mark-time) so the stored marker doesn't visibly linger in storage inspection long after it's stopped mattering, even on an idle page where nothing re-checks it.

**Deliberately not applied to the other three duplicated copies** (`sp-frame-handler.js`, `cm-frame-handler.js`, `appconsent-frame-handler.js`) — those run inside cross-origin iframes for other CMP families. A per-load ID generated independently inside each iframe's own script would never match one stamped by the top frame's `main.js` (different execution contexts generate different random values even for the exact same navigation), so copying this pattern there naively would defeat the guard entirely rather than fix it. Making it work correctly across frames would need the marker's page-load identity mediated through the background service worker (which does have visibility into top-level tab navigation), which is real, separate scope — those three still use the flat 120s timer for now.

**`wasHandledForCurrentPage()` marker had no notion of page-load identity (fixed 2026-08-12).** Found while investigating a user's report that revisiting diariomotor.com's homepage after a successful run showed a fresh banner that the extension then failed to handle. `content/main.js`'s `handledKey()` is scoped to `site:pathname:preferenceSignature`, and `sessionStorage` (used so the marker survives the async retry/watcher loops within one page instance) persists across reloads/navigations within the same tab by design. A site that legitimately re-shows its banner/wall on every navigation to the same path — confirmed live on diariomotor.com, see the "Clickio" section below — has no way to distinguish "still the same page instance" from "a real navigation happened, this is a fresh banner," so the very first successful run permanently blocked every later attempt for the rest of the tab's session (no reload could ever clear it, unlike the 15s `isFlowCoolingDown` cooldown or the already-fixed 2-minute manual-consent-open marker). Fixed the same way the manual-consent-open marker already was on 2026-08-10: `markHandledForCurrentPage()` now stamps the stored marker with `CURRENT_PAGE_LOAD_ID` (the same module-scope value already used for that fix — one fresh value per content-script injection, i.e. per real navigation including a same-URL reload), and `wasHandledForCurrentPage()` treats a marker whose `pageLoadId` doesn't match the page currently running it as stale and clears it, rather than letting it block a genuinely new page load. A marker set and checked within the *same* page instance (repeated watcher/retry calls with no navigation in between) is unaffected — verified with an isolated logic check across two simulated page loads sharing one `sessionStorage`. This function is called from 6 places across `main.js` (the coordinator's own gate, Shopify/OneTrust/other retry-watcher loops); the fix only changes behavior across a real navigation boundary, never within one page instance, so none of those callers' existing "don't re-handle within this page" behavior changes.

**One reported action per page load (added December 14, 2026).** `reportAction()` now returns early (`deduped: true`) when `wasHandledForCurrentPage(actionSignature)` is already true. Found on volvocars.com through the EU VPN: the MAIN-world OneTrust result (`resync` or `ccpa`) and the DOM handler, which dismissed a late-rendered banner, each reported, so one consent counted as two eaten cookies. The marker is set only inside `reportAction()` itself and is stamped with `CURRENT_PAGE_LOAD_ID`, so the change affects only a second report from the same document. A reload-on-save site still reports once per load, the same as before. Universal: retest any flow that reports from more than one tier.

**Focus left stranded on the last-clicked button after handling (fixed 2026-08-12).** Reported by a user testing `peterborough.gov.uk/cookies` (Cookie Control by Civic): after the extension finished, keyboard focus was left on the settings-opener button in the bottom-left corner instead of returning to wherever it was before the extension started clicking around. `dom-handler.js`'s low-level click dispatch (`dispatchNativeClick`/`dispatchSyntheticClick`) calls `el.focus()` before every click across every CMP family, by design — many sites' own click handlers only fire correctly for a focused, trusted-feeling interaction — so removing that would be a much larger, riskier change than what this bug actually needed. Fixed instead by capturing `document.activeElement` once before `tryCMPs()`'s per-CMP dispatch loop runs (renamed to `tryCMPsCore()`) and restoring it once in a `finally` block after the loop finishes, regardless of which CMP branch handled the site or how many intermediate clicks happened along the way — mirroring the existing `captureScrollPosition()`/`restoreScrollPosition()` pattern already used for OneTrust's more aggressive scroll-locking modals, but scoped to the whole dispatch rather than one CMP family. When nothing meaningful was focused beforehand (the common case — `<body>`, the page's default), the last-clicked element is blurred instead, releasing focus back to the neutral default rather than leaving it stranded. This is a `dom-handler.js` universal-file change (touches every CMP family that function dispatches to — OneTrust, Clickio, CookieYes, CookieHub, Truendo, Cookie Control by Civic, and everything else in `tryCMPsCore()`'s branch list) but purely wraps the existing dispatch in `try`/`finally`; no per-CMP branch logic changed. Live-verified via the real extension across `peterborough.gov.uk`, `help.uis.cam.ac.uk`, `childrenscommissioner.gov.uk` (Cookie Control by Civic), `diariomotor.com` (Clickio), `emeablog.msasafety.com` (CookieYes), `truendo.com` (Truendo), `monday.com` (CookieHub), and `cnbc.com` (OneTrust) — focus correctly lands back on `<body>` (or the prior element) in every case, no regressions. Not applied to `cmp-api-handler.js` (MAIN-world CMP API dispatch) or the iframe frame-handlers (`sp-frame-handler.js`, `cm-frame-handler.js`) — those have a much more re-entrant, multi-timer dispatch model without a single clean entry/exit point to wrap, and no report of the same symptom there yet. Sourcepoint's iframe-based flow (`Der Spiegel`) was spot-checked and is unaffected either way, since its clicks happen inside the iframe's own document, never touching the top frame's focus.

### CMP-scoped files (touch one CMP family)

| File | CMP / Sites affected |
|------|---------------------|
| `content/sp-frame-handler.js` | Sourcepoint: NYT, Wired, Spiegel, Guardian, FT |
| `content/cm-frame-handler.js` | ConsentManager: DW |
| `content/appconsent-frame-handler.js` | AppConsent |
| `rules/cmps.json` | All DOM-handler CMPs (see CMP family table) |

### Site-specific files (touch exactly one site)

| File | Site |
|------|------|
| `content/bbc-sourcepoint-hook.js` | bbc.com |
| `content/bbc-preferences.js` | bbc.com |
| `content/latimes-privacy.js` | latimes.com |
| `content/latimes-interstitial.js` | latimes.com |
| `main.js` → `handleGuardian*` | theguardian.com, support.theguardian.com |
| `main.js` → `handleFT` | ft.com |
| `main.js` → `handleItau` | itau.com.br (OneTrust blocked for this host in `HOST_RESTRICTIONS`, so this flow is the only owner) |
| `main.js` → `handleDW` | dw.com, bernstein-sanitarios.pt |
| `main.js` → `handleEuronews` | euronews.com |
| `main.js` → `handleLeMonde` | lemonde.fr |
| `main.js` → `ACCEPT_OR_WARN_SITES` | repubblica.it, lefigaro.fr, 20minutes.fr, abc.es, lavanguardia.com, corriere.it, ilsole24ore.com, lastampa.it, ilmessaggero.it |

---

## CMP family → Sites

Use this to understand which sites share the same code path and will behave similarly
(or break together) when a CMP handler changes.

### OneTrust
**Handler files:** `cmp-api-handler.js` (Tier 2) + `dom-handler.js` + `rules/cmps.json`

| Site | Region | Mode | Special notes |
|------|--------|------|--------------|
| `reuters.com` | US/global | GDPR + USNat | Automation-covered |
| `forbes.com` | US/global | GDPR + USNat | Automation-covered |
| `bloomberg.com` | US/global | GDPR + USNat | Automation-covered |
| `theverge.com` | US/global | OneTrust + LiveRamp Launchpad | Live fingerprint on Sunday, July 19, 2026 found OneTrust SDK assets plus Launchpad / LiveRamp privacy scripts. The current non-VPN automation run recorded `dom:onetrust:ccpa`, so do not assume the older Sourcepoint path is still active here. |
| `fifa.com` | US/global | GDPR banner + hidden preference center | Targeted custom-mode e2e added June 20, 2026. The homepage can show a simple top-level OneTrust shell while the full category PC remains hidden in the DOM. |
| `kpmg.com` | US/global | GDPR banner + PC2 preference center | Targeted custom-mode e2e added June 24, 2026. The PC footer exposes both `Submit All Preferences` and `Agree & Proceed`; generic save selection must choose the submit/preferences button and treat agree/proceed as accept-style text. KPMG can also reopen the PC after consent is written, so the shared post-save settle watcher must close or visually hide stale OneTrust surfaces after save. |
| `cnbc.com` | US | CCPA settings flow | Validated May 12, 2026 in headed Chromium e2e for `reject_all` and `accept_all + ccpaDoNotSell=true`. Important behavioral note: the top-level banner often shows `Continue`, but that button only dismisses the shell. The real opt-out path is the visible `Your Privacy Choices` opener into the OneTrust privacy center. |
| `volvocars.com` (`/de/`, `/us/`) | DE / US | GDPR banner; German category labels | December 14, 2026: the old `/en/` test URL was a 404. DE labels C3 "Funktionale Cookies", which the English-only category regex used to send to "uncategorized" (rejected in custom). `desiredOneTrustEntryState` (both worlds) now matches labels in every supported banner language; see "OneTrust category matching" below. This is shared: retest the full OneTrust set. |
| `nbcnews.com` | US | CCPA settings flow | Validated May 13, 2026 in headed Chromium e2e for `reject_all + ccpaDoNotSell=true` and `accept_all + ccpaDoNotSell=true`. Important behavioral note: unlike CNBC, NBC News should use the visible `Your Privacy Choices` entry into the OneTrust privacy center without the CNBC-specific reload-on-save path. |
| `cwtv.com` | US only | No banner; footer-only tab-layout PC with `SSPD_BG` | Added December 14, 2026. The footer reopen hook is a bare `<li class="ot-sdk-show-settings">`, and the tab layout puts each toggle outside its menu row, so `oneTrustCategoryToggles()` finds no rows. `openOneTrustPreferenceCenter` now returns early when `oneTrustPreferenceCenterIsUnactionable()` (a populated PC with no category rows and no reject/accept/allow-all button): opening it could only fight the MAIN-world save. Treating the input as its own row was tried and reverted, because the DOM and MAIN-world writes then fought each other (interactionCount 15, every group on). Generic changes that ship with it: the manual-open guard now counts OneTrust reopen hooks (`.ot-sdk-show-settings`, `#ot-sdk-btn`, `.optanon-show-settings`) on any element as a manual open, and `runDOMHandler`'s `checkOnce` stands down once a manual open is recorded. That second change stops the DOM watcher from auto-saving a PC the user opened themselves on the reload after a save. Retest: the full OneTrust set, both with and without VPN. |
| `schwab.com`, `client.schwab.com` | US | CCPA settings flow + logged-in client surfaces | Validated May 28, 2026 in live manual browser sessions. `www.schwab.com` resource pages use a OneTrust privacy-choice modal with the `SPD_BG` toggle. `client.schwab.com` also matters to OneTrust/ConsentManager changes because false-positive generic automation previously redirected the logged-in account summary page into `/secured/agreements*`. |
| `disney.com` | US | USNat/CCPA only | In `MAIN_WORLD_ONLY_SITES`. USNat handler: `RejectAll()`/`Accept()` commits consent to cookie, then tries Submit click, falls back to DOM removal if modal persists (isTrusted check confirmed as root cause). Human-validated May 2026. |
| `espn.com` | US | USNat/CCPA only | In `MAIN_WORLD_ONLY_SITES`. Same Disney-family modal and handler path. Human-validated May 2026. |
| `nike.com` | US | USNat/CCPA only | In `MAIN_WORLD_ONLY_SITES`. Dedicated MAIN-world handler in `cmp-api-handler.js` handles `/guest/settings/do-not-share-my-data`: waits for `#a11y-do-not-share`, clicks the checkbox (triggers React `onChange` → sets `ni_c=1PA=0` client-side). E2E-validated May 2026 for `reject_all`. Opt-in reversal not automatable (Nike's React component does not propagate the cookie update for programmatic unchecks). |
| `ft.com` | EU/UK | GDPR | Blocked in `HOST_RESTRICTIONS` for reject — iframe handler takes over |
| `lemonde.fr` | EU | GDPR | Blocked in `HOST_RESTRICTIONS` for reject — site-specific handler takes over |
| `bbc.com` | Global | GDPR + USNat | In `EXPLICIT_ONETRUST_CONTROL_HOSTS`; document-start cookie path preferred |
| `marriott.com` | US | CCPA footer-only, no on-screen banner | Next.js SPA (`window.__NEXT_DATA__`). No banner ever renders for a normal US visit — OneTrust silently defaults consent to all-on, and the only surface is the persistent `#ot-sdk-btn` ("Tracking Preferences"/"Your Privacy Choices") footer link. Investigated 2026-09-05 after a user report of the modal repeatedly opening and auto-closing 4-5 times per page load on `reservation/rateListMenu.mi`. See the dedicated write-up below. |
| `fellowproducts.com` | US + EU | CCPA panel (US) / GDPR banner (EU), reload after save | Investigated 2026-12-13. The site reloads the page after any consent save. On the reloaded page the cookie already held the choice but no preference-center rows existed, so `dom-handler.js`'s `oneTrustConsentAlreadySatisfied` could never pass and the DOM handler reopened the preference center from the footer `#ot-sdk-btn` link on every load, leaving it open (reproduced on the pre-change build, with and without VPN). Fixed by `oneTrustRecordedConsentAlreadySatisfied`, which judges the saved cookie when no toggles are rendered — only when every recorded group is a standard id (`C0001`–`C0005` or `_BG`), so numeric/vendor ids (marriott.com, cnbc.com) keep the old answer. Also in `REJECT_RELOAD_GUARD_HOSTS` so the report survives the reload. Side effect found on mlb.com: the bulk `RejectAll()`/`Accept()` resync used to report nothing, which the redundant reopen had hidden; it now dispatches `cmp_api:OneTrust:resync` like the per-category resync. OneTrust set rerun with and without VPN against the pre-change build: no regressions. |

**Trigger for USNat direct path (new `executeOneTrustUSNatDirect`):**
OneTrust is detected + no privacy-center opener button exists + visible toggles are present directly on the modal.
This path is active for US CCPA opt-out notices where the banner shows a toggle + Submit directly (not behind a settings panel).

**Separate Versant / CNBC-family note (added May 2026):**
These are not the same as the Disney-family USNat direct-toggle flows.
On CNBC, the homepage can start on a top-level OneTrust shell with:
- visible `Continue`
- visible `Your Privacy Choices`
- hidden settings toggle markup already present in the DOM

What matters:
- `Continue` dismisses the shell; it is not the opt-out entry
- `Your Privacy Choices` opens the real OneTrust privacy-center flow
- the correct routing condition is `ccpaDoNotSell !== false`, even when `globalPreference === 'accept_all'`
- already-open settings state must be treated as actionable without requiring another opener click
- live validation for this family should use headed Chromium, because headless shell produced false negatives where the extension coordinator never bootstrapped on the page (`emcPref` stayed unset)

**Custom-mode routing rule (added June 20, 2026):**
When a OneTrust surface exposes real category controls, `custom` must route through the shared
preference-center flow (`handleOneTrustCustom` / `executeOneTrustCustomFlow`). Host-scoped sets
may tune follow-up behavior such as DOM preservation, confirm skipping, or DOM sync, but they
must not decide whether custom mode is supported at all. FIFA exposed the bug here: collapsing
`custom` to raw `RejectAll()` wrote a reject-style cookie, left the visible shell untouched,
and skipped the real category mapping.

**Separate Schwab note (added May 28, 2026):**
Schwab exposes two distinct risk surfaces that should be kept in mind when changing generic handlers:
- `client.schwab.com/app/accounts/summary/` is not a consent flow, but broad generic frame heuristics can still break it by auto-clicking footer/legal UI and sending the user into `/secured/agreements*`
- `www.schwab.com/resource/amendment-to-account-agreements#` does expose a real OneTrust `Your Privacy Choices` CCPA modal, and that modal uses the `ot-group-id-SPD_BG` toggle plus `Confirm My Choice`

What matters:
- Schwab's public privacy-choice flow belongs in the dedicated OneTrust CCPA privacy-center path, alongside other `ccpaDoNotSell`-aware settings flows
- Schwab's logged-in client pages should not be treated as generic CMP surfaces just because footer/legal links mention agreements or privacy
- changes to `cm-frame-handler.js`, `cmp-api-handler.js`, `dom-handler.js`, or other generic click fallbacks should be spot-checked on both `client.schwab.com` and `www.schwab.com`

**Sites also likely using OneTrust (from Priority 1 CCPA targets, not yet validated):**
`walmart.com`, `target.com`, `foxnews.com`, `homedepot.com`

### Sourcepoint
**Handler files:** `sp-frame-handler.js` (primary, in-iframe) + `cmp-api-handler.js` (secondary, page-level hook)

| Site | Region | Special notes |
|------|--------|--------------|
| `spiegel.de` | EU | Still genuinely Sourcepoint. Consent-or-pay wall with per-category privacy-manager reject — fixed August 8, 2026, see live drift note below |
| `theguardian.com` | Global | USNat via `_sp_.usnat.postRejectAll`; dedicated handler. Some editions/sections (e.g. `/europe`) serve an EU consent-or-pay wall with no free reject option — see live drift note below (2026-08-09) |
| `ft.com` | EU/UK | Cross-origin iframe; dedicated page-level opener + frame handler |
| `ft.com` | US | No banner; footer "Do Not Sell" link opens `consent-manager.ft.com/us_pm/` | Investigated 2026-12-14 (pre-existing on the pre-change build). The frame handler treated FT's own default `FTConsent` cookie as "already saved", so it never clicked and left the manager open; the page opener also clicked the footer link before FT relabelled it from "Manage Cookies", which opens the GDPR manager (no US effect). Now: `handleFT` waits for the relabelled link or the EU notice, the frame handler judges progress against a baseline and drives the US switch through its `span.off`/`span.on` segment (the switch button ignores direct clicks), and `trackFTOutcome` baselines when the frame shows. `tests/validate.js` passed the broken build too because it trusts the report, so check `sellorshareOnsite` after reload when retesting. |

**Live drift note (added July 19, 2026):**
Do not treat `theverge.com` as a current Sourcepoint regression target without re-probing the live page first. A targeted live fingerprint on Sunday, July 19, 2026 found OneTrust SDK assets plus Launchpad / LiveRamp privacy scripts, and the automated US run recorded `dom:onetrust:ccpa`.

**Live drift note (added August 8, 2026):** Two separate live-site changes on the same day, neither caused by a code change here — this is exactly the class of regression the CMP family drift check (see "CMP family drift detection" below) now catches automatically instead of relying on a maintainer noticing.
- `nytimes.com`: a live VPN/CCPA-path probe found the first-layer banner served by **Fides** (`fides-reject-all-button`, `.fides-banner-button` classes), not Sourcepoint. **Real Fides support shipped 2026-08-09 — see the dedicated "Fides" section below.** `wired.com` had drifted to Fides the same way and is covered by the same fix.
- `spiegel.de`: still genuinely Sourcepoint (confirmed via live DOM inspection of the actual `sp-spiegel-de.spiegel.de` iframe), but the first-layer banner changed to a consent-or-pay wall (`Consent and continue` / `Subscribe now` / `Preferences` — `sp_choice_type_11` / `9` / `12`) with **no direct Reject All control** (no `sp_choice_type_REJECT_ALL`, no `data-sp-action="REJECT_ALL"`). Rejecting requires clicking "Preferences", which opens a *separate* `privacy-manager` iframe that uses per-category `Accept`/`Reject` button pairs instead of a bulk reject-all control.

  **Fixed August 8, 2026.** Three separate, layered issues had to be fixed together (not a Sourcepoint-wide behavior change — see the shared-function caution in `AGENTS.md`):
  1. `isSPFrame()`/`hasConsentSignals()` were checked once, synchronously, at `document_idle` — before Sourcepoint's own JS had rendered anything on this custom CNAME domain (`sp-spiegel-de.spiegel.de` doesn't match `isSourcepointHost()`'s hostname fast path either), so the frame gave up permanently with no retry. `run()` now polls both checks for up to 6s before giving up — a no-op for every site where these already resolve immediately, since the retry loop's body never executes in that case.
  2. `rejectFromPrivacyManager()` only knew how to click a bulk `.sp_choice_type_REJECT_ALL`. It now falls back to a new `rejectAllPrivacyManagerCategories()` when no bulk control is found: the Reject button is structurally the *last* button in each `.pur-buttons-container` pair, which holds regardless of page language ("Reject"/"Ablehnen"/etc. — confirmed by direct comparison of English and German-locale DOM dumps), so this doesn't need per-locale text matching. It also now waits for the purpose list to actually render before giving up, same rendering-timing issue as (1) one level deeper.
  3. Clicking Save can trigger a full page reload, which destroys the frame's JS execution context mid-flight — anything scheduled to run *after* that point (including the success report) is silently dropped, no error, no catch block runs. The fix reports success *before* clicking Save, once category rejection and a genuinely visible Save control are both confirmed, rather than after a post-click dismissal check that a reload can make unreliable.

  Also uncovered and fixed two unrelated, pre-existing bugs in `tests/validate.js` itself while chasing why the *test* wouldn't reflect the fix even after (1)–(3) landed: `readStatsSnapshot()`'s fallback tried to read `chrome.storage` from `chrome-extension://invalid/`, which never becomes a real extension context, so it silently returned hardcoded zero stats whenever the service worker wasn't visible via `serviceWorkers()`. And real system Chrome — which the harness's headed path tried first — never exposes that service worker at all *and* blocks (`net::ERR_BLOCKED_BY_CLIENT`) direct navigation to the extension's popup/onboarding pages under Manifest V3, so `writePreferences()`'s fallback couldn't work either: preferences silently never got written, and every headed real-Chrome run did nothing for the rest of the suite regardless of what site was under test. Playwright's own Chromium channel doesn't have either gap, so the harness now prefers it over real Chrome.

  **Accept All fixed August 8, 2026 (found after (1)–(3) above, via manual real-Chrome testing on this site's consent-or-pay wall — reject/custom worked but Accept All did not dismiss the banner).** Two more separate, layered bugs, both isolated to this site via host-gating rather than changed shared-default behavior:
  4. `isUSNat`'s framework-classification regex (`/sell|sharing.*personal/i`) used an unbounded `.*` between "sharing" and "personal" that spanned this page's *entire* text content, false-matching unrelated GDPR marketing copy elsewhere on the page (e.g. "personalized advertising" in one sentence, "No sharing of your data" in a wholly unrelated one) and misclassifying this GDPR-only banner as USNat. That routed Accept All's click through `USNAT_ACCEPT` selectors, which don't include `.sp_choice_type_11` (this site's actual Accept control), so nothing was ever clicked. Fixed with a bounded, word-boundaried regex (`/\bsell(?:ing|s)?\b|\bsale\b|shar(?:e|ing)[\s\S]{0,40}personal/i`) — this is a shared-function change (`isUSNat` runs on every Sourcepoint frame), verified with a standalone sanity check against known USNat and GDPR sample text, plus a live re-run confirming real (non-zero) TC consent strings on outgoing ad-partner requests, plus regression passes on `ZEIT` (GDPR/EU) and `The Guardian (US/CCPA)` (genuine USNat, though Guardian routes through its own dedicated handler rather than this shared path). Live re-verification against another real USNat site on the shared generic path was blocked by unrelated CMP drift (`nytimes.com` and `wired.com` have both migrated to Fides — see the drift note above) and an anti-bot wall (`arstechnica.com`), not by this change.
  5. Even after (4) fixed the click itself, the activity report was still silently lost: this site's SP consent iframe self-destructs (is removed from the DOM) within ~1s of a successful Accept click. The report was being sent *after* `waitForDismissal()` confirmed the banner was gone, but that confirmation polls via `setTimeout` inside the same iframe's JS context — once the iframe is torn down that context is discarded mid-poll, and the pending report call never resumes. Real consent was reaching Sourcepoint's backend (confirmed via non-zero TC strings in ad-partner network requests) but our own `stats` recorded nothing. Fixed the same way as (3): report *before* the action that can trigger teardown, not after. Since `tryClick()` dispatches its click immediately, it was split into `findClickTarget()` (locate + validate visibility, no click) and `tryClick()` (calls `findClickTarget` then clicks) — a behavior-preserving refactor used by every caller — so this site's Accept path can report first, then dispatch the click, host-gated to `site === 'www.spiegel.de' && !isUSNat && accept` rather than changing report ordering for any other site.

  **Reject/Custom save delay fixed August 8, 2026 (user-reported: ~5s to save, "ideally 2 seconds max").** Timed the flow end-to-end with a live instrumented Playwright run (network events, MutationObserver on the privacy-manager frame's DOM, timestamped against the moment the purpose list finished rendering). Sourcepoint's own rendering was never the problem — the first-layer banner, the privacy-manager iframe load, and its 7-row purpose list all finished in under 1 second combined. The delay was ~5.8 seconds of complete, measured DOM inactivity immediately after the purpose list rendered, with every reject click landing back-to-back the instant that gap ended — a strong signal the extension itself was stuck waiting on something, not the CMP.
  6. Root cause: `hasVisibleSelector()` (used by `waitForAny()`, which `rejectFromPrivacyManager()` awaits before acting) checked only `document.querySelector(sel)` — the *first* DOM match — not every element matching a selector. Sourcepoint renders one `.pur-buttons-container` per purpose row, and the first one in DOM order was a locked/essential category with a `0×0` `getBoundingClientRect()` (confirmed live), even while all 6 other rows were fully visible and interactive. `hasVisibleSelector()` latched onto that one unrepresentative match, reported "nothing visible yet," and `waitForAny()` polled its entire 6-second timeout budget before `rejectFromPrivacyManager()` proceeded regardless — a delay attributable to nothing, since the elements it needed had already been ready the whole time. Fixed by checking every element returned by `document.querySelectorAll(sel)` instead of stopping at the first match; this is a strict correctness fix (a selector that previously reported visible via its first match still does, so no caller can regress) and applies to every caller of `hasVisibleSelector()`/`waitForAny()`, not just this site. Re-verified live: the privacy-manager frame now opens and reloads (save complete) in well under 1 second, down from ~6 seconds; regression-passed on `ZEIT` and all three Der Spiegel `tests/sites.json` entries (reject, accept, custom).

  Both fixes added standing regression coverage: `Der Spiegel (Accept)` and `Der Spiegel (Custom)` entries in `tests/sites.json`, alongside the existing default (reject) entry. Custom currently exercises the identical `rejectFromPrivacyManager()` code path as reject — Sourcepoint's GDPR privacy-manager handling in this codebase does not read `categoryPreferences` at all, so there is no genuine per-category distinction yet for this CMP family. CCPA/USNat testing does not apply to this site: it is GDPR-only for EU visitors (same reasoning as why `The Guardian (EU/GDPR)` has no CCPA variant in `tests/sites.json` — only Guardian's separate US-region entries do).

  While fixing the delay above, two more real, narrower bugs surfaced and were fixed the same day, both kept in `rejectAllPrivacyManagerCategories()`:
  7. Purpose rows fade in with a staggered per-row animation rather than all becoming interactive at once — confirmed live via a MutationObserver: some rows' Reject buttons were still non-visible for over a second after sibling rows' buttons already were. The single `isVisible()` check per row (no wait/retry) could silently skip whichever categories hadn't finished animating in yet, meaning "reject everything" could previously leave some categories at whatever their unclicked default state was instead of actually rejecting them — verified this was a real (if narrow) gap by re-running with the fix in place and confirming, via the actual outgoing consent save payload (not just the UI), that the correct purposes report `consent:false`. Fixed with a per-element `waitForElementVisible()` retry (2s budget) before each click, and a `waitForStableCount()` wait for the purpose-row count itself to settle before iterating (the earlier delay fix made `waitForAny()` return almost immediately, which could otherwise catch the row list mid-render, before every row had even been added to the DOM).
  8. **Attempted and reverted: category-aware Custom support.** Built a host-gated `applySpiegelCustomPrivacyManagerCategories()` that mapped this site's 7 purpose rows (matched by their rendered German/English text, since Sourcepoint exposes no stable purpose ID reachable from this frame) to `functional`/`analytics`/`advertising`, confirmed the UI visually updated correctly per row (`aria-pressed` matched intent). But inspecting the actual outgoing save network payload (`wrapper/v2/choice/gdpr/1`, `pmSaveAndExitVariables.categories`) showed every custom purpose saved as `"consent":true` regardless of which ones had their Reject button clicked — the visible click state does not reliably reflect what Sourcepoint's own internal (likely React-managed) state machine actually persists for these custom purposes when driven via synthetic DOM events. Shipping that would have been worse than the status quo: it would look like granular consent was honored while silently over-sharing. Reverted back to Custom = full reject (matching Reject's existing behavior, which *was* independently verified correct via the same payload-inspection method: it correctly reports `consent:false` for the purposes it controls and omits the rest rather than misreporting them). Real category-aware Custom support for this site would need a fundamentally different approach — most plausibly calling Sourcepoint's own consent-management JS API directly (if one is exposed on `window` in the right frame) rather than simulating clicks — not a bigger version of the same DOM-click strategy.

**Live drift note (added 2026-08-09): Guardian US CCPA proactive sync, accept_all + ccpaDoNotSell hybrid, EU consent-or-pay wall, and a critical generic-selector safety fix.**

- **US CCPA "Do Not Sell or Share" not applying.** Root cause: the only automatic mechanism (`_sp_.usnat.postRejectAll`) only fired when an interactive banner happened to be visible, but Guardian's CCPA experience for most US visitors is a footer link only ("US resident - Do Not Sell or Share") with no banner shown. Added `syncGuardianUsNatConsent()` in `cmp-api-handler.js` (mirrors the existing OneTrust proactive-sync pattern), wired into `startGuardianRetryLoop()`'s interval so it runs even with no banner present. Deliberately does not report/count, matching the OneTrust precedent, to avoid cluttering the activity log on every SPA page transition. Live-verified: with `ccpaDoNotSell` on, the real footer panel now shows the Sourcepoint toggle opted out (`aria-checked="true"`), previously opted in regardless of the setting.
- **`accept_all` + `ccpaDoNotSell=true` hybrid left the banner open.** User report: "Accept All didn't dismiss the banner in the US... should have clicked on the do not sell options... Accept all without do not sell worked well." Root cause: `handleGuardianAcceptFrame`'s plain close/accept button path never touches the USNat toggle at all, so it silently can't resolve the panel when the user also wants to stay opted out of sale — only the toggle-aware save path (`applyGuardianSupportPrivacyChoice`) can. Added a leading branch in `handleGuardianAcceptFrame(site, preference, wantsUsNatOptOut)`: when `wantsUsNatOptOut` and the privacy manager is open, route through the toggle-aware save (`accept_optout` mode) first. Confirmed live that the underlying `.pm-toggle`/switch-container markup is the same on both Guardian hosts, unlike the plain-accept path, which stays `support.theguardian.com`-only since it was never observed to fail on `www.theguardian.com`.
- **EU consent-or-pay wall, reproduced live on `theguardian.com/europe`.** With a Europe VPN session, this page (unlike the plain GDPR banner elsewhere) offers only "Accept all" or "Reject all and subscribe" (€5/month, `sp_choice_type_9`) — no free reject path.
  - **Critical finding:** this wall's own reject-labeled button has `title`/`aria-label` = "Reject all and subscribe", which the *existing generic* Sourcepoint fallback selectors `[aria-label*="Reject All" i]` and `button[title*="Reject All" i]` in `sp-frame-handler.js` (used across every Sourcepoint site's reject flow, not Guardian-specific) matched via plain substring — confirmed live via a direct `document.querySelector` check in the real iframe (`matched: true`). Before this fix, a reject/custom preference could have caused the extension to auto-click into a paid subscription flow. Fixed with a `PAID_ACTION_TEXT_RE` regex and `looksLikePaidAction(el)` guard, applied inside the shared `findClickTarget()` chokepoint (used by essentially every accept/reject click across every Sourcepoint site) and inside `rejectAllPrivacyManagerCategories()`'s per-row loop. This is a hard behavioral rule, not a Guardian-specific carve-out: no Sourcepoint site's generic reject path may ever click a button whose own text signals payment, regardless of which selector matched it. Live re-verified after the fix on `theguardian.com/europe` with `reject_all`: wall stays up, subscribe button untouched, zero page navigations, and — because nothing was clicked — no false "rejected" stats entry was written either.
  - `www.theguardian.com` (non-`support` host) has no free-reject click flow wired up at all — only `support.theguardian.com` has a real reject handler (`handleGuardianSupportRejectFrame`); the generic host previously just returned early doing nothing for `reject_all`/`custom`, silently, on every page load. Since the pay-wall's "reject" control is now reliably detectable as paid-only via `looksLikePaidAction`, added `guardianRejectIsPaidWallOnly()` + `reportGuardianPaidWallUnsupported()`: when the only visible reject-labeled control is the paid upsell, report it through the same `REPORT_UNSUPPORTED_SITE` path `ACCEPT_OR_WARN_SITES` uses for other consent-or-pay walls (`repubblica.it`, `abc.es`, etc.), with `allowAcceptOverride: true` so the user can still choose to accept from the popup. Live-verified: `chrome.storage.local.unsupportedSites` now records an honest reason for `www.theguardian.com` after visiting the wall with `reject_all`, instead of the previous silent no-op with no explanation. This does not add a generic free-reject click flow for `www.theguardian.com` — that remains explicitly out of scope pending evidence a real free reject control exists on any Guardian page under this host, to avoid reintroducing the reload issues the MAIN-world-only comments on `handleGuardianAcceptFrame` already document.

### Fides
**Handler files:** `cmp-api-handler.js` (Tier 2 — API-only for the non-TCF path, real button clicks for the TCF/GDPR path) + `rules/cmps.json` (detection only, no declarative actions)

| Site | Region | Special notes |
|------|--------|--------------|
| `nytimes.com` | US/global | Drifted from Sourcepoint — see the Sourcepoint drift note above. Non-VPN/US: one real actionable `opt_out` notice (`targeted_advertising_gpp_us_national`), no visible banner. EU/VPN: full TCF experience, real on-screen banner with Reject All/Accept All/Manage Preferences all present directly — see the TCF fix below. |
| `wired.com` | US/global | Same migration. Non-VPN/US: every notice is `consent_mechanism: "notice_only"` (pure disclosure, nothing actionable) — a legitimately empty case, not a bug. EU/VPN: full TCF experience, but the on-screen banner offers only Accept All + "Your Privacy Choices" — no direct Reject All until that's opened. See the TCF fix below. |
| `ethyca.com` | EU/VPN-gated | **Site has since changed — the 2026-08-09 "dev/demo, no banner ever renders" note below no longer applies.** Re-investigated live 2026-08-11 after a user screenshot showed a real, on-screen `#fides-banner-container` (component `banner_and_modal`, `tcfEnabled: false`) with genuine `Opt out of all`/`Opt in to all`/`Manage preferences` buttons using the exact same classnames this codebase already targets (`.fides-reject-all-button` etc.) — confirmed reproducible only under VPN (EU-gated experience), not from a plain US session. See the two fixes below; both are generic, not ethyca.com-specific. |
| `lush.com` (`/de/en`) | `de` from anywhere | Added December 14, 2026 (drifted from Portal Cookie Banner). Non-TCF `banner_and_modal`. Three generic changes: (1) a non-TCF banner takes the exact-notice API path when the user wants custom, or accept with Do Not Sell, and the TCF click path otherwise; TCF sites always click. (2) `FIDES_ADVERTISING_RE` now includes `marketing`. (3) After the API write, `closeFidesBannerAfterApiConsent` waits for the slide-in to finish, opens Manage preferences, and clicks the modal's own Save (single native clicks; banner close button as fallback). The extension does not hide the banner itself. Retest: the Fides set (NYT, Wired, Ars) with and without VPN. The Wired/Ars VPN "banner still visible" FAILs reproduce on the pre-change build too. |

**Added 2026-08-09.** `nytimes.com` and `wired.com` had both silently migrated from Sourcepoint to Fides (ethyca/fides, open source) with zero handler in this codebase — the CCPA/opt-out path was falling back to `heuristic.js`'s generic text-match fallback, which has no category awareness and never runs for `custom`. Built as generic Fides detection (`window.Fides` + CSS namespace, in `rules/cmps.json`), not a per-site branch, so it covers any other site running Fides too.

Live-verified API shape before writing any code (this codebase's `window.Fides` assumptions had never been checked against a real deployment):
- `window.Fides.updateConsent({ consent: { <notice_key>: boolean, ... } })` is the real, documented API. Confirmed live it synchronously updates `window.Fides.consent` and the `fides_consent` cookie — the parameter is `consent`, not `noticeConsent` (a first guess that threw `"Either consent object or fidesString must be provided"`; the actual signature was read directly from `Fides.updateConsent.toString()` rather than guessed a second time).
- Deliberately **API-only, no DOM clicking**: Fides' own banner buttons call this same method internally, and it frequently renders **no visible banner at all** for a given visitor/geo while still exposing real, actionable consent state via `Fides.experience.privacy_notices` — confirmed live on `wired.com` (`Fides.initialized === true`, zero visible Fides DOM elements). A click-based fallback would miss most real cases. `shouldAttemptHandler()` (shared dispatcher gate used by every CMP in this file) got a new branch — `if (name === 'Fides' && window.Fides?.initialized) return true;` — so the handler is attempted regardless of banner visibility, mirroring the existing Truendo/Nike special cases rather than introducing a new pattern.
- `notice_key` naming is **not a stable vendor-wide convention** — it's configured per deployer. Confirmed live: `nytimes.com` uses one combined `targeted_advertising_gpp_us_national` notice; `wired.com` uses six differently-named notices (`social_media`, `essential`, `sales_sharing_targeted_advertising`, `analytics`, `functional`, `audience_measurement`). Category mapping (`classifyFidesNotice()`) is keyword-based against `notice_key + name` text, not hardcoded per site — same approach as CookieHub's category matching elsewhere in this codebase. Notices matching `/essential|necessary|strictly required/i` are never touched regardless of what `consent_mechanism` the site declared. `consent_mechanism: "notice_only"` entries (pure disclosures, no real choice) are always skipped.
- **Persistence caveat, confirmed live and worth being explicit about:** on `nytimes.com`, calling `updateConsent()` then reloading the page showed the notice reset back to its default (`true`) rather than staying at the value we set — the reload re-fetches `GET /fides/api/v1/privacy-experience?...&region=us` from NYT's own server, which appears to reset non-durably-applicable notices per visit for this geo rather than trusting the local cookie. This is not a bug in the extension's approach: this extension's whole operating model is per-visit reapplication (the content script re-runs on every navigation and re-applies the user's preference, same as `syncOneTrustConsent()`/`syncGuardianUsNatConsent()` already do for other CMPs), not "set once and trust it forever" — so the handler will simply re-call `updateConsent()` on the next visit too. Whether a *real* California/CCPA-covered visitor sees durable persistence (rather than this generic-US per-visit reset) was not tested — no VPN path exists in this environment for spoofing an authentic California IP, and Fides' geolocation is server-side, not something a VPN exit-country alone reliably satisfies. Flagged in `private/human-validation-backlog.md` as an open follow-up.
- Live-verified end-to-end via the real extension (not just the API in isolation) across five scenarios on `nytimes.com`: `reject_all` → `false`; `accept_all` → `true`; `accept_all` + `ccpaDoNotSell=true` (the hybrid case, same shape as the Guardian fix elsewhere in this file) → correctly stays `false` despite `accept_all`; two `custom` variants → correct value in both directions. Also ran the full non-VPN `tests/validate.js` sweep and the Sourcepoint-family subset afterward (since this change touches `shouldAttemptHandler()`, a function shared by every CMP handler) — no regressions.

**GDPR/TCF fix (2026-08-09) — the notice-level API above does not drive the real banner.** All of the verification directly above happened only against the non-VPN/US path. The very next real EU session (a DE VPN exit, prompted by a user screenshot showing the banner still fully on screen) showed the gap immediately: both sites render an entirely different, TCF-enabled experience for EU visitors, and the existing `updateConsent({ consent: {...} })` call — while genuinely correct for what it does — was not enough to close it.

- **Root cause.** TCF-enabled Fides deployments render a real, always-on-screen banner (`#fides-banner-container`) plus a separate, hidden-by-default modal (`#fides-modal`), both mounted directly under `<body>`. Calling `Fides.updateConsent({ consent: {...} })` correctly updates `Fides.consent`, `Fides.experience.tcf_purpose_consents`, and produces a properly IAB-encoded `fides_string` cookie (confirmed via cookie + network inspection) — but banner *visibility* is a separate concern that only Fides' own banner button click handlers resolve. The notice-level API call the handler already made was necessary but not sufficient; the banner stayed up regardless of how correct the underlying consent state was.
- **Two more real deployment-shape differences, confirmed live, neither assumed:**
  - `nytimes.com`'s on-screen banner shows Reject All, Accept All, and Manage Preferences all directly — a single click suffices.
  - `wired.com`'s on-screen banner shows only Accept All and "Your Privacy Choices" — there is no direct Reject All until that's clicked to open the modal, which contains the real Reject All / Confirm My Choices controls. A selector that only checked the banner (as the fix's first draft did) silently failed here — confirmed via `document.querySelectorAll('.fides-reject-all-button')` returning exactly one match, and it lived inside the hidden modal, not the banner.
  - The fix handles both with one generic escalation, not a per-site branch: try the direct banner button first, and only if that selector finds nothing, open Manage Preferences and act inside the modal instead.
- **A visibility-measurement bug found and fixed along the way, worth knowing about beyond just Fides:** the first attempt to verify dismissal used this file's shared `isVisible()` helper (box size + `display`/`visibility` only) and reported the banner as gone immediately after a click. A screenshot proved that false — Fides hides its banner via a CSS transform that slides it below the viewport (`transform: matrix(1,0,0,1,0,540)`, `getBoundingClientRect().top: 900` in a 720px-tall viewport), not `display:none` or DOM removal, so the box still reports nonzero width/height and normal `display`/`visibility`. `isVisible()` (and every other CMP handler in this file that relies on it) has this same blind spot for any CMP that hides via off-screen transform rather than display/removal — not changed here, since it's shared across every handler and a change needs its own dedicated regression pass, but worth flagging as a class of bug to watch for elsewhere. Fides' own dismissal check (`isFidesElementOnScreen()`) is scoped locally to the new Fides TCF code and additionally checks that the element's box actually intersects the viewport.
- **Custom and the `accept_all` + `ccpaDoNotSell=true` hybrid are treated as a full reject in TCF mode**, not granular per-purpose toggling — the same honest constraint already documented for Sourcepoint's GDPR privacy manager on `spiegel.de` ("Custom currently behaves the same as Reject All... honest full-reject remains the safer default rather than a granular selection that can't be verified as actually saved"). The reported method is distinct and honest either way (`cmp_api:Fides:tcf_reject_all` / `cmp_api:Fides:tcf_accept_all` / `cmp_api:Fides:tcf_custom_as_reject`), so this is traceable in the activity log rather than silently overclaiming a granular save that didn't happen. **Confirmed as an accepted design decision, not just a deferred gap (2026-08-10):** the user saw this live (Custom mode showing everything off in Wired's reopened Purposes tab, matching their popup's Functional/Analytics being on), asked whether to build real per-toggle mapping across the ~29 Purposes-tab controls now, and explicitly chose to keep the honest full-reject behavior rather than take on that scope. Revisit only if this becomes a real problem later, not proactively.
- **Live-verified via the real extension across the full matrix this class of bug demands: 5 preference combinations (`reject_all`, `accept_all`, `accept_all`+`ccpaDoNotSell=true`, `custom`×2) × 2 sites, all via a real DE VPN session** — every one of the 10 runs ended with both the banner and modal confirmed off-screen and the correct, honestly-labeled method recorded. Re-ran the previously-verified non-VPN/US 5-scenario matrix on `nytimes.com` afterward to confirm the new TCF branch doesn't affect the already-working non-TCF path — unchanged, still correct.
- This episode is why `skills/emc-cmp-importer/SKILL.md` now has a **Mandatory Validation Matrix** section requiring the full accept/reject/custom × CCPA-on/off × VPN/non-VPN matrix, live, before any new CMP is considered supported — this fix only happened because a user caught the gap with a screenshot, not because the process required catching it first.

**Return-visit resync fix (2026-08-09) — the TCF fix above only fires when a banner/modal is on screen.** Reported by a user testing the fix above: opening the footer "privacy choices" link/button after the initial banner correctly dismissed showed the *previous* preference's state, not the current one.

- **Reproduced live.** With `reject_all` already recorded, switching the extension's own preference to `accept_all` (not a fresh profile — the same one that already has a Fides decision cookie) and revisiting produced zero visible banner and zero re-applied consent. Root cause: once Fides has any recorded decision, it trusts the cookie and never shows the banner again — even after the user's actual desired preference changes. The click-based fix above only runs when `#fides-banner-container`/`#fides-modal` exist in the DOM; on a return visit, neither does, so nothing re-applies. Identical in shape to the known OneTrust "modal suppressed on return visit" gap `syncOneTrustConsent()` already solves.
- **Fix:** `window.Fides.showModal()` — confirmed live it exists and reliably forces the modal open (with the correct action button present) even when Fides itself declined to show anything. `syncFidesTcfConsent()` calls it, then reuses the same click/dismissal logic as the main handler. Gated on `Fides.fides_string` already being set (so this never races a genuine first-time visitor's organic banner) and on a per-hostname, per-preference-signature `sessionStorage` marker (so the visibly disruptive modal-forcing only happens once per browsing session for a matching preference, not on every page view). Deliberately does not report/count via the activity log, matching the `syncOneTrustConsent()`/`syncGuardianUsNatConsent()` precedent.
- Live-verified via the real extension: apply `reject_all`, switch the stored preference to `accept_all` without clearing anything, revisit — the modal now force-opens once, correctly applies, and closes.

**Race condition fix (2026-08-09) — visual dismissal happens before Fides finishes computing consent.** Reported by a user with a screenshot: Accept All correctly dismissed the banner, but opening "Your Privacy Choices" right after showed every toggle off. This is a different bug from both fixes above — reproduced and fixed the same day.

- **Reproduced live, precisely.** Automating a click-through with zero added delay between the banner disappearing and reopening the settings surface showed only 2 of 29 toggles correctly checked after Accept All; adding just 300ms of delay first showed all 29 correct. The banner's visual disappearance is not the same moment as Fides finishing its internal TCF vendor-consent computation and persistence — there is a real, if short, asynchronous gap between them.
- **The real completion signal, found by listening rather than guessing:** Fides dispatches a `FidesUpdated` event on `window` once it has genuinely finished — confirmed live it fires ~500-600ms after the triggering click, consistently, well after the banner is already visually gone. `waitForFidesUpdatedEvent()` listens for it (attached *before* the click, since the event can fire faster than a listener set up afterward would catch it) and is awaited in both the main handler and the return-visit resync path before either is considered complete.
- **Re-verified the exact failure mode with the fix in place, deliberately adversarially:** polled aggressively for the banner to disappear and clicked "Your Privacy Choices" the instant it did, three separate times — all 29 toggles correctly checked in every run. Also confirmed a separate, unrelated cause of user confusion during this investigation: the browser profile being tested against had a stale `dist/` build (a `build-meta.json` timestamp from before this fix existed) — `dist/` only updates via `npm run build`, not automatically as source files change, so anyone testing against a built copy rather than the live source directory must rebuild and reload after every fix lands.
- Re-ran the full accept/reject/custom × ccpaDoNotSell × VPN/non-VPN × 2-site matrix (20 combinations) after this fix — all pass, including the footer-reopen check on every VPN/TCF case.

**Opening-animation race + a slow-appearing banner both fixed (2026-08-11), found on ethyca.com.** A user screenshot showed the TCF banner stuck fully on screen even though this codebase's existing click logic already targets the exact classnames ethyca.com's buttons use (`.fides-reject-all-button` etc., confirmed identical via live DOM inspection) — a different bug from anything found on nytimes.com/wired.com.

- **Bug 1 — the click fires before the banner has actually animated into view.** Debug logging showed `handleFidesTcfBanner()` entering and `clickFidesBannerOrModalButton()` returning `false` within the same second the banner container was inserted into the DOM — the container gets added to the DOM as soon as Fides decides to show it (triggering the MutationObserver retry), but then slides into view via its own opening animation (the mirror image of the already-known closing slide-out `isFidesElementOnScreen()` was built for). The very first attempt correctly reports "not on screen yet" and gives up; unlike the closing case, nothing reliably re-triggers a retry once a pure CSS/attribute change finishes, since the MutationObserver here only watches `childList`/`subtree`. Fixed with `waitForFidesElementOnScreen()`, a short poll (up to 1.5s) before the first click attempt in `clickFidesBannerOrModalButton()`.
- **Bug 2 — ethyca.com's banner can take 15-20+ seconds to appear at all.** Fides makes a real server round-trip to decide the geo-specific experience before rendering anything, visibly slower under VPN — confirmed via repeated live timing across many runs, not a one-off. Both generic retry mechanisms elsewhere in this file give up well before that: the non-SPA MutationObserver disconnects after 15000ms, and the SPA scheduled-poll list's last checkpoint is 10000ms. A banner this slow could go completely unhandled — not because the click logic was wrong, but because nothing was still watching by the time there was something to click. Fixed with `startFidesWatch()`, a dedicated, generic (not host-gated) interval mirroring the existing `startGuardianRetryLoop()` shape — started once, unconditionally, at bootstrap, running for up to 35 seconds and specifically waiting for `window.Fides` itself to appear (not just for prefs) before it starts calling `tryHandlers()`, since it doesn't depend on any of the other retry paths' own fixed timing.
- **A real regression caught and fixed during live verification, not shipped blind:** the first version declared `let _fidesWatchTimer` inline next to `startFidesWatch()`'s own definition further down the file, but `startFidesWatch()` is called from the early bootstrap code — before that `let` would be reachable. The resulting "Cannot access before initialization" TDZ error was an uncaught synchronous exception partway through this IIFE's top-level execution, which silently aborted every statement after it, including all the other retry-loop wiring. This didn't throw a visible, obviously-Fides-related error during testing — it just looked like Fides handling had stopped working entirely (zero `__emc_handled__` events, banner never dismissed). Caught by comparing against the pre-fix baseline via `git stash` when a live regression check on wired.com's Accept All path failed twice in a row for what turned out to be an unrelated reason (see below) — fixed by moving the declaration up to the top-level state block alongside `_guardianRetryTimer`.
- **A second apparent regression, investigated and ruled out as a test artifact, not a real one:** wired.com's Accept All path failed 2/2 in a quick live check right after the fixes above landed, while the pre-fix baseline (via `git stash`) succeeded 2/2 for the same scenario — initially read as a real regression. Adding debug logging back in showed the button was actually found on-screen after 0ms and the click succeeded normally; the two apparent failures traced to the verification script's own wait window being too short relative to that run's navigation timing, not to anything in the fix. Re-confirmed with a longer observation window: 3+ clean successes in a row on both wired.com (Accept All and Reject All) and ethyca.com (all three of Accept All, Reject All, and Custom), plus at least one clean nytimes.com success. This is the kind of thing that's easy to misdiagnose under live-VPN-testing conditions where navigation timeouts and real regressions can look identical from the outside — confirmed via a direct baseline comparison rather than assumed either way.
- Live-verified via the real extension on ethyca.com across Accept All, Reject All, and Custom (all three correctly dismiss the banner and record the right method); regression-checked against nytimes.com and wired.com's existing Accept All/Reject All paths afterward with no change in behavior.

**Coverage audit against Fides' own component-type taxonomy (2026-08-11).** Prompted by the ethyca.com bugs above and a request to harden Fides coverage generally, given it's a growing, popular open-source CMP — read the real source (`github.com/ethyca/fides`, `clients/fides-js/src`) rather than infer behavior from observed sites alone. Fides' `ComponentType` enum (`clients/fides-js/src/lib/consent-types.ts`) has five live values: `BANNER_AND_MODAL`, `MODAL`, `TCF_OVERLAY`, `PRIVACY_CENTER`, `HEADLESS` (`OVERLAY` is a deprecated alias for `BANNER_AND_MODAL`). Fides' own `shouldShowOverlay()`-style gate (`consent-utils.ts`) only ever renders an inline overlay for `MODAL`, `BANNER_AND_MODAL`, `TCF_OVERLAY`, or `HEADLESS` — `PRIVACY_CENTER` is deliberately excluded from that list, confirming it's structurally different (a full separate page, not an inline widget), not just a rarer variant of the others.

Mapped against this codebase's existing two Fides paths:
- `BANNER_AND_MODAL` and `TCF_OVERLAY` — both share the same `#fides-banner-container`/`#fides-modal` DOM shape and button classnames (confirmed via source: both are in the same "renders an overlay" branch, and `fides-tcf-banner-container` is an additional class layered on top of the same base container, not a separate structure). Both handled by `handleFidesTcfBanner()`'s click path, now hardened by the two fixes above.
- `MODAL` (a modal-only experience with no persistent banner, confirmed via source it doesn't auto-open without an explicit trigger like `Fides.showModal()`) and `HEADLESS` (no UI at all, by design) — neither depends on any visible element existing at all, so both are already covered by the existing notice-level `Fides.updateConsent()` API path (`Fides.experience.privacy_notices` is populated regardless of whether any UI ever renders) — this is exactly what the original 2026-08-09 ethyca.com investigation exercised, back when the site really was a bannerless config.
- `PRIVACY_CENTER` — genuinely unhandled, and deliberately not built speculatively here: it's a fundamentally different pattern (a dedicated page/link a user navigates to, closer in shape to this codebase's existing Ketch/OneTrust privacy-center flows than to anything else in the Fides handler), and this project's own validation discipline is to verify against a real deployment rather than guess at a shape from documentation alone. No known live site using this component type has been found yet. Revisit if/when one is reported.

### Transcend
**Handler files:** `cmp-api-handler.js` (Tier 2 — API-only) + `rules/cmps.json` (detection only, no declarative actions)

| Site | Region | Special notes |
|------|--------|--------------|
| `factsmgt.com` | US, non-VPN | No prior entry anywhere in this repo — added directly from a cold user request (no Consent-O-Matic/roadmap precedent), the same posture as the Fides case above. Script served from a `/cm-test/` (staging) CDN path — see the open gap below. |

**Added 2026-08-11.** User asked directly for Transcend Consent Manager support with `factsmgt.com` as the example site — nothing pre-catalogued in `private/consent-o-matic-comparison-map.md` or `docs/cmp-roadmap.md` to import from, so this was built entirely from live probing, the same posture as the Fides episode documented above.

Live-confirmed API shape (read from the real minified `airgap.js`, not guessed):
- `window.airgap` (the consent engine) and `window.transcend` (the UI layer) both exist as real globals, loaded from `transcend-cdn.com/*/airgap.js`. `airgap.optIn(purposeNames)` / `airgap.optOut(purposeNames)` are the real API calls Transcend's own banner buttons use internally — confirmed by reading `optOut.toString()` (`e=>vm(e,zh(!1))`) and `optIn.toString()` (`e=>vm(e,zh(!0))`) rather than assuming the shape from documentation.
- `airgap.getPurposeTypes()` returns a real, live, **stable vendor-wide taxonomy** baked into the SDK itself (`Analytics`, `Functional`, `Advertising`, `SaleOfInfo`, `FirstPartyAnalytics`, plus `Essential`/`Unknown`), each with `configurable`/`essential`/`showInConsentManager` flags — unlike Fides' per-deployer `notice_key`, no keyword classification was needed here, just filtering to non-essential + configurable purposes. Worth re-verifying this holds on a second, unrelated Transcend deployment before treating it as fully proven vendor-wide rather than merely "true on the one site checked."
- **The visible banner renders inside a closed shadow root**, confirmed by exhausting every JS-side way to reach it: `document.querySelector('#transcend-consent-manager').shadowRoot` is `null`, `.innerHTML` is empty, `.getBoundingClientRect()` is `0x0` even while the banner is visibly on screen (the shadow host has `position:fixed` styling but zero-sized box of its own — the actual visible content is `position:fixed` *inside* the closed shadow tree, escaping the host's own box for layout purposes), and a full-document recursive text search for the banner's own copy ("This site uses cookies…") found nothing anywhere in `document`. `document.elementFromPoint()` at the banner's real on-screen coordinates correctly hit-tests back to `#transcend-consent-manager` (proving the shadow host really is there and really is what's rendering), while `document.querySelectorAll('*')`/`find`-style accessibility-tree search both come up completely empty — the strongest possible confirmation available without CDP-level shadow-piercing that a normal content script (or this browser tooling) doesn't have access to. Declarative selector clicking (`rules/cmps.json`, `dom-handler.js`) genuinely cannot reach this CMP's UI at all — a first for any CMP in this codebase; every prior "hard to reach" case so far (Fides' off-screen-transform banner, GoDaddy's shadow-hosted modal) was still open-shadow or otherwise selector-reachable once box/animation timing was accounted for.

**Open verification gap, not silently glossed over.** On the one live site tested, the airgap.js bundle was served from a `/cm-test/013b1103-.../airgap.js` path — the `cm-test` segment strongly suggests a staging/QA deployment, not a clean production integration. Consistent with that: `airgap.getRegimes()` and `airgap.getPurposes()` both returned `{}` (no privacy regime bound to this browsing session) even after the CPRA banner was triggered and visibly on screen, and every `optOut()`/`optIn()` call — both direct JS calls and clicks aimed at the real on-screen button coordinates (confirmed via a debug coordinate grid overlaid on the page, since the closed shadow root makes it impossible to get an element reference to click programmatically) — logged `%cConsent Manager%c airgap.setConsent(): Authorization proof is untrusted` and left `getConsent()` unchanged. Whether this is an artifact specific to this one `cm-test` deployment (no bound regime) or a broader trust/authorization gate on `setConsent()` itself was not resolved — no second, independent Transcend deployment was available to cross-check against. The handler (`CMP_HANDLERS.Transcend` in `cmp-api-handler.js`) honestly reflects this: every failure path `return`s `false` rather than fabricate a success event, so on a deployment like this one it correctly does nothing and lets the coordinator fall through to `heuristic.js`, rather than falsely claiming the banner was handled. Custom mode is treated as a full reject, the same honest constraint already established for Sourcepoint/Fides TCF mode. Flagged in `private/human-validation-backlog.md` for a follow-up retest against a production (non-`cm-test`) Transcend deployment once one is found.

**Sharper root-cause lead, found 2026-08-12 (still not fully resolved).** The second script tag loaded alongside `airgap.js` — `wp-content/plugins/Transcend-Plugin/src/js/privacy-button.js` — is **FACTS's own custom WordPress plugin**, not the Transcend CMP itself; it's glue code that wires a footer "Your Privacy Choices" link into the underlying Transcend SDK (creates the button/icon if missing, waits for `window.airgap` to exist, then shows/hides the button). Reading its source (rather than assuming what it does) surfaced two concrete, useful facts:
- The plugin's own click handler calls `window.transcend.showConsentManager({ viewState })` — **not** `airgap.optOut()`/`optIn()` directly. This is the real, sanctioned way this site's own trusted integration opens the consent UI; even FACTS's own code never calls `setConsent`/`optIn`/`optOut` programmatically outside of a real click inside the (closed-shadow, unreachable) banner itself. That's a stronger signal than the `/cm-test/` path alone that this deployment may simply not support headless/programmatic consent-setting at all, by design — not only because it's staging.
- `viewState` is chosen from a **custom, per-org regime key** read off `document.querySelector('script[data-regime]').getAttribute('data-regime')` — confirmed live as `nn-us-aora-oi` (the `nn-` prefix reads as "Nelnet", FACTS's parent company). This is **not** one of Transcend's standard vendor-detected regimes (GDPR/CPRA/LGPD/nFADP/US_DNSS, all of which also appear in the same airgap.js config blob) — it's a custom regime FACTS itself configured. That plausibly explains why `airgap.getRegimes()` returns `{}`: Transcend's SDK may only auto-populate that method for its own geo-detected standard regimes, not custom ones a deployer wires up separately through their own plugin logic, which would in turn explain why an un-scoped `optOut(purposeNames)` call (with no way to reference `nn-us-aora-oi` — no public API path for passing a regime into `optIn`/`optOut` was found) can't produce a valid "authorization proof" the same way the site's own regime-aware call does.

Still not proven end-to-end — the question of whether a regime-scoped call would actually succeed remains open, since no documented public API for passing a custom regime key into `optIn`/`optOut` was found by reading the SDK source (only `showConsentManager({ viewState })`, which opens UI, does not set consent). Left as-is (handler still honestly returns `false`) rather than guessing at an unconfirmed API shape; updated here so the next person picking this up starts from "likely a custom-regime-scoping problem" instead of re-deriving the `/cm-test/` staging theory from scratch.

**`Element.prototype.attachShadow` patch investigated and ruled out (2026-08-12) — the closed shadow root is defeatable, but doing so does not fix the underlying rejection.** Tested live via a standalone probe extension (not committed to this codebase) that patches `attachShadow` at `document_start` in the `MAIN` world — before any page script runs, the same timing guarantee `tcf-interceptor.js`/`gcm-injector.js` already rely on — forcing every `attachShadow({mode:'closed'})` call to `mode:'open'` instead. Confirmed live against factsmgt.com: `#transcend-consent-manager.shadowRoot` becomes directly accessible, exposing the real banner markup with plain, non-obfuscated classnames (`button`, `bottom-menu-item`) and the real "Accept all"/"Reject all"/"More choices" buttons. This is a genuinely new capability for this codebase — no prior CMP needed it (Fides' banner uses off-screen-transform, GoDaddy's shadow host is already open) — and it's mechanically sound: the technique works because JS itself calls `attachShadow`, so intercepting the call before the "closed" restriction takes effect gives a real, usable `ShadowRoot` reference regardless of what mode the caller requested.

**Decisive negative result, not a reachability problem after all.** Clicking the *real* "Reject all" button obtained this way — not a coordinate guess, not an external `airgap.optOut()` call — still logged the identical `airgap.setConsent(): Authorization proof is untrusted` and left `getConsent()` completely unchanged before and after. This proves the blocker was never about reaching the UI: even Transcend's own button, wired to Transcend's own click handler, gets rejected on this deployment. Strengthens (doesn't just complement) the custom-regime-scoping theory two paragraphs up — whatever authorization mechanism `setConsent()` checks, it rejects this deployment's real, first-party click path too, not just external/programmatic callers.

**Deliberately not implemented in the extension, cost outweighs a benefit that doesn't exist here.** Beyond not fixing anything, globally forcing `attachShadow` open would have to run at `document_start` matching `<all_urls>` — weakening closed-shadow-DOM encapsulation on *every* site the user visits, not just Transcend deployments, for content this extension has no reason to touch (password managers, payment widgets, or any other legitimately-closed component). Also worth noting for any future revisit: none of `dom-handler.js`'s existing click helpers (`clickFirstVisible`, `firstVisibleElement`, the generic declarative `executeActions()` path) traverse into shadow roots at all today — only `content/main.js`/`content/cm-frame-handler.js`'s independent `deepQuerySelector`/`deepQuerySelectorAll` copies do, and GoDaddy's handler reaches its (already-open) shadow root via explicit `host.shadowRoot` plumbing, not a shared helper — so even setting the security cost aside, using a captured/forced-open shadow root from dom-handler.js would need new shadow-aware plumbing there, not just the patch itself.

### Portal Cookie Banner
**Handler files:** `dom-handler.js` (`executePortalCookieBannerFlow`, dedicated branch — real per-category checkbox toggling, same shape as CookieYes/CookieHub) + `rules/cmps.json` (declarative `accept_all`/`reject_all` also present for documentation/dismissal-selector purposes, but `tryCMPs()` always takes the dedicated branch for `cmp.id === 'portalcookiebanner'`, same as the existing CookieYes precedent)

| Site | Region | Special notes |
|------|--------|--------------|
| `lush.com/de/en` | EU (Germany market) | No prior entry anywhere in this repo. GDPR/EU cookie-category consent only — no CCPA/USNat surface observed on this deployment. |

**Added 2026-08-11.** User asked directly for support with `lush.com/de/en` as the example — another cold-start case with nothing pre-catalogued to import from.

**Naming caveat, stated honestly up front:** element ids observed (`#portal-cookie-banner` for the banner, `#portal-N` — an auto-incrementing id, e.g. `portal-1`, `portal-7` — for the preferences modal) suggest "Portal" is Lush's own name for a generic first-party DOM-rendering/portal utility their component library uses for anything mounted outside the normal tree (modals, tooltips, this banner), not an off-the-shelf third-party CMP product with many independent customers the way OneTrust/Cookiebot/Didomi are. It may not generalize beyond lush.com and other sites built on the same internal component library. Detectors are scoped to the concrete signals actually observed (`#portal-cookie-banner`, `[data-test="cookie__accept"|"cookie__reject"]`) rather than the generic `portal-N` pattern, which would be far too broad (any site using an unrelated "Portal" rendering utility for anything else could false-match).

Live-verified end-to-end via the real extension (not just page JS in isolation):
- **`reject_all`** — automated `tests/e2e:` `PASS`, reports `dom:portalcookiebanner:reject_all`, writes `lush-commerce-cookies={"necessary":true,"statistical":false,"chat":false}`.
- **`accept_all`** — automated e2e `PASS`, reports `dom:portalcookiebanner:accept_all`, writes `lush-commerce-cookies={"necessary":true,"statistical":true,"chat":true}` — also confirmed live that this correctly gates real third-party tracking: GA (`_ga`/`_ga_*`), Microsoft Clarity (`_clck`/`_clsk`), and Pinterest (`_pin_unauth`) cookies only appear after Accept All, never after Reject All, proving the consent gate is real and not cosmetic.
- **`custom`** — manually verified live (toggling the `#statistical` checkbox on, `#chat` left off, clicking the modal's own Save button) produces exactly `lush-commerce-cookies={"necessary":true,"statistical":true,"chat":false}`, matching the requested per-category state precisely. **Automated e2e for this path is currently blocked, not by a code defect:** three consecutive `tests/validate.js` runs against `lush.com`'s real preferences-modal chunk (a separate, lazily-loaded Next.js JS chunk beyond the initial banner) failed with `403`/`ChunkLoadError` from Lush's own CDN, consistent with rate-limiting from this session's repeated automated hits during research and testing — the exact same checkbox-find → classify → toggle → save mechanism, exercised manually against a normally-loading page, produced the correct cookie every time. Flagged in `private/human-validation-backlog.md` for a clean automated re-run later (spaced out from this session's testing volume) rather than claimed as fully proven by the harness.
- **Reopen path** — footer "Cookie Preferences" button correctly reopens the preferences modal showing the previously-saved state (`#statistical`/`#chat` checkboxes reflecting the prior save, not reset), and reopening it does not re-trigger a save or create another activity entry.

Category checkbox ids/labels observed on lush.com (`statistical`, `chat`) are this deployer's own configuration, not a stable vendor-wide taxonomy the way Transcend's purpose types are — there's no SDK-level enum to read here at all, since this looks like a first-party build. `classifyPortalCookieBannerCheckboxLabel()` classifies by keyword against each checkbox's own visible label text (the same approach already used for CookieHub/Fides elsewhere in this codebase), so it should generalize to other sites reusing the same banner component with differently-named categories rather than being hardcoded to lush.com's exact ids — not yet confirmed on a second site, since none was found.

**A real, pre-existing false-positive bug surfaced and fixed along the way.** `content/cm-frame-handler.js` (the ConsentManager.net/DW frame handler, `all_frames: true`) has a generic body-text sniff (`isConsentManagerFrame()`, matching `/only necessary|necessary cookies|consentmanager/i` against `document.body.innerText`) intended to catch cross-origin ConsentManager iframes on DW-family sites. Lush's own unrelated banner copy literally contains the phrase "Necessary cookies", and its real "Reject non-essential" button then satisfies this handler's generic `text:reject` click selector — confirmed live: before excluding lush.com, this handler fired first and reported `consentmanager:frame` instead of the new dedicated flow, meaning the new Portal Cookie Banner code was never actually exercised even though the end result happened to look correct by coincidence (and would have been *wrong* for `accept_all`, since this generic handler has no concept of Lush's real accept button). Fixed the same way this file already handles BBC/Forbes/Bloomberg/NBC News/zoom.com/GitHub — added `www.lush.com`/`lush.com` to `CM_FRAME_EXCLUDED_SITES` — rather than loosening or special-casing the shared body-text/selector matching logic itself, which every DW-family site also depends on.

### Didomi
**Handler files:** `cmp-api-handler.js` (Tier 2) + `dom-handler.js` + `rules/cmps.json` + `main.js → handleEuronews`

| Site | Region | Special notes |
|------|--------|--------------|
| `euronews.com` | EU/global | Dedicated handler in `main.js`; automation-covered |

**Custom mode was silently collapsed into full reject — fixed 2026-08-10/11 (elpais.com, generic to any Didomi site):**
The Tier 2 `Didomi` handler's `custom` branch previously fell through to the same `setUserDisagreeToAll()` call used for `reject_all` — there was no per-purpose logic at all. Confirmed live via user report: Functional/Analytics on in the popup, but every purpose showed "Disagree" on reopen. This is a pre-existing generic bug affecting every site where this Tier 2 handler is the one that ends up handling Didomi, not an elpais.com-specific issue.

- **Real API, found by introspection, not guessed:** `Didomi.setUserConsentStatusForAll(enabledPurposeIds, disabledPurposeIds, enabledVendorIds, disabledVendorIds)` confirmed live via `fn.toString()` to call `ConsentService.setUserConsentStatus` directly — the current, non-deprecated entry point (the 3-arg `setUserConsentStatus` calls the `...Deprecated` variant instead).
- **Purpose classification is generic, not per-site:** `Object.keys(Didomi.getPurposes())` returns Didomi's own standardized `'iab'`-namespace TCF purpose slugs (`select_basic_ads`, `create_ads_profile`, `measure_content_performance`, etc.) plus its standard `cookies_analytics`/`cookies_marketing`/`cookies_social` vendor-category IDs — all stable across Didomi deployments, confirmed via live introspection, not read off elpais.com's own copy. `classifyDidomiPurpose()` maps these to the four EMC category buckets by exact ID first, with a text-pattern fallback (mirroring `classifyFidesNotice()`) for genuinely deployer-custom IDs (e.g. El País/PRISA's `data_sharing`/`data_sharing_web`).
- **Regression caught during live verification, not assumed correct:** `cookies_marketing`/`cookies_social` don't match any "ad"/"analytic"/"functional" substring, so the first cut of the fallback regex let them fall through to the `uncategorized` bucket. That produced the *right-looking* disabled result only because the test happened to have `uncategorized: 'reject'` — with `uncategorized: 'accept'` and `advertising: false`, they would have been wrongly enabled. Fixed by adding them as explicit `advertising`-bucket IDs; re-verified live both ways.
- **Vendor-level granularity is out of scope**, same accepted boundary as Fides TCF custom mode — vendor arrays are passed empty. Only purpose-level granularity is attempted.
- **The API call alone doesn't dismiss the UI** — same class of gap already fixed for Fides this session (consent applied correctly underneath, banner never actually leaves the screen). Confirmed live: `#didomi-notice` stayed visible 8+ seconds after a correct `setUserConsentStatusForAll()` call with no explicit hide. Fixed by calling `Didomi.notice.hide()` / `Didomi.preferences.hide()` afterward, mirroring the existing `Cookiebot.hide?.()` pattern in this file.

**Leftover PRISA backdrop + scroll lock — fixed 2026-08-11 (elpais.com and any other PRISA-network property reusing the same CMP wrapper):**
A user screenshot showed `#acceptationCMPWall.cmp-overlay` (PRISA's own CMP-integration wrapper around Didomi, loaded from `cmp.prisa.com` — separate from Didomi's own `#didomi-popup`/`#didomi-notice`) stuck full-viewport and blocking (`pointer-events: auto`, `z-index: 5000`, `aria-hidden="false"`) after Didomi's own popup was already gone — visually a grey "shadow" over the dismissed page. It's normally transient (observed self-clearing ~1s after Didomi resolves across several live runs), so a single fire-and-forget hide wasn't reliable; fixed with a bounded `MutationObserver` watch (`startDidomiWallCleanupWatch()`, mirroring the existing `startOneTrustCleanupWatch()` pattern), wired into all three Didomi branches, not just custom.

Removing the wall div directly (rather than going through PRISA's own close handler) skipped a second side effect the user caught on the very next check: page scroll stayed locked via a `cmp-scroll-lock` class PRISA's script had added to `<body>`. Fixed by also stripping `scroll-lock`/`cmp-scroll-lock` classes and any direct inline `overflow: hidden` from `<html>`/`<body>` in the same cleanup pass.

**Known, separate, not-yet-investigated observation:** during this same investigation, `stats.recentActivity` was seen recording two entries (`dom:didomi:reject_all` from Tier 4 and `cmp_api:Didomi` from Tier 2) for what should be a single user action, inconsistently — some live runs produced one entry, others two. This looks like a cross-tier race between `cmp-api-handler.js` (MAIN world) and `dom-handler.js`+`main.js` (ISOLATED world, same content-script group) both independently completing a Didomi action before either sees the other's result — the two tiers only coordinate via the `__emc_handled__` DOM event, and `dom-handler.js` never listens for it. This affects stats/gamification double-counting, not consent correctness (the applied consent itself was correct in every observed run). Left as an open follow-up in `private/human-validation-backlog.md` rather than fixed this session — it's a distinct, non-trivial cross-tier synchronization issue, not part of the custom-mode or wall bugs above.

### ConsentManager
**Handler files:** `cm-frame-handler.js` + `main.js → handleDW`

| Site | Region | Special notes |
|------|--------|--------------|
| `dw.com` | EU/US | Dedicated handler; automation-covered. August 8, 2026 focused reruns cover Accept All, Custom via the first-layer `Settings` link on `/en/top-stories/s-9097`, and the original DW settings/reject path. Extension-driven privacy-page detours must save the real settings surface, return to the original content URL, and clear `__emc_dw_return_pending__` after the detour; manual/footer-opened visits to `data-privacy-settings` must remain on that page and must not create another action count. The DW Accept All fixture verifies that clicking the footer privacy-settings link leaves `Save selection` visible and records no new activity. Accept All must enable eligible purposes and click `Save selection` if DW strands it on the settings page; it must not use the reject-style toggle-off fallback. DW cooldowns are preference-scoped so reject/accept/custom runs do not suppress each other in sequential validation. |
| `bernstein-sanitarios.pt` | EU | Human-validated May 30, 2026. Top-level Consentmanager storefront using `#cmpwrapper` / `#cmpbox` directly in the page rather than a cross-origin frame. The working path must recognize `cmptxt_btn_save`, avoid misclassifying `.cmpboxbtnyescustomchoices` save buttons as accept buttons, and traverse the left-side category navigation so custom prefs apply across `Function`, `Marketing`, `Preferences`, `Measurement`, `Other`, and `Social media` before `Save + Exit`. |

### Ketch
**Handler files:** `main.js` (reusable Ketch privacy-center path)

| Site | Region | Special notes |
|------|--------|--------------|
| `forbes.com` | US/global | Ketch-backed privacy center with both banner and full settings surfaces; current handling is routed through the reusable Ketch helpers in `main.js`. |
| `ketch.com` | Demo/global | Useful live fixture for Ketch behavior because it exposes visible category toggles (`Analytics`, `Behavioral Advertising`, `Personalization`, etc.) without the rest of a publisher stack. |

**Future legislation coverage review note (observed May 29, 2026):**
Ketch appears to map geos into multiple privacy-law buckets beyond the currently tested US/EU paths. During manual inspection, the visible legislation mapping included:
- `gdpreea` for many EU / EEA / UK territories
- `ccpaus` for `US-CA`
- `us_privacy_law_states` for states such as `US-CO`, `US-CT`, `US-DE`, `US-IA`, `US-IN`, `US-KY`, `US-MD`, `US-MN`, `US-MT`, `US-NE`, `US-NH`, `US-NJ`, `US-OR`, `US-RI`, `US-TN`, `US-TX`, `US-UT`, `US-VA`
- `canada_quebec` for `CA-QC`
- `Brazil`
- `Australia`
- `IND`

What matters:
- current validation has focused mostly on GDPR-like EU behavior and US flows
- Ketch may present materially different toggle sets, defaults, or legal choices for Quebec, Brazil, Australia, India, and newer US state-law buckets
- future Ketch work should include a legislation-coverage pass, not just per-site DOM validation

### Shopify Customer Privacy
**Handler files:** `main.js` + `cmp-api-handler.js` + `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `ceespronkstore.com` | EU | Human-validated May 30, 2026 on a VPN storefront session. Shopify's native consent UI can appear first as a compact lower-left banner (`Accept`, `Decline`, `Manage preferences`) or as the larger preferences dialog, so changes to any of the shared Shopify handlers should be rechecked against both surfaces. `handleShopifyBanner` (main.js), `executeShopifyFlow` (dom-handler.js) and the MAIN-world `privacyBanner` handler (cmp-api-handler.js) share one per-page lock on the `data-emc-shopify-flow` attribute; without it they raced on the same banner, clicked Save/Decline several times, double-counted the action, and on a manual Dec 13, 2026 run left the custom dialog open unsaved. |
| `shopify.com` account pages | US/global | User-supplied account-page evidence on July 25, 2026 showed Shopify's newer native privacy UI using stable IDs such as `#privacy-cookie-banner`, `#privacy-banner-manage-preferences-button`, and `#privacy-preferences-modal`. Fixture coverage now exercises the banner, manage-preferences transition, and generated-checkbox modal path. Live logged-in/session validation is still useful. |

What matters:
- Shopify can render duplicate consent nodes with the same IDs, so visible-element targeting matters more than `querySelector` first-match behavior.
- The compact banner and the full preferences dialog are both valid entry surfaces; support claims should account for both old `shopify-pc__*` storefront markup and newer `privacy-*` account-page markup.
- Geo-sensitive validation matters here: many Shopify storefronts only show this flow consistently from an EU IP.

### Cookiebot
**Handler files:** `cmp-api-handler.js` (Tier 2) + `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `allroundautomations.com` | US | Targeted single-site e2e passes June 20, 2026 in custom mode (`preferences=true`, `statistics=false`, `marketing=false`). This Usercentrics-branded Cookiebot build records the correct `CookieConsent` values through `submitCustomConsent()` / `withdraw()`, but the visible dialog does not auto-dismiss afterward; the shared handler now calls `Cookiebot.hide()` after consent-state verification. |

### Usercentrics
**Handler files:** `cmp-api-handler.js` (Tier 2) + `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `fedex.com` | US/global | Live-validated August 9, 2026 in a headed real-Chrome run, multiple repeated runs per mode (this used not to work). Confirms `window.UC_UI` is genuinely present (`hasUcUi: true`). All three modes verified end to end, but note there is no clean handler split by mode: each of Reject All, Accept All, and Custom was independently observed completing via *either* the real `UC_UI` service API (`cmp_api:UC_UI:reject_all` / `accept_all` / `custom`) *or* the DOM shadow-root fallback (`dom:usercentrics:reject_all` / `accept_all` / `custom`) across different runs, apparently depending on page-load timing rather than the mode itself. Both paths are legitimate and verified, not a real-handler-vs-weaker-fallback distinction — `tests/sites.json`'s `expectedActivityMethodPrefixes` for all three FedEx entries accepts both prefixes accordingly, and a future test failure asserting only one exact method here would be a false positive, not evidence of a regression. No banner element (`#usercentrics-cmp-ui`) remains visible after any of the three. This is the strongest current live evidence for this CMP family — prefer it over `leadersisland.com` below as the first regression target when touching Usercentrics handling. |
| `leadersisland.com` | US/global | User-supplied browser evidence on July 30, 2026 showed the modern Usercentrics UI mounted as `aside#usercentrics-cmp-ui` with all actionable buttons inside an open shadow root. The shadow DOM fallback can visually dismiss this site without proving service-level consent persistence, so Leaders Island is host-gated to a single MAIN-world owner. That owner first uses `UC_UI` service APIs when available; if they are missing/not ready, it clicks the official Usercentrics shadow UI from MAIN world for Accept All, Reject All, and Custom. The `#usercentrics-cmp-ui` host may measure as zero-height while shadow children are visible, so handler gating must check visible shadow surfaces, not host-box visibility alone. The MAIN-world handler now observes Usercentrics shadow-root mutations because the page can reveal the modal after the document observer and the original 2.5-second retry window have ended. A `UC_UI_CMP_EVENT` confirms that consent was committed but is not by itself proof that the first-layer modal closed; action reporting must wait for the visible Usercentrics surface to disappear, otherwise the counter can increment while the banner remains open and prevent the official UI fallback. Its post-save check also treats opacity-zero/pointer-events-disabled shells as dismissed, allowing the pre-handle action to be counted when Usercentrics keeps an invisible shadow shell in the DOM. Leaders Island's visible `Functional` category is mapped by its analytics/measurement description, so Custom with Analytics off turns that category off. `tests/usercentrics-shadow-extension.js` maps `leadersisland.com` to local zero-host fixtures and covers the real extension/service-worker stats path for shadow UI Accept All, Reject All, and Custom, including 5-second shadow-only visibility, delayed event-before-dismissal on `/en/podcast/`, semantic category mapping, fade-out dismissal, CMP-triggered reload, and no-double-count manual reload. It also covers `window.UC_UI` API Accept, Reject, and Custom with persisted service decisions. Live headless validation from the local environment did not surface a fresh banner, so keep fixture coverage as the regression source until a fresh human/live pass is available. |

### Investis Cookie Manager
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `inchcape.com` | EU/UK | Public site uses Investis Digital Cookie Manager v3.1 (`#__cookieWrapper`, `#cc-reject-Btn`, `#cc-CookieSettingPreference`) rather than Cookiebot. The reusable DOM flow now covers direct accept/reject plus the modal custom-preferences path (`functionalCookies`, `performanceCookies`, `marketingCookies`). Targeted single-site e2e now passes in `custom` mode, but an EU-IP rerun is still a useful follow-up because the original regression was reported from an EU session. Retest after changes to `dom-handler.js` or `rules/cmps.json`. |

### Complianz
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `qualityminds.com` | US/global | Single-site e2e passes June 6, 2026 with and without VPN. `Accept`, `Deny`, and `Custom` are now covered through the visible `View preferences` flow. |
| `allroundautomations.com` | US (opt-out) / EU (opt-in) | US visitors get an opt-out banner with only `Accept` visible. `applyComplianzAcceptOnlyOptOut` uses the banner's own hidden Deny, category and Save controls, only when no decline or preferences control is visible. Applies to any Complianz site with that layout. |

### Pandectes
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `cluse.com` | EU/global | Human-validated June 6, 2026. Public site uses Pandectes rather than Shopify Customer Privacy, so Shopify regressions should not be inferred from this target. |

### GoDaddy Privacy Manager
**Handler files:** `dom-handler.js` + `rules/cmps.json`

New CMP family added June 21, 2026. Two-layer implementation:

**Layer 1 — Shadow DOM banner** (godaddy.com and parked/hosted GoDaddy properties): detected by `#gtm_privacy` (shadow host). Shadow root contains `#pw_banner` and `.pw_buttons` with Reject/Accept/Manage buttons that vary by locale. Handler uses multilingual regex patterns (`/^afwijzen|ablehnen|refuser|rechazar.../i`) plus positional fallback (button order: Manage → Reject → Accept).

**Layer 2 — Preference modal** (afternic.com and any site where the modal appears directly): detected by `#privacy_manager_modal`. Uses GoDaddy's UX design system (`ux-toggle-button-track`, `pm_toggle`, `pm_option`) with `div[role="switch"][aria-checked]` toggle controls. Categories: Advertising, Performance, Support (all optional); Essential (locked, `aria-disabled="true"`). Handler uses `setAriaToggleState` to flip each interactable toggle, then clicks the visible Save button.

Consent persistence is not yet human-validated on either layer.

| Site | Region | Special notes |
|------|--------|--------------|
| `godaddy.com` | US/global | Shadow DOM banner. Seen in Dutch (`/nl`). Multilingual button matching + positional fallback. Pending human validation. |
| `afternic.com` | US | Full preference modal. Tested on `/forsale/sprout.com` without VPN. Pending human validation. |

### TrustArc
**Handler files:** `dom-handler.js` (`executeTrustArcFlow` and friends) + `rules/cmps.json` (detectors + `accept_all` only)

Investigated 2026-08-12 after the user asked what CMP developers.redhat.com runs. `rules/cmps.json` already had a `trustarc` entry, but its `reject_all` action targeted selectors (`#truste-consent-required`, `.truste-option-button:first-child`) that don't exist anywhere in the live deployment — dead since whenever it was written, and invisible because TrustArc had zero entries in `tests/sites.json`.

**Real shape, live-probed on developers.redhat.com:** the notice bar (`#truste-consent-track`, no-iframe mode via `js=nj`) is light DOM with only `#truste-consent-button` ("Accept All") and `#truste-show-consent2` ("More Options") — no direct reject at that level. Clicking "More Options" lazily attaches an **open shadow root** to a `.trustarc_newcm_container` host (old GWT preference-manager markup wrapped in shadow DOM) — the declarative action executor's plain `document.querySelector` can't reach in there, so reject/custom had to move to a code-backed handler, following the same shadow-DOM pattern as GoDaddy/Usercentrics.

Inside the shadow root, each category is a `.cookiecat` card with an `<h3>` name and a `div.switch` holding two `span[role=button]` options (`aria-label="In {Category} Cookies"` / `"Out {Category} Cookies"`, `aria-pressed` reflecting current state — read this back instead of the internal `on`/`off`/`active` CSS class names, which don't map onto semantic state the way they read). `a.declineAllButtonLower` bulk-declines and auto-submits; `a.submit` saves manual toggle changes; both surface a "Preferences Submitted" confirmation with `a.close`.

**Two real bugs found only by running this through the actual extension, not just manual clicks (2026-08-12):**
- The one-click "Decline All" shortcut is not always rendered actionable — present and clickable in an interactive manual session, but `display:none` (confirmed via full computed-style/ancestor dump) when driven through the real extension's retry loop. Root cause unconfirmed (region/config gating vs. some interaction-order dependency) — rather than assume it's always available, `reject_all` now falls back to the same manual per-category toggle-to-Out + Submit path `custom` mode uses whenever the shortcut isn't visible.
- The retry loop that re-invokes the whole dom-handler flow re-clicked "More Options" on every attempt while a previous click's shadow root was still loading, and TrustArc spawns a **new** `.trustarc_newcm_container` host per click rather than reusing one — so `document.querySelector` (first-match) kept finding a stale/empty host and re-clicking, never patiently waiting out a genuinely slow cold load. Fixed by treating "a host already exists" as "don't click again, just keep polling every host for one with real content" instead of bailing.

Category naming is deployer-specific, not a stable vendor convention (per the general TrustArc/Fides precedent in this doc) — on redhat.com, "Functional Cookies" describes itself as covering analytics/performance use, and "Advertising Cookies" covers ad targeting/sharing; only these two are ever toggleable, "Required" is locked. `custom` maps `functional || analytics` → the Functional toggle, and `advertising && ccpaDoNotSell === false` → the Advertising toggle (fail-safe: an unset/uncertain do-not-sell signal keeps advertising off, matching the existing CookieScript convention rather than a bare negation).

Live-verified via the real extension (`node tests/validate.js --site="Red Hat Developer"`, non-VPN/US): `reject_all` (Decline All fallback path), `accept_all`, and `custom` (including the `ccpaDoNotSell: true` hybrid case forcing Advertising off) all dismiss the banner and record the correct method. Manually cross-checked the resulting cookies (`notice_gdpr_prefs`) and the reopened preference panel's own `aria-pressed` state against a hand-driven custom toggle (Functional In / Advertising Out) — matched exactly, and reopening via the persistent footer "Cookie preferences" link showed the durable saved state rather than resetting it.

**Not yet validated:** EU/VPN session (TrustArc's `behaviorManager: "eu"` config suggests redhat.com may already apply GDPR-style opt-in globally, but this is unconfirmed), and whether the "Decline All" visibility gating correlates with region. A 2026-08-15 attempt got an inconclusive `SKIP` (no banner at all) rather than a real pass/fail — likely TrustArc's server-side session/IP tracking already had that VPN exit node down as "already seen," independent of local cookie/localStorage state. See `private/human-validation-backlog.md`.

**Third real bug, caught live by the user after reloading the rebuilt extension (2026-08-15):** reject/custom correctly dismissed the banner but the popup's activity counter never incremented. `executeTrustArcRejectOrCustom` was blocking its return on waiting for and dismissing TrustArc's "Preferences Submitted" confirmation popup — a purely cosmetic step, since the cookie is already saved synchronously by the decline/submit click itself — but `dom-handler.js`'s `runDOMHandler()` gives every CMP a single hard 10s budget (`DOM_TIMEOUT_MS`) for the whole detect-through-report cycle. On a slow cold shadow-DOM load, the trailing confirmation-dismissal wait could push past that deadline, so `main.js` never received a result to report even though the click had already succeeded. Fixed by returning immediately after the decline/submit click and dismissing the confirmation in the background (not awaited before returning). Verified: `reject_all` and `custom` now both show "activity recorded" in `node tests/validate.js --site="Red Hat Developer"`.

| Site | Region | Special notes |
|------|--------|--------------|
| `developers.redhat.com` | US (non-VPN) | Shadow-DOM preference manager under `.trustarc_newcm_container`. Reject/custom code-backed; accept_all stays a plain declarative light-DOM click. EU/VPN not yet tested. |

### Consentmo
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `barebiology.com` | EU/global | Human-validated June 7, 2026. Public site uses Consentmo inside an open shadow-root custom element. The custom path now relies on the logical switch state (`aria-checked` / nested checkbox) rather than just the visual accept/reject half styling. |

### Cookie Information
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `cookieinformation.com` | US/global | Single-site e2e passes June 6, 2026 with and without VPN using the visible `Decline all` path. |

### Borlabs Cookie
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `beumergroup.com` | EU/global | Targeted live e2e passed on Sunday, July 19, 2026 (`dom:borlabs:custom`). |
| `discover-drives.danfoss.com` | EU/global | Targeted live e2e passed on Sunday, July 19, 2026 (`dom:borlabs:custom`). |

`realmaker.de` did not surface a fresh banner in the same pass, so keep additional Borlabs targets on the watch list.

### Cookie Wow
**Handler files:** `dom-handler.js` (`executeCookieWowFlow`, `setCookieWowCategoryState`) + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `techsauce.co` | TH/PDPA | Live-verified 2026-08-15 via a real headed `tests/validate.js` run (`dom:cookiewow:custom`). |

**Live verification (2026-08-15).** The roadmap's prior note ("Vendor/help pages probed during this pass did not expose a live consent surface") was accurate as far as it went — `cookiewow.com` and `help.cookiewow.com` are marketing/support pages, not real deployments, and neither shows a banner. The fix was finding an actual customer: `cookiewow.com/en`'s own client-testimonials section names `techsauce.co` (Techsauce, a real Thai tech-media publisher) as a customer, and that site does load the real widget (`cookiecdn.com/cwc.js`, `.cwc-*` markup).

Confirmed live end-to-end:
- Actionable surface: `.cwc-banner-container` / `.cwc-consent-summary-container`, with `.cwc-accept-button` ("ยอมรับทั้งหมด") and `.cwc-setting-button` ("การตั้งค่าคุกกี้") both visible on first load.
- Settings panel (`.cwc-category-item` × 3: necessary/analytics/marketing) opens correctly on `.cwc-setting-button` click. Both toggleable categories default to **off** already, and each is independently click-toggleable via its `.cwc-switch` — confirmed with a real synthetic click before adding the test.
- Category title text matches `COOKIEWOW_ANALYTICS_PATTERNS`/`COOKIEWOW_MARKETING_PATTERNS` exactly: `คุกกี้ในส่วนวิเคราะห์` (analytics) and `คุกกี้ในส่วนการตลาด` (marketing).
- Save button `.cwc-save-setting-wrapper button` reads "ยืนยันตัวเลือกของฉัน" ("Confirm my choices").
- `tests/sites.json`'s `Techsauce (TH/PDPA)` entry (`preference: "custom"`, analytics on / marketing off) passed with `dom:cookiewow:custom`, banner dismissed, and `chrome.storage.sync.categoryPreferences` confirmed matching the request before the harness accepted the run — this proves real per-category persistence, not just banner dismissal.

**Headless gap, real and reproducible:** the identical site/config fails with `SKIP — No banner detected (already consented or geo-gated)` under `npm run test:e2e` (headless) but `PASS`es cleanly under `npm run test:e2e:headed`. Cookie Wow appears to suppress its banner for automated/headless browser fingerprints. Anyone re-running this regression target must use headed mode, or the SKIP will be silently misread as "nothing to test" rather than "wrong mode."

No footer/settings reopen path was found on this install — nothing further to verify there.

### CookieHub
**Handler files:** `dom-handler.js` (`executeCookieHubFlow`) + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `monday.com` | US/CCPA | Live-verified 2026-08-09 in a real headed Playwright run with the extension loaded: Reject All, Accept All, and Custom (per-category) all complete and are correctly recorded (`dom:cookiehub:reject_all` / `accept_all` / `custom`). Found via Wappalyzer's public CookieHub customer list, not `cookiehub.com` itself (see below). |

**Live verification (2026-08-09):** The initial pass (see `docs/cmp-roadmap.md` history) added CookieHub as a declarative-only `rules/cmps.json` entry from general knowledge of the product's default theme, without a confirmed live site. `cookiehub.com`'s own marketing site was tried first (the user's example URL, `cookiehub.com/iab-tcf-v23`) but its own CookieHub integration was found genuinely broken at the time (`window.cookiehub.openDialog()` threw `Cannot read properties of undefined (reading 'appendChild')`), so it isn't a usable regression target. Wappalyzer's public "websites using CookieHub" list surfaced real customer sites instead (`monday.com`, `semrush.com`, `yotpo.com`, `plugins.jetbrains.com`, `uploadcare.com`, and others), and `monday.com` was used for live verification.

That verification found the original declarative-only assumptions wrong in two ways: `.ch2-container` is a **class**, not an id (the original entry used `#ch2-container`), and — more importantly — the **first-layer banner in US/CCPA mode has no direct Deny All button at all**, only "Accept all cookies" and a "Cookie settings" opener; Deny All (`.ch2-deny-all-btn`) only exists inside the settings modal (`.ch2-settings`), alongside per-category toggles (`.ch2-settings-option`, checkbox `input.ch2-switch-value`) and a `.ch2-save-settings-btn`. So a plain declarative reject action was silently unreachable for any CCPA-region visitor. Rebuilt as a full `dom-handler.js` flow: Accept All still clicks the first-layer `.ch2-allow-all-btn` directly; Reject All tries a direct `.ch2-deny-all-btn` click first (in case EU/GDPR mode shows one on the first layer — unconfirmed, see below) and otherwise opens settings and clicks its Deny All shortcut; Custom opens settings and sets each category individually.

Category toggles are matched by each option's **visible heading text** (`[role="heading"]` inside `.ch2-settings-option-details`), not CookieHub's internal `name="c-N"` attribute (publisher-configured, not a stable semantic id) — confirmed live as `c-1`=Necessary, `c-2`=Functional, `c-3`=Performance & analytics, `c-4`=Targeting on monday.com, but that numbering is not guaranteed to hold on other installs. First implementation matched against each option's *full* description text, which false-matched the Necessary option (whose own description mentions "ensuring good performance on our site") against the analytics pattern and silently tried to toggle a disabled switch — fixed by matching only the heading.

**Not yet confirmed:** EU/GDPR-mode first-layer banner markup (whether it exposes a direct Reject All, unlike the confirmed US/CCPA behavior) — flagged in `private/human-validation-backlog.md` for VPN-based validation.

### CookieYes
**Handler files:** `dom-handler.js` (`executeCookieYesFlow`) + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `emeablog.msasafety.com` | EU | Targeted live e2e passed July 19, 2026 (`dom:cookieyes:custom`), modern `.cky-*` widget markup. |
| `iabeurope.eu` | EU | Legacy self-hosted "Cookie Law Info" WebToffee plugin markup, added as a fixture 2026-08-09 — see the "legacy CookieYes markup" writeup below. Not yet live/headed re-validated. Geo-gated: the plugin only renders the banner for EU-detected IPs (`wt-cli-non-eu-country` body class observed from a non-EU session), so this needs an EU IP/VPN profile to validate. |

**Legacy CookieYes/"Cookie Law Info" markup gap (fixed 2026-08-09):** The current WordPress.org "CookieYes" plugin still ships two markup generations: the modern hosted `.cky-*` widget, and the older self-hosted "Cookie Law Info" plugin markup (`#cookie-law-info-bar`, `.wt-cli-cookie-bar-container`, `.cli_*` classes, `#cliSettingsPopup` modal) that some installs — including `iabeurope.eu`'s own cookie banner, which prompted this investigation — still run (confirmed live by fetching the site's actual bundled plugin JS, `wp-content/plugins/webtoffee-gdpr-cookie-consent/public/js/cookie-law-info-public.js?ver=2.5.3`). `#cookie-law-info-bar` was already a `rules/cmps.json` detector for `cookieyes`, and `executeCookieYesFlow`'s accept/reject click candidates already included the legacy ids (`#cookie_action_close_header`, `#cookie_action_close_header_reject`) — but `COOKIEYES_ACTIONABLE_SURFACE_SELECTORS`, the very first gate the function checks, only listed modern `.cky-*` selectors. So legacy-markup sites got detected (entered the `cookieyes` branch in `tryCMPs()`), then immediately bailed out via `hasVisibleSelector(COOKIEYES_ACTIONABLE_SURFACE_SELECTORS)` returning false — the working legacy click candidates were unreachable dead code. `emeablog.msasafety.com`'s own fixture (`tests/sites.json`) already listed `#cookie-law-info-bar` in `bannerSelectors`, suggesting this was a known-latent gap even before `iabeurope.eu` surfaced it.

Fixed by adding `#cookie-law-info-bar` / `.wt-cli-cookie-bar-container` / `#cliSettingsPopup` / `.cli-modal-dialog` to the actionable-surface and preference-surface selector lists, adding the current plugin's actual accept/reject/settings/save selectors (`.wt-cli-accept-all-btn`, `.cli_action_button[data-cli_action="accept"]`, `.cookie_action_close_header_reject`, `.cli_settings_button`, `#wt-cli-save-preferences-btn`) as additional click candidates, and adding a `setCheckboxStateByIdOrSelector()` helper so the custom-preference category toggles (`.cli-user-preference-checkbox[data-id="checkbox-<category>"]`, mapped from the plugin's default `functional`/`performance`/`advertisement` categories — `marketing` and `non-necessary`/`others` are also tried since some installs relabel them) work alongside the modern widget's `id="ckySwitch<category>"` toggles. None of this touches the modern `.cky-*` path, so `emeablog.msasafety.com` should not regress. **Not yet live-confirmed** — no browser session with the extension loaded was available this pass; the fix is grounded in reading the actual plugin JS served by `iabeurope.eu`, not a live click-through.

### Cookie Control by Civic
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `cookiecontrol.com` | US/global | Public banner is visible and the generic handler is implemented, but automated validation currently hits an anti-bot challenge. |
| `help.uis.cam.ac.uk` | EU | Targeted live e2e passed on Sunday, July 19, 2026 both without VPN and with the Browsec profile (`dom:cookiecontrolcivic:custom`). Re-passed after the 2026-08-12 fix below with no regression. |
| `peterborough.gov.uk/cookies` | EU | Fixed 2026-08-12 — see below. Now correctly reports `dom:cookiecontrolcivic:custom` instead of the previous false-positive `consentmanager:frame:deferred`. |
| `childrenscommissioner.gov.uk/privacy/cookies/` | EU | Fixed 2026-08-12 — see below. All three preference modes (reject_all/accept_all/custom) now live-verified. |

**Reject/custom finalize fix (2026-08-12).** `docs/cmp-roadmap.md` listed this as the #2 "Finish First On Existing Families" priority: `childrenscommissioner.gov.uk` failed reproducibly in custom mode, and `peterborough.gov.uk` showed handler overlap with `consentmanager:frame:deferred`.

- **Root cause, confirmed live.** `executeCookieControlCivicFlow()` correctly opens the preference panel and sets each category toggle via `setCookieControlCivicOptionalInputs()` (which matches on full section text — `/\banalytics?\b|\bstatistics?\b|.../i` etc. — not just the header, so it already handled this site's plain "Google Analytics"/"Marketing" headers correctly, unlike the narrower per-category `setCheckboxStateInVisibleSection()` calls that expect verbose phrasing like "Analytical cookies" and return `null` here). The real bug was in `finalizeCookieControlCivicPreferences()`, the shared save/close step: it only knew how to close the panel via `#ccc-dismiss-button` or `.ccc-close-button`, and returned `false` immediately if neither was found — before ever trying the `controller.hide()` JS-API fallback or the `#ccc-close` click that the function already had code for further down. childrenscommissioner.gov.uk's deployment exposes neither `#ccc-dismiss-button` nor `.ccc-close-button` — only a plain `#ccc-close` button — so every custom/reject attempt bailed with the toggles correctly set but never saved, leaving the banner up.
- **Fix:** each close mechanism (`#ccc-dismiss-button`/`.ccc-close-button` → `controller.hide()` → `#ccc-close`) now falls through to the next on failure instead of returning early on the first miss. Behavior-preserving for any site where the first mechanism already worked (e.g. `help.uis.cam.ac.uk`) — live-verified no regression there.
- **Peterborough's handler overlap explained, not a separate bug.** Once `executeCookieControlCivicFlow()` silently failed and returned `false`, `tryCMPs()` fell through past `cookiecontrolcivic` to a later false-positive match from the generic ConsentManager/DW frame handler (`consentmanager:frame:deferred`). With the real handler now completing successfully, it wins first and `peterborough.gov.uk` correctly reports via `dom:cookiecontrolcivic:custom`.
- **A dangerous false fix was ruled out, not shipped.** `#ccc-recommended-settings` ("I Accept Cookies" — the same id `rules/cmps.json`'s declarative `accept_all` action already uses, and also the button inside this site's preference panel) looked like a plausible fallback save/close control. Live-verified via direct cookie inspection that it is **not** a "save current selection" button: toggling only Analytics on and clicking it wrote `{"analytics":"accepted","marketing":"accepted"}` — it unconditionally accepts every category regardless of the toggle states set moments earlier. Using it as a close fallback would have silently turned real reject/custom selections into accept-all. `#ccc-close`, by contrast, was live-verified to preserve exactly the toggle state set beforehand (`{"analytics":"accepted"}` only, with marketing correctly omitted after leaving it off).
- Live-verified via the real extension across `reject_all`, `accept_all`, and `custom` on `childrenscommissioner.gov.uk`, plus regression passes on `help.uis.cam.ac.uk` and `peterborough.gov.uk`, all via `tests/validate.js`.

### Truendo
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `truendo.com` | EU/global | Targeted live e2e passed on Sunday, July 19, 2026 (`cmp_api:Truendo:custom`). |
| `sportradar.com` | EU/global | Targeted live e2e passed on Sunday, July 19, 2026 (`cmp_api:Truendo:custom`). |

`laola1.at` did not surface a fresh banner in the sampled session, so keep a second-family retest on the backlog.

### Clickio
**Handler files:** `dom-handler.js` + `rules/cmps.json` + `main.js` (`ACCEPT_OR_WARN_SITES`, host override only)

| Site | Region | Special notes |
|------|--------|--------------|
| `diariomotor.com` | EU | **Corrected 2026-08-12 (see "Reclassified" note below).** Accept-only via `ACCEPT_OR_WARN_SITES`. accept_all is genuinely free and live-verified; reject/custom is honestly reported as unsupported rather than claimed as working. |
| `mundokodi.com` | EU | Untouched throughout. Shares the same paid-decline-button pattern in `ACCEPT_OR_WARN_SITES` as diariomotor.com, but was not live-verified either way — do not assume it does or doesn't have the same redirect-on-reject behavior without checking. |

`atelevisao.com` still does not surface a fresh banner from this non-VPN environment (likely EU-geo-gated) — left as an honest, unverified gap, not claimed as passing.

**Reject/custom fix + regression-target correction (2026-08-12).** `docs/cmp-roadmap.md` listed this as the #1 "Finish First On Existing Families" priority: `diariomotor.com/diariomotor-sin-cookies/` failed reproducibly in custom mode with the banner still visible.

- **The regression target itself was wrong.** Live-verified (twice) that `diariomotor.com/diariomotor-sin-cookies/` — the site's own "pay to skip cookies" landing page — never renders `#cl-consent` at all; Clickio's scripts load but no banner appears there. The real Clickio banner is on the homepage and normal article pages. `tests/sites.json`'s `Diariomotor Clickio` entry now points at `https://www.diariomotor.com/` instead.
- **Two independent bugs in the shared `executeClickioFlow()`/`applyClickioAllOffAcrossTabs()` path, confirmed live:**
  1. The per-category checkbox matching (`.cl-consent-node-h4` title text against English-only regexes like `/store and\/or access information on a device/i`) never matches on this es-ES deployment — live inspection found `.cl-consent-node-h4` doesn't exist anywhere in this deployment's DOM at all, in any language, so `appliedCount` was always 0. The code then unconditionally called `applyClickioAllOffAcrossTabs()` for any non-accept_all preference (already the existing, intentional "custom = full reject when granular can't be verified" behavior, same precedent as spiegel.de's Sourcepoint privacy manager and Fides' TCF mode) — but that call's success was never factored into the gate, so even a fully successful bulk "disable all" click still hit `if (appliedCount === 0 ...) return false;` and the flow bailed before ever clicking Save.
  2. `applyClickioAllOffAcrossTabs()`'s own tab-switching was broken on real deployments: it looked for `.cl-consent-tabs__item` (doesn't exist on this site — live inspection found 0 matches) and `[title="Legitimate interest"]`/`[title="Manage partners"]` (English-only; this site's actual tab `title` attributes are the *localized* label, e.g. `title="Interés legítimo"`). The real, stable, language-independent hook — confirmed live — is `data-role="b_tab"` on each of the three tab nav links (Purposes/Legitimate interest/Manage partners, regardless of language). Without it, only the already-active first tab's "disable all" ever got clicked, silently leaving Legitimate Interest and Partner processing at their opted-in defaults even when the fix above landed.
- **A real safety bug, found while fixing the above:** the "open preferences" click used `.cl-consent__btn--outline`, a class shared by *three* controls on this site — the real settings opener (`data-role="b_options"`, "Gestionar opciones"), a hidden resurface link, and, critically, the first-layer paid decline link itself (`data-role="b_decline"`, "Rechazar por 0.99€/mes" — Reject for €0.99/month). `clickFirstVisible` picks the first visible DOM match, which was this paid decline link, not the real settings opener — meaning a reject/custom request could have clicked into a paid subscription control instead of opening the free preference center. Fixed by targeting `data-role="b_options"` explicitly, with a paid-text guard (`clickioLooksLikePaidAction()`) as a fallback for any older Clickio deployment without `data-role` attributes.
- **A related correctness bug in the Save step:** the save-button selector `.cl-consent__btn.cl-consent__btn--outline.cl-consent-node-a` actually matches `data-role="b_save_all"` ("Aceptar todo"/Accept all), not `data-role="b_save"` ("Aceptar lo seleccionado"/Save selected) — both share that class combination. Had the flow ever reached the save step before fix (1) above, it would have silently accepted everything regardless of the reject/custom toggles just set. Now targets `data-role="b_save"` explicitly.
- **The free reject path itself, live-verified end-to-end via manual DOM interaction before writing any code:** open the banner → click "Gestionar opciones" (`b_options`, not the paid "Rechazar por 0.99€/mes" `b_decline` link) → click "Deshabilitar todo" (`data-role="alloff"`) in each of the 3 tabs (Objetivos/Interés legítimo/Administrar socios, switched via `data-role="b_tab"`) → click "Aceptar lo seleccionado" (`data-role="b_save"`). This produced a real `__lxG__consent__v2` IAB TCF cookie with all purposes rejected — confirmed via direct cookie inspection, not just visual banner dismissal.
- **`main.js`'s `ACCEPT_OR_WARN_SITES` override removed for this host.** `www.diariomotor.com` had an explicit honest-warning entry here (`reason: "This Clickio wall currently offers accepting cookies or a paid consentless path. Reject/custom preferences are not available here without the subscription flow."`) that ran *before* `dom-handler.js`'s generic `tryCMPs()` ever got a chance, short-circuiting all CMP handling and reporting `REPORT_UNSUPPORTED_SITE` for every reject/custom request regardless of what `executeClickioFlow` could do. This was a reasonable conclusion at the time it was written — the paid decline link in the banner is genuinely misleading — but it missed the free reject path documented above. Removed so this host now routes through the generic, now-fixed Clickio family path for all three preference modes. `mundokodi.com`'s identical-looking entry was deliberately left in place — same visible pattern, but not independently live-verified, so it should not be assumed fixed by association.
- Live-verified via the real extension (`tests/validate.js`) across all three preference modes (`reject_all`, `accept_all`, `custom`) on `diariomotor.com`, plus `npm run test`/`npm run verify` for no regressions elsewhere.

**Reclassified back to accept-only, same day (2026-08-12).** A user tested the fix above live and reported two things: after "successfully" rejecting, the site redirected into a paywall requiring accept-or-subscribe; and revisiting the homepage afterward showed the banner again but the extension no longer handled it.

- **The free reject path above is real but doesn't get you what you actually want.** Re-verified live: clicking through the exact free path documented above (`b_options` → disable-all across all 3 tabs → `b_save`, "Aceptar lo seleccionado") does write a real reject TCF string — but the site's own script then redirects `location.href` to `/diariomotor-sin-cookies/` (the subscription-upsell landing page that was mistaken for a broken regression target in the fix above — it's actually the destination this exact flow sends you to), instead of returning you to the article you were reading. Confirmed via a clean side-by-side test: clicking `data-role="b_save_all"` ("Aceptar todo", accept everything) never redirects and keeps you on the page; clicking `data-role="b_save"` ("Aceptar lo seleccionado", used for any reject/custom selection) always redirects, regardless of which categories were toggled. This is a deliberate site-level behavior, not something click-automation can route around — the only free control that keeps you on your content is the one that accepts everything.
- **Reject also doesn't stick.** Separately confirmed live: after accepting, revisiting the same homepage URL does not re-show the banner (the site honors the accept decision). After rejecting, revisiting the exact same homepage URL — with the real reject cookie still present and unexpired — shows the full banner again anyway. Practically, a user who rejects gets re-prompted on every single page view with no way to actually read content without repeatedly refighting the same wall, while a user who accepts is left alone. This is the CMP-level analogue of a consent-or-pay wall even though a technically-free reject API call exists underneath it.
- **Verdict:** per `AGENTS.md`'s "do not overclaim support when a site really requires accept, subscription, or login," reject/custom on this host does not qualify as supported even though the underlying click sequence completes without error. `www.diariomotor.com` was re-added to `ACCEPT_OR_WARN_SITES` in `main.js`, with `reason` text describing the redirect-to-paywall behavior specifically (not the earlier, now-inaccurate "reject preferences are not available" wording — they *are* available, they just don't get you your content). `acceptSelectors` was updated to include `[data-role="b_agree"]` alongside the pre-existing text/class selectors. `tests/sites.json`'s `Diariomotor Clickio` entry moved back to the `tier: "n/a"`, empty-selectors pattern used for other honest consent-or-pay sites (Corriere della Sera, Il Sole 24 Ore, La Stampa, Il Messaggero) rather than asserting a preference mode automatically.
- **The underlying `executeClickioFlow`/`applyClickioAllOffAcrossTabs` fixes above were not reverted and remain correct** — the locale-blind matching, broken tab-switching, ambiguous open-preferences selector, and ambiguous save-button selector were all real, generic bugs independent of this site's specific redirect behavior. They stay fixed for the benefit of any other Clickio deployment that doesn't punish reject/custom the way this one does (`mundokodi.com` is a candidate but unverified either way).
- Live-verified via manual DOM interaction (both the redirect-on-reject and the accept-is-sticky/reject-isn't-sticky behaviors) before writing any code, then via the real extension (`tests/validate.js`) that `accept_all` still auto-completes cleanly (`site_specific:accept_all`) and `reject_all` correctly leaves the banner untouched rather than falsely reporting success.

### cookiesjsr

> December 14, 2026: `tim.com.br` loads cookiesjsr assets, but the banner it renders is Securiti's opt-in `cc-window`, handled by `executeSecuritiOptInBannerFlow` (`dom-handler.js`, reached from the `privacytoolsbanner` rule). In opt-in mode `.cc-dismiss` DECLINES; the americanas.com.br info-type banner the rule was written for, where dismiss only acknowledges, is untouched because the flow only runs when `.cc-type-opt-in` is visible. The same markup comes from the open-source cookieconsent library, where a stored "dismiss" counts as consent, so `.cc-dismiss` is clicked to decline only when Securiti's `#securitiCmpCookiePrefBtn` is present (December 25, 2026).
**Handler files:** `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `crealogix.com/en/cookie_docs` | EU | Targeted live e2e passed on Sunday, July 19, 2026 (`dom:cookiesjsr:reject_all`). |
| `pathosense.com/cookies/documentation` | EU | Targeted live e2e passed on Sunday, July 19, 2026 (`dom:cookiesjsr:custom`). |

Generic settings-panel handling is implemented via tab traversal (`performance`, `tracking`, `video`).

### privacymanager.io
**Handler files:** `dom-handler.js` (`executePrivacyManagerFlow`, `executeAdoptBannerFlow`, `setPrivacyManagerSliderState`) + `rules/cmps.json`

`executePrivacyManagerFlow` actually covers three visually distinct sub-surfaces under one handler, with different evidence status for each:

1. **Simple LGPD accept banner** (`.banner-lgpd-consent__accept`, `.push-notification--accept-button`) — live-validated, see `uol.com.br`/`terra.com.br` in `docs/site-support-matrix.md`'s Brazil/LGPD section. Accept-only in practice: there is no visible reject/custom control in this banner shell, so reject/custom requests silently fall through to the generic Angular slider path below, which has never been confirmed to exist on either site.
2. **AdOpt-branded banner** (`#cookie-banner`, `#adopt-accept-all-button`) — live on `exame.com`, but genuinely flaky on reject (see below), not a clean regression target.
3. **Generic Angular Material slider panel** (`#manageSettings`, `#saveAndExit`, `.notice-title`, `.mat-dialog-title.confirmationDialogTitle`, `#mat-slider`) — **zero live confirmation as of 2026-08-15**, see the search writeup below.

**2026-08-15 search for a live Angular-slider target.** The roadmap's "Finish First" item 3 called this out as needing a stable public regression target. A 2022 DuckDuckGo `privacy-configuration` bug report (issue #334, "privacymanager.io breakage") named four real sites that broke when `privacymanager.io` requests were blocked: `diepresse.com`, `weer.nl`, `pickmypostcode.com`, `geenstijl.nl`. Re-checking all four live, four years later:

- `pickmypostcode.com` — loads fine, but shows no `privacymanager`/`launchpad` script and none of the target selectors; it has moved to a different (uncatalogued) consent stack.
- `weer.nl` — loads fine, but now runs **Didomi** (`window.Didomi`, `sdk.privacy-center.org`), not privacymanager.io.
- `diepresse.com` and `estadao.com.br` (a separately-suspected Brazilian Launchpad target from `docs/site-support-matrix.md`'s Brazil pass) both **hung indefinitely** in this session's browser tooling (`navigate` timed out at 300s on repeated attempts, including a fresh tab) — could not be checked at all. `theverge.com`, the flagship Launchpad-adjacent site from earlier passes, timed out the same way. Whether this is bot-detection against the automation stack or a genuine load-time problem on these specific properties is unknown; either way, none of the three could be fingerprinted this session.
- `geenstijl.nl` — could not be fetched at all (network-level block on the fetch tool used to pre-check reachability before spending a browser timeout on it).
- `e-core.com` — previously documented (June 2026) as an "AdOpt / HubSpot hybrid" with Launchpad scripts present. Re-checked live 2026-08-15: **no Launchpad/privacymanager script is present anymore**, only `tag.goadopt.io` (pure AdOpt). This site appears to have removed Launchpad entirely since it was last catalogued.

Net result: the classic Angular slider surface this handler was built to support could not be located on any live, checkable site in this pass. It may still exist somewhere in LiveRamp's real customer base, but four independent 2022-era leads and one previously-documented site all came up empty or unreachable. Flagged in `private/human-validation-backlog.md` as an open follow-up — a differently-sourced lead (LiveRamp's own public customer list/case studies, rather than a 2022 breakage report) is the likely next step, plus retrying `diepresse.com`/`estadao.com.br`/`theverge.com` from an environment where they don't hang.

**AdOpt sub-path reproduced live 2026-08-15 (non-VPN), confirming the existing "needs investigation" status is still accurate:** clicking `exame.com`'s real "Do not sell" button does set a genuine `AdoptConsent` cookie recording the opt-out choice, but `#cookie-banner` itself never hides or changes state afterward — it stays fully visible and interactive, pixel-identical to before the click. "Accept" does not have this problem; only reject exhibits it. This means `waitForDismissal()` correctly times out and the flow reports failure (matching the documented `visible=none`-style non-VPN failures) — this is genuine AdOpt-side behavior on this deployment, not a selector or timing bug in `executeAdoptBannerFlow`. A real fix would need a different signal than DOM-visibility to confirm the reject succeeded (e.g. polling the `AdoptConsent` cookie itself), which is a larger scoped change than this pass covered — left as-is rather than guessing at a workaround without live confirmation it actually resolves the underlying flakiness.

**AdOpt (routed through this family via `executeAdoptBannerFlow`):** `exame.com`'s reject_all failed consistently (`recorded=none`, banner never dismissed) — fixed 2026-08-15. The button-text regex only matched `/não vender/i` (infinitive "vender", "to sell"), but the real button reads **"Não venda"** (imperative "venda") — a word-form mismatch, confirmed via a live DOM dump of the banner's actual buttons. Fixed to `/n[ãa]o vend[ae]r?/i`, matching both word forms and the accent-free variant. Verified 3/3 on both `Exame (BR/AdOpt Reject)` and `Exame (BR/AdOpt Accept)`.

### Iubenda
**Handler files:** `cmp-api-handler.js` (Tier 2) + `dom-handler.js` + `rules/cmps.json`

| Site | Region | Special notes |
|------|--------|--------------|
| `repubblica.it` | EU | Blocked for reject; honest paywall warning shown |
| `lastampa.it` | EU | Accept works; reject is paywall path |
| `ilmessaggero.it` | EU | Accept works; reject is paywall path |
| `ilsole24ore.com` | EU | Accept works; reject is paywall path |

### Le Monde (custom CMP)
**Handler files:** `main.js → handleLeMonde` + `dom-handler.js → "lemonde"` entry in cmps.json

| Site | Special notes |
|------|--------------|
| `lemonde.fr` | Split live behavior. Human-validated from an EU session on August 8, 2026 for both the French root path and `/en/`. The French root path can show a consent-or-pay wall (`Soutenez un journalisme fiable`) where reject/custom are not available without accepting, subscribing, or signing in; the handler must report the site-specific choice warning there and must not record a rejected consent. A site-specific Accept override on this root wall is treated as raw accept only and is validated working: do not run the post-accept settings recovery there, because Le Monde can turn that path into a withdrawal modal (`Souhaitez-vous retirer votre consentement`). If that withdrawal modal is already visible from an automatic recovery attempt, cancel it unless the user manually opened settings. The `/en/` path exposes Le Monde's configurable `gdpr-lmd` CMP and is validated for Reject All, Accept All, Accept All with CCPA do-not-sell, and Custom Functional. Reject clicks only explicit `denyAll`; Accept All uses the settings save path when the configurable surface exists so reopened preferences match the saved state, with `ads=false` only when CCPA do-not-sell is enabled. If the first layer exposes only raw Accept before settings, Accept All with CCPA do-not-sell reopens settings afterward and saves ads off before recording success on `/en/` only. The settings-save path also normalizes the first-party `lmd_consent` purpose map to the intended categories and mirrors the intended payload in extension storage so Le Monde's delayed cleanup cannot turn Custom Functional into reject-all. User-opened footer/settings links are suppressed immediately so users can inspect saved values without auto-dismissal; visible duplicate controls are synced from `lmd_consent` only while the settings surface is visible. Le Monde is gated out of generic DOM fallback so late banners cannot be raw-accepted by the declarative `lemonde` rule before the host-specific settings/CCPA path runs. |

### BBC (custom, document-start)
**Handler files:** `bbc-sourcepoint-hook.js`, `bbc-preferences.js`

| Site | Special notes |
|------|--------------|
| `bbc.com` | Cookie injection at document_start; avoids DOM click path entirely |

### LA Times (custom, document-start)
**Handler files:** `latimes-privacy.js`, `latimes-interstitial.js`

| Site | Special notes |
|------|--------------|
| `latimes.com`, `membership.latimes.com` | CCPA via rdp API + c_rdp cookie at document_start |

---

## OneTrust toggle manipulation — blast radius and known constraints (June 2026)

`forceOneTrustToggleState`, `disableVisibleOneTrustToggles`, and `enableVisibleOneTrustToggles`
are called from every OneTrust reject, accept, and custom-preference flow in both
`cmp-api-handler.js` (MAIN world) and `dom-handler.js` (ISOLATED world). A behavior change
in any of these silently affects every OneTrust site.

**Known constraint — label click in `forceOneTrustToggleState`:**
The label click at the end of `forceOneTrustToggleState` is intentional. It fires a reverting
`change` event (checked → !checked) immediately after the native setter's `change(false)`.
This tells OneTrust's internal handler "state changed then reverted — nothing to do." Without it,
the single `change(false)` event triggers heavy consent processing on some OneTrust builds
(confirmed: reuters.com became unresponsive / hung). Do not remove this label click from the
shared function.

**How to fix toggle behavior for a specific host without breaking others:**
Create a host-gated function that omits the label click and call it only from that host's code
path. The existing `applyOneTrustToggleDirectById` in `cmp-api-handler.js` is the established
pattern — it is only called from `handleOneTrustCustom`, with `UpdateConsent`-driven DOM sync now
enabled generically except on known-bad hosts (currently zoom.com, where those change events
corrupt OneTrust's reopen state).

**Minimum retest when changing any OneTrust toggle helper or surface router:**
reuters.com, thomsonreuters.com (no hang), people.com or another People-family US privacy-choice
flow, cnbc.com, fifa.com, schwab.com, one simple direct-button banner such as kpmg.com, and at
least one site from the canadiantire.ca / zoom.com custom-preference set.

**Privacy-center state rule (June 21, 2026):**
For OneTrust privacy centers that expose only a settings opener plus `Confirm My Choices`,
prefer `OneTrust.Accept()` / `OneTrust.RejectAll()` first, then use direct DOM sync only as
visual reconciliation, and keep the old label-click toggle helper as the fallback. Thomson
Reuters' homepage and People's US `OSSTA_BG`-style flow are the motivating cases: they are better
modeled as "OneTrust API state + confirm dismissal" than as bespoke per-toggle exceptions.
The routing decision for that CCPA/privacy-choice path is now selector/model-driven rather than
host-driven: route through the CCPA privacy-choice flow only when the rendered OneTrust model
exposes actual opt-out controls such as `_BG` group ids (`OSSTA_BG`, `SPD_BG`) or matching
category-row text. A visible footer opener like `#ot-do-not-sell` / `Your Privacy Choices`
is not sufficient on its own, because Zoom and similar GDPR-style builds can expose that opener
while still using ordinary `C000x` categories underneath.
`custom` must also stay on the real OneTrust custom-preference path even when
`ccpaDoNotSell=true`; otherwise People-family privacy-choice sites collapse to a generic
CCPA/reject flow, record `CCPA handled`, and skip the actual custom category save the user asked
for. Treat "privacy-choice custom" and "privacy-choice reject" as different surface behaviors.
For generic OneTrust opening logic, prefer these surfaces in order:
1. visible banner action buttons (`Reject`, `Reject All`, `Accept All`)
2. explicit preference-center controls (`#onetrust-pc-btn-handler`, `.ot-sdk-show-settings`)
3. `ToggleInfoDisplay`-backed openers such as inline `manage choices` links
This keeps KPMG-style banners in the shared OneTrust model instead of requiring a host exception.
Once a OneTrust settings surface is open, save/confirm selection should be scoped to a visible
preference-center root that actually contains category controls. Do not let a page-level
`#onetrust-accept-btn-handler` outrank the in-modal confirm button just because it appears
earlier in the DOM; that can collapse a reject/custom flow back into an accept-style shell click.
Likewise, do not classify `Agree & Proceed` as a save button. Some PC2 builds, such as KPMG,
place that accept-style button next to the real preference save (`Submit All Preferences`).
Reuters-class hosts (`reuters.com`, `thomsonreuters.com`) are the known exception to that
visual-reconciliation step: once the API state is written, synthetic toggle events should be
avoided because they can re-enter heavy OneTrust processing and freeze the page.
For every API-backed OneTrust save, the handler now also installs a lightweight, page-lifetime
reconciliation listener. When a structural OneTrust settings opener is user-activated, it
silently mirrors the persisted `OptanonConsent` group map into the newly rendered group-id
checkboxes. This is deliberately group-id based, emits no input/change events, and does not
depend on English labels or a site-specific footer-text whitelist. It addresses the class of
"consent stored but Manage Cookies shows defaults" regressions while preserving Reuters' no-event
constraint.
Thomson Reuters also no longer belongs in the forced OneTrust DOM-cleanup bucket: its live
homepage dismisses cleanly through OneTrust's own confirm/reload path, so aggressive node
removal is more likely to destabilize the page than to help.
Because some OneTrust privacy-center flows perform a top-level reload as part of save, the
`content/main.js` cooldown guard now allows one controlled retry after a reload when the same
OneTrust surface is still visible. This keeps reload-backed dismissals from getting stranded
behind the normal 15-second same-page cooldown.
Separately, some privacy-center flows legitimately stay busy longer than the initial
main-world wait window even without a reload: open footer/settings entry, apply API state,
confirm, settle, then dismiss. `content/main.js` now gives a short grace window when a
OneTrust MAIN-world flow has already emitted `__emc_pre_handle__`, so Tier 4 does not race in
and reopen the same modal a second time while the first pass is still finishing.
When the opener used a footer/settings control rather than the currently visible banner button,
capture and restore the page scroll position after the save/dismiss sequence. This prevents
People-family and similar footer-opened OneTrust flows from leaving the user stranded at the
bottom of the page after automation completes.
Some OneTrust builds can also reopen or restyle the preference center shortly after a successful
save even though the `OptanonConsent` groups are correct. The shared post-save settle watcher is
intentionally bounded and observes OneTrust DOM/style mutations briefly after save; if a stale
surface reappears, it closes or visually hides that surface and restores the original scroll.
That watcher is strictly automation-only: a trusted click on a structural OneTrust footer/settings
opener stops it before OneTrust renders the user-requested preference center. Footer review must
show the saved choices and remain interactive; it must never trigger a second dismissal pass.

---

## OneTrust category matching (December 25, 2026)

`oneTrustCategoryKind()` decides which user preference controls a OneTrust category. It exists in both `dom-handler.js` and `cmp-api-handler.js`; keep the copies in sync. Order: `_BG` privacy-choice groups (do-not-sell), then the standard ids `C0001`-`C0005`, then the category's own label, and only then the full row text.

- **Why not the row text first:** it includes the description. Live, "Advertising" on rbcroyalbank.com and "Social media" on thomsonreuters.com were filed as analytics, so allowing analytics also allowed them.
- **Why so many languages:** an unrecognized label follows the user's "uncategorized" choice. With that set to accept, "Werbe-Cookies" or "Cookies de publicidad" on a site with custom ids was accepted while advertising was off.
- A label naming two purposes needs the stricter one (advertising).

This reaches every OneTrust site in every mode. Retest the full OneTrust set, with and without VPN.

## CMP family drift detection (added August 8, 2026)

`tests/validate.js` checks, on every `npm run test:e2e` invocation (no separate command), whether
the CMP actually present on a site's live page still matches what `tests/sites.json`'s `cmp` field
declares. This exists because both `nytimes.com` and `spiegel.de` drifted on the same day — one
switched CMP family entirely (Sourcepoint → Fides), the other kept its CMP but changed its banner
enough that the existing handler no longer works — and neither showed up as an obvious failure:
the harness's own leniency (an empty `consentSelectors` array vacuously "passing", and no check on
*which* handler actually fired) let both regressions through silently. See the live drift notes
under "Sourcepoint" above for what was actually found.

How it works, deliberately without duplicating `rules/cmps.json`:
- It reuses the same `detectors` (`css_selector`, `js_global`, `script_src`) already declared per
  CMP in `rules/cmps.json` — the file `dom-handler.js` uses at runtime — so a CMP fingerprint only
  ever lives in one place. A small supplemental list in `tests/validate.js`
  (`SUPPLEMENTAL_CMP_SIGNATURES`) covers only the CMPs with no `rules/cmps.json` entry because
  they're handled exclusively by a dedicated frame content script (`AppConsent`, `Ketch`). Fides
  used to live here as "worth detecting but not supported" — it has a real `rules/cmps.json`
  entry now (added 2026-08-09, see the "Fides" section above) and comes through the main list.
- `tests/sites.json`'s free-text `cmp` field (e.g. `"OneTrust / consent-or-pay"`, `"Sourcepoint
  (USNat)"`) is split on `/` and matched by substring against every known CMP id/name, so hybrid
  labels resolve against every family they mention. `"Needs validation"` is treated as nothing to
  compare against.
- The check scans every frame on the page (not just the top frame) for any detector match, and
  only flags a mismatch when it found a *different*, known CMP than the one declared — if nothing
  is detected at all (banner didn't render this run, already consented, geo-gated), that's treated
  as ambiguous, same as the existing SKIP semantics, not evidence of drift.
- It runs immediately after the banner-detection wait, before the harness decides whether to SKIP,
  so a stale `bannerSelectors` assumption (built for the CMP a site *used to* run) doesn't prevent
  the drift itself from being caught.

A CMP family drift failure means **the site changed, not necessarily the code** — re-verify which
handler needs to run there (new CMP entirely, or the same CMP with a changed banner) before
assuming any other test result on that row, or the existing implementation, is at fault.

**Runs on a schedule, not just manually.** `.github/workflows/e2e-weekly.yml` runs the full suite
every Tuesday — non-VPN sites on a GitHub-hosted runner automatically, VPN/geo-gated sites on a
self-hosted runner (see `CONTRIBUTING.md` → "Weekly VPN runner setup"). This is what would have
caught both the `nytimes.com` and `spiegel.de` drift above on the day it happened instead of
whenever someone next ran the suite manually.

---

## Change → Minimum retest matrix

When you change a file, test at least the sites marked ✅ below.
Sites marked 🔵 are lower risk but worth a spot-check if time allows.

| Changed file | Must test | Spot-check |
|-------------|-----------|------------|
| `cmp-api-handler.js` | reuters.com, cnbc.com, fifa.com, schwab.com, ceespronkstore.com, nytimes.com, dw.com, euronews.com, theguardian.com | bbc.com, ft.com, lemonde.fr |
| `dom-handler.js` | reuters.com, bloomberg.com, forbes.com, cnbc.com, schwab.com, ceespronkstore.com | euronews.com, dw.com |
| `rules/cmps.json` (OneTrust entry) | reuters.com, bloomberg.com, disney.com, theverge.com | ft.com |
| `rules/cmps.json` (Shopify entry) | ceespronkstore.com | — |
| `rules/cmps.json` (Complianz entry) | qualityminds.com | — |
| `rules/cmps.json` (Cookie Information entry) | cookieinformation.com | — |
| `rules/cmps.json` (Cookie Control by Civic entry) / `finalizeCookieControlCivicPreferences` | help.uis.cam.ac.uk, childrenscommissioner.gov.uk, peterborough.gov.uk/cookies | cookiecontrol.com |
| `rules/cmps.json` (Clickio entry) / `executeClickioFlow` / `applyClickioAllOffAcrossTabs` | diariomotor.com | atelevisao.com (EU-geo-gated; may not surface a banner outside VPN) |
| `main.js` (`ACCEPT_OR_WARN_SITES`) | Only the one host each entry covers | mundokodi.com (shares diariomotor.com's pre-fix pattern but is not independently verified — do not assume it should be removed too) |
| `rules/cmps.json` (Sourcepoint entry) | spiegel.de | theguardian.com, ft.com |
| `rules/cmps.json` (Fides entry) / `cmp-api-handler.js` (`CMP_HANDLERS.Fides`) | nytimes.com | wired.com |
| `rules/cmps.json` (Transcend entry) / `cmp-api-handler.js` (`CMP_HANDLERS.Transcend`) | factsmgt.com | — |
| `dom-handler.js` (`executePortalCookieBannerFlow`) / `rules/cmps.json` (Portal Cookie Banner entry) | lush.com/de/en | — |
| `rules/cmps.json` (Didomi entry) | euronews.com | — |
| `rules/cmps.json` (ConsentManager entry) / `cm-frame-handler.js` | dw.com, bernstein-sanitarios.pt | lush.com/de/en (must NOT be handled by cm-frame-handler — see `CM_FRAME_EXCLUDED_SITES`) |
| `dom-handler.js` (`executeCookieHubFlow`) / `rules/cmps.json` (CookieHub entry) | monday.com | semrush.com, yotpo.com, plugins.jetbrains.com |
| `dom-handler.js` (`executeCookieYesFlow`) | emeablog.msasafety.com (modern `.cky-*` markup) | iabeurope.eu (legacy markup, needs EU IP/VPN) |
| `sp-frame-handler.js` | theguardian.com, ft.com | spiegel.de |
| `main.js` (coordinator logic) | reuters.com, cnbc.com, schwab.com, ceespronkstore.com, nytimes.com, lemonde.fr, theguardian.com | dw.com, bernstein-sanitarios.pt, euronews.com |
| `main.js` (site-specific handler) | Only the one site that handler covers | — |
| `heuristic.js` | Any site where other tiers fail | — |
| `tcf-interceptor.js` | nytimes.com (GDPR), spiegel.de, zeit.de | reuters.com |
| `bbc-*.js` | bbc.com only | — |
| `latimes-*.js` | latimes.com only | — |

---

## The OneTrust USNat modal pattern (learned from Disney/ESPN, May 2026)

**Pattern:** Some US sites (CCPA/California) show a "Notice of Right to Opt Out of Sale/Sharing"
using OneTrust in USNat mode. This modal differs from the standard GDPR banner:

- **No** "Privacy Settings" / "Cookie Settings" opener button
- Toggles (e.g. "Selling, Sharing, Targeted Advertising") appear **directly** on the modal
- The confirm button is `#onetrust-accept-btn-handler` labeled **"Submit"** (not "Accept All")

**How to detect:** `isUSNat = submitBtn && /\bsubmit\b/i.test(submitBtn.textContent)` — no `isVisible` check (button is temporarily invisible during React reconciliation, causing false negatives if gated on visibility).

**Current approach (as of May 2026):**
1. Call `OneTrust.RejectAll()` (reject) or `OneTrust.Accept()` (accept) — commits consent to the `OptanonConsent` cookie immediately.
2. For reject: wait up to 600 ms for DOM toggles to flip OFF. If they stay ON, force them OFF via `setOneTrustTogglesOffNow()` (native setter + events, no label click) before the Submit attempt.
3. Try `dispatchSyntheticClick` on Submit — succeeds on some OneTrust builds.
4. After 400 ms, if modal still visible: call `closeOneTrustUSNatModal()` — tries `OneTrust.Close()`, then removes `#onetrust-banner-sdk`, `#onetrust-pc-sdk`, `.onetrust-pc-dark-filter` from DOM and clears overflow locks. Safe because consent is already committed by step 1.

**Confirmed root cause (May 2026):** Disney's OneTrust build checks `event.isTrusted` on the Submit click handler. Synthetic events (`isTrusted = false`) are silently ignored. Confirmed by: `OptanonConsent` cookie shows `groups=C0004:0,C0002:0` (opt-out saved by `RejectAll()`) but modal remains visible. DOM removal is the correct and safe fallback.

**What we tried and abandoned:**
- Fixed 400 ms delay → Submit click only: isTrusted check blocks synthetic click; modal remained.
- DOM toggle manipulation via `forceOneTrustToggleState()` (native setter + label click): label click triggered React's onClick synchronously → re-render reverted the toggle before Submit read it. Fixed by `setOneTrustTogglesOffNow()` (no label click), kept as pre-click insurance for OneTrust builds that do read DOM toggle state on Submit.
- `isVisible(submitBtn)` in USNat detection: React reconciliation makes button temporarily invisible → false negatives → fell through to GDPR accept path. Fixed by removing the visibility gate.
- Guard returning `false` when toggles visible but Submit absent: caused all SPA polls to defer indefinitely in some timing windows.

**MAIN_WORLD_ONLY_SITES requirement:** All OneTrust USNat sites must be in `MAIN_WORLD_ONLY_SITES`.
Tier 4 (dom-handler.js) for `accept_all` clicks `#onetrust-accept-btn-handler` directly from
cmps.json with no API call, bypassing `ccpaDoNotSell` entirely. For `reject_all`, Tier 4's
`executeOneTrustUSNatDirect` calls `disableVisibleOneTrustToggles()` + Submit, also ignoring
`ccpaDoNotSell`. Without this guard, whichever tier fires first wins and may produce wrong results.

**Sites confirmed using this pattern:** `disney.com`, `espn.com`. Likely also: `disneyplus.com`,
`hulu.com`, `abc.com` (all Disney properties), `nike.com`, and potentially other large US companies
using OneTrust for USNat.

---

## The MutationObserver concurrency anti-pattern (learned May 2026)

**Problem:** Attaching async functions directly as MutationObserver callbacks on React/SPA sites
causes browser freezes. React SPAs produce hundreds of DOM mutations/second. Without a concurrency
guard, each mutation triggers a new concurrent async execution (each holding a 4-second polling
loop), saturating the JS event queue.

**Symptoms:** Browser becomes completely unresponsive on affected sites. Extension popup may
falsely show "Rejected" (false-positive `waitForDismissal` before the real modal disappears).

**Fix pattern:**
```js
// cmp-api-handler.js style: debounce + _trying flag
let _trying = false;
const observer = new MutationObserver(() => {
  if (_handled || _trying) return;
  clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => tryHandlers(), 100);
});

// dom-handler.js style: running flag in the closure
let running = false;
const observer = new MutationObserver(async () => {
  if (running) return;
  running = true;
  try { /* work */ } finally { running = false; }
});
```

**Rule:** Any new MutationObserver that wraps async work MUST include a concurrency guard.
Any new async function called from a MutationObserver MUST be idempotent or guarded.

---

## SPA polling strategy (adopted May 2026)

**Problem:** On React/Next.js SPAs (Disney, Bloomberg, etc.), a MutationObserver fires
continuously even after `_handled = true`, because React re-renders DOM on every state change.
This caused a dismiss/re-show loop: the handler re-entered after the banner was dismissed,
clicked Submit again, and kept cycling.

**Root cause:** `_handled = true` stops `tryHandlers()` from running, but only if the
MutationObserver fires AFTER `_handled` is set. On SPAs, the race window between the
handler returning and `_handled` being set (which can span an `await`) creates re-entry.

**Fix:** Detect SPA frameworks at startup and replace the MutationObserver with a fixed
polling schedule. Once `_handled = true`, all scheduled checks are no-ops.

**SPA detection (MAIN world — cmp-api-handler.js):**
```js
function isSPA() {
  return !!(window.__NEXT_DATA__ || window.___gatsby || window.__nuxt__ || window.__vue_app__);
}
```

**SPA detection (ISOLATED world — dom-handler.js, DOM attributes only):**
```js
function isSPA() {
  if (document.getElementById('__next')) return true;
  if (document.querySelector('script#__NEXT_DATA__')) return true;
  if (document.getElementById('__nuxt')) return true;
  if (document.querySelector('[data-v-app]')) return true;
  if (document.documentElement.hasAttribute('ng-version')) return true;
  return false;
}
```

**Polling schedule:** `[300, 800, 1800, 3500, 6000, 10000]` ms for Tier 2;
`[500, 1200, 2500, 4500, 8000]` ms for Tier 4.

**Trade-off:** If a site re-shows a banner AFTER the last polling window (> 10s),
the extension won't catch the re-show. This is intentional — a single banner dismissal
is better than an infinite dismiss/re-show loop.

**Sites classified as SPA by this detection:**
- `disney.com` — Next.js (`__NEXT_DATA__`) ✓
- `espn.com` — Next.js (`__NEXT_DATA__`) ✓ (same Disney infrastructure)

---

## Observer / listener audit (May 2026)

All async event sources audited for loop risk:

| Source | File | Guard | Risk | Notes |
|--------|------|-------|------|-------|
| MutationObserver (Tier 2) | `cmp-api-handler.js` | `_handled` check + SPA polling | Low | Observer disabled for SPAs |
| MutationObserver (Tier 4) | `dom-handler.js` | `running` flag + SPA polling | Low | Observer disabled for SPAs |
| Guardian retry loop | `cmp-api-handler.js` | `_handled` stops interval | Low | 10s lifetime, 400ms cadence |
| FT outcome tracker | `main.js` | `stop()` on match or 20s timeout | Medium | `tick()` async fn called from both setInterval and MutationObserver with no concurrency guard — benign for now (reporting only), but worth adding a guard if FT behavior changes |
| `_sp_queue` hook | `cmp-api-handler.js` | Fires once on SP init | None | One-shot callback |
| Site-specific handlers | `main.js` | `isFlowCoolingDown()` | Low | DW, FT, Euronews all gated |

**One known medium-risk pattern:** `trackFTOutcome()` in `main.js` attaches an async `tick()`
to both a `setInterval` and a `MutationObserver` without a concurrency guard. Concurrent
`tick()` calls are safe today (they only read cookies and call `reportAction`), but if `tick()`
ever does DOM writes, add a `let ticking = false` guard matching the dom-handler.js pattern.

---

## zoom.com loop-detection trigger (observed May 2026)

**Updated finding (May 9, 2026):** Reproduced in a live headed Chromium session with the extension
loaded. The repeated Accept All reports on `zoom.com` were coming from
`content/cm-frame-handler.js`, not from OneTrust. The handler recorded
`consentmanager:frame` three times on the same page and the browser landed on
`https://www.zoom.com/en/trust/acceptable-use-guidelines/`, which then triggered the loop
circuit breaker. Fix: add `www.zoom.com` to the ConsentManager frame-handler skip list.

**Regression note (May 12, 2026):** The same false-positive ConsentManager frame path also showed
up on `www.forbes.com` and `www.bloomberg.com`. Those sites use top-level OneTrust on the
homepage, but incidental CM-like frame patterns were enough for `content/cm-frame-handler.js` to
misfire, which matched reports of homepage redirects and duplicate/triplicate counts. Fix: extend
the frame-handler skip list to include `www.forbes.com` and `www.bloomberg.com`.

**NBC News sibling issue (May 13, 2026):** `www.nbcnews.com` also exposed incidental
ConsentManager-like frame patterns. In live extension-backed tracing, the homepage redirect on
reject was caused by `content/cm-frame-handler.js` recording `consentmanager:frame` and navigating
 to an article page, while the real OneTrust `ot-group-id-SPD_BG` CCPA toggle remained unchanged.
Fix: add `www.nbcnews.com` to the ConsentManager frame-handler skip list, and route NBC News
through the visible OneTrust `Your Privacy Choices` opener instead of the CNBC-specific
reload-on-save path.

**Loop-detection thresholds:** 3 identical reports within 12 s (FAST) or 5 within 45 s (SLOW)
trigger auto-disable. "Identical" = same site + preference + method + page URL.

**OneTrust homepage nuance:** Zoom's homepage can expose `OptanonConsent` /
`OnetrustActiveGroups` with all-accepted values even while a visible collapsed OneTrust shell is
still on screen. That means cookie state is not enough to determine user-visible success here.
The visible Accept control on the homepage shell is the close icon
`.onetrust-close-btn-handler.ot-close-icon.banner-close-button`; a plain DOM `.click()` on that
control successfully dismisses the shell in live testing. The extension now uses that for Zoom's
`accept_all` path.

**Reject All status:** fixed. The Zoom OneTrust privacy-center flow now dismisses correctly for
reject after targeting the real preference-center confirm path and using stricter dismissal checks.

**Custom mapping status:** fixed. Zoom's visible OneTrust categories map cleanly to the extension's
custom settings:
- `C0004` Targeting = `Advertising`, but forced OFF whenever `ccpaDoNotSell` is ON
- `C0003` Functional = `Functional`
- `C0002` Performance = `Analytics`

Verified in a live headed browser session with a mixed custom profile
(`functional=true`, `analytics=false`, `advertising=false`, `ccpaDoNotSell=true`):
`OptanonConsent` was written with `groups=C0004:0,C0003:1,C0002:0,C0001:1`.

**Footer reopen-path update (June 12, 2026):** Zoom's footer openers are
`#ot-do-not-sell.ot-sdk-show-settings` (`Your Privacy Choices`) and a second
`.ot-sdk-show-settings` link (`Cookie Preferences`). The old Zoom-specific cleanup path was too
destructive: it removed `#onetrust-pc-sdk` plus broad `.ot-sdk-container` / `.ot-sdk-row`
scaffolding after consent handling, which could break those footer reopen links even though the
banner itself had been dismissed successfully. Fixed by narrowing Zoom cleanup to remove only
currently visible OneTrust surfaces, leaving the hidden reusable preference-center structure intact
for later footer-triggered reopens.

**Footer opener update (July 19, 2026):** Zoom exposes two structural OneTrust openers:
`#ot-do-not-sell.ot-sdk-show-settings` (`Your Privacy Choices`) and its sibling
`.ot-sdk-show-settings` (`Cookie Settings`). After a reload, Zoom's own first control can fail
silently while the sibling opens the native preference center immediately. The extension bridges
only `#ot-do-not-sell` to that sibling by id/class, without text matching, scroll restoration,
modal styling, or synthetic preference-center lifecycle work. The targeted headed regression now
covers custom consent, both footer controls, close/reopen, and the first click after reload in
both the normal and VPN profiles.

**Footer reopen-path constraint (June 20, 2026):** After adding `applyOneTrustToggleDirectById`
to the custom-preference path (for canadiantire.ca toggle-state correctness), the footer "Cookie
Settings" link produced `otBannerSdk.js: Cannot read properties of undefined (reading
'removeAttribute')`. Root cause: `applyOneTrustCustomPreferencesViaApi` was calling
`applyOneTrustToggleDirectById` after every `UpdateConsent` call to sync DOM state. On Zoom,
`UpdateConsent` correctly records consent in OneTrust's internal state — the `change` events fired
by `applyOneTrustToggleDirectById` triggered OneTrust's handler, corrupting the state
`otBannerSdk` needs to reopen the PC from the footer link. The safer generic rule is now:
mirror DOM state after `UpdateConsent` unless the host is in
`ONETRUST_SKIP_API_DOM_SYNC_HOSTS` (currently zoom.com). That keeps tabbed preference centers
such as FIFA and Canadian Tire aligned without growing a new allowlist for every host whose Save
button reads DOM state.

**Canadian Tire footer-state update (June 24, 2026):** Canadian Tire's OneTrust flow respects the
saved consent choices, but its preserved preference-center DOM can redraw stale cached toggle
values when the footer `Cookie Settings` link is opened immediately after handling. The
preserve-DOM path now installs a bounded post-save sync for expected OneTrust groups and a
reopen-click sync burst, so the footer reopen reflects the latest saved toggle state without a
page refresh. The same flow also restores the consent-run scroll baseline so the page does not
remain stranded at the footer after OneTrust handling.

## zeit.de refresh-loop investigation (2026-08-09)

**Reported symptom:** `zeit.de` goes into a refresh loop with the extension active. No live
browser session with the extension loaded was available during this pass (Claude in Chrome was
not connected), so this is a static-analysis-driven fix, not a live-confirmed root cause —
**flag for live/headed re-validation on `zeit.de` before treating this as closed.**

**What was ruled out:**
- Double-handling between `dom-handler.js` and `sp-frame-handler.js`: `rules/cmps.json`'s
  `sourcepoint` entry has no `actions` block and `tryCMPs()` explicitly skips `cmp.id ===
  'sourcepoint'`, so only `sp-frame-handler.js` ever clicks on Sourcepoint sites — no
  double-click race.
- The generic Sourcepoint initial-banner reject path (`sp-frame-handler.js`'s
  `tryClick(selectors)` → `waitForDismissal()` → `report()`, used for zeit.de's direct
  `.sp_choice_type_REJECT_ALL` button): the July 19, 2026 validator rerun
  (`private/human-validation-backlog.md`) recorded a clean single `Consent recorded (container
  persists but buttons gone)` result for zeit.de, which is inconsistent with a click that itself
  triggers a full-page reload (that would either show a fresh banner or destroy the frame context
  before `report()` runs). This doesn't rule out a *newer* regression on this path, but it means
  the reload is not obviously explained by the click-then-reload race already documented for
  spiegel.de's Accept flow and Sourcepoint privacy-manager Save.
- `startFrameCooldown()` uses `sessionStorage`, which survives same-tab reloads, so a report that
  actually lands should suppress re-triggering across a reload for 20s (60s after a detected
  loop). If reports are landing, the loop should self-terminate quickly via
  `background/service-worker.js`'s loop detector (3 identical reports in 12s or 5 in 45s,
  keyed on site+preference+method+page URL) — a *user-visible* refresh loop implies the reports
  either aren't landing, or the page URL changes on every reload so the loop key never repeats.

**Root cause found (verified statically, not yet live-confirmed on zeit.de itself):**
`content/tcf-interceptor.js` defines `window.__tcfapi` and answers `getTCData`/`addEventListener`
with `eventStatus: 'tcloaded'`, `cmpStatus: 'loaded'`, `gdprApplies: true` — but the `tcString`
field was hardcoded to `''` regardless of preferences. `utils/tc-string-builder.js` already
contained a correct, spec-shaped encoder (`buildTCString`), but it's ESM-only and nothing wires
it into the actual MAIN-world content script (no bundler; `scripts/build.mjs` just copies files
verbatim) — it was only ever exercised by its own unit test. So every site got a stub claiming
"consent obtained" with no actual consent string. A publisher whose ad/paywall stack validates
the TC string itself (not just `eventStatus`) can treat an empty string as a broken/incomplete
consent state and retry — plausible for a subscription/ad-funded German publisher like zeit.de
with a stricter ad-tech integrity check than most sites in `tests/sites.json`.

Separately, and independently confirmed by reading `content/tcf-interceptor.js`'s manifest entry:
it runs **without** `all_frames: true`, so only the top frame gets `window.__tcfapi`. Per the IAB
TCF spec, cross-origin frames (ad-vendor tags, prebid wrappers loaded by the publisher's own ad
stack) can't call a same-name global in a different origin directly — they locate the CMP via a
hidden `__tcfapiLocator` iframe and relay calls over `postMessage`. That locator frame and relay
were entirely absent, so any cross-origin script on the page got **no** CMP response at all
(not even the empty-string stub), which is the more likely trigger for a strict publisher's
"no consent signal found" retry/reload behavior than the empty tcString alone.

**Fix applied:** `content/tcf-interceptor.js` now (1) creates a hidden `__tcfapiLocator` iframe
and relays `postMessage` `__tcfapiCall` requests to `window.__tcfapi`, matching what a real CMP
does for cross-origin callers, and (2) builds a real, spec-shaped, base64url TC string from the
same bit-packing algorithm as `utils/tc-string-builder.js` (duplicated inline — MAIN-world classic
scripts can't `import` — rather than left as dead code only the unit test exercises). Neither
change alters click/selector logic on any site, so no click-based flow (which never depended on
`__tcfapi`) should regress. Covered by new tests in `tests/content/guards.test.js` (locator frame
creation + postMessage relay, non-empty `tcString`) and unchanged existing coverage in
`tests/unit/tc-string.test.js`. **Must still be live/headed re-validated on `zeit.de` itself**
(and spot-checked on `nytimes.com` / `spiegel.de` per the retest matrix above) before this is
described as resolved rather than "fix applied, pending confirmation" in
`docs/site-support-matrix.md` or `private/human-validation-backlog.md`.

## TCF v2.3 Disclosed Vendors segment (2026-08-09)

Per https://iabeurope.eu/all-you-need-to-know-about-the-transition-to-tcf-v2-3/, TCF v2.3's only
TC-string encoding change is making the previously-optional Disclosed Vendors segment mandatory,
enforced from March 1, 2026 (TC strings created before that date remain valid indefinitely; no
change to the TCF Policy Version field or to any CMP API command/field per that source).
`utils/tc-string-builder.js` and `content/tcf-interceptor.js` both now append a `.`-joined
Disclosed Vendors segment (`SegmentType=1`, `MaxVendorId=0`, `IsRangeEncoding=0`) after the Core
String. Since this extension doesn't model individual vendors — `MaxVendorId` is already 0 in the
Core String's own vendor-consent range — the appended segment is an honestly-empty "no vendors
disclosed" declaration, not fabricated vendor-level data. This keeps the emitted TC string
spec-valid post-enforcement without overclaiming vendor disclosure tracking this extension
doesn't do.

## marriott.com — CCPA modal repeatedly opening and auto-closing (2026-09-05)

**User report:** on `https://www.marriott.com/reservation/rateListMenu.mi` (hotel search
results), the OneTrust popup keeps appearing and automatically closing 4-5 times per page load,
from a US session with no VPN.

**Live investigation findings (via the in-app browser, no VPN, US session):**

- `marriott.com` is a Next.js SPA (`window.__NEXT_DATA__` is present), so `cmp-api-handler.js`'s
  `isSPA()` check routes it through the scheduled-poll retry path — `tryHandlers()` fires
  unconditionally at bootstrap plus fixed checkpoints at 120/400/1200/2500ms (prefs re-check) and
  300/800/1800/3500/6000/10000ms (SPA schedule), roughly 10 separate invocations across one page's
  lifetime, each of which re-attempts the OneTrust flow if `_handled` is still `false`.
- A fresh (cookie-cleared) visit shows **no on-screen OneTrust banner at all** for a normal US
  visitor: `interactionCount=0` and the `OptanonConsent` cookie already carries an all-on default
  (`groups=1:1,3:1,4:1,6:1`) that OneTrust set silently, without ever rendering UI. The only
  consent-related control anywhere on the page is a persistent footer link with
  `id="ot-sdk-btn"` / class `ot-sdk-show-settings`, labeled "Tracking Preferences" (Marriott's
  copy for OneTrust's standard "Your Privacy Choices" opener), which is present on every page load
  regardless of consent state — it is not conditional on a banner being shown.
- `hasAnyOneTrustPrivacyChoicesEntry()` (used by `shouldUseOneTrustPrivacyCenterOptOut()` to decide
  whether to run the CCPA opt-out flow at all) checks only for the *DOM presence* of this opener,
  not whether anything is actually visible on screen. Since the opener is always present, the
  reject/opt-out flow (`handleOneTrustPrivacyCenterReject`) is attempted on every scheduled
  `tryHandlers()` retry, and — because nothing was on screen to begin with —
  `openOneTrustPreferenceCenter()` clicks the real, visible footer link to open real, user-visible
  UI that would not otherwise have appeared.
- Manually opening the preference center and calling the real
  `window.OneTrust.UpdateConsent('Category', '3:0')` / `'4:0'` / `'6:0'` API confirmed the
  underlying consent write completes and is reflected in the `OptanonConsent` cookie within about
  1 second on this site — the OneTrust API path itself is reliable here. Marriott's category rows
  use bare numeric `data-optanongroupid` values (`1`, `3`, `4`, `6`) rather than the more common
  `C000x` convention, which happens to line up correctly with the same bare-numeric keys OneTrust
  writes into the `OptanonConsent` cookie's `groups=` field, so the extension's group-ID matching
  (`expectedOneTrustConsentGroupsForPrefs` / `waitForOneTrustConsentGroups` in `main.js` and
  `cmp-api-handler.js`) is not a mismatch here.
- What was missing: nothing in `handleOneTrustPrivacyCenterReject` / `handleOneTrustPrivacyCenterAccept`
  prevented re-clicking that footer opener on a *later* scheduled retry if the first attempt's
  completion signal (`waitForOneTrustConsentGroups` / `finalizeOneTrustHandled`'s
  `waitForDismissal`) missed its timeout window — plausible on `rateListMenu.mi` specifically,
  a heavy, continuously-mutating live-pricing/personalization page, even though the underlying
  `UpdateConsent`/`RejectAll` call had almost certainly already committed. Each later retry then
  re-opened the same real, on-page UI, producing the reported repeated open/close flicker. This is
  the same class of problem already solved once for `privacy.thewaltdisneycompany.com` in
  `handleDisneyPrivacyChoices()` (a persistent-UI page with no natural dismissal signal, fixed by
  marking `_handled = true` directly after a successful click rather than waiting on
  `waitForDismissal`), but that fix was host-specific and never generalized to the shared
  `handleOneTrustPrivacyCenterReject`/`Accept` path that footer-only CCPA sites like Marriott hit.

**Fix applied (`content/cmp-api-handler.js`):** a first attempt used a hard one-shot
`_oneTrustHiddenSurfaceOptOutAttempted` flag (mirroring `syncOneTrustConsent()`'s
`_proactiveSynced` pattern) that permanently blocked a second proactive open of a fully-hidden
surface after the first. **That version was caught and reverted during this pass's own regression
sweep**: `node tests/validate.js --site=CNBC` failed with the toggle stuck opted-in
(`ot-group-id-OSSTA_BG expected=false actual=true`) — cnbc.com turns out to hit the exact same
"nothing visible, only the footer opener exists" branch (confirmed by the harness's own
`bannerFound` check never seeing a banner there either, same as Marriott), but genuinely needs
more than one attempt: its first proactive open can lose a race with the page's own hydration, and
a later scheduled retry is what actually lands the API call. The one-shot flag silently ate that
necessary retry.

The shipped fix instead **rate-limits** rather than one-shots: a module-level
`_oneTrustHiddenSurfaceLastOpenedAt` timestamp plus a 4-second
`ONETRUST_HIDDEN_SURFACE_REOPEN_COOLDOWN_MS` cooldown. When `handleOneTrustPrivacyCenterReject` or
`handleOneTrustPrivacyCenterAccept` is about to open a surface that has **nothing currently
visible** (no banner, no preference-center, no visible actionable control — i.e. the only reason
to act is the always-present footer opener), it's only allowed to do so again once 4 seconds have
passed since the last such open — still allows cnbc.com-style multi-attempt recovery, just spaces
the attempts out instead of letting every one of the SPA schedule's ~6 checkpoints (300ms through
10s) reopen real, on-page UI back-to-back. A **currently visible** banner or preference-center
surface is completely unaffected by this cooldown and is retried on every scheduled check exactly
as before. This is a generic, non-host-gated fix (not a Marriott-specific branch): it applies to
any OneTrust CCPA deployment that relies solely on a persistent footer opener with no banner (the
same shape now confirmed live for `cnbc.com` and `nbcnews.com` too, alongside `schwab.com`).

**Full regression sweep after switching to the cooldown design** (`node tests/validate.js
--site="<name>"`, non-VPN/US, each rerun individually): `CNBC`, `CNBC (Accept + CCPA Opt-Out)`,
`NBC News`, `NBC News (Accept + CCPA Opt-Out)`, `FIFA`, `FIFA (Reject All)`, `Thomson Reuters
Homepage`, `Thomson Reuters Privacy Statement`, and `KPMG OneTrust Article` all pass with correct
toggle states and recorded activity — covering `handleOneTrustPrivacyCenterReject`,
`handleOneTrustPrivacyCenterAccept`, and `handleOneTrustCustom`, the three entry points that touch
the new cooldown. (`Reuters` and `Forbes` skipped with "no banner detected" in this run, consistent
with this doc's existing "session-sensitive" notes for those two rather than anything new.)

**Validation status — not yet fully live-confirmed end-to-end on the real reported page.** Live
testing in this pass was limited to `marriott.com`'s homepage and the OneTrust API in isolation
(confirmed: SPA detection, no-banner default state, persistent footer opener, and a real
`UpdateConsent` call landing in ~1s) via the in-app browser, which is not the same engine/profile
as the automated `tests/validate.js` Playwright harness. Direct navigation to
`reservation/rateListMenu.mi` without an active search session returns an "Expired Session" page
(likely session/referrer-gated), and driving Marriott's full destination/date search flow in the
automation environment used for this investigation did not succeed, so the exact repeated
open/close symptom was not reproduced live with the real extension loaded, and the fix has not
been re-verified against a live repro on the actual search-results page.

Two `tests/sites.json` fixtures were added (`Marriott`, `Marriott (Accept + CCPA Opt-Out)`,
homepage-scoped) to give this code path standing regression coverage, but both currently **SKIP**
under `node tests/validate.js --site=Marriott`: with `EMC_DEBUG_CONSOLE=1`, the page logs a 403 on
a resource load before OneTrust's footer opener ever appears, so the harness never gets a banner
or footer control to interact with at all. This is consistent with edge/bot-mitigation (Marriott
is a large hospitality site, plausibly Akamai Bot Manager or similar) treating the Playwright
automation fingerprint differently than the in-app browser session used for the manual
investigation above — the same class of gap already documented for `cookiecontrol.com` elsewhere
in this file ("hit an anti-bot challenge... keep in inventory as a regression target but not as a
clean automation pass"). Not evidence against the fix; just means this fixture can't yet serve as
automated proof of it.

**Flagged in `private/human-validation-backlog.md` for a manual headed re-test**: run a real hotel
search through to `reservation/rateListMenu.mi` with the rebuilt extension loaded in a real Chrome
profile (reject_all, and accept_all+ccpaDoNotSell=true) and confirm (a) the popup no longer
repeatedly opens/closes, (b) the OneTrust cookie still ends up reflecting the correct category
state, and (c) reopening "Tracking Preferences" from the footer afterward shows the saved state
rather than a stale one.

### Follow-up (2026-09-06): the cooldown fix above was not enough — deeper root cause found

**User report on the rebuilt extension** (`v1.4.0-dev.20260906T034234Z`, confirmed to actually
contain the cooldown fix by grepping `dist/content/cmp-api-handler.js`, ruling out a stale-build
false alarm): the popup still opened and closed 5 times on `reservation/rateListMenu.mi`, and —
the important new detail — **the choice didn't stick**: the same 5x cycle repeated again on the
next page load, meaning consent was never actually being recorded, not just that the UI was
flickering.

That "doesn't persist" detail pointed at a different, deeper bug than pure open-frequency. Re-read
of `commitOneTrustPreferenceProfile` (the function `handleOneTrustPrivacyCenterReject`/`Accept`
call after opening the preference center) found it: after clicking the real "Confirm My
Choices"/save button, `settleOneTrustAfterAction()` waits up to ~1.5s for OneTrust's own dismissal,
and if the surface is *still* visible after that, force-hides it via inline `display:none` — gated
only on `document.cookie.includes('OptanonConsent=')`, i.e. *some* OptanonConsent cookie existing
at all (true from the very first page load, before any of our own category changes), **not** on
the cookie's `groups=` actually matching what we just asked for. Only *after* this force-hide does
`commitOneTrustPreferenceProfile` check `waitForOneTrustConsentGroups(expectedGroups, 2000)` and
return `false` if it still doesn't match.

Net effect on a slow/busy page like Marriott's live search results: the popup visibly closes
(because we force-hid it) — looking, to the user, exactly like a successful save — while the
function is internally still returning `false` because the real group-match check failed. The
previous cooldown fix only changed *how often* the next attempt could re-open the (now-hidden)
surface; it did nothing about the surface needing to be *visibly reopened at all* for every one of
those retries, since each retry has no way to resume a surface it already hid — it has to click the
footer opener again, showing real, on-page UI each time. That's the actual mechanism behind "closes
each time, but never actually saves, and starts over on the next page load."

**Fix applied (`content/cmp-api-handler.js`), replacing the cooldown approach entirely:** once
`handleOneTrustPrivacyCenterReject`/`Accept` has opened a hidden surface and successfully read its
real category structure via `oneTrustCategoryEntries()` (cached in
`_oneTrustHiddenSurfaceCategoryEntries`), every later attempt within the same page load retries
purely through `window.OneTrust.UpdateConsent()` — no DOM click, nothing shown to the user at all
— via the new `retryOneTrustHiddenSurfaceSilently()`, which mirrors the existing silent
`syncOneTrustConsent()` pattern already in this file. This caps the number of times a user can ever
*see* the popup at one per page load (the first discovery attempt), while every subsequent retry
keeps trying to actually land the correct consent state in the background until it succeeds or the
page's retry budget (~10s) runs out — directly answering both parts of the user's report: far
fewer visible opens, and continued attempts to make the choice actually stick rather than giving up
after one force-hidden "looks closed" attempt.

**Full regression sweep re-run against this deeper fix** (same 9 fixtures as before, `node
tests/validate.js --site="<name>"`, non-VPN/US): `CNBC`, `CNBC (Accept + CCPA Opt-Out)`, `NBC
News`, `NBC News (Accept + CCPA Opt-Out)`, `FIFA`, `FIFA (Reject All)`, `Thomson Reuters Homepage`,
`Thomson Reuters Privacy Statement`, and `KPMG OneTrust Article` all still pass with correct toggle
states and recorded activity. Also re-ran the full unit suite (`npm run test:unit`, 339/339) and
`npm run test:static` — both clean.

**Still not live-confirmed on the actual reported page**, for the same reasons as before (session-
gated direct URL, and the automated harness gets bot-blocked with a 403 on `marriott.com` before
OneTrust's opener ever renders — confirmed unchanged with `EMC_DEBUG_CONSOLE=1`). This fix is
based on: (1) a concretely-identified code defect (force-hide before group-verification) that
directly explains both symptoms in the user's report, (2) a design that mirrors an existing,
already-proven pattern in this same file rather than a novel mechanism, and (3) a full regression
sweep confirming no other OneTrust site regressed — but it has not been watched end-to-end on
Marriott's real search-results page with a real, headed Chrome profile. That remains the
outstanding ask in `private/human-validation-backlog.md`.

### Third iteration (2026-09-06, same day): actual live repro finally landed on `default.mi`

**User report on the rebuilt extension** (with the silent-retry fix above): reproduced on
`marriott.com/default.mi` itself (not just the search-results page) — the popup opened twice and
resolved on first load, but **every reload after that got stuck**: the panel opened and required a
manual close, and closing it made it reopen again immediately, indefinitely. The user also
attached a DevTools screenshot of the open Preference Center and its element tree.

That screenshot was the breakthrough: it showed Marriott's real, native
`<button class="ot-pc-refuse-all-handler">Reject All</button>` sitting right there in the DOM,
alongside "Confirm My Choices" and "Accept All". Live-testing that exact button directly (open the
PC via `#ot-sdk-btn`, click `.ot-pc-refuse-all-handler`) showed it correctly writes the cookie
**and** updates every visible toggle's `checked` state, all within about a second — a single,
guaranteed-correct native action.

`handleOneTrustPrivacyCenterReject` was deliberately *avoiding* this button whenever real category
rows exist (`preferPreferenceCenterPersistence`, present since the original July 19, 2026 OneTrust
refactor — not something introduced by this investigation), in favor of setting each category via
`UpdateConsent`/DOM toggles individually and then clicking "Confirm My Choices" separately. That
choice makes sense for `custom` mode and for the `accept_all` + `ccpaDoNotSell` hybrid (neither of
which a blanket Reject All could satisfy), but for a **plain `reject_all` preference** it has no
purpose — a native Reject All produces the identical end state — and it has far more places to lose
a race on a slow page: set toggle → dispatch change/input events → locate the save button → click
→ wait → verify group match → force-hide if still visible. On `marriott.com`, that dance was
finishing with the panel force-hidden (from `settleOneTrustAfterAction`'s "some cookie exists"
fallback) before the group-match check ever passed, so the function kept returning `false` — and
because the module-level state that would let the *silent* retry (from the previous fix) take over
is reset on every real page load, a *fresh* reload had no cached category structure yet, forcing a
brand-new *visible* open every single time, with nothing ever completing it — matching "opens,
never auto-closes, reopens immediately after I close it, forever."

**Fix applied:** added `canUseDirectRejectAll = prefs?.globalPreference === 'reject_all'` and used
it to bypass `preferPreferenceCenterPersistence` in both of `handleOneTrustPrivacyCenterReject`'s
direct-click gates — a plain reject_all now always prefers a site's native Reject All/Refuse All
button when one is visible, before ever falling through to the granular per-category flow. Custom
mode is unaffected (never reaches this function) and the accept_all + ccpaDoNotSell hybrid is
unaffected (`canUseDirectRejectAll` is `false` there, so it still goes through the granular path
exactly as before).

**Full regression sweep re-run a third time**: all 9 fixtures (`CNBC`, `CNBC (Accept + CCPA
Opt-Out)`, `NBC News`, `NBC News (Accept + CCPA Opt-Out)`, `FIFA`, `FIFA (Reject All)`, `Thomson
Reuters Homepage`, `Thomson Reuters Privacy Statement`, `KPMG OneTrust Article`) still pass — none
of them lost their native-button-driven reject_all behavior or regressed. `npm run test:unit`
(341/341, two new tests added covering `canUseDirectRejectAll`'s scoping and the silent-retry
caching from the previous iteration) and `npm run test:static` both clean. Rebuilt `dist/`
(`v1.4.0-dev.20260906T041330Z`).

**What this does *not* fully solve, on purpose, deferred rather than risked:** with this fix, a
reload will still very briefly show the popup and auto-close it (fast and reliable now, not stuck)
rather than never showing anything at all — because nothing in `handleOneTrustPrivacyCenterReject`
or the proactive `syncOneTrustConsent()` currently checks "is the cookie already correct?" before
deciding to act. `syncOneTrustConsent()` already exists specifically for the fully-silent, no-UI
resync case, but it never sets `_handled = true` after succeeding, so it doesn't stop the visible
open path from *also* running — and `syncOneTrustConsent()` itself has a separate, pre-existing
nuance (it calls a bulk `RejectAll()` for *any* `ccpaDoNotSell !== false` case, including the
accept_all hybrid, which isn't quite right either). Fixing that would eliminate the reload flash
entirely, but it means touching a function shared by every OneTrust site in this codebase, and this
investigation has already caused two real regressions (`cnbc.com` twice) from under-tested changes
to shared OneTrust code this same day. Deliberately left alone this pass — flagged in
`private/human-validation-backlog.md` as a real, understood, but not-yet-safe-to-ship follow-up.

### Fourth iteration (2026-09-06): the direct-Reject-All fix broke kpmg.com and cnbc.com

**User report:** on the rebuilt extension, `kpmg.com` got auto-disabled ("Auto-disabled for
kpmg.com... turned itself off here after 4 repeated 'success' reports on the same page") and the
user reported `cnbc.com` hitting the same class of issue. The user's own diagnosis was sharp and
correct: "it seems your test harness is not properly validating the impacted websites" — neither
`cnbc.com` nor `kpmg.com` had a `tests/sites.json` fixture exercising `reject_all` through the
code path this investigation's third iteration had just changed (KPMG's only fixture tests
`custom`, which never reaches `handleOneTrustPrivacyCenterReject`; CNBC's `reject_all` fixture
happened to resolve via `dom-handler.js`'s parallel declarative path in the `tests/validate.js`
Playwright environment, not `cmp-api-handler.js`, so the harness's own race conditions were
silently masking the very code path this session kept editing). The user's explicit instruction:
build a test that reliably detects the issue *before* changing code again, confirm it fails, then
fix, then confirm it passes — for `cnbc.com` and `kpmg.com` specifically, deferring `marriott.com`
since Akamai already blocks this session's automated tooling there.

**Root cause, confirmed live by driving the real DOM directly on `kpmg.com`** (`home.kpmg`/
`kpmg.com` is not Akamai-blocked in this session's browser, unlike `marriott.com` and `cnbc.com`):
clicking `kpmg.com`'s native "Reject All Optional Cookies" button — **both** the top-level banner's
own `#onetrust-reject-all-handler` and the preference center's own `.ot-pc-refuse-all-handler` —
correctly writes the rejected `OptanonConsent` cookie, but then **reloads the page** as a
site-authored side effect of the button's own click handler (confirmed by the JS execution context
being destroyed mid-script immediately after the click). This is the exact same class of behavior
already known and handled for `cnbc.com` (`ONETRUST_RELOAD_ON_SAVE_HOSTS` /
`REJECT_RELOAD_GUARD_HOSTS`, with a dedicated `dispatchPreHandleIfOneTrustFlowStarts()` →
`persistPendingPreHandleAction()` (localStorage, survives the reload) → `flushPendingPreHandleAction()`
(recognizes the pending action on the next page load and reports it exactly once, using the
original `actionToken` so the background's duplicate-check dedupes it) recovery mechanism —
**but that mechanism only runs inside `commitOneTrustPreferenceProfile`, which the third
iteration's `canUseDirectRejectAll` shortcut bypasses entirely.** So for `cnbc.com` (already
guard-listed) the pre-handle signal was simply never dispatched from the new code path, and the
activity report was lost on every real-world run that happened to hit
`cmp-api-handler.js`'s native-button click instead of `dom-handler.js`'s path. For `kpmg.com`
(not guard-listed at all, since this reload behavior had never been observed there before), there
was no persistence mechanism to lose in the first place — every fresh page load re-attempted the
whole flow from scratch with no memory of the previous attempt, which is exactly the shape
`utils/loop-detection.js`'s loop-breaker exists to catch (3 identical site+preference+method+URL
reports within 12s → auto-disable).

**New deterministic test infrastructure, built and run *before* any fix** (per the user's explicit
instruction), because the existing options couldn't reliably catch this:
- `tests/validate.js`'s live-site fixtures can't: `cnbc.com` returns "Access Denied" from
  `errors.edgesuite.net` (Akamai) against this session's automation, and even when reachable, its
  own dom-handler.js-vs-cmp-api-handler.js race is non-deterministic run to run.
- A `page.addScriptTag`-only harness like `tests/e2e-platform-fixtures.js` can't either: it never
  loads the real extension, so it can't exercise `main.js`'s coordinator, the real
  `chrome.runtime`/`chrome.storage` messaging, or `background/service-worker.js`'s actual
  loop-breaker — exactly the parts of the system this bug lives in.

Built `tests/onetrust-reload-loop.js` instead: it loads the **real unpacked extension** (real
`--load-extension`, real service worker, real loop-detection) via Playwright, but serves **local
HTML fixtures** (`tests/fixtures/onetrust-reload/{kpmg,cnbc}-onetrust-reload.html`) **under the
real hostnames** (`https://kpmg.com/us/en.html`, `https://www.cnbc.com/`) via `page.route()`
interception — so `window.location.hostname` genuinely matches every host-keyed check in
`cmp-api-handler.js`/`main.js`, while the page content, timing, and the reject-button's
reload-triggering behavior are fully controlled, live-site-independent, and immune to Akamai.
Each fixture replicates the real DOM shape confirmed live (banner + preference center, real
selector classes/ids, real category structure) and reloads on reject-all click exactly like the
real site. The test then polls `chrome.storage.local` for `unsupportedSites[<site>].autoDisabled`
(the loop-breaker firing = bug reproduced) and `stats.recentActivity` (a matching entry required =
proof the reload didn't just look survived, it was actually reported).

**Two real bugs were found and fixed while building this**, not just the target one:
1. The fixture's own first draft made `window.OneTrust.RejectAll()` (the raw API, used by the
   silent `syncOneTrustConsent()` resync) trigger the *same* reload as the button click — producing
   a runaway false-positive loop (182 reloads in one run) that had nothing to do with the real bug.
   The real OneTrust SDK's API methods don't reload pages when called directly; only the specific
   button elements have that site-authored onclick side effect. Fixed in the fixture, not the
   extension — this was purely a test-double mistake, caught by the test's own absurd 182-navigation
   result rather than silently passing.
2. The fixture's `#onetrust-consent-sdk` wrapper was a plain static `<div>`, which — with no
   fixed/absolute-positioned children yet — collapsed to a nonzero block-level box even while both
   the banner and preference center were `display:none`. `isVisible()` requires both
   `display !== 'none'` **and** a nonzero bounding rect, and the real site's actual wrapper has
   zero natural size (confirmed live: `{w: 0, h: 0}` on `marriott.com`'s equivalent wrapper) because
   its children are taken out of flow. The fixture's nonzero wrapper made
   `openOneTrustPreferenceCenter`'s `settingsVisible` check wrongly true from page load, which
   skipped the real "open the preference center" click entirely — so the granular
   `commitOneTrustPreferenceProfile` path ran instead of the direct-click shortcut this test exists
   to exercise, silently *not testing the thing it was built to test*. Fixed with explicit
   `width:0;height:0` on the wrapper and `position:fixed` on its banner/PC children, matching the
   real site's layout.

Both are good reminders that a fixture is code with its own bugs, and a passing (or wrongly-passing)
result from one needs the same "does this actually exercise what I think it does" scrutiny as the
thing under test — confirmed here by explicitly checking browser console output
(`EMC_DEBUG_CONSOLE=1`) to see *which* code path actually fired, not just trusting the final
PASS/FAIL.

**Fix applied**, in two parts:
1. `content/cmp-api-handler.js`: both of `handleOneTrustPrivacyCenterReject`'s direct-Reject-All
   gates now call `dispatchPreHandleIfOneTrustFlowStarts(expectedOneTrustConsentGroupsForPrefs(prefs), method, prefs?.globalPreference)`
   *before* clicking (not after — a reload can destroy the page's JS context before any
   post-click reporting would otherwise run), exactly mirroring what
   `commitOneTrustPreferenceProfile` already does for its own save click.
2. `content/main.js`: added `kpmg.com` to `REJECT_RELOAD_GUARD_HOSTS`, the existing, precedented,
   per-host allowlist that gates whether `persistPendingPreHandleAction()` actually writes anything
   — mirroring exactly how `cnbc.com`/`www.nbcnews.com`/`thomsonreuters.com` are already handled.

**Validated in this order, exactly as the user asked:**
1. `node tests/onetrust-reload-loop.js` **before** the fix: both `kpmg.com` and `cnbc.com` FAIL
   with "the action was never recorded (0 matching entries in stats.recentActivity) — the reload
   lost the success report" — the harness correctly detects the real bug.
2. Applied the two-part fix above.
3. `node tests/onetrust-reload-loop.js` **after** the fix: both PASS — 2 navigations (1 real
   reload), exactly 1 reject click, exactly 1 recorded activity entry, correct final cookie
   groups, not auto-disabled.
4. Full regression sweep re-run a fourth time: all 9 `tests/sites.json` fixtures from the third
   iteration (`CNBC`, `CNBC (Accept + CCPA Opt-Out)`, `NBC News`, `NBC News (Accept + CCPA
   Opt-Out)`, `FIFA`, `FIFA (Reject All)`, `Thomson Reuters Homepage`, `Thomson Reuters Privacy
   Statement`, `KPMG OneTrust Article`) still pass. `npm run test:unit` (341/341) and `npm run
   test:static` both clean.

Added `npm run test:e2e:onetrust-reload` (`node tests/onetrust-reload-loop.js`) as a standing,
deterministic regression test for this exact bug class — reload-on-reject-triggering OneTrust
hosts — independent of live-site availability or bot-mitigation. **Deliberately not chained into
`test:e2e:platforms`**: that script's own `e2e-platform-fixtures.js` currently has six pre-existing,
unrelated failures (Globo LGPD, SBT LGPD ×2, Netshoes ×2, SP gov LGPD ×2, Correios ×2,
Radio-Canada ×2 — all "notice-only" banners in `dom-handler.js`/`rules/cmps.json` reporting
`accepted_notice` instead of their fixture's expected method) that would `&&`-short-circuit before
ever reaching this new test. Not investigated or touched this pass — out of scope for this
session's focus, and flagged in `private/human-validation-backlog.md` instead.

**`marriott.com` still not validated end-to-end**, per the user's own instruction to defer it
(Akamai blocks this session's automated tooling there, on both `tests/validate.js` and manual
browser probing — confirmed again this session, "Access Denied" from `errors.edgesuite.net`).
Marriott's fixes from the first three iterations (cooldown → replaced by silent-retry caching →
direct-Reject-All for plain `reject_all`) remain live-unconfirmed on the actual reported page,
though the direct-Reject-All fix itself is the same mechanism now proven correct on `kpmg.com`
and `cnbc.com`. If Marriott is picked up again, build it a local fixture the same way this
iteration did for KPMG/CNBC — do not rely on live-site access to `marriott.com` from this
environment.

### Fifth iteration (2026-09-06, same day): the fourth iteration's fix ALSO failed in production — reverted

**User report, same day, after the fourth iteration was shipped and confirmed passing the new
`tests/onetrust-reload-loop.js` suite:** a screenshot showing `www.cnbc.com` auto-disabled after
**9** repeated "success" reports (not the 4 from the third iteration's bug — worse), and
`kpmg.com` "in an infinite reload loop" that the user called "Unacceptable." The user asked two
pointed, correct questions: *"Why are we not saving OneTrust results properly anymore?"* and
*"Is the test harness ensuring we are not in 'auto-disable' mode and thinking it's working?"*

The second question was exactly right. The fourth iteration's `tests/onetrust-reload-loop.js`
suite passed — both fixtures showed 1 reload, 1 recorded activity entry, no auto-disable — but a
synthetic fixture with a 150ms reload delay and a single-toggle category structure evidently did
not faithfully reproduce whatever causes the real post-reload
`oneTrustConsentGroupsMatch(payload.expectedGroups)` check (in `flushPendingPreHandleAction()`,
`content/main.js`) to fail on the real sites. The real sites almost certainly have more complex
category structures, different timing, or both, than the fixture modeled — and unlike the fourth
iteration's own investigation (which caught and fixed two real bugs *in the fixture itself* before
declaring victory), this time the fixture's remaining gap from reality wasn't caught before
shipping. The practical result: on the real sites, `flushPendingPreHandleAction()` was very likely
failing its `expectedGroups` match and clearing the pending action instead of recovering it, so
`bootstrap()` fell through to a fresh attempt on every single reload — which still correctly
applied and re-reported "success" each time (explaining "it did get rid of banners" and the
correctly-incrementing repeated reports), but never stopped, for `kpmg.com` seemingly without end
and for `cnbc.com` long enough to reach 9 reports before the loop-breaker's window thresholds
finally caught up.

**Decision: stop iterating on this mechanism and revert it entirely**, rather than attempt a
sixth fix. Reasoning:
- This is the **third real production regression** this investigation has caused on previously
  stable sites (`cnbc.com` twice, `kpmg.com` once) from the same underlying change
  (`canUseDirectRejectAll`), each "fix" validated only in an environment that turned out not to
  match reality (first no test at all, then a synthetic fixture that itself needed two rounds of
  its own bug-fixing and still wasn't faithful enough).
- The change was originally made to fix `marriott.com` — which, due to Akamai blocking this
  session's tooling, was **never actually confirmed to work** even once. The known, demonstrated
  cost (repeated real breakage on two working sites) has been consistently higher than the
  unconfirmed benefit.
- A revert removes the risky *action* (clicking a button proven to reload the page on multiple
  real sites) rather than adding another layer of compensating machinery on top of a mechanism
  that has now failed twice to survive contact with real sites. Removing a risky action is a
  fundamentally more trustworthy class of fix than adding a new recovery path for it, especially
  under the time pressure of "just caused a live incident, fix it now."

**Fix:** `content/cmp-api-handler.js`'s `canUseDirectRejectAll` is now hardcoded to `false` (both
call sites and the explanatory comment updated in place, source history preserved via git rather
than deleting the analysis). Plain `reject_all` now behaves exactly as it did before any of this
day's changes: it routes through the granular `commitOneTrustPreferenceProfile` flow
(set-each-category-via-API/DOM → click "Confirm My Choices" → verify), which does not click the
reload-triggering "Reject All" control at all on either site. The pre-handle dispatch calls added
to the direct-click gates in the fourth iteration were removed along with it (they only mattered
for the now-dead code path, and calling `dispatchPreHandleIfOneTrustFlowStarts` unconditionally
would have introduced a new, previously-absent 15s flow-cooldown side effect for the original,
long-stable direct-click shortcut used by other hosts — not worth the risk to add back).
`content/main.js`'s addition of `kpmg.com` to `REJECT_RELOAD_GUARD_HOSTS` was left in place: it's
accurate (the site does reload on its native Reject All click) and harmless regardless of which
code path is active.

**Re-validated after the revert:**
- `node tests/onetrust-reload-loop.js`: both fixtures now show **1 navigation (no reload at all)**
  and **0 reject clicks** — the granular flow never touches the reload-triggering button in the
  first place, so there is nothing to survive. 1 recorded activity entry each, correct final
  cookie groups, not auto-disabled.
- Full 9-fixture regression sweep (`CNBC`, `CNBC (Accept + CCPA Opt-Out)`, `NBC News`, `NBC News
  (Accept + CCPA Opt-Out)`, `FIFA`, `FIFA (Reject All)`, `Thomson Reuters Homepage`, `Thomson
  Reuters Privacy Statement`, `KPMG OneTrust Article`) still passes.
- `npm run test:unit` (341/341 — two tests updated to assert the bypass is disabled and guard
  against silently re-enabling it) and `npm run test:static` both clean.
- Rebuilt `dist/` (`v1.4.0-dev.20260906T133018Z`).

**What this means for `marriott.com`:** its original symptom (the popup opening/closing multiple
times before eventually succeeding) is expected to return, since the fix that addressed it is
gone. That is a known, accepted regression back to the pre-2026-09-05 state — a real annoyance,
but not an infinite loop or a repeated auto-disable of a previously-working site. If someone
revisits Marriott, the honest options are: (a) find a fix that doesn't route through a reload-
triggering native button at all, or (b) if a native-button approach is attempted again, it must be
proven with a *live* test against the real site (or, for Akamai-blocked sites, the most faithful
possible local fixture, explicitly including realistic category-structure complexity and reload
timing) before being called validated — a synthetic-fixture PASS is not sufficient evidence on its
own anymore, having now been wrong twice.

### Sixth iteration (2026-09-06): root cause found — a watcher that outlives every guard

**The circuit breaker was never touched and must not be.** `utils/loop-detection.js` and
`background/service-worker.js` are unmodified: FAST 3-in-12s, SLOW 5-in-45s, auto-disable intact.
It is doing its job correctly — it was reporting a real fault. The work below is about stopping the
extension from *committing* that fault.

**Why iterations 3-5 all missed:** they edited `content/cmp-api-handler.js`. On `www.cnbc.com` the
tier that acts is `content/dom-handler.js`. Stack traces captured from inside the loop (see below)
settled it in one run, after three rounds of guessing from code reading alone.

**The loop had two independent causes, both required to stop it.**

*Cause 1 — the post-reload check failed open.* `flushPendingPreHandleAction()` gated recovery on:

```js
Object.entries(expectedGroups).every(([group, expected]) => groups[group] === Boolean(expected))
```

An absent group reads back `undefined`, and `undefined === false` is `false` — so a group that
OneTrust simply doesn't record in the cookie's `groups=` field became a permanent, unfixable
"mismatch". CCPA `_BG` opt-outs (cnbc.com's `OSSTA_BG`) are exactly that: real, applied, recorded
elsewhere. On mismatch the code discarded the pending marker and let `bootstrap()` re-run the whole
flow — click save, site reloads, check fails again, forever. Replaced with a three-way verdict:
`match` (a group is present and correct → report), `mismatch` (present and *wrong* → genuine
failure, retry is right), `unverifiable` (absent, or no cookie → no evidence either way → consume
the marker and stop, reporting nothing rather than claiming a success that can't be evidenced).
A short poll was added before judging, since on reload-on-save hosts the reload can beat OneTrust's
own cookie write.

*Cause 2 — and the one that actually sustained it: `scheduleLateDomWatch`'s MutationObserver.* It
was armed at the top of `bootstrap()`, **before** the pending-action check, and then acted on its
own on every DOM mutation: `runDOMHandler` → click save → reload → repeat. Every early return added
in iterations 3-6 was downstream of it and therefore irrelevant — `bootstrap()` correctly stood
down (confirmed: `dataset.emcPref` was `undefined` on those loads) while the watcher kept clicking.
Its only guards were manual-suppression and `wasHandledForCurrentPage`, neither of which covers
"we already tried this and it isn't converging". Fixed by (a) resolving the pending action *before*
arming any watcher, and (b) giving all three long-lived watchers (`scheduleLateDomWatch`,
`scheduleShopifyWatch`, `scheduleOsanoWatch`) the same per-URL ceiling as every other path that can
act.

**Two bounds, not one**, because the loop and the breaker measure different things:
- `MAX_CONSENT_ATTEMPTS_PER_URL = 4` bounds actual clicking, so any residual loop terminates.
  It must leave headroom for legitimate convergence: a bound of 2 was tried first and **regressed
  `CNBC (Accept + CCPA Opt-Out)` and `CNBC`**, cutting off the third pass cnbc.com genuinely needs
  to flip `OSSTA_BG` — leaving the user opted *in*. Caught by the live fixtures before shipping.
- `MAX_CONSENT_REPORTS_PER_URL = 2` bounds `ACTION_FIRED` messages, staying strictly under the
  breaker's 3-in-12s so correct work can't trip it. The breaker keeps protecting against everything
  else.

Attempts are counted once per page load (`CURRENT_PAGE_LOAD_ID`) at the pre-handle dispatch — the
only choke point that observes an attempt even when the reload destroys the page before anything
can be reported. This matters: during the loop **no report ever lands** (measured: 42 navigations,
45 save clicks, **0 reported actions**), so a report-based counter would have sat at zero.

**One change was tried and reverted:** relaxing the *in-page* `waitForOneTrustConsentGroups` in
both handlers to the same "absent is not wrong" rule. It regressed `CNBC (Accept + CCPA Opt-Out)` —
the flow declared success before the opt-out toggle had actually been written. During the flow,
waiting is free and confirmation is the whole point; only *across a reload* is absence permanent
and unknowable. Both in-page waiters stay strict, with a comment saying why.

**Validation, in both directions.** New fixture
`tests/fixtures/onetrust-reload/runaway-onetrust-reload.html` reloads on every save and makes the
post-reload check permanently unsatisfiable. The two earlier fixtures could not catch this — they
reload once and settle, which is why they were green while production looped.

| build | navigations | save clicks | result |
|---|---|---|---|
| before any fix | 42 | 45 | FAIL — unbounded |
| root-cause fixes, ceiling raised to 9999 | 2 | 2 | **PASS** — loop stops on its own |
| shipped (ceiling 4/2) | 2 | 2 | PASS |

The middle row is the important one: with the safety ceiling effectively removed, the loop still
terminates. The ceiling is defense-in-depth, not the fix.

Full 9-fixture live sweep passes (CNBC variants re-run twice more for stability), `npm run
test:unit` 343/343, `npm run test:static` clean. Rebuilt `dist/` (`v1.4.0-dev.20260906T150012Z`).
Also removed the `DOM_HANDLER_ONLY_SITES` containment hack added earlier the same day — with the
real cause fixed it only cost CNBC a working fallback tier.

**Still unconfirmed on the real hosts:** both are Akamai-protected against this environment's
automation. The debug instrumentation left in the runaway fixture (stack traces + guard state under
`EMC_DEBUG_CONSOLE=1`) is what cracked this after three wrong guesses — reach for it before
theorising if this recurs.

### Seventh iteration (2026-09-06): consent was saved but the choice was never *recorded*

**User report after the loop fix landed:** kpmg.com working; cnbc.com "works fairly well but every
page view it consumes again", with one subscribe page needing 3-4 rounds. Correctly framed as the
real issue: *"The extension purpose is to configure it once and save the settings with the
appropriate CMP, not just dismiss modals."*

**Root cause.** OneTrust decides whether to re-prompt from **`OptanonAlertBoxClosed`** — a
timestamp it writes when a choice is made. The extension only ever wrote `OptanonConsent` (the
group states) and never referenced `OptanonAlertBoxClosed` anywhere in the codebase. When our save
runs through the site's own save button, OneTrust stamps the marker itself and everything is fine —
which is why most fixtures looked healthy. But where the flow applies consent through OneTrust's
**API** and then hides the surface (the path taken when no save control matches our selectors),
group state is written and nothing ever records that a choice happened. Consent is correct; the
site asks again on every single page view, and the extension re-answers and re-counts each time.

**Fix.** `ensureOneTrustChoiceRecorded()` in both handlers, called only once a save is confirmed:
stamps `OptanonAlertBoxClosed` (host-scoped plus the registrable-domain scope OneTrust itself uses,
so it still counts across www/apex). Strictly gated on `OptanonConsent` already existing — writing
the marker without recorded consent would silence the prompt instead of answering it, which is
worse than the bug.

**A second bug surfaced while fixing the first: the verification rule.** Getting this right took
three corrections, each driven by a real failure:

| rule | result |
|---|---|
| tolerant from the start | declared success before the opt-out was written — `CNBC (Accept + CCPA Opt-Out)` left the user opted **in** |
| strict forever | a group OneTrust never records in `groups=` (CCPA `_BG`) read as permanent failure → flow never concluded → never recorded the choice → re-prompt every page |
| tolerant at the normal 2s deadline | still too eager; cnbc.com needs longer to settle (1 failure in 4) |
| **strict polling, patient 6s window, then forgive only a `_BG` group whose toggle corroborates it** | 4/4 and 9/9 green |

The final rule: `confirmOneTrustConsentSaved()` polls strictly for 6s, and only then accepts weaker
evidence — and only for a CCPA `_BG` group, and only if the control itself agrees. An unflipped
toggle is positive evidence the save has not finished, so it is never forgiven. Ordinary `C000x`
categories stay strict, since a missing one usually just means "not written yet".

**New fixture `tests/fixtures/onetrust-reload/persistence-onetrust.html`** models OneTrust's real
re-prompt rule (banner unless `OptanonAlertBoxClosed`) and walks four *different* URLs on one host,
like real browsing. It deliberately exposes **no** save control, forcing the API path — the shape
where the bug appears. With the native buttons present the site stamps the marker itself and the bug
is invisible, which is exactly why every earlier fixture missed it. Proven in both directions:

| build | page views | banner shown | actions recorded |
|---|---|---|---|
| without the fix | 4 | **4** | **4** |
| with the fix | 4 | 1 | 1 |

The "without" row is precisely the reported symptom: re-asked and re-counted on every page view.

**Validation:** 4/4 reload-loop and persistence cases, full 9-fixture live sweep, `CNBC (Accept +
CCPA Opt-Out)` re-run 4× consecutively (4/4 after the corroboration rule; it was 1-failure-in-4
before), `npm run test:unit` 345/345, `npm run test:static` clean. Rebuilt `dist/`
(`v1.4.0-dev.20260906T161648Z`). The circuit breaker remains untouched.

### Eighth iteration (2026-09-06): the extension kept re-applying a choice the site had already saved

**Two user reports, one root cause.**

1. cnbc.com: *"still showing the modal and getting dismissed on every page they have… which means
   it seems like the choice is not kept across pages."*
2. kpmg.com: *"although it worked fine at first, when I switch from custom to accept all in the
   extension, the website keeps reloading forever."*

**This iteration started with measurement instead of code reading**, which is what finally moved it.
`www.cnbc.com` turned out to be reachable from Playwright after all (Akamai blocks the in-app
browser, not this harness), so the real site could be driven directly with the real unpacked
extension. Three page views, reject_all, cookie jar dumped at t=0/4s/12s of each load:

| observation | value |
|---|---|
| actions recorded across 3 page views | **3** (`dom:onetrust:ccpa`, then `cmp_api:OneTrust:ccpa` ×2) |
| `OptanonConsent` at t=0 of every load | `USP:0,OSSTA_BG:0,1:1,4:1,6:1,7:1,OOF:1` — already opted out |
| `OptanonAlertBoxClosed` at t=0 of every load | present, `.cnbc.com`, expiring in a year |
| `#onetrust-banner-sdk` | **absent from the DOM entirely** |
| `#onetrust-pc-sdk` | present, `display:none`, 0×0 |

So the seventh iteration's diagnosis was wrong in an instructive way: the marker *was* being
recorded and *was* persisting. The site was not asking at all. The extension was **opening the
hidden preference center itself, on every page load, to re-apply a choice that was already saved** —
which is what the user saw as a modal flashing open and closed on every page, and what kept
incrementing the cookie counter for a single decision.

**Root cause.** Nothing in the OneTrust paths asked *"is this already done?"* before acting. Entry
was gated on the presence of controls (`hasAnyOneTrustPrivacyChoicesEntry()` matches a permanent
footer "Your Privacy Choices" link) rather than on whether the recorded consent already matched.
The same gap explains kpmg.com: with a choice already recorded, no surface is ever visible, so the
only thing that runs is `syncOneTrustConsent()`'s silent API resync — which fired on **every page
view of every OneTrust site** whenever an `OptanonConsent` cookie existed. On a host that reloads as
a side effect of any consent write (kpmg.com does, from its own handler), that silent write *is* a
page reload, and the fresh page resyncs again. It never tripped the loop-breaker because this path
deliberately reports nothing — which is exactly why the user saw an endlessly reloading page rather
than an auto-disabled extension.

**Fix.** `oneTrustConsentAlreadySatisfied(prefs)` in both handlers, checked before the OneTrust
handler runs (`cmp-api-handler.js`), before the DOM CMP loop acts on OneTrust (`dom-handler.js`),
and before `syncOneTrustConsent()` burns its once-per-page latch. Deliberately narrow, because a
false positive here means silently ignoring a real consent prompt:

- any **visible** OneTrust surface disqualifies the skip — a visible banner is the site actively
  asking, and it gets answered whatever the cookie says;
- requires a complete prefs object (`bootstrapPrefsFromDataset()`'s `globalPreference`-only shape
  would read absent category flags as `false` and invent an expectation the user never set);
- every toggle that is present must already hold its desired state — an unflipped control is
  positive evidence the choice has not been applied;
- and the expectation itself must be **decisive** (see below).

**The first version of this fix regressed `CNBC (Accept + CCPA Opt-Out)` — caught only by running it
four times.** Categories are discovered from the DOM, so a preference center that has not hydrated
yet yields a *partial* expectation. On some loads the incidental numeric groups (`1`, `4`, `6`, `7`)
matched the cookie on their own, before `ot-group-id-OSSTA_BG` existed, and the flow was skipped
with the sale opt-out still ON. 1 failure in 3 runs; the baseline was 3/3 green, so a single clean
run would have shipped it.

`oneTrustExpectationIsDecisive()` fixes that as a question of evidence rather than timing (a timing
fix would only move the race): at least one *recognised* category (`C000x` or a `_BG` opt-out) must
be among what was verified — incidental numeric groups never count on their own — and when the user
wants the sale opt-out, either a `_BG` group is part of the verified set or the recorded cookie
proves this site has no `_BG` group to get wrong.

**Two new fixtures**, both failing before the fix and passing after:

| fixture | without the fix | with the fix |
|---|---|---|
| `already-consented-onetrust.html` (4 page views, hidden surface, consent pre-recorded) | 8 PC opens / 4 saves / **4** reported actions | opens confined to page view 1, 1 save, **1** action |
| `accept-all-resync-reload.html` (accept_all after a custom run, reload-on-save host) | **164 navigations**, 164 `Accept()` calls | **2 navigations**, 1 `Accept()` call, preference applied |

`already-consented-onetrust.html` tallies opens *per page view* rather than in total: page one
legitimately opens the hidden center to apply the choice, so "at most one open ever" would be the
wrong requirement — "never open it again once the choice is recorded" is the real one.

**Validation.** Real `www.cnbc.com` re-measured after the fix: **3 recorded actions → 1**, and
`OptanonAlertBoxClosed` stops being rewritten on later pages. 6/6 reload-loop suite,
`CNBC (Accept + CCPA Opt-Out)` 4× consecutively (3 PASS + 1 SKIP "no banner detected", 0 FAIL),
`npm run test:unit` and `npm run test:static` clean. The circuit breaker remains untouched.

**Known gap, not fixed here:** on live kpmg.com, switching custom → accept_all leaves the recorded
groups at their custom values (`C0002:0,C0004:0`) — the new preference is silently not applied when
no surface is visible. Confirmed identical on the pre-fix baseline, so it is pre-existing and not a
regression from this work. Logged in `private/human-validation-backlog.md`.

### Ninth iteration (2026-09-07): marriott.com — measured at last, and the rule that excluded it

**User report:** "still not recording correctly the choices I've made, showing the banner
dismissal 4 times and then reappearing 4x again for every new page I visit."

**The thing that unblocked eight iterations of guessing: marriott.com is observable.** Every
prior iteration was written blind on the belief that Akamai makes the site unreachable. That is
true of the Playwright harness — and only of the Playwright harness. Confirmed 2026-09-07:

| route | result |
|---|---|
| `curl` with a real Chrome UA | 403 |
| Playwright headless (`chromium` channel) | 403, `title: "Access Denied"`, 208-byte body |
| Playwright **headed** | HTTP 200 but still the Akamai denial page, same 208-byte body |
| headed + `ignoreDefaultArgs:['--enable-automation']` + `--disable-blink-features=AutomationControlled` + `navigator.webdriver` shim + retry | still denied |
| **an ordinary browser session** | **fully reachable** |

Do not re-attempt the anti-detection tricks; they are recorded here so nobody spends the time
again. Note `www.cnbc.com` is the exact opposite (reachable from Playwright, blocked in the
in-app browser) — neither result generalizes to the other host.

**What the live site actually is** (OneTrust `202411.2.0`, geolocation `US;NY`):

- **Numeric group ids**: `1` Strictly Necessary (always active), `2` Performance, `3`
  Functional, `4` Advertising/Sale/Share, `6` Analytics, plus `C0005` Social Media whose
  `Parent` is `4`. **No `_BG` group anywhere**, despite being a US CCPA deployment — the sale
  opt-out lives inside ordinary category `4`.
- **No `#onetrust-banner-sdk` element at all.** `#onetrust-pc-sdk` is `display:none`;
  `#onetrust-consent-sdk` is `display:block` with a **0x0** rect.
- `#ot-sdk-btn` ("Tracking Preferences") is an `<a class="ot-sdk-show-settings">`,
  **permanently visible at ~131x54 on every page**, whatever the consent state.
- `OneTrust.Accept` **does not exist** on this build; the accept-all method is
  `OneTrust.AllowAll`.
- Settled cookie: `groups=1:1,3:0,4:0,6:0`, `interactionCount=1`, `OptanonAlertBoxClosed` set.

**Root cause.** The eighth iteration's "already satisfied" skip could never fire here, because
`oneTrustExpectationIsDecisive()` required a `C000x` or `_BG` group id and Marriott has neither.
So on every page the extension re-opened the hidden preference center and re-applied a choice
already recorded — the reported symptom exactly.

**That id rule was also protecting cnbc.com for the wrong reason, which measurement exposed.**
It was written from an inference: that during partial hydration cnbc.com's incidental numeric
groups (`1`, `4`, `6`, `7`) appeared as DOM rows and matched on their own. Direct measurement
disproved it — cnbc.com's only `[data-optanongroupid]` rows are `OSSTA_BG` and `OOF`; the
numeric groups exist solely in the cookie. Measuring again with the extension **disabled**, so
as to see the site's own behaviour, found the real hazard:

| | fresh cnbc.com visit (site default) | settled marriott.com (real choice) |
|---|---|---|
| `groups` | `OSSTA_BG:1,...` (opted **in**) | `1:1,3:0,4:0,6:0` |
| `interactionCount` | **`0`** | **`1`** |
| `OptanonAlertBoxClosed` | absent | present |
| banner | visible, 1280x173 | no banner element exists |

A site's **default** cookie is indistinguishable from a saved choice under a plain group
comparison. That, not group-id shape, is what could make an early check skip a real prompt.

**Fix — two rules, both derived from measurement rather than inference:**

1. `oneTrustInteractionRecorded()` — skip only when OneTrust itself says a decision exists
   (`interactionCount >= 1`, or `OptanonAlertBoxClosed`, which `ensureOneTrustChoiceRecorded()`
   only ever writes after a confirmed save). A site default can no longer be mistaken for a
   choice, on any host, whatever its group ids look like.
2. `oneTrustEntryCarriesUserPreference()` — at least one verified category must actually encode
   a user choice. Derived by asking `desiredOneTrustEntryState()` itself: flip the four category
   preferences and see whether its answer changes. Single source of truth, so the ids and label
   regexes cannot drift from it; `uncategorized` is deliberately not flipped, so a catch-all
   fallback correctly reads as carrying no preference. This is what excludes cnbc.com's
   "Opt-Out Form / Always Active" (`OOF`) row, whose state is fixed regardless of preference.

The narrow sale-opt-out protection is unchanged: when the user wants the opt-out, either a `_BG`
group was verified or the cookie proves the site has none.

**New fixture `tests/fixtures/onetrust-reload/marriott-onetrust.html`**, built from the live
measurements above rather than from assumption — numeric ids, no banner element, 0x0 consent
shell, permanently visible footer opener, `AllowAll` instead of `Accept`:

| | without the fix | with the fix |
|---|---|---|
| PC opens across 4 page views | **8**, on page views **1, 2, 3 and 4** | 2, confined to page view 1 |
| saves | **4** | 1 |
| reported actions | **4** | 1 |

**Validation.** 7/7 reload-loop suite. Live cnbc.com re-measured end-to-end, since this changed
the rule that protects it — accept_all + CCPA opt-out ends at `OSSTA_BG:0` with the toggle
`false` and 1 action; reject_all across 3 pages holds at 1 action with no banner on pages 2-3.
`CNBC (Accept + CCPA Opt-Out)` 4x (2 PASS + 2 SKIP "no banner detected", 0 FAIL — the live
end-state measurement above is what actually settles that scenario, since a SKIP is ambiguous).
348 unit tests and static checks clean.

### Tenth iteration (2026-09-07): the ninth was tested in one mode, and one mode was a no-op

**User report after the ninth iteration shipped:** the repeats reduced but did not stop ("still
between 2 and 3"), and worse — "if I click on the marriott logo, it shows up again and never
takes action, making the user select the option manually on the open modal and then showing up
again and again and again, each of them requiring user action."

Also stated plainly, and correctly, as a standing requirement: **accept_all, reject_all, custom
and the CCPA combinations are all mandatory.** Verifying one mode and treating the rest as
optional is how this site stayed broken across nine iterations.

**Testing the matrix found the real defect immediately.** Running all four modes against the
marriott.com fixture:

| mode | before this iteration |
|---|---|
| `reject_all` | PASS |
| **`accept_all`** | **FAIL — 0 saves, 0 actions, cookie untouched** |
| `accept_all` + CCPA do-not-sell | PASS |
| `custom` | PASS |

Plain `accept_all` did *nothing at all* on marriott.com, and had been doing nothing all along.
Two independent bail-outs lined up: `shouldUseOneTrustPrivacyCenterAccept()` returned `false` for
any `ccpaDoNotSell === false` preference, and the simple accept branch then returned `false`
because no actionable surface is visible — which on this host is always true, since **no
`#onetrust-banner-sdk` element exists**. The hybrid mode passed only because `ccpaDoNotSell`
being `true` sent it down a different path. One mode's PASS was hiding another mode's total
failure.

**Fixes:**

1. **`accept_all` with nothing on screen now uses the preference center.** The "just click the
   banner" early-out only makes sense when there is a banner to click, so it is now conditional
   on an actionable surface actually being visible. Previously this combination silently did
   nothing on any OneTrust site that never shows a banner.
2. **`OneTrust.AllowAll` fallback.** marriott.com's build (`202411.2.0`) exposes `AllowAll` and
   has **no `Accept` at all**, so every `Accept`-only call there was a silent no-op. Additive —
   sites that have `Accept` keep using it.
3. **Never leave a preference center we opened ourselves on screen.** This is the mechanism
   behind "never takes action, making the user select the option manually". Every failure path
   below `openOneTrustPreferenceCenter()` — the panel never becoming actionable, a failed commit
   — used to `return false` with the panel still open, handing the user manual work the
   extension exists to remove. `abandonOneTrustSurfaceWeOpened()` now closes it, and only ever
   closes a surface *this run opened*: a real banner the site put up on its own must stay
   visible, because the user still needs to see it.

**The fixture was also unfaithful in the way that mattered.** It modelled page loads only, while
the reported trigger is the site logo — and marriott.com is a Next.js SPA, so that is a
`pushState` route change with **no document load at all**, bypassing every document-scoped guard
while the app re-renders OneTrust's surface. The fixture now performs that route change, and
every mode asserts three things after it: the preference was actually applied, nothing was
re-opened, and **nothing was left open**.

| marriott.com fixture, all four modes | result |
|---|---|
| groups written | correct for each mode (`accept_all` → `1:1,3:1,4:1,6:1`; hybrid → `4:0`; custom → `3:1,4:0,6:0`) |
| preference center opens | confined to page view 1 |
| saves / recorded actions | 1 / 1 per mode |
| left open after the SPA route change | never |

**Validation.** 10/10 reload-loop suite (7 prior cases plus the four-mode matrix). Live OneTrust
regression sweep, weighted toward the accept path since that gate changed for every OneTrust
site — `RBC Royal Bank` accept **and** reject, `Hydro-Quebec` accept and reject, `FIFA` ×2,
`KPMG`, `Thomson Reuters` ×2. 351 unit tests and static checks clean.

**Standing lesson, recorded because it has now cost ten iterations:** a fixture that exercises
one preference mode, or only document loads on a client-side-routed site, will keep reporting
PASS while the site stays broken. Run the whole matrix, and model the navigation the user
actually described.

### Eleventh iteration (2026-09-07): stop writing fixtures, run the real SDK

**User report after the tenth iteration:** "a lot of explanation, a lot of BS. Still didn't
work… On click of the logo, this is what I get - opened. Going to other pages continues to
dismiss modals multiple times." Followed by the instruction that actually solved it:

> Try something different - download the code from Marriott homepage and try to run it as a
> local version so you can see exactly what's going on and test e2e without getting blocked by
> Akamai. Keep it simple and try to reproduce the issue first. Pay attention to the scripts
> loaded and what they do.

**The unlock.** Akamai protects marriott.com's own HTML. It does **not** protect
`cdn.cookielaw.org`. So the real OneTrust SDK (`otSDKStub.js` + `otBannerSdk.js` `202411.2.0`)
and Marriott's real published domain config can simply be downloaded and served under the real
hostname, with only Marriott's HTML replaced by a minimal page carrying the same OneTrust
bootstrap markup. That is `tests/marriott-onetrust-modes.js` and
`tests/fixtures/marriott-live/`.

**The bug was invisible to every hand-written fixture, by construction.** Running the real SDK
across all four modes exposed it in one run:

| mode | wanted | bulk call actually wrote |
|---|---|---|
| `reject_all` | `3:0,4:0,6:0` | `3:0,4:0,6:0` ✅ |
| `accept_all` | `3:1,4:1,6:1` | `3:1,4:1,6:1` ✅ |
| **`accept_all` + CCPA opt-out** | `3:1,4:0,6:1` | **`3:0,4:0,6:0`** ❌ |
| **`custom`** | `3:1,4:0,6:0` | **nothing at all** ❌ |

`syncOneTrustConsent()` applied consent with a bulk `RejectAll()` / `Accept()`. A bulk call can
express exactly two states — everything off, everything on. For any preference in between it
wrote a state the user never chose, and because the next page load compares the recorded groups
against what was actually wanted, it saw a mismatch and applied again. `interactionCount`
climbed 1 → 2 → 3 across three page views and would never have stopped. **That** is "continues
to dismiss modals multiple times": the mismatch also kept `oneTrustConsentAlreadySatisfied()`
permanently false, so the DOM path kept re-opening the preference center too. The two uniform
modes converged and looked fine, which is why nine iterations of single-mode fixture testing
reported PASS.

A stub cannot reproduce this: implement `UpdateConsent` as a plain setter and a bulk call looks
equivalent. Only the real SDK's own persistence makes the difference visible.

**Fixes:**

1. **`applyOneTrustExpectedGroupsViaApi()`** — apply the user's actual per-category profile
   through `OneTrust.UpdateConsent('Category', '<id>:<0|1>')`, per group. Tried first, always.
2. **`oneTrustUniformBulkState()`** — the bulk call survives only as a fallback, and only when
   it says *exactly* the same thing (all-off or all-on). When the category controls are not
   readable yet and the preference is mixed, the resync now waits instead of burning its one
   attempt on a wrong write — which is what recorded `accept_all + CCPA opt-out` as all-off.
3. **`custom` is no longer skipped** by the resync. It was returning early, so on a site that
   never shows a banner a custom profile was never applied at all.
4. **`startOneTrustResyncWatch()`** — the fixed 120/400/1200/2500ms ladder could expire before
   OneTrust rendered its controls; `custom` then applied on page 1 in some runs and page 2 in
   others, purely on timing. A bounded 12s poll removes the race.
5. **The resync now reports** (`cmp_api:OneTrust:resync`). It was applying real consent and
   telling nobody, so the counter never moved on sites handled this way. It re-checks
   visibility first — reporting success with a prompt still on screen would conflate "consent
   recorded" with "the user can see the page" — and deliberately does **not** mark the page
   handled, because on a reload-on-save host the pre-handle/flush mechanism owns that.
6. **Session-scoped profile marker** (`oneTrustResyncProfileKey()`) — a group the site never
   records in `groups=` keeps the "already satisfied" check permanently false, so a
   page-scoped latch alone let the resync re-apply and re-count on every navigation. Now once
   per host per profile; changing the preference applies again.

**Result — all four modes, real SDK, three page loads plus a same-document route change:**

| mode | recorded groups | later pages | modal opened | actions |
|---|---|---|---|---|
| `reject_all` | `1:1,3:0,4:0,6:0` | unchanged | none | 1 |
| `accept_all` | `1:1,3:1,4:1,6:1` | unchanged | none | 1 |
| `accept_all` + CCPA | `1:1,3:1,4:0,6:1` | unchanged | none | 1 |
| `custom` | `1:1,3:1,4:0,6:0` | unchanged | none | 1 |

Zero preference centers opened, on any mode — the extension now applies consent silently
through the API and the user never sees a modal at all.

**Validation.** `npm run test:e2e:marriott` 4/4; `npm run test:e2e:onetrust-reload` 10/10; live
OneTrust sweep 11 PASS / 4 SKIP / **0 FAIL** (FIFA ×2, KPMG, Thomson Reuters ×2, RBC ×2,
Hydro-Québec ×2, CNBC ×2, NBC News, MLB, Reuters, Investopedia); 356 unit tests; static checks.

**Standing lesson.** Ten iterations were spent on fixtures that passed while the site stayed
broken. When a site cannot be driven directly, check whether its *CMP vendor's* assets can be —
they usually can, and serving the real SDK under the real hostname is both simpler and
enormously more faithful than reimplementing its behaviour.

### Popup Settings panel double scrollbar (2026-09-06)

Reported with a screenshot showing two scrollbars in the Settings panel once enough site exceptions
accumulated. Chrome sizes an extension action popup's window from `<body>`'s **normal-flow** content
height; `.settings-view` is `position:fixed; inset:0`, so it contributes nothing to that
measurement but *is* sized to whatever height Chrome lands on. A long recent-activity list in
`#main-view` could push that measured height past Chrome's own popup maximum (native outer
scrollbar) while `.settings-view`'s own long content needed its own inner scrollbar within the same
capped height — two real scrollbars at once.

A first attempt (hiding `#main-view` with `display:none` while settings is open) made it **worse**:
that removed the only normal-flow content establishing the popup's size, collapsing the whole popup
to a sliver. Reverted immediately. Correct fix in `popup/popup.css`: cap `#main-view` itself
(`max-height: 560px; overflow-y: auto`) so it owns its overflow instead of leaning on the popup's
native scrollbar, keeping the popup's rendered size stable regardless of content length.

Verification note for anyone touching this again: a real action popup's auto-sizing cannot be
reproduced in a plain tab or a flat HTML file, and Playwright has no API to open one. The closest
faithful stand-in is an **iframe sized to the popup's exact dimensions** (340×600), since
`position:fixed` sizes against an iframe's own top-level viewport the same way. Reproduced with the
same site list from the user's screenshot: two scrollbars before, one after.
