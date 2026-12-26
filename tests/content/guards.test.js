/**
 * Content-script guard tests.
 *
 * These tests validate that the key behavioral guards added to prevent the
 * Guardian accessibility-page redirect loop are present and correct in the
 * source files. We use source-code inspection for IIFE-style scripts that
 * can't be imported as modules.
 *
 * In addition, for sp-frame-handler we evaluate the IIFE in a mocked
 * environment to verify that no click is attempted when the guardian guard
 * fires, and that the correct USNAT opt-out selectors exist.
 */

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');

function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ── sp-frame-handler.js guards ────────────────────────────────────────────────

describe('sp-frame-handler.js — guardian top-frame guard', () => {
  const source = readSource('content/sp-frame-handler.js');

  it('has top-frame hostname guard for www.theguardian.com', () => {
    expect(source).toContain('GUARDIAN_HOSTS');
    expect(source).toContain("new Set(['www.theguardian.com', 'support.theguardian.com'])");
  });

  it('top-frame guard appears before isSPFrame() check', () => {
    const guardPos    = source.indexOf('GUARDIAN_HOSTS.has(window.location.hostname)');
    const spFramePos  = source.indexOf('let framePresent = isSPFrame();');
    expect(guardPos).toBeGreaterThan(-1);
    expect(spFramePos).toBeGreaterThan(-1);
    expect(guardPos).toBeLessThan(spFramePos);
  });

  it('has a referrer-based site guard for www.theguardian.com (SP iframe skipped)', () => {
    expect(source).toContain('if (GUARDIAN_HOSTS.has(site))');
    expect(source).toContain("settings.globalPreference === 'accept_all'");
    expect(source).toContain('handleGuardianAcceptFrame');
    expect(source).toContain('handleGuardianSupportRejectFrame');
    expect(source).toContain("if (site === 'support.theguardian.com')");
  });

  it('USNAT_OPT_OUT includes sp_choice_type_13 (guardian "do not sell" class)', () => {
    expect(source).toContain('.sp_choice_type_13');
  });

  it('never auto-clicks a Sourcepoint button whose own text signals a paid/subscription action (critical safety fix, live-verified)', () => {
    // Confirmed live on theguardian.com/europe: the site's own generic
    // "reject" choice is a €5/month subscription upsell ("Reject all and
    // subscribe", sp_choice_type_9, NOT the usual REJECT_ALL/13), and our
    // existing generic [aria-label*="Reject All" i] / button[title*="Reject
    // All" i] fallback selectors DID match it via substring — confirmed via
    // a live query before this fix. This must never auto-trigger a purchase.
    expect(source).toContain('const PAID_ACTION_TEXT_RE = /\\bsubscri(?:be|ption|ing)\\b|\\bpay\\b|\\bpaid\\b|€\\s?\\d|\\$\\s?\\d|£\\s?\\d|\\bper\\s+month\\b|\\/\\s*month\\b|\\bpremium\\b/i;');
    expect(source).toContain('function looksLikePaidAction(el) {');
    expect(source).toContain('if (el && isVisible(el) && !looksLikePaidAction(el)) return el;');
    // Also guards the privacy-manager per-category reject loop, not just the
    // top-level wall buttons.
    expect(source).toContain('if (looksLikePaidAction(rejectButton)) continue;');
  });

  it('honestly reports www.theguardian.com as unsupported when the only reject option is the paid wall, instead of silently doing nothing (live-verified)', () => {
    // www.theguardian.com has no free-reject click flow wired up (unlike
    // support.theguardian.com), so reject/custom preferences previously did
    // nothing at all on this host with no explanation. When the visible
    // "reject" control is the paid subscription upsell (confirmed live on
    // theguardian.com/europe), report it the same honest way
    // ACCEPT_OR_WARN_SITES does for other consent-or-pay walls.
    expect(source).toContain("if (site === 'www.theguardian.com' && guardianRejectIsPaidWallOnly()) {");
    expect(source).toContain('await reportGuardianPaidWallUnsupported(site);');
    expect(source).toContain('function findRawCandidate(selectors) {');
    expect(source).toContain('function guardianRejectIsPaidWallOnly() {');
    expect(source).toContain('const candidate = findRawCandidate(GDPR_REJECT);');
    expect(source).toContain('return !!candidate && looksLikePaidAction(candidate);');
    expect(source).toContain('async function reportGuardianPaidWallUnsupported(site) {');
    expect(source).toContain("type: 'REPORT_UNSUPPORTED_SITE',");
    expect(source).toContain('allowAcceptOverride: true,');
    // Never reports twice per frame load.
    expect(source).toContain('if (guardianPaidWallReported) return;');
    expect(source).toContain('guardianPaidWallReported = true;');
  });

  it('routes the accept_all + ccpaDoNotSell hybrid through the real USNat toggle instead of just closing the panel (live-verified fix)', () => {
    // Root cause: the plain close/accept button never touches the USNat "Do
    // not sell or share" toggle, so a user with accept_all + ccpaDoNotSell
    // true would end up fully opted in despite wanting to stay opted out of
    // sale. Reported live: "Accept All didn't dismiss the banner... should
    // have clicked on the do not sell option... Accept all without do not
    // sell worked well."
    expect(source).toContain('async function handleGuardianAcceptFrame(site, preference, wantsUsNatOptOut = false) {');
    expect(source).toContain('if (wantsUsNatOptOut && isGuardianSupportPrivacyManagerOpen()) {');
    expect(source).toContain("await applyGuardianSupportPrivacyChoice(true, site, preference, 'accept_optout')");
    expect(source).toContain('await handleGuardianAcceptFrame(site, settings.globalPreference, effectiveUsNatOptOut(settings));');
    // The plain (no ccpaDoNotSell) accept path is unchanged and still scoped
    // to support.theguardian.com, since it was never observed to fail on
    // www.theguardian.com — only the new hybrid path is host-agnostic.
    expect(source).toContain("if (site === 'support.theguardian.com' && isGuardianSupportPrivacyManagerOpen()) {");
    expect(source).toContain("await applyGuardianSupportPrivacyChoice(false, site, preference, 'accept')");
  });

  it('watches the top frame for a bare sp_message_container/iframe shell that appears and vanishes without isSPFrame() ever passing (zeit.de counter fix, live-verified)', () => {
    expect(source).toContain("if (window === window.top) {");
    expect(source).toContain('void watchForSilentTopFrameSuppression(site);');
    expect(source).toContain('async function watchForSilentTopFrameSuppression(site) {');
    expect(source).toContain("const SP_SHELL_ONLY_SELECTORS = ['[id^=\"sp_message_container\"]', '[id^=\"sp_message_iframe\"]'];");
    // Backs off to the normal click/report flow the instant a real banner appears.
    expect(source).toContain('if (isSPFrame()) return;');
    expect(source).toContain("await report(site, 'sourcepoint:silent_shell', settings.globalPreference);");
    // Same safety gates the normal report() path relies on: cooldown, manual-open
    // suppression, top-site disable, onboarding, and no-recent-trusted-click.
    expect(source).toContain('if (userClickedRecently()) return;');
    expect(source).toContain('if (await isDisabledForTopSite()) return;');
    expect(source).toContain('if (await isManualConsentOpenSuppressed(site)) return;');
    expect(source).toContain('if (isFrameCoolingDown(site, settings.globalPreference)) return;');
    // Cross-frame dedup: the legitimate click-based report can come from a
    // different frame/document (the SP iframe) than this top-frame watcher,
    // so background's per-document dedup key can't catch a duplicate here —
    // live-confirmed on spiegel.de's accept flow (totalActionsCount was
    // inflated by one without this). Must key off window.location.hostname,
    // not the `site` param — referrerHost() returns 'unknown' for a direct
    // top-level navigation (no document.referrer/ancestorOrigins), which
    // background normalizes before storing, so comparing the raw 'unknown'
    // against the normalized stored value always missed the duplicate.
    expect(source).toContain('if (await hasRecentActivityFor(window.location.hostname, settings.globalPreference)) return;');
    expect(source).toContain('async function hasRecentActivityFor(hostname, preference, withinMs = 10000) {');
    expect(source).toContain('if (!recent || recent.site !== hostname || recent.preference !== preference) return false;');
    // Debounces the "gone" detection against a real banner's own transient
    // render flicker (live-confirmed regression on spiegel.de's accept flow:
    // an undebounced version of this watcher won a dedup race against the
    // real, more specific sourcepoint:gdpr:frame report).
    expect(source).toContain('if (isSPFrame() || hasVisibleSelector(SP_SHELL_ONLY_SELECTORS)) {');
    expect(source).toContain('confirmed = false;');
    expect(source).toContain('if (!confirmed) continue;');
  });

  it('reports a silent-suppression outcome when a visible SP surface disappears without ever being clicked (zeit.de counter fix)', () => {
    expect(source).toContain('let sawVisibleSurface = hasVisibleSelector(SP_VISIBLE_CONSENT_SELECTORS);');
    expect(source).toContain('if (!sawVisibleSurface && hasVisibleSelector(SP_VISIBLE_CONSENT_SELECTORS)) {');
    expect(source).toContain('sawVisibleSurface = true;');
    expect(source).toContain('if (sawVisibleSurface && !visibleNow) {');
    expect(source).toContain('await report(site, `sourcepoint:${framework}:silent`, settings.globalPreference);');
    // Polls independently of the MutationObserver so it reports as soon as the
    // surface disappears, not only after the full 10s button-hydration window
    // (validate.js's default handleWaitMs is 6s, shorter than that window).
    expect(source).toContain('const deadline = Date.now() + 9000;');
    expect(source).toContain('function userClickedRecently(withinMs = 15000) {');
    // waitForDismissal() must use the same shared selector list, and must check
    // every DOM match per selector (not just the first), matching the fix already
    // applied to hasVisibleSelector() elsewhere in this file for the same reason.
    expect(source).toContain('if (!hasVisibleSelector(SP_VISIBLE_CONSENT_SELECTORS)) return true;');
  });

  it('USNAT_OPT_OUT includes .gu-btn-dns (guardian-specific class)', () => {
    expect(source).toContain('.gu-btn-dns');
  });

  it('USNAT_OPT_OUT contains "do not sell or share" text selector', () => {
    expect(source).toContain('do not sell or share');
  });

  it('guardian accept frame handler targets the close button', () => {
    expect(source).toContain('.sp_choice_type_11');
    expect(source).toContain('.gu-close-btn');
    expect(source).toContain('text:close');
    expect(source).toContain('EMC_EXECUTE_FRAME_CLICK');
    expect(source).toContain('sourcepoint:guardian:accept_close_main_world');
    expect(source).toContain('sourcepoint:guardian:accept_close_frame');
    expect(source).toContain("applyGuardianSupportPrivacyChoice(false, site, preference, 'accept')");
  });

  it('guardian support reject handler targets the do-not-sell control, switch state, and save-and-close', () => {
    expect(source).toContain('handleGuardianSupportRejectFrame');
    expect(source).toContain("type: 'EMC_EXECUTE_GUARDIAN_TOP_ACTION'");
    expect(source).toContain("action: 'guardian_support_reject'");
    expect(source).toContain('sourcepoint:guardian:support_reject_top_api');
    expect(source).toContain('.gu-btn-dns');
    expect(source).toContain('sourcepoint:guardian:support_reject_frame');
    expect(source).toContain("applyGuardianSupportPrivacyChoice(true, site, preference, 'reject')");
    expect(source).toContain('support_${mode}_save_close');
    expect(source).toContain('support_${mode}_save_close_frame');
    expect(source).toContain("button[role=\"switch\"][aria-checked]");
    expect(source).toContain('.switch-container button.pm-toggle');
    expect(source).toContain('button.pm-toggle');
    expect(source).toContain('button.pm-toggle span.on');
    expect(source).toContain('button.pm-toggle span.off');
    expect(source).toContain('setGuardianSupportSwitchState');
    expect(source).toContain('guardianSupportSwitchTargetSelectors');
    expect(source).toContain('applyGuardianSupportPrivacyChoice');
    expect(source).toContain('switchState.changed');
    expect(source).toContain('.sp_choice_type_SAVE_AND_EXIT');
    expect(source).toContain('waitForGuardianSupportPrivacyManager');
    expect(source).toContain('waitForGuardianSupportRejectTransition');
    expect(source).toContain("outcome === 'privacy_manager'");
    expect(source).toContain("outcome === 'dismissed'");
  });

  it('has a generic USNAT privacy-manager save flow and a dedicated custom CCPA preference', () => {
    expect(source).toContain('ccpaDoNotSell');
    expect(source).toContain('effectiveUsNatOptOut');
    expect(source).toContain('waitForUsNatTransition');
    expect(source).toContain('applySourcepointUsNatPrivacyChoice');
    expect(source).toContain("sourcepoint:usnat:${enable ? 'opt_out' : 'save_close'}");
    expect(source).toContain('switchState.changed');
    expect(source).toContain('const framework = isUSNat ? \'usnat\' : \'gdpr\'');
  });
});

// ── tcf-interceptor.js — guardian skip ───────────────────────────────────────

describe('tcf-interceptor.js — guardian skip', () => {
  const source = readSource('content/tcf-interceptor.js');

  it('has a hostname guard for www.theguardian.com', () => {
    expect(source).toContain("window.location.hostname === 'www.theguardian.com'");
  });

  it('guardian guard appears before window.__tcfapi is assigned', () => {
    const guardPos = source.indexOf("window.location.hostname === 'www.theguardian.com'");
    // Search for the actual assignment (function definition), not a comment mention
    const tcfPos   = source.indexOf('window.__tcfapi = function');
    expect(guardPos).toBeGreaterThan(-1);
    expect(tcfPos).toBeGreaterThan(-1);
    expect(guardPos).toBeLessThan(tcfPos);
  });

  it('early-exits on guardian (return statement follows the guard)', () => {
    // Find the guardian guard line and check the next non-whitespace statement is return
    const idx = source.indexOf("window.location.hostname === 'www.theguardian.com'");
    const snippet = source.slice(idx, idx + 80);
    expect(snippet).toMatch(/return/);
  });
});

describe('cmp-api-handler.js — OneTrust shared guards', () => {
  const source = readSource('content/cmp-api-handler.js');

  it('uses active OneTrust surfaces for dismissal instead of persistent footer openers', () => {
    expect(source).toContain('OneTrust: [...ONETRUST_VISIBLE_SELECTORS]');
  });

  it('chooses OneTrust save controls by confirm/save semantics instead of banner-accept text', () => {
    expect(source).toContain('ONETRUST_PREFERENCE_CENTER_SELECTORS');
    expect(source).toContain('findVisibleOneTrustSaveButton');
    expect(source).toContain('findAnyOneTrustSaveButton');
    expect(source).toContain('oneTrustPreferenceSaveRoots');
    expect(source).toContain('findOneTrustSaveButtonInRoot');
    expect(source).toContain("document.querySelectorAll('#onetrust-pc-sdk, #onetrust-consent-sdk')");
    expect(source).toContain("i['’]?m ok with that");
    expect(source).toContain('agree');
    expect(source).toContain('includeGenericButtons');
    expect(source).toContain("selectors.push('button');");
    expect(source).toContain('ONETRUST_SAVE_TEXT_RE');
    expect(source).toContain('ONETRUST_NON_SAVE_TEXT_RE');
  });
});

// ── main.js — guardian main-world-only handling ───────────────────────────────

