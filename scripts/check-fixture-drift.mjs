#!/usr/bin/env node

// Fixture drift check.
//
// The e2e fixtures under tests/fixtures/ fall into two kinds, and they rot differently:
//
//   1. Hand-written models (tests/fixtures/platform-consents/, tests/fixtures/onetrust-reload/).
//      Self-contained, no network. They model a CMP widget's STRUCTURE — the ids, classes and
//      JS API surface the extension targets. They go stale only when the CMP vendor changes
//      that structure, and a failing test is then the correct alarm. What cannot be detected
//      automatically is a model that was wrong (or has quietly diverged) while still passing —
//      which is exactly how marriott.com stayed broken across ten green iterations. The only
//      defence is recorded provenance plus periodic human re-verification, so this script
//      reports which fixtures declare neither.
//
//   2. The real-vendor reproduction (tests/fixtures/marriott-live/). It deliberately loads the
//      REAL OneTrust SDK and the publisher's REAL published config. That genuinely depends on
//      third-party state and has already rotted once: OneTrust selects its ruleset by
//      geolocation, the pinned UUID stopped resolving, the SDK threw, and all four modes
//      failed with an empty cookie. This script re-fetches those payloads and reports byte and
//      version changes.
//
// Drift is a "go and look" signal, not a defect, so this exits 0 by default. Pass --strict to
// fail on drift (useful in a scheduled job, not in the normal test path). Pass --offline to
// skip every network check.
//
// Usage:
//   npm run check:fixture-drift
//   npm run check:fixture-drift -- --strict
//   npm run check:fixture-drift -- --offline

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES_DIR = path.join(ROOT, 'tests', 'fixtures');
const MARRIOTT_DIR = path.join(FIXTURES_DIR, 'marriott-live');
const VENDOR_DIR = path.join(MARRIOTT_DIR, 'vendor');
const CDN_ORIGIN = 'https://cdn.cookielaw.org';

// How long a hand-written model may go unverified before it is worth re-checking against the
// real deployment. Deliberately generous: these change rarely, and a noisy check gets ignored.
const STALE_AFTER_DAYS = 365;

const args = new Set(process.argv.slice(2));
const STRICT = args.has('--strict');
const OFFLINE = args.has('--offline');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function walk(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, predicate);
    return predicate(full) ? [full] : [];
  });
}

// ── provenance ───────────────────────────────────────────────────────────────

// Fixtures declare where they came from in a machine-readable comment:
//
//   <!-- fixture-provenance
//   source: https://www.marriott.com/default.mi
//   cmp: OneTrust 202411.2.0
//   measured: 2026-09-07
//   method: live DOM inspection in an ordinary browser session
//   -->
function readProvenance(file) {
  const text = fs.readFileSync(file, 'utf8');
  const block = text.match(/<!--\s*fixture-provenance\s*([\s\S]*?)-->/);
  if (!block) return null;
  const fields = {};
  for (const line of block[1].split('\n')) {
    const m = line.match(/^\s*([a-z]+)\s*:\s*(.+?)\s*$/i);
    if (m) fields[m[1].toLowerCase()] = m[2];
  }
  return fields;
}

function daysSince(isoDate) {
  const then = Date.parse(isoDate);
  if (Number.isNaN(then)) return null;
  return Math.floor((Date.now() - then) / 86400000);
}

function checkProvenance() {
  const fixtures = walk(FIXTURES_DIR, (f) => f.endsWith('.html') && !f.includes(`${path.sep}vendor${path.sep}`));
  const missing = [];
  const stale = [];
  const undated = [];

  for (const file of fixtures.sort()) {
    const rel = path.relative(ROOT, file);
    const prov = readProvenance(file);
    if (!prov) { missing.push(rel); continue; }
    if (!prov.measured) { undated.push(rel); continue; }
    const age = daysSince(prov.measured);
    if (age === null) { undated.push(`${rel} (unparseable date "${prov.measured}")`); continue; }
    if (age > STALE_AFTER_DAYS) {
      stale.push(`${rel} — last verified ${prov.measured} (${age} days ago)${prov.source ? `, source ${prov.source}` : ''}`);
    }
  }

  return { total: fixtures.length, missing, stale, undated };
}

// ── vendor payloads ──────────────────────────────────────────────────────────

