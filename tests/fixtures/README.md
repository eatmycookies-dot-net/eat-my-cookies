# Test fixtures

Local pages the e2e suites serve instead of live sites. They exist because most real consent
surfaces are geo-gated, bot-blocked, or simply not shown to a given visitor on a given day —
without them there is no deterministic way to re-run a reject/accept/custom matrix and get the
same answer twice.

These are **tracked**. Only `*/vendor/` is gitignored (downloaded third-party payloads).

## The two kinds, and how each rots

### 1. Hand-written models — `platform-consents/`, `onetrust-reload/`

Self-contained, no network. They model a CMP widget's **structure** — the ids, classes and JS
API surface the extension targets — not any particular page. None is a scrape: there is no ad,
analytics, framework or page-chrome markup anywhere in them.

They go stale only when the CMP vendor changes that structure, and a failing test is then the
correct alarm, because the extension's selectors are wrong too.

**What no automated check can catch:** a model that is wrong, or has quietly diverged from the
real deployment, while still passing. That is exactly how `marriott.com` stayed broken across
ten green iterations. Treat a fixture PASS as a regression guard, never as evidence that a live
site works. The only defence is recorded provenance plus periodic re-verification.

### 2. Real-vendor reproduction — `marriott-live/`

Deliberately loads the **real** OneTrust SDK and the publisher's **real** published config, so
it genuinely depends on third-party state. It has already rotted once: OneTrust selects its
ruleset by geolocation, the pinned UUID stopped resolving, the SDK threw on `IsGPPEnabled`, and
all four preference modes failed with an empty cookie. The harness now fetches unknown paths on
demand and caches them, so it self-heals.

It earns the fragility: it caught a bug that was structurally invisible to any stub, because a
stub implements `UpdateConsent` as a plain setter, which makes a bulk `RejectAll()` look
equivalent to per-category writes.

## Checking for drift

```bash
npm run check:fixture-drift              # report only, exits 0
npm run check:fixture-drift -- --strict  # exit 1 on drift (for a scheduled job)
npm run check:fixture-drift -- --offline # provenance only, no network
```

It reports two things:

- **Provenance** — fixtures with no `fixture-provenance` block, no usable `measured:` date, or
  a date older than the re-verification window (365 days).
- **Vendor payloads** — every cached file under `marriott-live/vendor/` re-fetched from
  `cdn.cookielaw.org` and compared by SHA-256, plus the publisher config's own `Version` field.
  The version check matters because OneTrust keeps old `scripttemplates/<version>/` paths
  serving forever, so a cached bundle can stay byte-identical while the publisher has moved on.

Drift is a "go and look" signal, not a defect. It is deliberately **not** wired into
`npm test`: that path must stay offline and deterministic.

## Refreshing

**Vendor payloads** (OneTrust SDK and publisher config):

```bash
rm -rf tests/fixtures/marriott-live/vendor
npm run test:e2e:marriott
```

They re-download on the next run. If `VENDOR_FILES` in `tests/marriott-onetrust-modes.js` pins
a path that has moved, update it — though the fetch-through cache means an unlisted path is
fetched on demand rather than 404'ing.

**A hand-written model:** re-verify against the real deployment, update the markup, then update
`measured:` in its provenance block. For a host that blocks the harness, read the live DOM in an
ordinary browser session instead — that is how the `marriott.com` shape was captured.

## Provenance block

Every hand-written fixture should carry one, inside `<head>`:

```html
<!-- fixture-provenance
source: https://www.example.com/page
cmp: OneTrust 202411.2.0
measured: 2026-09-07
method: live DOM inspection in an ordinary browser session
note: anything a future reader needs in order to re-verify it
-->
```

The 26 fixtures under `platform-consents/` predate this convention and have none; add one when
you next touch a file, rather than backfilling provenance nobody can actually vouch for.
