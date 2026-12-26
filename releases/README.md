# Releases

Generated Chrome Web Store packages should live in this folder.

Project message for release context:

Cookie banners are annoying. Eat My Cookies is a free Chrome extension that handles them based on user preferences, so people don't have to fix them site by site. No backend, no tracking, no ads.

## v1.4.1

A bug-fix release. No new permissions.

### Your choice is saved more accurately

- **Advertising cookies could be allowed in Custom mode.** On some OneTrust sites, an advertising or social media category was filed as analytics, functional or uncategorized because of words in its description, or because its label was not in English. Categories are now matched by their standard ID first, then by their label, in all the languages the extension supports.
- **Declining could count as agreeing.** One banner style is shared by two consent tools, and its "dismiss" button declines in one but counts as consent in the other. The extension now uses that button to decline only where it really declines.
- **Parallel updates no longer overwrite each other.** Counts and per-site settings could be lost when several tabs or frames reported at the same moment.

### Sites fixed

- **itau.com.br:** the bank's own cookie banner is now handled in every mode.
- **tim.com.br:** Reject and Custom now save and close the banner.
- **allroundautomations.com:** US visitors only see an "Accept" button. Custom and Reject now save your real choice.
- **ft.com:** US visitors' "Do Not Sell" setting is applied, and the settings window no longer stays open.
- **cwtv.com, fellowproducts.com:** the preferences window no longer stays open after your choice is saved.
- **volvocars.com:** German category names are recognized, so Custom keeps functional cookies when you allow them.
- **Shopify stores:** fixed a timing conflict when a store uses more than one consent tool.
- **20minutes.fr:** refusing leads to a subscription page, so the extension now leaves that choice to you instead of retrying.

### Privacy and performance

- New "Clear site history" button in Settings. It makes the extension forget which sites it handled, and keeps your totals.
- Less work on pages and embedded frames that have no cookie banner.

## v1.4.0

### OneTrust — custom and "accept all except do-not-sell" were being saved wrong, and re-applied on every page

- This is the root cause behind the repeated consent pop-ups on marriott.com. When the extension applied your preferences quietly in the background (on sites that never show a banner), it used the consent library's "reject everything" / "accept everything" commands. Those can only express two states — all off, or all on. **Any preference in between was saved as something you never chose**: "accept all except the do-not-sell opt-out" was recorded as everything off, and a Custom profile was not applied at all.
- Worse, it could not settle. Each new page compared what was saved against what you actually asked for, saw they differed, and applied again — so the extension re-did consent on every single page view, forever, and kept re-opening the site's preferences panel while doing it. The two "uniform" modes (Reject All, Accept All) happened to land exactly and looked fine, which is why this went unnoticed for so long.
- Now the extension writes each category individually, so your real profile is saved exactly. The bulk shortcut is only used when it means precisely the same thing. If the site's category controls aren't ready yet, it waits rather than writing an approximation.
- Custom mode is no longer skipped on such sites, and a timing bug that could leave any preference unapplied until the second page was fixed.
- The extension also now records these background applications in your activity, and repeats them at most once per site per preference — previously it did real consent work and reported nothing.
- **Result on marriott.com, all four modes:** the correct per-category state is saved on the first page, stays put across later pages and in-site navigation, and **no preferences panel is ever opened at all** — you no longer see a modal.

### Testing — marriott.com is now genuinely covered

- marriott.com blocks automated browsers, so every previous fix for it was written blind against a hand-made imitation of its cookie banner — and each one passed while the real site stayed broken. The bug above is impossible to catch that way: a simplified imitation makes the wrong approach look equivalent to the right one.
- Its cookie-consent vendor's files are not blocked, so the test suite now runs **the real consent library and Marriott's real published configuration**, served under the real address, with only Marriott's own page substituted. All four preference modes are checked end to end, including clicking the site logo (which changes pages without reloading — the exact action reported as broken).

### OneTrust — "Accept All" did nothing on sites that never show a banner

- Found by testing every preference mode against marriott.com instead of just one: **"Accept All" was silently doing nothing there at all** — no save, no recorded action, cookie untouched — while Reject All, Custom, and Accept-All-with-the-do-not-sell-opt-out all worked. Two separate shortcuts lined up: the extension skips the detailed preferences panel when it can just click an "Accept All" button on the banner, and it also gives up when no banner is on screen. On a site that never shows a banner, those two combine into doing nothing.
- Fixed so the shortcut only applies when there is actually something on screen to click. Where there isn't, the extension now opens the site's preferences panel and applies your choice there — which is the only way to apply it at all on such a site.
- Also added support for an older variant of the consent library that provides a differently-named "allow everything" command. Marriott runs that variant, so every attempt to accept there was previously a no-op.

### OneTrust — the extension could leave a settings panel open for you to deal with

- Reported on marriott.com: "it shows up again and never takes action, making the user select the option manually on the open modal and then showing up again and again and again, each of them requiring user action."
- The cause: when the extension opened a site's hidden preferences panel and then could not finish — the panel never becoming usable, or the save not verifying — it simply stopped, leaving the panel open on screen. That is worse than never opening it, because it hands you the manual work the extension exists to remove.
- The extension now always closes a panel it opened itself if it cannot complete. It deliberately never closes a banner the site put up on its own — you should still see those.
- Separately, the test for this site only simulated full page loads, while the reported trigger was clicking the Marriott logo. Marriott changes pages without reloading, which skips checks that only run on a real page load. The test now reproduces that navigation, and every preference mode is checked against it for three things: your choice was applied, nothing re-opened, and nothing was left on screen.

### OneTrust — marriott.com kept re-applying a choice it had already saved