describe('main.js — guardian main-world-only guards', () => {
  const source = readSource('content/main.js');
  const oneTrustRetrySelectorsMatch = source.match(/const ONETRUST_RELOAD_RETRY_SELECTORS = \[(.*?)\];/s);
  const oneTrustRetrySelectors = oneTrustRetrySelectorsMatch?.[1] ?? '';

  it('has a MAIN_WORLD_ONLY_SITES set', () => {
    expect(source).toContain('MAIN_WORLD_ONLY_SITES');
  });

  it('MAIN_WORLD_ONLY_SITES includes www.theguardian.com', () => {
    expect(source).toContain('www.theguardian.com');
  });

  it('MAIN_WORLD_ONLY_SITES includes support.theguardian.com', () => {
    expect(source).toContain('support.theguardian.com');
  });

  it('MAIN_WORLD_ONLY_SITES includes Disney privacy center host', () => {
    expect(source).toContain('privacy.thewaltdisneycompany.com');
  });

  it('guardian returns after main-world handling but before DOM fallback', () => {
    const guardPos = source.indexOf('if (MAIN_WORLD_ONLY_SITES.has(site))');
    const domPos = source.indexOf('const domResult = await runDOMHandler(prefs);');
    expect(guardPos).toBeGreaterThan(-1);
    expect(domPos).toBeGreaterThan(-1);
    expect(guardPos).toBeLessThan(domPos);
  });

  it('bounds repeated consent work per URL without weakening the background loop-breaker', () => {
    // 2026-09-06: www.cnbc.com and kpmg.com looped indefinitely — click save, site
    // reloads, post-reload verification fails, whole flow re-runs — until the background
    // loop-breaker auto-disabled the site. Three CMP-handler fixes missed it because the
    // loop was sustained by scheduleLateDomWatch's MutationObserver, which acts entirely
    // independently of bootstrap()'s early returns. Two separate bounds, because the loop
    // and the breaker measure different things: attempts bound the actual clicking (and
    // must leave room for a site like cnbc.com that legitimately needs a third pass to
    // flip its opt-out), while reports stay strictly under the breaker's 3-in-12s.
    expect(source).toContain('const MAX_CONSENT_ATTEMPTS_PER_URL = 4;');
    expect(source).toContain('const MAX_CONSENT_REPORTS_PER_URL = 2;');
    expect(source).toContain('function hasExhaustedConsentActions(signature) {');
    expect(source).toContain('function hasExhaustedConsentReports(signature) {');

    // Attempts are counted once per page load, at the pre-handle dispatch — the only
    // choke point that sees an attempt even when the ensuing reload destroys the page
    // before anything can be reported (measured: 42 navigations, 0 reported actions).
    expect(source).toContain('if (state?.lastPageLoadId === CURRENT_PAGE_LOAD_ID) return;');
    const preHandleListenerIdx = source.indexOf("document.addEventListener('__emc_pre_handle__'");
    const attemptInListenerIdx = source.indexOf('recordConsentActionAttempt(signature);', preHandleListenerIdx);
    const persistIdx = source.indexOf('persistPendingPreHandleAction(signature, detail.method', preHandleListenerIdx);
    expect(attemptInListenerIdx).toBeGreaterThan(preHandleListenerIdx);
    expect(attemptInListenerIdx).toBeLessThan(persistIdx);

    // The long-lived watchers must honour the ceiling too — they outlive bootstrap()
    // and were the actual engine of the loop.
    expect(source).toContain("if (hasExhaustedConsentActions(currentRunSignature ?? prefs?.globalPreference ?? '')) {");

    // ...and the pending action must be resolved BEFORE any watcher is armed, or the
    // decision to stand down comes too late to stop one that is already firing.
    const flushIdx = source.indexOf('const flushedPendingPreHandleAction = await flushPendingPreHandleAction(currentRunSignature);');
    const lateWatchIdx = source.indexOf('scheduleLateDomWatch(prefs);');
    expect(flushIdx).toBeGreaterThan(-1);
    expect(lateWatchIdx).toBeGreaterThan(flushIdx);
  });

  it('records that a OneTrust choice was made, so the site stops asking on later page views', () => {
    // Live report on cnbc.com: "every page view it consumes again". Consent WAS being
    // written correctly to OptanonConsent, but OneTrust decides whether to re-prompt from
    // OptanonAlertBoxClosed — which the extension never wrote. On deployments where our
    // save goes through OneTrust's API rather than the site's own save button, nothing
    // stamped that marker, so the banner returned on every navigation and was re-dismissed
    // (and re-counted) forever. Saving the choice so the site stops asking is the product's
    // actual job; dismissing the same modal repeatedly is not.
    for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
      const src = readSource(file);
      expect(src, file).toContain('function ensureOneTrustChoiceRecorded()');
      // Strictly gated: never claim a choice was made unless consent was actually written.
      // Otherwise this would silence the prompt instead of answering it.
      expect(src, file).toContain("if (!cookies.includes('OptanonConsent=')) return false;");
      expect(src, file).toContain('OptanonAlertBoxClosed=');
    }
  });

  it('leaves an already-recorded OneTrust choice alone instead of re-applying it every page view', () => {
    // Measured live on www.cnbc.com (2026-09-06, real extension, reject_all): 3 page views
    // produced 3 separate actions even though OptanonConsent already carried OSSTA_BG:0 at
    // t=0 of every load and no banner existed in the DOM at all. The extension was opening
    // the hidden preference center itself and re-saving a choice that was already saved, so
    // a modal flashed on every page and the cookie counter kept climbing for one decision.
    // Reported as: "cnbc is still showing the modal and getting dismissed on every page".
    for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
      const src = readSource(file);
      expect(src, file).toContain('function oneTrustConsentAlreadySatisfied(prefs)');
      // A visible surface is the site actively asking; it gets answered whatever the
      // cookie says. Only a hidden surface can ever be skipped.
      expect(src, file).toContain('if (hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) return false;');
      // bootstrapPrefsFromDataset() yields a globalPreference-only shape whose absent
      // category flags would read as `false` and invent an expectation the user never set.
      expect(src, file).toContain("if (typeof prefs?.ccpaDoNotSell !== 'boolean') return false;");
      // Cookie evidence alone is never enough — the live controls must agree too.
      expect(src, file).toContain('oneTrustConsentGroupsStrictMatch(expectedGroups)');
      expect(src, file).toContain('oneTrustExpectationIsDecisive(expectedGroups, prefs, preferenceCarryingIds)');
    }
  });

  it('never mistakes a site default for a recorded choice, or an always-active row for a preference', () => {
    // Two rules, both replacing an earlier one that required a `C000x` or `_BG` group id.
    // That id rule came from an inference — that cnbc.com's incidental numeric groups
    // (1, 4, 6, 7) appeared as DOM rows — which direct measurement on 2026-09-07
    // DISPROVED: cnbc.com's only [data-optanongroupid] rows are OSSTA_BG and OOF. The
    // numeric groups exist solely in the cookie. The id rule was therefore protecting the
    // right site for the wrong reason, and it silently excluded marriott.com, whose real
    // categories are numbered 1/3/4/6 and identified only by their labels.
    //
    // Rule 1 — a site default is not a decision. Measured with the extension DISABLED:
    // a fresh cnbc.com visit already ships groups=OSSTA_BG:1,... with interactionCount=0
    // and no OptanonAlertBoxClosed, which a plain group comparison cannot tell apart from
    // a saved choice. marriott.com's settled cookie carries interactionCount=1.
    //
    // Rule 2 — an always-active row carries no preference. cnbc.com renders an
    // "Opt-Out Form / Always Active" (OOF) row next to the real opt-out, so a partly
    // rendered center can expose nothing but rows whose state is fixed regardless of what
    // the user chose. Matching those proves nothing.
    for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
      const src = readSource(file);
      expect(src, file).toContain('function oneTrustInteractionRecorded()');
      expect(src, file).toContain("match(/interactionCount=(\\d+)/)");
      expect(src, file).toContain('if (!oneTrustInteractionRecorded()) return false;');
      expect(src, file).toContain('if (!preferenceCarryingIds.length) return false;');

      // Preference-sensitivity is derived from desiredOneTrustEntryState itself rather than
      // by re-matching ids or label text, so the two can never drift apart. `uncategorized`
      // is deliberately NOT flipped: an entry that only fell through to that catch-all must
      // read as carrying no preference.
      expect(src, file).toContain('function oneTrustEntryCarriesUserPreference(entry, prefs)');
      expect(src, file).toContain('functional: !prefs.functional,');
      expect(src, file).toContain('ccpaDoNotSell: !prefs.ccpaDoNotSell,');
      expect(src, file).not.toContain('uncategorized: !prefs.uncategorized');
      expect(src, file).toContain('return asIs !== null && inverted !== null && asIs !== inverted;');

      // The sale-opt-out protection stays: either a "_BG" group was verified, or the cookie
      // proves the site has none (marriott.com expresses it as an ordinary ad category).
      expect(src, file).toContain('if (ids.some((id) => ONETRUST_CCPA_GROUP_ID_RE.test(id))) return true;');
      expect(src, file).toContain('!Object.keys(recorded).some((id) => ONETRUST_CCPA_GROUP_ID_RE.test(id))');
    }
  });

  it('never leaves a OneTrust preference center it opened itself on screen', () => {
    // Reported live on marriott.com: "it shows up again and never takes action, making the
    // user select the option manually on the open modal and then showing up again and again
    // and again, each of them requiring user action." Every failure path below
    // openOneTrustPreferenceCenter() used to `return false` with the panel still open — so a
    // flow that could not finish handed the user manual work the extension exists to remove.
    // Strictly worse than never opening it.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('async function abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface)');
    // Only ever closes a surface THIS run opened. A real banner the site put up on its own
    // must stay visible — the user still needs to see it.
    expect(src).toContain('if (!openingHiddenSurface) return false;');
    // Both the "never became actionable" bail and a failed commit must clean up, on the
    // reject path and the accept path alike.
    expect(src).toContain('return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);');
    expect(
      src.split('return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);').length - 1,
    ).toBeGreaterThanOrEqual(4);
  });

  it('applies accept_all on OneTrust sites that never show a banner', () => {
    // marriott.com exposes no #onetrust-banner-sdk at all — the only consent affordance is a
    // permanent footer opener. shouldUseOneTrustPrivacyCenterAccept() bailed out for any
    // ccpaDoNotSell===false preference, and the simple accept branch then bailed too on "no
    // visible actionable surface", so plain accept_all did literally nothing there. Measured
    // with the full preference matrix on 2026-09-07: 0 saves, 0 actions, cookie untouched,
    // while reject_all/custom/accept+CCPA all worked — which is exactly why running only one
    // mode kept hiding it. The early-out now requires something actually being on screen.
    for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
      const src = readSource(file);
      expect(src, file).toContain(
        "if (prefs?.ccpaDoNotSell === false && hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) {",
      );
      expect(src, file).not.toContain("if (prefs?.ccpaDoNotSell === false) return false;");
    }
  });

  it('falls back to OneTrust.AllowAll on builds that have no Accept()', () => {
    // marriott.com's OneTrust build (202411.2.0) exposes AllowAll and no Accept at all, so
    // every Accept-only call there was a silent no-op. Additive: sites that do have Accept
    // keep using it and are unaffected.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain("if (typeof window.OneTrust?.AllowAll === 'function') {");
    expect(src).toContain('window.OneTrust.AllowAll();');
    // The fallback must come AFTER Accept, never instead of it.
    expect(src.indexOf("typeof window.OneTrust?.Accept === 'function'"))
      .toBeLessThan(src.indexOf("typeof window.OneTrust?.AllowAll === 'function'"));
  });

  it('applies the user\'s real per-category profile, never a bulk approximation of it', () => {
    // THE marriott.com root cause, found only by running the real OneTrust SDK locally
    // (tests/marriott-onetrust-modes.js) instead of a hand-written stub. The silent resync
    // applied consent with a bulk RejectAll()/Accept(), which can express exactly two
    // states: everything off, everything on. For anything in between it wrote a state the
    // user never chose — and because the next page then compares recorded groups against
    // what was actually wanted, it saw a mismatch and re-applied, on every page, forever.
    //
    // Measured against the real SDK and Marriott's real domain config:
    //   accept_all + CCPA opt-out   wanted 3:1,4:0,6:1  ->  bulk wrote 3:0,4:0,6:0,
    //                               interactionCount climbing 1 -> 2 -> 3 across three pages
    //   custom                      skipped outright, so nothing was ever applied
    // Both now land exactly, on the first page, and stay put.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('function applyOneTrustExpectedGroupsViaApi(prefs)');
    expect(src).toContain("window.OneTrust.UpdateConsent('Category', `${id}:${desired ? 1 : 0}`);");
    // Per-category is attempted FIRST; the bulk call is only ever a fallback.
    expect(src.indexOf('if (applyOneTrustExpectedGroupsViaApi(_prefs)) {'))
      .toBeLessThan(src.indexOf("if (uniform === 'off') {"));
  });

  it('only substitutes a bulk OneTrust call when it says exactly the same thing', () => {
    // The fallback must not approximate. "Everything off" and "everything on" are the only
    // two preferences a bulk call expresses exactly; a custom profile or
    // accept-all-except-the-sale-opt-out is neither. Critically, when the category controls
    // are not readable yet, the resync must NOT burn its one attempt on a bulk write — that
    // is what left `accept_all + CCPA opt-out` recorded as all-off on the first page.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('function oneTrustUniformBulkState(prefs)');
    expect(src).toContain("if (!prefs.functional && !prefs.analytics && !prefs.advertising && prefs.ccpaDoNotSell !== false) return 'off';");
    expect(src).toContain("if (prefs.functional && prefs.analytics && prefs.advertising && prefs.ccpaDoNotSell === false) return 'on';");
    expect(src).toContain('return null;');
    expect(src).toContain('if (!uniform) return;');
    // The latch is set only once something is actually applied, never before.
    const syncBody = src.slice(src.indexOf('function syncOneTrustConsent()'));
    expect(syncBody.indexOf('if (!uniform) return;'))
      .toBeLessThan(syncBody.indexOf("if (uniform === 'off') {"));
  });

  it('resyncs a profile once per host per session, not once per page view', () => {
    // A group the site never records in groups= (CCPA "_BG" opt-outs) makes the
    // "already satisfied" check permanently false, so a page-scoped latch alone let the
    // resync re-apply — and, once it started reporting, re-count — on every navigation.
    // That is precisely the "re-consuming on navigation instead of saving once" failure.
    // Keyed by host AND profile, so changing the preference correctly applies again.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('function oneTrustResyncProfileKey(prefs)');
    expect(src).toContain('return `__emc_ot_resync__:${window.location.hostname}:${profile}`;');
    expect(src).toContain('if (oneTrustResyncAlreadyAppliedForProfile(_prefs)) return;');
    expect(src).toContain('markOneTrustResyncAppliedForProfile(_prefs);');
  });

  it('retries the OneTrust resync until the SDK has actually rendered its controls', () => {
    // The fixed 120/400/1200/2500ms ladder can expire before OneTrust renders, in which case
    // the preference was simply never applied on that page. Observed on the real SDK:
    // `custom` applied on page 1 in some runs and only on page 2 in others, purely on
    // timing, because custom additionally waits for the ISOLATED world to send prefs.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('function startOneTrustResyncWatch(timeoutMs = 12000)');
    // Bounded, and stops as soon as it is moot.
    expect(src).toContain('if (_handled || _proactiveSynced || Date.now() > deadline) {');
    expect(src).toContain('clearInterval(_resyncWatchTimer);');
  });

  it('never reports a silent resync while a consent prompt is still on screen', () => {
    // The resync reports so the popup counter reflects real consent work. But its
    // visibility pre-flight runs BEFORE the writes, and a banner can render in between —
    // claiming success with a prompt still up would conflate "consent recorded" with "the
    // user can see the page", which this codebase keeps deliberately separate.
    const src = readSource('content/cmp-api-handler.js');
    expect(src).toContain('if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return true;');
    expect(src).toContain("const ONETRUST_RESYNC_METHOD = 'cmp_api:OneTrust:resync';");
    // Reported by the ISOLATED world, scoped to this one method.
    const main = readSource('content/main.js');
    expect(main).toContain("if (String(event?.detail?.method ?? '') !== 'cmp_api:OneTrust:resync') return;");
    // Must NOT credit the page as handled: on a reload-on-save host the site's own reload
    // can follow any consent write, and the pre-handle/flush mechanism owns that case.
    expect(main).not.toContain('markHandledForCurrentPage(signature);');
  });

  it('does not silently resync OneTrust consent that already matches (kpmg.com reload-forever)', () => {
    // Live report: "on kpmg, when I switch from custom to accept all, the website keeps
    // reloading forever". syncOneTrustConsent() fired on EVERY page view of every OneTrust
    // site whenever an OptanonConsent cookie existed; on a host that reloads as a side
    // effect of any consent write, that silent write IS a reload. It never tripped the
    // loop-breaker because this path reports nothing by design, which is why the user saw
    // an endlessly reloading page rather than an auto-disabled extension. Reproduced
    // deterministically in tests/onetrust-reload-loop.js: 164 navigations without this
    // guard, 2 with it.
    const src = readSource('content/cmp-api-handler.js');
    const syncIdx = src.indexOf('function syncOneTrustConsent()');
    expect(syncIdx).toBeGreaterThan(-1);
    const body = src.slice(syncIdx, syncIdx + 4000);
    expect(body).toContain('if (oneTrustConsentAlreadySatisfied(_prefs)) return;');
    // The guard must run BEFORE the once-per-page latch, or a skipped page would still
    // burn the latch and the real preference change would never be applied.
    expect(body.indexOf('if (oneTrustConsentAlreadySatisfied(_prefs)) return;'))
      .toBeLessThan(body.indexOf('_proactiveSynced = true;'));
  });

  it('only forgives an unverifiable OneTrust group when the control itself corroborates it', () => {
    // The cookie's groups= field does not carry CCPA "_BG" opt-outs, so those can never be
    // confirmed there. Forgiving them unconditionally, though, accepted a save that hadn't
    // finished and left `CNBC (Accept + CCPA Opt-Out)` opted IN (reproduced live, 1 run in
    // 4). An unflipped toggle is positive evidence the work isn't done, so the toggle must
    // agree before absence is forgiven — and ordinary C000x categories stay strict, since a
    // missing one usually just means "not written yet".
    for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
      const src = readSource(file);
      expect(src, file).toContain('function oneTrustConsentGroupsAcceptableAtDeadline(expectedGroups)');
      expect(src, file).toContain('if (!ONETRUST_CCPA_GROUP_ID_RE.test(group)) return false;');
      expect(src, file).toContain('if (toggle && Boolean(toggle.checked) !== Boolean(expected)) return false;');
      // The polling loop itself stays strict; tolerance lives only in the final decision.
      expect(src, file).toContain('async function confirmOneTrustConsentSaved(expectedGroups)');
      expect(src, file).toContain('if (await waitForOneTrustConsentGroups(expectedGroups, 6000)) return true;');
    }
  });

  it('treats an absent OneTrust group as unverifiable rather than as a mismatch', () => {
    // The root cause of the loop: `groups[group] === expected` made an absent key
    // (`undefined === false`) a permanent "mismatch", so the post-reload recovery
    // discarded its marker and re-ran the whole flow forever. CCPA "_BG" opt-out groups
    // are exactly that case — real, applied, just not recorded in the cookie's groups=
    // field. Absence is no evidence; only a group that IS present holding the WRONG
    // value is a genuine failure.
    expect(source).toContain("function evaluateOneTrustConsentGroups(expectedGroups) {");
    expect(source).toContain("if (!(group in groups)) continue;");
    expect(source).toContain("return sawPresentGroup ? 'match' : 'unverifiable';");
    // 'unverifiable' must stop, not retry — retrying is what looped.
    expect(source).toContain("if (verdict === 'unverifiable') {");
    // 'mismatch' is the one case where retrying is right.
    expect(source).toContain("if (verdict === 'mismatch') {");
  });

  it('DO_NOT_HANDLE_URLS includes the accessibility-help page', () => {
    expect(source).toContain('/help/accessibility-help');
  });

  it('routes BBC through document-start handling only', () => {
    expect(source).toContain('DOCUMENT_START_ONLY_SITES');
    expect(source).toContain("'www.bbc.com'");
    expect(source).toContain('if (DOCUMENT_START_ONLY_SITES.has(site)) return;');
    expect(source).not.toContain("__emc_force_run__");
  });

  it('routes LA Times through the temporary no-handle path', () => {
    expect(source).toContain('DOCUMENT_START_ONLY_SITES');
    expect(source).toContain("'latimes.com'");
    expect(source).toContain("'www.latimes.com'");
    expect(source).toContain("'membership.latimes.com'");
    expect(source).toContain('if (DOCUMENT_START_ONLY_SITES.has(site)) return;');
  });

  it('opens DW custom settings from the current plain Settings link', () => {
    expect(source).toContain('async function handleDW');
    expect(source).toContain("'.cmpboxbtncustom'");
    expect(source).toContain("'#cmpbntcustomtxt'");
    expect(source).toContain("'text:settings'");
    expect(source).toContain("const settingsOpened = clickElement(['.cmpboxbtncustom', '#cmpbntcustomtxt', 'text:settings']);");
    expect(source).toContain('async function maybeReturnFromDWPrivacySettingsPage');
    expect(source).toContain('function dwPrivacyReturnUrl');
    expect(source).toContain('async function hasDWAutoReturnPending');
  });

  it('has a Bloomberg terms-gate handler that keys off cookie acceptance only, not the CCPA toggle', () => {
    expect(source).toContain("if (site === 'www.bloomberg.com')");
    expect(source).toContain('handleBloombergTermsGate');
    expect(source).toContain("#cmp-consent-modal");
    expect(source).toContain("#cmp-consent-button");
    expect(source).toContain("text:we’ve updated our terms");
    expect(source).toContain("document.getElementById('cmp-consent-modal')");
    expect(source).toContain("document.getElementById('cmp-consent-button')");
    expect(source).toContain("text === 'accept'");
    expect(source).toContain("'#cmp-consent-modal'");
    expect(source).toContain("'#cmp-consent-button'");
    expect(source).toContain("const canAutoAccept = isBloombergCookieAcceptAligned(prefs) || siteOverrides.alwaysAccept;");
    expect(source).toContain('isBloombergCookieAcceptAligned');
    expect(source).toContain('accept-only terms gate');
    expect(source).toContain('Bloomberg’s separate Do Not Sell or Share choice still follows your CCPA setting independently.');
  });

  it('preserves the standalone CCPA preference when a site override forces accept_all', () => {
    expect(source).toContain("ccpaDoNotSell: settings.categoryPreferences?.ccpaDoNotSell ?? false");
    expect(source).toContain("uncategorized: 'accept'");
  });

  it('stands down when the user intentionally opens Bloomberg’s footer CCPA flow', () => {
    expect(source).toContain('BLOOMBERG_CCPA_MANUAL_SUPPRESS_MS');
    expect(source).toContain("text.includes('do not sell or share my personal information')");
    expect(source).toContain('if (event.isTrusted) {');
    expect(source).toContain('bloombergCcpaManualOpenUntil = Date.now() + BLOOMBERG_CCPA_MANUAL_SUPPRESS_MS;');
    expect(source).toContain('if (Date.now() < bloombergCcpaManualOpenUntil) return false;');
  });

  it('only treats Bloomberg Sourcepoint iframes with the US privacy-manager path as CCPA surfaces', () => {
    expect(source).toContain("if (!/sourcepointcmp\\.bloomberg\\.com\\/us_pm\\//i.test(src)) {");
    expect(source).not.toContain("|SP Consent Message");
  });

  it('keeps Le Monde custom preferences separate from deny-all', () => {
    expect(source).toContain("if (site === 'www.lemonde.fr')");
    expect(source).toContain('SITE_SPECIFIC_ONLY_SITES');
    expect(source).toContain("const SITE_SPECIFIC_ONLY_SITES = new Set([\n  'www.lemonde.fr',\n]);");
    expect(source).toContain('if (SITE_SPECIFIC_ONLY_SITES.has(site))');
    expect(source).toContain('async function handleLeMonde');
    expect(source).toContain('ensureLeMondeManualOpenGuard();');
    expect(source).toContain('function isLeMondeConsentOrPayWall');
    expect(source).toContain('function reportLeMondeConsentOrPayUnsupported');
    expect(source).toContain('function shouldConfigureLeMondeAcceptViaSettings');
    expect(source).toContain('function isLeMondeEnglishPath');
    expect(source).toContain('function isLeMondeManualOpenSuppressed');
    expect(source).toContain('function isLeMondeAutomationOpenSuppressed');
    expect(source).toContain('function markLeMondeAutomationOpen');
    expect(source).toContain('function isLeMondeSettingsSurfaceVisible');
    expect(source).toContain('function isLeMondeManualSettingsOpen');
    expect(source).toContain('if (isLeMondeManualOpenSuppressed()) {');
    expect(source).toContain('if (isLeMondeSettingsSurfaceVisible() && !isLeMondeAutomationOpenSuppressed() && readLeMondeConsentCookie())');
    expect(source).toContain('syncLeMondeVisibleSettingsFromConsent();');
    expect(source).toContain('async function dismissLeMondeWithdrawalModal');
    expect(source).toContain('function syncLeMondeVisibleSettingsFromConsent');
    expect(source).toContain('function readLeMondeConsentPurposes');
    expect(source).toContain('function readLeMondeConsentCookie');
    expect(source).toContain('function persistLeMondeConsentCookie');
    expect(source).toContain('async function persistLeMondeConsentCookieDurably');
    expect(source).toContain('function buildLeMondeConsentCookiePayload');
    expect(source).toContain('LEMONDE_CONSENT_MIRROR_KEY');
    expect(source).toContain('function writeLeMondeConsentCookieValue');
    expect(source).toContain('function storeLeMondeConsentMirror');
    expect(source).toContain('function restoreLeMondeConsentCookieFromMirror');
    expect(source).toContain('function readLeMondeLocalConsentMirror');
    expect(source).toContain('function readLeMondeExtensionConsentMirror');
    expect(source).toContain('function isMatchingLeMondeConsentMirror');
    expect(source).toContain("chrome.storage.local.set({ [LEMONDE_CONSENT_MIRROR_KEY]: payload }, () => resolve(true))");
    expect(source).toContain('await persistLeMondeConsentCookieDurably(prefs);');
    expect(source).toContain("payload.signature === prefsRunSignature(prefs)");
    expect(source).toContain('function scheduleLeMondeConsentCookiePersistence');
    expect(source).toContain('function leMondeDesiredPurposes');
    expect(source).toContain('function setSilentLeMondePurposeState');
    expect(source).toContain('async function configureLeMondeFromVisibleSurface');
    expect(source).toContain('async function configureLeMondeFromFooterSettings');
    expect(source).toContain('async function waitForLeMondeConsentCookie');
    expect(source).toContain("if (siteOverrides.alwaysAccept) return false;");
    expect(source).toContain("prefs.globalPreference === 'accept_all' && isLeMondeEnglishPath()");
    expect(source).toContain('prefs.ccpaDoNotSell !== false');
    expect(source).toContain('Date.now() < leMondeManualOpenUntil');
    expect(source).toContain('Date.now() < leMondeAutomationOpenUntil');
    expect(source).toContain('LEMONDE_MANUAL_SUPPRESS_MS');
    expect(source).toContain('LEMONDE_AUTOMATION_SUPPRESS_MS');
    expect(source).toContain('scheduleLeMondeConsentCookiePersistence(prefs);');
    expect(source).toContain("document.addEventListener('pointerdown', markIfManualCookieSettingsOpen");
    expect(source).toContain("document.addEventListener('keydown', (event) => {");
    expect(source).toContain('function findLeMondeManualOpenTarget');
    expect(source).toContain('function isLeMondeCookieSettingsOpenTarget');
    expect(source).toContain(".gdpr-cs-parameters-link, .footer__link.gdpr-cs-parameters-link");
    expect(source).toContain('cookie preferences');
    expect(source).toContain('souhaitez-vous retirer votre consentement');
    expect(source).toContain('retirer mon consentement');
    expect(source).toContain("findButtonByText(['annuler', 'cancel'])");
    expect(source).toContain('Le Monde is showing a consent-or-pay wall on this page.');
    expect(source).toContain('text:accepter et continuer');
    expect(source).toContain('const initialSurfaceVisible = hasVisibleLeMondeElement');
    expect(source).toContain('settingsVisible || (initialSurfaceVisible && settingsButton)');
    expect(source).toContain("if (result === 'manual') return true;");
    expect(source).toContain("if (result === 'configured')");
    expect(source).toContain('Le Monde accepted cookies before exposing settings');
    expect(source).toContain("return 'manual';");
    expect(source).toContain("return 'configured';");
    expect(source).toContain("'site_specific:settings_save'");
    expect(source).toContain("writeCookie('lmd_consent'");
    expect(source).toContain('function isLeMondeReloadingActionMethod');
    expect(source).toContain("site === 'www.lemonde.fr' && method === 'site_specific:settings_save'");
    expect(source).toContain("if (prefs.globalPreference === 'reject_all')");
    expect(source).toContain("if (prefs.globalPreference !== 'custom') return false;");
    expect(source).toContain('function applyLeMondeCustomPreferences');
    expect(source).toContain('document.querySelectorAll(`input[data-gdpr-params-purpose="${CSS.escape(purpose)}"]`)');
    expect(source).toContain('function setNativeLeMondePurposeState');
    expect(source).toContain('personalization: Boolean(prefs.functional)');
    expect(source).toContain("social: acceptAll || (Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false)");
    expect(source).toContain("mediaPlatforms: acceptAll || (Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false)");
    expect(source).toContain('ads: Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false');
    expect(source).not.toContain('.gdpr-lmd-button--slate-darker');
    expect(source).not.toContain('turnOffLeMondeInputs');
  });

  it('has a reusable Ketch privacy-center handler wired for Forbes', () => {
    expect(source).toContain('const ketchConfig = getKetchSiteConfig(site);');
    expect(source).toContain('if (ketchConfig) {');
    expect(source).toContain('return handleKetchPrivacyCenter(siteOverrides, prefs, ketchConfig);');
    expect(source).toContain('handleForbesPrivacyCenter');
    expect(source).toContain("return handleKetchPrivacyCenter(siteOverrides, prefs, getKetchSiteConfig('www.forbes.com'));");
    expect(source).toContain('const KETCH_SITE_CONFIGS = {');
    expect(source).toContain("'forbes.com'");
    expect(source).toContain("'www.forbes.com'");
    expect(source).toContain("'www.ketch.com'");
    expect(source).toContain("'ketch.com'");
    expect(source).toContain("'www.lemonde.fr'");
    expect(source).toContain("siteLabel: 'Forbes'");
    expect(source).toContain("siteLabel: 'Ketch'");
    expect(source).toContain("privacyCenterTitle: 'forbes privacy center'");
    expect(source).toContain("privacyCenterTitle: 'your privacy'");
    expect(source).toContain('customRejectBaseline: true');
    expect(source).toContain('getKetchSiteConfig');
    expect(source).toContain('handleKetchPrivacyCenter');
    expect(source).toContain('const prefersAcceptAll = isEffectivelyAcceptAllPrefs(prefs);');
    expect(source).toContain('const onPrivacyCenterPage = isKetchPrivacyCenterPage(config);');
    expect(source).toContain('if (!onPrivacyCenterPage) {');
    expect(source).toContain('isKetchBannerVisible(config)');
    expect(source).toContain('...(config.bannerAcceptSelectors ?? []),');
    expect(source).toContain('...(config.bannerRejectSelectors ?? []),');
    expect(source).toContain('...(config.bannerManageSelectors ?? []),');
    expect(source).toContain('hasVisibleKetchPrivacyCenterEntry(config)');
    expect(source).toContain('config.bannerAcceptSelectors');
    expect(source).toContain('config.bannerRejectSelectors');
    expect(source).toContain('config.bannerManageSelectors');
    expect(source).toContain("type: 'CLEAR_UNSUPPORTED_SITE'");
    expect(source).toContain('config.readySelectors');
    expect(source).toContain('config.settingsSelectors');
    expect(source).toContain('config.purposeTabSelectors');
    expect(source).toContain('clickKetchBannerActionAndWait(');
    expect(source).toContain('waitForKetchBannerTransition(');
    expect(source).toContain('config.saveSelectors');
    expect(source).toContain('config.exitSelectors');
    expect(source).toContain('config.categoryRules');
    expect(source).toContain('siteOverrides.alwaysAccept');
    expect(source).toContain('isEffectivelyAcceptAllPrefs');
    expect(source).toContain("const interactionLockScope = `ketch:${config.cooldownScope}:${prefs.globalPreference}`;");
    expect(source).toContain('const { bypassLock = false } = options;');
    expect(source).toContain('if (!bypassLock && isSiteSpecificFlowLocked(interactionLockScope)) return true;');
    expect(source).toContain('startSiteSpecificFlowLock(interactionLockScope);');
    expect(source).toContain('return handleKetchPrivacyCenter(siteOverrides, prefs, config, { bypassLock: true });');
    expect(source).toContain('isKetchAcceptOnlyState(config)');
    expect(source).toContain('await applyKetchPreferences(config, prefs)');
    expect(source).toContain('async function applyKetchPreferences(config, prefs)');
    expect(source).toContain('findKetchCategoryControl(rule)');
    // Picks the most-specific container (fewest nested toggles) so a parent wrapper
    // that contains ALL category rows doesn't shadow per-category row controls.
    expect(source).toContain('let bestToggleCount = Infinity;');
    expect(source).toContain('if (toggleCount < bestToggleCount)');
    expect(source).toContain('return bestControl;');
    expect(source).toContain('readKetchToggleState(control)');
    expect(source).toContain('const visibleSwitchState = readKetchVisibleSwitchState(control);');
    expect(source).toContain('function readKetchVisibleSwitchState(control) {');
    expect(source).toContain("if (id.includes('switch-container-on')) return true;");
    expect(source).toContain("if (id.includes('switch-container-off')) return false;");
    expect(source).toContain('isKetchToggleDisabled(control)');
    expect(source).toContain('forceKetchToggleState(control, desired, { trustCurrentState });');
    expect(source).toContain('const exactTarget = findKetchToggleInteractionTarget(exact);');
    expect(source).toContain('const interactionTarget = findKetchToggleInteractionTarget(control);');
    expect(source).toContain('function findKetchToggleInteractionTarget(control) {');
    expect(source).toContain('function findKetchSwitchContainer(control) {');
    expect(source).toContain("return control.parentElement?.querySelector('[id*=\"switch-container\"]') ?? null;");
    expect(source).toContain('const label = control.labels?.[0] ?? control.closest?.(\'label\');');
    expect(source).toContain("if (control.matches?.('label')) {");
    expect(source).toContain('function waitForKetchToggleSettle(ms = 250) {');
    expect(source).toContain('async function applyKetchRuleState(rule, desired, options = {}) {');
    expect(source).not.toContain('for (let attempt = 0; attempt < 2; attempt += 1) {');
    expect(source).toContain('forceKetchToggleState(control, desired, { trustCurrentState });');
    expect(source).toContain('const finalControl = findKetchCategoryControl(rule);');
    expect(source).toContain('const settled = await waitForSingleKetchRuleState(rule, desired, 500);');
    expect(source).toContain('async function waitForKetchRulesState(rules, desired, timeoutMs = 1200) {');
    expect(source).toContain('async function waitForSingleKetchRuleState(rule, desired, timeoutMs = 500) {');
    expect(source).toContain('async function clickKetchBannerActionAndWait(clickSelectors, watchSelectors, settingsSelectors, timeoutMs = 5000, attempts = 2) {');
    expect(source).toContain('async function waitForKetchBannerTransition(watchSelectors, settingsSelectors, timeoutMs) {');
    expect(source).toContain("if (labeledInput.hasAttribute('aria-checked')) {");
    expect(source).toContain("if (control.hasAttribute('aria-checked')) {");
    expect(source).toContain("const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');");
    expect(source).toContain("input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));");
    expect(source).toContain("input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));");
    expect(source).toContain('function readCheckboxLikeState(input) {');
    expect(source).toContain('const mutableRules = (config.categoryRules ?? []).filter((rule) => {');
    expect(source).toContain('const allDesiredOn = mutableRules.length > 0 && mutableRules.every((rule) => desiredStates[rule.id] === true);');
    expect(source).toContain('const allDesiredOff = mutableRules.length > 0 && mutableRules.every((rule) => desiredStates[rule.id] === false);');
    expect(source).toContain('if (allDesiredOn && clickElement(config.bannerAcceptSelectors)) {');
    expect(source).toContain('if (allDesiredOff && clickElement(config.bannerRejectSelectors)) {');
    expect(source).toContain('let usedRejectBaseline = false;');
    expect(source).toContain('config.customRejectBaseline');
    expect(source).toContain('await waitForKetchRulesState(mutableRules, false, 1500);');
    expect(source).toContain('if (usedRejectBaseline && !desired) continue;');
    expect(source).toContain('await applyKetchRuleState(rule, desired);');
    expect(source).toContain('const trustCurrentState = options.trustCurrentState !== false;');
    expect(source).toContain('if (interactionTarget && interactionTarget !== control) {');
    expect(source).toContain("{ id: 'behavioral_advertising', labels: ['behavioral advertising', 'advertising'], desired: (prefs) => Boolean(prefs.advertising) }");
    expect(source).toContain("{ id: 'personalization', labels: ['personalization'], desired: (prefs) => Boolean(prefs.functional) || prefs.uncategorized === 'accept' }");
    expect(source).toContain("(config.categoryRules ?? []).map((rule) => [rule.id, Boolean(rule.desired(prefs))])");
    expect(source).not.toContain('behavioral_advertising: Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false');
    expect(source).toContain('site_override:accept_all');
    expect(source).toContain('exitKetchPrivacyCenter(config)');
    expect(source).toContain("siteOverrides.alwaysAccept ? 'accept_all' : prefs.globalPreference");
  });

  it('detects Ketch sites that open a preferences panel directly (no banner)', () => {
    // isKetchSite() must cover the full set of modal/panel IDs — not just #ketch-banner —
    // so generic handler fires on sites that show the preference panel before any banner.
    expect(source).toContain("'#ketch-banner, #ketch-consent-banner, #ketch-modal, #ketch-purposes-modal, #ketch-preferences, #ketch-preference-panel, [id^=\"ketch-banner-button\"]'");
  });

  it('retries isKetchSite() after document_idle for lazy-loading Ketch banners', () => {
    // OLLY, Dollar Shave Club, and Clear Eyes render their Ketch banner 1–3 s after
    // document_idle.  scheduleDynamicSiteSpecificWatch must schedule cheap DOM retries
    // so the watcher starts before the extension's handling window closes.
    expect(source).toContain("for (const ms of [1000, 2500, 5000]) {");
    expect(source).toContain("if (!siteSpecificWatchStarted && isKetchSite()) scheduleDynamicSiteSpecificWatch();");
  });

  it('reports partial WooCommerce and Magento platform support through the existing site-warning path', () => {
    expect(source).toContain('async function reportDomResult(result, prefs) {');
    expect(source).toContain('async function syncPlatformSupportWarning(result, prefs) {');
    expect(source).toContain('function shouldManagePlatformSupportWarning(result) {');
    expect(source).toContain('function getPlatformSupportWarning(result, prefs) {');
    expect(source).toContain("method.startsWith('dom:woocommercestorenotice')");
    expect(source).toContain("method.startsWith('dom:magentocookie')");
    expect(source).toContain("method.startsWith('dom:bigcommercecatalyst')");
    expect(source).toContain("type: 'REPORT_UNSUPPORTED_SITE'");
    expect(source).toContain("type: 'CLEAR_UNSUPPORTED_SITE'");
    expect(source).toContain('WooCommerce store notices are only dismissible banners, not full consent managers.');
    expect(source).toContain('Magento’s native cookie notice only exposes an allow-or-close flow.');
    expect(source).toContain('switch this site to Accept All.');
  });

  it('has a dedicated config for The RealReal (privacy-page-only Ketch, no banner)', () => {
    expect(source).toContain("'www.therealreal.com'");
    expect(source).toContain("'therealreal.com'");
    expect(source).toContain("siteLabel: 'The RealReal'");
    expect(source).toContain("cooldownScope: 'therealreal'");
    // No banner selectors — avoids false positives on their main site pages.
    expect(source).toContain("bannerWatchSelectors: [],\n    bannerAcceptSelectors: [],\n    bannerRejectSelectors: [],\n    bannerManageSelectors: [],");
    // Entry selectors cover CCPA/USNat footer links.
    expect(source).toContain("'text:your privacy choices'");
    expect(source).toContain("'text:do not sell or share my personal information'");
  });

  it('handles Ketch USNat banner semantics (I UNDERSTAND / DO NOT SELL / MANAGE PREFERENCES)', () => {
    // Dollar Shave Club and similar USNat-only Ketch deployments use different button text.
    expect(source).toContain("'text:i understand'");
    expect(source).toContain("'text:do not sell'");
    expect(source).toContain("'text:opt out'");
  });

  it('uses data-nav-action:confirm as a language-agnostic save selector for the new Ketch SDK', () => {
    // Ketch SDK (Tailwind/React build) encodes {"action":"confirm"} in the save button's
    // data-nav attribute (base64 JSON). This avoids relying on translated button text.
    expect(source).toContain("'data-nav-action:confirm'");
    expect(source).toContain("selector.startsWith('data-nav-action:')");
    expect(source).toContain('function findButtonByNavAction(action)');
    expect(source).toContain("JSON.parse(atob(raw))");
    expect(source).toContain("decoded?.action === action");
  });

  it('fails Ketch flows if the privacy center cannot actually be exited and keeps LiveRamp rooted on the homepage', () => {
    expect(source).toContain("'liveramp.com': {");
    expect(source).toContain("'www.liveramp.com': {");
    expect(source).toContain("homeUrl: 'https://liveramp.com/'");
    expect(source).toContain("homeUrl: 'https://www.liveramp.com/'");
    expect(source).toContain("consentCookieName: '_ketch_consent_v1_'");
    expect(source).toContain('if (shouldUseDirectKetchCookieFlow(config)) {');
    expect(source).toContain("await handleKetchViaConsentCookie(siteOverrides, prefs, config, { persistOnly: true });");
    expect(source).toContain('const { persistOnly = false } = options;');
    expect(source).toContain("analytics: buildLiveRampKetchPurpose('analytics', Boolean(prefs?.analytics))");
    expect(source).toContain('const essentialServicesEnabled = true;');
    expect(source).toContain("essential_services: buildLiveRampKetchPurpose('essential_services', essentialServicesEnabled)");
    expect(source).toContain("behavioral_advertising: buildLiveRampKetchPurpose('behavioral_advertising', Boolean(prefs?.advertising))");
    expect(source).toContain('const cookieOptions = {');
    expect(source).toContain("writeCookie('_swb_consent_', payloads.swb, cookieOptions)");
    expect(source).toContain("writeCookie('_swb_consent__metadata', payloads.metadata, cookieOptions)");
    expect(source).toContain('safeLocalStorageSet(config.consentCookieName, payloads.ketch)');
    expect(source).toContain("safeLocalStorageSet('_swb_consent_', payloads.swb)");
    expect(source).toContain("safeLocalStorageSet('_swb_consent__metadata', payloads.metadata)");
    expect(source).toContain("behavioral_advertising: buildLiveRampSwbPurpose('behavioral_advertising', Boolean(prefs?.advertising), 'consent_optin')");
    expect(source).toContain("essential_services: buildLiveRampSwbPurpose('essential_services', essentialServicesEnabled, 'consent_optout')");
    expect(source).toContain('function createLiveRampConsentMetadata() {');
    expect(source).toContain('function readLiveRampJsonState(key) {');
    expect(source).toContain("decodeBase64JsonCookie(safeLocalStorageGet(key))");
    expect(source).toContain('function liveRampConsentMatches(prefs) {');
    expect(source).toContain("swb.purposes?.essential_services?.allowed === String(essentialServicesEnabled)");
    expect(source).toContain('function suppressLiveRampBanner(durationMs = 15000) {');
    expect(source).toContain("domain: '.liveramp.com'");
    expect(source).toContain("sameSite: 'None'");
    expect(source).toContain('return btoa(JSON.stringify(value));');
    expect(source).toContain('site_specific:ketch:cookie');
    expect(source).toContain('postSaveWaitMs: 5000');
    expect(source).toContain('skipExitAfterSave: true');
    expect(source).toContain("'data-nav-action:close'");
    expect(source).toContain("'data-nav-action:back'");
    expect(source).toContain('const postSaveWaitMs = config.postSaveWaitMs ?? 2000;');
    expect(source).toContain('const dismissed = await waitForSelectorsToDisappear(config.bannerWatchSelectors, postSaveWaitMs);');
    expect(source).toContain("} else if (!(await exitKetchPrivacyCenter(config))) {");
    expect(source).toContain('async function exitKetchPrivacyCenter(config) {');
    expect(source).toContain('if (!isKetchPrivacyCenterPage(config)) return true;');
    expect(source).toContain('location.reload();');
    expect(source).toContain('return !isKetchPrivacyCenterPage(config);');
  });

  it('watches late-rendering Bloomberg and Forbes site-specific flows', () => {
    expect(source).toContain('DYNAMIC_SITE_SPECIFIC_HOSTS');
    expect(source).toContain("'forbes.com'");
    expect(source).toContain("'www.bloomberg.com'");
    expect(source).toContain("'www.forbes.com'");
    expect(source).toContain("'www.ketch.com'");
    expect(source).toContain("'ketch.com'");
    expect(source).toContain('scheduleDynamicSiteSpecificWatch()');
    expect(source).toContain('new MutationObserver(() => {');
    expect(source).toContain("const settings = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });");
    expect(source).toContain("const siteOverrides = await chrome.runtime.sendMessage({ type: 'GET_SITE_OVERRIDES', domain: site }) ?? {};");
    expect(source).toContain('const prefs = resolvePrefs(settings, siteOverrides);');
    expect(source).toContain('document.documentElement.dataset.emcPref = prefs.globalPreference;');
    expect(source).toContain("site === 'www.lemonde.fr'");
    expect(source).toContain('const watchDurationMs = keepWatchingAfterHandle ? 120000 : 15000;');
    expect(source).toContain("wasHandledForCurrentPage(prefsRunSignature(prefs)) && !(site === 'www.lemonde.fr' && isLeMondeManualOpenSuppressed())");
    expect(source).toContain('if (handled && !keepWatchingAfterHandle) stop();');
    expect(source).toContain('}, watchDurationMs);');
    expect(source).toContain('let siteSpecificFlowLock = null;');
    expect(source).toContain('function startSiteSpecificFlowLock(scope, ttlMs = 4000) {');
    expect(source).toContain('function isSiteSpecificFlowLocked(scope) {');
  });

  it('queues reload-on-save flows for post-reload reporting instead of crediting them immediately', () => {
    expect(source).toContain("document.addEventListener('__emc_pre_handle__'");
    expect(source).toContain('document.documentElement.dataset.emcRunSignature = currentRunSignature;');
    expect(source).toContain('persistPendingPreHandleAction(signature, detail.method, preference, detail.expectedGroups ?? null);');
    expect(source).toContain('startFlowCooldown(runCooldownScope(signature));');
    expect(source).toContain('REJECT_RELOAD_GUARD_HOSTS = new Set([');
    expect(source).toContain("'www.cnbc.com'");
    expect(source).toContain("'www.nbcnews.com'");
    expect(source).toContain("'www.thomsonreuters.com'");
    expect(source).toContain("'thomsonreuters.com'");
    expect(source).toContain("const preference = detail.preference ?? document.documentElement.dataset.emcPref ?? 'reject_all';");
    expect(source).not.toContain('firePreHandleAction(detail.method, preference, actionToken);');
    expect(source).not.toContain('markHandledForCurrentPage(signature);');
    expect(source).toContain('const flushedPendingPreHandleAction = await flushPendingPreHandleAction(currentRunSignature);');
    expect(source).toContain('if (!force && flushedPendingPreHandleAction) {');
    expect(source).toContain('persistLeMondeConsentCookie(prefs);');
    expect(source).toContain('scheduleDynamicSiteSpecificWatch();');
    // Was `if (payload.expectedGroups && !oneTrustConsentGroupsMatch(...))` — a boolean
    // check that failed open, discarding the marker and re-running the whole flow. It is
    // now a three-way verdict so that "can't verify" and "verified wrong" lead to
    // different outcomes; see the dedicated evaluateOneTrustConsentGroups test above.
    expect(source).toContain('let verdict = evaluateOneTrustConsentGroups(payload.expectedGroups);');
    expect(source).toContain('const cooldownScope = runCooldownScope(currentRunSignature);');
    expect(source).toContain('!shouldRetryOneTrustAfterReload(currentRunSignature)) return;');
    expect(source).toContain('function shouldRetryOneTrustAfterReload(signature) {');
    expect(source).toContain("const ONETRUST_RELOAD_RETRY_SELECTORS = [");
    expect(source).toContain("navigationEntry?.type !== 'reload'");
  });

  it('waits briefly for an in-progress main-world OneTrust flow before falling back to DOM handling', () => {
    expect(source).toContain('const MAIN_WORLD_FLOW_GRACE_MS = 4000;');
    expect(source).toContain('const MAIN_WORLD_FLOW_IN_PROGRESS_TTL_MS = 12000;');
    expect(source).toContain('let currentMainWorldFlow = null;');
    expect(source).toContain('currentMainWorldFlow = {');
    expect(source).toContain('timestamp: Date.now(),');
    expect(source).toContain('const mainWorldGraceResult = await waitForMainWorldGraceResult(currentRunSignature);');
    expect(source).toContain('function hasFreshMainWorldFlowInProgress(signature) {');
    expect(source).toContain('async function waitForMainWorldGraceResult(signature) {');
    expect(source).toContain('return waitForMainWorldResult(MAIN_WORLD_FLOW_GRACE_MS);');
  });

  it('limits OneTrust reload retries to active consent surfaces, not persistent footer openers', () => {
    expect(oneTrustRetrySelectors).toContain('#onetrust-banner-sdk');
    expect(oneTrustRetrySelectors).toContain('.save-preference-btn-handler');
    expect(oneTrustRetrySelectors).not.toContain('#onetrust-pc-btn-handler');
    expect(oneTrustRetrySelectors).not.toContain('.ot-sdk-show-settings');
  });

  it('holds Shopify custom on the main-world path and redispatches prefs while the API initializes', () => {
    expect(source).toContain('SHOPIFY_MAIN_WORLD_TIMEOUT_MS = 5000');
    expect(source).toContain("if (prefs?.globalPreference === 'accept_all') {");
    expect(source).toContain("if (prefs?.globalPreference === 'reject_all') {");
    expect(source).toContain("if (prefs?.globalPreference !== 'custom') return false;");
    expect(source).toContain("await reportAction('site_specific:shopify:accept_all', prefs.globalPreference);");
    expect(source).toContain("await reportAction('site_specific:shopify:reject_all', prefs.globalPreference);");
    expect(source).toContain('return activateShopifyButton(el);');
    expect(source).toContain('function activateShopifyButton(el) {');
    expect(source).toContain('const preferShopifyMainWorld = shouldUseShopifyMainWorldOnly(prefs);');
    expect(source).toContain('const mainWorldTimeoutMs = preferShopifyMainWorld');
    expect(source).toContain('const mainWorldResultPromise = waitForMainWorldResult(');
    expect(source).toContain('shouldUseExtendedOneTrustMainWorldTimeout()');
    expect(source).toContain('const ONETRUST_MAIN_WORLD_TIMEOUT_MS = 12000;');
    expect(source).toContain('? ONETRUST_MAIN_WORLD_TIMEOUT_MS');
    expect(source).toContain('preferShopifyMainWorld ? prefs : null');
    expect(source).toContain("document.dispatchEvent(new CustomEvent('__emc_prefs__', { detail: prefs }));");
    expect(source).toContain('const mainWorldResult = await mainWorldResultPromise;');
    expect(source).toContain('function shouldUseShopifyMainWorldOnly(prefs) {');
    expect(source).toContain('function shouldUseExtendedOneTrustMainWorldTimeout() {');
    expect(source).not.toContain("const ONETRUST_RELOAD_RETRY_SELECTORS = [\n  '#onetrust-banner-sdk',\n  '#onetrust-consent-sdk',\n  '#onetrust-pc-sdk',\n  '#onetrust-pc-btn-handler'");
    expect(source).toContain("input[id^='ot-group-id-']");
    expect(source).toContain("if (prefs?.globalPreference !== 'custom') return false;");
    expect(source).toContain("if (prefs?.globalPreference !== 'custom' || shopifyWatchStarted) return;");
    expect(source).toContain("'#shopify-pc__prefs__header-save'");
    expect(source).toContain("intervalId = setInterval(() => {");
    expect(source).toContain("document.dispatchEvent(new CustomEvent('__emc_prefs__', { detail: redispatchPrefs }));");
  });
});

