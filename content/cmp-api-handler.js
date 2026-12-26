// Tier 2 — CMP-specific JavaScript API calls.
// Runs in MAIN world so it can access page-defined globals (window.OneTrust, etc.).
// Waits for CMPs to initialize via MutationObserver, then fires the appropriate method.

(function () {
  const GUARDIAN_HOSTS = new Set(['www.theguardian.com', 'support.theguardian.com']);
  const GUARDIAN_REJECT_API_HOSTS = new Set(['www.theguardian.com', 'support.theguardian.com']);
  const EXPLICIT_ONETRUST_CONTROL_HOSTS = new Set(['www.bbc.com']);
  const ONETRUST_CCPA_TEXT_RE = /\b(do not sell|do not share|sale of personal data|share of personal data)\b/i;
  const ONETRUST_CCPA_GROUP_ID_RE = /^[A-Z]+_BG$/;
  // Categories are identified by OneTrust's standard ids first, then by the category's own
  // label, and only then by the whole row. The row also contains the description, and words
  // there ("remembers your preferences") used to file an advertising category as functional.
  // Unrecognized labels fall to the user's "uncategorized" choice, so advertising labels must
  // be known in every banner language we support. Keep in sync with the copy in dom-handler.js.
  const ONETRUST_STANDARD_CATEGORY_KINDS = {
    C0001: 'necessary', C0002: 'analytics', C0003: 'functional', C0004: 'advertising', C0005: 'advertising',
  };
  const ONETRUST_NECESSARY_RE = /(?<!\b(?:not|non|no|nicht|n[aã]o|niet)[\s-]+)(?:strictly necessary|necessary cookies|essential cookies|required cookies|(?:unbedingt|zwingend) erforderlich|notwendige? cookies|strictement n[eé]cessaires|estrictamente necesarias|estritamente necess[aá]ri|strettamente necessari|strikt noodzakelijk)/i;
  const ONETRUST_ADVERTISING_RE = /targeting|advertis|marketing|social media|sale of personal data|share of personal data|werbe|werbung|soziale (?:medien|netzwerke)|publicit|cibl(?:age|[eé])|r[eé]seaux sociaux|publicid|dirigid[ao]s|redes socia(?:les|is)|pubblicit|profilazione|advertentie|reclame|sociale media/i;
  const ONETRUST_ANALYTICS_RE = /performance|analytics|measurement|statisti|estad[ií]stic|estat[ií]stic|analyse|analytisch|analyti[qk]|anal[ií]tic|leistung|rendimiento|desempenho|prestazion|prestatie|mesure d['’]audience/i;
  const ONETRUST_FUNCTIONAL_RE = /functional|preference|personali[sz]ation|funktional|funktionell|fonctionn|funcional|funzional|functionele/i;
  // Distinct method name so the ISOLATED world can report ONLY this path (see main.js).
  const ONETRUST_RESYNC_METHOD = 'cmp_api:OneTrust:resync';
  // CNBC exposes a visible top-level OneTrust banner that reloads on save.
  // NBC News does not consistently expose the same surface, and forcing this
  // path there can route users away from the homepage on reject.
  const ONETRUST_RELOAD_ON_SAVE_HOSTS = new Set([
    'www.cnbc.com',
    'www.thomsonreuters.com',
    'thomsonreuters.com',
  ]);
  const ONETRUST_FORCE_CLEANUP_HOSTS = new Set([]);
  // Use OneTrust.Close() / close-button dismissal instead of DOM removal so that the
  // reusable preference-center structure (#onetrust-pc-sdk) stays in the DOM for footer
  // link reopens. Do NOT add zoom.com: zoom.com's OneTrust build (202409.2.0) removes
  // .onetrust-pc-dark-filter from the DOM when OneTrust.Close() is called, which still
  // breaks footer-link reopens. Use ONETRUST_VISUAL_HIDE_CLOSE_HOSTS for zoom.com instead.
  const ONETRUST_PRESERVE_DOM_CLOSE_HOSTS = new Set(['www.canadiantire.ca']);
  // Let OneTrust complete its own close/save lifecycle. Its footer controls remain the
  // source of truth for reopening privacy settings after the initial consent flow.
  const ONETRUST_VISUAL_HIDE_CLOSE_HOSTS = new Set([]);
  const ONETRUST_SKIP_CONFIRM_HOSTS = new Set(['www.zoom.com', 'www.fifa.com', 'fifa.com']);
  // Most OneTrust builds need the DOM toggles mirrored after UpdateConsent so visible
  // "Confirm My Choices" / Save actions do not read stale checkbox state. Zoom is the
  // known exception: touching the toggles at all corrupts OneTrust's internal reopen state.
  const ONETRUST_SKIP_API_DOM_SYNC_HOSTS = new Set([
    'www.zoom.com',
  ]);
  // Reuters-class hosts hang when we fire OneTrust's full toggle event path, but leaving
  // the DOM stale makes the visible preference center misreport the saved state. Mirror
  // the checkbox state with the native setter only so the UI reflects the API-written
  // consent without retriggering heavy OneTrust processing.
  const ONETRUST_VISUAL_API_DOM_SYNC_HOSTS = new Set([
    'www.fifa.com',
    'fifa.com',
    'www.reuters.com',
    'reuters.com',
    'www.thomsonreuters.com',
    'thomsonreuters.com',
  ]);
  const ONETRUST_PRIVACY_CENTER_REJECT_HOSTS = new Set(['www.thomsonreuters.com', 'thomsonreuters.com']);
  const ONETRUST_PRIVACY_CENTER_ACCEPT_HOSTS = new Set(['www.thomsonreuters.com', 'thomsonreuters.com', 'www.schwab.com', 'schwab.com']);
  const ONETRUST_AGGRESSIVE_CLEANUP_HOSTS = new Set([]);
  const ONETRUST_SURFACE_ONLY_CLEANUP_HOSTS = new Set(['www.zoom.com']);
  const ONETRUST_CLEANUP_WATCH_MS = 15000;
  const DISNEY_FAMILY_USNAT_HOSTS = new Set(['www.disney.com', 'www.espn.com', 'www.hulu.com']);
  const DISNEY_PRIVACY_HOSTS = new Set(['privacy.thewaltdisneycompany.com']);
  const ZOOM_ONETRUST_HOSTS = new Set(['www.zoom.com']);
  const NIKE_CCPA_HOSTS = new Set(['www.nike.com']);
  let _zoomOneTrustPrivacyChoicesBridgeInstalled = false;
  const ONETRUST_VISIBLE_SELECTORS = [
    '#onetrust-banner-sdk',
    '#onetrust-consent-sdk',
    '#onetrust-pc-sdk',
    '.onetrust-pc-dark-filter',
  ];
  const ONETRUST_ACTIONABLE_SURFACE_SELECTORS = [
    ...ONETRUST_VISIBLE_SELECTORS,
    // onetrust-pc-btn-handler intentionally excluded — see dom-handler.js comment.
    '#onetrust-accept-btn-handler',
    '#onetrust-reject-all-handler',
    '.ot-pc-refuse-all-handler',
    '.save-preference-btn-handler',
    '.category-switch-handler',
    "input[id^='ot-group-id-']",
  ];
  const ONETRUST_OPEN_CONTROL_SELECTORS = [
    '#onetrust-pc-btn-handler',
    '#ot-do-not-sell',
    '#ot-sdk-btn',
    'button[data-type="cmpFooterLink"]',
    'a[onclick*="ToggleInfoDisplay"]',
    'button[onclick*="ToggleInfoDisplay"]',
    '.df-privacy-compliance',
    '.ot-sdk-show-settings',
  ];
  const ONETRUST_CCPA_STRUCTURAL_SELECTORS = [
    '#ot-do-not-sell',
    '[data-optanongroupid$="_BG"]',
    "input[id^='ot-group-id-'][id$='_BG']",
  ];
  const ONETRUST_PREFERENCE_CENTER_SELECTORS = [
    '#onetrust-consent-sdk',
    '#onetrust-pc-sdk',
    '.save-preference-btn-handler',
    '.category-switch-handler',
    "input[id^='ot-group-id-']",
  ];
  const ONETRUST_SAVE_TEXT_RE = /\b(confirm|save|submit|proceed)\b/i;
  const ONETRUST_NON_SAVE_TEXT_RE = /\b(accept|agree|allow all|i['’]?m ok with that|continue)\b/i;
  const OSANO_VISIBLE_SELECTORS = [
    '.osano-cm-dialog',
    '.osano-cm-window',
    '.osano-cm-widget',
    '.osano-cm-info-dialog',
    '.osano-cm-info-views',
    '.osano-cm-view',
    '.osano-cm-buttons',
    'button.osano-cm-save',
    'button.osano-cm-denyAll',
    'button.osano-cm-accept-all',
    '.osano-cm-link--type_manage',
  ];
  const OSANO_ROOT_SELECTORS = [
    '.osano-cm-dialog',
    '.osano-cm-window',
    '.osano-cm-widget',
    '.osano-cm-info-dialog',
    '.osano-cm-info-views',
    '.osano-cm-view',
  ];
  const OSANO_SAVE_SELECTORS = [
    'button.osano-cm-save',
    '.osano-cm-save',
  ];
  const OSANO_PREF_SELECTORS = [
    ...OSANO_SAVE_SELECTORS,
    '[class*="osano-cm-toggle"]',
    '[class*="osano-cm-switch"]',
    'input[aria-labelledby*="osano-cm" i]',
    '[role="switch"][aria-labelledby*="osano-cm" i]',
  ];
  const TRUENDO_VISIBLE_SELECTORS = [
    '#truendo_container',
    '[data-cy="accept-only-banner"]',
    '[data-cy="tru-panel"]',
    '[data-cy="action-button-all"]',
    '[data-cy="action-button-necessary"]',
    '.tru_cookie-dialog_ok',
    '.tru_overlay',
  ];
  let _guardianRetryTimer = null;
  // Declared here (not inline next to startFidesWatch() further down) because
  // startFidesWatch() is called from the early bootstrap code, before a `let`/
  // `const` declared later in this same script would be reachable — confirmed
  // live via a real "Cannot access '_fidesWatchTimer' before initialization"
  // TDZ crash that silently aborted the rest of this IIFE's setup (a
  // synchronous uncaught error partway through top-level script execution
  // halts every statement after it, which is why this looked like Fides
  // handling had stopped working entirely rather than throwing a visible,
  // easy-to-spot error in the console during initial testing).
  let _fidesWatchTimer = null;
  const FIDES_WATCH_WINDOW_MS = 35000;

  // This is independent of a consent action. After a reload, main.js correctly
  // skips an already-handled page, but Zoom's broken native footer control still
  // needs its structural bridge for the lifetime of the document.
  if (ZOOM_ONETRUST_HOSTS.has(window.location.hostname)) {
    installZoomOneTrustPrivacyChoicesBridge();
  }

  // Sourcepoint: intercept window._sp_queue before their SDK processes it.
  // SP checks _sp_queue on load; pushing a callback here lets us hook onMessageReady
  // and dismiss the consent layer if their JS API exposes a reject method post-init.
  // The primary SP handler is sp-frame-handler.js (clicking inside the iframe).
  // This is a secondary attempt via the main-page JS API.
  (function hookSourcepoint() {
    if (['www.ft.com'].includes(window.location.hostname)) return;
    const queue = window._sp_queue;
    if (!Array.isArray(queue)) return;  // SP not present on this page

    // SP SDK fires window._sp_.events.onMessageReady when the consent UI is shown.
    // We add our own onMessageReady handler via the config events queue.
    const existingConfig = window._sp_?.config;
    if (!existingConfig) return;

    const origReady = existingConfig.events?.onMessageReady;
    existingConfig.events = existingConfig.events || {};
    existingConfig.events.onMessageReady = function (...args) {
      // Called after SP renders its message. At this point their SDK methods exist.
      // _sp_.reject() / _sp_.accept() may be available depending on SP version.
      try {
        const pref   = document.documentElement.dataset.emcPref ?? 'reject_all';
        const accept = pref === 'accept_all';

        if (GUARDIAN_HOSTS.has(window.location.hostname)) {
          const handled = accept
            ? invokeGuardianAcceptPreference()
            : invokeGuardianRejectPreference();
          if (handled) {
            origReady?.apply(this, args);
            return;
          }
        }

        // GDPR framework
        if (window._sp_?.gdpr) {
          accept ? window._sp_.gdpr?.acceptAll?.() : window._sp_.gdpr?.rejectAll?.();
        }
        // USNat / CCPA — rejectAll = opt out of data sale
        if (window._sp_?.usnat) {
          accept ? window._sp_.usnat?.acceptAll?.() : window._sp_.usnat?.rejectAll?.();
        }
        // Fallback: top-level _sp_ (older SP builds)
        if (!window._sp_?.gdpr && !window._sp_?.usnat) {
          accept
            ? (window._sp_?.accept?.() || window._sp_?.acceptAll?.())
            : (window._sp_?.reject?.() || window._sp_?.rejectAll?.());
        }
      } catch (_) {}
      origReady?.apply(this, args);
    };
  })();

  const CMP_HANDLERS = {
    OneTrust: async (w, prefs) => {
      if (DISNEY_PRIVACY_HOSTS.has(window.location.hostname)) {
        return handleDisneyPrivacyChoices(prefs);
      }

      // Nothing to do when the recorded consent already matches and the site isn't asking.
      // See oneTrustConsentAlreadySatisfied() — this is what stops cnbc.com re-opening its
      // hidden preference center (and re-counting a cookie) on every page view.
      if (oneTrustConsentAlreadySatisfied(prefs)) return false;

      // Detect USNat modal first — applies to both accept and reject paths.
      // USNat "Notice of Right to Opt Out" banners use "Submit" as the confirm label.
      // GDPR preference centers use "Accept All" or "Confirm My Choices" — never "Submit".
      // Do NOT gate on isVisible(submitBtn): during React reconciliation the button
      // exists with the correct text but is momentarily invisible, which caused false
      // negatives that fell through to the GDPR accept path.
      const submitBtn = document.querySelector('#onetrust-accept-btn-handler');
      const isUSNat = submitBtn &&
        /\bsubmit\b/i.test(submitBtn.textContent?.trim() ?? '');

      if (isUSNat) {
        // USNat/CCPA modal (e.g. Disney, ESPN): commit consent via API, then close the UI.
        // Disney's OneTrust checks event.isTrusted on the Submit click handler, so our
        // synthetic click is ignored. The workaround: use the JS API to persist consent
        // (already commits to the OptanonConsent cookie), try the Submit click, then fall
        // back to DOM removal if the modal is still visible after 400 ms. This mirrors the
        // Guardian SP approach: call the API, then destroy the modal elements directly.
        if (prefs.ccpaDoNotSell !== false) {
          // Opt out: RejectAll() commits consent to the cookie immediately.
          if (typeof w.OneTrust?.RejectAll === 'function') w.OneTrust.RejectAll();
          // Wait up to 600 ms for OneTrust to propagate API state to DOM toggles.
          // If they flip OFF, Submit (if it fires) reads the correct state.
          // If they stay ON, force them OFF immediately before the click attempt.
          const togglesOff = await waitForOneTrustTogglesState(false, 600);
          if (!togglesOff) setOneTrustTogglesNow(false);
        } else {
          // Opt in: Accept() commits the allow-selling state to the cookie.
          if (typeof w.OneTrust?.Accept === 'function') w.OneTrust.Accept();
          // Disney-family USNat builds can leave the visible toggle UI stale even after
          // Accept() commits the cookie. Mirror the reject path: wait briefly for OneTrust
          // to reconcile the DOM, then force the toggles ON right before Submit if needed.
          const togglesOn = await waitForOneTrustTogglesState(true, 600);
          if (!togglesOn) setOneTrustTogglesNow(true);
        }

        // Attempt the Submit click — works when isTrusted is not required.
        const btn = document.querySelector('#onetrust-accept-btn-handler') ?? submitBtn;
        dispatchSyntheticClick(btn);

        // Give OneTrust 400 ms to close the modal via its own dismiss handler.
        // If it's still visible, the click was blocked (isTrusted check) — remove DOM
        // directly since consent is already committed to the cookie by the API call above.
        await delay(400);
        if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) {
          closeOneTrustUSNatModal();
        }

        _handled = true;
        document.dispatchEvent(new CustomEvent('__emc_handled__', {
          detail: { method: 'cmp_api:OneTrust:usnat' }
        }));
        return true;
      }

      // --- Non-USNat (GDPR) path below ---

      // Custom mode should use the real OneTrust preference-center flow on any site that
      // exposes category controls. Host-specific sets only tune post-save behavior
      // (preserve DOM, skip confirm, DOM sync) and should not decide whether custom is
      // supported at all.
      if (prefs.globalPreference === 'custom') {
        if (ZOOM_ONETRUST_HOSTS.has(window.location.hostname)) {
          return handleZoomOneTrustCustomNative(prefs);
        }
        return handleOneTrustCustom(prefs);
      }

      if (shouldUseOneTrustPrivacyCenterOptOut(prefs)) {
        return handleOneTrustPrivacyCenterReject('cmp_api:OneTrust:ccpa', prefs);
      }

      if (prefs.globalPreference === 'accept_all' && shouldUseOneTrustPrivacyCenterAccept(prefs, window.location.hostname)) {
        return handleOneTrustPrivacyCenterAccept('cmp_api:OneTrust', prefs);
      }

      if (prefs.globalPreference === 'accept_all') {
        if (!hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) {
          return false;
        }
        if (ZOOM_ONETRUST_HOSTS.has(window.location.hostname) && closeZoomOneTrustBannerIfVisible()) {
          return true;
        }
        const acceptClicked = clickFirstVisible([
          '#accept-recommended-btn-handler',
          '#onetrust-accept-btn-handler',
          'button[aria-label*="Accept" i]',
          'button[title*="Accept" i]',
        ]);
      if (acceptClicked) {
          await settleOneTrustAfterAction(window.location.hostname);
          return true;
        }
        if (typeof w.OneTrust?.Accept === 'function') {
          w.OneTrust.Accept();
          await settleOneTrustAfterAction(window.location.hostname);
          return true;
        }
        return clickFirstVisible([
          '#accept-recommended-btn-handler',
          '#onetrust-accept-btn-handler',
          'button[aria-label*="Accept" i]',
          'button[title*="Accept" i]',
        ]);
      }

      const rejectResult = await handleOneTrustPrivacyCenterReject('cmp_api:OneTrust', prefs);
      if (rejectResult) return rejectResult;

      // Last-resort fallback: if a visible OneTrust shell remains but the standard reject
      // controls were not actionable, sync the SDK state directly and let the shared
      // dismissal watcher decide whether the surface actually disappeared.
      if (prefs.globalPreference === 'reject_all' &&
          typeof w.OneTrust?.RejectAll === 'function' &&
          hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) {
        w.OneTrust.RejectAll();
        await delay(300);
        await settleOneTrustAfterAction(window.location.hostname);
        return true;
      }

      return false;
    },
    Cookiebot: async (w, prefs) => {
      if (!w.Cookiebot) return false;
      const desiredState = buildCookiebotDesiredState(prefs);
      if (prefs.globalPreference === 'reject_all') {
        if (typeof w.Cookiebot.withdraw === 'function') {
          w.Cookiebot.withdraw();
        } else if (typeof w.Cookiebot.submitCustomConsent === 'function') {
          w.Cookiebot.submitCustomConsent(false, false, false);
        } else {
          return false;
        }
      } else {
        if (typeof w.Cookiebot.submitCustomConsent !== 'function') return false;
        w.Cookiebot.submitCustomConsent(
          desiredState.preferences,
          desiredState.statistics,
          desiredState.marketing,
        );
      }
      const verified = await waitForCookiebotConsentState(desiredState, 2500);
      if (!verified) return false;
      w.Cookiebot.hide?.();
      return prefs.globalPreference === 'custom' ? 'cmp_api:Cookiebot:custom' : 'cmp_api:Cookiebot';
    },
    UC_UI: async (w, prefs) => {
      const api = w.UC_UI;
      const method = prefs.globalPreference === 'custom'
        ? 'cmp_api:UC_UI:custom'
        : prefs.globalPreference === 'accept_all'
          ? 'cmp_api:UC_UI:accept_all'
          : 'cmp_api:UC_UI:reject_all';

      if (api) {
        if (prefs.globalPreference === 'custom') {
          const decisions = await buildUsercentricsServiceDecisions(api, prefs);
          if (decisions.length && canApplyUsercentricsServiceDecisions(api)) {
            dispatchUsercentricsPreHandle(method, prefs.globalPreference);
            if ((await applyUsercentricsServiceDecisions(api, decisions)) &&
                (await waitForUsercentricsServiceDecisions(api, decisions, 3000))) {
              return reportUsercentricsHandledAfterDismissal(api, method);
            }
          }
        } else {
          const accepted = prefs.globalPreference === 'accept_all';
          if (canApplyUsercentricsBulkConsent(api, accepted)) {
            dispatchUsercentricsPreHandle(method, prefs.globalPreference);
            if ((await applyUsercentricsBulkConsent(api, accepted)) &&
                (await waitForUsercentricsBulkConsent(api, accepted, 3000))) {
              return reportUsercentricsHandledAfterDismissal(api, method);
            }
          }
        }
      }

      return executeUsercentricsOfficialUiFlow(prefs, method);
    },
    Didomi: (w, prefs) => {
      if (!w.Didomi) return false;
      if (prefs.globalPreference === 'accept_all') {
        w.Didomi?.setUserAgreeToAll?.();
        startDidomiWallCleanupWatch();
        return true;
      }
      if (prefs.globalPreference !== 'custom') {
        w.Didomi?.setUserDisagreeToAll?.();
        startDidomiWallCleanupWatch();
        return true;
      }
      // Custom mode: was previously collapsed into setUserDisagreeToAll() above with
      // no per-purpose logic at all — confirmed live on elpais.com 2026-08-10 (user
      // report: Functional/Analytics on in the popup, but every purpose showed
      // "Disagree" on reopen). getPurposes()'s "iab" namespace entries are Didomi's
      // standardized TCF purpose slugs, identical across every Didomi TCF deployer
      // (confirmed via live API introspection), so this classification is generic,
      // not elpais.com-specific.
      return applyDidomiCustomConsent(w, prefs);
    },
    truste: (w, prefs) => {
      if (!w.truste?.eu?.bindMap) return false;
      w.truste.eu.bindMap.on = prefs.globalPreference === 'accept_all' ? '1' : '0';
      return true;
    },
    _axcb: (w, prefs) => {
      if (!Array.isArray(w._axcb)) return false;
      w._axcb.push((axeptio) => {
        if (prefs.globalPreference === 'accept_all') {
          axeptio?.acceptAll?.();
        } else {
          axeptio?.dismiss?.();
        }
      });
      return true;
    },
    _iub: (w, prefs) => {
      if (!w._iub?.cs) return false;
      if (prefs.globalPreference === 'accept_all') {
        w._iub.cs.api?.accept?.() ||
        w._iub.cs.acceptCookiesFull?.();
      } else {
        w._iub.cs.api?.reject?.() ||
        w._iub.cs.reject?.()      ||
        w._iub.cs.rejectCookies?.();
      }
      return true;
    },
    CookieScript: (w, prefs) => {
      const instance = w.CookieScript?.instance;

      if (prefs.globalPreference === 'accept_all') {
        if (!instance) return false;
        if (typeof instance.acceptAllAction !== 'function') return false;
        instance.acceptAllAction();
        return true;
      }

      if (prefs.globalPreference === 'custom') {
        return handleCookieScriptCustom(prefs);
      }

      if (!instance) return false;
      if (typeof instance.rejectAllAction !== 'function') return false;
      instance.rejectAllAction();
      return true;
    },
    privacyBanner: async (w, prefs) => {
      if (!w.privacyBanner) return false;
      if (!hasVisibleSelector(CMP_SELECTORS.privacyBanner ?? [])) return false;
      if (prefs.globalPreference === 'custom') return false;
      // Shares the per-page Shopify lock with the isolated-world handlers (see
      // claimShopifyFlow in dom-handler.js); without it all three clicked Decline and the
      // reject was counted twice.
      const token = claimShopifyFlowLock();
      if (!token) return false;
      let result;
      try {
        result = await runPrivacyBannerFlow(w, prefs);
      } catch (error) {
        releaseShopifyFlowLock(token);
        throw error;
      }
      if (!result) {
        releaseShopifyFlowLock(token);
        return result;
      }
      // A banner click returns at once, while Shopify is still closing the banner. Hold the
      // lock until it is gone so an isolated-world handler does not click it again, but do
      // not delay the result: the isolated side only waits a few seconds for it.
      void waitForDismissal(CMP_SELECTORS.privacyBanner ?? [], 7000)
        .catch(() => false)
        .finally(() => releaseShopifyFlowLock(token));
      return result;
    },
    Osano: async (w, prefs) => {
      const cm = w.Osano?.cm;
      if (!cm) return false;
      if (!hasVisibleSelector(OSANO_VISIBLE_SELECTORS)) return false;

      const desiredConsent = {
        marketing: Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false,
        personalization: Boolean(prefs.functional) || prefs.uncategorized === 'accept',
        analytics: Boolean(prefs.analytics),
        optOut: prefs.ccpaDoNotSell !== false,
      };

      if (!await openOsanoDrawer(cm)) return false;
      if (!(await waitForAnyVisible(OSANO_PREF_SELECTORS, 4000))) return false;
      if (!(await waitForOsanoControls(4000))) return false;

      const applyResults = [
        await setOsanoConsentControl(['MARKETING'], [/\btarget(?:ed|ing)? advertising\b/i, /\badvertising\b/i, /\bmarketing\b/i], desiredConsent.marketing),
        await setOsanoConsentControl(['PERSONALIZATION'], [/\bpersonali[sz]ation\b/i, /\bpreferences?\b/i, /\bfunctional\b/i], desiredConsent.personalization),
        await setOsanoConsentControl(['ANALYTICS'], [/\banalytics?\b/i, /\bmeasurement\b/i, /\bperformance\b/i], desiredConsent.analytics),
      ];

      let optOutResult = await setOsanoConsentControl(['OPT_OUT', 'CCPA'], [/\bdo not sell\b/i, /\bdo not sell or share\b/i, /\bccpa\b/i, /\bopt[\s-]?out\b/i], desiredConsent.optOut);
      if (optOutResult === null) {
        optOutResult = await openAndApplyOsanoDoNotSell(cm, desiredConsent.optOut);
      }
      applyResults.push(optOutResult);

      const appliedCount = applyResults.filter((value) => value !== null).length;
      if (appliedCount === 0 || applyResults.includes(false)) return false;

      if (!clickFirstVisible(OSANO_SAVE_SELECTORS)) return false;

      const verified = await waitForOsanoConsentState(cm, desiredConsent, 4000);
      if (!verified) return false;

      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: {
          method: prefs.globalPreference === 'custom'
            ? 'cmp_api:Osano:custom'
            : prefs.globalPreference === 'accept_all'
              ? 'cmp_api:Osano:accept_all'
              : 'cmp_api:Osano:reject_all',
        },
      }));
      return false;
    },
    Nike: async (w, prefs) => {
      if (!NIKE_CCPA_HOSTS.has(w.location.hostname)) return false;
      if (!/^\/(?:guest|member)\/settings\/do-not-share-my-data/.test(w.location.pathname)) return false;
      // Skip if we only have partial prefs (bootstrapped from dataset attribute).
      // Full prefs arrive via __emc_prefs__ and include ccpaDoNotSell.
      if (prefs.ccpaDoNotSell === undefined) return false;

      const checkbox = await waitForNikeCheckbox(6000);
      if (!checkbox) return false;

      // Only handle the opt-out direction (checking the "Do Not Share" box).
      // Checking the box triggers Nike's React onChange which sets ni_c=1PA=0 client-side.
      // Unchecking (opting back in) does not reliably update the server-side preference
      // cookie via automated DOM interaction; users who choose accept_all are left with
      // whatever server-side state Nike persisted from their last manual interaction.
      const shouldOptOut = prefs.ccpaDoNotSell !== false;
      if (shouldOptOut && !checkbox.checked) {
        setNikeCheckbox(checkbox);
        await new Promise((r) => setTimeout(r, 1000));
      }

      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: { method: 'cmp_api:Nike' },
      }));
      return false;
    },
    Truendo: async (w, prefs) => {
      if (!w.Truendo || typeof w.Truendo !== 'object') return false;
      if (!hasVisibleSelector(TRUENDO_VISIBLE_SELECTORS) && !document.cookie.includes('truendo_cmp=')) return false;
      if (prefs.globalPreference === 'custom' &&
          (prefs.functional === undefined || prefs.analytics === undefined || prefs.advertising === undefined)) {
        return false;
      }

      const desiredState = buildTruendoDesiredState(prefs);

      if (prefs.globalPreference === 'custom') {
        const currentState = readTruendoConsentState(w);
        applyTruendoApiToggle(w, currentState, desiredState, 'preferences', 'togglePreferences');
        applyTruendoApiToggle(w, currentState, desiredState, 'marketing', 'toggleMarketing');
        applyTruendoApiToggle(w, currentState, desiredState, 'statistics', 'toggleStatistics');
        applyTruendoApiToggle(w, currentState, desiredState, 'social_content', 'toggleContent');
        applyTruendoApiToggle(w, currentState, desiredState, 'social_sharing', 'toggleSharing');
        applyTruendoApiToggle(w, currentState, desiredState, 'add_features', 'addFeatures');
      } else if (prefs.globalPreference !== 'accept_all' && prefs.globalPreference !== 'reject_all') {
        return false;
      }

      // For accept_all / reject_all: call the Truendo SDK so it updates its internal
      // consent state for ALL categories. Without this the SDK's state doesn't change
      // and waitForTruendoConsentState times out. These calls do NOT freeze the page —
      // the freeze came solely from suppressTruendoSurface() manipulating DOM elements
      // that triggered Truendo's MutationObserver. SDK API calls are safe.
      if (prefs.globalPreference === 'accept_all') {
        try { if (typeof w.Truendo.acceptAllCookies === 'function') w.Truendo.acceptAllCookies(); } catch (_) {}
      } else if (prefs.globalPreference === 'reject_all') {
        try { if (typeof w.Truendo.acceptNecessaryCookiesOnly === 'function') w.Truendo.acceptNecessaryCookiesOnly(); } catch (_) {}
      }

      // Also write the cookie directly for belt-and-suspenders persistence.
      syncTruendoConsentCookie(desiredState);

      const verified = await waitForTruendoConsentState(w, desiredState, 4000);
      if (!verified) return false;

      // Do NOT call suppressTruendoSurface() — hiding the banner elements fires Truendo's
      // own MutationObserver, which can run heavy synchronous SDK code and freeze the page.
      // Instead reload: on the reloaded page Truendo reads the cookie, sees consent is set,
      // and never shows the banner.
      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: {
          method: prefs.globalPreference === 'custom'
            ? 'cmp_api:Truendo:custom'
            : prefs.globalPreference === 'accept_all'
              ? 'cmp_api:Truendo:accept_all'
              : 'cmp_api:Truendo:reject_all',
        },
      }));
      setTimeout(() => { try { location.reload(); } catch (_) {} }, 0);
      return true;
    },
    // Fides (ethyca/fides, open source). Live-confirmed 2026-08-09 on nytimes.com and
    // wired.com — both had drifted from Sourcepoint to Fides, which this codebase had no
    // handler for at all, so the CCPA/opt-out path silently fell back to heuristic.js's
    // generic text-match fallback (no category awareness, doesn't run for custom).
    //
    // window.Fides.updateConsent({ consent: { <notice_key>: boolean, ... } }) is the real,
    // documented API — confirmed live it synchronously updates window.Fides.consent and the
    // fides_consent cookie. Deliberately API-only, no DOM clicking: Fides' own banner buttons
    // call this same method internally, so a verified API call is more reliable than guessing
    // locale/theme-specific button selectors (and Fides frequently renders no visible banner
    // at all for a given visitor/geo — confirmed live: wired.com showed zero visible banner
    // elements for a default US session even though window.Fides was fully initialized).
    //
    // notice_key naming is NOT a stable vendor-wide convention — it's configured per deployer.
    // Confirmed live: nytimes.com uses a single combined "targeted_advertising_gpp_us_national"
    // notice (consent_mechanism: opt_out), while wired.com's default US session serves six
    // notices that are ALL consent_mechanism: "notice_only" (no real choice to make — pure
    // disclosures). Category mapping below is keyword-based against notice_key + name text,
    // not hardcoded per site, and skips notice_only entries entirely since there's nothing to
    // set for them.
    Fides: async (w, prefs) => {
      const fides = w.Fides;
      if (!fides?.initialized) return false;

      // TCF-enabled experiences (GDPR/EU) render a real, always-visible banner
      // (#fides-banner-container) plus a separate hidden-by-default modal
      // (#fides-modal) — confirmed live 2026-08-09 via a real DE VPN session on
      // both nytimes.com and wired.com after a user report that the banner stayed
      // up despite this handler reporting success. Root cause: updateConsent()
      // below correctly sets Fides.consent/tcf_purpose_consents/the fides_string
      // cookie (confirmed via network + cookie inspection), but that's a
      // completely separate concern from the banner's own visibility — only
      // Fides' own banner button click handlers resolve that. Must click the
      // real buttons for TCF experiences; the notice-level API alone silently
      // leaves the banner on screen.
      // A non-TCF banner_and_modal experience (lush.com/de/en, 2026-12-14) has
      // per-notice consent the API can set exactly, so custom and the
      // accept_all + ccpaDoNotSell hybrid take the API path below and then close
      // the banner, instead of collapsing into the banner's "Opt out of all".
      const wantsExactNotices = prefs.globalPreference === 'custom' ||
        (prefs.globalPreference === 'accept_all' && prefs.ccpaDoNotSell === true);
      if (hasFidesTcfBanner() && (isFidesTcfSite() || !wantsExactNotices)) {
        return await handleFidesTcfBanner(prefs);
      }

      // No banner/modal currently on screen. For a TCF-enabled site this can
      // mean Fides is trusting an existing decision cookie and will not show
      // the banner again on this or any future visit — confirmed live: after
      // Reject All was applied, switching the extension's own preference to
      // Accept All and revisiting produced zero visible banner and zero
      // re-applied consent. Identical in shape to the known OneTrust
      // "modal suppressed on return visit" gap syncOneTrustConsent() already
      // solves — same fix shape here via Fides.showModal().
      if (isFidesTcfSite()) {
        return await syncFidesTcfConsent(prefs);
      }

      const notices = fides.experience?.privacy_notices;
      if (!Array.isArray(notices) || notices.length === 0) return false;

      const actionable = notices.filter((n) => {
        if (!n?.notice_key || n.consent_mechanism === 'notice_only') return false;
        return classifyFidesNotice(n) !== null;
      });
      if (actionable.length === 0) return false;

      const current = fides.consent || {};
      const desired = {};
      for (const notice of actionable) {
        desired[notice.notice_key] = desiredFidesNoticeValue(classifyFidesNotice(notice), prefs);
      }
      const changed = actionable.some((n) => Boolean(current[n.notice_key]) !== desired[n.notice_key]);
      if (!changed) return false;

      try {
        fides.updateConsent({ consent: desired });
      } catch (_) {
        return false;
      }

      const verified = await waitForFidesConsentState(desired, 2000);
      if (!verified) return false;

      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: { method: prefs.globalPreference === 'custom' ? 'cmp_api:Fides:custom' : 'cmp_api:Fides' },
      }));
      // updateConsent() persists the choice but never hides Fides' own banner,
      // which can also be inserted a moment after Fides initializes (measured
      // ~140ms later on lush.com). Its close button only hides the UI; the
      // saved consent stays and the banner does not return on reload.
      await closeFidesBannerAfterApiConsent(3000);
      return false;
    },
    // Transcend Consent Manager (airgap.js). Confirmed live 2026-08-11 on
    // factsmgt.com (window.airgap + window.transcend, script served from
    // transcend-cdn.com/*/airgap.js) — no prior entry anywhere in this repo.
    //
    // window.airgap.optIn(purposeNames) / airgap.optOut(purposeNames) are the
    // real API calls Transcend's own banner buttons use internally (read
    // directly from the minified airgap.js source rather than guessed:
    // optOut = e=>vm(e,zh(!1)), optIn = e=>vm(e,zh(!0))). Deliberately
    // API-only, no DOM clicking: the visible banner renders inside a closed
    // shadow root attached to #transcend-consent-manager — confirmed live via
    // document.elementFromPoint() hit-testing the on-screen banner back to
    // that host element while el.shadowRoot, el.innerHTML, and a full-document
    // text search for the banner's own copy all reported it as empty/absent.
    // Declarative selector clicking (rules/cmps.json, dom-handler.js) cannot
    // reach this CMP's UI at all, unlike every other CMP in this file.
    //
    // Purpose names (Analytics/Functional/Advertising/SaleOfInfo/
    // FirstPartyAnalytics, read live via getPurposeTypes()) are a stable,
    // vendor-wide taxonomy baked into the airgap.js SDK itself — unlike
    // Fides' per-deployer notice_key, no keyword classification is needed,
    // just filtering to non-essential + configurable purposes.
    //
    // Custom mode is treated as a full reject, the same honest constraint
    // already documented for Sourcepoint's GDPR privacy manager and Fides'
    // TCF mode: mapping Transcend's purpose taxonomy onto this extension's
    // functional/analytics/advertising categories would need per-deployer
    // verification this codebase doesn't have yet for more than one site.
    //
    // Open verification gap (see docs/cmp-impact-map.md): on the one live
    // site tested, this script was served from a /cm-test/ (staging) CDN
    // path, airgap.getRegimes()/getPurposes() both returned {} (no active
    // privacy regime bound to the session), and every optOut()/optIn() call
    // logged "airgap.setConsent(): Authorization proof is untrusted" without
    // changing getConsent() — so real end-to-end persistence has not been
    // confirmed live yet. This handler honestly returns false rather than
    // report success when the state doesn't verifiably change, same as every
    // other handler in this file.
    Transcend: async (w, prefs) => {
      const airgap = w.airgap;
      if (!airgap?.initialized) return false;

      let purposeTypes;
      try {
        purposeTypes = airgap.getPurposeTypes?.();
      } catch (_) {
        return false;
      }
      if (!purposeTypes || typeof purposeTypes !== 'object') return false;

      const configurablePurposes = Object.keys(purposeTypes).filter((name) => {
        const p = purposeTypes[name];
        return p && p.configurable && !p.essential;
      });
      if (!configurablePurposes.length) return false;

      const wantsAcceptAll = prefs.globalPreference === 'accept_all' && prefs.ccpaDoNotSell !== true;
      const desired = {};
      for (const name of configurablePurposes) desired[name] = wantsAcceptAll;

      try {
        if (wantsAcceptAll) {
          airgap.optIn(configurablePurposes);
        } else {
          airgap.optOut(configurablePurposes);
        }
      } catch (_) {
        return false;
      }

      const verified = await waitForTranscendConsentState(desired, 2000);
      if (!verified) return false;

      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: {
          method: prefs.globalPreference === 'custom'
            ? 'cmp_api:Transcend:custom_as_reject'
            : `cmp_api:Transcend:${wantsAcceptAll ? 'accept_all' : 'reject_all'}`,
        },
      }));
      return false;
    },
    // Transcend Consent Manager (airgap.js). Confirmed live 2026-08-11 on
    // factsmgt.com (window.airgap + window.transcend, script served from
    // transcend-cdn.com/*/airgap.js) — no prior entry anywhere in this repo.
    //
    // window.airgap.optIn(purposeNames) / airgap.optOut(purposeNames) are the
    // real API calls Transcend's own banner buttons use internally (read
    // directly from the minified airgap.js source rather than guessed:
    // optOut = e=>vm(e,zh(!1)), optIn = e=>vm(e,zh(!0))). Deliberately
    // API-only, no DOM clicking: the visible banner renders inside a closed
    // shadow root attached to #transcend-consent-manager — confirmed live via
    // document.elementFromPoint() hit-testing the on-screen banner back to
    // that host element while el.shadowRoot, el.innerHTML, and a full-document
    // text search for the banner's own copy all reported it as empty/absent.
    // Declarative selector clicking (rules/cmps.json, dom-handler.js) cannot
    // reach this CMP's UI at all, unlike every other CMP in this file.
    //
    // Purpose names (Analytics/Functional/Advertising/SaleOfInfo/
    // FirstPartyAnalytics, read live via getPurposeTypes()) are a stable,
    // vendor-wide taxonomy baked into the airgap.js SDK itself — unlike
    // Fides' per-deployer notice_key, no keyword classification is needed,
    // just filtering to non-essential + configurable purposes.
    //
    // Custom mode is treated as a full reject, the same honest constraint
    // already documented for Sourcepoint's GDPR privacy manager and Fides'
    // TCF mode: mapping Transcend's purpose taxonomy onto this extension's
    // functional/analytics/advertising categories would need per-deployer
    // verification this codebase doesn't have yet for more than one site.
    //
    // Open verification gap (see docs/cmp-impact-map.md): on the one live
    // site tested, this script was served from a /cm-test/ (staging) CDN
    // path, airgap.getRegimes()/getPurposes() both returned {} (no active
    // privacy regime bound to the session), and every optOut()/optIn() call
    // logged "airgap.setConsent(): Authorization proof is untrusted" without
    // changing getConsent() — so real end-to-end persistence has not been
    // confirmed live yet. This handler honestly returns false rather than
    // report success when the state doesn't verifiably change, same as every
    // other handler in this file.
    Transcend: async (w, prefs) => {
      const airgap = w.airgap;
      if (!airgap?.initialized) return false;

      let purposeTypes;
      try {
        purposeTypes = airgap.getPurposeTypes?.();
      } catch (_) {
        return false;
      }
      if (!purposeTypes || typeof purposeTypes !== 'object') return false;

      const configurablePurposes = Object.keys(purposeTypes).filter((name) => {
        const p = purposeTypes[name];
        return p && p.configurable && !p.essential;
      });
      if (!configurablePurposes.length) return false;

      const wantsAcceptAll = prefs.globalPreference === 'accept_all' && prefs.ccpaDoNotSell !== true;
      const desired = {};
      for (const name of configurablePurposes) desired[name] = wantsAcceptAll;

      try {
        if (wantsAcceptAll) {
          airgap.optIn(configurablePurposes);
        } else {
          airgap.optOut(configurablePurposes);
        }
      } catch (_) {
        return false;
      }

      const verified = await waitForTranscendConsentState(desired, 2000);
      if (!verified) return false;

      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: {
          method: prefs.globalPreference === 'custom'
            ? 'cmp_api:Transcend:custom_as_reject'
            : `cmp_api:Transcend:${wantsAcceptAll ? 'accept_all' : 'reject_all'}`,
        },
      }));
      return false;
    },
  };

  // ── Didomi custom-consent purpose classification ────────────────────────────
  // These IDs are Didomi's own standardized slugs for the IAB TCF v2.2 purposes
  // (namespace: 'iab' in getPurposes()'s output) — confirmed live via VPN on
  // elpais.com 2026-08-10 (Object.keys(Didomi.getPurposes())). They are stable
  // across every Didomi TCF deployment, not specific to any one site, since
  // Didomi's SDK bundle assigns them, not the deployer. Follows the same
  // 'personalization' (no "ad" qualifier) => functional convention already used
  // elsewhere in this codebase (see main.js/dom-handler.js's 'personalization'
  // label mappings) rather than lumping content personalization in with ads.
  const DIDOMI_ADVERTISING_PURPOSE_IDS = new Set([
    'select_basic_ads', 'create_ads_profile', 'select_personalized_ads',
    'measure_ad_performance', 'geolocation_data', 'device_characteristics',
    // 'cookies_marketing'/'cookies_social' are Didomi's own standard vendor-category
    // IDs (a separate, non-TCF grouping scheme it also exposes alongside the IAB
    // purposes) — confirmed live alongside 'cookies_analytics' on elpais.com
    // 2026-08-10. No dedicated 'social' bucket exists in our four-category model;
    // social widgets/trackers default to the advertising gate rather than falling
    // through to the uncategorized fallback, since that's the more privacy-correct
    // default when advertising is off.
    'cookies_marketing', 'cookies_social',
  ]);
  const DIDOMI_ANALYTICS_PURPOSE_IDS = new Set([
    'measure_content_performance', 'market_research', 'improve_products', 'cookies_analytics',
  ]);
  const DIDOMI_FUNCTIONAL_PURPOSE_IDS = new Set([
    'cookies', 'create_content_profile', 'select_personalized_content', 'use_limited_data_to_select_content',
  ]);
  // Fallback text patterns for purpose IDs that are neither the standard IAB
  // slugs nor the standard Didomi vendor-category IDs above (i.e. genuinely
  // deployer-custom, e.g. El País/PRISA's 'data_sharing'/'data_sharing_web') —
  // same spirit as FIDES_ADVERTISING_RE.
  const DIDOMI_CUSTOM_ADVERTISING_RE = /adverti|marketing|\bsocial\b|\bads?\b|\bad_|_ad\b|\bsale\b|\bsell(?:ing)?\b|data_sharing|shar(?:e|ing)[\s\S]{0,20}data/i;
  const DIDOMI_CUSTOM_ANALYTICS_RE = /analytic|performance|measur|statistic/i;
  const DIDOMI_CUSTOM_FUNCTIONAL_RE = /functional|preference|personalization/i;

  function classifyDidomiPurpose(purposeId) {
    if (DIDOMI_ADVERTISING_PURPOSE_IDS.has(purposeId)) return 'advertising';
    if (DIDOMI_ANALYTICS_PURPOSE_IDS.has(purposeId)) return 'analytics';
    if (DIDOMI_FUNCTIONAL_PURPOSE_IDS.has(purposeId)) return 'functional';
    if (DIDOMI_CUSTOM_ADVERTISING_RE.test(purposeId)) return 'advertising';
    if (DIDOMI_CUSTOM_ANALYTICS_RE.test(purposeId)) return 'analytics';
    if (DIDOMI_CUSTOM_FUNCTIONAL_RE.test(purposeId)) return 'functional';
    return 'uncategorized';
  }

  function desiredDidomiPurposeValue(bucket, prefs) {
    switch (bucket) {
      case 'advertising': return Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;
      case 'analytics': return Boolean(prefs.analytics);
      case 'functional': return Boolean(prefs.functional) || prefs.uncategorized === 'accept';
      default: return prefs.uncategorized === 'accept';
    }
  }

  // Applies real per-purpose granular consent for Didomi's custom mode via the
  // documented setUserConsentStatusForAll(enabledPurposeIds, disabledPurposeIds,
  // enabledVendorIds, disabledVendorIds) API — confirmed live via
  // fn.toString() introspection 2026-08-10 that this (not the deprecated
  // 3-arg setUserConsentStatus) is Didomi's current non-deprecated entry
  // point (it calls ConsentService.setUserConsentStatus directly). Purpose 1
  // ('cookies', strictly-necessary-adjacent storage) always lands in the
  // functional bucket, matching the "purpose 1: always grant" convention used
  // elsewhere in this codebase (tcf-interceptor.js's purposeBits()). Vendor
  // arrays are intentionally left empty — this codebase doesn't model
  // individual ad-tech vendors (same accepted limitation as the TCF core
  // string built in tcf-interceptor.js), so only purpose-level granularity is
  // attempted here, consistent with the Fides TCF custom-mode boundary the
  // user already reviewed and accepted for this same class of gap.
  function applyDidomiCustomConsent(w, prefs) {
    const didomi = w.Didomi;
    if (typeof didomi?.setUserConsentStatusForAll !== 'function' || typeof didomi?.getPurposes !== 'function') {
      return false;
    }
    let rawPurposes;
    try {
      rawPurposes = didomi.getPurposes();
    } catch (_) {
      return false;
    }
    const purposeIds = rawPurposes && typeof rawPurposes === 'object' ? Object.keys(rawPurposes) : [];
    if (purposeIds.length === 0) return false;

    const enabled = [];
    const disabled = [];
    for (const id of purposeIds) {
      const bucket = classifyDidomiPurpose(id);
      (desiredDidomiPurposeValue(bucket, prefs) ? enabled : disabled).push(id);
    }

    try {
      didomi.setUserConsentStatusForAll(enabled, disabled, [], []);
    } catch (_) {
      return false;
    }

    // Unlike setUserAgreeToAll()/setUserDisagreeToAll(), this API-level call does
    // NOT dismiss Didomi's own notice/preferences UI on its own — confirmed live
    // 2026-08-10: #didomi-notice stayed visible 8+ seconds after a correct
    // setUserConsentStatusForAll() call with no explicit hide. Same class of gap
    // already fixed for Fides this session (consent applied underneath, banner
    // never actually leaves the screen). Mirrors the existing
    // `w.Cookiebot.hide?.()` pattern in this file.
    try { didomi.notice?.hide?.(); } catch (_) {}
    try { didomi.preferences?.hide?.(); } catch (_) {}
    startDidomiWallCleanupWatch();

    return true;
  }

  // ── Didomi/PRISA leftover backdrop cleanup ──────────────────────────────────
  // `#acceptationCMPWall.cmp-overlay` is PRISA's own CMP-integration wrapper
  // around the raw Didomi SDK (loaded from cmp.prisa.com, separate from Didomi's
  // own #didomi-popup/#didomi-notice) — confirmed live on elpais.com 2026-08-11
  // via a real user screenshot showing it stuck full-viewport
  // (pointer-events: auto, z-index: 5000, aria-hidden="false") well after
  // Didomi's own popup was already gone. It's normally transient (self-clears
  // ~1s after Didomi resolves in most runs, confirmed via repeated live
  // reproduction), but not reliably so — hence the watch loop below rather than
  // a single fire-and-forget hide. It's an empty div (no modal content of its
  // own), unlike the site's real subscription paywall, so clearing it once
  // Didomi's consent flow has resolved doesn't touch anything the user actually
  // needs to see or interact with.
  const DIDOMI_WALL_SELECTOR = '#acceptationCMPWall.cmp-overlay';
  const DIDOMI_WALL_CLEANUP_WATCH_MS = 8000;
  let _didomiWallCleanupObserver = null;
  let _didomiWallCleanupTimer = null;

  function closeDidomiLeftoverWall() {
    const wall = document.querySelector(DIDOMI_WALL_SELECTOR);
    if (!wall) return;
    wall.remove();
    // PRISA's own wall script also locks page scroll while this backdrop is
    // shown, via a 'cmp-scroll-lock' class on <body> (confirmed live 2026-08-11:
    // after the wall div itself was removed, the page remained unscrollable,
    // and the user confirmed the exact class name from live DOM inspection) —
    // normally undone by their own close handler, but since we remove the
    // backdrop directly instead of going through that handler, the scroll lock
    // is left behind. 'scroll-lock' is also cleared as a generic fallback in
    // case another PRISA property names it differently; the inline-style branch
    // covers a direct-style lock instead of a class-based one.
    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      el.classList?.remove('scroll-lock', 'cmp-scroll-lock');
      if (el.style?.overflow === 'hidden') el.style.overflow = '';
    }
  }

  function startDidomiWallCleanupWatch() {
    closeDidomiLeftoverWall();
    try { _didomiWallCleanupObserver?.disconnect(); } catch (_) {}
    try { clearTimeout(_didomiWallCleanupTimer); } catch (_) {}
    const root = document.body ?? document.documentElement;
    if (root) {
      _didomiWallCleanupObserver = new MutationObserver(() => closeDidomiLeftoverWall());
      try {
        _didomiWallCleanupObserver.observe(root, { childList: true, subtree: true });
      } catch (_) {}
    }
    try {
      _didomiWallCleanupTimer = setTimeout(() => {
        try { _didomiWallCleanupObserver?.disconnect(); } catch (_) {}
        _didomiWallCleanupObserver = null;
        _didomiWallCleanupTimer = null;
      }, DIDOMI_WALL_CLEANUP_WATCH_MS);
    } catch (_) {}
  }

  const FIDES_ESSENTIAL_RE = /essential|necessary|strictly required/i;
  const FIDES_ADVERTISING_RE = /adverti|marketing|target.{0,15}ad|\bsale\b|\bsell(?:ing)?\b|shar(?:e|ing)[\s\S]{0,20}(personal|data)|\bgpp\b.*\bus\b|\bccpa\b/i;
  const FIDES_ANALYTICS_RE = /analytic|performance|measur/i;
  const FIDES_FUNCTIONAL_RE = /functional/i;

  // Returns null for notices that should never be touched (essential/necessary — no real
  // choice regardless of what consent_mechanism the site declared), otherwise one of our
  // four category buckets. 'uncategorized' is the fallback for anything unrecognized, same
  // as every other CMP integration in this codebase.
  function classifyFidesNotice(notice) {
    const text = `${notice.notice_key || ''} ${notice.name || ''}`;
    if (FIDES_ESSENTIAL_RE.test(text)) return null;
    if (FIDES_ADVERTISING_RE.test(text)) return 'advertising';
    if (FIDES_ANALYTICS_RE.test(text)) return 'analytics';
    if (FIDES_FUNCTIONAL_RE.test(text)) return 'functional';
    return 'uncategorized';
  }

  function desiredFidesNoticeValue(bucket, prefs) {
    switch (bucket) {
      case 'advertising': return Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;
      case 'analytics': return Boolean(prefs.analytics);
      case 'functional': return Boolean(prefs.functional) || prefs.uncategorized === 'accept';
      default: return prefs.uncategorized === 'accept';
    }
  }

  async function waitForFidesConsentState(desired, timeoutMs = 2000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = window.Fides?.consent || {};
      if (Object.entries(desired).every(([key, value]) => Boolean(current[key]) === value)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  // Transcend's per-purpose consent value is tri-state ("Auto" | true | false),
  // not a plain boolean like Fides' — strict equality against the desired
  // boolean (rather than Boolean(current[key])) is required so an unresolved
  // "Auto" value is correctly treated as "not yet verified" instead of
  // coercing to true and false-positively matching a desired `true`.
  async function waitForTranscendConsentState(desired, timeoutMs = 2000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = window.airgap?.getConsent?.()?.purposes || {};
      if (Object.entries(desired).every(([key, value]) => current[key] === value)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  // ── Fides TCF (GDPR/EU) banner + modal ──────────────────────────────────────
  // Both container ids are Fides' own framework markup (same JS bundle across
  // deployers), not site-branded — confirmed identical on nytimes.com and
  // wired.com. #fides-overlay/#fides-overlay-wrapper are non-visual wrappers
  // with a permanent 0x0 rect even while their fixed-positioned children
  // render normally — never check those directly for visibility.
  const FIDES_BANNER_REJECT_ALL_SEL = '#fides-banner-container .fides-reject-all-button';
  const FIDES_BANNER_ACCEPT_ALL_SEL = '#fides-banner-container .fides-accept-all-button';
  const FIDES_BANNER_MANAGE_PREFERENCES_SEL = '#fides-banner-container .fides-manage-preferences-button';
  const FIDES_MODAL_REJECT_ALL_SEL = '#fides-modal .fides-reject-all-button';
  const FIDES_MODAL_ACCEPT_ALL_SEL = '#fides-modal .fides-accept-all-button';

  function hasFidesTcfBanner() {
    return !!document.querySelector('#fides-banner-container, #fides-modal');
  }

  // Fides slides its banner off-screen (a CSS transform, not display:none or
  // removal) as its close animation — confirmed live: getBoundingClientRect()
  // still reports a full-size box (e.g. 1280x360) positioned below the
  // viewport (top: 900 in a 720px-tall viewport). The shared isVisible()
  // helper elsewhere in this file only checks box size/display/visibility,
  // not viewport position, so it would misreport this as still visible — this
  // check is intentionally local to Fides rather than changing that shared
  // helper (used by every other CMP handler in this file).
  function isFidesElementOnScreen(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
  }

  function tryClickFidesButton(selector) {
    const el = document.querySelector(selector);
    if (!el || !isFidesElementOnScreen(el)) return false;
    dispatchSyntheticClick(el);
    return true;
  }

  async function waitForFidesModalOpen(timeoutMs = 2000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const modal = document.querySelector('#fides-modal');
      if (isFidesElementOnScreen(modal)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  // Confirmed live on ethyca.com 2026-08-11: our MutationObserver-driven retry
  // fires the instant the banner container is inserted into the DOM, but the
  // banner then slides into view via its own opening animation (mirroring the
  // already-known closing slide-out) — isFidesElementOnScreen() correctly
  // reports "not on screen yet" at that first instant (confirmed via a debug
  // log: the click attempt ran and failed within the same second the banner
  // appeared). Unlike the closing case, nothing else reliably re-triggers a
  // retry once the animation finishes (a pure CSS/attribute change doesn't
  // necessarily fire the childList-only MutationObserver watching for CMP
  // handling elsewhere in this file), so without this wait the banner could be
  // left permanently unhandled after a single too-early attempt.
  async function waitForFidesElementOnScreen(selector, timeoutMs = 1500) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (isFidesElementOnScreen(document.querySelector(selector))) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  async function waitForFidesTcfDismissal(timeoutMs = 3000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const bannerGone = !isFidesElementOnScreen(document.querySelector('#fides-banner-container'));
      const modalGone = !isFidesElementOnScreen(document.querySelector('#fides-modal'));
      if (bannerGone && modalGone) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  // The banner/modal visually disappearing (waitForFidesTcfDismissal above)
  // happens BEFORE Fides finishes internally computing and persisting the
  // full TCF consent decision — confirmed live via a real race: reopening
  // "Your Privacy Choices" immediately after Accept All dismissed showed only
  // 2 of 29 toggles correctly checked; waiting 300ms+ first showed all 29
  // correct. `FidesUpdated` is the real completion signal — confirmed live it
  // fires ~500-600ms after the click, consistently, well after visual
  // dismissal. Must listen for it *before* clicking (not after), since it can
  // fire faster than the time it takes to set up a listener afterward.
  function waitForFidesUpdatedEvent(timeoutMs = 3000) {
    return new Promise((resolve) => {
      let settled = false;
      const handler = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener('FidesUpdated', handler);
        resolve(true);
      };
      window.addEventListener('FidesUpdated', handler);
      setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener('FidesUpdated', handler);
        resolve(false);
      }, timeoutMs);
    });
  }

  // Confirmed live that Fides deployments vary in what the always-visible
  // banner offers directly: nytimes.com shows Reject All / Accept All /
  // Manage Preferences all on the simple banner; wired.com's simple banner
  // offers only Accept All + "Your Privacy Choices" — the real Reject All
  // control only exists inside the modal opened from there. Both are handled
  // by the same escalation logic rather than a per-site branch.
  //
  // Custom and the accept_all + ccpaDoNotSell hybrid would need granular
  // per-purpose toggling inside the modal, which this codebase does not yet
  // implement for Fides' TCF UI — same honest constraint already documented
  // for Sourcepoint's GDPR privacy manager on spiegel.de ("Custom currently
  // behaves the same as Reject All ... honest full-reject remains the safer
  // default rather than a granular selection that can't be verified as
  // actually saved"). Treated as a full reject here for the same reason.
  function fidesTcfMethodFor(wantsFullAccept, prefs) {
    if (wantsFullAccept) return 'cmp_api:Fides:tcf_accept_all';
    if (prefs.globalPreference === 'custom') return 'cmp_api:Fides:tcf_custom_as_reject';
    return 'cmp_api:Fides:tcf_reject_all';
  }

  // Tries the direct button on the always-visible banner first, and only
  // opens the modal via "Manage Preferences" if the banner has no direct
  // option — confirmed live this varies by deployer (nytimes.com shows
  // Reject All directly; wired.com does not). Returns true if a button was
  // actually clicked, independent of whether the overlay went on to dismiss.
  async function clickFidesBannerOrModalButton(wantsFullAccept) {
    const bannerSelector = wantsFullAccept ? FIDES_BANNER_ACCEPT_ALL_SEL : FIDES_BANNER_REJECT_ALL_SEL;
    const modalSelector = wantsFullAccept ? FIDES_MODAL_ACCEPT_ALL_SEL : FIDES_MODAL_REJECT_ALL_SEL;

    await waitForFidesElementOnScreen(bannerSelector, 1500);
    if (tryClickFidesButton(bannerSelector)) return true;
    if (!tryClickFidesButton(FIDES_BANNER_MANAGE_PREFERENCES_SEL)) return false;
    if (!(await waitForFidesModalOpen(2000))) return false;
    return tryClickFidesButton(modalSelector);
  }

  // Clicks directly inside an already-open modal — used by the proactive
  // resync below, which opens the modal itself via Fides.showModal() rather
  // than starting from a visible banner.
  function clickFidesModalButton(wantsFullAccept) {
    return tryClickFidesButton(wantsFullAccept ? FIDES_MODAL_ACCEPT_ALL_SEL : FIDES_MODAL_REJECT_ALL_SEL);
  }

  // Custom and the accept_all + ccpaDoNotSell hybrid would need granular
  // per-purpose toggling inside the modal, which this codebase does not yet
  // implement for Fides' TCF UI — same honest constraint already documented
  // for Sourcepoint's GDPR privacy manager on spiegel.de ("Custom currently
  // behaves the same as Reject All ... honest full-reject remains the safer
  // default rather than a granular selection that can't be verified as
  // actually saved"). Treated as a full reject here for the same reason.
  async function handleFidesTcfBanner(prefs) {
    const wantsFullAccept = prefs.globalPreference === 'accept_all' && prefs.ccpaDoNotSell !== true;
    // Start listening before clicking — FidesUpdated can fire faster than
    // the time it would take to attach a listener after the click resolves.
    const updatedPromise = waitForFidesUpdatedEvent(3000);
    if (!(await clickFidesBannerOrModalButton(wantsFullAccept))) return false;
    await updatedPromise;
    if (!(await waitForFidesTcfDismissal(3000))) return false;

    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method: fidesTcfMethodFor(wantsFullAccept, prefs) },
    }));
    return false;
  }

  // After an API-only save the banner is still Fides' own pending prompt. The
  // user path that ends it without changing anything is "Manage preferences" ->
  // the modal (which renders the consent just saved) -> "Save"; confirmed live on
  // lush.com/de/en that the modal shows the saved toggles and the choice survives a
  // reload. Single native clicks: the shared synthetic click fires twice, which
  // can open and immediately re-close the modal. Falls back to the banner's X.
  async function closeFidesBannerAfterApiConsent(timeoutMs) {
    if (!(await waitForFidesElementOnScreen('#fides-banner-container', timeoutMs))) return false;
    // The container counts as on screen while it is still sliding in; its buttons
    // only become clickable once they are inside the viewport (confirmed live).
    await waitForFidesElementOnScreen(FIDES_BANNER_MANAGE_PREFERENCES_SEL, 2000);
    const nativeClick = (selector) => {
      const el = document.querySelector(selector);
      if (!el || !isFidesElementOnScreen(el)) return false;
      try { el.click(); return true; } catch (_) { return false; }
    };
    if (nativeClick(FIDES_BANNER_MANAGE_PREFERENCES_SEL) &&
        await waitForFidesElementOnScreen('#fides-modal .fides-save-button', 2000) &&
        nativeClick('#fides-modal .fides-save-button') &&
        await waitForFidesTcfDismissal(3000)) {
      return true;
    }
    nativeClick('#fides-banner-container .fides-close-button');
    return waitForFidesTcfDismissal(3000);
  }

  function isFidesTcfSite() {
    return window.Fides?.options?.tcfEnabled === true;
  }

  // Proactive resync for TCF sites that show no banner/modal on this page —
  // confirmed live this is not "nothing to do", it's Fides trusting an
  // existing decision cookie and never re-prompting, even after the user
  // changes their preference in our popup. Gated on Fides.fides_string
  // already being set (a real prior decision exists) so this never fires on
  // a genuine first-time visitor and races the organic banner Fides is about
  // to render on its own. Gated on a per-hostname, per-preference-signature
  // sessionStorage marker so a matching preference only forces the modal
  // open once per browsing session, not on every single page view —
  // Fides.showModal() is visibly disruptive (a real modal flash), unlike
  // OneTrust/Guardian's silent API-only proactive syncs, so this must not
  // repeat once the current preference is confirmed applied. Deliberately
  // does not report/count via reportAction, matching the same precedent —
  // an ordinary return visit re-syncing an already-changed preference is not
  // a fresh user action worth cluttering the activity log with.
  async function syncFidesTcfConsent(prefs) {
    if (typeof window.Fides?.showModal !== 'function') return false;
    if (!window.Fides?.fides_string) return false;

    const signature = `${prefs.globalPreference}:${prefs.ccpaDoNotSell === true}`;
    const storageKey = `emc:fides:tcf:synced:${window.location.hostname}`;
    let stored = null;
    try { stored = sessionStorage.getItem(storageKey); } catch (_) {}
    if (stored === signature) return false;

    const wantsFullAccept = prefs.globalPreference === 'accept_all' && prefs.ccpaDoNotSell !== true;
    try {
      window.Fides.showModal();
    } catch (_) {
      return false;
    }
    if (!(await waitForFidesModalOpen(2000))) return false;
    const updatedPromise = waitForFidesUpdatedEvent(3000);
    if (!clickFidesModalButton(wantsFullAccept)) return false;
    await updatedPromise;
    if (!(await waitForFidesTcfDismissal(3000))) return false;

    try { sessionStorage.setItem(storageKey, signature); } catch (_) {}
    return false;
  }

  const CMP_SELECTORS = {
    OneTrust: [...ONETRUST_VISIBLE_SELECTORS],
    Cookiebot: ['#CybotCookiebotDialog', '#cookiebanner'],
    UC_UI: ['#usercentrics-cmp-ui', '#usercentrics-root', "[data-testid='uc-banner']"],
    Didomi: ['#didomi-popup', '#didomi-notice'],
    truste: ['#truste-consent-track', '.truste_overlay'],
    _axcb: ['#axeptio_overlay', '.axeptio_widget'],
    _iub: ['#iubenda-cs-banner', '.iubenda-cs-content', '.iubenda-cs-reject-btn', '.iubenda-cs-accept-btn'],
    CookieScript: [
      '#cookiescript_injected',
      '#cookiescript_injected_wrapper',
      '#cookiescript_checkboxes',
      '#cookiescript_accept',
      '#cookiescript_reject',
      '#cookiescript_save',
    ],
    Osano: OSANO_VISIBLE_SELECTORS,
    // Best-effort — confirmed live via nytimes.com only (fides-reject-all-button,
    // .fides-banner-button classes). No visible banner was observed for any actionable
    // notice in this session's live testing, so this list is not yet fully verified against
    // a real rendered banner; the handler itself is API-only and does not depend on it.
    Fides: ['[id^="fides-"]', '[class*="fides-banner"]', '[class*="fides-overlay"]', '[class*="fides-modal"]'],
    privacyBanner: [
      '#shopify-pc__banner',
      '.shopify-pc__banner__dialog',
      '#shopify-pc__prefs',
      '#shopify-pc__prefs__dialog',
      '.shopify-pc__prefs__dialog',
      '#privacy-cookie-banner',
      '#privacy-preferences-modal',
      '#shopify-pc__prefs__header-save',
      '#shopify-pc__banner__btn-manage-prefs',
      '#privacy-preferences-save-button',
      '#privacy-banner-manage-preferences-button',
    ],
    Nike: [],
    Truendo: TRUENDO_VISIBLE_SELECTORS,
  };
  const LEADERS_ISLAND_USERCENTRICS_HOSTS = new Set([
    'leadersisland.com',
    'www.leadersisland.com',
  ]);

  const HOST_RESTRICTIONS = {
    'www.repubblica.it': {
      reject_all: ['_iub'],
      custom: ['_iub'],
    },
    'www.ft.com': {
      reject_all: ['OneTrust'],
      custom: ['OneTrust'],
      accept_all: ['OneTrust'],
    },
    'www.euronews.com': {
      reject_all: ['Didomi'],
      custom: ['Didomi'],
      accept_all: ['Didomi'],
    },
    // Itaú shows its own banner over a hidden OneTrust one; see handleItau in main.js.
    'www.itau.com.br': {
      reject_all: ['OneTrust'],
      custom: ['OneTrust'],
      accept_all: ['OneTrust'],
    },
    'www.lemonde.fr': {
      reject_all: ['OneTrust', '_iub'],
      custom: ['OneTrust', '_iub'],
    },
  };

  let _prefs = null;
  let _handled = false;
  let _trying = false;
  let _debounceTimer = null;
  let _proactiveSynced = false;
  let _guardianProactiveSynced = false;
  // Some OneTrust CCPA deployments (e.g. marriott.com) never show an on-screen banner
  // for a normal US visit — the only surface is a persistent footer opener like
  // "Your Privacy Choices"/"Tracking Preferences" (#ot-sdk-btn) that OneTrust renders
  // on every page regardless of consent state. handleOneTrustPrivacyCenterReject/Accept
  // treat that opener's mere DOM presence as reason enough to proactively click it open
  // and drive the reject/accept flow, since it's the only mechanism available to apply
  // ccpaDoNotSell on these hosts.
  //
  // Two things went wrong with an earlier version of this fix, both found live:
  //  1. A hard one-shot "only ever try once" guard broke cnbc.com, which also opens a
  //     fully-hidden surface but genuinely needs a later retry to succeed (its first
  //     proactive attempt can lose a race with the page's own hydration).
  //  2. A time-based cooldown between reopens (reverted along with the above) still
  //     didn't fix marriott.com itself: a busy/slow page (live search results,
  //     continuous personalization DOM churn) can make `commitOneTrustPreferenceProfile`
  //     force-hide the visibly-opened surface (`settleOneTrustAfterAction`'s fallback,
  //     which only checks that *some* OptanonConsent cookie exists, not that the groups
  //     we asked for actually match) *before* its own group-verification check has a
  //     chance to pass — so the popup visibly "closes" (looking like success) while the
  //     function still correctly returns `false` internally, and the next scheduled
  //     retry has no choice but to re-click the footer opener and show real, on-page UI
  //     again, since we'd already hidden the previous one. Every subsequent attempt pays
  //     that same "reopen visible UI" cost even though the only thing that actually
  //     needs to keep retrying is the invisible API call.
  //
  // Fix: once a hidden surface has been opened once and its real category structure
  // discovered (`oneTrustCategoryEntries()` returned rows), cache that structure and
  // retry purely via `window.OneTrust.UpdateConsent` on every later attempt — no DOM
  // click, nothing shown to the user — exactly like the existing `syncOneTrustConsent()`
  // silent-resync path elsewhere in this file. The visible open/close a user can ever
  // see is capped at once per page load; everything after that is invisible retries
  // until the cookie actually reflects the requested state (or the page gives up).
  let _oneTrustHiddenSurfaceCategoryEntries = null;

  // Retries applying consent for a previously-discovered hidden OneTrust surface purely
  // via the API — no DOM interaction, so it can be called on every scheduled check
  // without ever showing the user anything. Returns true only once the cookie actually
  // reflects the requested category states.
  async function retryOneTrustHiddenSurfaceSilently(method, prefs) {
    const entries = _oneTrustHiddenSurfaceCategoryEntries;
    const updateConsent = window.OneTrust?.UpdateConsent;
    if (!entries?.length || typeof updateConsent !== 'function') return false;

    const expectedGroups = {};
    for (const entry of entries) {
      const nextState = desiredOneTrustEntryState(entry, prefs);
      if (nextState === null) continue;
      expectedGroups[entry.id] = nextState;
      try { updateConsent('Category', `${entry.id}:${nextState ? '1' : '0'}`); } catch (_) {}
    }
    if (!Object.keys(expectedGroups).length) return false;
    if (!(await waitForOneTrustConsentGroups(expectedGroups, 1500))) return false;

    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', { detail: { method } }));
    return true;
  }
  let _lastTrustedClick = 0;
  let _usercentricsHostObserver = null;
  let _usercentricsShadowRoots = new WeakSet();
  let _usercentricsAttemptTimer = null;
  let _usercentricsPendingAction = null;
  let _usercentricsEventListenerInstalled = false;

  // Track user-initiated interactions so we don't auto-dismiss preference centers
  // the user intentionally opened via footer links or similar controls.
  document.addEventListener('click', (e) => {
    if (e.isTrusted) _lastTrustedClick = Date.now();
  }, { capture: true, passive: true });

  function userClickedRecently() {
    return _lastTrustedClick > 0 && Date.now() - _lastTrustedClick < 2000;
  }

  async function tryHandlers() {
    if (_handled || !_prefs) return;
    if (userClickedRecently()) return;
    if (!hasCompleteCustomPrefs(_prefs)) return;

    // Guardian uses a dedicated retry loop (startGuardianRetryLoop) that fires every 400ms
    // to wait for Sourcepoint's iframe to load. The _trying guard would block every retry
    // for the full duration of waitForDismissal (up to 5s), breaking the retry cadence.
    // Guardian's tryGuardianSourcepointHandler has its own fast-fail visibility check,
    // so concurrent calls are safe there.
    if (GUARDIAN_HOSTS.has(window.location.hostname)) {
      if (await tryGuardianSourcepointHandler()) return;
      return;
    }

    // For all other sites: prevent concurrent handler calls.
    // Without this guard, React/SPA DOM mutations flood tryHandlers() with concurrent
    // async calls, each holding a waitForDismissal polling loop, freezing the browser.
    if (_trying) return;
    _trying = true;
    try {
      for (const [name, handler] of Object.entries(CMP_HANDLERS)) {
        try {
          if (_handled) return;
          if (isBlockedForHost(name, _prefs.globalPreference)) continue;
          if (!shouldAttemptHandler(name)) continue;
          const result = await handler(window, _prefs);
          if (result) {
            if (_handled) return; // handler self-dispatched __emc_handled__ (e.g. USNat early signal)
            if (await waitForDismissal(CMP_SELECTORS[name] ?? [])) {
              if (name === 'OneTrust' && shouldForceOneTrustCleanup(window.location.hostname)) scheduleOneTrustCleanup();
              _handled = true;
              document.dispatchEvent(new CustomEvent('__emc_handled__', {
                detail: { method: typeof result === 'string' ? result : `cmp_api:${name}` }
              }));
              return;
            }
          }
        } catch (_) {}
      }
    } finally {
      _trying = false;
    }
  }

  // Proactively syncs OneTrust consent when the library is initialized but no modal
  // is visible. OneTrust suppresses the modal on return visits once a consent cookie
  // exists, so changing the extension preference between visits would have no effect
  // until the cookie expires. This runs once per page load, after confirming a cached
  // OptanonConsent cookie is present and no modal is currently showing.
  // Apply the user's ACTUAL per-category profile through OneTrust's own API.
  //
  // The silent resync used to apply consent with a bulk RejectAll() / Accept(), which can
  // only ever express "everything off" or "everything on". For any preference in between,
  // it wrote the WRONG state — and because the next page load then compares the recorded
  // groups against what we actually want, it saw a mismatch and synced again, and again,
  // on every single page, forever. Reproduced locally against the REAL OneTrust SDK and
  // marriott.com's real domain config (see tests/fixtures/marriott-live/):
  //
  //   accept_all + CCPA opt-out  wanted 3:1,4:0,6:1  ->  bulk RejectAll wrote 3:0,4:0,6:0
  //                              interactionCount climbed 1 -> 2 -> 3 across three pages
  //                              and would never have stopped
  //   custom                     was skipped entirely, so nothing was ever applied
  //
  // That is the "continues to dismiss modals multiple times / never takes action" report:
  // the two uniform modes (reject_all, accept_all) converged and looked fine, while every
  // mixed preference re-applied itself on every page for the life of the browsing session.
  function applyOneTrustExpectedGroupsViaApi(prefs) {
    if (typeof window.OneTrust?.UpdateConsent !== 'function') return false;
    const expectedGroups = expectedOneTrustConsentGroupsForPrefs(prefs);
    const entries = Object.entries(expectedGroups);
    if (!entries.length) return false;
    let applied = false;
    for (const [id, desired] of entries) {
      try {
        window.OneTrust.UpdateConsent('Category', `${id}:${desired ? 1 : 0}`);
        applied = true;
      } catch (_) {}
    }
    if (!applied) return false;
    ensureOneTrustChoiceRecorded();
    // Announce it. Until now this path applied consent and told nobody, so the popup's
    // counter never moved on a site handled this way even though real consent work had
    // happened.
    //
    // Re-check visibility first. The pre-flight check above ran before the writes, and a
    // banner can render in between — reporting a success while a prompt is still on screen
    // would be a false claim, and this codebase treats "consent recorded" and "the user can
    // see the page" as separate facts on purpose. If something did appear, stay silent and
    // let the normal banner flow own both the dismissal and the report.
    //
    // Deliberately does NOT set `_handled`: a real banner still deserves handling.
    if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method: ONETRUST_RESYNC_METHOD },
    }));
    return true;
  }

  // The silent resync only gets a handful of chances (the fixed 120/400/1200/2500ms ladder
  // below), and on a slow load every one of them can fire before OneTrust has rendered its
  // category controls — in which case the user's preference is simply never applied on that
  // page. Measured on the local marriott.com reproduction: `custom` applied on page 1 in
  // some runs and only on page 2 in others, purely on timing, because `custom` also has to
  // wait for the ISOLATED world to send prefs (bootstrapPrefsFromDataset deliberately
  // refuses to guess a custom profile from the dataset).
  //
  // A bounded poll removes the race without changing what the resync does: it stops the
  // moment the sync applies, the page is handled, or the deadline passes, and
  // syncOneTrustConsent() is itself idempotent (`_proactiveSynced`) and cheap when the
  // recorded consent already matches.
  let _resyncWatchTimer = null;
  function startOneTrustResyncWatch(timeoutMs = 12000) {
    if (_resyncWatchTimer) return;
    const deadline = Date.now() + timeoutMs;
    _resyncWatchTimer = setInterval(() => {
      if (_handled || _proactiveSynced || Date.now() > deadline) {
        clearInterval(_resyncWatchTimer);
        _resyncWatchTimer = null;
        return;
      }
      if (!_prefs?.globalPreference) return;
      syncOneTrustConsent();
    }, 400);
  }

  // `_proactiveSynced` only latches for ONE page load, which is correct for a site whose
  // recorded consent we can afterwards verify — the next page simply sees a match and does
  // nothing. But when a group we ask for is one the site never records in `groups=` (CCPA
  // "_BG" opt-outs are the standing example), the match can never succeed, so the resync
  // fired again on every single page view — re-applying, and now also re-reporting, exactly
  // the "re-consuming on navigation instead of saving once" behaviour this whole effort is
  // about. A session-scoped marker keyed by host AND profile bounds that honestly: applied
  // once per profile, and a changed preference produces a new key and applies again.
  function oneTrustResyncProfileKey(prefs) {
    const profile = [
      prefs.globalPreference ?? '',
      Number(Boolean(prefs.functional)),
      Number(Boolean(prefs.analytics)),
      Number(Boolean(prefs.advertising)),
      Number(Boolean(prefs.ccpaDoNotSell)),
      prefs.uncategorized ?? '',
    ].join('|');
    return `__emc_ot_resync__:${window.location.hostname}:${profile}`;
  }

  function oneTrustResyncAlreadyAppliedForProfile(prefs) {
    try {
      return sessionStorage.getItem(oneTrustResyncProfileKey(prefs)) !== null;
    } catch (_) {
      return false;
    }
  }

  function markOneTrustResyncAppliedForProfile(prefs) {
    try {
      sessionStorage.setItem(oneTrustResyncProfileKey(prefs), String(Date.now()));
    } catch (_) {}
  }

  // Is this preference something a bulk RejectAll()/Accept() can express EXACTLY?
  // "Everything off" and "everything on" are the only two it can. Anything else — a custom
  // profile, or accept-all-except-the-sale-opt-out — needs per-category writes, and
  // approximating it with a bulk call writes a state the user did not choose AND can never
  // match on the next page, which is what made this re-fire on every page view.
  function oneTrustUniformBulkState(prefs) {
    if (!prefs.functional && !prefs.analytics && !prefs.advertising && prefs.ccpaDoNotSell !== false) return 'off';
    if (prefs.functional && prefs.analytics && prefs.advertising && prefs.ccpaDoNotSell === false) return 'on';
    return null;
  }

  function syncOneTrustConsent() {
    if (_handled || _proactiveSynced || !_prefs) return;
    if (userClickedRecently()) return;
    if (!hasCompleteCustomPrefs(_prefs)) return;
    if (isBlockedForHost('OneTrust', _prefs.globalPreference)) return;
    if (typeof window.OneTrust?.RejectAll !== 'function') return;
    if (hasVisibleSelector(CMP_SELECTORS.OneTrust ?? [])) return;
    // Originally required an existing OptanonConsent cookie as a proxy for "the SDK has
    // initialized". On a first visit to a site that never shows a banner that proxy is
    // false, so the preference was not applied at all until the SECOND page — measured on
    // the local marriott.com reproduction: page 1 kept the site's own all-on default and
    // only page 2 applied the user's choice. Discoverable category controls are a direct
    // signal of the same thing, so accept either. A visible surface still blocks this
    // path entirely (checked above), so a real banner is never pre-empted.
    if (!document.cookie.includes('OptanonConsent=') && !oneTrustCategoryEntries().length) return;
    // Nothing to sync when the cookie already says exactly what we'd write. Without this
    // the resync fired on EVERY page view of every OneTrust site, and on a host that
    // reloads as a side effect of any consent write (kpmg.com does) that silent write is
    // a page reload — reported live as "when I switch from custom to accept all, the
    // website keeps reloading forever". It never surfaced as an auto-disable because this
    // path deliberately reports nothing, so the loop-breaker never sees it.
    if (oneTrustConsentAlreadySatisfied(_prefs)) return;
    // Already applied this exact profile on this host in this session — see
    // oneTrustResyncProfileKey(). Without this, a group the site never records keeps the
    // "already satisfied" check permanently false and the resync repeats on every page.
    if (oneTrustResyncAlreadyAppliedForProfile(_prefs)) return;

    // Per-category first — the only way to express the user's real profile.
    if (applyOneTrustExpectedGroupsViaApi(_prefs)) {
      _proactiveSynced = true;
      markOneTrustResyncAppliedForProfile(_prefs);
      return;
    }

    // The category controls aren't readable yet. A bulk call can only be substituted when
    // it says EXACTLY the same thing as the user's preference; otherwise wait, and let
    // startOneTrustResyncWatch() try again once OneTrust has rendered them. Deliberately
    // does NOT latch `_proactiveSynced` here — burning the one attempt on a state we
    // couldn't express is how `accept_all + CCPA opt-out` ended up writing all-off.
    const uniform = oneTrustUniformBulkState(_prefs);
    if (!uniform) return;

    _proactiveSynced = true;
    markOneTrustResyncAppliedForProfile(_prefs);
    if (uniform === 'off') {
      window.OneTrust.RejectAll();
    } else if (typeof window.OneTrust?.Accept === 'function') {
      window.OneTrust.Accept();
    } else if (typeof window.OneTrust?.AllowAll === 'function') {
      // See applyOneTrustBulkStateViaApi: some builds ship AllowAll instead of Accept.
      window.OneTrust.AllowAll();
    }
    // Announce it, the same way applyOneTrustExpectedGroupsViaApi() does for the
    // per-category write. This bulk write used to tell nobody. That stayed hidden while the
    // DOM handler re-opened the preference center and re-saved on top of it; once the DOM
    // handler stopped re-opening an already-recorded choice (fellowproducts.com fix,
    // 2026-12-13), mlb.com applied the user's choice here and the counter never moved.
    // Same rule as the per-category path: stay silent if a banner is on screen, and let the
    // banner flow own the report.
    if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method: ONETRUST_RESYNC_METHOD },
    }));
  }

  // Proactively syncs Guardian's USNat/CCPA opt-out via the real _sp_.usnat API
  // even when no banner is visible. Guardian's CCPA "layer 1" experience is
  // typically a footer link only ("US resident - Do Not Sell or Share"), with
  // no intrusive modal shown to most visitors — tryGuardianSourcepointHandler()
  // (driven by startGuardianRetryLoop below) only calls postRejectAll when
  // hasVisibleSourcepointSelector() is true, so on a normal page load where no
  // banner ever renders, ccpaDoNotSell was silently never applied at all: the
  // footer panel's "Do Not Sell or Share" toggle stayed at Sourcepoint's
  // unmodified default (off) regardless of the extension's setting. Same class
  // of gap as syncOneTrustConsent() above, for OneTrust's return-visit modal
  // suppression — mirrors that fix's shape but for Guardian's API.
  //
  // Deliberately does not report/count this like a normal action, matching
  // syncOneTrustConsent(): this can run once per Guardian page/article the
  // user browses (Guardian is a heavy SPA), and treating every silent re-sync
  // as a new counted action would clutter recent activity and risk tripping
  // the loop-breaker on ordinary browsing. The real, user-visible fix is the
  // API call itself — Guardian's own footer panel reads its live state.
  function syncGuardianUsNatConsent() {
    if (_handled || _guardianProactiveSynced || !_prefs) return;
    if (!GUARDIAN_REJECT_API_HOSTS.has(window.location.hostname)) return;
    if (userClickedRecently()) return;
    if (!hasCompleteCustomPrefs(_prefs)) return;
    if (typeof window._sp_?.usnat?.postRejectAll !== 'function') return;
    if (hasVisibleSourcepointSelector()) return; // a real banner is up — let the normal flow own it
    _guardianProactiveSynced = true;
    if (_prefs.ccpaDoNotSell === false) return; // opted-in: nothing to force via this API
    invokeGuardianRejectPreference();
  }

  document.addEventListener('__emc_prefs__', (e) => {
    setPrefs(e.detail);
    ensureUsercentricsEventListener();
    ensureUsercentricsShadowObservers();
    if (GUARDIAN_HOSTS.has(window.location.hostname)) {
      startGuardianRetryLoop();
    }
    tryHandlers();
    syncOneTrustConsent();
    startOneTrustResyncWatch();
  }, { once: true });

  bootstrapPrefsFromDataset();
  ensureUsercentricsEventListener();
  ensureUsercentricsShadowObservers();
  startFidesWatch();
  if (_prefs?.globalPreference) {
    if (GUARDIAN_HOSTS.has(window.location.hostname)) {
      startGuardianRetryLoop();
    }
    tryHandlers();
  }

  // The isolated-world coordinator can set data-emc-pref slightly after this MAIN-world
  // script loads. Re-check a few times so quiet non-SPA pages (like Disney's privacy
  // center) still pick up prefs even if the initial bootstrap ran too early.
  for (const ms of [120, 400, 1200, 2500]) {
    setTimeout(() => {
      if (_handled) return;
      bootstrapPrefsFromDataset();
      ensureUsercentricsShadowObservers();
      if (!_prefs?.globalPreference) return;
      if (GUARDIAN_HOSTS.has(window.location.hostname)) {
        startGuardianRetryLoop();
      }
      tryHandlers();
      syncOneTrustConsent();
      startOneTrustResyncWatch();
    }, ms);
  }

  window.addEventListener('CookieScriptLoaded', () => {
    if (_handled) return;
    bootstrapPrefsFromDataset();
    if (!_prefs?.globalPreference) return;
    tryHandlers();
  });

  // React/Next.js SPAs emit hundreds of DOM mutations per second. A MutationObserver
  // there re-enters tryHandlers() continuously even after _handled = true, causing
  // dismiss/re-show loops. For SPAs we use scheduled polling instead.
  if (isSPA()) {
    for (const ms of [300, 800, 1800, 3500, 6000, 10000]) {
      setTimeout(() => {
        if (_handled) return;
        bootstrapPrefsFromDataset();
        ensureUsercentricsShadowObservers();
        tryHandlers();
        syncOneTrustConsent();
      }, ms);
    }
  } else {
    const observer = new MutationObserver(() => {
      bootstrapPrefsFromDataset();
      ensureUsercentricsShadowObservers();
      if (_handled || _trying) return;
      clearTimeout(_debounceTimer);
      _debounceTimer = setTimeout(() => { tryHandlers(); syncOneTrustConsent(); }, 100);
    });
    const root = document.documentElement ?? document;
    if (root) observer.observe(root, { childList: true, subtree: true });
    setTimeout(() => { observer.disconnect(); clearTimeout(_debounceTimer); }, 15000);
  }

  // Usercentrics renders its actionable surface inside an open shadow root. Mutations
  // below that root do not reach the document observer above, so observe the CMP's
  // own root and keep a bounded retry for hosts that attach their shadow tree late.
  function ensureUsercentricsShadowObservers() {
    const hosts = Array.from(document.querySelectorAll(
      '#usercentrics-cmp-ui, #usercentrics-root, [data-testid="uc-banner"]'
    ));
    if (!hosts.length && !window.UC_UI) return;

    for (const host of hosts) {
      const root = host.shadowRoot;
      if (!root || _usercentricsShadowRoots.has(root)) continue;
      _usercentricsShadowRoots.add(root);
      const observer = new MutationObserver(() => {
        if (_handled || !_prefs) return;
        clearTimeout(_usercentricsAttemptTimer);
        _usercentricsAttemptTimer = setTimeout(() => {
          if (_handled || !_prefs) return;
          bootstrapPrefsFromDataset();
          void tryHandlers();
        }, 50);
      });
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-checked', 'aria-pressed', 'data-state', 'data-checked', 'aria-hidden', 'class', 'hidden', 'style'],
      });
    }

    if (_usercentricsHostObserver) return;
    const documentRoot = document.documentElement ?? document;
    if (!documentRoot) return;
    _usercentricsHostObserver = new MutationObserver(() => {
      ensureUsercentricsShadowObservers();
    });
    _usercentricsHostObserver.observe(documentRoot, { childList: true, subtree: true });

    for (const ms of [250, 750, 1500, 3000, 5000, 8000, 12000, 20000, 30000]) {
      setTimeout(() => {
        if (_handled) return;
        ensureUsercentricsShadowObservers();
      }, ms);
    }
  }

  // Detects React/Next.js/Nuxt SPAs via page-global markers accessible in MAIN world.
  function isSPA() {
    return !!(
      window.__NEXT_DATA__ ||       // Next.js (Disney, many US sites)
      window.___gatsby ||           // Gatsby
      window.__nuxt__ ||            // Nuxt
      window.__vue_app__            // Vue 3 app root
    );
  }

  async function tryGuardianSourcepointHandler() {
    if (!hasVisibleSourcepointSelector()) return false;
    if (_prefs.globalPreference === 'accept_all') {
      if (!invokeGuardianAcceptPreference()) return false;
      if (!(await waitForDismissal(sourcepointSelectors(), 5000))) return false;
      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: { method: 'cmp_api:Sourcepoint:guardian_accept' }
      }));
      return true;
    }
    if (!GUARDIAN_REJECT_API_HOSTS.has(window.location.hostname)) return false;
    if (!invokeGuardianRejectPreference()) return false;
    // destroyMessages/destroyMessaging + cleanupGuardianArtifacts were called immediately
    // inside invokeGuardianRejectPreference(), so the modal is already removed.
    // waitForDismissal here catches the rare case of a delayed SP re-render.
    if (!(await waitForDismissal(sourcepointSelectors(), 5000))) return false;
    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method: 'cmp_api:Sourcepoint:guardian_reject' }
    }));
    return true;
  }

  function startGuardianRetryLoop() {
    if (_guardianRetryTimer) return;
    const started = Date.now();
    _guardianRetryTimer = setInterval(() => {
      if (_handled || !_prefs || Date.now() - started > 10000) {
        clearInterval(_guardianRetryTimer);
        _guardianRetryTimer = null;
        return;
      }
      tryHandlers();
      syncGuardianUsNatConsent();
    }, 400);
  }

  // Fides sites can take much longer than every other CMP this codebase handles to
  // even show a banner — confirmed live on ethyca.com 2026-08-11: the banner
  // container consistently appeared 15-20+ seconds after page load (a real,
  // repeated observation across many live VPN runs, not a one-off — Fides makes a
  // real server round-trip to decide the geo-specific experience before it renders
  // anything, and that round-trip is visibly slower under VPN). The generic retry
  // mechanisms elsewhere in this file (the non-SPA MutationObserver, which
  // disconnects after 15000ms; the SPA scheduled-poll list, whose last checkpoint is
  // 10000ms) both give up long before a banner this slow ever appears, so a
  // late-appearing Fides banner — or even a late-appearing `window.Fides` global
  // itself — could go completely unhandled. Not because any click logic is wrong,
  // but because nothing was still watching by the time there was something to
  // click. This is a single, self-contained watch (started once, unconditionally,
  // at bootstrap) rather than scattered calls tied to the other retry paths' own
  // timing, specifically so it does not depend on `window.Fides` already existing
  // by the time any of those other paths' fixed checkpoints run — it waits for
  // Fides to appear at all, then keeps retrying after that. Generic to any Fides
  // site rather than a host allowlist, since the slow geo-decision round-trip is a
  // property of the Fides SDK/backend itself, not specific to one deployer.
  function startFidesWatch() {
    if (_fidesWatchTimer) return;
    const started = Date.now();
    _fidesWatchTimer = setInterval(() => {
      if (_handled || Date.now() - started > FIDES_WATCH_WINDOW_MS) {
        clearInterval(_fidesWatchTimer);
        _fidesWatchTimer = null;
        return;
      }
      // Keep waiting quietly for prefs (isolated-world bootstrap can lag this
      // MAIN-world script) and for window.Fides itself (the slow part) to appear —
      // neither missing one is a reason to give up within the overall window.
      if (!_prefs || typeof window.Fides === 'undefined') return;
      tryHandlers();
    }, 500);
  }

  function sourcepointSelectors() {
    return [
      "[id^='sp_message_container']",
      "[id^='sp_message_iframe']",
      '.sp_choice_type_REJECT_ALL',
      '.sp_choice_type_ACCEPT_ALL',
      '.sp_choice_type_11',
      '.sp_choice_type_13',
      '.gu-btn-dns',
      "button[title*='Do not sell or share' i]",
      "button[aria-label*='Do not sell or share' i]",
      "button[data-sp-action='REJECT_ALL']",
      "button[data-sp-action='ACCEPT_ALL']",
    ];
  }

  function shopifyPreferenceSelectors() {
    return [
      '#shopify-pc__prefs',
      '#shopify-pc__prefs__dialog',
      '.shopify-pc__prefs__dialog',
      '#privacy-preferences-modal',
      '#shopify-pc__prefs__header-save',
      '#privacy-preferences-save-button',
      '#shopify-pc__prefs__preferences-input',
      '#shopify-pc__prefs__marketing-input',
      '#shopify-pc__prefs__analytics-input',
    ];
  }

  function activeOsanoRoot() {
    const seen = new Set();
    const candidates = [];
    for (const selector of OSANO_ROOT_SELECTORS) {
      for (const root of document.querySelectorAll(selector)) {
        if (seen.has(root) || !isVisible(root)) continue;
        seen.add(root);
        const toggleCount = root.querySelectorAll('input[type="checkbox"], [role="switch"], button[aria-checked], [aria-checked][tabindex]').length;
        const saveCount = root.querySelectorAll(OSANO_SAVE_SELECTORS.join(', ')).length;
        candidates.push({ root, score: toggleCount * 10 + saveCount * 3 });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.root ?? null;
  }

  async function openOsanoDrawer(cm) {
    if (hasVisibleSelector(OSANO_PREF_SELECTORS)) return true;
    for (const method of ['showDrawer', 'showDialog', 'showWidget']) {
      if (typeof cm?.[method] !== 'function') continue;
      try {
        cm[method]();
      } catch (_) {
        continue;
      }
      if (await waitForAnyVisible(OSANO_PREF_SELECTORS, 1500)) return true;
    }
    return clickFirstVisible([
      '.osano-cm-link--type_manage',
      'a.osano-cm-link--type_manage',
      'button.osano-cm-link--type_manage',
      'button[aria-label*="Cookie Preferences" i]',
      'button[title*="Cookie Preferences" i]',
    ]) && (await waitForAnyVisible(OSANO_PREF_SELECTORS, 1500));
  }

  async function openAndApplyOsanoDoNotSell(cm, checked) {
    for (const method of ['showDoNotSell', 'showOptOutWidget']) {
      if (typeof cm?.[method] !== 'function') continue;
      try {
        cm[method]();
      } catch (_) {
        continue;
      }
      if (!(await waitForAnyVisible(OSANO_PREF_SELECTORS, 1500))) continue;
      const result = await setOsanoConsentControl(['OPT_OUT', 'CCPA'], [/\bdo not sell\b/i, /\bdo not sell or share\b/i, /\bccpa\b/i, /\bopt[\s-]?out\b/i], checked);
      if (result === false || result === null) continue;
      if (!clickFirstVisible(OSANO_SAVE_SELECTORS)) return false;
      return waitForOsanoConsentState(cm, {
        marketing: cm.marketing ?? false,
        personalization: cm.personalization ?? false,
        analytics: cm.analytics ?? false,
        optOut: checked,
      }, 3000);
    }
    return null;
  }

  async function waitForOsanoControls(timeoutMs = 4000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const root = activeOsanoRoot();
      const visibleControls = Array.from(
        (root ?? document).querySelectorAll('input[type="checkbox"], [role="switch"], button[aria-checked], [aria-checked][tabindex]')
      ).filter((control) => isVisible(control) || hasVisibleOsanoLabel(control));
      if (visibleControls.length >= 2) return true;
      await delay(50);
    }
    return false;
  }

  function hasVisibleOsanoLabel(control) {
    for (const label of Array.from(control?.labels ?? [])) {
      if (isVisible(label)) return true;
    }
    const closestLabel = control?.closest?.('label');
    return Boolean(closestLabel && isVisible(closestLabel));
  }

  async function setOsanoConsentControl(categoryKeys, labelPatterns, checked) {
    const control = findOsanoConsentControl(categoryKeys, labelPatterns);
    if (!control) return null;
    const current = readOsanoConsentControl(control);
    if (current === null) return false;
    if (current === checked) return true;

    const target = findOsanoInteractionTarget(control);
    if (target && activateVisibleElement(target) && (await waitForOsanoControlState(control, checked, 700))) {
      return true;
    }

    if (!forceOsanoConsentControl(control, checked)) return false;
    return waitForOsanoControlState(control, checked, 700);
  }

  function findOsanoConsentControl(categoryKeys, labelPatterns) {
    const root = activeOsanoRoot() ?? document;
    const controls = root.querySelectorAll('input[type="checkbox"], [role="switch"], button[aria-checked], [aria-checked][tabindex]');
    for (const control of controls) {
      if (!isVisible(control) && !hasVisibleOsanoLabel(control)) continue;
      const identity = [
        control.id ?? '',
        control.getAttribute?.('name') ?? '',
        control.getAttribute?.('data-category') ?? '',
        control.getAttribute?.('aria-describedby') ?? '',
        control.getAttribute?.('aria-labelledby') ?? '',
      ].join(' ').toUpperCase();
      const label = [
        control.getAttribute?.('aria-label') ?? '',
        ...(control.labels ? Array.from(control.labels).map((label) => label.textContent ?? '') : []),
        control.closest?.('label')?.textContent ?? '',
        control.parentElement?.textContent ?? '',
      ].join(' ').replace(/\s+/g, ' ').trim();
      if (categoryKeys.some((key) => identity.includes(key))) return control;
      if (labelPatterns.some((pattern) => pattern.test(label))) return control;
    }
    return null;
  }

  function readOsanoConsentControl(control) {
    if (control instanceof HTMLInputElement) return Boolean(control.checked);
    if (control.getAttribute?.('aria-checked') != null) return control.getAttribute('aria-checked') === 'true';
    return null;
  }

  function findOsanoInteractionTarget(control) {
    const explicitLabel = control.labels?.[0];
    if (explicitLabel && isVisible(explicitLabel)) return explicitLabel;
    const closestLabel = control.closest?.('label');
    if (closestLabel && isVisible(closestLabel)) return closestLabel;
    if (isVisible(control)) return control;
    return explicitLabel || closestLabel || control;
  }

  async function waitForOsanoControlState(control, checked, timeoutMs = 700) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (readOsanoConsentControl(control) === checked) return true;
      await delay(50);
    }
    return readOsanoConsentControl(control) === checked;
  }

  function forceOsanoConsentControl(control, checked) {
    if (control instanceof HTMLInputElement) {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked')?.set;
      if (nativeSetter) nativeSetter.call(control, checked);
      else control.checked = checked;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (control.getAttribute?.('aria-checked') != null) {
      control.setAttribute('aria-checked', checked ? 'true' : 'false');
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }

  async function waitForOsanoConsentState(cm, desiredConsent, timeoutMs = 4000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const consent = typeof cm.getConsent === 'function' ? cm.getConsent() : {};
      const current = {
        marketing: normalizeOsanoConsentValue(cm.marketing ?? consent.MARKETING),
        personalization: normalizeOsanoConsentValue(cm.personalization ?? consent.PERSONALIZATION),
        analytics: normalizeOsanoConsentValue(cm.analytics ?? consent.ANALYTICS),
        optOut: normalizeOsanoConsentValue(cm.optOut ?? consent.OPT_OUT),
      };
      if (
        current.marketing === desiredConsent.marketing &&
        current.personalization === desiredConsent.personalization &&
        current.analytics === desiredConsent.analytics &&
        current.optOut === desiredConsent.optOut
      ) {
        return true;
      }
      await delay(100);
    }
    return false;
  }

  function normalizeOsanoConsentValue(value) {
    if (value === true || value === 'ACCEPT') return true;
    if (value === false || value === 'DENY') return false;
    return null;
  }

  function hasVisibleSourcepointSelector() {
    return hasVisibleSelector(sourcepointSelectors());
  }

  function invokeGuardianRejectPreference() {
    const reject = window._sp_?.usnat?.postRejectAll;
    if (typeof reject !== 'function') return false;

    try {
      // Destroy the consent UI immediately — before postRejectAll fires its async callback.
      // If we wait for the callback, SP has already rendered its Privacy Manager panel,
      // and the click-based "Save and close" approach was unreliable.
      window._sp_?.destroyMessages?.();
      window._sp_?.destroyMessaging?.();
      cleanupGuardianArtifacts();
      scheduleGuardianCleanup(); // catch any delayed re-renders
      reject.call(window._sp_.usnat, () => {}); // persist opt-out preference async
      return true;
    } catch (_) {
      return false;
    }
  }

  function invokeGuardianAcceptPreference() {
    try {
      document.cookie = `consentDateUsnat=${new Date().toISOString()}; domain=.theguardian.com; path=/; Secure; SameSite=None`;
      window._sp_?.destroyMessages?.();
      window._sp_?.destroyMessaging?.();
      scheduleGuardianCleanup();
      cleanupGuardianArtifacts();
      return true;
    } catch (_) {
      return false;
    }
  }

  function scheduleGuardianCleanup() {
    try {
      setTimeout(() => cleanupGuardianArtifacts(), 1500);
      setTimeout(() => cleanupGuardianArtifacts(), 4000);
    } catch (_) {}
  }

  function cleanupGuardianArtifacts() {
    try {
      document.documentElement.classList.remove('sp-message-open', 'src-focus-disabled');
      document.body?.classList?.remove('sp-message-open', 'src-focus-disabled');
      for (const el of document.querySelectorAll("[id^='sp_message_container'], [id^='sp_message_iframe'], .message-overlay")) {
        el.remove?.();
      }
      if (document.body) {
        document.body.style.overflow = '';
      }
      document.documentElement.style.overflow = '';
    } catch (_) {}
  }

  async function waitForDismissal(selectors, timeoutMs = 4000) {
    const requiresStableHidden = ZOOM_ONETRUST_HOSTS.has(window.location.hostname) &&
      selectors.some((selector) => selector.includes('onetrust') || selector.includes('ot-'));
    const stableHiddenMs = requiresStableHidden ? 1200 : 0;
    if (requiresStableHidden) timeoutMs += 2500;
    const started = Date.now();
    let hiddenSince = null;
    while (Date.now() - started < timeoutMs) {
      const visible = selectors.some((selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      });
      if (!visible) {
        if (!requiresStableHidden) return true;
        hiddenSince ??= Date.now();
        if (Date.now() - hiddenSince >= stableHiddenMs) return true;
      } else {
        hiddenSince = null;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  // Body of the privacyBanner handler, run only while it holds the Shopify lock.
  async function runPrivacyBannerFlow(w, prefs) {
    const bannerClicked = prefs.globalPreference === 'accept_all'
      ? activateVisibleElement(firstVisibleElement([
        '#shopify-pc__banner__btn-accept',
        'button.shopify-pc__banner__btn-accept',
        '#privacy-banner-accept-button',
      ]))
      : prefs.globalPreference === 'reject_all'
        ? activateVisibleElement(firstVisibleElement([
          '#shopify-pc__banner__btn-decline',
          'button.shopify-pc__banner__btn-decline',
          '#privacy-banner-decline-button',
        ]))
        : false;
    if (bannerClicked) {
      return 'cmp_api:Shopify';
    }

    if (typeof w.privacyBanner.showPreferences === 'function' &&
      !hasVisibleSelector(shopifyPreferenceSelectors())) {
      try {
        await w.privacyBanner.showPreferences();
      } catch (_) {}
    }

    const consentApi = await waitForShopifyConsentApi(w, 6000);
    if (!consentApi?.setTrackingConsent) return false;

    const desiredConsent = {
      marketing: prefs.globalPreference === 'accept_all'
        ? true
        : prefs.globalPreference === 'reject_all'
          ? false
          : Boolean(prefs.advertising),
      analytics: prefs.globalPreference === 'accept_all'
        ? true
        : prefs.globalPreference === 'reject_all'
          ? false
          : Boolean(prefs.analytics),
      preferences: prefs.globalPreference === 'accept_all'
        ? true
        : prefs.globalPreference === 'reject_all'
          ? false
          : Boolean(prefs.functional) || prefs.uncategorized === 'accept',
    };

    const submission = await submitShopifyConsent(consentApi, desiredConsent);
    if (!submission.ok) return false;

    await waitForShopifyConsent(consentApi, desiredConsent, 2500).catch(() => false);

    closeShopifyPrivacyUi();
    cleanupShopifyPrivacyArtifacts();
    await delay(150);
    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: {
        method: prefs.globalPreference === 'custom'
          ? 'cmp_api:Shopify:custom'
          : 'cmp_api:Shopify',
      },
    }));
    return false;
  }

  // MAIN-world side of the per-page Shopify lock. Must match SHOPIFY_FLOW_LOCK_ATTR and
  // the token format in dom-handler.js's claimShopifyFlow.
  const SHOPIFY_FLOW_LOCK_ATTR = 'data-emc-shopify-flow';
  const SHOPIFY_FLOW_LOCK_TTL_MS = 20000;

  function claimShopifyFlowLock() {
    const root = document.documentElement;
    if (!root) return null;
    const current = root.getAttribute(SHOPIFY_FLOW_LOCK_ATTR);
    if (current) {
      const claimedAt = Number(current.split(':')[1]);
      if (Number.isFinite(claimedAt) && Date.now() - claimedAt < SHOPIFY_FLOW_LOCK_TTL_MS) return null;
    }
    const token = `main-${Math.random().toString(36).slice(2)}:${Date.now()}`;
    root.setAttribute(SHOPIFY_FLOW_LOCK_ATTR, token);
    return token;
  }

  function releaseShopifyFlowLock(token) {
    const root = document.documentElement;
    if (token && root?.getAttribute(SHOPIFY_FLOW_LOCK_ATTR) === token) {
      root.removeAttribute(SHOPIFY_FLOW_LOCK_ATTR);
    }
  }

  function getShopifyConsentApi(w = window) {
    return w.Shopify?.customerPrivacy ?? w.Shopify?.trackingConsent ?? null;
  }

  async function waitForShopifyConsentApi(w = window, timeoutMs = 6000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const consentApi = getShopifyConsentApi(w);
      if (consentApi?.setTrackingConsent) return consentApi;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return getShopifyConsentApi(w);
  }

  async function submitShopifyConsent(consentApi, desiredConsent) {
    try {
      const result = await new Promise((resolve) => {
        consentApi.setTrackingConsent(desiredConsent, (error, data) => {
          resolve({ error, data });
        });
      });
      return {
        ok: !result?.error,
        data: result?.data ?? null,
        error: result?.error ?? null,
      };
    } catch (_) {
      return { ok: false, data: null, error: true };
    }
  }

  async function waitForShopifyConsent(consentApi, desiredConsent, timeoutMs = 2500) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = consentApi.currentVisitorConsent?.();
      if (shopifyConsentMatches(current, desiredConsent)) return true;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return shopifyConsentMatches(consentApi.currentVisitorConsent?.(), desiredConsent);
  }

  function shopifyConsentMatches(current, desiredConsent) {
    if (!current) return false;
    return normalizeShopifyConsent(current.marketing) === desiredConsent.marketing &&
      normalizeShopifyConsent(current.analytics) === desiredConsent.analytics &&
      normalizeShopifyConsent(current.preferences) === desiredConsent.preferences;
  }

  function normalizeShopifyConsent(value) {
    if (value === 'yes' || value === true) return true;
    if (value === 'no' || value === false) return false;
    return null;
  }

  async function handleCookieScriptCustom(prefs) {
    const preferencesVisible = hasVisibleSelector(cookieScriptPreferenceSelectors());
    const opened = preferencesVisible || clickFirstVisible([
      '#cookiescript_manage',
      '#cookiescript_manage_wrap',
      'button[aria-controls="cookiescript_checkboxes"]',
      '[role="button"][aria-controls="cookiescript_checkboxes"]',
    ]);
    if (!opened) return false;

    if (!(await waitForAnyVisible(cookieScriptPreferenceSelectors(), 4000))) {
      return false;
    }

    const appliedFunctional = await setCookieScriptToggleStateById('cookiescript_category_functionality', Boolean(prefs.functional));
    const appliedPerformance = await setCookieScriptToggleStateById('cookiescript_category_performance', Boolean(prefs.analytics));
    const appliedTargeting = await setCookieScriptToggleStateById(
      'cookiescript_category_targeting',
      Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false,
    );
    const appliedUnclassified = setCookieScriptSelectStateById(
      'cookiescript_category_unclassified',
      prefs.uncategorized === 'accept',
    );

    const appliedResults = [
      appliedFunctional,
      appliedPerformance,
      appliedTargeting,
      appliedUnclassified,
    ];
    const appliedCount = appliedResults.filter((value) => value !== null).length;
    if (appliedCount === 0 || appliedResults.includes(false)) {
      return false;
    }

    await delay(250);

    const saveClicked = clickFirstVisible(cookieScriptSaveSelectors()) ||
      clickCookieScriptButtonByText(/(?:save|guardar|enregistrer|speichern|salva).*(?:close|fechar|fermer|schlie(?:ss|ß)en|chiudi)?/i);
    return saveClicked ? 'cmp_api:CookieScript:custom' : false;
  }

  function cookieScriptPreferenceSelectors() {
    return [
      '#cookiescript_checkboxes',
      '#cookiescript_category_functionality',
      '#cookiescript_category_performance',
      '#cookiescript_category_targeting',
      '#cookiescript_category_unclassified',
      '#cookiescript_save',
    ];
  }

  function cookieScriptSaveSelectors() {
    return [
      '#cookiescript_save',
      'button#cookiescript_save',
      '[role="button"]#cookiescript_save',
    ];
  }

  function clickCookieScriptButtonByText(pattern) {
    const root = firstVisibleElement(['#cookiescript_injected', '#cookiescript_injected_wrapper']) ?? document;
    const buttons = root.querySelectorAll('button, [role="button"]');
    for (const button of buttons) {
      if (!isVisible(button)) continue;
      const text = button.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (!pattern.test(text)) continue;
      return dispatchSyntheticClick(button);
    }
    return false;
  }

  async function setCookieScriptToggleStateById(id, checked) {
    const toggle = document.getElementById(id);
    if (!(toggle instanceof HTMLInputElement)) return null;
    if (toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;

    const interactionTarget = findCookieScriptToggleInteractionTarget(toggle);
    if (!interactionTarget || (!isVisible(interactionTarget) && !isVisible(toggle))) return null;
    if (Boolean(toggle.checked) === checked) return true;

    if (dispatchSyntheticClick(interactionTarget) && (await waitForCookieScriptToggleState(toggle, checked, 700))) {
      return true;
    }

    forceCookieScriptToggleState(toggle, checked);
    return waitForCookieScriptToggleState(toggle, checked, 700);
  }

  function findCookieScriptToggleInteractionTarget(toggle) {
    const explicitLabel = toggle.labels?.[0];
    if (explicitLabel && isVisible(explicitLabel)) return explicitLabel;
    const nestedLabel = toggle.closest?.('label');
    if (nestedLabel && isVisible(nestedLabel)) return nestedLabel;
    if (isVisible(toggle)) return toggle;
    return explicitLabel || nestedLabel || toggle;
  }

  async function waitForCookieScriptToggleState(toggle, checked, timeoutMs = 700) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (Boolean(toggle.checked) === checked) return true;
      await delay(50);
    }
    return Boolean(toggle.checked) === checked;
  }

  function forceCookieScriptToggleState(toggle, checked) {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'checked'
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(toggle, checked);
    } else {
      toggle.checked = checked;
    }
    toggle.dispatchEvent(new Event('input', { bubbles: true }));
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setCookieScriptSelectStateById(id, accept) {
    const select = document.getElementById(id);
    if (!(select instanceof HTMLSelectElement)) return null;
    if (select.disabled || select.getAttribute('aria-disabled') === 'true' || !isVisible(select)) return false;

    const desiredOption = Array.from(select.options).find((option) => {
      const haystack = `${option.value ?? ''} ${option.textContent ?? ''}`.toLowerCase();
      return accept ? /accept|allow|agree|yes|permit/.test(haystack) : /reject|deny|decline|disagree|no/.test(haystack);
    });
    if (!desiredOption) return false;
    if (select.value === desiredOption.value) return true;

    select.value = desiredOption.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value === desiredOption.value;
  }

  function cleanupShopifyPrivacyArtifacts() {
    for (const selector of [
      '#shopify-pc__banner',
      '#shopify-pc__prefs',
      '#shopify-pc__prefs__dialog',
      '#shopify-pc__prefs__overlay',
      '#privacy-cookie-banner',
      '#privacy-preferences-modal',
      '.shopify-pc__banner__dialog',
      '.shopify-pc__prefs__dialog',
      '.shopify-pc__prefs__overlay',
    ]) {
      for (const el of document.querySelectorAll(selector)) {
        if (!(el instanceof HTMLElement)) continue;
        el.style.display = 'none';
        el.setAttribute('aria-hidden', 'true');
      }
    }
    try {
      document.documentElement?.classList?.remove('lock');
      document.body?.classList?.remove('lock');
      if (document.documentElement) document.documentElement.style.overflow = '';
      if (document.body) document.body.style.overflow = '';
    } catch (_) {}
  }

  function closeShopifyPrivacyUi() {
    const closeButton = firstVisibleElement([
      '#shopify-pc__prefs__header-close',
      'button.shopify-pc__prefs__header-close',
      '#privacy-preferences-close-button',
    ]);
    if (closeButton) {
      dispatchSyntheticClick(closeButton);
    }
  }

  function hasVisibleSelector(selectors) {
    return selectors.some((selector) => {
      for (const el of document.querySelectorAll(selector)) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden') {
          return true;
        }
      }
      return false;
    });
  }

  function firstVisibleElement(selectors) {
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden') {
          return el;
        }
      }
    }
    return null;
  }

  function isBlockedForHost(handlerName, preference) {
    const host = window.location.hostname;
    const restricted = HOST_RESTRICTIONS[host]?.[preference] ?? [];
    return restricted.includes(handlerName);
  }

  function shouldAttemptHandler(name) {
    if (name === 'UC_UI' && (hasVisibleUsercentricsActiveSurface() || Boolean(window.UC_UI))) return true;
    // Fides frequently renders no visible banner at all for a given visitor/geo while still
    // exposing real, actionable consent state via the API (confirmed live) — gate on
    // initialization, not visibility, same as the Truendo/Nike special cases below.
    if (name === 'Fides' && window.Fides?.initialized) return true;
    // Transcend's banner renders inside a closed shadow root (no visible
    // selector this file could ever match) and can also be fully actionable
    // via the API with zero visible DOM at all — gate on SDK initialization,
    // same as the Fides case immediately above.
    if (name === 'Transcend' && window.airgap?.initialized) return true;
    if (hasVisibleSelector(CMP_SELECTORS[name] ?? [])) return true;
    if (name === 'Nike') {
      return NIKE_CCPA_HOSTS.has(window.location.hostname) &&
        /^\/(?:guest|member)\/settings\/do-not-share-my-data/.test(window.location.pathname);
    }
    if (name === 'Truendo') {
      return Boolean(window.Truendo) && document.cookie.includes('truendo_cmp=');
    }
    return name === 'OneTrust' &&
      DISNEY_FAMILY_USNAT_HOSTS.has(window.location.hostname) &&
      document.getElementById('ot-group-id-BG559') != null;
  }

  function buildCookiebotDesiredState(prefs) {
    if (prefs.globalPreference === 'accept_all') {
      return {
        preferences: true,
        statistics: true,
        marketing: true,
      };
    }

    if (prefs.globalPreference === 'reject_all') {
      return {
        preferences: false,
        statistics: false,
        marketing: false,
      };
    }

    return {
      preferences: Boolean(prefs.functional) || prefs.uncategorized === 'accept',
      statistics: Boolean(prefs.analytics),
      marketing: Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false,
    };
  }

  function readCookiebotConsentState() {
    try {
      const raw = document.cookie.split('; ').find((entry) => entry.startsWith('CookieConsent='));
      if (!raw) return null;
      const decoded = decodeURIComponent(raw.slice('CookieConsent='.length));
      const readBool = (key) => {
        const match = decoded.match(new RegExp(`${key}:(true|false)`));
        if (!match) return null;
        return match[1] === 'true';
      };
      return {
        preferences: readBool('preferences'),
        statistics: readBool('statistics'),
        marketing: readBool('marketing'),
      };
    } catch (_) {
      return null;
    }
  }

  async function waitForCookiebotConsentState(desiredState, timeoutMs = 2500) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = readCookiebotConsentState();
      if (current &&
          current.preferences === desiredState.preferences &&
          current.statistics === desiredState.statistics &&
          current.marketing === desiredState.marketing) {
        return true;
      }
      await delay(100);
    }
    return false;
  }

  function buildTruendoDesiredState(prefs) {
    const desiredFunctional = Boolean(prefs?.functional) || prefs?.uncategorized === 'accept';
    return {
      ack: true,
      preferences: desiredFunctional,
      marketing: Boolean(prefs?.advertising),
      necessary: true,
      statistics: Boolean(prefs?.analytics),
      social_content: desiredFunctional,
      social_sharing: desiredFunctional,
      add_features: prefs?.uncategorized === 'accept',
      consent_sent: 'true',
    };
  }

  function readTruendoConsentState(w = window) {
    try {
      const raw = document.cookie.split('; ').find((entry) => entry.startsWith('truendo_cmp='));
      if (raw) {
        const parsed = JSON.parse(decodeURIComponent(raw.slice('truendo_cmp='.length)));
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (_) {}

    try {
      if (typeof w.Truendo?.getFullConsentDecoded === 'function') {
        const consent = w.Truendo.getFullConsentDecoded();
        if (consent && typeof consent === 'object') return consent;
      }
      if (typeof w.Truendo?.getFullConsent === 'function') {
        const consent = w.Truendo.getFullConsent();
        if (consent && typeof consent === 'object') return consent;
      }
    } catch (_) {}

    return null;
  }

  function applyTruendoApiToggle(w, currentState, desiredState, key, methodName) {
    if (!w.Truendo || typeof w.Truendo[methodName] !== 'function') return false;
    if (typeof currentState?.[key] === 'boolean' && currentState[key] === desiredState[key]) return true;
    try {
      w.Truendo[methodName]();
      return true;
    } catch (_) {
      return false;
    }
  }

  function syncTruendoConsentCookie(desiredState) {
    const currentState = readTruendoConsentState() ?? {};
    const next = {
      ...currentState,
      ...desiredState,
    };
    if (!next.exp) {
      next.exp = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    }
    try {
      const parts = [
        `truendo_cmp=${encodeURIComponent(JSON.stringify(next))}`,
        'path=/',
        'max-age=31536000',
        'SameSite=Lax',
      ];
      if (location.protocol === 'https:') parts.push('Secure');
      document.cookie = parts.join('; ');
    } catch (_) {}
  }

  async function waitForTruendoConsentState(w, desiredState, timeoutMs = 4000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const currentState = readTruendoConsentState(w);
      if (currentState &&
          currentState.ack === desiredState.ack &&
          currentState.preferences === desiredState.preferences &&
          currentState.marketing === desiredState.marketing &&
          currentState.necessary === desiredState.necessary &&
          currentState.statistics === desiredState.statistics &&
          currentState.social_content === desiredState.social_content &&
          currentState.social_sharing === desiredState.social_sharing &&
          currentState.add_features === desiredState.add_features) {
        return true;
      }
      await delay(100);
    }
    return false;
  }

  function suppressTruendoSurface(durationMs = 15000) {
    const selectors = [
      '#truendo_container',
      '.tru_overlay',
      '[data-cy="accept-only-banner"]',
      '[data-cy="tru-panel"]',
      '[data-cy="action-button-all"]',
      '[data-cy="action-button-necessary"]',
      '.tru_cookie-dialog_ok',
    ];

    const hide = () => {
      for (const selector of selectors) {
        for (const el of document.querySelectorAll(selector)) {
          if (!(el instanceof HTMLElement)) continue;
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('visibility', 'hidden', 'important');
          el.setAttribute('aria-hidden', 'true');
        }
      }
      try {
        document.body?.style?.setProperty('overflow', '', 'important');
        document.documentElement?.style?.setProperty('overflow', '', 'important');
      } catch (_) {}
    };

    hide();
    const observer = new MutationObserver(() => hide());
    try {
      observer.observe(document.documentElement ?? document, {
        childList: true,
        subtree: true,
        attributes: true,
      });
      setTimeout(() => observer.disconnect(), durationMs);
    } catch (_) {}
  }

  function shouldUseOneTrustPrivacyCenterOptOut(prefs) {
    return prefs?.globalPreference !== 'custom' &&
      prefs.ccpaDoNotSell !== false &&
      (isOneTrustPrivacyChoicesCcpaFlow() || hasAnyOneTrustPrivacyChoicesEntry());
  }

  // A full accept normally just clicks whatever is on screen — but on marriott.com nothing
  // ever IS on screen (no #onetrust-banner-sdk element exists at all; the only consent
  // affordance is a permanent footer opener). The early-out below therefore used to leave
  // plain accept_all doing literally nothing on that host: this returned false, and the
  // simple accept branch then bailed on "no visible actionable surface" too. Measured with
  // the full preference matrix on 2026-09-07: 0 saves, 0 actions, cookie untouched.
  //
  // So the early-out now applies only when there is genuinely something to click. With
  // nothing visible, the preference center is the only way to apply the choice at all.
  function shouldUseOneTrustPrivacyCenterAccept(prefs, host = window.location.hostname) {
    if (ONETRUST_PRIVACY_CENTER_ACCEPT_HOSTS.has(host)) return true;
    if (prefs?.ccpaDoNotSell === false && hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) {
      return false;
    }
    return hasAnyOneTrustPrivacyChoicesEntry();
  }

  function shouldForceOneTrustCleanup(host = window.location.hostname) {
    return ONETRUST_FORCE_CLEANUP_HOSTS.has(host);
  }

  function shouldCloseOneTrustPreservingDom(host = window.location.hostname) {
    return ONETRUST_PRESERVE_DOM_CLOSE_HOSTS.has(host);
  }

  function setPrefs(detail) {
    if (!detail?.globalPreference) return;
    _prefs = detail;
  }

  function bootstrapPrefsFromDataset() {
    if (_prefs?.globalPreference) return;
    const pref = document.documentElement.dataset.emcPref;
    if (!pref) return;
    if (pref === 'custom') return;
    _prefs = { globalPreference: pref };
  }

  function hasCompleteCustomPrefs(prefs) {
    if (prefs?.globalPreference !== 'custom') return true;
    return typeof prefs.functional === 'boolean' &&
      typeof prefs.analytics === 'boolean' &&
      typeof prefs.advertising === 'boolean' &&
      typeof prefs.ccpaDoNotSell === 'boolean' &&
      (prefs.uncategorized === 'accept' || prefs.uncategorized === 'reject');
  }

  // Never walk away from a surface we opened ourselves.
  //
  // Reported live on marriott.com: "it shows up again and never takes action, making the
  // user select the option manually on the open modal and then showing up again and again".
  // Every failure path below `openOneTrustPreferenceCenter` used to `return false` with the
  // preference center still on screen — so a flow that could not finish (verification never
  // satisfied, the per-URL attempt ceiling reached, the panel never becoming actionable)
  // handed the user a modal to dismiss by hand. That is strictly worse than never having
  // opened it: the extension exists to remove exactly that work.
  //
  // Only ever closes a surface THIS run opened (`openingHiddenSurface`), never one the site
  // put up on its own — a real banner the user should still see must stay visible.
  async function abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface) {
    if (!openingHiddenSurface) return false;
    try {
      if (typeof window.OneTrust?.Close === 'function') window.OneTrust.Close();
    } catch (_) {}
    if (hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS)) {
      clickFirstVisible(['.onetrust-close-btn-handler', '.ot-close-icon', 'button[aria-label*="Close" i]']);
    }
    await delay(150);
    if (hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS)) {
      await settleOneTrustAfterAction(host);
    }
    restoreScrollPosition(scrollPosition);
    return false;
  }

  async function handleOneTrustPrivacyCenterReject(method = 'cmp_api:OneTrust', prefs = _prefs) {
    const host = window.location.hostname;
    const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);
    const actionableSurfaceVisible = hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS);
    const privacyChoicesEntryVisible = hasVisibleOneTrustPrivacyChoicesEntry();
    const privacyChoicesEntryPresent = hasAnyOneTrustPrivacyChoicesEntry();
    const forcePrivacyCenterReject = shouldUseOneTrustPrivacyCenterReject(host);
    const preferPreferenceCenterPersistence = settingsVisible ||
      privacyChoicesEntryPresent ||
      oneTrustCategoryEntries().length > 0;
    // REVERTED 2026-09-06 (see docs/cmp-impact-map.md's "Fifth iteration"): a prior version
    // of this function bypassed preferPreferenceCenterPersistence for any plain reject_all
    // preference, preferring a site's native "Reject All" button over the granular
    // per-category commit flow. That was meant to fix marriott.com, but caused real,
    // repeated production regressions on cnbc.com and kpmg.com instead — both sites'
    // native Reject All button reloads the page as a side effect, and the reload-survival
    // mechanism meant to handle that (dispatchPreHandleIfOneTrustFlowStarts →
    // persistPendingPreHandleAction → flushPendingPreHandleAction) turned out not to
    // reliably recover on the real sites even after being wired up and passing a
    // synthetic local-fixture regression test — the fixture's simplified timing and
    // single-category shape didn't faithfully reproduce whatever causes the real
    // post-reload expectedGroups match to fail. Rather than keep iterating on a mechanism
    // that has now caused three rounds of real-world breakage (each "fix" validated only
    // in a synthetic environment that turned out not to match reality), this bypass was
    // removed entirely. marriott.com's popup-reopening annoyance returns as a result, but
    // that is a strictly less severe failure mode than an infinite reload loop or a
    // repeated auto-disable on a previously-stable site.
    const canUseDirectRejectAll = false;

    if (!settingsVisible && !actionableSurfaceVisible && !privacyChoicesEntryPresent) {
      return false;
    }

    // Nothing is actually on screen yet — proceeding only because a persistent footer
    // opener exists in the DOM. See _oneTrustHiddenSurfaceCategoryEntries above: once
    // we've discovered this host's category structure once, every later attempt is a
    // silent API-only retry that never touches the DOM again.
    const openingHiddenSurface = !settingsVisible && !actionableSurfaceVisible;
    if (openingHiddenSurface && _oneTrustHiddenSurfaceCategoryEntries) {
      return retryOneTrustHiddenSurfaceSilently(method, prefs);
    }

    const rejectSelectors = [
      '.ot-pc-refuse-all-handler',
      '#onetrust-reject-all-handler',
      'button[aria-label*="Reject All" i]',
      'button[title*="Reject All" i]',
      'button[aria-label*="Refuse All" i]',
      'button[title*="Refuse All" i]',
    ];
    if (!forcePrivacyCenterReject &&
        (canUseDirectRejectAll || !preferPreferenceCenterPersistence) &&
        clickFirstVisible(rejectSelectors)) {
      await settleOneTrustAfterAction(host);
      return finalizeOneTrustHandled(method, 5000, host);
    }

    const { opened, scrollPosition } = openOneTrustPreferenceCenter(host, { settingsVisible, allowContinue: true });

    if (!opened) {
      // USNat/CCPA direct opt-out modal: no privacy center opener exists.
      // Toggles appear directly on the notice (e.g. Disney's "Notice of Right to Opt Out").
      return tryOneTrustUSNatDirectReject();
    }

    if (!(await ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000))) {
      return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);
    }

    if (openingHiddenSurface) {
      const entries = oneTrustCategoryEntries();
      if (entries.length) _oneTrustHiddenSurfaceCategoryEntries = entries;
    }

    if (!forcePrivacyCenterReject &&
        (canUseDirectRejectAll || !preferPreferenceCenterPersistence) &&
        clickFirstVisible(rejectSelectors)) {
      await settleOneTrustAfterAction(host);
      restoreScrollPosition(scrollPosition);
      return finalizeOneTrustHandled(method, 5000, host);
    }

    const committed = await commitOneTrustPreferenceProfile(prefs, method, host, scrollPosition);
    if (!committed) {
      return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);
    }
    return committed;
  }

  async function handleOneTrustPrivacyCenterAccept(method = 'cmp_api:OneTrust', prefs = _prefs) {
    const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);
    const actionableSurfaceVisible = hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS);

    // See _oneTrustHiddenSurfaceCategoryEntries: once discovered, retry silently via the
    // API instead of reopening real, on-page UI (e.g. accept_all + ccpaDoNotSell hybrid).
    const openingHiddenSurface = !settingsVisible && !actionableSurfaceVisible;
    if (openingHiddenSurface && _oneTrustHiddenSurfaceCategoryEntries) {
      return retryOneTrustHiddenSurfaceSilently(method, prefs);
    }

    const host = window.location.hostname;
    const { opened, scrollPosition } = openOneTrustPreferenceCenter(host, { settingsVisible });
    if (!opened) return false;

    if (!(await ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000))) {
      return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);
    }

    if (openingHiddenSurface) {
      const entries = oneTrustCategoryEntries();
      if (entries.length) _oneTrustHiddenSurfaceCategoryEntries = entries;
    }

    const committed = await commitOneTrustPreferenceProfile(prefs, method, host, scrollPosition);
    if (!committed) {
      return abandonOneTrustSurfaceWeOpened(host, scrollPosition, openingHiddenSurface);
    }
    return committed;
  }

  async function applyOneTrustPrivacyCenterState(checked) {
    const hadVisibleToggles = visibleOneTrustToggles().length > 0;
    if (applyOneTrustBulkStateViaApi(checked)) {
      const host = window.location.hostname;
      if (!hadVisibleToggles || shouldSkipOneTrustApiDomSync(host)) return true;
      if (await waitForOneTrustTogglesState(checked, 700)) return true;
      if (shouldUseVisualOneTrustApiDomSync(host)) {
        setOneTrustCategoryEntriesSilently(checked);
        return await waitForOneTrustTogglesState(checked, 250);
      }
      setOneTrustTogglesNow(checked);
      if (await waitForOneTrustTogglesState(checked, 400)) return true;
    }

    if (checked) {
      enableVisibleOneTrustToggles();
    } else {
      disableVisibleOneTrustToggles();
    }
    await delay(250);
    return !hadVisibleToggles || await waitForOneTrustTogglesState(checked, 400);
  }

  function applyOneTrustBulkStateViaApi(checked) {
    try {
      if (checked) {
        if (typeof window.OneTrust?.Accept === 'function') {
          window.OneTrust.Accept();
          return true;
        }
        // marriott.com's OneTrust build (202411.2.0) exposes AllowAll and has NO Accept at
        // all, so an Accept-only call silently did nothing there. Additive fallback: sites
        // that have Accept are completely unaffected.
        if (typeof window.OneTrust?.AllowAll === 'function') {
          window.OneTrust.AllowAll();
          return true;
        }
        return false;
      }

      if (typeof window.OneTrust?.RejectAll === 'function') {
        window.OneTrust.RejectAll();
        return true;
      }
    } catch (_) {}

    return false;
  }

  function shouldSkipOneTrustApiDomSync(host = window.location.hostname) {
    return ONETRUST_SKIP_API_DOM_SYNC_HOSTS.has(host);
  }

  function shouldUseVisualOneTrustApiDomSync(host = window.location.hostname) {
    return ONETRUST_VISUAL_API_DOM_SYNC_HOSTS.has(host);
  }

  function shouldUseOneTrustPrivacyCenterReject(host = window.location.hostname) {
    return ONETRUST_PRIVACY_CENTER_REJECT_HOSTS.has(host);
  }

  async function handleDisneyPrivacyChoices(prefs) {
    const settingsVisible = hasVisibleSelector([
      '#ot-group-id-SSPD_BG',
      '.save-preference-btn-handler',
      '#onetrust-pc-sdk',
    ]);

    if (!settingsVisible) {
      const opened = clickFirstVisible([
        'a.df-privacy-compliance',
        '.df-privacy-compliance',
        '.ot-sdk-show-settings',
        '#ot-sdk-btn',
        '#onetrust-pc-btn-handler',
      ]);
      if (!opened) return false;
    }

    if (!(await waitForAnyVisible([
      '#ot-group-id-SSPD_BG',
      '.save-preference-btn-handler',
      '#onetrust-pc-sdk',
    ], 5000))) {
      return false;
    }

    setDisneyPrivacyChoice(prefs.ccpaDoNotSell === false);
    await delay(250);

    const saveBtn = document.querySelector('.save-preference-btn-handler');
    let clicked = false;
    if (!saveBtn) {
      clicked = clickFirstVisible(oneTrustSaveSelectors(window.location.hostname));
    } else {
      try {
        saveBtn.click();
        clicked = true;
      } catch (_) {
        clicked = dispatchSyntheticClick(saveBtn);
      }
    }
    // This page has persistent UI (no dismissable banner), so waitForDismissal would
    // never resolve. Mark handled directly to stop the MutationObserver from cycling.
    if (clicked) {
      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', { detail: { method: 'cmp_api:OneTrust:disney_privacy' } }));
    }
    return clicked;
  }

  function setDisneyPrivacyChoice(checked) {
    const toggle = document.getElementById('ot-group-id-SSPD_BG');
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    if (Boolean(toggle.checked) === checked) return true;
    const label = findToggleLabel(toggle);
    if (!label) return false;
    try {
      label.click();
      return true;
    } catch (_) {
      return dispatchSyntheticClick(label);
    }
  }

  async function handleOneTrustCustom(prefs) {
    const host = window.location.hostname;
    const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);
    const { opened, scrollPosition } = openOneTrustPreferenceCenter(host, { settingsVisible });
    if (!opened) return false;

    if (!(await ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000))) {
      return false;
    }

    return commitOneTrustPreferenceProfile(prefs, 'cmp_api:OneTrust:custom', host, scrollPosition);
  }

  async function handleZoomOneTrustCustomNative(prefs) {
    const host = window.location.hostname;
    const settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS);
    const { opened } = openOneTrustPreferenceCenter(host, { settingsVisible });
    if (!opened || !(await ensureOneTrustPreferenceCenterVisible(ONETRUST_PREFERENCE_CENTER_SELECTORS, 4000))) {
      return false;
    }

    // Zoom's save control reads the rendered toggle state. Updating the cookie API
    // first leaves those controls stale, so use OneTrust's native control path here.
    if (!applyZoomOneTrustNativeToggleState(prefs)) return false;
    const expectedGroups = expectedOneTrustConsentGroupsForPrefs(prefs);
    await delay(150);
    if (!clickOneTrustSaveButton(host)) return false;
    if (Object.keys(expectedGroups).length && !(await waitForOneTrustConsentGroups(expectedGroups, 2500))) {
      return false;
    }
    if (!(await waitForDismissal(ONETRUST_VISIBLE_SELECTORS, 4000))) return false;

    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method: 'cmp_api:OneTrust:zoom_native_custom' }
    }));
    return true;
  }

  // Zoom's #ot-do-not-sell control is a broken OneTrust settings opener after a
  // reload. Its sibling .ot-sdk-show-settings control opens the same native
  // preference center reliably. Bridge by stable ids/classes only; do not touch
  // the modal, page scroll, or OneTrust's save/close lifecycle.
  function installZoomOneTrustPrivacyChoicesBridge() {
    if (_zoomOneTrustPrivacyChoicesBridgeInstalled) return;
    _zoomOneTrustPrivacyChoicesBridgeInstalled = true;
    document.addEventListener('click', (event) => {
      const privacyChoices = event.target?.closest?.('#ot-do-not-sell');
      if (!privacyChoices) return;
      const settings = document.querySelector('.ot-sdk-show-settings:not(#ot-do-not-sell)');
      if (!settings) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      settings.click();
    }, true);
  }

  function applyZoomOneTrustNativeToggleState(prefs) {
    let applied = false;
    for (const entry of oneTrustCategoryEntries()) {
      const desired = desiredOneTrustEntryState(entry, prefs);
      if (desired === null || entry.id === 'C0001') continue;
      const toggle = document.getElementById(`ot-group-id-${entry.id}`);
      if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') continue;
      applied = true;
      if (Boolean(toggle.checked) === desired) continue;
      const label = findToggleLabel(toggle);
      if (label) {
        try {
          label.click();
        } catch (_) {
          dispatchSyntheticClick(label);
        }
      }
      if (Boolean(toggle.checked) !== desired) {
        applyOneTrustToggleDirectById(toggle.id, desired);
      }
    }
    return applied;
  }

  function tryOneTrustUSNatDirectReject() {
    const toggle = document.querySelector('.category-switch-handler, input[id^="ot-group-id-"]');
    if (!toggle || !isVisible(toggle)) return false;

    disableVisibleOneTrustToggles();
    return clickUSNatSubmitIfPresent() || clickFirstVisible(oneTrustSaveSelectors());
  }

  // In USNat/CCPA mode, #onetrust-accept-btn-handler is labeled "Submit".
  // Only click it when the text confirms it's "Submit" — GDPR preference centers
  // use "Confirm My Choices" and must not be triggered here.
  function clickUSNatSubmitIfPresent() {
    const btn = document.querySelector('#onetrust-accept-btn-handler');
    if (!btn || !isVisible(btn)) return false;
    const text = btn.textContent?.trim() ?? '';
    if (!/\bsubmit\b/i.test(text)) return false;
    return dispatchSyntheticClick(btn);
  }

  function clickOneTrustSaveButton(host = window.location.hostname) {
    const btn = findVisibleOneTrustSaveButton(host) ?? findAnyOneTrustSaveButton(host);
    if (!btn) return false;
    try {
      btn.click();
      return true;
    } catch (_) {
      return dispatchSyntheticClick(btn);
    }
  }

  function oneTrustSaveSelectors(host = window.location.hostname, { includeGenericButtons = false } = {}) {
    const selectors = [
      '.save-preference-btn-handler',
      '#onetrust-accept-btn-handler',
      'button[aria-label*="Confirm My Choice" i]',
      'button[aria-label*="Confirm My Choices" i]',
      'button[title*="Confirm My Choice" i]',
      'button[title*="Confirm My Choices" i]',
    ];

    // BBC surfaces unrelated visible "Save" buttons in page chrome, so keep
    // OneTrust automation there limited to explicit OneTrust controls.
    if (!EXPLICIT_ONETRUST_CONTROL_HOSTS.has(host)) {
      selectors.push(
        'button[aria-label*="Save" i]',
        'button[title*="Save" i]',
      );
    }

    if (includeGenericButtons) {
      selectors.push('button');
    }

    return selectors;
  }

  function findVisibleOneTrustSaveButton(host = window.location.hostname) {
    return findAnyOneTrustSaveButton(host, { visibleOnly: true });
  }

  function findAnyOneTrustSaveButton(host = window.location.hostname, { visibleOnly = false } = {}) {
    const explicitSave = visibleOnly
      ? firstVisibleElement(['.save-preference-btn-handler'])
      : document.querySelector('.save-preference-btn-handler');
    if (explicitSave && (!visibleOnly || isVisible(explicitSave))) return explicitSave;

    for (const root of oneTrustPreferenceSaveRoots()) {
      const scoped = findOneTrustSaveButtonInRoot(root, host, { visibleOnly, includeGenericButtons: true });
      if (scoped) return scoped;
    }

    return findOneTrustSaveButtonInRoot(document, host, { visibleOnly });
  }

  function findOneTrustSaveButtonInRoot(root, host = window.location.hostname, { visibleOnly = false, includeGenericButtons = false } = {}) {
    const seen = new Set();
    for (const selector of oneTrustSaveSelectors(host, { includeGenericButtons })) {
      for (const el of root.querySelectorAll(selector)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (visibleOnly && !isVisible(el)) continue;
        if (isOneTrustSaveButtonCandidate(el)) return el;
      }
    }
    return null;
  }

  function oneTrustPreferenceSaveRoots() {
    return Array.from(document.querySelectorAll('#onetrust-pc-sdk, #onetrust-consent-sdk')).filter((root) => {
      if (!isVisible(root)) return false;
      return Boolean(root.querySelector(
        ".save-preference-btn-handler, .category-switch-handler, input[id^='ot-group-id-'], [data-optanongroupid], .ot-cat-grp"
      ));
    });
  }

  function isOneTrustSaveButtonCandidate(el) {
    if (!el) return false;
    if (el.matches?.('.save-preference-btn-handler')) return true;
    const text = [
      el.textContent,
      el.getAttribute?.('aria-label'),
      el.getAttribute?.('title'),
      el.getAttribute?.('value'),
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return false;
    if (ONETRUST_NON_SAVE_TEXT_RE.test(text)) return false;
    return ONETRUST_SAVE_TEXT_RE.test(text);
  }

  function dispatchPreHandleIfOneTrustFlowStarts(expectedGroups = null, method = 'cmp_api:OneTrust:ccpa', preference = document.documentElement.dataset.emcPref ?? 'reject_all') {
    document.dispatchEvent(new CustomEvent('__emc_pre_handle__', {
      detail: {
        method,
        preference,
        expectedGroups,
      },
    }));
  }

  function clickOneTrustContinueToSettings(host = window.location.hostname) {
    if (!ONETRUST_RELOAD_ON_SAVE_HOSTS.has(host)) return false;
    const btn = document.querySelector('#onetrust-accept-btn-handler');
    if (!btn || !isVisible(btn)) return false;
    const text = btn.textContent?.trim() ?? '';
    if (!/\bcontinue\b/i.test(text)) return false;
    return dispatchSyntheticClick(btn);
  }

  function invokeOneTrustToggleInfoDisplay() {
    try {
      if (typeof window.OneTrust?.ToggleInfoDisplay !== 'function') return false;
      window.OneTrust.ToggleInfoDisplay();
      return true;
    } catch (_) {
      return false;
    }
  }

  function openOneTrustPreferenceCenter(host = window.location.hostname, { settingsVisible = hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS), allowContinue = false } = {}) {
    const scrollPosition = captureScrollPosition();
    if (settingsVisible) {
      return { opened: true, scrollPosition };
    }

    const opened = clickFirstVisible([
      ...ONETRUST_OPEN_CONTROL_SELECTORS,
    ]) || invokeOneTrustToggleInfoDisplay() || (allowContinue && clickOneTrustContinueToSettings(host));

    return {
      opened: Boolean(opened),
      scrollPosition: opened ? scrollPosition : null,
    };
  }

  function scheduleOneTrustPostSaveSettle(host = window.location.hostname, scrollPosition = null, expectedGroups = null) {
    // Zoom preserves its reusable preference-center nodes for footer reopens.
    // The generic watcher hides visible nodes with inline display:none, which
    // corrupts that native reopen path after Reject All has saved consent.
    if (ZOOM_ONETRUST_HOSTS.has(host)) return;
    try {
      const stopAt = Date.now() + 15000;
      let settling = false;
      // A real footer/settings click is the user reviewing an already-saved choice.
      // Stop the automation-only cleanup before OneTrust renders that center.
      const onSettingsOpenerClick = (event) => {
        if (!event.isTrusted) return;
        const target = event.target;
        if (!target?.closest?.(ONETRUST_OPEN_CONTROL_SELECTORS.join(', '))) return;
        cleanup();
      };
      const settleVisibleSurface = async () => {
        if (Date.now() > stopAt) {
          cleanup();
          return;
        }
        if (settling || !hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return;
        settling = true;
        try {
          syncPreservedOneTrustPreferenceCenter(host, expectedGroups);
          hideVisibleOneTrustSurfaces();
          await settleOneTrustAfterAction(host);
          syncPreservedOneTrustPreferenceCenter(host, expectedGroups);
          if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) {
            hideVisibleOneTrustSurfaces();
          }
          restoreScrollPosition(scrollPosition);
        } finally {
          settling = false;
        }
      };
      const intervalId = setInterval(settleVisibleSurface, 500);
      const observer = new MutationObserver(() => { settleVisibleSurface(); });
      const root = document.body ?? document.documentElement;
      if (root) {
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'aria-hidden'] });
      }
      document.addEventListener('click', onSettingsOpenerClick, true);
      const cleanupTimer = setTimeout(cleanup, 16000);
      function cleanup() {
        try { clearInterval(intervalId); } catch (_) {}
        try { clearTimeout(cleanupTimer); } catch (_) {}
        try { observer.disconnect(); } catch (_) {}
        try { document.removeEventListener('click', onSettingsOpenerClick, true); } catch (_) {}
      }
    } catch (_) {}
  }

  function schedulePreservedOneTrustStateSync(host = window.location.hostname, expectedGroups = null) {
    if (!shouldCloseOneTrustPreservingDom(host) || !expectedGroups || !Object.keys(expectedGroups).length) return;
    try {
      const stopAt = Date.now() + 60000;
      const burstSync = () => {
        for (const ms of [0, 50, 150, 350, 750, 1500]) {
          try { setTimeout(sync, ms); } catch (_) {}
        }
      };
      const onClick = (event) => {
        const target = event?.target;
        if (!target?.closest?.(ONETRUST_OPEN_CONTROL_SELECTORS.join(', '))) return;
        burstSync();
      };
      const sync = () => {
        if (Date.now() > stopAt) {
          cleanup();
          return;
        }
        syncPreservedOneTrustPreferenceCenter(host, expectedGroups);
      };
      const intervalId = setInterval(sync, 250);
      const observer = new MutationObserver(sync);
      const root = document.body ?? document.documentElement;
      if (root) {
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'checked', 'aria-checked'] });
      }
      document.addEventListener('click', onClick, true);
      const cleanupTimer = setTimeout(cleanup, 61000);
      burstSync();
      function cleanup() {
        try { clearInterval(intervalId); } catch (_) {}
        try { clearTimeout(cleanupTimer); } catch (_) {}
        try { observer.disconnect(); } catch (_) {}
        try { document.removeEventListener('click', onClick, true); } catch (_) {}
      }
    } catch (_) {}
  }

  // UpdateConsent persists consent without necessarily updating OneTrust's reusable
  // preference-center markup. Keep the controls visually aligned whenever that
  // center is opened again, without dispatching events that can re-run consent
  // processing on sites such as Reuters.
  let oneTrustApiVisualStateSync = null;

  function scheduleOneTrustApiVisualStateSync(expectedGroups = null) {
    if (!expectedGroups || !Object.keys(expectedGroups).length) return;
    try {
      if (oneTrustApiVisualStateSync) {
        oneTrustApiVisualStateSync.expectedGroups = expectedGroups;
        return;
      }
      const state = { expectedGroups };
      const sync = () => {
        if (!hasVisibleSelector(ONETRUST_PREFERENCE_CENTER_SELECTORS)) return;
        for (const [id, checked] of Object.entries(state.expectedGroups)) {
          applyOneTrustToggleSilentById(`ot-group-id-${id}`, Boolean(checked));
        }
      };
      const burstSync = () => {
        for (const ms of [0, 50, 150, 350, 750, 1500]) {
          try { setTimeout(sync, ms); } catch (_) {}
        }
      };
      const onClick = (event) => {
        const target = event?.target;
        if (!target?.closest?.(ONETRUST_OPEN_CONTROL_SELECTORS.join(', '))) return;
        burstSync();
      };
      document.addEventListener('click', onClick, true);
      oneTrustApiVisualStateSync = state;
      burstSync();
    } catch (_) {}
  }

  function syncPreservedOneTrustPreferenceCenter(host = window.location.hostname, expectedGroups = null) {
    if (!shouldCloseOneTrustPreservingDom(host) || !expectedGroups) return false;
    let synced = false;
    for (const [id, checked] of Object.entries(expectedGroups)) {
      if (applyOneTrustToggleSilentById(`ot-group-id-${id}`, Boolean(checked))) synced = true;
    }
    return synced;
  }

  function setOneTrustGroupStateById(id, checked) {
    const toggle = document.getElementById(id);
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    if (Boolean(toggle.checked) === checked) return true;
    forceOneTrustToggleState(toggle, checked);
    return true;
  }

  // Like setOneTrustGroupStateById but omits the label click.
  // Used for React-managed toggles in tab-based preference centers (canadiantire.ca,
  // zoom.com) where the label click would fire a reverting change event and flip the
  // toggle back to its original state. Do NOT use this for sites like reuters.com where
  // the reverting label-click event is needed to avoid triggering heavy OneTrust processing.
  function applyOneTrustToggleDirectById(id, checked) {
    const toggle = document.getElementById(id);
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    if (Boolean(toggle.checked) === checked) return true;
    setOneTrustToggleChecked(toggle, checked);
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    toggle.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  function applyOneTrustToggleSilentById(id, checked) {
    const toggle = document.getElementById(id);
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    if (Boolean(toggle.checked) === checked) return true;
    setOneTrustToggleChecked(toggle, checked);
    return true;
  }

  async function commitOneTrustPreferenceProfile(
    prefs,
    method,
    host = window.location.hostname,
    scrollPosition = null,
    applyMethodOverride = null,
  ) {
    const applyMethod = applyMethodOverride ?? applyOneTrustPreferenceProfile(prefs);
    if (!applyMethod) return false;

    const expectedGroups = expectedOneTrustConsentGroupsForPrefs(prefs);
    dispatchPreHandleIfOneTrustFlowStarts(expectedGroups, method, prefs?.globalPreference);
    await delay(250);
    if (applyMethod === 'api') scheduleOneTrustApiVisualStateSync(expectedGroups);

    // When UpdateConsent already persisted consent (API path), skip "Confirm My Choices"
    // on hosts where that click corrupts OneTrust's state. settleOneTrustAfterAction
    // closes the PC via close button / OneTrust.Close() without triggering the corruption.
    if (applyMethod === 'api' && ONETRUST_SKIP_CONFIRM_HOSTS.has(host)) {
      if (Object.keys(expectedGroups).length) {
        await waitForOneTrustConsentGroups(expectedGroups, 1500);
      }
      await settleOneTrustAfterAction(host);
      restoreScrollPosition(scrollPosition);
      if (host !== 'www.zoom.com' && hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) hideVisibleOneTrustSurfaces();
      schedulePreservedOneTrustStateSync(host, expectedGroups);
      scheduleOneTrustPostSaveSettle(host, scrollPosition, expectedGroups);
      if (Object.keys(expectedGroups).length && !(await confirmOneTrustConsentSaved(expectedGroups))) {
        return false;
      }
      return finalizeOneTrustHandled(method, 5000, host);
    }

    const saveSelectors = oneTrustSaveSelectors(host);
    const clicked = clickOneTrustSaveButton(host);
    if (Object.keys(expectedGroups).length) {
      await waitForOneTrustConsentGroups(expectedGroups, clicked ? 1500 : 800);
    }
    if (!clicked) {
      await settleOneTrustAfterAction(host);
      restoreScrollPosition(scrollPosition);
      if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) hideVisibleOneTrustSurfaces();
      schedulePreservedOneTrustStateSync(host, expectedGroups);
      scheduleOneTrustPostSaveSettle(host, scrollPosition, expectedGroups);
      if (Object.keys(expectedGroups).length && !(await confirmOneTrustConsentSaved(expectedGroups))) {
        return false;
      }
      return finalizeOneTrustHandled(method, 5000, host);
    }
    await settleOneTrustAfterAction(host);
    restoreScrollPosition(scrollPosition);
    if (host !== 'www.zoom.com' && hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) hideVisibleOneTrustSurfaces();
    schedulePreservedOneTrustStateSync(host, expectedGroups);
    scheduleOneTrustPostSaveSettle(host, scrollPosition, expectedGroups);
    if (Object.keys(expectedGroups).length && !(await confirmOneTrustConsentSaved(expectedGroups))) {
      return false;
    }
    return finalizeOneTrustHandled(method, 5000, host);
  }

  function applyOneTrustPreferenceProfile(prefs) {
    if (applyOneTrustCustomPreferencesViaApi(prefs)) {
      return 'api';
    }
    return applyOneTrustCustomPreferencesViaDom(prefs) ? 'dom' : false;
  }

  // Returns 'api' if consent was applied via OneTrust.UpdateConsent (no Confirm click
  // needed on some hosts), 'dom' if applied via DOM toggle manipulation (Confirm needed),
  // or false if nothing could be applied.
  function applyOneTrustCustomPreferences(prefs) {
    return applyOneTrustPreferenceProfile(prefs);
  }

  function applyOneTrustCustomPreferencesViaDom(prefs) {
    // Tab-based PC layouts (e.g. FIFA, canadiantire.ca) often expose only the active
    // tab's toggle as "visible". Iterate all known category IDs directly so every
    // category is reconciled regardless of which tab is currently active.
    const categoryEntries = oneTrustCategoryEntries();
    if (categoryEntries.length) {
      let appliedViaId = false;
      for (const entry of categoryEntries) {
        const nextState = desiredOneTrustEntryState(entry, prefs);
        if (nextState === null) continue;
        if (applyOneTrustToggleDirectById(`ot-group-id-${entry.id}`, nextState)) {
          appliedViaId = true;
        }
      }
      if (appliedViaId) return true;
    }

    const toggles = visibleOneTrustToggles();
    if (!toggles.length) return false;

    let appliedAny = false;
    for (const toggle of toggles) {
      const nextState = desiredOneTrustToggleState(toggle, prefs);
      if (nextState === null) continue;
      appliedAny = true;
      if (Boolean(toggle.checked) !== nextState) {
        forceOneTrustToggleState(toggle, nextState);
      }
    }

    return appliedAny;
  }

  function applyOneTrustCustomPreferencesViaApi(prefs) {
    const updateConsent = window.OneTrust?.UpdateConsent;
    if (typeof updateConsent !== 'function') return false;

    const categoryEntries = oneTrustCategoryEntries();
    if (!categoryEntries.length) return false;
    const host = window.location.hostname;
    const skipDomSync = shouldSkipOneTrustApiDomSync(host);
    const visualDomSync = shouldUseVisualOneTrustApiDomSync(host);

    let appliedAny = false;
    for (const entry of categoryEntries) {
      const nextState = desiredOneTrustEntryState(entry, prefs);
      if (nextState === null) continue;
      appliedAny = true;
      try {
        updateConsent('Category', `${entry.id}:${nextState ? '1' : '0'}`);
      } catch (_) {}
      if (skipDomSync) continue;
      if (visualDomSync) {
        applyOneTrustToggleSilentById(`ot-group-id-${entry.id}`, nextState);
      } else {
        applyOneTrustToggleDirectById(`ot-group-id-${entry.id}`, nextState);
      }
    }
    return appliedAny;
  }

  function desiredOneTrustToggleState(toggle, prefs) {
    return desiredOneTrustEntryState({
      id: toggle?.id?.replace(/^ot-group-id-/, '') ?? '',
      label: oneTrustCategoryLabel(toggle?.id?.replace(/^ot-group-id-/, '') ?? '', null),
      text: oneTrustToggleText(toggle),
    }, prefs);
  }

  function oneTrustCategoryKind(entry) {
    const text = entry?.text ?? '';
    const standard = ONETRUST_STANDARD_CATEGORY_KINDS[entry?.id ?? ''];
    if (standard === 'necessary' || /always active/i.test(text)) return 'necessary';
    if (standard) return standard;

    // A label naming two purposes ("Analytics and Advertising") needs the stricter consent.
    const label = entry?.label ?? '';
    if (ONETRUST_NECESSARY_RE.test(label)) return 'necessary';
    if (ONETRUST_ADVERTISING_RE.test(label)) return 'advertising';
    if (ONETRUST_ANALYTICS_RE.test(label)) return 'analytics';
    if (ONETRUST_FUNCTIONAL_RE.test(label)) return 'functional';

    if (ONETRUST_NECESSARY_RE.test(text)) return 'necessary';
    if (ONETRUST_ANALYTICS_RE.test(text)) return 'analytics';
    if (ONETRUST_FUNCTIONAL_RE.test(text)) return 'functional';
    if (ONETRUST_ADVERTISING_RE.test(text)) return 'advertising';
    return null;
  }

  function oneTrustCategoryLabel(id, row) {
    const header = document.getElementById(`ot-header-id-${id}`) ??
      row?.querySelector?.('.ot-cat-header, .category-header, h3, h4, h5');
    const label = header?.textContent || document.getElementById(`ot-group-id-${id}`)?.getAttribute('aria-label') || '';
    return label.replace(/\s+/g, ' ').trim();
  }

  function desiredOneTrustEntryState(entry, prefs) {
    // Privacy-choice `_BG` groups are semantic opt-out controls even when the
    // visible label looks like a targeting/advertising category.
    if (isOneTrustCcpaEntry(entry)) {
      return prefs.ccpaDoNotSell === false;
    }

    switch (oneTrustCategoryKind(entry)) {
      case 'necessary': return true;
      case 'analytics': return Boolean(prefs.analytics);
      case 'functional': return Boolean(prefs.functional);
      case 'advertising': return Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;
      default:
    }

    if (prefs.uncategorized === 'accept') return true;
    if (prefs.uncategorized === 'reject') return false;
    return null;
  }

  function oneTrustToggleText(toggle) {
    const parts = [];
    const label = findToggleLabel(toggle);
    if (label?.textContent) parts.push(label.textContent);

    const row = toggle.closest?.('.ot-cat-item, .ot-accordion-layout, .ot-host-item, .ot-pc-content, .ot-vlst-cntr');
    if (row?.textContent) parts.push(row.textContent);

    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function oneTrustCategoryEntries() {
    const entries = new Map();
    for (const row of document.querySelectorAll(
      '#onetrust-pc-sdk [data-optanongroupid], #onetrust-banner-sdk [data-optanongroupid]'
    )) {
      const id = row.getAttribute('data-optanongroupid') ?? '';
      if (!id) continue;
      const text = row.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const prev = entries.get(id);
      if (!prev || text.length > prev.text.length) {
        entries.set(id, { id, label: oneTrustCategoryLabel(id, row), text });
      }
    }
    return Array.from(entries.values());
  }

  function isOneTrustPrivacyChoicesCcpaFlow() {
    if (document.querySelector(ONETRUST_CCPA_STRUCTURAL_SELECTORS.join(', '))) return true;

    const categoryEntries = oneTrustCategoryEntries();
    if (categoryEntries.some((entry) => isOneTrustCcpaEntry(entry))) return true;

    return Array.from(document.querySelectorAll("input[id^='ot-group-id-']")).some((toggle) =>
      isOneTrustCcpaEntry({
        id: toggle?.id?.replace(/^ot-group-id-/, '') ?? '',
        text: oneTrustToggleText(toggle),
      })
    );
  }

  function isOneTrustCcpaEntry(entry) {
    const id = entry?.id ?? '';
    const text = entry?.text ?? '';
    return ONETRUST_CCPA_GROUP_ID_RE.test(id) || ONETRUST_CCPA_TEXT_RE.test(text);
  }

  function expectedOneTrustConsentGroupsForPrefs(prefs) {
    const expectedGroups = {};
    for (const entry of oneTrustCategoryEntries()) {
      const nextState = desiredOneTrustEntryState(entry, prefs);
      if (nextState === null) continue;
      expectedGroups[entry.id] = nextState;
    }
    return expectedGroups;
  }

  // "The site already holds the user's answer, so leave it alone."
  //
  // Measured on the real www.cnbc.com (2026-09-06, real extension, reject_all): every page
  // view produced a fresh cmp_api:OneTrust:ccpa action — 3 views, 3 actions — even though
  // OptanonConsent already carried OSSTA_BG:0 at t=0 of each load. cnbc.com never shows a
  // banner on those loads (no #onetrust-banner-sdk in the DOM at all); the extension was
  // opening the hidden preference center ITSELF and re-applying a choice that was already
  // saved, so the user saw a modal flash open and closed on every single page and the
  // "cookies eaten" counter kept incrementing for one decision.
  //
  // Deliberately narrow, because a false positive here means silently ignoring a real
  // consent prompt:
  //  - Any VISIBLE OneTrust surface disqualifies the skip. A visible banner or preference
  //    center is the site actively asking, and it gets answered whatever the cookie says.
  //  - Requires a complete prefs object. bootstrapPrefsFromDataset() produces a
  //    globalPreference-only shape whose absent category flags would read as `false` and
  //    manufacture an expectation the user never expressed.
  //  - Requires at least one expected group AND a strict cookie match on every one of
  //    them. No expectations, or a cookie that can't speak for a group, means no evidence,
  //    which means act normally.
  //  - A cookie match alone is not enough. Categories are discovered from the DOM, so a
  //    preference center that hasn't hydrated yet yields a PARTIAL expectation. Measured:
  //    on cnbc.com the incidental numeric groups (1, 4, 6, 7) can match under accept_all
  //    while the CCPA opt-out itself is still opted IN — which skipped the flow and left
  //    `CNBC (Accept + CCPA Opt-Out)` with ot-group-id-OSSTA_BG stuck at true. So every
  //    toggle that IS present must also already hold its desired state, and the
  //    expectation itself has to be decisive — see oneTrustExpectationIsDecisive().
  // Has a real consent decision actually been recorded on this site yet?
  //
  // Measured 2026-09-07 with the extension disabled, so this is the SITE's own behaviour:
  //   www.cnbc.com, fresh visit  -> groups=OSSTA_BG:1,... interactionCount=0,
  //                                 OptanonAlertBoxClosed absent, IsAlertBoxClosed() false,
  //                                 banner visible 1280x173, toggle opted IN
  //   www.marriott.com, settled -> groups=1:1,3:0,4:0,6:0  interactionCount=1,
  //                                 OptanonAlertBoxClosed set, IsAlertBoxClosedAndValid() true
  //
  // So OneTrust itself distinguishes "this is just the site default, nobody has chosen"
  // from "a choice is on record" — and a site default can otherwise look exactly like a
  // saved choice to a plain group comparison. Without this, an early check on a fresh
  // cnbc.com visit could match the default cookie and skip the flow entirely, leaving the
  // user opted in. `OptanonAlertBoxClosed` is accepted as a fallback because
  // ensureOneTrustChoiceRecorded() only ever writes it once a save is confirmed.
  function oneTrustInteractionRecorded() {
    const cookies = document.cookie || '';
    const raw = cookies
      .split('; ')
      .find((part) => part.startsWith('OptanonConsent='))
      ?.slice('OptanonConsent='.length);
    if (!raw) return false;
    try {
      const count = Number(decodeURIComponent(raw).match(/interactionCount=(\d+)/)?.[1] ?? '0');
      if (Number.isFinite(count) && count >= 1) return true;
    } catch (_) {}
    return /(?:^|;\s*)OptanonAlertBoxClosed=/.test(cookies);
  }

  // Does this category actually encode one of the user's choices, or is its state fixed
  // regardless of what they picked?
  //
  // Answered by asking desiredOneTrustEntryState() itself rather than by re-matching ids or
  // label text: flip the four category preferences and see whether the answer changes. That
  // keeps a single source of truth (the regexes and id branches live in one place and can't
  // drift), and it correctly excludes both "Strictly Necessary"/"Always Active" rows and the
  // `uncategorized` catch-all — `uncategorized` is deliberately NOT flipped, so an entry that
  // only fell through to it reads as carrying no preference.
  //
  // This replaces an earlier rule that required a `C000x` or `_BG` id. That rule was written
  // from an inference which direct measurement later disproved, and it silently excluded
  // marriott.com, whose categories are real but numbered `1`/`3`/`4`/`6` and identified only
  // by their labels ("Functional Cookies", "Analytics Cookies", "Advertising, Sale, and
  // Share Cookies").
  function oneTrustEntryCarriesUserPreference(entry, prefs) {
    const flipped = {
      ...prefs,
      functional: !prefs.functional,
      analytics: !prefs.analytics,
      advertising: !prefs.advertising,
      ccpaDoNotSell: !prefs.ccpaDoNotSell,
    };
    const asIs = desiredOneTrustEntryState(entry, prefs);
    const inverted = desiredOneTrustEntryState(entry, flipped);
    return asIs !== null && inverted !== null && asIs !== inverted;
  }

  function oneTrustExpectationIsDecisive(expectedGroups, prefs, preferenceCarryingIds) {
    const ids = Object.keys(expectedGroups);
    if (!ids.length) return false;
    // A site default is not a decision. See oneTrustInteractionRecorded().
    if (!oneTrustInteractionRecorded()) return false;
    // At least one category we verified has to actually encode a user choice. A preference
    // center that has only partly rendered can otherwise expose nothing but always-active
    // rows (measured on cnbc.com: an "Opt-Out Form"/"Always Active" row appears alongside
    // the real opt-out), and matching those proves nothing about the user's preference.
    if (!preferenceCarryingIds.length) return false;
    if (prefs.ccpaDoNotSell === false) return true;
    // The user wants the sale opt-out: either we verified a "_BG" group, or the recorded
    // cookie has none at all (this site has no sale opt-out to get wrong — marriott.com
    // expresses it inside an ordinary advertising category instead).
    if (ids.some((id) => ONETRUST_CCPA_GROUP_ID_RE.test(id))) return true;
    const recorded = readOneTrustConsentGroups();
    return Boolean(recorded) && !Object.keys(recorded).some((id) => ONETRUST_CCPA_GROUP_ID_RE.test(id));
  }

  function oneTrustConsentAlreadySatisfied(prefs) {
    if (typeof prefs?.ccpaDoNotSell !== 'boolean') return false;
    if (hasVisibleSelector(ONETRUST_ACTIONABLE_SURFACE_SELECTORS)) return false;
    if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return false;

    const entries = oneTrustCategoryEntries();
    const expectedGroups = {};
    const preferenceCarryingIds = [];
    for (const entry of entries) {
      const desired = desiredOneTrustEntryState(entry, prefs);
      if (desired === null) continue;
      expectedGroups[entry.id] = desired;
      if (oneTrustEntryCarriesUserPreference(entry, prefs)) preferenceCarryingIds.push(entry.id);
      // Positive evidence the choice has NOT been applied: the control itself disagrees.
      const toggle = document.getElementById(`ot-group-id-${entry.id}`);
      if (toggle && Boolean(toggle.checked) !== desired) return false;
    }
    if (!oneTrustExpectationIsDecisive(expectedGroups, prefs, preferenceCarryingIds)) return false;

    return oneTrustConsentGroupsStrictMatch(expectedGroups);
  }

  function closeZoomOneTrustBannerIfVisible() {
    const btn = document.querySelector('.onetrust-close-btn-handler.ot-close-icon.banner-close-button');
    if (!btn || !isVisible(btn)) return false;
    try {
      btn.click();
      return true;
    } catch (_) {
      return dispatchSyntheticClick(btn);
    }
  }

  function closeOneTrustUSNatModal() {
    const removeHiddenToo = ONETRUST_AGGRESSIVE_CLEANUP_HOSTS.has(window.location.hostname);
    const selectors = ONETRUST_SURFACE_ONLY_CLEANUP_HOSTS.has(window.location.hostname)
      ? ONETRUST_VISIBLE_SELECTORS
      : [
        ...ONETRUST_VISIBLE_SELECTORS,
        '.ot-sdk-container',
        '.ot-sdk-row',
      ];
    // Only remove elements that are currently visible. Hidden elements (e.g. the
    // preference-center SDK container that OneTrust re-uses for "Your Privacy Choices")
    // must be left in the DOM so the CMP can show correct state when the user opens
    // them later.
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (removeHiddenToo || isVisible(el)) el.remove?.();
      }
    }
    try {
      document.body?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      document.documentElement?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      if (document.body) document.body.style.overflow = '';
    } catch (_) {}
  }

  function closeOneTrustPreferenceCenterIfVisible() {
    const btn = document.querySelector('#close-pc-btn-handler, .onetrust-close-btn-handler.ot-close-icon:not(.banner-close-button)');
    if (btn && isVisible(btn)) {
      try {
        btn.click();
        return true;
      } catch (_) {
        return dispatchSyntheticClick(btn);
      }
    }

    try {
      if (typeof window.OneTrust?.Close === 'function') {
        window.OneTrust.Close();
        return true;
      }
    } catch (_) {}

    return false;
  }

  function closeVisibleOneTrustSurface() {
    const btn = firstVisibleElement([
      '#close-pc-btn-handler',
      '#onetrust-close-btn-container button',
      '.onetrust-close-btn-handler.ot-close-icon.banner-close-button',
      '.onetrust-close-btn-handler.banner-close-button',
      '.onetrust-close-btn-handler.ot-close-icon:not(.banner-close-button)',
    ]);
    if (btn) {
      try {
        btn.click();
        return true;
      } catch (_) {
        return dispatchSyntheticClick(btn);
      }
    }

    try {
      if (typeof window.OneTrust?.Close === 'function') {
        window.OneTrust.Close();
        return true;
      }
    } catch (_) {}

    return false;
  }

  function hideOneTrustSurfacesVisually() {
    if (document.documentElement?.dataset.emcZoomOneTrustUserOpen === 'true') return;
    // Sets display:none via inline style on OneTrust surfaces WITHOUT removing elements
    // from the DOM or calling OneTrust's JS close logic. Used for zoom.com where every close
    // mechanism (Confirm, close button, OneTrust.Close()) removes .onetrust-pc-dark-filter
    // from the DOM — which breaks the footer "Cookie Settings" link because otBannerSdk
    // calls removeAttribute("style") on that element to unhide it when reopening.
    //
    // IMPORTANT: Do NOT hide #onetrust-consent-sdk on zoom.com. Zoom's OneTrust build
    // (202409.2.0) nests both #onetrust-pc-sdk and .onetrust-pc-dark-filter INSIDE
    // #onetrust-consent-sdk. If we set display:none on the parent container, the footer
    // link's removeAttribute("style") only clears inline style on the children — the parent
    // stays display:none, making the children invisible regardless. By hiding children
    // individually and leaving #onetrust-consent-sdk without an inline style override,
    // fetchAndSetupPC() can unhide the PC correctly.
    const zoomHideSelectors = [
      '#onetrust-banner-sdk',
      '#onetrust-pc-sdk',
      '.onetrust-pc-dark-filter',
    ];
    for (const sel of zoomHideSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        try { el.style.display = 'none'; } catch (_) {}
      }
    }
    try {
      document.body?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      document.documentElement?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      if (document.body) document.body.style.overflow = '';
    } catch (_) {}
  }

  function hideVisibleOneTrustSurfaces() {
    for (const sel of ONETRUST_VISIBLE_SELECTORS) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        try { el.style.display = 'none'; } catch (_) {}
      }
    }
    try {
      document.body?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      document.documentElement?.classList?.remove('ot-overflow-hidden', 'ot-no-scroll');
      if (document.body) document.body.style.overflow = '';
    } catch (_) {}
  }

  async function settleOneTrustAfterAction(host = window.location.hostname) {
    if (ONETRUST_VISUAL_HIDE_CLOSE_HOSTS.has(host)) {
      await delay(250);
      hideOneTrustSurfacesVisually();
      return;
    }

    if (shouldCloseOneTrustPreservingDom(host)) {
      await delay(250);
      const started = Date.now();
      while (Date.now() - started < 2500) {
        if (!hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return;
        closeOneTrustPreferenceCenterIfVisible();
        await delay(200);
      }
      return;
    }

    if (host === 'www.zoom.com') {
      await delay(250);
      closeZoomOneTrustBannerIfVisible();
      return;
    }

    await delay(250);
    const closeStarted = Date.now();
    while (Date.now() - closeStarted < 1500) {
      if (!hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return;
      if (!closeVisibleOneTrustSurface()) break;
      await delay(200);
    }
    if (!hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) return;
    if (document.cookie.includes('OptanonConsent=')) {
      hideVisibleOneTrustSurfaces();
      return;
    }

    if (shouldForceOneTrustCleanup(host)) {
      const btn = document.querySelector('#onetrust-accept-btn-handler');
      if (btn && isVisible(btn)) dispatchSyntheticClick(btn);
      await delay(250);
      if (hasVisibleSelector(ONETRUST_VISIBLE_SELECTORS)) {
        scheduleOneTrustCleanup();
      }
    }
  }

  function scheduleOneTrustCleanup() {
    closeOneTrustUSNatModal();
    startOneTrustCleanupWatch();
    try {
      setTimeout(() => closeOneTrustUSNatModal(), 1200);
      setTimeout(() => closeOneTrustUSNatModal(), 3500);
    } catch (_) {}
  }

  let oneTrustCleanupWatchTimer = null;
  let oneTrustCleanupObserver = null;

  function startOneTrustCleanupWatch() {
    if (!ONETRUST_AGGRESSIVE_CLEANUP_HOSTS.has(window.location.hostname)) return;
    closeOneTrustUSNatModal();
    try { oneTrustCleanupObserver?.disconnect(); } catch (_) {}
    try { clearTimeout(oneTrustCleanupWatchTimer); } catch (_) {}
    const root = document.body ?? document.documentElement;
    if (root) {
      oneTrustCleanupObserver = new MutationObserver(() => closeOneTrustUSNatModal());
      try {
        oneTrustCleanupObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
      } catch (_) {}
    }
    try {
      oneTrustCleanupWatchTimer = setTimeout(() => {
        try { oneTrustCleanupObserver?.disconnect(); } catch (_) {}
        oneTrustCleanupObserver = null;
        oneTrustCleanupWatchTimer = null;
      }, ONETRUST_CLEANUP_WATCH_MS);
    } catch (_) {}
  }

  async function waitForOneTrustTogglesState(checked, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const toggles = visibleOneTrustToggles();
      if (toggles.length === 0 || toggles.every((t) => Boolean(t.checked) === checked)) return true;
      await delay(50);
    }
    const toggles = visibleOneTrustToggles();
    return toggles.length === 0 || toggles.every((t) => Boolean(t.checked) === checked);
  }

  // Sets toggles to the requested state via native setter + change/input events only —
  // no label click. Called immediately before clicking Submit so the DOM state is read
  // before React's async reconciliation runs. A label click would fire React's onClick
  // synchronously, potentially causing a re-render that reverts the checked state before
  // Submit fires.
  function setOneTrustTogglesNow(checked) {
    for (const toggle of visibleOneTrustToggles()) {
      if (Boolean(toggle.checked) === checked) continue;
      setOneTrustToggleChecked(toggle, checked);
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
      toggle.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function setOneTrustTogglesSilently(checked) {
    for (const toggle of visibleOneTrustToggles()) {
      if (Boolean(toggle.checked) === checked) continue;
      setOneTrustToggleChecked(toggle, checked);
    }
  }

  function setOneTrustCategoryEntriesSilently(checked) {
    let appliedAny = false;
    for (const entry of oneTrustCategoryEntries()) {
      if (applyOneTrustToggleSilentById(`ot-group-id-${entry.id}`, checked)) {
        appliedAny = true;
      }
    }
    if (appliedAny) return true;
    setOneTrustTogglesSilently(checked);
    return false;
  }

  function readOneTrustConsentGroups() {
    const raw = document.cookie
      .split('; ')
      .find((part) => part.startsWith('OptanonConsent='))
      ?.slice('OptanonConsent='.length);
    if (!raw) return null;

    try {
      const decoded = decodeURIComponent(raw);
      const groupText = decoded.match(/groups=([^&]+)/)?.[1] ?? '';
      return Object.fromEntries(
        groupText
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean)
          .map((entry) => {
            const [group, value] = entry.split(':');
            return [group, value === '1'];
          })
      );
    } catch (_) {
      return null;
    }
  }

  // Strict verification, with a patient last-resort fallback kept OUT of the polling loop.
  //
  // Three attempts at this rule, each corrected by a real failure:
  //  1. Tolerant from the start → declared success before the opt-out was written
  //     (`CNBC (Accept + CCPA Opt-Out)` left the user opted IN).
  //  2. Strict forever → a group OneTrust never records in `groups=` (CCPA "_BG" opt-outs)
  //     read as permanent failure, so the flow never concluded success, never recorded the
  //     choice, and the site re-prompted on every page view (live cnbc.com report).
  //  3. Tolerant at the normal 2s deadline → still too eager: cnbc.com needs longer than
  //     that to settle, so accepting early stopped work it hadn't finished.
  //
  // So: poll STRICTLY, and only after a deliberately patient window fall back to the
  // weaker evidence — consent was written, and every group we can actually see holds what
  // we asked for. Absence alone is never sufficient (some expected group must be present),
  // so "nothing written" still reads as failure.
  function oneTrustConsentGroupsStrictMatch(expectedGroups) {
    const groups = readOneTrustConsentGroups();
    return Boolean(groups &&
      Object.entries(expectedGroups).every(([group, expected]) => groups[group] === Boolean(expected)));
  }

  // The fallback is deliberately narrow: it only forgives an absent group whose id looks
  // like a CCPA opt-out ("_BG" suffix), because those are the ones OneTrust genuinely does
  // not record in `groups=`. An ordinary C000x category that is missing almost always just
  // means "not written yet", and forgiving those made cnbc.com stop working before it had
  // finished — so those stay strict and keep the flow trying.
  function oneTrustConsentGroupsAcceptableAtDeadline(expectedGroups) {
    const groups = readOneTrustConsentGroups();
    if (!groups) return false;
    let sawPresentGroup = false;
    for (const [group, expected] of Object.entries(expectedGroups)) {
      if (!(group in groups)) {
        // Cookie can't speak for this group. Only a CCPA "_BG" opt-out gets the benefit of
        // the doubt, and even then only if the control itself corroborates it: an unflipped
        // toggle is positive evidence the save has NOT finished, and accepting there is
        // what left `CNBC (Accept + CCPA Opt-Out)` opted IN. Absent cookie AND absent
        // control is the only genuinely unverifiable case.
        if (!ONETRUST_CCPA_GROUP_ID_RE.test(group)) return false;
        const toggle = document.getElementById(`ot-group-id-${group}`);
        if (toggle && Boolean(toggle.checked) !== Boolean(expected)) return false;
        continue;
      }
      sawPresentGroup = true;
      if (groups[group] !== Boolean(expected)) return false;
    }
    return sawPresentGroup;
  }

  async function waitForOneTrustConsentGroups(expectedGroups, timeoutMs) {
    if (!expectedGroups || Object.keys(expectedGroups).length === 0) return true;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (oneTrustConsentGroupsStrictMatch(expectedGroups)) return true;
      await delay(100);
    }
    return oneTrustConsentGroupsStrictMatch(expectedGroups);
  }

  // Final "did the save actually take?" decision. Patient on purpose: this runs once, after
  // the click, and being slow here is far cheaper than concluding either failure (which
  // re-runs the whole flow) or success (which stops work that hasn't finished) too early.
  async function confirmOneTrustConsentSaved(expectedGroups) {
    if (!expectedGroups || Object.keys(expectedGroups).length === 0) return true;
    if (await waitForOneTrustConsentGroups(expectedGroups, 6000)) return true;
    return oneTrustConsentGroupsAcceptableAtDeadline(expectedGroups);
  }

  function disableVisibleOneTrustToggles() {
    for (const toggle of visibleOneTrustToggles()) {
      if (!toggle.checked) continue;
      forceOneTrustToggleState(toggle, false);
    }
  }

  // Mirror of disableVisibleOneTrustToggles — turns unchecked (OFF) toggles ON.
  // Used when ccpaDoNotSell=false (user allows data selling) in USNat/CCPA mode.
  function enableVisibleOneTrustToggles() {
    for (const toggle of visibleOneTrustToggles()) {
      if (toggle.checked) continue; // already ON — skip
      forceOneTrustToggleState(toggle, true);
    }
  }

  function visibleOneTrustToggles() {
    return Array.from(document.querySelectorAll(
      ".category-switch-handler, input[id^='ot-group-id-']"
    )).filter((el) =>
      isOneTrustToggleInteractable(el) &&
      !el.disabled &&
      el.getAttribute('aria-disabled') !== 'true'
    );
  }

  function isOneTrustToggleInteractable(toggle) {
    if (isVisible(toggle)) return true;
    const label = findToggleLabel(toggle);
    return Boolean(label && isVisible(label));
  }

  // Sets a checkbox toggle to the desired state in a way that works with React
  // controlled inputs. React overrides the native 'checked' property setter to
  // track changes; simply setting el.checked = x doesn't fire React's onChange.
  // We bypass React's override by calling the native prototype setter directly,
  // then dispatch 'change' and 'input' events so React's reconciler picks it up.
  // A synthetic click on the label is also fired as a belt-and-suspenders fallback.
  function forceOneTrustToggleState(toggle, checked) {
    // Native setter — bypasses React's property descriptor override
    setOneTrustToggleChecked(toggle, checked);
    // React's synthetic event system listens for native change/input events
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    toggle.dispatchEvent(new Event('input', { bubbles: true }));
    // Belt-and-suspenders: also click the label.
    // On some OneTrust builds (e.g. reuters.com) the label click fires a reverting
    // change event (checked → !checked) that tells OneTrust's handler "state unchanged"
    // — without it, the single change(false) triggers heavy consent processing that
    // hangs the page. For React-managed custom-preference flows (canadiantire.ca, zoom.com)
    // we use applyOneTrustToggleDirectById instead, which omits this label click.
    const label = findToggleLabel(toggle);
    if (label) dispatchSyntheticClick(label);
  }

  function setOneTrustToggleChecked(toggle, checked) {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'checked'
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(toggle, checked);
    } else {
      toggle.checked = checked;
    }
  }

  function findToggleLabel(toggle) {
    if (!toggle) return null;
    if (toggle.id && typeof CSS?.escape === 'function') {
      const explicit = document.querySelector(`label[for="${CSS.escape(toggle.id)}"]`);
      if (explicit) return explicit;
    }
    return toggle.parentElement?.querySelector('.ot-switch-nob, .ot-tgl-cntr, .category-switch-handler') ?? null;
  }

  async function waitForNikeCheckbox(timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const el = document.getElementById('a11y-do-not-share');
      if (el) return el;
      await delay(150);
    }
    return null;
  }

  // Checks Nike's "Do Not Share My Information" checkbox (opt-out direction only).
  // checkbox.click() is the most reliable trigger for Nike's React onChange, which
  // sets the ni_c cookie client-side. The label click is also fired as a fallback.
  function setNikeCheckbox(checkbox) {
    try { checkbox.click(); } catch (_) {}
    const label = document.querySelector(`label[for="${CSS.escape(checkbox.id)}"]`);
    if (label && !checkbox.checked) dispatchSyntheticClick(label);
  }

  function clickFirstVisible(selectors) {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!isVisible(el)) continue;
      return activateVisibleElement(el);
    }
    return false;
  }

  function activateVisibleElement(el) {
    if (!el) return false;
    try {
      el.focus?.({ preventScroll: true });
      el.click?.();
      return true;
    } catch (_) {}
    return dispatchSyntheticClick(el);
  }

  async function waitForUsercentricsActiveSurfaceDismissed(timeoutMs = 2500) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (!hasVisibleUsercentricsActiveSurface()) return true;
      await delay(100);
    }
    return !hasVisibleUsercentricsActiveSurface();
  }

  function hasVisibleUsercentricsActiveSurface() {
    const hosts = Array.from(document.querySelectorAll('#usercentrics-cmp-ui, #usercentrics-root, [data-testid="uc-banner"]'));
    for (const host of hosts) {
      const root = host.shadowRoot ?? host;
      const modal = root.querySelector('[role="dialog"][aria-modal="true"], [role="dialog"][aria-modal=true]');
      if (isUsercentricsVisible(modal)) return true;

      // Leaders Island retains #uc-main-dialog as the 64px fingerprint launcher
      // after saving consent. It is not an active CMP surface unless it still
      // contains a consent action; treating the launcher as a dialog prevents
      // the completed action from ever being reported.
      const dialog = root.querySelector('#uc-main-dialog');
      if (isUsercentricsVisible(dialog) && dialog.querySelector(
        '#accept, #more, #deny, #reject, #save, [data-testid*="accept"], [data-testid*="deny"], [data-testid*="save"], [data-action-type]:not([data-action-type="more-privacy"]), button[data-action="consent"]:not(.fingerprint)'
      )) return true;

      const banner = root.querySelector('[data-testid="uc-banner"]');
      if (isUsercentricsVisible(banner) && banner.querySelector(
        '[data-action="consent"], [data-action-type], button[aria-label*="Accept" i], button[aria-label*="Deny" i], button[aria-label*="Reject" i], button[aria-label*="Save" i]'
      )) return true;
    }
    return false;
  }

  function dispatchUsercentricsPreHandle(method, preference) {
    _usercentricsPendingAction = {
      method,
      preference,
      timestamp: Date.now(),
    };
    scheduleUsercentricsDismissalReport(method);
    document.dispatchEvent(new CustomEvent('__emc_pre_handle__', {
      detail: {
        method,
        preference,
      },
    }));
  }

  function ensureUsercentricsEventListener() {
    if (_usercentricsEventListenerInstalled || typeof window?.addEventListener !== 'function') return;
    _usercentricsEventListenerInstalled = true;
    window.addEventListener('UC_UI_CMP_EVENT', (event) => {
      const pending = _usercentricsPendingAction;
      const type = String(
        event?.detail?.type ?? event?.detail?.event ?? event?.detail?.action ?? event?.detail ?? ''
      ).toUpperCase();
      if (pending && Date.now() - pending.timestamp <= 15000) {
        const expectedType = pending.preference === 'accept_all'
          ? 'ACCEPT_ALL'
          : pending.preference === 'reject_all'
            ? 'DENY_ALL'
            : 'SAVE';
        if (type !== expectedType) return;
        void reportUsercentricsHandledFromConsentEvent(pending.method);
        return;
      }

      // A user may open the privacy center manually. In that case there is no
      // extension pre-handle token, but a completed Usercentrics choice is still
      // a real action and must be counted after the surface closes.
      if (!LEADERS_ISLAND_USERCENTRICS_HOSTS.has(window.location.hostname)) return;
      const method = type === 'ACCEPT_ALL'
        ? 'cmp_api:UC_UI:accept_all'
        : type === 'DENY_ALL'
          ? 'cmp_api:UC_UI:reject_all'
          : type === 'SAVE'
            ? 'cmp_api:UC_UI:custom'
            : null;
      if (method) void reportUsercentricsHandledFromConsentEvent(method);
    });
  }

  async function reportUsercentricsHandledFromConsentEvent(method) {
    if (_handled) return method;
    // UC_UI_CMP_EVENT confirms that Usercentrics committed the decision, but it
    // can fire before the first-layer UI has finished closing. Do not report a
    // handled action while a visible Usercentrics surface is still present:
    // main.js stops further handling as soon as __emc_handled__ is dispatched.
    await delay(150);
    if (_handled) return method;
    // Keep the event-backed action alive through a slow CMP close. Some
    // Usercentrics builds commit immediately but remove the first layer several
    // seconds later; clearing the pending action at event time loses the only
    // reliable counter signal in that case.
    if (!(await waitForUsercentricsActiveSurfaceDismissed(12000))) return false;
    if (_handled) return method;
    _usercentricsPendingAction = null;
    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method }
    }));
    return method;
  }

  function scheduleUsercentricsDismissalReport(method, timeoutMs = 12000) {
    const pending = _usercentricsPendingAction;
    if (!pending || pending.method !== method) return;
    const pendingTimestamp = pending.timestamp;
    void (async () => {
      const deadline = Date.now() + timeoutMs;
      let sawVisibleSurface = false;
      while (Date.now() < deadline) {
        if (_handled) return;
        const current = _usercentricsPendingAction;
        if (!current || current.method !== method || current.timestamp !== pendingTimestamp) return;
        if (hasVisibleUsercentricsActiveSurface()) {
          sawVisibleSurface = true;
        } else if (sawVisibleSurface) {
          _usercentricsPendingAction = null;
          _handled = true;
          document.dispatchEvent(new CustomEvent('__emc_handled__', {
            detail: { method }
          }));
          return;
        }
        await delay(100);
      }
    })();
  }

  async function buildUsercentricsServiceDecisions(api, prefs) {
    const services = await readUsercentricsServices(api);
    return services
      .filter((service) => service && !service.isEssential && !service.isHidden)
      .map((service) => {
        const id = usercentricsServiceId(service);
        if (!id) return null;
        return {
          id,
          serviceId: id,
          consent: usercentricsDesiredServiceConsent(service, prefs),
        };
      })
      .filter(Boolean);
  }

  async function readUsercentricsServices(api) {
    for (const name of ['getServicesBaseInfo', 'getServices', 'getServicesFullInfo']) {
      const fn = api?.[name];
      if (typeof fn !== 'function') continue;
      try {
        const value = await Promise.resolve(fn.call(api));
        if (Array.isArray(value)) return value;
      } catch (_) {}
    }
    return [];
  }

  function usercentricsServiceId(service) {
    return service?.id ?? service?.serviceId ?? service?.processorId ?? null;
  }

  function usercentricsDesiredServiceConsent(service, prefs) {
    if (LEADERS_ISLAND_USERCENTRICS_HOSTS.has(window.location.hostname)) {
      const description = [service?.description, service?.purpose].filter(Boolean).join(' ');
      if (/\b(analy[sz]e|analysis|usage behavior|measure|performance|statistics?)\b/i.test(description)) {
        const descriptionDecision = usercentricsDesiredConsentForText(description, prefs);
        if (descriptionDecision !== null) return descriptionDecision;
      }
    }
    const category = [
      service?.categorySlug,
      service?.category?.slug,
      service?.category?.name,
      service?.categoryName,
    ].filter(Boolean).join(' ');
    if (LEADERS_ISLAND_USERCENTRICS_HOSTS.has(window.location.hostname) && /\bfunctional\b/i.test(category)) {
      // This publisher uses Usercentrics' Functional label for usage measurement.
      return Boolean(prefs.analytics);
    }
    const serviceText = [
      service?.name,
      service?.description,
      service?.processorId,
    ].filter(Boolean).join(' ');
    const categoryDecision = usercentricsDesiredConsentForText(category, prefs);
    if (categoryDecision !== null) return categoryDecision;
    const serviceDecision = usercentricsDesiredConsentForText(serviceText, prefs);
    if (serviceDecision !== null) return serviceDecision;
    return prefs.uncategorized === 'accept';
  }

  function usercentricsDesiredConsentForText(text, prefs) {
    const normalized = String(text || '').toLowerCase();
    if (!normalized) return null;
    if (/\b(essential|necessary|required)\b/.test(normalized)) return true;
    if (/\b(marketing|advertis(?:ing|ement)?|targeting)\b/.test(normalized)) {
      return Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;
    }
    if (/\b(functional|preferences?|personalization|personalisation)\b/.test(normalized)) {
      return Boolean(prefs.functional) || prefs.uncategorized === 'accept';
    }
    if (/\b(analytics?|statistics?|performance|measurement)\b/.test(normalized)) {
      return Boolean(prefs.analytics);
    }
    return null;
  }

  async function applyUsercentricsBulkConsent(api, accepted) {
    const methodNames = accepted
      ? ['acceptAllConsents', 'acceptAllServices']
      : ['denyAllConsents', 'denyAllServices'];
    for (const name of methodNames) {
      const fn = api?.[name];
      if (typeof fn !== 'function') continue;
      try {
        await Promise.resolve(fn.call(api));
        return true;
      } catch (_) {}
    }
    return false;
  }

  function canApplyUsercentricsBulkConsent(api, accepted) {
    const methodNames = accepted
      ? ['acceptAllConsents', 'acceptAllServices']
      : ['denyAllConsents', 'denyAllServices'];
    return methodNames.some((name) => typeof api?.[name] === 'function');
  }

  function canApplyUsercentricsServiceDecisions(api) {
    return ['updateServices', 'updateServicesConsents', 'updateServiceConsent']
      .some((name) => typeof api?.[name] === 'function');
  }

  async function applyUsercentricsServiceDecisions(api, decisions) {
    if (!decisions.length) return false;
    for (const name of ['updateServices', 'updateServicesConsents']) {
      const fn = api?.[name];
      if (typeof fn !== 'function') continue;
      try {
        await Promise.resolve(fn.call(api, decisions));
        await persistUsercentricsConsentsIfNeeded(api);
        return true;
      } catch (_) {}
    }

    const single = api?.updateServiceConsent;
    if (typeof single === 'function') {
      try {
        for (const decision of decisions) {
          await Promise.resolve(single.call(api, decision));
        }
        await persistUsercentricsConsentsIfNeeded(api);
        return true;
      } catch (_) {}
    }

    return false;
  }

  async function reportUsercentricsHandledAfterDismissal(api, method) {
    if (_handled) return method;
    await dismissUsercentricsUi(api);
    if (await waitForUsercentricsActiveSurfaceDismissed(2500)) {
      if (_handled) return method;
      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: { method }
      }));
      return method;
    }
    scheduleUsercentricsDismissalReport(method);
    return false;
  }

  async function executeUsercentricsOfficialUiFlow(prefs, method) {
    const roots = usercentricsRoots();
    if (!roots.length) return false;

    if (prefs.globalPreference === 'accept_all') {
      const clicked = clickUsercentricsActionWithPreHandle(
        roots,
        ['#accept', '[data-action-type="accept"]', '[data-testid="uc-accept-all-button"]', 'button[aria-label*="Accept" i]'],
        /^(?:accept all|accept|allow all|agree)$/i,
        method,
        prefs.globalPreference,
      );
      return clicked ? reportUsercentricsHandledFromOfficialUi(method) : false;
    }

    if (prefs.globalPreference === 'custom') {
      const opened = clickFirstVisibleInUsercentricsRoots(
        roots,
        ['#more', '[data-action-type="more"]', '[data-testid="uc-more-button"]', 'button[aria-label*="More Information" i]'],
      ) || clickUsercentricsButtonByText(roots, /(?:more information|settings|preferences|privacy settings)/i);
      if (!opened) return false;
      const expandedRoots = await waitForUsercentricsPreferenceRoots();
      if (!expandedRoots.length) return false;
      if (!(await applyUsercentricsOfficialUiCustomPreferences(expandedRoots, prefs))) return false;
      const saved = clickUsercentricsActionWithPreHandle(
        expandedRoots,
        ['#save', '[data-action-type="save"]', '[data-testid="uc-save-button"]'],
        /^(?:save services|save settings|save preferences|save)$/i,
        method,
        prefs.globalPreference,
      );
      return saved ? reportUsercentricsHandledFromOfficialUi(method) : false;
    }

    const rejectedDirectly = clickUsercentricsActionWithPreHandle(
      roots,
      ['#deny', '#reject', '[data-action-type="deny"]', '[data-action-type="reject"]', '[data-testid="uc-deny-all-button"]', 'button[aria-label*="Deny" i]', 'button[aria-label*="Reject" i]'],
      /^(?:deny all|reject all|decline all|deny|reject|decline)$/i,
      method,
      prefs.globalPreference,
    );
    if (rejectedDirectly) return reportUsercentricsHandledFromOfficialUi(method);

    const opened = clickFirstVisibleInUsercentricsRoots(
      roots,
      ['#more', '[data-action-type="more"]', '[data-testid="uc-more-button"]', 'button[aria-label*="More Information" i]'],
    ) || clickUsercentricsButtonByText(roots, /(?:more information|settings|preferences|privacy settings)/i);
    if (!opened) return false;
    await delay(300);
    const expandedRoots = usercentricsRoots();
    const rejectedFromPreferences =
      clickUsercentricsActionWithPreHandle(
        expandedRoots,
        ['#deny', '#reject', '[data-action-type="deny"]', '[data-action-type="reject"]', '[data-testid="uc-deny-all-button"]', 'button[aria-label*="Deny" i]', 'button[aria-label*="Reject" i]'],
        /^(?:deny all|reject all|decline all|deny|reject|decline)$/i,
        method,
        prefs.globalPreference,
      ) ||
      clickUsercentricsActionWithPreHandle(
        expandedRoots,
        ['#save', '[data-action-type="save"]', '[data-testid="uc-save-button"]'],
        /^(?:save services|save settings|save preferences|save)$/i,
        method,
        prefs.globalPreference,
      );
    return rejectedFromPreferences ? reportUsercentricsHandledFromOfficialUi(method) : false;
  }

  async function reportUsercentricsHandledFromOfficialUi(method) {
    if (_handled) return method;
    if (await waitForUsercentricsActiveSurfaceDismissed(5000)) {
      if (_handled) return method;
      _handled = true;
      document.dispatchEvent(new CustomEvent('__emc_handled__', {
        detail: { method }
      }));
      return method;
    }
    scheduleUsercentricsDismissalReport(method);
    return false;
  }

  function usercentricsRoots() {
    const roots = [];
    for (const host of document.querySelectorAll('#usercentrics-cmp-ui, #usercentrics-root, [data-testid="uc-banner"]')) {
      const root = host.shadowRoot ?? host;
      if (!roots.includes(root)) roots.push(root);
    }
    return roots;
  }

  function clickFirstVisibleInUsercentricsRoots(roots, selectors, options = {}) {
    for (const root of roots) {
      for (const selector of selectors) {
        for (const el of root.querySelectorAll(selector)) {
          if (!isUsercentricsVisible(el)) continue;
          options.beforeClick?.();
          return activateVisibleElement(el);
        }
      }
    }
    return false;
  }

  function clickUsercentricsButtonByText(roots, pattern, options = {}) {
    for (const root of roots) {
      for (const button of root.querySelectorAll('button, a, [role="button"]')) {
        if (!isUsercentricsVisible(button)) continue;
        const text = button.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        if (!pattern.test(text)) continue;
        options.beforeClick?.();
        return activateVisibleElement(button);
      }
    }
    return false;
  }

  function clickUsercentricsActionWithPreHandle(roots, selectors, textPattern, method, preference) {
    const beforeClick = () => dispatchUsercentricsPreHandle(method, preference);
    return clickFirstVisibleInUsercentricsRoots(roots, selectors, { beforeClick }) ||
      clickUsercentricsButtonByText(roots, textPattern, { beforeClick });
  }

  function isUsercentricsVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      Number(style.opacity || '1') > 0 &&
      style.pointerEvents !== 'none' &&
      el.getAttribute?.('aria-hidden') !== 'true';
  }

  async function waitForUsercentricsPreferenceRoots(timeoutMs = 1800) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const roots = usercentricsRoots();
      if (roots.some((root) => usercentricsPreferenceControls(root).length > 0 ||
        root.querySelector('#save, [data-action-type="save"], [data-testid="uc-save-button"]'))) {
        return roots;
      }
      await delay(100);
    }
    return usercentricsRoots();
  }

  async function applyUsercentricsOfficialUiCustomPreferences(roots, prefs) {
    const desiredFunctional = Boolean(prefs.functional) || prefs.uncategorized === 'accept';
    const desiredAnalytics = Boolean(prefs.analytics);
    const desiredAdvertising = Boolean(prefs.advertising) && prefs.ccpaDoNotSell === false;
    const rules = LEADERS_ISLAND_USERCENTRICS_HOSTS.has(window.location.hostname)
      ? [
        // Leaders Island labels its usage-measurement category "Functional". The
        // category label is the stable identifier; the explanatory text is not
        // always included in the control's accessible name across CMP revisions.
        { patterns: [/\bfunctional\b/i, /\banalytics?\b/i, /\b(?:analy[sz]e|analysis|usage behavior|measure|performance|statistics?)\b/i], checked: desiredAnalytics },
        { patterns: [/\badvertis(?:ing|ement)?\b/i, /\bmarketing\b/i, /\btargeting\b/i], checked: desiredAdvertising },
      ]
      : [
        { patterns: [/\bfunctional\b/i, /\bpreferences?\b/i, /\bpersonalization\b/i], checked: desiredFunctional },
        { patterns: [/\banalytics?\b/i, /\bstatistics?\b/i, /\bperformance\b/i, /\bmeasurement\b/i], checked: desiredAnalytics },
        { patterns: [/\badvertis(?:ing|ement)?\b/i, /\bmarketing\b/i, /\btargeting\b/i], checked: desiredAdvertising },
      ];
    const applied = [];
    for (const rule of rules) {
      const control = findUsercentricsPreferenceControl(roots, rule.patterns);
      if (!control) {
        applied.push(null);
        continue;
      }
      applied.push(setUsercentricsPreferenceControlState(control, rule.checked));
    }
    return applied.some((result) => result === true) && applied.every((result) => result !== false);
  }

  function findUsercentricsPreferenceControl(roots, patterns) {
    for (const root of roots) {
      for (const control of usercentricsPreferenceControls(root)) {
        const identity = usercentricsControlIdentity(control, root);
        if (!identity) continue;
        if (patterns.some((pattern) => pattern.test(identity))) return control;
        if (/\b(essential|necessary|required)\b/i.test(identity)) continue;
      }
    }
    return null;
  }

  function usercentricsPreferenceControls(root) {
    return Array.from(root.querySelectorAll(
      'input[type="checkbox"], input[type="radio"], [role="switch"], [role="checkbox"][aria-checked], button[aria-checked], button[aria-pressed], [aria-checked][tabindex], [aria-pressed][tabindex], [data-state="checked"], [data-state="unchecked"], [data-checked]'
    )).filter((control) => {
      if (!isVisible(control) && !control.closest?.('label, [role="switch"], [aria-checked]')) return false;
      if (control.disabled || control.getAttribute?.('aria-disabled') === 'true') return false;
      return readUsercentricsPreferenceControlState(control) !== null;
    });
  }

  function usercentricsControlIdentity(control, root) {
    const parts = [
      control.getAttribute?.('aria-label') ?? '',
      control.getAttribute?.('data-testid') ?? '',
      control.id ?? '',
      textFromIdRefs(control, 'aria-labelledby', root),
      textFromIdRefs(control, 'aria-describedby', root),
    ];
    let node = control;
    for (let depth = 0; node && node !== root && depth < 8; depth += 1) {
      const text = node.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (text && text.length <= 700 && !usercentricsTextLooksLikeWholePanel(text)) {
        parts.push(text);
        if (usercentricsTextContainsCategoryLabel(text)) break;
      }
      node = node.parentElement;
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function usercentricsTextLooksLikeWholePanel(text) {
    return usercentricsCategoryLabelMatchCount(text) > 1;
  }

  function usercentricsTextContainsCategoryLabel(text) {
    return usercentricsCategoryLabelMatchCount(text) > 0;
  }

  function usercentricsCategoryLabelMatchCount(text) {
    const groups = [
      [/\bessential\b/i, /\bnecessary\b/i, /\brequired\b/i],
      [/\bfunctional\b/i, /\bpreferences?\b/i, /\bpersonalization\b/i],
      [/\banalytics?\b/i, /\bstatistics?\b/i, /\bperformance\b/i, /\bmeasurement\b/i],
      [/\badvertis(?:ing|ement)?\b/i, /\bmarketing\b/i, /\btargeting\b/i],
    ];
    return groups.filter((patterns) => patterns.some((pattern) => pattern.test(text))).length;
  }

  function textFromIdRefs(control, attr, root) {
    const ids = (control.getAttribute?.(attr) ?? '').split(/\s+/).filter(Boolean);
    return ids.map((id) => {
      const escaped = typeof CSS?.escape === 'function' ? CSS.escape(id) : id;
      return root.querySelector(`#${escaped}`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    }).join(' ');
  }

  function readUsercentricsPreferenceControlState(control) {
    if (control instanceof HTMLInputElement) return Boolean(control.checked);
    const aria = control.getAttribute?.('aria-checked');
    if (aria === 'true') return true;
    if (aria === 'false') return false;
    const pressed = control.getAttribute?.('aria-pressed');
    if (pressed === 'true') return true;
    if (pressed === 'false') return false;
    const dataState = control.getAttribute?.('data-state');
    if (/^(?:checked|on|active)$/i.test(dataState || '')) return true;
    if (/^(?:unchecked|off|inactive)$/i.test(dataState || '')) return false;
    const dataChecked = control.getAttribute?.('data-checked');
    if (dataChecked === 'true') return true;
    if (dataChecked === 'false') return false;
    return null;
  }

  function setUsercentricsPreferenceControlState(control, checked) {
    const current = readUsercentricsPreferenceControlState(control);
    if (current === null) return false;
    if (current === checked) return true;
    activateVisibleElement(control);
    return readUsercentricsPreferenceControlState(control) === checked;
  }

  async function persistUsercentricsConsentsIfNeeded(api) {
    for (const name of ['saveConsents', 'saveUserActionPerformed', 'updateStorage']) {
      const fn = api?.[name];
      if (typeof fn !== 'function') continue;
      try {
        await Promise.resolve(fn.call(api));
        return true;
      } catch (_) {}
    }
    return false;
  }

  async function waitForUsercentricsBulkConsent(api, accepted, timeoutMs = 2500) {
    const started = Date.now();
    let sawReadableServices = false;
    while (Date.now() - started < timeoutMs) {
      const services = await readUsercentricsServices(api);
      if (services.length) {
        sawReadableServices = true;
        if (services
          .filter((service) => service && !service.isEssential && !service.isHidden)
          .every((service) => usercentricsConsentGiven(service) === accepted)) {
          return true;
        }
      }
      await delay(100);
    }
    return !sawReadableServices;
  }

  async function waitForUsercentricsServiceDecisions(api, decisions, timeoutMs = 2500) {
    const byId = new Map(decisions.map((decision) => [decision.id, Boolean(decision.consent)]));
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const services = await readUsercentricsServices(api);
      if (services.length && services.every((service) => {
        const id = usercentricsServiceId(service);
        if (!byId.has(id)) return true;
        return usercentricsConsentGiven(service) === byId.get(id);
      })) {
        return true;
      }
      await delay(100);
    }
    return false;
  }

  function usercentricsConsentGiven(service) {
    const consent = service?.consent;
    if (typeof consent === 'boolean') return consent;
    if (typeof consent?.given === 'boolean') return consent.given;
    if (typeof consent?.status === 'boolean') return consent.status;
    if (typeof service?.consentGiven === 'boolean') return service.consentGiven;
    if (typeof service?.isConsentGiven === 'boolean') return service.isConsentGiven;
    return null;
  }

  async function dismissUsercentricsUi(api) {
    for (const name of ['closeCMP', 'close', 'hide', 'setUIAsClosed']) {
      const fn = api?.[name];
      if (typeof fn !== 'function') continue;
      try {
        await Promise.resolve(fn.call(api));
        if (await waitForUsercentricsActiveSurfaceDismissed(500)) return true;
      } catch (_) {}
    }

    const closeSelectors = [
      'button[aria-label*="Close" i]',
      'button[aria-label*="Dismiss" i]',
      '[data-testid="uc-close-button"]',
      '#uc-close-button',
      '.uc-close-button',
    ];
    for (const host of document.querySelectorAll('#usercentrics-cmp-ui, #usercentrics-root, [data-testid="uc-banner"]')) {
      const root = host.shadowRoot ?? host;
      for (const selector of closeSelectors) {
        for (const el of root.querySelectorAll(selector)) {
          if (!isVisible(el)) continue;
          activateVisibleElement(el);
          if (await waitForUsercentricsActiveSurfaceDismissed(500)) return true;
        }
      }
    }
    return false;
  }

  function hasVisibleOneTrustPrivacyChoicesEntry() {
    return hasVisibleSelector(ONETRUST_OPEN_CONTROL_SELECTORS);
  }

  function hasAnyOneTrustPrivacyChoicesEntry() {
    return ONETRUST_OPEN_CONTROL_SELECTORS.some((selector) => document.querySelector(selector)) ||
      typeof window.OneTrust?.ToggleInfoDisplay === 'function' ||
      oneTrustCategoryEntries().length > 0;
  }

  async function waitForAnyVisible(selectors, timeoutMs = 3000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (hasVisibleSelector(selectors)) return true;
      await delay(200);
    }
    return false;
  }

  async function ensureOneTrustPreferenceCenterVisible(selectors, timeoutMs = 4000) {
    if (await waitForAnyVisible(selectors, timeoutMs)) return true;
    if (!invokeOneTrustToggleInfoDisplay()) return false;
    return waitForAnyVisible(selectors, Math.max(1800, Math.floor(timeoutMs / 2)));
  }

  // OneTrust decides whether to re-prompt from `OptanonAlertBoxClosed` — a timestamp it
  // writes when a choice is made — NOT from the group states in `OptanonConsent`. The
  // extension only ever wrote the latter, so on sites where our save path didn't leave
  // OneTrust to set the former itself (API-driven saves, or a surface we hid before its
  // own handler finished), consent WAS correctly recorded and the banner still came back
  // on every single page view. Reported live on cnbc.com: "every page view it consumes
  // again". Dismissing a banner repeatedly is not the job; saving the choice so the site
  // stops asking is.
  //
  // Strictly gated on `OptanonConsent` already existing, i.e. on consent having actually
  // been written. Writing this marker without that would suppress the banner while
  // recording nothing — silencing the prompt instead of answering it, which is worse than
  // the bug it fixes.
  function ensureOneTrustChoiceRecorded() {
    try {
      const cookies = document.cookie || '';
      if (!cookies.includes('OptanonConsent=')) return false;
      if (/(?:^|;\s*)OptanonAlertBoxClosed=/.test(cookies)) return true;

      const stamp = new Date().toISOString();
      const base = `OptanonAlertBoxClosed=${stamp}; path=/; max-age=31536000; SameSite=Lax`;
      document.cookie = base;
      // Also try the registrable-domain scope OneTrust itself uses, so the choice still
      // counts when the user moves between www and apex hosts. An invalid domain (e.g. a
      // public suffix) is rejected by the browser as a silent no-op, and the host-only
      // cookie above still applies.
      const labels = location.hostname.split('.');
      if (labels.length >= 2) {
        const parent = labels.slice(-2).join('.');
        try { document.cookie = `${base}; domain=.${parent}`; } catch (_) {}
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function finalizeOneTrustHandled(method, timeoutMs = 5000, host = window.location.hostname) {
    if (!(await waitForDismissal(ONETRUST_VISIBLE_SELECTORS, timeoutMs))) {
      await settleOneTrustAfterAction(host);
      if (!(await waitForDismissal(ONETRUST_VISIBLE_SELECTORS, 1500))) return false;
    }
    ensureOneTrustChoiceRecorded();
    _handled = true;
    document.dispatchEvent(new CustomEvent('__emc_handled__', {
      detail: { method },
    }));
    return true;
  }

  function captureScrollPosition() {
    try {
      const dataset = document.documentElement?.dataset ?? {};
      const x = Number(dataset.emcConsentScrollX);
      const y = Number(dataset.emcConsentScrollY);
      if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
      return { x: window.scrollX, y: window.scrollY };
    } catch (_) {
      return null;
    }
  }

  function restoreScrollPosition(position) {
    if (!position) return;
    try {
      window.scrollTo(position.x, position.y);
    } catch (_) {}
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  }

  function dispatchSyntheticClick(el) {
    if (!el) return false;
    try { el.focus?.({ preventScroll: true }); } catch (_) {}
    const rect = el.getBoundingClientRect();
    const clientX = rect.left + Math.max(1, rect.width / 2);
    const clientY = rect.top + Math.max(1, rect.height / 2);
    const options = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX,
      clientY,
    };
    for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const EventCtor = name.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      el.dispatchEvent(new EventCtor(name, options));
    }
    if (typeof el.click === 'function') el.click();
    return true;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
})();