function cachedVendorFiles() {
  return walk(VENDOR_DIR, () => true)
    .map((f) => path.relative(VENDOR_DIR, f).split(path.sep).join('/'))
    .sort();
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function checkVendorDrift() {
  const files = cachedVendorFiles();
  if (!files.length) {
    return { skipped: 'no cached vendor payloads yet — run `npm run test:e2e:marriott` once to populate them' };
  }

  const changed = [];
  const unreachable = [];
  let versionNote = null;

  for (const rel of files) {
    const local = fs.readFileSync(path.join(VENDOR_DIR, rel));
    try {
      const remote = await fetchBuffer(`${CDN_ORIGIN}/${rel}`);
      if (sha256(local) !== sha256(remote)) {
        changed.push(`${rel} (cached ${local.length}B, live ${remote.length}B)`);
      }
    } catch (e) {
      unreachable.push(`${rel} — ${e.message}`);
    }
  }

  // A byte-compare alone cannot see a MAJOR drift: OneTrust keeps old
  // scripttemplates/<version>/ paths serving forever, so a cached 202411.2.0 bundle stays
  // byte-identical while the publisher's config has moved to a newer SDK. The config's own
  // Version field is the authoritative signal.
  const configRel = cachedVendorFiles().find((f) => /consent\/[^/]+\/[^/]+\.json$/.test(f) && !f.includes('/en.json'));
  if (configRel) {
    try {
      const localCfg = JSON.parse(fs.readFileSync(path.join(VENDOR_DIR, configRel), 'utf8'));
      const remoteCfg = JSON.parse((await fetchBuffer(`${CDN_ORIGIN}/${configRel}`)).toString('utf8'));
      const lv = localCfg.Version ?? localCfg.version;
      const rv = remoteCfg.Version ?? remoteCfg.version;
      if (lv && rv && lv !== rv) {
        versionNote = `OneTrust SDK version moved ${lv} -> ${rv}. Update VENDOR_FILES paths in tests/marriott-onetrust-modes.js if they pin the old version.`;
      }
    } catch (_) { /* reported via the per-file loop already */ }
  }

  return { total: files.length, changed, unreachable, versionNote };
}

// ── report ───────────────────────────────────────────────────────────────────

async function main() {
  let drifted = false;
  console.log('Fixture drift check\n');

  const prov = checkProvenance();
  console.log(`Provenance — ${prov.total} hand-written fixture(s)`);
  if (prov.stale.length) {
    drifted = true;
    console.log(`  ${prov.stale.length} past the ${STALE_AFTER_DAYS}-day re-verification window:`);
    for (const s of prov.stale) console.log(`    - ${s}`);
  }
  if (prov.undated.length) {
    console.log(`  ${prov.undated.length} with provenance but no usable "measured" date:`);
    for (const s of prov.undated) console.log(`    - ${s}`);
  }
  if (prov.missing.length) {
    console.log(`  ${prov.missing.length} with no provenance block (add one when you next touch them):`);
    for (const s of prov.missing) console.log(`    - ${s}`);
  }
  if (!prov.stale.length && !prov.undated.length && !prov.missing.length) {
    console.log('  all fixtures declare provenance and are within the re-verification window');
  }

  console.log('');
  if (OFFLINE) {
    console.log('Vendor payloads — skipped (--offline)');
  } else {
    const vendor = await checkVendorDrift();
    if (vendor.skipped) {
      console.log(`Vendor payloads — ${vendor.skipped}`);
    } else {
      console.log(`Vendor payloads — ${vendor.total} cached file(s) compared against ${CDN_ORIGIN}`);
      if (vendor.versionNote) {
        drifted = true;
        console.log(`  ! ${vendor.versionNote}`);
      }
      if (vendor.changed.length) {
        drifted = true;
        console.log(`  ${vendor.changed.length} changed upstream:`);
        for (const s of vendor.changed) console.log(`    - ${s}`);
        console.log('    Refresh with:  rm -rf tests/fixtures/marriott-live/vendor && npm run test:e2e:marriott');
      }
      if (vendor.unreachable.length) {
        console.log(`  ${vendor.unreachable.length} could not be fetched:`);
        for (const s of vendor.unreachable) console.log(`    - ${s}`);
        console.log('    A 404 here usually means the path moved; the suite re-fetches unknown paths on demand,');
        console.log('    so this is informational unless the suite itself starts failing.');
      }
      if (!vendor.changed.length && !vendor.unreachable.length && !vendor.versionNote) {
        console.log('  no upstream changes');
      }
    }
  }

  console.log('');
  if (drifted) {
    console.log('Drift detected. These fixtures model third-party behaviour, so drift means "go and look",');
    console.log('not necessarily "something is broken" — re-verify against the real deployment, then update');
    console.log('the fixture and its `measured:` date. See tests/fixtures/README.md.');
    if (STRICT) process.exit(1);
  } else {
    console.log('No drift detected.');
  }
}

main().catch((e) => {
  console.error(`Fixture drift check errored: ${e.message}`);
  process.exit(STRICT ? 1 : 0);
});
