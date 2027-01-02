/**
 * Phase 2/5 (§5.2, §6, §10): Universal `.epro` + `.epro2` Real Repo Harvester & Parse Report.
 *
 * Pre-condition: `.cache/r21z/blind-v2/lock.json` is written & hashed FIRST (before cloning!).
 * Clones ONLY the 18 verified-licensed, zero-overlap, zero-blacklist repos from `splits.json`
 * (`10` `.epro` v1 + `8` `.epro2` v2 = `17` unique owners!) using shallow `--depth 1` into
 * `.cache/r21z/blind-v2/repos/` (never uploaded to GitHub!), extracts every `.epro`/`.epro2`
 * file via `r21z_extract_universal.mjs`, and writes:
 *   - `.cache/r21z/epro2-parse-report.json` (complete per-project parse/qualify ledger!)
 *   - `.cache/r21z/blind-v2/extract-summary.json`
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { extractAndQualifyFile } from './r21z_extract_universal.mjs';

const ROOT = path.resolve('.');
const OUT_DIR = path.join(ROOT, '.cache', 'r21z', 'blind-v2');
const REPO_DIR = path.join(OUT_DIR, 'repos');
fs.mkdirSync(REPO_DIR, { recursive: true });

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function findArchives(dir, results = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) findArchives(full, results);
    else if (/\.(epro|epro2)$/i.test(ent.name)) results.push(full);
  }
  return results;
}

async function main() {
  const splits = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache', 'r21z', 'splits.json'), 'utf8'));
  const repos = [...(splits.blind_2401_plus || []), ...(splits.pending_epro2_parser || [])];
  const uniqueOwners = [...new Set(repos.map((r) => r.owner))];

  // Step 1: Freeze lock.json BEFORE cloning a single repo!
  const lock = {
    protocol_id: 'R21-T2Z-BLIND-V2-UNIVERSAL',
    frozen_at: new Date().toISOString(),
    repos_count: repos.length,
    unique_owners_count: uniqueOwners.length,
    adapter_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_epro2_adapter.mjs')),
    extractor_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_extract_universal.mjs')),
    archive_views_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_archive_views.mjs')),
    policy_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_policy.py')),
    groups_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_groups.py')),
    scorer_sha256: sha256(path.join(ROOT, 'scripts', 'schematic', 'r21z_z10_blind_score.py')),
    ordered_repos: repos.map((r, i) => ({ blind_index: 2401 + i, slug: r.slug, owner: r.owner, license: r.license, head_sha: r.head_sha, v1: r.v1_count, v2: r.v2_count })),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'lock.json'), JSON.stringify(lock, null, 2));
  console.log(`LOCK FROZEN BEFORE CLONE: ${repos.length} repos, ${uniqueOwners.length} unique owners`);

  // Step 2: Shallow-clone & parse each repo via r21z_extract_universal.mjs
  const report = [];
  let idx = 2401;
  for (const r of repos) {
    const safeName = r.slug.replace(/[^a-zA-Z0-9._-]/g, '_');
    const dst = path.join(REPO_DIR, safeName);
    const rec = {
      blind_index: idx++,
      slug: r.slug,
      owner: r.owner,
      url: r.url,
      license: r.license,
      head_sha: r.head_sha,
      clone_status: 'pending',
      archives: [],
    };
    try {
      if (!fs.existsSync(dst)) {
        execFileSync('git', ['clone', '--depth', '1', '--quiet', r.url + '.git', dst], {
          stdio: 'pipe',
          timeout: 60000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
        });
      }
      rec.clone_status = 'ok';
      const files = findArchives(dst).sort();
      for (const fp of files) {
        const rel = path.relative(dst, fp).replace(/\\/g, '/');
        try {
          const ex = await extractAndQualifyFile(fp, `b${rec.blind_index}_${sha256(fp).slice(0, 8)}`);
          // Strip bulky raw `design` from summary report
          const { design: _drop, ...metrics } = ex;
          rec.archives.push({ rel, ok: true, ...metrics });
          console.log(`PARSED [${rec.blind_index}] ${r.slug} :: ${rel} fmt=${ex.format} p=${ex.pages} c=${ex.components} pins=${ex.totalPins} match=${ex.matchPins} qNets=${ex.qualifiedExactNets} qEp=${ex.qualifiedEndpoints} mcu=${ex.hasMcu}`);
        } catch (err) {
          rec.archives.push({ rel, ok: false, error: String(err.message || err).slice(0, 220) });
          console.log(`FAIL   [${rec.blind_index}] ${r.slug} :: ${rel} => ${String(err.message || err).slice(0, 120)}`);
        }
      }
    } catch (err) {
      rec.clone_status = 'clone_failed';
      rec.error = String(err.message || err).slice(0, 200);
      console.log(`CLONE_FAIL [${rec.blind_index}] ${r.slug} => ${rec.error.slice(0, 120)}`);
    }
    report.push(rec);
  }

  const allArch = report.flatMap((r) => r.archives);
  const okArch = allArch.filter((a) => a.ok && a.parseOk);
  const qualArch = okArch.filter((a) => a.qualifiedExactNets >= 1);
  const qualOwners = new Set(report.filter((r) => r.archives.some((a) => a.ok && a.parseOk && a.qualifiedExactNets >= 1)).map((r) => r.owner));
  const mcuOwners = new Set(report.filter((r) => r.archives.some((a) => a.ok && a.parseOk && a.hasMcu)).map((r) => r.owner));

  const summary = {
    generated_at: new Date().toISOString(),
    repos_total: repos.length,
    unique_owners_total: uniqueOwners.length,
    clones_ok: report.filter((r) => r.clone_status === 'ok').length,
    archives_total: allArch.length,
    archives_parsed_ok: okArch.length,
    archives_epro_v1_ok: okArch.filter((a) => a.format === 'epro').length,
    archives_epro2_v2_ok: okArch.filter((a) => a.format === 'epro2').length,
    archives_with_qualified_nets: qualArch.length,
    unique_owners_with_qualified_nets: qualOwners.size,
    unique_owners_with_mcu: mcuOwners.size,
    total_components_parsed: okArch.reduce((s, a) => s + a.components, 0),
    total_pins_parsed: okArch.reduce((s, a) => s + a.totalPins, 0),
    total_qualified_exact_nets: okArch.reduce((s, a) => s + a.qualifiedExactNets, 0),
    total_qualified_endpoints: okArch.reduce((s, a) => s + a.qualifiedEndpoints, 0),
    repos: report,
  };

  fs.writeFileSync(path.join(ROOT, '.cache', 'r21z', 'epro2-parse-report.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'extract-summary.json'), JSON.stringify(summary, null, 2));
  console.log('SUMMARY:', JSON.stringify({
    clones_ok: summary.clones_ok,
    parsed_ok: summary.archives_parsed_ok,
    v1_ok: summary.archives_epro_v1_ok,
    v2_ok: summary.archives_epro2_v2_ok,
    qual_owners: summary.unique_owners_with_qualified_nets,
    mcu_owners: summary.unique_owners_with_mcu,
    total_comps: summary.total_components_parsed,
    total_pins: summary.total_pins_parsed,
    total_qNets: summary.total_qualified_exact_nets,
    total_qEp: summary.total_qualified_endpoints,
  }));
}

main().catch((e) => { console.error(e); process.exit(1); });