- Reported across several rounds: "still not recording correctly the choices I've made, showing the banner dismissal 4 times and then reappearing 4x again for every new page I visit."
- Every previous attempt at this site was made without ever seeing it, on the belief that its bot protection made it unobservable. That turned out to be only half true — it blocks automated test tooling, but the site loads normally in an ordinary browser, where it could finally be inspected directly. Doing so showed Marriott's cookie banner setup is unlike every other site the extension supports: its consent categories are numbered rather than using the standard naming, there is no cookie banner on the page at all (only a permanent "Tracking Preferences" link in the footer), and the standard "accept everything" command the industry-wide library normally provides simply doesn't exist in Marriott's version.
- The numbering was the actual bug. The check added a day earlier — "the site already has your answer, leave it alone" — only recognised categories using the standard naming, so on Marriott it never applied, and the extension re-opened the hidden preferences panel to re-save an identical choice on every page.
- Fixed generically rather than with a Marriott special case, and the fix also corrected a weaker rule underneath it. The extension now decides "already handled" from two signals the consent library itself provides: whether a real decision has been recorded at all (as opposed to the site's untouched defaults, which can otherwise look identical), and whether the categories it checked actually reflect one of your choices rather than being permanently-on entries. Measured across four pages on a faithful reproduction of Marriott's setup: **8 panel openings, 4 saves and 4 counted cookies before the fix; 1 save and 1 counted cookie after.**
- Because this replaced the rule protecting `cnbc.com`, that site's outcome was re-measured end-to-end on the live site rather than trusted to a test verdict: both "reject all" and "accept all with the California do-not-sell opt-out" end in the correct saved state, and browsing three pages records a single action.
- One thing deliberately not changed: Marriott's version of the consent library has no "accept all" command, so "Accept All" mode on that site goes through a different path that could not be verified automatically. Flagged for a manual check rather than adjusted on an assumption.

### OneTrust — the choice now sticks instead of being re-applied on every page

- Reported live on `cnbc.com`: the consent modal appeared and was dismissed again on every single page, and the "cookies eaten" counter climbed for what was really one decision. Measured on the real site with the real extension: three page views produced three separate actions even though the opt-out was already recorded in OneTrust's own cookie at the moment each page loaded — and `cnbc.com` shows no banner at all on those loads. The extension was opening OneTrust's hidden preference center *itself*, every time, to re-apply a choice that was already saved. Nothing in the OneTrust paths ever asked "is this already done?"; they only checked whether consent controls existed, and a permanent footer "Your Privacy Choices" link always qualifies.
- Fixed by checking the recorded consent before acting: if the site is not asking (no visible banner or preference center) and what OneTrust has stored already matches the user's preference, the extension now does nothing at all. Re-measured on the live site afterwards: **three recorded actions across three pages became one.**
- The check is deliberately conservative, because wrongly deciding "already handled" would mean silently ignoring a real consent prompt. A visible banner always gets answered regardless of what the cookie says; every category control that is present must already hold the right state; and the evidence has to be *decisive* — an incidental group matching is not enough. That last rule came directly from a regression this fix caused and a repeat test run caught: on some loads the preference center had not finished rendering, a few unrelated groups matched on their own, and the flow was skipped with the California "do not sell" opt-out still switched on. It failed 1 run in 3, so a single clean run would have shipped it.

### OneTrust — switching to "accept all" could leave a site reloading forever

- Reported live on `kpmg.com`: after the site had already been handled once, switching the extension from custom to "accept all" left the page reloading endlessly. Root cause: a background re-sync exists so that changing your preference still applies on a return visit, and it was running on every page view of every OneTrust site whenever a consent cookie was present. On a site that reloads itself as a side effect of any consent write — `kpmg.com` does — that silent write *is* a page reload, and the fresh page writes again.
- It never triggered the extension's own loop protection because that re-sync path deliberately reports nothing, which is why it showed up as an endlessly reloading page rather than the extension disabling itself. Fixed with the same "already matches" check above, applied before the re-sync runs. Reproduced deterministically in a new regression test: **164 page loads before the fix, 2 after**, with the new preference correctly applied.

### OneTrust — a site that reloads when you save could re-run the whole flow until the extension gave up

- Reported live on `kpmg.com` and `cnbc.com`: repeated attempts on a single page load, ending in the extension auto-disabling itself for that site, and on `kpmg.com` an outright reload loop. Both sites write consent correctly and then reload the page from their own save handler; the extension's recovery step on the fresh page could not tell "the save worked" from "no evidence either way", treated the second as failure, and started over — every reload counting as a fresh attempt.
- Fixed at the root: post-reload verification now distinguishes three outcomes rather than two (confirmed, genuinely wrong, and unverifiable), and a group that OneTrust simply never records — California-style opt-outs live outside the field being checked — no longer reads as failure. A separate bug in the same area was found alongside it: a DOM watcher kept running independently of every guard the coordinator applied, so it could restart a flow the coordinator had already decided to stop.
- The extension's automatic loop protection was left completely untouched. It is a safety net, and the fixes above address why it was being reached.
- Also fixed in the same pass: on deployments where consent is applied through OneTrust's API rather than the site's own save button, nothing recorded that a choice had been *made* — only what the choice was. OneTrust decides whether to ask again from that separate marker, so those sites re-prompted on every visit despite consent being stored correctly. The extension now records the choice itself, strictly only once consent has actually been written.

### Popup — the Settings panel could show two scrollbars at once

- Reported with a screenshot after enough site exceptions had accumulated. Chrome sizes an extension popup from the main view's content height, while the Settings panel is overlaid on top of it — so a long activity list could push the popup past Chrome's maximum height (adding the browser's own scrollbar) while the settings content still needed its own scrollbar inside that capped height.
- Fixed by giving the main view its own height limit and scroll area so the popup's overall size stays stable no matter how much content there is. A first attempt at this made it worse — hiding the main view collapsed the popup to a sliver, because that content is the only thing Chrome measures — and was reverted immediately.

### New CMP support: TrustArc, with real reject/custom (redhat.com family)

- `rules/cmps.json` already had a `trustarc` entry, but its declarative `reject_all` action targeted selectors (`#truste-consent-required`, `.truste-option-button:first-child`) that don't exist in any live TrustArc deployment — dead on arrival, and invisible because TrustArc had zero entries in `tests/sites.json` until now. Investigated live on `developers.redhat.com`: the light-DOM notice bar only exposes Accept All directly; "More Options" lazily attaches an **open shadow root** (`.trustarc_newcm_container`) holding the real per-category preference manager, which the declarative action executor can't reach. Reject and custom now run through a dedicated `executeTrustArcFlow` in `dom-handler.js`, reading each category's true state off `aria-pressed` (not CSS class names, which don't map cleanly to semantic state) and mapping this deployer's own category names ("Functional Cookies" → functional/analytics, "Advertising Cookies" → advertising, gated off when CCPA do-not-sell is on).
- Two real bugs surfaced only by running this through the actual extension, not manual clicks: (1) the one-click "Decline All" shortcut isn't always rendered actionable (present but `display:none` on some sessions) — reject now falls back to the same manual per-category toggle-to-Out + Submit path custom mode uses whenever the shortcut isn't visible; (2) the retry loop that re-invokes the whole handler was re-clicking "More Options" on every attempt while a previous click's shadow root was still cold-loading, and TrustArc spawns a *new* container per click rather than reusing one, so the retry kept finding a stale/empty host. Fixed by treating "a host already exists" as "keep polling it, don't click again."
- **Follow-up, caught live by a user after reloading the rebuilt extension:** reject/custom correctly dismissed the banner but the popup's activity counter never incremented. The handler was blocking its return on dismissing TrustArc's purely cosmetic "Preferences Submitted" confirmation popup, and `dom-handler.js` gives every CMP a single hard 10-second budget for the whole detect-through-report cycle — on a slow cold shadow-DOM load, that trailing wait could push past the deadline, so the coordinator never received a result to report even though the click had already saved. Fixed by returning immediately after the decline/submit click and dismissing the confirmation in the background instead of awaiting it first.
- Live-verified via `node tests/validate.js --site="Red Hat Developer"` (non-VPN/US) for reject_all, accept_all, and custom (including the `ccpaDoNotSell` hybrid). Manually cross-checked the resulting cookie and the reopened preference panel's own `aria-pressed` state against a hand-driven custom toggle — matched exactly. EU/VPN behavior is not yet confirmed (see `docs/cmp-impact-map.md`'s TrustArc section and `private/human-validation-backlog.md`).

### New CMP support: Portal Cookie Banner (lush.com)

- Added from a cold user request (`lush.com/de/en`) with nothing pre-catalogued to import from. Real light-DOM buttons with stable `data-test="cookie__accept"|"cookie__reject"|"cookie__set"` hooks — no shadow DOM involved. `reject_all` and `accept_all` are live-verified via the real extension (`dom:portalcookiebanner:reject_all`/`accept_all`); `accept_all` was separately confirmed to gate real GA/Clarity/Pinterest tracking cookies that `reject_all` correctly withholds. `custom` per-category toggling was manually verified live with the exact right cookie output; automated e2e for that path is currently blocked by rate-limiting from Lush's own CDN on the preferences-modal chunk, not a code defect.
- Surfaced and fixed a real, pre-existing false-positive along the way: `cm-frame-handler.js`'s generic ConsentManager/DW body-text sniff was matching Lush's own unrelated banner copy ("Necessary cookies") and firing before the new dedicated flow ever ran, silently reporting the wrong handler. Fixed by adding `lush.com` to `CM_FRAME_EXCLUDED_SITES`, the same mechanism already used for BBC/Forbes/Bloomberg/NBC News/zoom.com/GitHub, rather than loosening the shared matcher every other ConsentManager/DW site depends on.
- Element-id naming (`#portal-cookie-banner`, `#portal-N`) suggests this may be lush.com's own first-party component rather than a broadly-reused third-party product — flagged honestly rather than assumed to generalize.

### Investigated: Transcend / airgap.js (factsmgt.com) — real API confirmed, blocked on this deployment

- Added from a cold user request with no prior entry anywhere in this repo. Read the live minified SDK rather than guessing from docs: `window.airgap.optIn()`/`optOut()` are the real, documented API with a stable vendor-wide purpose taxonomy (Analytics/Functional/Advertising/SaleOfInfo). The banner itself renders inside a **closed** shadow root — the first CMP in this codebase where declarative or DOM-click handling is provably unreachable, confirmed by exhausting every JS-side way to reach it (`shadowRoot` is `null`, box is `0×0`, no matching text anywhere in `document`).
- On the one live site tested, every `optIn`/`optOut` call — including one dispatched through the real button after forcing the shadow root open via a standalone (uncommitted) `attachShadow` probe — was rejected with `Authorization proof is untrusted`. Root cause traced to the site's own custom, org-specific Transcend regime (`data-regime="nn-us-aora-oi"`) that has no known public API path for scoping into `optIn`/`optOut`; even the site's own first-party click path hits the same rejection. The handler correctly returns `false` and lets the coordinator fall through to `heuristic.js` rather than fabricate a success.
- Forcing shadow roots open globally was deliberately not shipped — it would weaken closed-shadow-DOM encapsulation on every site the user visits (password managers, payment widgets, anything else legitimately closed) for a benefit that doesn't exist here, since it didn't fix the underlying rejection anyway. See `docs/cmp-impact-map.md`'s "Transcend" section for the full writeup.

### Focus left stranded after the extension finished handling a banner

- Reported on `peterborough.gov.uk/cookies` (Cookie Control by Civic): after the extension finished, keyboard focus was left on the settings-opener button instead of returning to wherever it was before automation started clicking around. `dom-handler.js`'s click dispatch already calls `el.focus()` before every click, by design — many sites' own handlers only fire for a focused, trusted-feeling interaction — so that couldn't be removed. Fixed instead by capturing `document.activeElement` once before the whole per-CMP dispatch loop runs and restoring it once in a `finally` block after, regardless of which CMP branch handled the site. When nothing meaningful was focused beforehand, the last-clicked element is blurred instead of left stranded.
- This is a universal `dom-handler.js` change (every CMP family routes through the same dispatch loop) but purely wraps existing behavior in `try`/`finally` — no per-CMP logic changed. Live-verified with no regressions across `peterborough.gov.uk`, `help.uis.cam.ac.uk`, `childrenscommissioner.gov.uk`, `diariomotor.com`, `emeablog.msasafety.com`, `truendo.com`, `monday.com`, and `cnbc.com`.