describe('dom-handler.js — platform/CMP coverage', () => {
  const source = readSource('content/dom-handler.js');

  it('includes CookieHub handlers for accept, reject, and custom with real per-category toggles (live-verified on monday.com and semrush.com)', () => {
    expect(source).toContain("cmp.id === 'cookiehub'");
    expect(source).toContain('executeCookieHubFlow');
    expect(source).toContain('setCookieHubCategoryState');
    expect(source).toContain('.ch2-allow-all-btn');
    expect(source).toContain('.ch2-deny-all-btn');
    expect(source).toContain('.ch2-open-settings-btn');
    expect(source).toContain('.ch2-save-settings-btn');
  });

  it('waits for CookieHub settings rows to actually populate before matching categories (semrush.com fix)', () => {
    // Confirmed live: the settings panel container can render before its
    // .ch2-settings-option rows finish populating (several seconds later).
    expect(source).toContain("await waitForAnyVisible(['.ch2-settings-option'], 8000);");
  });

  it('falls back through multiple heading selectors for CookieHub categories, not the whole option text (semrush.com fix)', () => {
    // Not every CookieHub theme marks its heading with role="heading" (confirmed
    // missing live on semrush.com, present on monday.com) — must fall back
    // through common heading tags and finally first-line-of-text, never the
    // full container text (that already caused one false-positive match
    // against the Necessary option's own description on monday.com).
    expect(source).toContain('details.querySelector(\'[role="heading"], strong, b, h1, h2, h3, h4, h5, h6\')');
    expect(source).toContain("details.textContent?.split('\\n').map((line) => line.trim()).find((line) => line.length > 0)");
  });

  it('falls back to Deny All after repeated CookieHub custom-match failures instead of leaving the modal stuck open (semrush.com fix)', () => {
    // Confirmed live on semrush.com: without this, no category ever matched,
    // Save was never clicked, and the settings modal stayed open indefinitely
    // while dom-handler.js silently retried forever.
    expect(source).toContain('const COOKIEHUB_CUSTOM_MAX_ATTEMPTS = 3;');
    expect(source).toContain('settingsRoot.dataset.emcCookiehubAttempts');
    expect(source).toContain('if (attempts >= COOKIEHUB_CUSTOM_MAX_ATTEMPTS) {');
    expect(source).toContain("return 'dom:cookiehub:reject_all';");
  });

  it('includes Pandectes handlers for accept, reject, custom, and CCPA-style custom flows', () => {
    expect(source).toContain('PANDECTES_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain("cmp.id === 'pandectes'");
    expect(source).toContain('executePandectesFlow');
    expect(source).toContain('platformCustomMethodForPrefs(\'pandectes\'');
    expect(source).toContain('#pandectes-banner');
    expect(source).toContain('#pd-cp-preferences');
  });

  it('includes Consentmo shadow-root handling for custom category flows', () => {
    expect(source).toContain('CONSENTMO_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain("cmp.id === 'consentmo'");
    expect(source).toContain('executeConsentmoFlow');
    expect(source).toContain('findConsentmoHost');
    expect(source).toContain('consentmoShadowRoot');
    expect(source).toContain('waitForConsentmoDismissal');
    expect(source).toContain('setConsentmoCategoryState');
    expect(source).toContain('setConsentmoSwitchState');
    expect(source).toContain('csm-cookie-consent');
  });

  it('hardens Complianz for view-preferences layouts with category rows and save buttons', () => {
    expect(source).toContain('COMPLIANZ_OPEN_SELECTORS');
    expect(source).toContain('COMPLIANZ_SAVE_SELECTORS');
    expect(source).toContain('setComplianzCategoryState');
    expect(source).toContain('.cmplz-category');
    expect(source).toContain('view preferences|manage consent|preferences');
  });

  it('keeps CookieYes advertising separate from CCPA sell-share choices and syncs Borlabs consent cookies', () => {
    expect(source).toContain("'#ccb-coiOverlay'");
    expect(source).toContain("'#ccb-coi-banner-wrapper'");
    expect(source).toContain("'#ccb-show_details'");
    expect(source).toContain("'#show_details'");
    expect(source).toContain('function wantsAdvertisingCategoryConsent(prefs) {');
    expect(source).toContain('return Boolean(prefs?.advertising);');
    expect(source).toContain('const desiredAdvertising = wantsAdvertisingCategoryConsent(flowPrefs);');
    expect(source).not.toContain("const desiredAdvertising = Boolean(flowPrefs.advertising) && flowPrefs.ccpaDoNotSell === false;");
    expect(source).toContain("['switch-cookie_cat_marketing', 'cookie_cat_marketing'],");
    expect(source).toContain('syncBorlabsGoogleConsentCookie(flowPrefs);');
    expect(source).toContain('function syncBorlabsGoogleConsentCookie(prefs) {');
    expect(source).toContain("analytics_storage: prefs.analytics ? 'granted' : 'denied'");
    expect(source).toContain("functionality_storage: prefs.functional ? 'granted' : 'denied'");
    expect(source).toContain("ad_storage: wantsAdvertisingCategoryConsent(prefs) ? 'granted' : 'denied'");
    expect(source).toContain("document.dispatchEvent(new Event('borlabs-cookie-consent-saved'));");
  });

  it('recognizes the legacy self-hosted "Cookie Law Info" WebToffee markup as a CookieYes actionable surface (confirmed live on iabeurope.eu)', () => {
    // #cookie-law-info-bar was already a cmps.json detector and already had legacy
    // click candidates below, but was missing from the actionable-surface gate that
    // executeCookieYesFlow checks first — so legacy-markup sites were detected, then
    // silently bailed out before ever trying those candidates.
    expect(source).toContain('COOKIEYES_ACTIONABLE_SURFACE_SELECTORS');
    const actionableMatch = source.match(/const COOKIEYES_ACTIONABLE_SURFACE_SELECTORS = \[([\s\S]*?)\];/);
    expect(actionableMatch).not.toBeNull();
    expect(actionableMatch[1]).toContain("'#cookie-law-info-bar'");
    expect(actionableMatch[1]).toContain("'.wt-cli-cookie-bar-container'");

    expect(source).toContain('.wt-cli-accept-all-btn');
    expect(source).toContain('.cli_action_button[data-cli_action="accept"]');
    expect(source).toContain('.cookie_action_close_header_reject');
    expect(source).toContain('.cli_settings_button');
    expect(source).toContain('#wt-cli-save-preferences-btn');
    expect(source).toContain('.wt-cli-save-preferences-btn');
    expect(source).toContain('.cli-user-preference-checkbox');
    expect(source).toContain('async function setCheckboxStateByIdOrSelector(id, selector, checked) {');
  });

  it('uses Civic purpose values for IAB custom toggles and accepts the dedicated close button class', () => {
    expect(source).toContain("'.ccc-close-button'");
    expect(source).toContain('.ccc-notify-link');
    expect(source).toContain('/(?:cookie preferences|settings|cookie mix|customi[sz]e)/i');
    expect(source).toContain('async function ensureCookieControlCivicPreferenceCenterVisible() {');
    expect(source).toContain('async function expandCookieControlCivicIabSections() {');
    expect(source).toContain('async function finalizeCookieControlCivicPreferences(cmp) {');
    expect(source).toContain('const controller = window.ClickControl ?? window.CookieControl;');
    expect(source).toContain("if (controller && typeof controller.hide === 'function') {");
    expect(source).toContain("'#iab-purpose button[aria-controls]'");
    expect(source).toContain("const purposeId = `${toggle.value || match?.[1] || ''}`.trim();");
    expect(source).toContain("const advertisingIds = new Set(['2', '3', '4', '5', '6', '8', '11']);");
    expect(source).toContain("const analyticsIds = new Set(['7', '9', '10']);");
    expect(source).toContain("const functionalIds = new Set(['1']);");
  });

  it('uses Truendo consent-state APIs and cookie sync before falling back to the panel UI', () => {
    expect(source).toContain('const apiResult = await executeTruendoApiFlow(prefs);');
    expect(source).toContain('async function executeTruendoApiFlow(prefs) {');
    expect(source).toContain('buildTruendoDesiredState(flowPrefs);');
    expect(source).toContain('syncTruendoConsentCookie(desiredState);');
    expect(source).toContain('window.Truendo[methodName]();');
    expect(source).toContain("`truendo_cmp=${encodeURIComponent(JSON.stringify(next))}`");
    expect(source).toContain('await waitForTruendoConsentState(desiredState, 2500)');
  });

  it('waits for Truendo transient panels to close instead of treating the floating fab as a blocking banner', () => {
    expect(source).toContain('async function waitForTruendoTransientSurfacesToClose(timeoutMs = 5000) {');
    expect(source).toContain("'#truendo_container [data-cy=\"tru-panel\"]'");
    expect(source).toContain("'#truendo_container [data-cy=\"tru-panel-close\"]'");
    expect(source).toContain("'#truendo_container button.tru_title__close'");
    expect(source).toContain("'#truendo_container div[class*=\"tru_cookie-dialog\"]'");
    expect(source).toContain('if (await waitForTruendoTransientSurfacesToClose(5000)) {');
    expect(source).toContain('if (!(await waitForTruendoTransientSurfacesToClose(5000))) return false;');
    expect(source).not.toContain('waitForDismissal(cmp, selectorActions(truendoDismissSelectors()), 5000)');
  });
});

describe('service-worker.js — unsupported-site badge clearing', () => {
  const source = readSource('background/service-worker.js');

  it('refreshes the tab badge when unsupported-site state is cleared', () => {
    expect(source).toContain('clearUnsupportedSiteAndRefresh');
    expect(source).toContain("if (message.type === 'CLEAR_UNSUPPORTED_SITE')");
    expect(source).toContain('await updateBadge(stats.totalActionsCount ?? 0, settings.showBadgeCount, tabId);');
    expect(source).toContain('sender.tab?.id ?? tabIdOverride');
  });

  it('handles always-accept override and tab reload atomically in the service worker', () => {
    expect(source).toContain("if (message.type === 'ACCEPT_SITE_AND_RELOAD')");
    expect(source).toContain('handleAcceptSiteAndReload(message.domain, message.tabId)');
    expect(source).toContain('async function handleAcceptSiteAndReload(domain, tabId)');
    expect(source).toContain('await setSiteOverride(domain, { alwaysAccept: true, disabled: false })');
  });

  it('dedupes repeated actions by page and preference even if different handlers report success', () => {
    expect(source).toContain('const dedupKey = duplicateActionKey({ site, preference }, sender);');
    expect(source).toContain('return `${site}:${preference}:${documentId}`;');
    expect(source).toContain('return `${tabId}:${frameId}:${site}:${preference}:${pageUrl}`;');
  });

  it('keeps Bloomberg CCPA handling open until the Sourcepoint privacy manager actually dismisses', () => {
    expect(source).toContain('const isPrivacyManagerVisible = () => [');
    expect(source).toContain('const clickSaveAndClose = () => {');
    expect(source).toContain('const waitForPrivacyManagerDismissal = async (timeoutMs = 5000) => {');
    expect(source).toContain("'.sp_choice_type_SE'");
    expect(source).toContain("'.sp_choice_type_SAVE_AND_EXIT'");
    expect(source).toContain('if (!clickSaveAndClose()) return false;');
    expect(source).toContain('if (await waitForPrivacyManagerDismissal(3000)) return true;');
    expect(source).toContain('return waitForPrivacyManagerDismissal(3000);');
  });

  it('keeps Bloomberg CCPA execution scoped to the US privacy-manager frame', () => {
    expect(source).toContain('const isBloombergUsPrivacyManager =');
    expect(source).toContain('/sourcepointcmp\\.bloomberg\\.com\\/us_pm\\//i.test(href)');
    expect(source).toContain("document.querySelector('.pm-us') != null");
    expect(source).toContain('/do not sell|do not share|opt out of sale/i.test(bodyText)');
    expect(source).toContain('if (!isBloombergUsPrivacyManager) {');
  });
});

describe('cmp-api-handler.js — guardian sourcepoint api path', () => {
  const source = readSource('content/cmp-api-handler.js');

  it('does not skip guardian in hookSourcepoint()', () => {
    expect(source).not.toContain("['www.ft.com', 'www.theguardian.com'].includes(window.location.hostname)");
  });

  it('has a guardian-specific sourcepoint handler', () => {
    expect(source).toContain('GUARDIAN_HOSTS.has(window.location.hostname)');
    expect(source).toContain('support.theguardian.com');
    expect(source).toContain('tryGuardianSourcepointHandler');
    expect(source).toContain('guardian_accept');
    expect(source).toContain('postRejectAll');
    expect(source).toContain('invokeGuardianRejectPreference');
    expect(source).toContain('invokeGuardianAcceptPreference');
    expect(source).toContain('startGuardianRetryLoop');
    expect(source).toContain('consentDateUsnat');
    expect(source).toContain('destroyMessages');
    expect(source).toContain('cleanupGuardianArtifacts');
    expect(source).toContain('scheduleGuardianCleanup');
    expect(source).toContain('setTimeout(() => cleanupGuardianArtifacts(), 1500)');
    expect(source).toContain("sp-message-open");
    expect(source).toContain("[id^='sp_message_container']");
    expect(source).toContain('cmp_api:Sourcepoint:guardian_reject');
  });

  it('proactively syncs Guardian USNat opt-out via the real API even when no banner is visible (live-verified fix)', () => {
    // Root cause: tryGuardianSourcepointHandler() (driven by startGuardianRetryLoop)
    // only calls postRejectAll when hasVisibleSourcepointSelector() is true. Guardian's
    // CCPA layer-1 experience is typically a footer link only, with no banner shown to
    // most US visitors, so ccpaDoNotSell was silently never applied. Live-verified fix:
    // theguardian.com/us, ccpaDoNotSell=true, footer "Do Not Sell or Share" link opened
    // after our fix ran — the real Sourcepoint privacy-manager toggle read
    // aria-checked="true" (opted out), matching the extension preference.
    expect(source).toContain('function syncGuardianUsNatConsent() {');
    expect(source).toContain('if (_handled || _guardianProactiveSynced || !_prefs) return;');
    expect(source).toContain('if (!GUARDIAN_REJECT_API_HOSTS.has(window.location.hostname)) return;');
    expect(source).toContain('if (typeof window._sp_?.usnat?.postRejectAll !== \'function\') return;');
    expect(source).toContain('if (hasVisibleSourcepointSelector()) return;');
    expect(source).toContain("if (_prefs.ccpaDoNotSell === false) return;");
    expect(source).toContain('invokeGuardianRejectPreference();');
    // Wired into the existing Guardian-only retry loop, not a new global timer.
    const loopMatch = source.match(/function startGuardianRetryLoop\(\) \{[\s\S]*?\n  \}/);
    expect(loopMatch).not.toBeNull();
    expect(loopMatch[0]).toContain('syncGuardianUsNatConsent();');
  });

  it('keeps BBC onetrust handling scoped to explicit OneTrust save controls', () => {
    expect(source).toContain("EXPLICIT_ONETRUST_CONTROL_HOSTS = new Set(['www.bbc.com'])");
    expect(source).toContain('oneTrustSaveSelectors');
    expect(source).toContain("if (!EXPLICIT_ONETRUST_CONTROL_HOSTS.has(host))");
  });

  it('mirrors Disney-family USNat accept and reject state into visible OneTrust toggles', () => {
    expect(source).toContain('waitForOneTrustTogglesState(false, 600)');
    expect(source).toContain('waitForOneTrustTogglesState(true, 600)');
    expect(source).toContain('setOneTrustTogglesNow(false)');
    expect(source).toContain('setOneTrustTogglesNow(true)');
  });

  it('has a dedicated Disney privacy-center handler for the SSPD_BG toggle', () => {
    expect(source).toContain('DISNEY_PRIVACY_HOSTS');
    expect(source).toContain('handleDisneyPrivacyChoices');
    expect(source).toContain('ot-group-id-SSPD_BG');
    expect(source).toContain('a.df-privacy-compliance');
  });

  it('routes OneTrust CCPA privacy-choice flows from structural selectors and group ids, but only CNBC reloads on save', () => {
    expect(source).toContain('const ONETRUST_OPEN_CONTROL_SELECTORS = [');
    expect(source).toContain("'#ot-do-not-sell'");
    expect(source).toContain("'a[onclick*=\"ToggleInfoDisplay\"]'");
    expect(source).toContain("'.df-privacy-compliance'");
    expect(source).toContain('const ONETRUST_CCPA_STRUCTURAL_SELECTORS = [');
    expect(source).toContain('const ONETRUST_CCPA_GROUP_ID_RE = /^[A-Z]+_BG$/;');
    expect(source).toContain('function isOneTrustPrivacyChoicesCcpaFlow() {');
    expect(source).toContain('function isOneTrustCcpaEntry(entry) {');
    expect(source).toContain("document.querySelector(ONETRUST_CCPA_STRUCTURAL_SELECTORS.join(', '))");
    expect(source).toContain('return hasVisibleSelector(ONETRUST_OPEN_CONTROL_SELECTORS);');
    expect(source).not.toContain('const ONETRUST_PRIVACY_CHOICES_ENTRY_TEXT_RE =');
    expect(source).toContain('ONETRUST_RELOAD_ON_SAVE_HOSTS = new Set([');
    expect(source).toContain("'www.cnbc.com'");
    expect(source).toContain("'www.thomsonreuters.com'");
    expect(source).toContain("'thomsonreuters.com'");
    expect(source).toContain("document.dispatchEvent(new CustomEvent('__emc_pre_handle__', {");
    expect(source).toContain('expectedGroups,');
    expect(source).toContain('method,');
  });

  it('includes Schwab in the OneTrust privacy-choice host allowlists', () => {
    expect(source).toContain("'www.schwab.com'");
    expect(source).toContain("'schwab.com'");
    expect(source).toContain("ONETRUST_PRIVACY_CENTER_ACCEPT_HOSTS = new Set(['www.thomsonreuters.com', 'thomsonreuters.com', 'www.schwab.com', 'schwab.com'])");
  });

  it('treats an already-open OneTrust settings modal as actionable without requiring an opener click', () => {
    expect(source).toContain('ONETRUST_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);');
    expect(source).toContain('const actionableSurfaceVisible = hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS);');
    expect(source).toContain('const privacyChoicesEntryVisible = hasVisibleOneTrustPrivacyChoicesEntry();');
    expect(source).toContain('const privacyChoicesEntryPresent = hasAnyOneTrustPrivacyChoicesEntry();');
    expect(source).toContain('if (!settingsVisible && !actionableSurfaceVisible && !privacyChoicesEntryPresent) {');
    expect(source).toContain('const ONETRUST_PREFERENCE_CENTER_SELECTORS = [');
    expect(source).toContain('const { opened, scrollPosition } = openOneTrustPreferenceCenter(host, { settingsVisible, allowContinue: true });');
    expect(source).toContain('ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000)');
    expect(source).toContain('function hasAnyOneTrustPrivacyChoicesEntry() {');
  });

  it('treats CNBC Continue as the opener into OneTrust privacy settings', () => {
    expect(source).toContain('clickOneTrustContinueToSettings');
    expect(source).toContain('/\\bcontinue\\b/i.test(text)');
  });

  it('uses CCPA-specific OneTrust method labels without forcing Thomson Reuters into cleanup-only handling', () => {
    expect(source).toContain("handleOneTrustPrivacyCenterReject('cmp_api:OneTrust:ccpa', prefs)");
    expect(source).toContain('const ONETRUST_FORCE_CLEANUP_HOSTS = new Set([]);');
    expect(source).toContain('const ONETRUST_AGGRESSIVE_CLEANUP_HOSTS = new Set([]);');
    expect(source).toContain("return prefs?.globalPreference !== 'custom' &&");
    expect(source).toContain('prefs.ccpaDoNotSell !== false &&');
    expect(source).toContain('(isOneTrustPrivacyChoicesCcpaFlow() || hasAnyOneTrustPrivacyChoicesEntry());');
    expect(source).toContain('shouldSkipOneTrustApiDomSync(host)');
    expect(source).toContain('shouldUseVisualOneTrustApiDomSync(host)');
  });

  it('defers incomplete custom prefs and routes all actionable OneTrust custom flows through the preference center', () => {
    expect(source).toContain('if (!hasCompleteCustomPrefs(_prefs)) return;');
    expect(source).toContain("if (pref === 'custom') return;");
    expect(source).toContain("if (prefs.globalPreference === 'custom') {");
    expect(source).toContain('return handleOneTrustCustom(prefs);');
    expect(source).not.toContain('shouldUseOneTrustCustomFlow');
    expect(source).toContain("const ONETRUST_PRESERVE_DOM_CLOSE_HOSTS = new Set(['www.canadiantire.ca'])");
    expect(source).toContain('const ONETRUST_VISUAL_HIDE_CLOSE_HOSTS = new Set([]);');
    expect(source).toContain('const ONETRUST_SKIP_CONFIRM_HOSTS = new Set([');
    expect(source).toContain("'www.zoom.com', 'www.fifa.com', 'fifa.com'");
    expect(source).toContain("'www.fifa.com',\n    'fifa.com',\n    'www.reuters.com'");
    expect(source).toContain('const ONETRUST_SKIP_API_DOM_SYNC_HOSTS = new Set([');
    expect(source).toContain("'www.zoom.com'");
    expect(source).toContain('function installZoomOneTrustPrivacyChoicesBridge()');
    expect(source).toContain("event.target?.closest?.('#ot-do-not-sell')");
    expect(source).toContain(".ot-sdk-show-settings:not(#ot-do-not-sell)");
    expect(source).not.toContain('scheduleZoomOneTrustFooterReopenRepair');
    expect(source).toContain('closeOneTrustPreferenceCenterIfVisible');
    const customIdx = source.indexOf("if (prefs.globalPreference === 'custom') {");
    const ccpaIdx = source.indexOf('if (shouldUseOneTrustPrivacyCenterOptOut(prefs)) {');
    expect(customIdx).toBeGreaterThan(-1);
    expect(ccpaIdx).toBeGreaterThan(customIdx);
  });

  it('deduplicates OneTrust category IDs so empty duplicate rows cannot overwrite richer mappings', () => {
    expect(source).toContain('const entries = new Map();');
    expect(source).toContain('text.length > prev.text.length');
    expect(source).toContain('return Array.from(entries.values());');
  });

  it('tries the real OneTrust reject UI before falling back to raw RejectAll() state sync', () => {
    expect(source).toContain("const rejectSelectors = [");
    expect(source).toContain("'#onetrust-reject-all-handler'");
    expect(source).toContain('(canUseDirectRejectAll || !preferPreferenceCenterPersistence) &&');
    expect(source).toContain("const rejectResult = await handleOneTrustPrivacyCenterReject('cmp_api:OneTrust', prefs);");
    expect(source).toContain('if (rejectResult) return rejectResult;');
    expect(source).toContain("if (prefs.globalPreference === 'reject_all' &&");
    expect(source).toContain('typeof w.OneTrust?.RejectAll === \'function\'');
    const rejectResultIdx = source.indexOf("const rejectResult = await handleOneTrustPrivacyCenterReject('cmp_api:OneTrust', prefs);");
    const rejectAllIdx = source.indexOf('w.OneTrust.RejectAll()', rejectResultIdx);
    expect(rejectAllIdx).toBeGreaterThan(rejectResultIdx);
  });

  it('keeps the direct-Reject-All bypass permanently disabled after it caused real production regressions', () => {
    // A 2026-09 attempt made plain reject_all prefer a site's native Reject All button
    // over the granular per-category commit flow (motivated by a marriott.com bug).
    // That single change caused two separate real, live regressions the same day on
    // cnbc.com and kpmg.com: both sites' native Reject All button reloads the page as a
    // site-authored side effect, and even after wiring up the existing reload-survival
    // mechanism (dispatchPreHandleIfOneTrustFlowStarts/persistPendingPreHandleAction) and
    // validating it against a passing synthetic local-fixture regression test, it still
    // failed to reliably recover in real usage — cnbc.com hit the loop-breaker's
    // auto-disable after 9 repeated reports, and kpmg.com looped indefinitely. Rather
    // than keep iterating on a mechanism that a synthetic test could not be trusted to
    // validate, the bypass was reverted to a hardcoded `false` — see
    // docs/cmp-impact-map.md's "Fifth iteration" for the full writeup. This test guards
    // against silently re-enabling it (e.g. `=== 'reject_all'` creeping back in) without
    // a deliberate, reviewed decision and a live (not just synthetic) validation pass.
    expect(source).toContain('const canUseDirectRejectAll = false;');
    expect(source).not.toContain("const canUseDirectRejectAll = prefs?.globalPreference === 'reject_all';");
    const gateIndices = [];
    let searchFrom = 0;
    while (true) {
      const idx = source.indexOf('(canUseDirectRejectAll || !preferPreferenceCenterPersistence) &&', searchFrom);
      if (idx === -1) break;
      gateIndices.push(idx);
      searchFrom = idx + 1;
    }
    expect(gateIndices.length).toBe(2);
  });

  it('caches a hidden OneTrust surface\'s real category structure and retries silently via the API on later attempts', () => {
    // marriott.com fix: no-banner CCPA sites (only a persistent footer opener like
    // "Your Privacy Choices"/"Tracking Preferences") must never show the popup more
    // than once per page load. After the first successful discovery of the real
    // category rows, every later scheduled retry goes through the API only — no DOM
    // click, nothing shown to the user — until the cookie actually reflects the
    // requested state.
    expect(source).toContain('let _oneTrustHiddenSurfaceCategoryEntries = null;');
    expect(source).toContain('async function retryOneTrustHiddenSurfaceSilently(method, prefs) {');
    expect(source).toContain('const entries = _oneTrustHiddenSurfaceCategoryEntries;');
    expect(source).toContain('const updateConsent = window.OneTrust?.UpdateConsent;');
    expect(source).toContain("updateConsent('Category', `${entry.id}:${nextState ? '1' : '0'}`);");
    expect(source).toContain('if (!(await waitForOneTrustConsentGroups(expectedGroups, 1500))) return false;');
    expect(source).toContain('const openingHiddenSurface = !settingsVisible && !actionableSurfaceVisible;');
    expect(source).toContain('if (openingHiddenSurface && _oneTrustHiddenSurfaceCategoryEntries) {');
    expect(source).toContain('return retryOneTrustHiddenSurfaceSilently(method, prefs);');
    // Discovery (caching) must happen for both the reject and accept privacy-center
    // flows, each right after the preference center is confirmed visible.
    const discoveryOccurrences = source.split('if (entries.length) _oneTrustHiddenSurfaceCategoryEntries = entries;').length - 1;
    expect(discoveryOccurrences).toBe(2);
  });

  it('uses OneTrust APIs first inside privacy-center accept/reject flows and only then falls back to toggle helpers', () => {
    expect(source).toContain('async function applyOneTrustPrivacyCenterState(checked) {');
    expect(source).toContain('if (applyOneTrustBulkStateViaApi(checked)) {');
    expect(source).toContain('const host = window.location.hostname;');
    expect(source).toContain('if (!hadVisibleToggles || shouldSkipOneTrustApiDomSync(host)) return true;');
    expect(source).toContain('if (shouldUseVisualOneTrustApiDomSync(host)) {');
    expect(source).toContain('setOneTrustCategoryEntriesSilently(checked);');
    expect(source).toContain('setOneTrustTogglesNow(checked);');
    expect(source).toContain('function applyOneTrustBulkStateViaApi(checked) {');
    expect(source).toContain('function shouldSkipOneTrustApiDomSync(host = window.location.hostname) {');
    expect(source).toContain('function shouldUseVisualOneTrustApiDomSync(host = window.location.hostname) {');
    expect(source).toContain('window.OneTrust.Accept()');
    expect(source).toContain('window.OneTrust.RejectAll()');
  });

  it('lets OneTrust privacy-center flows self-dispatch success after the active surfaces are gone', () => {
    expect(source).toContain('async function finalizeOneTrustHandled(method, timeoutMs = 5000, host = window.location.hostname) {');
    expect(source).toContain('waitForDismissal(ONETRUST_VISIBLE_SELECTORS, timeoutMs)');
    expect(source).toContain('await settleOneTrustAfterAction(host);');
    expect(source).toContain('return finalizeOneTrustHandled(method, 5000, host);');
    expect(source).toContain("return commitOneTrustPreferenceProfile(prefs, 'cmp_api:OneTrust:custom', host, scrollPosition);");
    expect(source).toContain('async function commitOneTrustPreferenceProfile(');
    expect(source).toContain('applyMethodOverride = null');
    expect(source).toContain('if (!clicked) {');
    expect(source).toContain('restoreScrollPosition(scrollPosition);');
    expect(source).toContain('schedulePreservedOneTrustStateSync(host, expectedGroups);');
    expect(source).toContain('scheduleOneTrustApiVisualStateSync(expectedGroups);');
    expect(source).toContain('scheduleOneTrustPostSaveSettle(host, scrollPosition, expectedGroups);');
    expect(source).toContain('function scheduleOneTrustPostSaveSettle(host = window.location.hostname, scrollPosition = null, expectedGroups = null) {');
    expect(source).toContain('const onSettingsOpenerClick = (event) => {');
    expect(source).toContain('if (!event.isTrusted) return;');
    expect(source).toContain('document.addEventListener(\'click\', onSettingsOpenerClick, true);');
    expect(source).toContain('document.removeEventListener(\'click\', onSettingsOpenerClick, true);');
    expect(source).toContain('function syncPreservedOneTrustPreferenceCenter(host = window.location.hostname, expectedGroups = null) {');
    expect(source).toContain('hideVisibleOneTrustSurfaces();');
  });

  it('silently reconciles API-saved OneTrust groups whenever the preference center reopens', () => {
    expect(source).toContain('function scheduleOneTrustApiVisualStateSync(expectedGroups = null) {');
    expect(source).toContain('if (!hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS)) return;');
    expect(source).toContain('applyOneTrustToggleSilentById(`ot-group-id-${id}`, Boolean(checked));');
    expect(source).toContain('ONETRUST_OPEN_CONTROL_SELECTORS.join(\', \')');
  });

  it('can open OneTrust preference centers through ToggleInfoDisplay-backed controls', () => {
    expect(source).toContain('button[data-type="cmpFooterLink"]');
    expect(source).toContain("'a[onclick*=\"ToggleInfoDisplay\"]'");
    expect(source).toContain('function invokeOneTrustToggleInfoDisplay() {');
    expect(source).toContain('window.OneTrust.ToggleInfoDisplay();');
    expect(source).toContain('function openOneTrustPreferenceCenter(host = window.location.hostname');
    expect(source).toContain('const scrollPosition = captureScrollPosition();');
    expect(source).toContain('scrollPosition: opened ? scrollPosition : null');
    expect(source).toContain('function ensureOneTrustPreferenceCenterVisible(selectors, timeoutMs = 4000) {');
  });

  it('tries to close any remaining visible OneTrust surface after consent is already written', () => {
    expect(source).toContain('function closeVisibleOneTrustSurface() {');
    expect(source).toContain('function hideVisibleOneTrustSurfaces() {');
    expect(source).toContain("'#onetrust-close-btn-container button'");
    expect(source).toContain('.onetrust-close-btn-handler.ot-close-icon.banner-close-button');
    expect(source).toContain('while (Date.now() - closeStarted < 1500) {');
    expect(source).toContain("if (document.cookie.includes('OptanonConsent=')) {");
  });

  it('treats _BG privacy-choice groups as CCPA controls before label-based category mapping', () => {
    expect(source).toContain('// Privacy-choice `_BG` groups are semantic opt-out controls even when the');
    const ccpaIdx = source.indexOf('if (isOneTrustCcpaEntry(entry)) {');
    const targetingIdx = source.indexOf('switch (oneTrustCategoryKind(entry)) {');
    expect(ccpaIdx).toBeGreaterThan(-1);
    expect(targetingIdx).toBeGreaterThan(ccpaIdx);
  });

  it('uses visual-only post-api OneTrust DOM sync on Reuters-class hosts where synthetic toggle events are unsafe', () => {
    expect(source).toContain("const ONETRUST_SKIP_API_DOM_SYNC_HOSTS = new Set([");
    expect(source).toContain("'www.zoom.com'");
    expect(source).toContain("const ONETRUST_VISUAL_API_DOM_SYNC_HOSTS = new Set([");
    expect(source).toContain("'www.reuters.com'");
    expect(source).toContain("'reuters.com'");
    expect(source).toContain("'www.thomsonreuters.com'");
    expect(source).toContain("'thomsonreuters.com'");
    expect(source).toContain('applyOneTrustToggleSilentById');
    expect(source).toContain('setOneTrustCategoryEntriesSilently(checked);');
  });

  it('has a dedicated OneTrust privacy-center accept path for Thomson Reuters-style pages', () => {
    expect(source).toContain("ONETRUST_PRIVACY_CENTER_REJECT_HOSTS = new Set(['www.thomsonreuters.com', 'thomsonreuters.com'])");
    expect(source).toContain("ONETRUST_PRIVACY_CENTER_ACCEPT_HOSTS = new Set(['www.thomsonreuters.com', 'thomsonreuters.com', 'www.schwab.com', 'schwab.com'])");
    expect(source).toContain("if (prefs.globalPreference === 'accept_all' && shouldUseOneTrustPrivacyCenterAccept(prefs, window.location.hostname))");
    expect(source).toContain('const forcePrivacyCenterReject = shouldUseOneTrustPrivacyCenterReject(host);');
    expect(source).toContain('const preferPreferenceCenterPersistence = settingsVisible ||');
    expect(source).toContain('handleOneTrustPrivacyCenterAccept');
    // The accept path commits the same preference profile as reject, but its result is now
    // inspected rather than returned blind, so a failed commit can close the panel it opened
    // instead of leaving it on screen (see the marriott.com "never takes action" report).
    expect(source).toContain('const committed = await commitOneTrustPreferenceProfile(prefs, method, host, scrollPosition);');
  });

  it('uses Shopify privacyBanner and customerPrivacy APIs before falling back to DOM work', () => {
    expect(source).toContain('privacyBanner: async (w, prefs) => {');
    expect(source).toContain('if (!w.privacyBanner) return false;');
    expect(source).toContain("if (prefs.globalPreference === 'custom') return false;");
    expect(source).toContain("const bannerClicked = prefs.globalPreference === 'accept_all'");
    expect(source).toContain("'#shopify-pc__banner__btn-accept'");
    expect(source).toContain("'#shopify-pc__banner__btn-decline'");
    expect(source).toContain("return 'cmp_api:Shopify';");
    expect(source).toContain("typeof w.privacyBanner.showPreferences === 'function'");
    expect(source).toContain('getShopifyConsentApi');
    expect(source).toContain('waitForShopifyConsentApi');
    expect(source).toContain('submitShopifyConsent');
    expect(source).toContain('waitForShopifyConsent');
    expect(source).toContain('closeShopifyPrivacyUi');
    expect(source).toContain('cleanupShopifyPrivacyArtifacts');
    expect(source).toContain('cmp_api:Shopify:custom');
    expect(source).toContain("'#shopify-pc__prefs__header-save'");
    expect(source).toContain("w.Shopify?.customerPrivacy ?? w.Shopify?.trackingConsent ?? null");
    expect(source).toContain("normalizeShopifyConsent(current.preferences) === desiredConsent.preferences");
    expect(source).toContain('return activateVisibleElement(el);');
    expect(source).toContain('function activateVisibleElement(el) {');
  });

  it('uses explicit CookieScript controls for custom mode instead of the generic acceptAction shortcut', () => {
    expect(source).toContain('return handleCookieScriptCustom(prefs);');
    expect(source).toContain("'cookiescript_category_functionality'");
    expect(source).toContain("'cookiescript_category_performance'");
    expect(source).toContain("'cookiescript_category_targeting'");
    expect(source).toContain("'cookiescript_category_unclassified'");
    expect(source).toContain("'cmp_api:CookieScript:custom'");
    expect(source).toContain('setCookieScriptToggleStateById');
    expect(source).toContain('setCookieScriptSelectStateById');
    expect(source).toContain('clickCookieScriptButtonByText');
    expect(source).toContain("'#cookiescript_manage_wrap'");
    expect(source).not.toContain("instance.acceptAction(categories);");
  });

  it('uses Cookiebot custom category consent and hides the dialog after verification', () => {
    expect(source).toContain('const desiredState = buildCookiebotDesiredState(prefs);');
    expect(source).toContain('waitForCookiebotConsentState(desiredState, 2500)');
    expect(source).toContain('w.Cookiebot.submitCustomConsent(');
    expect(source).toContain('w.Cookiebot.withdraw()');
    expect(source).toContain('w.Cookiebot.hide?.();');
    expect(source).toContain("'cmp_api:Cookiebot:custom'");
  });

  it('treats the Truendo cookie as the primary consent source and returns success after dispatch', () => {
    expect(source).toContain("document.cookie.split('; ').find((entry) => entry.startsWith('truendo_cmp='))");
    expect(source).toContain('const verified = await waitForTruendoConsentState(w, desiredState, 4000);');
    expect(source).toContain("method: prefs.globalPreference === 'custom'");
    expect(source).toContain('return true;');
  });
});

describe('cmp-api-handler.js — Fides support (live-verified 2026-08-09)', () => {
  const source = readSource('content/cmp-api-handler.js');

  it('calls the real, verified window.Fides.updateConsent API rather than clicking DOM buttons', () => {
    // nytimes.com and wired.com both drifted from Sourcepoint to Fides with no handler
    // in this codebase at all. Fides' own banner buttons call this same method
    // internally — confirmed live via Fides.updateConsent.toString() that the parameter
    // is `consent`, not the initially-guessed `noticeConsent` (which threw "Either
    // consent object or fidesString must be provided").
    expect(source).toContain('Fides: async (w, prefs) => {');
    expect(source).toContain('if (!fides?.initialized) return false;');
    expect(source).toContain('fides.updateConsent({ consent: desired });');
    expect(source).toContain('const verified = await waitForFidesConsentState(desired, 2000);');
    expect(source).toContain("method: prefs.globalPreference === 'custom' ? 'cmp_api:Fides:custom' : 'cmp_api:Fides'");
  });

  it('is attempted even when no banner is visible, since Fides frequently exposes actionable consent state via the API alone', () => {
    // Confirmed live on wired.com: Fides.initialized === true with zero visible Fides
    // DOM elements. Without this, shouldAttemptHandler()'s default visibility gate
    // would never even call the handler.
    expect(source).toContain("if (name === 'Fides' && window.Fides?.initialized) return true;");
  });

  it('classifies notices by keyword, not a hardcoded per-site notice_key list, since naming is not a stable Fides convention', () => {
    // Confirmed live: nytimes.com uses one combined "targeted_advertising_gpp_us_national"
    // notice; wired.com uses six differently-named notices for the same underlying
    // concepts (social_media, essential, sales_sharing_targeted_advertising, analytics,
    // functional, audience_measurement).
    expect(source).toContain('function classifyFidesNotice(notice) {');
    expect(source).toContain('if (FIDES_ESSENTIAL_RE.test(text)) return null;');
    expect(source).toContain('if (FIDES_ADVERTISING_RE.test(text)) return \'advertising\';');
    expect(source).toContain('if (FIDES_ANALYTICS_RE.test(text)) return \'analytics\';');
    expect(source).toContain('if (FIDES_FUNCTIONAL_RE.test(text)) return \'functional\';');
    expect(source).toContain("return 'uncategorized';");
  });

  it('never touches notice_only entries (pure disclosures) or essential/necessary notices', () => {
    // Confirmed live: a default US session on wired.com serves six notices that are ALL
    // consent_mechanism "notice_only" — nothing to opt in/out of, only a disclosure.
    expect(source).toContain("if (!n?.notice_key || n.consent_mechanism === 'notice_only') return false;");
    expect(source).toContain('const FIDES_ESSENTIAL_RE = /essential|necessary|strictly required/i;');
  });

  it('honors the accept_all + ccpaDoNotSell hybrid for CCPA/sale-style notices (live-verified against real Fides.consent)', () => {
    // Same shape as the Guardian accept_all + ccpaDoNotSell fix elsewhere in this file:
    // an advertising/sale-style notice must stay opted out even when everything else is
    // accepted. Live-verified via the real extension on nytimes.com: accept_all with
    // ccpaDoNotSell=true still produced Fides.consent.targeted_advertising_gpp_us_national
    // === false, while plain accept_all (ccpaDoNotSell=false) produced true.
    expect(source).toContain("case 'advertising': return Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;");
  });

  it('does not report or change anything when the desired state already matches, avoiding false repeat reports', () => {
    expect(source).toContain('const changed = actionable.some((n) => Boolean(current[n.notice_key]) !== desired[n.notice_key]);');
    expect(source).toContain('if (!changed) return false;');
  });

  it('routes TCF (GDPR/EU) experiences through real button clicks instead of the notice-only API (live-verified fix, 2026-08-09)', () => {
    // User-reported bug: the notice-level updateConsent() call above correctly
    // sets Fides.consent/tcf_purpose_consents/the fides_string cookie (confirmed
    // via network + cookie inspection), but never drove the actual banner's
    // visibility — a real DE VPN session on both nytimes.com and wired.com
    // showed the banner still fully on screen after this handler reported
    // success. Root cause: TCF-enabled experiences render a real banner
    // (#fides-banner-container) plus a separate modal (#fides-modal), and only
    // Fides' own banner click handlers resolve banner visibility — the notice
    // API is a completely separate concern.
    // TCF banners always click; a non-TCF banner only clicks for plain reject/accept (lush.com, 2026-12-14).
    expect(source).toContain('if (hasFidesTcfBanner() && (isFidesTcfSite() || !wantsExactNotices)) {');
    expect(source).toContain('return await handleFidesTcfBanner(prefs);');
    expect(source).toContain("function hasFidesTcfBanner() {");
    expect(source).toContain("return !!document.querySelector('#fides-banner-container, #fides-modal');");
  });

  it('checks real on-screen position for the Fides banner, not just box size, since Fides hides it via an off-screen transform', () => {
    // Confirmed live: Fides slides its banner below the viewport as its close
    // animation (a CSS transform), not display:none or DOM removal —
    // getBoundingClientRect() still reports a full-size box (e.g. 1280x360)
    // positioned at top:900 in a 720px-tall viewport. The shared isVisible()
    // helper used by every other CMP handler in this file only checks box
    // size/display/visibility, not viewport position, so it would misreport
    // this as still visible — deliberately not changed, since that helper is
    // shared across every CMP handler in this file and changing it needs its
    // own full regression pass, not a Fides-scoped fix.
    expect(source).toContain('function isFidesElementOnScreen(el) {');
    expect(source).toContain('return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;');
  });

  it('escalates to the modal when the visible banner has no direct button, since this varies per Fides deployment', () => {
    // Confirmed live: nytimes.com's simple banner shows Reject All / Accept
    // All / Manage Preferences directly. wired.com's simple banner offers only
    // Accept All + "Your Privacy Choices" — the real Reject All only exists
    // inside the modal opened from there. Both are handled by one escalation
    // path rather than a per-site branch.
    expect(source).toContain('async function clickFidesBannerOrModalButton(wantsFullAccept) {');
    expect(source).toContain('if (tryClickFidesButton(bannerSelector)) return true;');
    expect(source).toContain('if (!tryClickFidesButton(FIDES_BANNER_MANAGE_PREFERENCES_SEL)) return false;');
    expect(source).toContain('if (!(await waitForFidesModalOpen(2000))) return false;');
    expect(source).toContain('return tryClickFidesButton(modalSelector);');
    expect(source).toContain('async function handleFidesTcfBanner(prefs) {');
    expect(source).toContain('if (!(await clickFidesBannerOrModalButton(wantsFullAccept))) return false;');
  });

  it('treats custom and the accept_all+ccpaDoNotSell hybrid as a full reject in TCF mode, honestly labeled, matching the spiegel.de precedent', () => {
    // Granular per-purpose toggling inside the Fides TCF modal isn't
    // implemented yet — same documented constraint as Sourcepoint's GDPR
    // privacy manager on spiegel.de (full reject is the safer default over a
    // granular selection that can't be verified as actually saved). Every
    // outcome live-verified via the real extension across 5 scenarios on both
    // nytimes.com and wired.com via a real DE VPN session: reject_all,
    // accept_all, accept_all+ccpaDoNotSell=true, and two custom variants all
    // produced a dismissed banner with the correct, honestly-labeled method.
    expect(source).toContain("function fidesTcfMethodFor(wantsFullAccept, prefs) {");
    expect(source).toContain("if (wantsFullAccept) return 'cmp_api:Fides:tcf_accept_all';");
    expect(source).toContain("if (prefs.globalPreference === 'custom') return 'cmp_api:Fides:tcf_custom_as_reject';");
    expect(source).toContain("return 'cmp_api:Fides:tcf_reject_all';");
  });

  it('proactively resyncs Fides TCF sites that show no banner on return visits, since Fides trusts an existing decision cookie and never re-prompts (live-verified fix)', () => {
    // Reproduced live: with Reject All already recorded, switching the
    // extension's own preference to Accept All and revisiting produced zero
    // visible banner and zero re-applied consent — identical in shape to the
    // known OneTrust "modal suppressed on return visit" gap
    // syncOneTrustConsent() already solves. Fides.showModal() can force the
    // modal open even here; confirmed live it correctly opens with the right
    // action button present, and clicking it correctly applies and closes.
    expect(source).toContain('function isFidesTcfSite() {');
    expect(source).toContain("return window.Fides?.options?.tcfEnabled === true;");
    expect(source).toContain('async function syncFidesTcfConsent(prefs) {');
    expect(source).toContain("if (typeof window.Fides?.showModal !== 'function') return false;");
    // Gated on a prior real decision existing, so this never races a genuine
    // first-time visitor's organic banner.
    expect(source).toContain('if (!window.Fides?.fides_string) return false;');
    // Gated on a per-hostname, per-preference-signature sessionStorage marker
    // so this forces the (visibly disruptive) modal open at most once per
    // browsing session for a matching preference, not on every page view.
    expect(source).toContain("const storageKey = `emc:fides:tcf:synced:${window.location.hostname}`;");
    expect(source).toContain('if (stored === signature) return false;');
    expect(source).toContain('window.Fides.showModal();');
  });

  it('waits for the real FidesUpdated completion event before trusting a click, not just visual banner dismissal (live-verified race condition fix)', () => {
    // Reproduced live: the banner/modal disappearing visually happens BEFORE
    // Fides finishes internally computing and persisting the full TCF
    // consent decision. Reopening "Your Privacy Choices" immediately after
    // Accept All dismissed showed only 2 of 29 toggles correctly checked;
    // waiting even ~300ms first showed all 29 correct. FidesUpdated fires
    // ~500-600ms after the click, consistently, well after visual dismissal
    // — confirmed live via a direct event listener test. The listener must
    // be attached before the click, not after, since the event can fire
    // faster than the time it takes to set one up post-click.
    expect(source).toContain('function waitForFidesUpdatedEvent(timeoutMs = 3000) {');
    expect(source).toContain("window.addEventListener('FidesUpdated', handler);");
    // Both callers attach the listener before clicking.
    expect(source).toContain('const updatedPromise = waitForFidesUpdatedEvent(3000);\n    if (!(await clickFidesBannerOrModalButton(wantsFullAccept))) return false;\n    await updatedPromise;');
    expect(source).toContain('const updatedPromise = waitForFidesUpdatedEvent(3000);\n    if (!clickFidesModalButton(wantsFullAccept)) return false;\n    await updatedPromise;');
  });

  it('waits for the banner/modal button to actually be on-screen before the first click attempt, not just present in the DOM (live-verified fix, ethyca.com, 2026-08-11)', () => {
    // Reproduced live via a debug log: our MutationObserver-driven retry fires the
    // instant the banner container is inserted into the DOM, but the banner then
    // slides into view via its own opening animation (mirroring the already-known
    // closing slide-out) — isFidesElementOnScreen() correctly reported "not on
    // screen yet" at that first instant, and since nothing else reliably
    // re-triggers a retry once a pure CSS/attribute change finishes (the
    // MutationObserver here only watches childList/subtree), a banner caught
    // mid-animation on the first attempt could be left completely unhandled.
    expect(source).toContain('async function waitForFidesElementOnScreen(selector, timeoutMs = 1500) {');
    expect(source).toContain('await waitForFidesElementOnScreen(bannerSelector, 1500);\n    if (tryClickFidesButton(bannerSelector)) return true;');
  });

  it('runs a dedicated, generic Fides watch that keeps retrying well past the shared 15s/10s generic retry cutoffs (live-verified fix, ethyca.com, 2026-08-11)', () => {
    // Confirmed live via repeated VPN runs: ethyca.com's Fides banner consistently
    // appeared 15-20+ seconds after page load (Fides makes a real server
    // round-trip to decide the geo-specific experience before rendering
    // anything, visibly slower under VPN) — well past both the non-SPA
    // MutationObserver's 15000ms disconnect and the SPA scheduled-poll list's
    // 10000ms final checkpoint, so a banner this slow could go completely
    // unhandled with neither generic mechanism still watching. This is a
    // single, self-contained watch (started once, unconditionally, at
    // bootstrap) so it does not depend on window.Fides already existing by the
    // time any of the other paths' fixed checkpoints run.
    expect(source).toContain('const FIDES_WATCH_WINDOW_MS = 35000;');
    expect(source).toContain('function startFidesWatch() {');
    expect(source).toContain("if (!_prefs || typeof window.Fides === 'undefined') return;");
    expect(source).toContain('startFidesWatch();');
  });

  it('declares the Fides watch timer near the top-level state block, not inline next to startFidesWatch(), to avoid a temporal-dead-zone crash', () => {
    // Regression guard for a real bug caught during live verification: an
    // earlier version declared `let _fidesWatchTimer` right next to
    // startFidesWatch() further down the file, but startFidesWatch() is called
    // from the early bootstrap code — before that `let` would be reachable.
    // The resulting "Cannot access '_fidesWatchTimer' before initialization"
    // TDZ error was an uncaught synchronous exception partway through this
    // IIFE's top-level execution, which silently aborted every statement after
    // it — including all the other retry-loop wiring — making it look like
    // Fides handling had stopped working entirely rather than throwing a
    // visible error. Confirmed live: reverting to the inline declaration
    // reproduced zero `__emc_handled__` events on ethyca.com even after 20+
    // seconds of observation with the banner genuinely on screen.
    expect(source).toContain('let _guardianRetryTimer = null;');
    const preambleMatch = source.match(/let _guardianRetryTimer = null;[\s\S]{0,900}/);
    expect(preambleMatch).toBeTruthy();
    expect(preambleMatch[0]).toContain('let _fidesWatchTimer = null;');
    expect(preambleMatch[0]).toContain('const FIDES_WATCH_WINDOW_MS = 35000;');
  });
});

describe('cmp-api-handler.js — Didomi custom-mode support (live-verified fix, 2026-08-10/11)', () => {
  const source = readSource('content/cmp-api-handler.js');

  it('no longer collapses custom mode into setUserDisagreeToAll() — the pre-existing generic bug behind the elpais.com report', () => {
    // Before this fix, the Didomi handler's `else` branch fired identically for
    // both reject_all and custom, so custom mode silently behaved like a full
    // reject regardless of the user's actual per-category choices (confirmed
    // live: Functional/Analytics on in the popup, but every purpose showed
    // "Disagree" on reopen on elpais.com). Not site-specific — this is the
    // shared Tier 2 handler that runs for every Didomi deployment.
    expect(source).toContain("if (prefs.globalPreference === 'accept_all') {\n        w.Didomi?.setUserAgreeToAll?.();");
    expect(source).toContain("if (prefs.globalPreference !== 'custom') {\n        w.Didomi?.setUserDisagreeToAll?.();");
    expect(source).toContain('return applyDidomiCustomConsent(w, prefs);');
  });

  it('applies real per-purpose granular consent via the documented, non-deprecated setUserConsentStatusForAll API', () => {
    // Confirmed live via fn.toString() introspection 2026-08-10 that
    // setUserConsentStatusForAll(enabled, disabled, vendorsEnabled, vendorsDisabled)
    // calls ConsentService.setUserConsentStatus directly (the current entry
    // point), unlike the 3-arg setUserConsentStatus which calls the
    // ...Deprecated variant.
    expect(source).toContain('function applyDidomiCustomConsent(w, prefs) {');
    expect(source).toContain("if (typeof didomi?.setUserConsentStatusForAll !== 'function' || typeof didomi?.getPurposes !== 'function') {");
    expect(source).toContain('didomi.setUserConsentStatusForAll(enabled, disabled, [], []);');
  });

  it('classifies Didomi purpose IDs generically by their standardized IAB/Didomi slugs, with a text-pattern fallback for deployer-custom IDs', () => {
    // Object.keys(Didomi.getPurposes()) confirmed live on elpais.com to return
    // Didomi's own standardized 'iab' namespace TCF purpose slugs plus its
    // standard 'cookies_analytics'/'cookies_marketing'/'cookies_social' vendor-
    // category IDs — all stable across Didomi deployments, not elpais.com-specific.
    expect(source).toContain('function classifyDidomiPurpose(purposeId) {');
    expect(source).toContain("'select_basic_ads', 'create_ads_profile', 'select_personalized_ads',");
    expect(source).toContain("'cookies_marketing', 'cookies_social',");
    expect(source).toContain("'measure_content_performance', 'market_research', 'improve_products', 'cookies_analytics',");
    expect(source).toContain("'cookies', 'create_content_profile', 'select_personalized_content', 'use_limited_data_to_select_content',");
  });

  it('classifies cookies_marketing/cookies_social as advertising by explicit ID, not by falling through to the uncategorized regex fallback', () => {
    // Regression guard for a bug caught during live verification: these two
    // standard Didomi vendor-category IDs don't match any of the FIDES-style
    // text-pattern fallback regexes (no "ad"/"analytic"/"functional" substring),
    // so without an explicit Set entry they silently fell through to the
    // 'uncategorized' bucket. That happened to produce the right disabled
    // result only because the test's uncategorized preference was 'reject' —
    // with uncategorized='accept' and advertising=false, they would have been
    // wrongly enabled. Confirmed live both ways on elpais.com 2026-08-11.
    expect(source).toContain('DIDOMI_ADVERTISING_PURPOSE_IDS = new Set([');
    const advertisingSetMatch = source.match(/DIDOMI_ADVERTISING_PURPOSE_IDS = new Set\(\[([\s\S]*?)\]\);/);
    expect(advertisingSetMatch).toBeTruthy();
    expect(advertisingSetMatch[1]).toContain('cookies_marketing');
    expect(advertisingSetMatch[1]).toContain('cookies_social');
  });

  it('explicitly hides the Didomi notice/preferences UI after applying custom consent, since the API call alone does not dismiss it', () => {
    // Confirmed live 2026-08-10: unlike setUserAgreeToAll()/setUserDisagreeToAll(),
    // setUserConsentStatusForAll() left #didomi-notice visible 8+ seconds with no
    // explicit hide — same class of gap already fixed for Fides this session
    // (consent applied correctly underneath, but the banner never actually left
    // the screen). Mirrors the existing `w.Cookiebot.hide?.()` pattern.
    expect(source).toContain('try { didomi.notice?.hide?.(); } catch (_) {}');
    expect(source).toContain('try { didomi.preferences?.hide?.(); } catch (_) {}');
  });

  it('watches for and removes the PRISA/Didomi leftover #acceptationCMPWall backdrop after every Didomi path, not just custom', () => {
    // Confirmed live via a real user screenshot on elpais.com 2026-08-11:
    // #acceptationCMPWall.cmp-overlay (PRISA's own CMP-integration wrapper
    // around Didomi, loaded from cmp.prisa.com — separate from Didomi's own
    // #didomi-popup/#didomi-notice) got stuck fullscreen and blocking
    // (pointer-events: auto, z-index: 5000, aria-hidden="false") after the
    // Didomi popup itself was already gone. It's normally transient (observed
    // self-clearing ~1s after Didomi resolves across several live runs), so a
    // single fire-and-forget hide isn't reliable — a bounded MutationObserver
    // watch (mirroring the existing OneTrust startOneTrustCleanupWatch()
    // pattern) is used instead. Wired into all three Didomi branches
    // (accept_all, reject_all, custom), not just the custom path this bug was
    // first noticed alongside.
    expect(source).toContain("const DIDOMI_WALL_SELECTOR = '#acceptationCMPWall.cmp-overlay';");
    expect(source).toContain('function startDidomiWallCleanupWatch() {');
    expect(source).toContain('function closeDidomiLeftoverWall() {');
    const didomiHandlerMatch = source.match(/Didomi: \(w, prefs\) => \{[\s\S]*?\n    \},/);
    expect(didomiHandlerMatch).toBeTruthy();
    expect((didomiHandlerMatch[0].match(/startDidomiWallCleanupWatch\(\)/g) || []).length).toBe(2);
    expect(source).toContain('startDidomiWallCleanupWatch();\n\n    return true;\n  }');
  });

  it('also clears the cmp-scroll-lock left behind by removing the wall directly instead of via its own close handler (live-verified fix, 2026-08-11)', () => {
    // User report: after the wall-removal fix above shipped, the wall itself was
    // confirmed gone but the page was still unscrollable, then confirmed via
    // live DOM inspection that <body> carries a 'cmp-scroll-lock' class. PRISA's
    // script locks scroll while the backdrop is shown and normally undoes it in
    // its own close handler — bypassing that handler by removing the div
    // directly skips the unlock too. 'scroll-lock' is also cleared as a generic
    // fallback for other PRISA properties, plus a direct inline-style branch.
    expect(source).toContain("el.classList?.remove('scroll-lock', 'cmp-scroll-lock');");
    expect(source).toContain("if (el.style?.overflow === 'hidden') el.style.overflow = '';");
  });
});

describe('dom-handler.js — BBC onetrust save guard', () => {
  const source = readSource('content/dom-handler.js');

  it('keeps BBC onetrust save fallback scoped to explicit OneTrust controls', () => {
    expect(source).toContain("EXPLICIT_ONETRUST_CONTROL_HOSTS = new Set([");
    expect(source).toContain("'www.bbc.com'");
    expect(source).toContain('oneTrustSaveSelectors');
    expect(source).toContain("if (!EXPLICIT_ONETRUST_CONTROL_HOSTS.has(host))");
  });

  it('routes DOM OneTrust CCPA privacy-center flows from structural selectors and group ids, but only CNBC reloads on save', () => {
    expect(source).toContain('const ONETRUST_OPEN_CONTROL_SELECTORS = [');
    expect(source).toContain("'#ot-do-not-sell'");
    expect(source).toContain("'a[onclick*=\"ToggleInfoDisplay\"]'");
    expect(source).toContain("'.df-privacy-compliance'");
    expect(source).toContain('const ONETRUST_CCPA_STRUCTURAL_SELECTORS = [');
    expect(source).toContain('const ONETRUST_CCPA_GROUP_ID_RE = /^[A-Z]+_BG$/;');
    expect(source).toContain('function isOneTrustPrivacyChoicesCcpaFlow() {');
    expect(source).toContain('function isOneTrustCcpaEntry(entry) {');
    expect(source).toContain("document.querySelector(ONETRUST_CCPA_STRUCTURAL_SELECTORS.join(', '))");
    expect(source).toContain('return hasVisibleSelector(ONETRUST_OPEN_CONTROL_SELECTORS);');
    expect(source).not.toContain('const ONETRUST_PRIVACY_CHOICES_ENTRY_TEXT_RE =');
    expect(source).toContain("ONETRUST_RELOAD_ON_SAVE_HOSTS = new Set([");
    expect(source).toContain("'www.cnbc.com'");
    expect(source).toContain("'www.thomsonreuters.com'");
    expect(source).toContain("'thomsonreuters.com'");
    expect(source).toContain("document.dispatchEvent(new CustomEvent('__emc_pre_handle__', {");
    expect(source).toContain('expectedGroups,');
    expect(source).toContain('method,');
  });

  it('keeps DOM custom OneTrust flows ahead of the generic CCPA shortcut', () => {
    expect(source).toContain("return prefs?.globalPreference !== 'custom' &&");
    const customIdx = source.indexOf("if (cmp.id === 'onetrust' && prefs.globalPreference === 'custom') {");
    const ccpaIdx = source.indexOf("if (cmp.id === 'onetrust' && shouldUseOneTrustPrivacyCenterOptOut(prefs)) {");
    expect(customIdx).toBeGreaterThan(-1);
    expect(ccpaIdx).toBeGreaterThan(customIdx);
  });

  it('lets the DOM fallback act on an already-open OneTrust settings modal', () => {
    expect(source).toContain('ONETRUST_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);');
    expect(source).toContain('const actionableSurfaceVisible = hasVisibleOneTrustActionableSurface();');
    expect(source).toContain('const privacyChoicesEntryVisible = hasVisibleOneTrustPrivacyChoicesEntry();');
    expect(source).toContain('if (!settingsVisible && !actionableSurfaceVisible && !privacyChoicesEntryVisible) {');
    expect(source).toContain('const ONETRUST_PREFERENCE_CENTER_SELECTORS = [');
    expect(source).toContain('const { opened, scrollPosition } = openOneTrustPreferenceCenter(host, { settingsVisible, allowContinue: true });');
    expect(source).toContain("'a[onclick*=\"ToggleInfoDisplay\"]'");
    expect(source).toContain('ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000)');
  });

  it('treats Investis Cookie Manager as a first-class DOM custom-flow CMP', () => {
    expect(source).toContain("if (cmp.id === 'investiscookiemanager') {");
    expect(source).toContain('executeInvestisCookieManagerFlow');
    expect(source).toContain('INVESTIS_COOKIE_MANAGER_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain("'#cc-CookieSettingPreference'");
    expect(source).toContain("'#cc-cookieAgree'");
    expect(source).toContain("'app-item-functionalCookies'");
    expect(source).toContain("'app-item-performanceCookies'");
    expect(source).toContain("'app-item-marketingCookies'");
    expect(source).toContain('waitForInvestisCookieManagerConsentState');
    expect(source).toContain('cleanupInvestisCookieManagerArtifacts');
  });

  it('deduplicates DOM OneTrust category rows by id before applying custom mappings', () => {
    expect(source).toContain('const entries = new Map();');
    expect(source).toContain('const nextScore = next.text.length + (isOneTrustToggleInteractable(toggle) ? 1000 : 0);');
    expect(source).toContain('return Array.from(entries.values());');
  });

  it('excludes #onetrust-pc-btn-handler from the actionable-surface guard to avoid footer widget false positives', () => {
    const guardStart = source.indexOf('ONETRUST_ACTIONABLE_SURFACE_SELECTORS = [');
    const guardEnd = source.indexOf('];', guardStart);
    const guardBlock = source.slice(guardStart, guardEnd);
    // Must not appear as a live selector string (quoted value), only as a comment.
    expect(guardBlock).not.toMatch(/'#onetrust-pc-btn-handler'/);
    // The parent containers still gate the guard, so real banners are still caught.
    expect(guardBlock).toContain('#onetrust-banner-sdk');
    expect(guardBlock).toContain('#onetrust-consent-sdk');
  });

  it('lets the DOM fallback use CNBC Continue as the settings opener', () => {
    expect(source).toContain('clickOneTrustContinueToSettings');
    expect(source).toContain('/\\bcontinue\\b/i.test(text)');
  });

  it('lets the DOM fallback retry OneTrust preference-center opening through ToggleInfoDisplay when opener clicks do not surface controls', () => {
    expect(source).toContain('function invokeOneTrustToggleInfoDisplay() {');
    expect(source).toContain('window.OneTrust.ToggleInfoDisplay();');
    expect(source).toContain('function openOneTrustPreferenceCenter(host = location.hostname');
    expect(source).toContain('const scrollPosition = captureScrollPosition();');
    expect(source).toContain('function ensureOneTrustPreferenceCenterVisible(selectors, timeoutMs = 4000) {');
    expect(source).toContain('if (!invokeOneTrustToggleInfoDisplay()) return false;');
    expect(source).toContain('const clicked = clickOneTrustSaveButton(host);');
    expect(source).toContain('return completeOneTrustPreferenceCenterAction(cmp, prefs, host,');
  });

  it('uses CCPA-specific DOM method labels without forcing Thomson Reuters through DOM cleanup', () => {
    expect(source).toContain("return { method: `dom:${cmp.id}:ccpa`, cmpName: cmp.name }");
    const cleanupStart = source.indexOf('const ONETRUST_FORCE_CLEANUP_HOSTS = new Set([');
    const cleanupEnd = source.indexOf(']);', cleanupStart);
    const cleanupBlock = source.slice(cleanupStart, cleanupEnd);
    expect(cleanupBlock).not.toContain("'www.zoom.com'");
    expect(cleanupBlock).not.toContain("'www.thomsonreuters.com'");
    expect(cleanupBlock).not.toContain("'www.canadiantire.ca'");
    expect(source).toContain("const ZOOM_ONETRUST_HOSTS = new Set([");
    expect(source).toContain('cleanupZoomOneTrustArtifacts');
    expect(source).toContain("ONETRUST_AGGRESSIVE_CLEANUP_HOSTS = new Set([");
    expect(source).not.toContain("ONETRUST_AGGRESSIVE_CLEANUP_HOSTS = new Set(['www.thomsonreuters.com'");
    expect(source).toContain('scheduleHostOneTrustCleanup(host)');
  });

  it('closes Canadian Tire OneTrust panels without removing the reusable preference-center DOM', () => {
    expect(source).toContain("const ONETRUST_PRESERVE_DOM_CLOSE_HOSTS = new Set([");
    expect(source).toContain("'www.canadiantire.ca'");
    expect(source).toContain('closeOneTrustPreferenceCenterIfVisible');
    expect(source).toContain('await settleOneTrustAfterAction(host);');
  });

  it('treats DOM _BG privacy-choice groups as CCPA controls before label-based category mapping', () => {
    expect(source).toContain('// Privacy-choice `_BG` groups are semantic opt-out controls even when the');
    const ccpaIdx = source.indexOf('if (isOneTrustCcpaEntry(entry)) {');
    const targetingIdx = source.indexOf('switch (oneTrustCategoryKind(entry)) {');
    expect(ccpaIdx).toBeGreaterThan(-1);
    expect(targetingIdx).toBeGreaterThan(ccpaIdx);
  });

  it('tries to close any remaining DOM-visible OneTrust surface after consent is written', () => {
    expect(source).toContain('function closeVisibleOneTrustSurface() {');
    expect(source).toContain('function hideVisibleOneTrustSurfaces() {');
    expect(source).toContain("'#onetrust-close-btn-container button'");
    expect(source).toContain('.onetrust-close-btn-handler.ot-close-icon.banner-close-button');
    expect(source).toContain('while (Date.now() - closeStarted < 1500) {');
    expect(source).toContain("if (document.cookie.includes('OptanonConsent=')) {");
  });

  it('has a dedicated DOM privacy-center accept path for Thomson Reuters-style pages', () => {
    expect(source).toContain("ONETRUST_PRIVACY_CENTER_ACCEPT_HOSTS = new Set([");
    expect(source).toContain("if (cmp.id === 'onetrust' && prefs.globalPreference === 'accept_all' && shouldUseOneTrustPrivacyCenterAccept(prefs, host))");
    expect(source).toContain('executeOneTrustPrivacyCenterAccept');
    expect(source).toContain("return completeOneTrustPreferenceCenterAction(cmp, prefs, host, 'dom:onetrust', cmp.actions?.accept_all ?? [], scrollPosition);");
  });

  it('restores scroll and retries dismissal after DOM OneTrust preference-center saves', () => {
    expect(source).toContain('restoreScrollPosition(scrollPosition);');
    expect(source).toContain('async function waitForOneTrustDismissalAfterSettle(cmp, actions, host, timeoutMs = 4000) {');
    expect(source).toContain('await settleOneTrustAfterAction(host);');
    // Same retry-after-settle behaviour, just no longer an early `return` — success now
    // falls through so the choice can be recorded before reporting it (see
    // ensureOneTrustChoiceRecorded).
    expect(source).toContain('if (!(await waitForDismissal(cmp, actions, 1500))) return false;');
    expect(source).toContain('ensureOneTrustChoiceRecorded();');
    expect(source).toContain('function captureScrollPosition() {');
    expect(source).toContain('function restoreScrollPosition(position) {');
    expect(source).toContain('schedulePreservedOneTrustStateSync(host, expectedGroups);');
    expect(source).toContain('scheduleOneTrustPostSaveSettle(host, scrollPosition, expectedGroups);');
    expect(source).toContain('function scheduleOneTrustPostSaveSettle(host = location.hostname, scrollPosition = null, expectedGroups = null) {');
    expect(source).toContain('function syncPreservedOneTrustPreferenceCenter(host = location.hostname, expectedGroups = null) {');
    expect(source).toContain('hideVisibleOneTrustSurfaces();');
  });

  it('includes Schwab in the DOM OneTrust privacy-choice accept allowlist', () => {
    expect(source).toContain("'www.schwab.com'");
    expect(source).toContain("'schwab.com'");
  });

  it('supports Shopify banner and preferences-dialog handling as a first-class DOM flow', () => {
    const shopifyForceBlock = source.slice(
      source.indexOf('function forceShopifyToggleState(toggle, checked) {'),
      source.indexOf('function scheduleZoomOneTrustCleanup()', source.indexOf('function forceShopifyToggleState(toggle, checked) {')),
    );
    expect(source).toContain('SHOPIFY_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('SHOPIFY_BANNER_ACCEPT_SELECTORS');
    expect(source).toContain('SHOPIFY_BANNER_DECLINE_SELECTORS');
    expect(source).toContain('SHOPIFY_BANNER_MANAGE_SELECTORS');
    expect(source).toContain('SHOPIFY_PREFS_ACCEPT_SELECTORS');
    expect(source).toContain('SHOPIFY_PREFS_DECLINE_SELECTORS');
    expect(source).toContain('SHOPIFY_PREFS_SAVE_SELECTORS');
    expect(source).toContain('SHOPIFY_PREFS_CLOSE_SELECTORS');
    expect(source).toContain("if (cmp.id === 'shopify') {");
    expect(source).toContain('executeShopifyFlow');
    expect(source).toContain("'#shopify-pc__banner__btn-manage-prefs'");
    expect(source).toContain("'#shopify-pc__prefs__header-save'");
    expect(source).toContain("'#shopify-pc__prefs__header-accept'");
    expect(source).toContain("'#shopify-pc__prefs__header-decline'");
    expect(source).toContain("'#shopify-pc__prefs__header-close'");
    expect(source).toContain("'#privacy-cookie-banner'");
    expect(source).toContain("'#privacy-preferences-modal'");
    expect(source).toContain("'#privacy-banner-manage-preferences-button'");
    expect(source).toContain("'#privacy-preferences-save-button'");
    expect(source).toContain("'shopify-pc__prefs__preferences-input'");
    expect(source).toContain("'shopify-pc__prefs__marketing-input'");
    expect(source).toContain("'shopify-pc__prefs__analytics-input'");
    expect(source).toContain("Boolean(prefs.functional) || prefs.uncategorized === 'accept'");
    expect(source).toContain('setShopifyGroupState(activePrefsRoot');
    expect(source).toContain('setShopifyGroupStateById');
    expect(source).toContain('findShopifyToggleByLabel');
    expect(source).toContain('shopifyToggleText');
    expect(source).toContain('forceShopifyToggleState');
    expect(source).toContain('findShopifyToggleInteractionTarget');
    expect(source).toContain('waitForShopifyToggleState');
    expect(source).toContain('clickFirstVisibleWithin');
    expect(source).toContain('firstVisibleElementWithin');
    expect(source).toContain('const appliedPreferences = await setShopifyGroupState(activePrefsRoot,');
    expect(source).toContain('const appliedMarketing = await setShopifyGroupState(activePrefsRoot,');
    expect(source).toContain('const appliedAnalytics = await setShopifyGroupState(activePrefsRoot,');
    expect(source).toContain('if (!appliedPreferences || !appliedMarketing || !appliedAnalytics) {');
    expect(shopifyForceBlock).not.toContain('findShopifyToggleLabel(toggle)');
    expect(shopifyForceBlock).not.toContain('if (label) dispatchSyntheticClick(label);');
    expect(source).toContain('clickShopifyButtonByText');
    expect(source).toContain("const bannerRoot = firstVisibleElement(['#shopify-pc__banner', '.shopify-pc__banner__dialog', '#privacy-cookie-banner']);");
    expect(source).toContain("const prefsRoot = firstVisibleElement(['#shopify-pc__prefs__dialog', '.shopify-pc__prefs__dialog', '#privacy-preferences-modal']);");
    expect(source).toContain('clickShopifyButtonByText(/accept(?: all)?/i, bannerRoot ?? prefsRoot)');
    expect(source).toContain('clickShopifyButtonByText(/(?:decline|reject)(?: all)?/i, bannerRoot ?? prefsRoot)');
    expect(source).toContain("'#privacy-preferences-modal',");
    expect(source).toContain('/save (?:my )?choices/i');
    expect(source).toContain('/(?:decline|reject) all/i');
    expect(source).toContain('waitForShopifyDismissal');
    expect(source).toContain('shopifyDismissSelectors');
    expect(source).toContain('SHOPIFY_STABLE_HIDDEN_MS = 1500');
    expect(source).toContain('SHOPIFY_DISMISS_TIMEOUT_MS = 7000');
    expect(source).toContain("cmp.id === 'shopify'");
    expect(source).toContain('findVisibleElementById(id, root = document)');
    expect(source).toContain('firstVisibleElement');
  });

  it('has a first-class CookieScript custom DOM flow with category-level controls', () => {
    expect(source).toContain("if (cmp.id === 'cookiescript' && prefs.globalPreference === 'custom') {");
    expect(source).toContain('executeCookieScriptCustomFlow');
    expect(source).toContain('COOKIESCRIPT_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('COOKIESCRIPT_SAVE_SELECTORS');
    expect(source).toContain('cookieScriptPreferenceSelectors');
    expect(source).toContain('cookieScriptDismissSelectors');
    expect(source).toContain('clickCookieScriptButtonByText');
    expect(source).toContain('setCookieScriptToggleStateById');
    expect(source).toContain('setCookieScriptSelectStateById');
    expect(source).toContain("'cookiescript_category_functionality'");
    expect(source).toContain("'cookiescript_category_performance'");
    expect(source).toContain("'cookiescript_category_targeting'");
    expect(source).toContain("'cookiescript_category_unclassified'");
    expect(source).toContain('Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false');
  });

  it('includes generic WordPress, WooCommerce, Magento, and BigCommerce storefront consent flows', () => {
    expect(source).toContain("if (cmp.id === 'wordpressgdpr') {");
    expect(source).toContain('executeWordPressGdprFlow');
    expect(source).toContain('WORDPRESSGDPR_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('setWordPressGdprCategoryState');
    expect(source).toContain('findWordPressGdprCategoryToggle');
    expect(source).toContain("'.wpgdprc-consent-bar'");
    expect(source).toContain("'.wpgdprc-consent-bar__settings'");
    expect(source).toContain("'.wpgdprc-consent-bar__button'");
    expect(source).toContain("'.woocommerce-store-notice'");
    expect(source).toContain("'.woocommerce-store-notice__dismiss-link'");
    expect(source).toContain("if (cmp.id === 'bigcommercecatalyst') {");
    expect(source).toContain('executeBigCommerceCatalystFlow');
    expect(source).toContain('BIGCOMMERCE_CATALYST_PLATFORM_SELECTOR');
    expect(source).toContain("meta[name=\"platform\"][content=\"bigcommerce.catalyst\"]");
    expect(source).toContain('persistBigCommerceCatalystConsent');
    expect(source).toContain('buildBigCommerceCatalystConsentPayload');
    expect(source).toContain("fetch('/api/storefront/consent'");
    expect(source).toContain("if (cmp.id === 'magentocookie') {");
    expect(source).toContain('executeMagentoCookieFlow');
    expect(source).toContain('MAGENTO_COOKIE_ACTIONABLE_SURFACE_SELECTORS');
    expect(source).toContain('MAGENTO_COOKIE_ACCEPT_SELECTORS');
    expect(source).toContain('MAGENTO_COOKIE_REJECT_SELECTORS');
    expect(source).toContain("'.message.global.cookie'");
    expect(source).toContain("'.cookie.message'");
  });
});

describe('frame handlers — temporary skip guards', () => {
  const spSource = readSource('content/sp-frame-handler.js');
  const cmSource = readSource('content/cm-frame-handler.js');
  const appConsentSource = readSource('content/appconsent-frame-handler.js');
  const heuristicSource = readSource('content/heuristic.js');
  const bbcPrefsSource = readSource('content/bbc-preferences.js');
  const bbcHookSource = readSource('content/bbc-sourcepoint-hook.js');

  it('sourcepoint frame handler skips BBC and LA Times', () => {
    expect(spSource).toContain("TEMPORARILY_UNSUPPORTED_TOP_SITES = new Set(['www.bbc.com', 'latimes.com', 'www.latimes.com', 'membership.latimes.com'])");
    expect(spSource).toContain('TEMPORARILY_UNSUPPORTED_TOP_SITES.has(site)');
  });

  it('sourcepoint USNat privacy-manager flow follows the standalone CCPA choice even when cookies are accepted', () => {
    expect(spSource).toContain('function isSourcepointHost');
    expect(spSource).toContain('sourcepointcmp\\.');
    expect(spSource).toContain('if (isPrivacyManagerFrame()) {');
    expect(spSource).toContain('if (isUSNat) {');
    expect(spSource).toContain('await applySourcepointUsNatPrivacyChoice(wantsUsNatOptOut, site, settings.globalPreference)');
    expect(spSource).toContain('const wantsUsNatOptOut = effectiveUsNatOptOut(settings);');
    expect(spSource).toContain('sourcepointUsNatSwitchTargetSelectors');
    expect(spSource).toContain("button.pm-toggle span.on");
    expect(spSource).toContain("button.pm-toggle span.off");
    expect(spSource).toContain('if (!signalsPresent && !isFTShell && !isSourcepointHost(window.location.hostname)) return;');
  });

  it('generic Sourcepoint privacy-manager reject path clicks Reject All before Save and Close', () => {
    expect(spSource).toContain('async function rejectFromPrivacyManager()');
    expect(spSource).toContain("'.sp_choice_type_REJECT_ALL'");
    expect(spSource).toContain("'.sp_choice_type_13'");
    expect(spSource).toContain("'button[data-sp-action=\"REJECT_ALL\"]'");
    expect(spSource).toContain("'text:reject all'");
    expect(spSource).toContain("'text:decline all'");
    expect(spSource).toContain("'text:refuse all'");
    expect(spSource).toContain("'button[title*=\"Do Not Accept\" i]'");
    expect(spSource).toContain("'button[aria-label*=\"Do Not Accept\" i]'");
    expect(spSource).toContain("'text:no, i do not accept'");
    expect(spSource).toContain("'text:i do not accept'");
    expect(spSource).toContain("'text:reject'");
    expect(spSource).toContain("const saveButton = document.querySelector('.sp_choice_type_SAVE_AND_EXIT');");
  });

  it('keeps Sourcepoint class .sp_choice_type_13 out of the generic GDPR accept list', () => {
    expect(spSource).toContain("const GDPR_ACCEPT = [");
    expect(spSource).toContain("'.sp_choice_type_11'");
    const acceptBlock = spSource.slice(
      spSource.indexOf('const GDPR_ACCEPT = ['),
      spSource.indexOf('];', spSource.indexOf('const GDPR_ACCEPT = [')) + 2,
    );
    expect(acceptBlock).not.toContain("'.sp_choice_type_13'");
  });

  it('prefers Sourcepoint structural selectors first for generic accept and manage flows', () => {
    const gdprAcceptBlock = spSource.slice(
      spSource.indexOf('const GDPR_ACCEPT = ['),
      spSource.indexOf('];', spSource.indexOf('const GDPR_ACCEPT = [')) + 2,
    );
    expect(gdprAcceptBlock.indexOf("'.sp_choice_type_11'")).toBeLessThan(
      gdprAcceptBlock.indexOf("'button[data-sp-action=\"ACCEPT_ALL\"]'"),
    );

    const ftNoticeAcceptBlock = spSource.slice(
      spSource.indexOf('const FT_NOTICE_ACCEPT = ['),
      spSource.indexOf('];', spSource.indexOf('const FT_NOTICE_ACCEPT = [')) + 2,
    );
    expect(ftNoticeAcceptBlock.indexOf("'.sp_choice_type_11'")).toBeLessThan(
      ftNoticeAcceptBlock.indexOf("'button[title=\"Accept\"]'"),
    );

    const ftNoticeManageBlock = spSource.slice(
      spSource.indexOf('const FT_NOTICE_MANAGE = ['),
      spSource.indexOf('];', spSource.indexOf('const FT_NOTICE_MANAGE = [')) + 2,
    );
    expect(ftNoticeManageBlock.indexOf("'.sp_choice_type_12'")).toBeLessThan(
      ftNoticeManageBlock.indexOf("'button[title*=\"Manage Cookies\" i]'"),
    );
  });

  it('Bloomberg immediate-dismiss GDPR flow pre-reports before the Sourcepoint frame tears down', () => {
    expect(spSource).toContain("const bloombergImmediateDismissSelectors = [");
    expect(spSource).toContain("site === 'www.bloomberg.com'");
    expect(spSource).toContain("hasVisibleSelector(bloombergImmediateDismissSelectors)");
    expect(spSource).toContain("void report(site, `sourcepoint:${framework}:frame`, settings.globalPreference);");
  });

  it('Bloomberg immediate accept flow reports even when the Sourcepoint frame dismisses immediately', () => {
    expect(spSource).toContain("const bloombergImmediateAcceptSelectors = [");
    expect(spSource).toContain("'.sp_choice_type_11'");
    expect(spSource).toContain("'text:yes, i accept'");
    expect(spSource).toContain('shouldReportBloombergImmediateAccept');
    expect(spSource).toContain('shouldReportDeferredBloombergImmediateAccept');
  });

  it('generic Sourcepoint still routes custom GDPR flows through the non-accept branch', () => {
    expect(spSource).toContain("const accept = settings.globalPreference === 'accept_all';");
    expect(spSource).toContain("selectors = accept ? GDPR_ACCEPT : GDPR_REJECT;");
    expect(spSource).toContain("if (!accept && openPrivacyManager()) return;");
  });

  it('consentmanager frame handler skips BBC and LA Times', () => {
    expect(cmSource).toContain('CM_FRAME_EXCLUDED_SITES');
    expect(cmSource).toContain("'www.bbc.com'");
    expect(cmSource).toContain("'latimes.com'");
    expect(cmSource).toContain("'www.latimes.com'");
    expect(cmSource).toContain("'membership.latimes.com'");
    expect(cmSource).toContain("'www.forbes.com'");
    expect(cmSource).toContain("'www.bloomberg.com'");
    expect(cmSource).toContain("'www.nbcnews.com'");
    expect(cmSource).toContain("'www.zoom.com'");
    expect(cmSource).toContain('CM_FRAME_EXCLUDED_SITES.has(topSite)');
    expect(cmSource).toContain('returnFromDWPrivacyPage');
  });

  it('consentmanager frame handler requires strong CM signals before acting on non-CM pages', () => {
    expect(cmSource).toContain('CM_STRONG_SELECTORS');
    expect(cmSource).toContain('hasStrongConsentManagerSignals');
    expect(cmSource).toContain('window.cmpmngr?.eventwrapper');
    expect(cmSource).toContain('return /consentmanager\\.net|consensu\\.org/.test(host) ||');
    expect(cmSource).not.toContain("REJECT_SELS.concat(ACCEPT_SELS, SETTINGS_SELS, SAVE_SELS).some");
    expect(cmSource).not.toContain("/only necessary|necessary cookies|cmpbox|consentmanager/i");
  });

  it('consentmanager frame handler gives custom mode its own settings-save path', () => {
    const mainSource = readSource('content/main.js');
    expect(cmSource).toContain("const custom = prefs.globalPreference === 'custom';");
    expect(cmSource).toContain('if (custom) {');
    expect(cmSource).toContain('await configureCustomChoices(prefs)');
    expect(cmSource).toContain("report('consentmanager:frame:custom-settings'");
    expect(cmSource).toContain('async function configureCustomChoices(prefs)');
    expect(cmSource).toContain('async function applyCustomPurposeChoices(prefs)');
    expect(cmSource).toContain("if (!custom && tryClick(sels) && await waitForDismissal())");
    expect(cmSource).toContain('if (!accept && !custom) {');
    expect(cmSource).toContain('if (await configureNecessaryOnly())');
    expect(cmSource).not.toContain("if (await openDWSettingsDetour()) {\n        report('consentmanager:frame:custom-settings'");
    expect(cmSource).toContain('setCurrentPurposeToggles(true, { allowNecessary: true });');
    expect(mainSource).toContain('async function applyDWAcceptAllRows()');
    expect(mainSource).toContain('await applyDWAcceptAllRows();');
    expect(mainSource).toContain("'text:save selection'");
  });

  it('manual footer privacy/settings opens suppress automatic CMP actions and counts', () => {
    const mainSource = readSource('content/main.js');
    expect(mainSource).toContain("const MANUAL_CONSENT_OPEN_KEY = '__emc_manual_consent_open__';");
    expect(mainSource).toContain('installManualConsentOpenGuard();');
    expect(mainSource).toContain('event.isTrusted');
    expect(mainSource).toContain('isManualConsentOpenTarget(target)');
    expect(mainSource).toContain('await isManualConsentOpenSuppressed()');
    // reportAction() carries a Usercentrics-only exemption (it must not discard a
    // completed Usercentrics outcome reported after the user made a choice), so
    // the suppression check here is conditional rather than an unconditional guard.
    expect(mainSource).toContain("if (!isUsercentricsActionMethod(method) && await isManualConsentOpenSuppressed()) {\n    return { ok: true, manualOpenSuppressed: true };\n  }");
    expect(mainSource).toContain('async function flushPendingPreHandleAction(signature) {\n  if (await isManualConsentOpenSuppressed()) return false;');
    expect(mainSource.indexOf('if (!force && await isManualConsentOpenSuppressed())')).toBeLessThan(mainSource.indexOf('scheduleShopifyWatch(prefs);'));
    expect(spSource).toContain('if (await isManualConsentOpenSuppressed(site)) return;');
    expect(cmSource).toContain('if (await isManualConsentOpenSuppressed(topSite)) return;');
    expect(appConsentSource).toContain('if (await isManualConsentOpenSuppressed(referrerHost())) return null;');
    expect(cmSource).toContain('if (!suppressed) chrome.runtime.sendMessage');
  });

  it('clears the manual-consent-open marker immediately on a reload, instead of waiting out the full suppression window (live-verified fix, 2026-08-10)', () => {
    // User-reported: repeated reload-and-retest during debugging kept
    // getting blocked, because MANUAL_CONSENT_SUPPRESS_MS (120000ms) is a
    // blind timer with no check on whether the manually-opened panel is
    // still actually open. A reload destroys whatever panel was open along
    // with the rest of the old document, so there's no reason to keep
    // suppressing for the rest of the window — but the old logic couldn't
    // tell "still on the same page, panel might genuinely still be open"
    // apart from "reloaded since, panel is definitely gone" without this.
    //
    // CURRENT_PAGE_LOAD_ID is a fresh random value generated once per
    // content-script injection (i.e. once per navigation/reload). Live-
    // verified: seeding a FRESH (0ms old) marker with a foreign pageLoadId —
    // simulating "set by a page instance before this one" — was correctly
    // cleared and did not suppress automation, despite being well within the
    // old 120s window.
    const mainSource = readSource('content/main.js');
    expect(mainSource).toContain('const CURRENT_PAGE_LOAD_ID = `${Date.now()}:${Math.random().toString(36).slice(2)}`;');
    expect(mainSource).toContain('pageLoadId: CURRENT_PAGE_LOAD_ID,');
    expect(mainSource).toContain('const markerPredatesThisPageLoad = payload.pageLoadId && payload.pageLoadId !== CURRENT_PAGE_LOAD_ID;');
    expect(mainSource).toContain('if (markerPredatesThisPageLoad || Date.now() - payload.timestamp >= MANUAL_CONSENT_SUPPRESS_MS) {');
    // Proactive self-cleanup so the stored marker doesn't visibly linger in
    // storage inspection long after it has stopped actually suppressing
    // anything, even if nothing happens to re-check it on an idle page.
    expect(mainSource).toContain('setTimeout(async () => {');
    expect(mainSource).toContain('if (current?.[MANUAL_CONSENT_OPEN_KEY]?.pageLoadId === CURRENT_PAGE_LOAD_ID) {');
    expect(mainSource).toContain('}, MANUAL_CONSENT_SUPPRESS_MS + 500);');
  });

  it('heuristic fallback skips BBC and LA Times', () => {
    expect(heuristicSource).toContain("'www.bbc.com'");
    expect(heuristicSource).toContain("'latimes.com'");
    expect(heuristicSource).toContain("'www.latimes.com'");
    expect(heuristicSource).toContain("'membership.latimes.com'");
  });

  it('heuristic fallback is disabled for custom preference mode', () => {
    const mainSource = readSource('content/main.js');
    expect(heuristicSource).toContain("if (prefs?.globalPreference === 'custom') return true;");
    expect(mainSource).toContain("if (prefs.globalPreference !== 'custom') {");
    expect(mainSource).toContain('const heuristicResult = runHeuristic(prefs);');
  });

  it('bbc document-start preference seeding writes first-party cookies and clears US privacy state when needed', () => {
    expect(bbcPrefsSource).toContain("const BBC_HOST = 'www.bbc.com'");
    expect(bbcPrefsSource).toContain("setCookie('ckns_policy', '111')");
    expect(bbcPrefsSource).toContain("setCookie('ckns_explicit'");
    expect(bbcPrefsSource).toContain('clearBbcUsPrivacyState');
    expect(bbcPrefsSource).toContain("__emc_bbc_prefs__");
    expect(bbcPrefsSource).toContain('stateChanged: !hadOptOutState');
    expect(bbcPrefsSource).toContain('stateChanged: hadOptOutState');
    expect(bbcPrefsSource).toContain("method: 'site_specific:bbc:ccpa_cleared'");
    expect(bbcPrefsSource).not.toContain("__emc_force_run__");
    expect(bbcPrefsSource).not.toContain('window.location.reload()');
  });

  it('bbc sourcepoint hook uses the usnat API instead of clicks', () => {
    expect(bbcHookSource).toContain("window.location.hostname !== 'www.bbc.com'");
    expect(bbcHookSource).toContain('__emc_bbc_prefs__');
    expect(bbcHookSource).toContain('postRejectAll');
    expect(bbcHookSource).toContain('onConsentReady');
    expect(bbcHookSource).toContain('shouldCelebrateChange');
  });
});

describe('latimes-privacy.js — shared CCPA signal handling', () => {
  const source = readSource('content/latimes-privacy.js');

  it('targets the main LA Times sites and membership subdomain', () => {
    expect(source).toContain("new Set(['latimes.com', 'www.latimes.com', 'membership.latimes.com'])");
  });

  it('uses the membership privacy API and c_rdp cookie instead of switch clicks', () => {
    expect(source).toContain("const LAT_COOKIE_NAME = 'c_rdp'");
    expect(source).toContain("const LAT_PRIVACY_PATH = '/v1/@me/account/privacy-settings'");
    expect(source).toContain("'user-privacy-settings'");
    expect(source).toContain('rdp: enabled');
    expect(source).toContain('https://membership.latimes.com');
  });

  it('writes and clears the shared latimes.com cookie and only reports on real changes', () => {
    expect(source).toContain("const LAT_COOKIE_DOMAIN = '.latimes.com'");
    expect(source).toContain("site_specific:latimes:ccpa_opt_out");
    expect(source).toContain("site_specific:latimes:ccpa_accept");
    expect(source).toContain("site_specific:latimes:ccpa_cookie_opt_out");
    expect(source).toContain("site_specific:latimes:ccpa_cookie_accept");
    expect(source).toContain('if (beforeCookie === \'1\') return false;');
    expect(source).toContain('if (beforeCookie == null) return false;');
    expect(source).not.toContain('LAT_COOKIE_HOSTS');
    expect(source).not.toContain("__emc_force_run__");
  });
});

describe('latimes-interstitial.js — dedicated modal handler', () => {
  const source = readSource('content/latimes-interstitial.js');

  it('targets both latimes.com hostnames', () => {
    expect(source).toContain("new Set(['latimes.com', 'www.latimes.com'])");
  });

  it('targets the metering modal shadow DOM and accept-tos button', () => {
    expect(source).toContain('modality-custom-element[name="metering-modal"]');
    expect(source).toContain('.modality-content');
    expect(source).toContain('data-tos-handler="accept-tos"');
    expect(source).toContain('legal terms and privacy');
    expect(source).toContain('continue');
  });

  it('keeps retrying until the interstitial actually disappears', () => {
    expect(source).toContain('waitForDismissal(4000)');
    expect(source).toContain('if (!findVisibleInterstitial()) return true;');
  });

  it('reports a handled action only after the legal interstitial actually dismisses', () => {
    expect(source).not.toContain("method: 'site_specific:latimes:accept_legal'");
    expect(source).not.toContain("type: 'ACTION_FIRED'");
  });
});

describe('popup.js — active tab reload after preference changes', () => {
  const source = readSource('popup/popup.js');

  it('reloads the active tab instead of injecting a force-run event', () => {
    expect(source).toContain('async function reloadActiveTab()');
    expect(source).toContain('chrome.tabs.reload');
    expect(source).not.toContain('chrome.scripting.executeScript');
    expect(source).not.toContain("__emc_force_run__");
  });
});

describe('service-worker.js — guardian frame click bridge', () => {
  const source = readSource('background/service-worker.js');

  it('handles EMC_EXECUTE_FRAME_CLICK messages', () => {
    expect(source).toContain("message.type === 'EMC_EXECUTE_FRAME_CLICK'");
    expect(source).toContain('executeFrameClick(sender, message.selectors ?? [])');
    expect(source).toContain("message.type === 'EMC_EXECUTE_GUARDIAN_TOP_ACTION'");
    expect(source).toContain('executeGuardianTopAction(sender, message.action)');
  });

  it('executes iframe clicks in MAIN world via chrome.scripting', () => {
    expect(source).toContain("world: 'MAIN'");
    expect(source).toContain("frameIds: [frameId]");
    expect(source).toContain("el.click?.()");
  });

  it('dedupes early reload-safe action reports by action token', () => {
    expect(source).toContain('actionToken');
    expect(source).toContain("checkDuplicateAction(`action-token:${actionToken}`)");
  });
});

// ── sp-frame-handler.js — behavioral test via VM ─────────────────────────────
//
// We evaluate the IIFE in a mocked environment and verify that the guardian
// top-frame guard prevents any click when window.location.hostname is
// 'www.theguardian.com'.

describe('sp-frame-handler.js — guardian top-frame: no click in VM', () => {
  it('does not call dispatchSyntheticClick when hostname is www.theguardian.com (top-frame guard)', async () => {
    const source = readSource('content/sp-frame-handler.js');

    // Build a minimal DOM-like environment for the IIFE
    const doc = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
      body: { textContent: 'some page', innerText: '', dataset: {} },
      documentElement: { dataset: {} },
      addEventListener: vi.fn(),
      referrer: '',
    };

    const sandbox = {
      window: {
        location: {
          hostname: 'www.theguardian.com',
          href: 'https://www.theguardian.com/film/2024/article',
          pathname: '/film/2024/article',
          ancestorOrigins: [],
        },
        top: null,            // will set below
        sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
        addEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        PointerEvent: undefined,
        MouseEvent: vi.fn(),
      },
      document: doc,
      chrome: {
        storage: { sync: { get: vi.fn(async () => ({ globalPreference: 'reject_all', onboardingComplete: true, categoryPreferences: { functional: true, analytics: false, advertising: false, uncategorized: 'reject' } })) }, local: { get: vi.fn(async () => ({ siteOverrides: {} })) } },
        runtime: { sendMessage: vi.fn(async () => ({})) },
      },
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    };
    sandbox.window.top = sandbox.window;

    const context = vm.createContext(sandbox);
    // Run the IIFE — it should return early without clicking
    vm.runInContext(source, context);
    // Give any async work a tick to settle
    await new Promise((r) => setTimeout(r, 50));

    // chrome.storage.sync.get should NOT have been called (guard fires first)
    expect(sandbox.chrome.storage.sync.get).not.toHaveBeenCalled();
  });

  it('does not report ACTION_FIRED from the guardian iframe path before a successful dismiss', async () => {
    // Simulates the SP iframe (sourcepoint.theguardian.com) where the top-frame
    // hostname guard won't fire, but reject_all should bail out before reporting.
    const source = readSource('content/sp-frame-handler.js');

    const doc = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
      body: { textContent: 'do not sell or share', innerText: 'do not sell or share', dataset: {} },
      documentElement: { dataset: { spMessageId: '123' } },
      addEventListener: vi.fn(),
      referrer: 'https://www.theguardian.com/',
    };

    const sandbox = {
      // URL must be explicitly provided — VM contexts don't inherit Node globals
      URL,
      window: {
        location: {
          hostname: 'sourcepoint.theguardian.com',
          href: 'https://sourcepoint.theguardian.com/us_pm/index.html',
          pathname: '/us_pm/index.html',
          // ancestorOrigins[0] returns the parent frame origin → www.theguardian.com
          ancestorOrigins: ['https://www.theguardian.com'],
        },
        top: {},   // non-null → this is a sub-frame
        sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
        localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
        addEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        PointerEvent: undefined,
        MouseEvent: vi.fn(),
      },
      document: doc,
      chrome: {
        storage: {
          sync: { get: vi.fn(async () => ({ globalPreference: 'reject_all', onboardingComplete: true, categoryPreferences: {} })) },
          local: { get: vi.fn(async () => ({ siteOverrides: {} })) },
        },
        runtime: { sendMessage: vi.fn(async () => ({})) },
      },
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      setTimeout,
      clearTimeout,
      console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    };
    sandbox.window.top = {};  // different from window → sub-frame

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);
    await new Promise((r) => setTimeout(r, 50));

    const sentTypes = sandbox.chrome.runtime.sendMessage.mock.calls.map(([message]) => message?.type);
    expect(sentTypes).not.toContain('ACTION_FIRED');
  });

  it('does not throw when document.documentElement is temporarily null', async () => {
    const source = readSource('content/sp-frame-handler.js');

    const sandbox = {
      window: {
        location: {
          hostname: 'example.com',
          href: 'https://example.com/',
          pathname: '/',
          ancestorOrigins: [],
        },
        top: {},
        sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
        localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
        addEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        PointerEvent: undefined,
        MouseEvent: vi.fn(),
      },
      document: {
        querySelector: vi.fn(() => null),
        querySelectorAll: vi.fn(() => []),
        body: { textContent: '', innerText: '', dataset: {} },
        documentElement: null,
        addEventListener: vi.fn(),
        referrer: '',
      },
      chrome: {
        storage: {
          sync: { get: vi.fn(async () => ({ globalPreference: 'reject_all', onboardingComplete: true, categoryPreferences: {} })) },
          local: { get: vi.fn(async () => ({ siteOverrides: {} })) },
        },
        runtime: { sendMessage: vi.fn(async () => ({})) },
      },
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      setTimeout,
      clearTimeout,
      console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    };
    sandbox.window.top = {};

    const context = vm.createContext(sandbox);
    expect(() => vm.runInContext(source, context)).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
  });
});

// ── tcf-interceptor.js — behavioral test via VM ──────────────────────────────

describe('tcf-interceptor.js — guardian hostname: __tcfapi NOT defined', () => {
  it('does not define window.__tcfapi when hostname is www.theguardian.com', () => {
    const source = readSource('content/tcf-interceptor.js');

    const sandbox = {
      window: {
        location: { hostname: 'www.theguardian.com' },
        __tcfapi: undefined,
        __tcfapiBuffer: undefined,
      },
      document: { addEventListener: vi.fn() },
      console: { log: vi.fn(), warn: vi.fn() },
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);

    // The guardian guard should have returned before defining __tcfapi
    expect(sandbox.window.__tcfapi).toBeUndefined();
  });

  it('defines window.__tcfapi on a non-guardian hostname', () => {
    const source = readSource('content/tcf-interceptor.js');

    const sandbox = {
      window: {
        location: { hostname: 'www.bbc.com' },
        __tcfapi: undefined,
        __tcfapiBuffer: undefined,
        frames: {},
        addEventListener: vi.fn(),
      },
      document: {
        addEventListener: vi.fn(),
        createElement: vi.fn(() => ({ style: {} })),
        body: { appendChild: vi.fn() },
        documentElement: { appendChild: vi.fn() },
      },
      console: { log: vi.fn(), warn: vi.fn() },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);

    expect(typeof sandbox.window.__tcfapi).toBe('function');
  });

  it('tolerates __tcfapi calls without a callback on non-guardian hosts', () => {
    const source = readSource('content/tcf-interceptor.js');

    const listeners = new Map();
    const sandbox = {
      window: {
        location: { hostname: 'www.bbc.com' },
        __tcfapi: undefined,
        __tcfapiBuffer: undefined,
        frames: {},
        addEventListener: vi.fn(),
      },
      document: {
        addEventListener: vi.fn((name, handler) => listeners.set(name, handler)),
        createElement: vi.fn(() => ({ style: {} })),
        body: { appendChild: vi.fn() },
        documentElement: { appendChild: vi.fn() },
      },
      console: { log: vi.fn(), warn: vi.fn() },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);

    listeners.get('__emc_prefs__')?.({
      detail: {
        globalPreference: 'custom',
        functional: true,
        analytics: false,
        advertising: false,
      },
    });

    expect(() => sandbox.window.__tcfapi('ping', 2)).not.toThrow();
    expect(() => sandbox.window.__tcfapi('getTCData', 2)).not.toThrow();
    expect(() => sandbox.window.__tcfapi('removeEventListener', 2)).not.toThrow();
    expect(() => sandbox.window.__tcfapi('unsupportedCommand', 2)).not.toThrow();
  });

  it('produces a non-empty tcString once prefs arrive (was hardcoded to "" before the zeit.de refresh-loop fix)', () => {
    const source = readSource('content/tcf-interceptor.js');

    const listeners = new Map();
    const sandbox = {
      window: {
        location: { hostname: 'www.bbc.com' },
        __tcfapi: undefined,
        __tcfapiBuffer: undefined,
        frames: {},
        addEventListener: vi.fn(),
      },
      document: {
        addEventListener: vi.fn((name, handler) => listeners.set(name, handler)),
        createElement: vi.fn(() => ({ style: {} })),
        body: { appendChild: vi.fn() },
        documentElement: { appendChild: vi.fn() },
      },
      console: { log: vi.fn(), warn: vi.fn() },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);

    listeners.get('__emc_prefs__')?.({
      detail: { globalPreference: 'reject_all', functional: false, analytics: false, advertising: false },
    });

    const data = sandbox.window.__tcfapi('getTCData', 2);
    expect(typeof data.tcString).toBe('string');
    expect(data.tcString.length).toBeGreaterThan(0);
    // Core segment + mandatory (TCF v2.3) Disclosed Vendors segment, '.'-joined.
    expect(data.tcString).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it('creates a hidden __tcfapiLocator iframe and relays postMessage __tcfapiCall requests (IAB cross-frame CMP discovery)', () => {
    const source = readSource('content/tcf-interceptor.js');

    const listeners = new Map();
    const created = [];
    const appended = [];
    const sandbox = {
      window: {
        location: { hostname: 'www.bbc.com' },
        __tcfapi: undefined,
        __tcfapiBuffer: undefined,
        frames: {},
        addEventListener: vi.fn((name, handler) => listeners.set(name, handler)),
      },
      document: {
        addEventListener: vi.fn(),
        createElement: vi.fn(() => {
          const el = { style: {} };
          created.push(el);
          return el;
        }),
        body: { appendChild: vi.fn((el) => appended.push(el)) },
        documentElement: { appendChild: vi.fn((el) => appended.push(el)) },
      },
      console: { log: vi.fn(), warn: vi.fn() },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(source, context);

    // A hidden locator iframe was created and attached so cross-origin frames can find it.
    expect(created).toHaveLength(1);
    expect(created[0].name).toBe('__tcfapiLocator');
    expect(appended).toContain(created[0]);

    // Relays a postMessage __tcfapiCall the way a cross-origin ad-vendor iframe would send one.
    const relay = listeners.get('message');
    expect(typeof relay).toBe('function');

    let responsePayload = null;
    const fakeSource = { postMessage: (data) => { responsePayload = data; } };
    relay({
      data: { __tcfapiCall: { command: 'ping', version: 2, parameter: undefined, callId: 42 } },
      source: fakeSource,
    });

    expect(responsePayload?.__tcfapiReturn?.callId).toBe(42);
    expect(responsePayload?.__tcfapiReturn?.success).toBe(true);
  });
});

describe('watcher / frame-handler performance guards', () => {
  const mainSource = readSource('content/main.js');
  const workerSource = readSource('background/service-worker.js');

  it('post-bootstrap watchers coalesce mutations and narrow attribute observation', () => {
    const coalesced = mainSource.match(/new MutationObserver\(coalesceWatchCallback\(/g) ?? [];
    expect(coalesced.length).toBeGreaterThanOrEqual(4);
    const filtered = mainSource.match(/attributeFilter: WATCH_ATTRIBUTE_FILTER/g) ?? [];
    expect(filtered.length).toBeGreaterThanOrEqual(4);
  });

  it('late/Osano/Shopify watchers claim the running guard before the first await', () => {
    for (const fn of ['scheduleShopifyWatch', 'scheduleOsanoWatch', 'scheduleLateDomWatch']) {
      const body = mainSource.slice(mainSource.indexOf(`function ${fn}(`));
      const tryHandle = body.slice(body.indexOf('const tryHandle = async () => {'), body.indexOf('const tryHandleOnce'));
      expect(tryHandle.indexOf('running = true;')).toBeGreaterThan(-1);
      expect(tryHandle.indexOf('running = true;')).toBeLessThan(tryHandle.indexOf('await '));
    }
  });

  it('manual-consent check does not write storage when no marker exists', () => {
    const fn = mainSource.slice(mainSource.indexOf('async function isManualConsentOpenSuppressed('));
    expect(fn).toContain('const payload = await readManualConsentMarker();\n    if (!payload) return false;');
    expect(mainSource).toContain('chrome.storage.onChanged.addListener');
    for (const rel of ['content/sp-frame-handler.js', 'content/cm-frame-handler.js', 'content/appconsent-frame-handler.js']) {
      expect(readSource(rel)).toContain('if (!payload) return false;');
    }
  });

  it('context menu state ignores background tabs', () => {
    expect(workerSource).toContain('if (!tab?.active) return;');
  });

  it('stats/override mutating messages are serialized', () => {
    for (const call of [
      'serializeStorageMutation(() => handleActionFired(message, sender))',
      'serializeStorageMutation(() => setSiteDisabled(message.domain, Boolean(message.disabled)))',
      'serializeStorageMutation(() => removeSiteOverrideAndData(message.domain))',
      'serializeStorageMutation(() => clearAllSiteOverridesAndData())',
    ]) {
      expect(workerSource).toContain(call);
    }
  });
});

describe('main.js — 20 Minutes consent-or-pay classification (live-verified 2026-12-13)', () => {
  const source = readSource('content/main.js');

  it('routes 20minutes.fr through ACCEPT_OR_WARN_SITES, keyed on the paid-refusal wording', () => {
    // Any refusal on 20minutes.fr (notice button or a correct Didomi API reject)
    // redirects to the subscription page and the notice returns on the next
    // visit, so auto-rejecting repeated until the loop breaker auto-disabled
    // the extension. Detection must key on the paid-refusal text so a future
    // free reject falls back to the generic Didomi path.
    expect(source).toContain("'www.20minutes.fr': {");
    expect(source).toContain(`detectSelectors: ["text:refuser et s'abonner", 'text:refuser et s’abonner'],`);
    expect(source).toContain("acceptSelectors: ['#didomi-notice-agree-button', 'text:accepter et fermer'],");
  });

  it('waits long enough for the late Didomi notice before falling through to the generic reject', () => {
    expect(source).toContain('detectTimeoutMs: 10000,');
    expect(source).toContain('await waitForSiteSelectors(config.detectSelectors, config.detectTimeoutMs ?? 4000);');
  });
});

describe('Shopify — one consent flow per page (ceespronkstore.com, 2026-12-13)', () => {
  const mainSource = readSource('content/main.js');
  const domSource = readSource('content/dom-handler.js');

  it('both Shopify handlers take the same lock before acting', () => {
    // handleShopifyBanner (main.js) and executeShopifyFlow (dom-handler.js) raced on the
    // same preferences dialog: Save was clicked three times and the action recorded twice.
    expect(domSource).toContain("const SHOPIFY_FLOW_LOCK_ATTR = 'data-emc-shopify-flow';");
    expect(domSource).toMatch(/async function executeShopifyFlow\(cmp, prefs\) \{[\s\S]*?const token = claimShopifyFlow\(\);\s*if \(!token\) return false;[\s\S]*?finally \{\s*releaseShopifyFlow\(token\);/);
    expect(mainSource).toMatch(/async function handleShopifyBanner\(prefs\) \{[\s\S]*?const token = claimShopifyFlow\(\);\s*if \(!token\) return false;[\s\S]*?finally \{\s*releaseShopifyFlow\(token\);/);
  });
});

describe('Shopify — MAIN-world handler shares the lock', () => {
  const domSource = readSource('content/dom-handler.js');
  const apiSource = readSource('content/cmp-api-handler.js');

  it('uses the same DOM attribute as the isolated world', () => {
    // The MAIN-world privacyBanner handler also clicked Decline, so a reject was
    // recorded as both dom:shopify and cmp_api:Shopify.
    const attr = "const SHOPIFY_FLOW_LOCK_ATTR = 'data-emc-shopify-flow';";
    expect(domSource).toContain(attr);
    expect(apiSource).toContain(attr);
    expect(apiSource).toMatch(/privacyBanner: async \(w, prefs\) => \{[\s\S]*?const token = claimShopifyFlowLock\(\);\s*if \(!token\) return false;/);
    expect(apiSource).toContain('.finally(() => releaseShopifyFlowLock(token));');
  });
});

describe('OneTrust — recorded-cookie fallback when no preference center is rendered (fellowproducts.com, 2026-12-13)', () => {
  const domSource = readSource('content/dom-handler.js');

  it('judges the saved cookie only when there are no toggles to read, and only for standard group ids', () => {
    // fellowproducts.com reloads after saving. On the reloaded page no category rows exist
    // yet, so the toggle-based check could never pass and the DOM handler reopened the
    // preference center from the footer link on every load, leaving it open.
    expect(domSource).toContain('if (!toggles.length) return oneTrustRecordedConsentAlreadySatisfied(prefs);');
    expect(domSource).toContain('const ONETRUST_STANDARD_GROUP_ID_RE = /^C000[1-5]$/;');
    // Numeric or vendor ids (marriott.com 1/3/4/6, cnbc.com's numeric groups) cannot be
    // mapped without labels, so any such group keeps the old "not satisfied" answer.
    expect(domSource).toContain('if (!ids.every((id) => ONETRUST_STANDARD_GROUP_ID_RE.test(id) || ONETRUST_CCPA_GROUP_ID_RE.test(id))) {');
    // The same decisiveness rules apply: a site default (no recorded interaction) never counts.
    expect(domSource).toMatch(/function oneTrustRecordedConsentAlreadySatisfied\(prefs\) \{[\s\S]*?if \(!oneTrustExpectationIsDecisive\(expectedGroups, prefs, preferenceCarryingIds\)\) return false;\s*return oneTrustConsentGroupsStrictMatch\(expectedGroups\);/);
  });
});

describe('OneTrust — bulk resync is reported, and fellowproducts.com reloads are guarded (2026-12-13)', () => {
  const apiSource = readSource('content/cmp-api-handler.js');
  const mainSource = readSource('content/main.js');

  it('announces the bulk RejectAll/Accept resync the same way as the per-category one', () => {
    // mlb.com: once the DOM handler stopped re-opening an already-recorded choice, the bulk
    // resync applied the user's choice and the counter never moved.
    expect(apiSource).toMatch(/window\.OneTrust\.AllowAll\(\);\s*\}[\s\S]{0,900}?if \(hasVisibleSelector\(ONETRUST_VISIBLE_SELECTORS\)\) return;\s*document\.dispatchEvent\(new CustomEvent\('__emc_handled__', \{\s*detail: \{ method: ONETRUST_RESYNC_METHOD \},/);
  });

  it('persists the pending report across fellowproducts.com\'s reload-after-save', () => {
    expect(mainSource).toMatch(/const REJECT_RELOAD_GUARD_HOSTS = new Set\(\[[\s\S]*?'fellowproducts\.com',\s*\]\);/);
  });
});

describe('ft.com — US "Do Not Sell" flow (2026-12-14)', () => {
  const frameSource = readSource('content/sp-frame-handler.js');
  const mainSource = readSource('content/main.js');

  it('judges FT frame progress against a baseline, not by the default FTConsent merely existing', () => {
    // FT writes a default FTConsent for every US first visit. Treating its presence as
    // "saved" made every click return early, leaving the privacy manager open.
    expect(frameSource).toContain('ftConsentBaseline = readFTFrameConsentSnapshot();');
    expect(frameSource).not.toContain("if (document.cookie.includes('FTConsent=')) return true;");
    expect(frameSource).toMatch(/function ftConsentPersisted\(\) \{[\s\S]*?now\.ftConsent !== base\.ftConsent/);
  });

  it('handles the US privacy manager by clicking the Block/Allow segment, and leaves a matching one alone', () => {
    expect(frameSource).toContain('if (isFTUsNatPrivacyManagerFrame()) {');
    // The switch ignores clicks on the button itself; the segment is idempotent.
    expect(frameSource).toContain("const segment = toggle.querySelector(wantsOptOut ? 'span.off' : 'span.on');");
    // A switch already in the wanted state means the user reopened it: never auto-save.
    expect(frameSource).toContain("if (toggle.getAttribute('aria-checked') === desiredChecked) return true;");
    expect(frameSource).toContain("'button[title=\"Save and Exit\" i]'");
  });

  it('waits for the relabelled US link and only opens it when the saved choice differs', () => {
    // Clicking "Manage Cookies" before FT relabels it opens the GDPR manager, which never
    // records the US opt-out.
    expect(mainSource).toContain("const region = await waitForFTRegionSignal(usOpenerSelectors, 6000);");
    expect(mainSource).toContain('if (ftSellOrShareOptedOut() === wantsOptOut) return true;');
    expect(mainSource).toMatch(/function ftSellOrShareOptedOut\(\) \{[\s\S]*?sellorshareOnsite:off/);
  });

  it('does not count FT\'s own default cookie as a user action', () => {
    expect(mainSource).toMatch(/if \(visible && !sawVisibleBanner\) \{\s*sawVisibleBanner = true;\s*baseline = readFTConsentSnapshot\(\);/);
    expect(mainSource).toContain('if (sawVisibleBanner && (ftConsentChanged(baseline) || !visible)) {');
  });
});

describe('2026-12-14 fixes — cwtv.com, lush.com, volvocars.com', () => {
  const domSource = readSource('content/dom-handler.js');
  const apiSource = readSource('content/cmp-api-handler.js');
  const mainSource = readSource('content/main.js');

  it('does not open a OneTrust preference center the DOM flows cannot drive (cwtv.com tab layout)', () => {
    expect(domSource).toMatch(/if \(oneTrustPreferenceCenterIsUnactionable\(\)\) \{\s*return \{ opened: false, scrollPosition: null \};/);
    expect(domSource).toMatch(/function oneTrustPreferenceCenterIsUnactionable\(\) \{[\s\S]*?if \(oneTrustCategoryToggles\(\)\.length\) return false;/);
  });

  it('stops the DOM watcher when the user opens a consent UI themselves', () => {
    expect(domSource).toMatch(/const checkOnce = async \(\) => \{[\s\S]*?await isManualConsentOpenSuppressed\(\)\) \{\s*done = true;\s*resolve\(null\);/);
  });

  it('recognises OneTrust reopen hooks on bare elements as manual opens', () => {
    expect(mainSource).toContain("const ONETRUST_REOPEN_HOOK_SELECTOR = '.ot-sdk-show-settings, #ot-sdk-btn, .optanon-show-settings';");
    expect(mainSource).toContain('if (target.matches?.(ONETRUST_REOPEN_HOOK_SELECTOR)) return true;');
  });

  it('reports at most one action per page load and preference signature', () => {
    expect(mainSource).toMatch(/const actionSignature = currentRunSignature \?\? preference;[\s\S]{0,600}?if \(wasHandledForCurrentPage\(actionSignature\)\) \{\s*return \{ ok: true, deduped: true \};/);
  });

  it('saves exact Fides notices and then ends the banner through its own Save', () => {
    expect(apiSource).toContain('const FIDES_ADVERTISING_RE = /adverti|marketing|');
    expect(apiSource).toContain('await closeFidesBannerAfterApiConsent(3000);');
    expect(apiSource).toMatch(/nativeClick\(FIDES_BANNER_MANAGE_PREFERENCES_SEL\)[\s\S]*?nativeClick\('#fides-modal \.fides-save-button'\)/);
  });

  it('handles the Securiti opt-in cc-window only when it is the opt-in variant (tim.com.br)', () => {
    expect(domSource).toContain("const SECURITI_OPT_IN_BANNER = '.cc-window.cc-type-opt-in';");
    expect(domSource).toMatch(/async function executeSecuritiOptInBannerFlow\(cmp, prefs\) \{\s*if \(!hasVisibleSelector\(\[SECURITI_OPT_IN_BANNER\]\)\) return false;/);
    expect(domSource).toMatch(/if \(cmp\.id === 'privacytoolsbanner'\) \{\s*const securitiResult = await executeSecuritiOptInBannerFlow\(cmp, prefs\);/);
    expect(domSource).toContain("clickFirstVisible(['.cmp-modal .cmp-save-btn'])");
  });
});

describe('main.js — shouldRetryOneTrustAfterReload survives missing elements (cwtv.com, 2026-12-25)', () => {
  const source = readSource('content/main.js');
  const pick = (re) => source.match(re)[0];
  const code = [
    pick(/const ONETRUST_RELOAD_RETRY_SELECTORS = \[[\s\S]*?\n\];/),
    pick(/function isVisible\(el\) \{[\s\S]*?\n\}/),
    pick(/function shouldRetryOneTrustAfterReload\(signature\) \{[\s\S]*?\n\}/),
  ].join('\n');

  function run(sizes) {
    const store = new Map();
    const context = vm.createContext({
      performance: { getEntriesByType: () => [{ type: 'reload' }] },
      document: {
        querySelector: (selector) => (selector in sizes
          ? { getBoundingClientRect: () => ({ width: sizes[selector], height: sizes[selector] }) }
          : null),
      },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      sessionStorage: {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
      },
      reloadRetryKey: (signature) => signature,
    });
    vm.runInContext(code, context);
    return () => vm.runInContext("shouldRetryOneTrustAfterReload('sig')", context);
  }

  it('returns false when no OneTrust element exists', () => {
    expect(run({})()).toBe(false);
  });

  it('returns false when the only OneTrust element is hidden', () => {
    expect(run({ '#onetrust-pc-sdk': 0 })()).toBe(false);
  });

  it('retries once when the preference center is open but there is no banner element', () => {
    const shouldRetry = run({ '#onetrust-pc-sdk': 100 });
    expect(shouldRetry()).toBe(true);
    expect(shouldRetry()).toBe(false);
  });
});

describe('itau.com.br — own shadow-DOM banner over hidden OneTrust (2026-12-25)', () => {
  const mainSource = readSource('content/main.js');
  const apiSource = readSource('content/cmp-api-handler.js');
  const flow = mainSource.match(/async function handleItau\(prefs, siteOverrides\) \{[\s\S]*?\n\}/)[0];

  it('has a single owner: host-gated flow, with OneTrust blocked in every mode', () => {
    expect(mainSource).toMatch(/if \(site === 'www\.itau\.com\.br'\) \{\s*return handleItau\(prefs, siteOverrides\);/);
    expect(apiSource).toMatch(/'www\.itau\.com\.br': \{\s*reject_all: \['OneTrust'\],\s*custom: \['OneTrust'\],\s*accept_all: \['OneTrust'\],/);
  });

  // Fake of the site's component: a banner, and a dialog without a social-media switch.
  async function run(prefs, saved = null, saveWorks = true) {
    const groups = { C0001: true, C0002: false, C0003: false, C0004: false, C0005: false, ...saved };
    const state = { banner: !saved, modal: null, reports: [] };
    const document = { cookie: saved ? 'OptanonAlertBoxClosed=x' : '' };
    const commit = (next) => {
      Object.assign(groups, next);
      document.cookie = 'OptanonAlertBoxClosed=x';
      state.banner = false;
      state.modal = null;
    };
    const all = (on) => ({ C0002: on, C0003: on, C0004: on, C0005: on });
    const openModal = () => {
      // No text anywhere: that is what the site renders when its translations fail to load.
      const inputs = ['C0003', 'C0004', 'C0002'].map((group) => {
        const input = { group, disabled: false, checked: groups[group], getAttribute: () => group, click() { input.checked = !input.checked; } };
        return input;
      });
      const buttons = {
        'button.ids-main-button--secondary': { click: () => commit(all(false)) },
        'button.ids-main-button:not(.ids-main-button--secondary)': saveWorks
          ? { click: () => commit(Object.fromEntries(inputs.map((x) => [x.group, x.checked]))) } : null,
        'button.ids-icon-button': { click: () => { state.modal = null; } },
      };
      state.modal = { querySelectorAll: () => inputs, querySelector: (selector) => buttons[selector] };
    };
    const shadowRoot = {
      querySelector(selector) {
        if (selector.includes('input[type')) return state.modal ? {} : null;
        if (selector === 'section.cookie-consent-modal') return state.modal;
        if (selector === 'button.fab-button') return state.banner ? null : { click: openModal };
        if (!state.banner) return null;
        if (selector.includes('reject')) return { click: () => commit(all(false)) };
        if (selector.includes('accept')) return { click: () => commit(all(true)) };
        return { click: openModal };
      },
    };
    document.querySelector = () => ({ shadowRoot });
    const context = vm.createContext({
      document, prefs, setTimeout, CSS: { escape: (x) => x }, isVisible: () => true,
      reportAction: async (method) => { state.reports.push(method); },
      evaluateOneTrustConsentGroups: (expected) => (
        Object.entries(expected).every(([id, on]) => groups[id] === on) ? 'match' : 'mismatch'),
    });
    vm.runInContext(`${mainSource.match(/const ITAU_BANNER_PREFIX[^\n]*\nconst ITAU_MODAL_SELECTOR[^\n]*/)[0]}\n${flow}`, context);
    const handled = await vm.runInContext('handleItau(prefs, {})', context);
    const on = Object.keys(groups).filter((id) => groups[id] && id !== 'C0001').join(',');
    return { handled, on, reports: state.reports, ...(saveWorks ? {} : { dialogOpen: Boolean(state.modal) }) };
  }

  const custom = { globalPreference: 'custom', functional: true, analytics: false, advertising: true, ccpaDoNotSell: true, uncategorized: 'accept' };

  it('saves the exact profile in each mode', async () => {
    expect(await run({ globalPreference: 'reject_all' })).toEqual({ handled: true, on: '', reports: ['site_specific:itau:reject_all'] });
    expect(await run({ globalPreference: 'accept_all', ccpaDoNotSell: false })).toEqual({ handled: true, on: 'C0002,C0003,C0004,C0005', reports: ['site_specific:itau:accept_all'] });
    expect(await run({ globalPreference: 'accept_all', ccpaDoNotSell: true })).toEqual({ handled: true, on: 'C0002,C0003', reports: ['site_specific:itau:accept_all'] });
    expect(await run(custom)).toEqual({ handled: true, on: 'C0003', reports: ['site_specific:itau:custom'] });
  });

  it('closes the dialog and reports nothing when it cannot save', async () => {
    expect(await run(custom, null, false)).toEqual({ handled: false, on: '', reports: [], dialogOpen: false });
  });

  it('leaves a matching saved choice alone', async () => {
    expect(await run(custom, { C0003: true })).toEqual({ handled: true, on: 'C0003', reports: [] });
  });

  it('clears social media when switching away from accept-all', async () => {
    const accepted = { C0002: true, C0003: true, C0004: true, C0005: true };
    expect((await run({ globalPreference: 'reject_all' }, accepted)).on).toBe('');
    expect((await run(custom, accepted)).on).toBe('C0003');
  });
});

describe('OneTrust category matching — id, then label, then description (2026-12-25)', () => {
  function matcher(file) {
    const source = readSource(file);
    const pick = (re) => source.match(re)[0];
    const fn = (name) => pick(new RegExp(`( *)function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\1\\}`));
    const code = [
      ...['ONETRUST_CCPA_TEXT_RE', 'ONETRUST_CCPA_GROUP_ID_RE', 'ONETRUST_NECESSARY_RE', 'ONETRUST_ADVERTISING_RE', 'ONETRUST_ANALYTICS_RE', 'ONETRUST_FUNCTIONAL_RE']
        .map((name) => pick(new RegExp(`const ${name} = .*;`))),
      pick(/const ONETRUST_STANDARD_CATEGORY_KINDS = \{[\s\S]*?\};/),
      fn('isOneTrustCcpaEntry'), fn('oneTrustCategoryKind'), fn('desiredOneTrustEntryState'),
    ].join('\n');
    const context = vm.createContext({});
    vm.runInContext(code, context);
    return (entry, prefs) => {
      Object.assign(context, { entry, prefs });
      return vm.runInContext('desiredOneTrustEntryState(entry, prefs)', context);
    };
  }
  // Uncategorized = accept is the dangerous setting: anything unrecognized gets accepted.
  const base = { functional: false, analytics: false, advertising: false, ccpaDoNotSell: false, uncategorized: 'accept' };
  const only = (key) => ({ ...base, [key]: true, uncategorized: 'reject' });
  const row = (label, id = '7') => ({ id, label, text: label });

  for (const file of ['content/dom-handler.js', 'content/cmp-api-handler.js']) {
    describe(file, () => {
      const desired = matcher(file);

      it('never accepts an advertising category through "uncategorized", in any banner language', () => {
        for (const label of ['Marketing Cookies', 'Werbe-Cookies', 'Social-Media-Cookies, Werbung', 'Cookies de publicité ciblée', 'Cookies publicitaires', 'Cookies de réseaux sociaux', 'Cookies de publicidad', 'Cookies dirigidas', 'Cookies de publicidade', 'Cookies das redes sociais', 'Cookie pubblicitari', 'Cookie di profilazione', 'Advertentiecookies']) {
          expect([label, desired(row(label), base)]).toEqual([label, false]);
          expect([label, desired(row(label), only('advertising'))]).toEqual([label, true]);
        }
      });

      it('maps analytics and functional labels to their own preference', () => {
        for (const label of ['Leistungs-Cookies', 'Cookies de rendimiento', 'Cookies de desempenho', 'Cookies Analíticos', 'Cookies analytiques', 'Analyse-Cookies', 'Performance Cookies']) {
          expect([label, desired(row(label), only('analytics'))]).toEqual([label, true]);
        }
        for (const label of ['Funktionale Cookies', 'Cookies de fonctionnalité', 'Cookies funcionales', 'Cookies de funcionalidade', 'Cookie funzionali', 'Functional Cookies']) {
          expect([label, desired(row(label), only('functional'))]).toEqual([label, true]);
        }
      });

      it('does not let the description override the id or the label', () => {
        const text = 'Targeting Cookies. They remember your preferences, improve functionality and are not strictly necessary.';
        for (const id of ['C0004', '4']) {
          expect(desired({ id, label: 'Targeting Cookies', text }, only('functional'))).toBe(false);
        }
        expect(desired({ id: '9', label: 'Non-essential cookies', text: 'Non-essential cookies' }, only('functional'))).toBe(false);
      });

      it('keeps privacy-choice _BG groups on the do-not-sell preference, ahead of any label', () => {
        const entry = { id: 'SSPD_BG', label: 'Targeting', text: 'Targeting' };
        expect(desired(entry, { ...only('advertising'), ccpaDoNotSell: true })).toBe(false);
        expect(desired(entry, base)).toBe(true);
      });

      it('leaves locked categories on and falls back to the row text without a label', () => {
        expect(desired({ id: '1', label: 'Essential', text: 'Essential Always Active' }, only('functional'))).toBe(true);
        expect(desired({ id: '4', text: 'Targeting cookies' }, base)).toBe(false);
      });
    });
  }
});

describe('Decline controls that must not record consent (2026-12-25)', () => {
  const source = readSource('content/dom-handler.js');

  it('waits for the Securiti banner to fade in before clicking it', () => {
    const flow = source.match(/async function executeSecuritiOptInBannerFlow[\s\S]*?\n\}/)[0];
    expect(flow.indexOf('await waitForSecuritiBannerFade();')).toBeGreaterThan(-1);
    expect(flow.indexOf('await waitForSecuritiBannerFade();')).toBeLessThan(flow.indexOf('clickFirstVisible'));
  });

  it('clicks "dismiss" to decline only on Securiti banners', () => {
    expect(source).toContain("if (document.querySelector('#securitiCmpCookiePrefBtn')) declineSelectors.push(`${SECURITI_OPT_IN_BANNER} .cc-dismiss`);");
    expect(source).toContain('const declineSelectors = [`${SECURITI_OPT_IN_BANNER} .cc-deny`];');
  });

  function runComplianz(prefs, { visible = [] } = {}) {
    const el = (name, extra = {}) => ({ name, visible: visible.includes(name), clicks: 0, ...extra });
    const inputs = Object.fromEntries(['preferences', 'statistics', 'marketing'].map((name) => [name, el(name, { checked: true })]));
    const deny = el('deny');
    const save = el('save');
    const banner = {
      visible: true,
      querySelectorAll: () => [deny, save],
      querySelector: (selector) => (selector.includes('deny') ? deny
        : selector.includes('save') ? save
        : inputs[selector.match(/cmplz-(\w+)$/)[1]]),
    };
    const context = vm.createContext({
      prefs, document: { querySelectorAll: () => [banner] }, isVisible: (x) => x.visible,
      dispatchNativeClick: (x) => { x.clicks += 1; if ('checked' in x) x.checked = !x.checked; return true; },
    });
    const fn = (name) => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
    const used = vm.runInContext(`${fn('normalizeImportedFlowPrefs')}\n${fn('applyComplianzAcceptOnlyOptOut')}\napplyComplianzAcceptOnlyOptOut(prefs)`, context);
    return { used, deny: deny.clicks, save: save.clicks, on: Object.keys(inputs).filter((k) => inputs[k].checked).join(',') };
  }

  it('declines through the hidden controls of an accept-only Complianz opt-out banner', () => {
    expect(runComplianz({ globalPreference: 'reject_all' })).toMatchObject({ used: true, deny: 1, save: 0 });
    expect(runComplianz({ globalPreference: 'custom', functional: true, analytics: false, advertising: true, ccpaDoNotSell: true, uncategorized: 'reject' }))
      .toEqual({ used: true, deny: 0, save: 1, on: 'preferences' });
    expect(runComplianz({ globalPreference: 'accept_all', ccpaDoNotSell: true }))
      .toEqual({ used: true, deny: 0, save: 1, on: 'preferences,statistics' });
  });

  it('leaves plain accept, and banners with a visible choice, to the normal flow', () => {
    expect(runComplianz({ globalPreference: 'accept_all', ccpaDoNotSell: false }).used).toBe(false);
    expect(runComplianz({ globalPreference: 'reject_all' }, { visible: ['deny'] }).used).toBe(false);
  });
});
