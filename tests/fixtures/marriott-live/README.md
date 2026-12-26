# marriott.com local reproduction

`marriott.com` is unreachable from the Playwright harness (Akamai: 403 headless, and a 200
that is still the denial page when headed — unchanged by disabling automation flags, spoofing
`navigator.webdriver`, or retrying). Earlier attempts at this site were therefore written
blind against a hand-authored OneTrust stub, and each one passed while the real site stayed
broken.

`cdn.cookielaw.org`, however, is a plain CDN with no bot protection. So this reproduction runs
**the real OneTrust SDK and Marriott's real published domain configuration**, served under the
real hostname with the real unpacked extension loaded. Only Marriott's own HTML is replaced —
by `index.html` here, a minimal page carrying the same OneTrust bootstrap markup the live site
uses.

That distinction is the entire point. The bug this caught — a bulk `RejectAll()`/`Accept()`
cannot express a mixed preference, so mixed profiles were written wrong and re-applied on
every page forever — is invisible to any stub that implements `UpdateConsent` as a simple
setter, because that makes the bulk call look equivalent to per-category writes.

## Running it

```
npm run test:e2e:marriott
```

The vendor SDK and config download to `vendor/` on first run and are cached there. That
directory is third-party code, fetched rather than vendored, and is gitignored. Delete it to
force a refresh if Marriott's OneTrust configuration changes.

## What it asserts

All four preference modes — `reject_all`, `accept_all`, `accept_all` + CCPA do-not-sell, and
`custom` — across three page loads plus a same-document (SPA) route change:

- the recorded `OptanonConsent` groups match that mode exactly, on the FIRST page;
- the state does not drift on later pages (`interactionCount` stays put — a climbing count
  means the extension is re-applying on every page view);
- no preference center is ever opened, and none is left on screen;
- the choice is recorded at most once (zero is legitimate for `accept_all`, whose target
  happens to equal Marriott's own all-on default, so there is genuinely nothing to do).

Marriott's group ids are numeric (`1` necessary, `3` functional, `4` advertising/sale/share,
`6` analytics) and there is no `_BG` opt-out group, so the CCPA opt-out lands on group `4`.

## Note on version drift

`index.html` pins nothing itself — the stub resolves the SDK version from Marriott's live
config. If OneTrust ships a new `scripttemplates/<version>/` path, `VENDOR_FILES` in
`tests/marriott-onetrust-modes.js` needs updating to match, or the cached 404 will surface as
the SDK never initializing.