### A successful run could permanently block re-handling on same-path revisits

- Found while investigating `diariomotor.com`: revisiting its homepage after a successful run showed a fresh banner that the extension then failed to re-handle for the rest of the tab's session. The "already handled" marker lived in `sessionStorage` (by design, so it survives async retry loops within one page instance) but had no way to distinguish "still the same page instance" from "a real navigation happened, this is a genuinely fresh banner." Fixed the same way the existing manual-consent-open guard was fixed in the prior release: stamp the marker with a per-navigation id and treat a mismatched id as stale. A marker set and checked within the same page instance is unaffected.

### Cookie Control by Civic — reject/custom now pass on all three tracked targets

- `childrenscommissioner.gov.uk` failed reproducibly in custom mode; `peterborough.gov.uk` showed handler overlap with a false-positive `consentmanager:frame:deferred` match. Root cause: the shared save/close step only knew how to close the preference panel via `#ccc-dismiss-button`/`.ccc-close-button`, and gave up immediately if neither existed — but childrenscommissioner.gov.uk's deployment exposes neither, only a plain `#ccc-close`, which the function already had code for further down but could never reach. Fixed by letting each close mechanism fall through to the next instead of returning early; this also resolves Peterborough's overlap, since the real handler now completes instead of silently failing past to the wrong one.
- A tempting shortcut was ruled out rather than shipped: `#ccc-recommended-settings` ("I Accept Cookies") looked like a plausible fallback close button, but live cookie inspection showed it unconditionally accepts every category regardless of the toggles just set — using it as a fallback would have silently turned real reject/custom selections into accept-all.
- Live-verified across `reject_all`/`accept_all`/`custom` on all three sites via `tests/validate.js`.

### Clickio — corrected same day: reject/custom is a dark pattern, not real support

- The same investigation pass first fixed several real, generic bugs in the shared Clickio handler (locale-blind category matching, a broken tab-switching selector, an ambiguous "open preferences" selector that could land on a paid decline link instead, an ambiguous save-button selector that could silently accept everything) using Clickio's own stable `data-role` attributes. Those fixes are real and stay in.
- However, a live user report the same day found that on `diariomotor.com`, saving anything other than full accept redirects away from the article into a subscription-upsell page, and a recorded reject decision doesn't even suppress the banner on the next page view the way accept does — a user who rejects gets re-prompted on every visit with no way to actually read content. Per this repo's rule against overclaiming support on sites that really require accept or subscription, `www.diariomotor.com` was put back into the honest `ACCEPT_OR_WARN_SITES` override with corrected reason text describing the redirect, rather than left claiming a "fixed" status that only holds up in a narrow technical sense.

### Cookie Wow — live regression target found (techsauce.co)

- The prior release's vendor/help-page probe found no live consent surface. Found one via Cookie Wow's own published client testimonials: `techsauce.co` (a real Thai publisher) runs the real widget. Live-verified end-to-end via a headed run — settings panel opens, analytics/marketing toggle correctly, category text matches the Thai regex patterns exactly, save button clicks, banner dismisses, and `chrome.storage.sync` confirms the real per-category persistence, not just banner dismissal.
- **Real, reproducible headless gap:** the identical site/config `SKIP`s under `npm run test:e2e` (headless) but passes cleanly under `npm run test:e2e:headed` — Cookie Wow appears to suppress its banner for automated/headless browser fingerprints. Anyone re-running this target must use headed mode.

### privacymanager.io / AdOpt — exame.com reject fixed, Angular-slider sub-path still has no live target

- `exame.com`'s AdOpt-branded reject button was never being found: the code matched `/não vender/i` (infinitive "vender," "to sell"), but the real button reads **"Não venda"** (imperative "venda") — a genuine word-form mismatch, confirmed via a live DOM dump. Fixed to a regex covering both word forms and the accent-free variant; now passes reliably.
- A 2026-08-15 search pass looked for a live target for the third AdOpt/privacymanager.io sub-path (the generic Angular Material slider panel that `theverge.com`/`e-core.com` were expected to exercise). All four sites from a 2022 bug-report lead have drifted away or were unreachable this session, and `e-core.com` no longer runs Launchpad at all. Documentation-only update — no code change, since nothing was found to verify against. Flagged as an open follow-up in `private/human-validation-backlog.md`.

### Le Monde — a rare double-accept race, and a late-rendered duplicate settings widget

- Reported live: the bootstrap accept flow and the site's own dynamic-content watcher could both independently reach the same accept-all branch within tens of milliseconds of each other under added VPN latency, and whichever finished last could overwrite a correct `site_override:accept_all` activity label with the more generic `site_specific:accept_all` even though the real accept had already succeeded. Fixed with a cookie-state check (skip if Le Monde's own consent cookie already shows everything accepted) plus a simple in-flight lock around the click-and-wait sequence for the narrower window where neither call has written a cookie yet.
- Separately, Le Monde's settings widget can render a second, later duplicate set of purpose toggle inputs shortly after the first set appears. The existing sync-on-open logic only caught whatever existed in the DOM at the moment it ran, leaving a window where a reopened settings panel could show a stale value for whichever purpose the duplicate covered. Fixed by polling and re-syncing a few more times immediately after the first sync.

## v1.3.4

### New CMP support: Fides (nytimes.com, wired.com)

- Both sites had silently migrated from Sourcepoint to Fides (an open-source CMP, ethyca/fides), which this extension had no handler for at all — the CCPA/opt-out path was falling back to a generic text-match heuristic with no category awareness that never even ran when the preference was `custom`. Added real support: `window.Fides.updateConsent()` is a documented, verified API — confirmed live it synchronously updates consent state — so the fix calls it directly rather than clicking DOM buttons, since Fides frequently shows no visible banner at all for a given visitor/geo while still exposing real, actionable consent through the API. Built as generic Fides detection, not a per-site branch, so any other site running Fides is covered too.
- Category mapping is keyword-based against each site's own notice names rather than hardcoded, since Fides' category naming isn't a stable convention across deployers — confirmed live that nytimes.com and wired.com use entirely different notice names for equivalent concepts.
- Live-verified end-to-end via the real extension across five scenarios (reject, accept, accept + CCPA do-not-sell together, and two custom variants) — every one produced the correct `Fides.consent` value. Full regression sweep afterward confirmed no impact on any other supported site.
- One open caveat, documented in `private/human-validation-backlog.md`: a same-session consent update didn't survive a page reload in testing, which traces back to the site's own server-side geolocation logic rather than anything the extension does — and this extension already re-applies preferences on every visit for every CMP, so it's not expected to be a practical problem, but genuine California-session persistence hasn't been separately confirmed.

### Fides follow-up: real EU/GDPR support (the above only covered the US path)

- A real EU VPN session (prompted by a user screenshot) showed the fix above left the banner fully on screen for European visitors on both sites — the notice-level API it used correctly updates the underlying consent state, but that's a separate concern from what actually makes a TCF-enabled Fides banner disappear, which only Fides' own button click handlers resolve. Fixed by clicking the real banner (and, when the visible banner has no direct option — confirmed on `wired.com`, only `nytimes.com` shows one directly — the modal opened from "Manage Preferences") buttons for GDPR/TCF experiences, while leaving the already-correct US path untouched.
- Along the way, found and fixed a subtler bug: the first verification pass reported the banner as dismissed when a screenshot proved it wasn't — Fides hides its banner by sliding it off-screen with a CSS transform, not by hiding or removing it, so a plain box-size check doesn't catch it. Fixed with a check that also confirms the element is actually within the visible viewport.
- Custom mode (and accept-all-with-CCPA-opt-out) in the EU/GDPR path currently falls back to a full reject rather than saving individual category choices — matching the same limitation already accepted for a similar case on `spiegel.de` — and is labeled honestly in the activity log rather than claiming a granular save that didn't happen.
- Live-verified via the real extension across the complete matrix this required: every preference combination × both sites × a real EU VPN session, 10 runs total, all correctly dismissing the banner with the right consent applied. Re-ran the original US-path scenarios afterward too, to confirm this didn't disturb what was already working.
- This is also why `skills/emc-cmp-importer/SKILL.md` (the internal playbook for adding CMP support) now requires that full matrix — every preference combination, with and without VPN — before any new CMP is considered supported, rather than after a gap gets reported.

### Fides follow-up #2: footer "Privacy Choices" could show the wrong state

Two more real, separate bugs, both reported live by a user testing the fix above, both fixed the same day:

- **Changing your preference didn't take effect until you cleared everything.** Once Fides records any decision, it trusts that cookie and stops showing the banner — including after you change your mind in the extension's own popup. The GDPR/TCF fix above only ever acted when a banner was actually on screen, so a changed preference silently never got re-applied on a return visit. Fixed using `Fides.showModal()` to force the preference panel back open when a prior decision exists and the current preference doesn't match what was last synced, then reusing the same apply logic — capped to once per browsing session per site so it doesn't repeatedly interrupt ordinary browsing.
- **A real timing gap between "banner looks gone" and "consent is actually saved."** Reported with a screenshot: Accept All correctly dismissed the banner, but opening "Your Privacy Choices" right after showed everything off. Reproduced exactly: the banner disappearing and Fides finishing its internal save are not the same moment — there's a real gap of a few hundred milliseconds between them. Fixed by waiting for Fides' own real "I'm done" signal before considering an action complete, instead of trusting the banner's disappearance alone. Re-tested by deliberately reopening the settings the instant the banner vanished, repeatedly — consistently correct now.
- Also traced a separate source of confusion during this investigation: testing against a *built* copy of the extension (`dist/`) rather than the live source only picks up fixes after an explicit rebuild — worth knowing if a fix doesn't seem to be taking effect.
- Re-verified the complete matrix once more with both fixes in place — every preference combination, both sites, with and without VPN, including checking the footer reopen path immediately rather than after a generous wait — all pass.
- **Known, accepted limitation:** Custom mode (and the accept-all + CCPA-opt-out combination) on the GDPR/TCF path applies a full reject rather than your specific per-category choices, since real per-toggle mapping across a CMP's full purposes list is a separate, larger feature. Confirmed with the user directly rather than assumed — they chose to keep the honest full-reject behavior for now rather than take on that scope.

### Manually reopening privacy settings during testing could block automation for up to 2 minutes

- The extension already had a safety feature (added in the previous release) that stands down automatically whenever a user clicks a footer privacy/cookie-settings link, so it doesn't fight someone who's actively reviewing their choices. Reported as effectively unusable for testing: every click into "Your Privacy Choices" to check a result re-armed a full 2-minute lockout, so reloading and retrying shortly after always looked like nothing was happening.
- Verified this wasn't the suppression timer itself being broken — a deliberately stale marker was correctly ignored when checked. The real gap: a page reload destroys whatever settings panel was open, but the guard had no way to know that and kept waiting out the full window regardless.
- Fixed by tagging each recorded "user opened settings" marker with an identifier unique to that specific page load. A reload produces a new identifier, so the extension can now tell "the panel this marker refers to is definitely gone" apart from "this is still the same page, they might still be reading it" — and only the first case clears early. Verified live: a marker that would otherwise still be within the 2-minute window, but tagged from a page load that no longer exists, is now correctly ignored immediately.
- Also fixed a smaller, related bit of confusion: the stored marker used to only get cleaned up the next time something happened to check it, so it could visibly linger in browser storage well after it had stopped doing anything, making it look more "stuck" than it actually was.
- This fix currently covers the most common case (banners that render directly on the page, such as Fides); a small number of CMPs that render inside an embedded frame still use the old, longer-only-lifted-by-waiting behavior — a known, scoped follow-up rather than something this release claims to have fully solved everywhere.

### Ars Technica — reclassified from a stale CMP label to Fides

- `arstechnica.com` was still labeled Sourcepoint internally, left over from before the site migrated CMPs. A user confirmed live that it now runs Fides — the same generic support already shipped above, so no new code was needed, just correcting the label so future validation runs test the right thing.

### Didomi Custom mode was silently collapsing into a full reject

- Reported live on `elpais.com`: Functional and Analytics were on in the extension's popup, but every purpose showed "Disagree" when reopening the site's privacy settings. Root cause: the Custom-mode branch had no per-purpose logic at all — it silently fell through to the same call used for a full reject. This was a pre-existing gap in the shared handler, not specific to this one site — any site where this same code path runs was affected.
- Fixed using Didomi's own documented API for setting individual purposes, verified directly against the real SDK rather than assumed from documentation alone. Purpose classification uses Didomi's own standardized names (the same ones every site running Didomi exposes), not anything read off this one site's page, so the fix is generic across any Didomi-powered site, not a one-off patch.
- Caught a real mistake during live verification before it shipped: two of those standardized names ("marketing" and "social" cookie categories) weren't matching the classifier's advertising rule, so they were falling back to a default that happened to look correct in the first test only because of what that test's other settings were. Confirmed the gap by testing with different settings, then fixed it properly, then reconfirmed both ways.
- The API call that fixes the categories doesn't, on its own, make the banner disappear — same class of gap as the Fides fix above. Fixed by explicitly closing the banner/settings panel afterward.
- Live-verified via the real extension on `elpais.com`, including reopening the site's own preference panel afterward to confirm it reflects the real saved choices, not just that the underlying data looks right.

### Didomi leftover backdrop and scroll lock

Two more real bugs, both caught live by the user immediately after the fix above shipped:

- **A grey "shadow" stayed over the page after the banner was dismissed.** The site's own CMP integration shows a brief backdrop element while it resolves consent, normally removed automatically a moment later — but it isn't always reliably removed on its own, and sometimes stayed stuck on screen well after the actual cookie banner was gone. Fixed by actively watching for and removing it for a few seconds after every Didomi action (accept, reject, and custom), not just custom.
- **Page scrolling stayed locked even after the fix above removed the shadow.** The site also locks scrolling while that backdrop is shown, normally released by its own closing logic — which gets skipped when the extension removes the backdrop directly instead. Fixed by also releasing the scroll lock in the same cleanup step. The user confirmed the exact mechanism live, which made this a same-day, one-shot fix rather than a guess.

### Fides — a banner that never got clicked, and a banner that took too long to show up

Reported live on ethyca.com: the cookie banner stayed fully on screen even though the extension already knew how to click its buttons. Two separate, real bugs, neither specific to this one site:

- **The click could fire a split second too early.** A banner starts appearing the moment the site decides to show it, but then visually slides into view over the next fraction of a second — the extension's very first attempt to click it could land during that split second, before there was actually anything on screen yet to click, and nothing was reliably prompting it to try again afterward. Fixed by giving it a brief window to confirm the button is genuinely visible before the first attempt.
- **Some sites take much longer than others to even show a banner at all.** This one consistently took 15-20+ seconds — long enough that the extension's normal retry window had already given up by the time there was anything to interact with. Fixed with a longer-lived, dedicated retry window for this CMP specifically, so a slow-to-appear banner doesn't get missed entirely.
- Verified against the sites already relying on this same banner-click logic (nytimes.com, wired.com) to confirm neither fix changed their existing, already-working behavior.

## v1.3.3

### ZEIT (zeit.de) / Sourcepoint refresh-loop and activity-counting fix

- Fixed a user-reported refresh loop on `zeit.de`. Root cause: the shared TCF signal interceptor (`content/tcf-interceptor.js`, runs on every site) always answered `getTCData`/`addEventListener` with an empty `tcString` despite claiming consent was obtained, and never implemented the IAB-required `__tcfapiLocator` postMessage bridge that lets a publisher's cross-origin consent iframe discover that signal at all. Fixed both — verified live that disabling the fix alone reproduces 19 page navigations in 30 seconds, versus 2 with the fix in place. Reverified from real EU VPN sessions (Romania and Netherlands exit nodes) with a fresh cookie-free profile: no loop, correct region detected, Reject All and Custom both complete cleanly.
- That fix has a side effect worth knowing about: Sourcepoint now trusts our signal quickly enough on `zeit.de` that it can skip rendering an interactive banner entirely, which means the existing click-based activity counter had nothing to click and stopped incrementing for this site. Added a new watcher (`sp-frame-handler.js`) that recognizes this specific pattern — a consent container appears then vanishes without any interactive control ever rendering — and records it. Also fixed two related live-only bugs this uncovered during regression testing: a false-positive on `spiegel.de`'s Accept flow caused by a real banner's own render flicker, and a same-action double-count between this new watcher and the existing click-based reporter (they run in different frames, so the usual duplicate-action check couldn't see both). All fixed and reverified across the full Sourcepoint regression set (`ZEIT`, `Der Spiegel` ×3, `The Guardian`, `TAG24`, `Der Standard`, `Frankfurter Allgemeine`, `Sueddeutsche Zeitung`).
- Added the IAB TCF v2.3 Disclosed Vendors segment (mandatory as of March 1, 2026) to the same interceptor, since it was already being touched for the fix above.

### Storage schema migrations — legacy category keys cleaned up automatically

- Follow-up to the zeit.de refresh-loop investigation above: the user found that manually clearing the extension's stored data resolved a lingering loop that a fresh profile could never reproduce, pointing at something stale in their long-lived profile rather than the loop fix itself being incomplete. Investigation found a plausible culprit sitting in aged profiles: legacy top-level `functional`/`analytics`/`advertising`/`ccpaDoNotSell` sync keys, left over from before preferences moved into the current nested `categoryPreferences` object. No current code reads or writes them, but they can sit there desynced from the real values indefinitely with nothing to clean them up.
- Added a small, version-gated storage migration system (`runStorageMigrations()` in `utils/storage.js`, run once via `chrome.runtime.onInstalled`) that removes exactly these known-dead keys on upgrade, gated by an internal schema-version counter so it only ever runs once per profile and never re-scans storage on every future update. It only ever touches implementation-internal debris — it never resets or overwrites `categoryPreferences`, `globalPreference`, or any other value the user actually chose. This is meant to be the first entry in an ongoing migration list, not a one-off special case, so future storage schema changes have a standing place to clean up after themselves instead of relying on users clearing storage manually.

### The Guardian — US CCPA "Do Not Sell or Share" not applying

- Fixed a bug where the `ccpaDoNotSell` preference was never actually applied on `theguardian.com` for most US visitors. Root cause: the only automatic mechanism (a direct call to Sourcepoint's `_sp_.usnat.postRejectAll` API) only fired when an interactive banner happened to be visible on the page — but Guardian's CCPA experience is normally a footer link only ("US resident - Do Not Sell or Share"), with no banner shown to most visitors, so the API was silently never called at all. Added a proactive sync (mirroring the equivalent existing fix for OneTrust's return-visit modal suppression) that calls the real API even when no banner is visible. Live-verified: with `ccpaDoNotSell` on, opening the real footer panel now shows the actual Sourcepoint toggle as opted out (`aria-checked="true"`), matching the extension setting — previously it showed opted in regardless of the setting.
- Fixed a related gap reported right after the above landed: with `accept_all` **and** `ccpaDoNotSell` both on, "Accept All didn't dismiss the banner" in the US. Root cause: the plain close/accept button never touches the USNat toggle, so a user who wants everything else accepted but still opted out of sale left the panel unresolved. Fixed by routing that specific combination through the same toggle-aware save path used for reject, before falling back to the plain accept/close button. Plain `accept_all` (no do-not-sell) is unaffected and continues to work as before.

### The Guardian — EU consent-or-pay wall, and a critical cross-site safety fix

- Reproduced a user-reported EU experience live (`theguardian.com/europe`, real VPN session): the page offers only "Accept all" or a €5/month "Reject all and subscribe" — no free reject option. While investigating, found that this button's own `title`/`aria-label` text ("Reject all and subscribe") was matched by this extension's *existing, generic* Sourcepoint reject-fallback selectors — the same ones used across every Sourcepoint site, not something specific to Guardian. That means a reject or custom preference could have caused the extension to auto-click into a real payment flow. **Fixed immediately as a standalone safety guard**: no click driven by these generic selectors will ever fire on an element whose own text signals a paid or subscription action (checked via a keyword/currency pattern), on this or any other Sourcepoint site. Live re-verified after the fix: with reject preferences active, the wall stays up, the subscribe button is left untouched, and — because nothing was clicked — no false "rejected" activity entry is recorded either.
- Since `www.theguardian.com` (outside `support.theguardian.com`) has no free-reject flow at all, silently doing nothing on this wall left no explanation for the user. Added detection for the specific case where the only available reject control is the paid one, and now honestly reports the page as unsupported — same mechanism already used for other consent-or-pay walls (`repubblica.it`, `abc.es`, etc.) — with an "accept anyway" override available from the popup. This does not add a general free-reject flow for `www.theguardian.com`; that remains open pending evidence a real one exists on any page under this host.

### CookieHub — new support, then a real-world fix

- Added CookieHub support (Reject All, Accept All, Custom with real per-category toggles). Live-verified end-to-end on `monday.com`, then found broken on a second real site (`semrush.com`) under live EU VPN testing: the settings modal opened but never saved, staying open indefinitely. Root cause: `semrush.com`'s CookieHub theme doesn't mark category headings the same way `monday.com`'s does, so no category could be matched, and the extension silently retried forever without ever clicking Save. Fixed with a more defensive heading-matching fallback chain, an explicit wait for category rows to finish populating (confirmed live: they can render several seconds after the settings panel itself opens), and a bounded-retry fallback to Reject All so a future unrecognized theme degrades gracefully instead of leaving the modal stuck open. Reverified via live EU VPN session: Custom now completes correctly on `semrush.com`. US/CCPA note carried over from the first pass: the first-layer banner there only offers Accept All and a settings link, not a direct Reject All — rejecting or customizing opens the settings panel, which does have both.

### Activity counter label: "CCPA handled" → "Privacy choices", and a follow-up priority fix

- The popup's recent-activity label "CCPA handled" claimed a specific US law applied regardless of the visitor's actual location — reported by a user who saw it on `canadiantire.ca` while browsing from a European VPN. This extension does no IP/geo-detection by design, so it can't actually know whether CCPA applies; the label just named whichever method handled a site's Do Not Sell/Privacy Choices opt-out entry point. Renamed to "Privacy choices" (and equivalent translations across all supported locales) to describe what happened without asserting a jurisdiction the extension can't verify. Purely a label change — the underlying category values being written were already correct.
- Follow-up user report: even with the renamed label, an EU visit with a clear-cut preference (e.g. Custom) could still show the generic "Privacy choices" label instead of "Accepted"/"Rejected"/"Custom" — because `formatActivityPreference()` checked the CCPA/USNat method signature *before* checking the actual recorded preference, so any activity that happened to route through a CCPA-capable method got the generic label even when the outcome was unambiguous. Reordered so a concrete accept/reject/custom outcome always wins; the CCPA/USNat label is now genuinely last-resort, used only when no concrete preference is available to describe.

### Der Spiegel (spiegel.de)

- Fixed Reject All and Custom, which had stopped working after the site's first-layer banner changed to a consent-or-pay wall (`Consent and continue` / `Subscribe now` / `Preferences`) with no direct Reject All control. Rejecting now opens Preferences into the privacy-manager frame and rejects every purpose row individually when no bulk reject-all control is present.
- Fixed Accept All, which was being misrouted through the wrong (USNat/CCPA) button set due to an overly broad text match and so never dismissed the banner.
- Fixed a bug where a successful Accept could still fail to record as handled, because the site's consent iframe tears itself down within about a second of a successful click.
- Fixed a save delay on Reject/Custom (previously ~5–6 seconds) caused by the extension waiting out a full timeout budget even though the purpose list had already finished rendering; saving now completes in well under a second.
- Fixed a narrower timing bug where a purpose row's Reject button could still be mid-animation when the extension tried to click it, occasionally leaving that one category unrejected.
- Custom still behaves the same as Reject All on this site for now — Sourcepoint's privacy manager here doesn't expose a reliable way to save individual category choices yet, so honest full-reject remains the safer default rather than a granular selection that can't be verified as actually saved.

### Le Monde (lemonde.fr)

- Human-validated Accept All, Reject All, Accept All with CCPA do-not-sell, and Custom on `lemonde.fr/en/`, Le Monde's configurable CMP surface.
- The French root path's consent-or-pay wall (`Soutenez un journalisme fiable`) is now handled as an honest site-specific choice — Reject/Custom show the site's real limitation instead of falsely claiming a rejection was recorded, while the Accept path works cleanly without accidentally triggering Le Monde's consent-withdrawal modal.
- Fixed a bug where reopening Le Monde's footer cookie settings to inspect saved preferences could itself trigger an unwanted auto-save or auto-dismiss.

### DW (dw.com)

- Fixed Accept All and Custom to correctly complete DW's privacy-settings detour: the extension now saves the real settings page, returns to the original article, and no longer mistakenly discards the saved selection.
- Manually opening DW's footer privacy settings now stays on that page for the user to inspect, instead of being redirected or double-counted.

### Usercentrics

- Added coverage for the modern Usercentrics shadow-DOM UI (Accept All, Reject All, Custom). Live-validated on `fedex.com` (previously did not work) across repeated runs of all three modes — Reject, Accept, and Custom each complete successfully whether the real `UC_UI` service API or the DOM shadow-root fallback happens to win the race on a given page load. `leadersisland.com` remains a second example, still pending its own live/human validation pass.

### Manual settings inspection

- Across ConsentManager, Sourcepoint, and AppConsent-powered sites, manually opening a footer "cookie settings" or "privacy preferences" link now suppresses automatic re-handling for a short window, so users can actually inspect their saved choices instead of the extension immediately re-applying and closing them.

### Known regression: New York Times (nytimes.com)

- `nytimes.com` has moved from "Automation-covered" to "Needs implementation." A live check found the site now serving a different consent platform (Fides) instead of the previously-detected Sourcepoint, and this extension has no Fides handler yet. The CCPA/opt-out path on this site should be treated as unsupported until Fides support is added — see `docs/site-support-matrix.md` for the full detail.

### Validation tooling

- Added automatic CMP-family drift detection to `npm run test:e2e`: every run now checks whether a site's actual live CMP still matches what's declared, so a site quietly switching consent platforms (like the NYT regression above) shows up as a clear signal instead of a silent pass.
- Added a weekly scheduled CI run (`.github/workflows/e2e-weekly.yml`, Tuesdays) covering both non-VPN and VPN/geo-gated sites, so this kind of drift is caught automatically going forward instead of waiting for someone to notice.
- Fixed several test-harness reliability gaps that could let a real regression pass silently: an empty selector list that always "passed," no check on which handler actually fired, and incorrect fallback behavior when reading extension stats or writing preferences under real Chrome.

### Validation

- `npm run test`
- `npm run verify`
- `npm run test:e2e -- --site="Der Spiegel"` (Reject, Accept, and Custom entries)
- `npm run test:e2e -- --site="FedEx"` (Reject, Accept, and Custom entries, multiple runs each)
- `npm run test:e2e:usercentrics`
- Live human-validated sessions for `lemonde.fr/en/`, `lemonde.fr`, and `dw.com`

## v1.3.2

### Shopify Account Privacy Support

- Added support for Shopify's newer native account privacy UI, including the bottom `Cookie consent` banner and the `Manage preferences` modal seen on `shopify.com` account pages.
- Expanded generic Shopify Customer Privacy detection from the older storefront `shopify-pc__*` markup to the newer stable `privacy-*` IDs, including `#privacy-cookie-banner`, `#privacy-banner-manage-preferences-button`, and `#privacy-preferences-modal`.
- Custom Shopify preferences now handle generated checkbox IDs by matching nearby category labels such as `Personalization`, `Marketing`, and `Analytics`, while preserving the existing storefront toggle-id path.
- Added local fixture coverage for Shopify account privacy flows:
  - `Accept`
  - `Decline`
  - `Manage preferences` → mixed custom save
  - direct preferences-modal custom save
- Updated Shopify validation metadata, CMP fingerprinting, support docs, and impact-map notes. Logged-in `shopify.com` account pages remain marked fixture-covered pending live/session validation.

### Validation

- `npm run test`
- `npm run verify`
- `npm run check:support-drift`
- `npm run check:hygiene`
- Focused Shopify fixture validation for accept, reject, custom-from-banner, and direct-modal custom paths

## v1.3.1

### OneTrust Footer Review and State Reliability

- Fixed OneTrust footer/settings reopen behavior for Reuters and the shared API-backed OneTrust path. Once consent is applied, a user opening `Manage Cookies`, `Cookie Settings`, or a comparable structural privacy control now sees the publisher's interactive preference center instead of a second extension dismissal pass.
- Reopened OneTrust centers silently reflect the consent group IDs already written through the OneTrust API. This is group-id based, does not rely on English button/category text, and avoids synthetic toggle events that can freeze Reuters-class sites.
- Added focused FIFA persisted-state and Reuters trusted-footer-click regression coverage, plus OneTrust guard coverage and implementation notes.

### Review Request and Popup Polish

- Added an optional, respectful Chrome Web Store review prompt. It is entirely local: it appears only after a recent, meaningful usage streak, never asks for a particular rating, and is limited to one prompt per activity range.
- Added permanent `Leave a review` links to the popup and Settings screen.
- Refined milestone/review popup cards, settings metadata layout, and related translations.

## v1.3.0

### OneTrust Refactor and Stability Fixes

- Refactored OneTrust handling into a more general privacy-center flow so the extension can:
  - recognize real OneTrust action surfaces more reliably
  - open settings through footer / privacy-choice controls when that is the only safe route
  - preserve and re-sync preference-center state after save instead of relying on brittle one-shot dismissal behavior
- Generalized OneTrust CCPA / privacy-choice detection away from a small host allowlist and toward structural signals such as privacy-choice controls and `_BG` group ids.
- Improved OneTrust save handling so the extension now:
  - prefers the real reject / save UI when available
  - restores scroll position after preference-center interactions
  - retries final dismissal more safely after consent is already written
  - keeps reusable preference-center DOM where the host depends on it
- Fixed `www.canadiantire.ca` OneTrust behavior by avoiding footer-widget false positives and preserving the reusable preference-center structure instead of tearing down the underlying DOM.
- Fixed `www.zoom.com` OneTrust behavior with dedicated handling for footer / privacy-choice reopen paths so the extension no longer fights Zoom's own settings links after consent handling.
- Added broader validation and guard coverage for the OneTrust refactor, including focused regression scripts for Canadian Tire and Zoom plus stronger source assertions in `tests/content/guards.test.js`.

### Cookiebot / Usercentrics Bug Fixes

- Fixed Cookiebot custom-preference handling so custom category consent is written and verified more reliably before the dialog is hidden.
- Added a host-specific Cookiebot / Usercentrics fix for `allroundautomations.com`.

### Additional CMP Coverage and Validation Tooling

- Added first-class handling for Investis Cookie Manager preference-center flows.
- Expanded public support and validation documentation around `docs/site-support-matrix.md`, `docs/cmp-impact-map.md`, and `docs/cmp-roadmap.md`, while moving raw CMP research out of the public docs tree so release notes no longer point at stale support claims.

### Brazil / LGPD Coverage Expansion

- Expanded Brazilian LGPD coverage with first-class support for Globo, SBT, XP, `e-core.com` (AdOpt / HubSpot hybrid), the Privacy Tools lightweight banner family, Bradesco, Netshoes, `gov.br`, `sp.gov.br`, and Correios.
- Added fixture coverage for the new Brazil-specific banner families so selector and dismissal regressions are caught locally before live-site validation.
- Added live regression targets in `tests/sites.json` for `globo.com`, `sbt.com.br`, `e-core.com`, `americanas.com.br`, `banco.bradesco`, `netshoes.com.br`, `gov.br`, `sp.gov.br`, `correios.com.br`, and `tim.com.br`.
- Non-VPN live e2e validation now passes for the sites above, plus previously added Brazil targets such as `terra.com.br`, `exame.com` (accept path), and `globo.com`.
- Documented the remaining Browsec/VPN limitation more clearly: the old validator-side `emcPref=n/a` issue was fixed by preferring Chromium-based launches in VPN mode, but long Browsec-backed VPN sweeps can still degrade into `ERR_TUNNEL_CONNECTION_FAILED`, so targeted single-site VPN reruns are the trustworthy path.

### Canada / PIPEDA Initial Wave

- Added a first Canadian/PIPEDA validation wave focused on high-traffic sites from Similarweb's Canada ranking for May 2026.
- Added live regression targets for `rbcroyalbank.com`, `nhl.com`, `td.com`, `canadiantire.ca`, and `theweathernetwork.com`.
- Non-VPN live e2e now passes for:
  - `rbcroyalbank.com` → OneTrust (`Accept All` and `Reject All`)
  - `nhl.com` → OneTrust (`Reject All`)
  - `td.com` → OneTrust (current live path records consent successfully on rerun)
  - `canadiantire.ca` → OneTrust (current homepage reject/custom paths now pass again)
  - `theweathernetwork.com` → Didomi / `privacy-center.org` preferences modal (`Accept All` and `Reject All`)
- Strengthened the generic Didomi handler so sites that expose a manage/preferences entry point first, rather than the lightweight notice layer, can still be handled end to end through the full Didomi preferences modal.
- Strengthened the generic Didomi handler again so that, when the SDK is already present but the site does not expose a visible entry point, the extension can try Didomi's public `preferences.show()` API before giving up.
- Documented the current honest follow-up set instead of over-claiming support:
  - `lapresse.ca` exposes a public `nuglif.consentHandler`, but in sampled anonymous sessions it still behaves like a no-op wrapper and has not yet produced a stable public automation target

### Quebec / Law 25 Initial Wave

- Added the first dedicated Quebec / Law 25 validation wave with Quebec-facing locale and language settings.
- Added live validated Quebec targets for:
  - `hydroquebec.com` → OneTrust (`Accept All` and `Reject All`)
  - `ici.radio-canada.ca` → custom Radio-Canada cookie alert
- Added a first-class custom handler for Radio-Canada's French privacy alert (`#js-legal-disclaimer` / `ACCEPTER ET FERMER L'ALERTE`).
- Documented the next honest Quebec follow-up set:
  - `lapresse.ca` loads a Quebec-specific `bootstrapConsent` layer, writes consent state locally, and exposes `nuglif.consentHandler`, but the sampled anonymous session still did not mount a visible UI
  - `ledevoir.com` loads Didomi / `privacy-center.org` with a hidden host and is the next live-validation candidate for the new API-open fallback

---

## v1.2.1

### GitHub Cookie Preferences

- Added a dedicated `github.com` site-specific handler for GitHub's cookie-preferences dialog instead of relying on fragile text-only matching.
- The handler now sets each visible radio group deliberately, saves through the dialog's real `Save changes` path, and records the outcome as a site-specific action.
- Excluded GitHub from incidental ConsentManager frame handling so unrelated frame patterns do not steal the flow or over-count activity.

### Ketch / LiveRamp Stabilization

- Hardened generic and site-specific Ketch handling so the extension distinguishes between:
  - full privacy-center flows that must be saved through the UI
  - US-style cookie-write flows where consent can be persisted directly and the page reloaded safely
- Fixed `liveramp.com` custom handling so the extension no longer treats an existing-but-incomplete Ketch consent cookie as success and now uses the correct Ketch flow per surface.
- Added a manual-open guard for Ketch privacy centers so if a user opens the panel themselves from footer or in-page controls, the extension does not immediately fight that interaction and re-apply consent.
- Tightened `ketch.com` handling specifically:
  - removed false-positive privacy-center detection caused by homepage marketing sections like `#analytics`
  - stopped using banner paths that actually navigate to product pages instead of dismissing consent UI
  - added safer save/auto-close behavior for overlays that should dismiss without an explicit exit click
- Improved validator reliability for Ketch-powered sites by:
  - strengthening extension preference writes when multiple service workers are present
  - falling back to the extension popup page when Playwright cannot reach the extension service worker directly
  - adding a dedicated `tests/test-ketch.js` helper for focused Ketch regression runs

### Cookie Control by Civic

- Fixed Cookie Control by Civic custom handling to better support full preference-center deployments, not just compact notify banners.
- Added support for the dedicated Civic close/save button class `.ccc-close-button` and broader preference-center opening selectors such as `.ccc-notify-link`.
- Expanded Civic custom handling to:
  - open the real preference center before applying settings
  - expand IAB purpose sections before touching their toggles
  - map custom decisions from the actual Civic input values instead of relying only on numeric suffixes in ids
- Adjusted Civic advertising purpose coverage to include purpose id `11`, which was missing from the prior mapping.
- Hardened the final save path so Civic custom flows can fall back to the platform API when a simple button click does not dismiss the modal cleanly.
- Fixed the shared TCF interceptor so callback-less `__tcfapi` calls no longer throw during Civic save/hide flows, which was blocking consent persistence on some sites.
- Updated Civic regression targets in `tests/sites.json`, including the Peterborough custom expectation (`advertising: false`) and selector coverage for Civic close/save buttons.

---

## v1.2.0

### OneTrust Follow-Ups

- Generalized OneTrust custom preference handling so category-mapped sites can use the CMP's real group IDs instead of relying on brittle label-only matching.
- Validated `guidepostgrowth.com` on June 12, 2026: custom preferences now map correctly through OneTrust's category group IDs (`C0002` Performance, `C0003` Functional, `C0004` Targeting, `C0005` Social Media).
- Fixed Zoom's footer `Your Privacy Choices` and `Cookie Preferences` reopen links after banner handling. Root cause: Zoom-specific cleanup was removing hidden reusable OneTrust preference-center scaffolding (`#onetrust-pc-sdk`) along with the visible surface.
- Zoom cleanup now removes only currently visible OneTrust banner / modal layers, preserving the hidden settings structure needed when the user later reopens privacy settings from the footer.

### Platform / CMP Coverage Cleanup

- Added generic `Pandectes` support covering `Accept All`, `Reject All`, and `Custom` preference flows.
- Added generic `Consentmo` support covering `Accept All`, `Reject All`, and `Custom` preference flows, including shadow-root handling for Shopify app-extension installs such as Bare Biology.
- Hardened `Complianz` custom handling so sites that expose `View preferences` first, like QualityMinds, now reliably open the preferences center before applying per-category settings.
- Live validation on June 6-7, 2026 now confirms:
  - `cluse.com` → `Pandectes` works for `Accept All`, `Reject All`, and `Custom`
  - `barebiology.com` → `Consentmo` now saves the intended custom state correctly
  - `qualityminds.com/en/` → `Complianz` custom flow now works end to end
- Strengthened the VPN validator so a Bare Biology-style `PASS` is no longer just “banner dismissed”; the validator can now reopen Consentmo settings on the inspection page and report saved switch state for debugging.

### Generic CMP Coverage Expansion

- Added reusable generic CMP coverage for `Complianz`, `Cookie Information`, `Borlabs Cookie`, and `Cookie Wow`.
- Extended the same generic CMP layer further with `Cookie Control by Civic`, `Truendo`, `Clickio`, `cookiesjsr`, and `privacymanager.io`.
- Added live validated public-site coverage for:
  - `qualityminds.com` → Complianz
  - `cookieinformation.com` → Cookie Information
- Added a public target probe for `cookiecontrol.com` → Cookie Control by Civic. The site exposes the expected banner, but automated validation currently hits an anti-bot challenge, so it remains documented as partial coverage rather than a clean pass.
- Both newly validated sites pass targeted e2e on June 6, 2026:
  - without VPN
  - with the local Browsec VPN profile enabled
- `Borlabs Cookie` and `Cookie Wow` are implemented in the generic layer but still need stable public regression targets before they should be marketed as broadly validated support.

### Ketch CMP — Generic Support

- Added `KETCH_GENERIC_CONFIG` fallback so any Ketch-powered site now works without a dedicated site entry. Previously only `forbes.com`, `ketch.com`, `therealreal.com`, and `pret.com` were covered.
- New US sites validated: `olly.com`, `dollarshaveclub.com`, `cleareyes.com`. All pass headless e2e for `Accept All`, `Reject All`, and banner detection.
- USNat banner semantics handled: `I Understand` (accept), `Do Not Sell`, and `Opt Out` are all recognized as valid accept/reject signals across the generic config.
- Added `data-nav-action:confirm` as the primary save selector for all Ketch configs (generic and all site-specific entries). The newer Ketch SDK encodes a base64 JSON payload in each button's `data-nav` attribute; the `action: "confirm"` field is language-agnostic and works regardless of button label language. Text-based selectors (`text:save choices`, etc.) remain as fallbacks for older SDK deployments.
- Added `bannerWatchSelectors` coverage for `#ketch-banner-button-tertiary` — the tertiary button position is used for Accept on some Ketch deployments and Reject on others, so watching it is necessary for reliable banner detection regardless of semantic role.

### Ketch — Custom Preferences Fix

- Fixed `findKetchCategoryControl` incorrectly returning the same toggle for every category rule. Root cause: parent container elements (whose `textContent` includes all category labels) were being matched first in DOM order, and `querySelector` on those containers always returned the first toggle in the whole group. Fixed by preferring the most specific container — the matching element with the fewest nested toggle controls — which selects the per-category row rather than the outer wrapper.
- As a result, `Custom` preferences on Ketch sites (The RealReal, OLLY, and any generic Ketch site) now correctly apply the right toggle per category. Previously, selecting `Functional=ON / Analytics=OFF / Advertising=OFF` could result in Analytics being toggled ON instead.
- Fixed all site-specific Ketch configs (`forbes.com`, `ketch.com`, `therealreal.com`, `pret.com`) missing `data-nav-action:confirm` in their `saveSelectors`. On sites using the new Ketch SDK, `clickElement(saveSelectors)` was silently failing — the extension applied the correct toggles but returned before `reportAction`, so custom preferences "worked" (Ketch auto-saves toggle state changes) but the action was never counted.

### Ketch / Pret A Manger

- Added site-specific Ketch support for `pret.com/en-GB`.
- Pret's banner has no direct Reject All button — only "Customise my settings" — so the extension opens the Privacy Preference Center and applies preferences there.
- Covers `Accept All`, `Reject All`, and `Custom`. Human-validated May 2026 on UK/en-GB.
- Uses the `DYNAMIC_SITE_SPECIFIC_HOSTS` retry loop because Pret's Ketch banner loads asynchronously (~5s after page load).
- Selectors are language-agnostic where possible: Ketch CSS variable class patterns (`[class*="rejectAllButton"]`, `[class*="acceptAllButton"]`) and `button[type="submit"]` for save, with text fallbacks for "Save choices" and "Confirm".
- Fixed `readKetchVisibleSwitchState` to correctly read toggle state when the control element itself is the switch container — needed for Pret's sibling checkbox/toggle DOM layout, which was causing custom preference to toggle blindly.

### Osano CMP

- Added full Osano CMP support covering `Accept All`, `Reject All`, and `Custom` preference flows.
- Detection uses Osano's CSS class namespace (`.osano-cm-dialog`, `.osano-cm-window`, `.osano-cm-widget`, and related selectors from `rules/cmps.json`).
- `Accept All` clicks `button.osano-cm-accept-all`; `Reject All` clicks `button.osano-cm-denyAll`; `Custom` opens the preference drawer via `.osano-cm-link--type_manage`, sets per-category toggles, and saves via `button.osano-cm-save`.
- Handled via a `MutationObserver`-based watcher (`scheduleOsanoWatch`) with polling fallback at 300 ms / 800 ms / 1.6 s / 3 s / 5 s / 8 s / 12 s / 20 s / 30 s — needed because Osano can inject its dialog asynchronously after initial page load.
- Fixed a deduplication bug where Osano actions fired by the watcher could be counted multiple times. The `duplicateActionKey` in the service worker previously included `method` in the key, so the same site+preference combination with slightly different method strings was not recognized as a duplicate. Removed `method` from the dedup key so rapid repeated firings on the same document are correctly collapsed.

### Headless US Validation Fix

- Fixed US headless e2e tests (`OLLY US`, `Dollar Shave Club US`, `Clear Eyes US`) all failing with `emcPref=n/a`. Root cause: Playwright's bundled Chromium does not expose extension service workers via `browser.serviceWorkers()` in headless mode, so `writePreferences` never found the SW and the extension bootstrap exited early at `onboardingComplete` check.
- Fix: `validate.js` now attempts to launch with `channel: 'chromium'` (system-installed Chromium at `/Applications/Chromium.app`) in headless mode, which does expose the service worker. Falls back to bundled Chromium silently if system Chromium is not available.
- Added a warmup navigation to `example.com` immediately after launch so the extension SW activates and becomes visible to `browser.serviceWorkers()`.
- Added 4-second SW polling in `writePreferences` so the write always lands before the first site navigation, even on cold starts.

---

## v1.1.0

### CookieScript

- Added full CookieScript support covering `Accept All`, `Reject All`, and `Custom` preference flows.
- Detection uses `window.CookieScript` JS global plus CSS selectors (`#cookiescript_injected`, `#cookiescript_accept`, `#cookiescript_reject`, and related IDs).
- `Accept All` and `Reject All` call `instance.acceptAllAction()` / `instance.rejectAllAction()` via the CookieScript page API when available; the DOM fallback clicks `#cookiescript_accept` / `#cookiescript_reject`.
- `Custom` opens the preferences panel via `#cookiescript_manage` (or the matching `aria-controls` button), sets per-category toggles for Functional, Performance/Analytics, and Targeting/Advertising, handles the Unclassified category through its `<select>` element, then saves via `#cookiescript_save` or a localised save/close button (EN/ES/FR/DE/IT).
- Targeting/Advertising is forced off when `ccpaDoNotSell` is enabled.
- A `CookieScriptLoaded` event listener bootstraps preference handling as soon as the CMP signals readiness, avoiding timing races on slow pages.
- Human validation on `habitium.com` confirms all three flows complete correctly.

### Shopify Customer Privacy

- Added expected support for Shopify's native Customer Privacy banner and preferences flow.
- Human validation on `ceespronkstore.com` now confirms the core Shopify flows are expected to work:
  - `Accept All` records activity and dismisses the banner.
  - `Reject All` records activity and dismisses the banner.
  - `Custom` is now expected to complete on Shopify storefronts, though timing around which Shopify surface appears first can still vary by store and geo.
- Contributor note: for geo-sensitive Shopify storefronts, prefer an EU/VPN validation path before claiming regressions or support gaps.

### Ketch / Forbes

- Refactored Ketch into a reusable privacy-center handler instead of keeping Forbes on a one-off site path.
- Added explicit Ketch support for `forbes.com`, `www.forbes.com`, `ketch.com`, and `www.ketch.com`.
- Fixed Forbes EU banner handling so visible `Reject All Non-Required` and `Manage Preferences` paths are treated as actionable instead of falsely flagged as accept-only.
- Fixed Forbes/Ketch stats reporting when a banner action transitions into the settings surface before the final save/report step.
- Stabilized Ketch mixed custom handling:
  - Ketch demo pages no longer fight the rendered UI as aggressively when applying mixed custom states.
  - Forbes mixed custom now uses a Ketch reject baseline before re-enabling selected categories, which fixed the real-world “all on” / “all off” / “mixed custom” split.

### Schwab

- Prevented false-positive ConsentManager handling from redirecting logged-in Schwab users away from the account summary page.
- Added OneTrust coverage for Schwab privacy-choice flows on `schwab.com` / `www.schwab.com`, including the `Your Privacy Choices` modal used on agreement/resource pages.
- Documented Schwab support and caveats in the support matrix and CMP impact notes.

### Bloomberg

- Tightened Bloomberg-specific Sourcepoint routing so EU/GDPR flows are not mistaken for the US CCPA privacy-manager path.
- Fixed Bloomberg GDPR reject handling for the first-layer Sourcepoint modal and improved modal dismissal behavior.
- Fixed Bloomberg activity reporting so successful dismissals count even when the iframe closes quickly.

### VPN Validation / Tooling

- Added Browsec-based VPN validation tooling and contributor guidance for EU/IP-sensitive sites.
- Added CMP discovery tooling for research across real geo variants.
- Added focused live diagnostic scripts for Bloomberg and Forbes exception flows.

### Release Packaging

- Release packages use the plain semver filename, for example `eat-my-cookies-v1.1.0.zip`.
- `npm run build:zip` now refuses to overwrite an existing zip for the current version, so you must intentionally bump semver before cutting another release artifact.

## v1.0.1

### OneTrust / Versant

- Fixed CNBC's CCPA privacy-center flow so both `Reject All + CCPA do not sell/share` and `Accept All + CCPA do not sell/share` apply the real OneTrust toggle and record activity correctly.
- Added headed-browser validation coverage for CNBC and NBC News, with explicit toggle-state checks so counting-only regressions do not pass silently.
- Fixed NBC News reject-all + CCPA routing to use the visible `Your Privacy Choices` path instead of redirect-prone fallback behavior.

### ConsentManager / DW

- Tightened DW's dedicated ConsentManager flow so homepage handling does not jump users onto the wrong content page.
- Auto-return from DW's `data-privacy-settings` page now applies only to extension-triggered detours; users who intentionally open the footer privacy page can stay there.
- Strengthened regression coverage to validate final landing URL, not just whether a banner disappeared.

### Thomson Reuters

- Improved host-specific OneTrust cleanup on `thomsonreuters.com` so leftover shell markup is removed more aggressively after consent handling.

### Regressions and Validation

- Skipped false-positive ConsentManager frame handling on Forbes, Bloomberg, NBC News, and Zoom where that path could redirect or over-count.
- Expanded CMP impact notes and support docs for CNBC / NBC News / DW behavior.
- Added stronger validation around homepage stability and site-specific post-consent expectations.

## v1.0.0

### CMP Coverage

- Sourcepoint (GDPR + USNat/CCPA), OneTrust, ConsentManager, Didomi, Iubenda, TrustArc, AppConsent, and custom site-specific flows.
- Site-specific handling for consent-or-pay publishers (`lemonde.fr`, `repubblica.it`, `ft.com`, `lefigaro.fr`).

### DW.com

- US visitors redirected to DW's `/data-privacy-settings/privacy-settings-en` inline consent page are handled automatically — preference is applied and the user is returned to their content via `history.back()`.
- Regular DW article pages are not incorrectly triggered (the always-present empty `#cmpwrapper` div is no longer used as a detection signal).

### FT.com

- Custom preference mode reads `categoryPreferences` correctly when deciding whether to accept or reject in FT's privacy manager.

### Popup

- Settings panel scroll works on the first attempt (switched from `position: absolute` to `position: fixed` so scroll height is always computed against the viewport).
- "Custom" preference no longer auto-opens the settings panel on every popup open — an inline "Edit →" button appears next to the dropdown instead.
- Category label updated to "Uncategorized/Custom Purposes".
- Site exceptions: disable the extension per domain, or always accept on specific sites.
- Collectible badges and recent activity log.

### Other

- Cookie-eating toolbar animation with badge counter.
- Export / import settings.
- Added `.tmp-*` and `*.tmp` to `.gitignore`.

---

## Packaging

- Upload artifact: `eat-my-cookies-v1.3.0.zip`
- Run `npm run build` to generate a fresh `dist/`.
- Run `npm run version:patch` (or `version:minor` / `version:major`) before packaging a new public release for an already-published version line.
- Run `npm run build:zip` to generate a clean Chrome Web Store package in this folder.
- `npm run verify` should pass before submission.
- The submission zip should not contain hidden junk such as `.DS_Store`.

## Chrome Web Store Notes

- Category: `Privacy & Security`
- Official URL: `https://eatmycookies.net`
- Homepage URL: `https://eatmycookies.net`
- Support URL: `https://eatmycookies.net/en/install/`

### Reviewer Test Instructions

No login or test account is required.

1. Install the extension.
2. Open the popup and choose `Reject All`, `Accept All`, or `Custom`.
3. Visit a supported site with a cookie banner.
4. Confirm the extension attempts to apply the selected preference automatically.
5. Reopen the popup to review recent activity, settings, and site controls.

Suggested review sites:

- `https://www.bbc.com/`
- `https://www.latimes.com/`
- `https://www.theguardian.com/`
- `https://www.forbes.com/`

Reviewer notes:

- The extension runs locally in the browser.
- It does not use remote code.
- Some sites expose custom, paywall-like, or limited consent flows; in those cases the extension may show a warning or site-specific behavior instead of claiming success.
- Some flows are geo-sensitive. Forbes, Bloomberg, DW, and similar sites can present materially different consent UI outside the US.

### Permissions Summary

- `host_permissions` / `<all_urls>`: needed to detect and handle consent banners on the sites the user visits.
- `scripting`: used to interact with consent UI and page-level consent APIs where required.
- `tabs`: used to refresh or update the current tab after a user-triggered settings or site action.
- `contextMenus`: used for right-click controls such as opening the popup or disabling the extension on a site.
- `storage`: used for preferences, site exceptions, and local stats.
- `browsingData`: used only when the user removes a site exception (or clears all of them), to delete that site's cookies and storage. This erases the consent choice the exception left behind (for example an "Always accept" choice) so the user's current preference is applied on the next visit, instead of the old choice silently staying in force. It never runs automatically or during normal browsing.

- Update this file with a short human summary whenever a release zip is created.
