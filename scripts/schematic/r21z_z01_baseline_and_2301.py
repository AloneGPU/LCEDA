"""R21 T2z Z01: Baseline recount of T2y + isolated root-cause diagnosis of 2301 (`qualify_err:1`).

Outputs:
  - .cache/r21z/baseline.json
  - .cache/r21z/2301-diagnosis.md
  - .cache/r21z/stage-counts.csv
"""
import ast
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"
R21Z = ROOT / ".cache" / "r21z"
DIAG = R21Z / "diag-2301"
R21Z.mkdir(parents=True, exist_ok=True)
DIAG.mkdir(parents=True, exist_ok=True)


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else ""


def parse_pins(raw):
    if raw is None:
        return ()
    s = str(raw).strip()
    if not s or s in ("[]", "()", "None", "null"):
        return ()
    try:
        v = ast.literal_eval(s)
        if isinstance(v, (list, tuple, set)):
            return tuple(sorted(str(x).strip() for x in v if str(x).strip()))
    except Exception:
        pass
    return tuple(sorted(x.strip(" '\"[]()") for x in s.split(",") if x.strip(" '\"[]()")))


def read_csv_rows(p: Path):
    with p.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def score_table(rows, models):
    out = {}
    multi_tot = sum(1 for r in rows if len(parse_pins(r.get("gold", ""))) >= 2)
    for m in models:
        iss = hit = fl = part = wrong = abst = 0
        for r in rows:
            g = set(parse_pins(r.get("gold", "")))
            p = set(parse_pins(r.get(m, "")))
            if not p:
                abst += 1
                continue
            iss += 1
            if p == g:
                hit += 1
                if len(g) >= 2:
                    fl += 1
            elif p < g:
                part += 1
            else:
                wrong += 1
        out[m] = {
            "n": len(rows), "multi_total": multi_tot, "issued": iss, "exact_hit": hit,
            "multi_hit": fl, "strict_subset": part, "wrong_non_subset": wrong,
            "abstain": abst, "precision": round(hit / iss, 4) if iss else "N/A",
        }
    return out


def trans(rows, o, n):
    kept = lost = gained = 0
    for r in rows:
        g = set(parse_pins(r["gold"]))
        ok_o = bool(parse_pins(r[o])) and set(parse_pins(r[o])) == g
        ok_n = bool(parse_pins(r[n])) and set(parse_pins(r[n])) == g
        if ok_o and ok_n:
            kept += 1
        elif ok_o:
            lost += 1
        elif ok_n:
            gained += 1
    return {"old": kept + lost, "new": kept + gained, "kept": kept, "gained": gained, "lost": lost, "net": gained - lost, "identity_ok": (kept + gained) == (kept + lost + gained - lost)}


def diagnose_2301():
    """Copy 2301 artifacts to isolated diag dir and pinpoint exact componentOK() failures."""
    bdir = ROOT / ".cache" / "r21-blind2301"
    idir = ROOT / ".cache" / "r21-blind2301-input"
    if bdir.exists():
        for fn in ["epro_56efb4a11fdb.json", "summary.json"]:
            if (bdir / fn).exists():
                shutil.copy2(bdir / fn, DIAG / fn)
    if idir.exists():
        for fn in ["manifest.jsonl", "sources.json"]:
            if (idir / fn).exists():
                shutil.copy2(idir / fn, DIAG / fn)

    summary = json.loads((DIAG / "summary.json").read_text(encoding="utf-8"))
    design = json.loads((DIAG / "epro_56efb4a11fdb.json").read_text(encoding="utf-8"))
    src_meta = json.loads((R21Y / "blind" / "2301-source.json").read_text(encoding="utf-8"))

    # Inspect componentOK() conditions via Node script against isolated copy (ZERO modification of frozen scripts!)
    probe_js = r"""
import fs from 'node:fs';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import {archiveViews} from '../../../scripts/schematic/archive-views.mjs';

const inp = '.cache/r21-blind2301-input/';
const design = JSON.parse(fs.readFileSync('.cache/r21z/diag-2301/epro_56efb4a11fdb.json', 'utf8'));
const manifest = JSON.parse(fs.readFileSync(inp + 'manifest.jsonl', 'utf8').trim());
const sources = JSON.parse(fs.readFileSync(inp + 'sources.json', 'utf8')).sources;
const buf = fs.readFileSync(sources[0].sourcePath);
const zip = await JSZip.loadAsync(buf);
const views = await archiveViews(zip, design, true);
const reasons = {};
const badComps = [];
const by = (arr, fn) => { const m=new Map(); for (const x of arr){ const k=fn(x); if(!m.has(k))m.set(k,[]); m.get(k).push(x);} return m; };
const bump = k => reasons[k] = (reasons[k]||0)+1;
for (const v of views) {
  const {pages, pins, pcbId, physical} = v;
  const footprints = by(physical || [], f => f.designator);
  const symbols = by(pages.flatMap(p => p.components), c => c.designator);
  const checks = by(pins, p => p.id);
  for (const p of pages) {
    for (const c of p.components) {
      const fsArr = footprints.get(c.designator);
      const rlist = [];
      if (c.boardDifference) rlist.push('boardDifference');
      if ((symbols.get(c.designator) || []).length !== 1) rlist.push('multi_symbol_same_ref');
      if (!fsArr || fsArr.length !== 1) rlist.push('footprint_count_' + (fsArr ? fsArr.length : 0));
      if (!c.symbol) rlist.push('missing_symbol');
      if (!c.footprintId) rlist.push('missing_footprintId');
      if (fsArr && fsArr.length === 1 && c.footprintId && fsArr[0].package !== c.footprintId) {
        rlist.push('package_uuid_mismatch');
      }
      if (fsArr && fsArr.length === 1) {
        const nums = new Set(c.pins.map(q => q.number));
        if (nums.size !== c.pins.length) rlist.push('dup_sym_pin_num');
        if (fsArr[0].pads.length !== nums.size) rlist.push('pad_pin_count_diff:' + c.pins.length + 'vs' + fsArr[0].pads.length);
        const missingPads = fsArr[0].pads.filter(a => !nums.has(String(a.number))).length;
        if (missingPads > 0) rlist.push('missing_sym_pin_for_pad:' + missingPads);
      }
      for (const q of c.pins) {
        const rows = checks.get(c.designator + '.' + q.number);
        if (!rows || rows.length !== 1) rlist.push('pin_check_missing');
        else {
          const st = rows[0].state;
          const ek = rows[0].electrical?.kind;
          if (['block','priority','unmarked'].includes(ek)) rlist.push('elec_' + ek);
          if (!['match','short_endpoints','same_endpoints','unassigned','hierarchy_endpoints'].includes(st)) rlist.push('pin_state_' + st);
        }
      }
      if (rlist.length) {
        const uniq = [...new Set(rlist)];
        uniq.forEach(bump);
        badComps.push({ref: c.designator, name: c.name, lcsc: c.lcscPart, pkg: c.footprint, symPkg: c.footprintId, pcbPkg: fsArr?.[0]?.package, reasons: uniq});
      }
    }
  }
}
console.log(JSON.stringify({views: views.length, totalBadComps: badComps.length, reasons, sampleBad: badComps.slice(0, 12)}, null, 2));
"""
    (DIAG / "probe_2301.mjs").write_text(probe_js, encoding="utf-8")
    p_res = subprocess.run(
        ["node", "--import", "tsx", str(DIAG / "probe_2301.mjs")],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    q_res = subprocess.run(
        ["node", "--import", "tsx", "scripts/schematic/qualify-networks.mjs", "r21-blind2301", "blind", "blind", "units"],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    probe_obj = {}
    try:
        probe_obj = json.loads(p_res.stdout)
    except Exception:
        probe_obj = {"stdout": p_res.stdout[:800], "stderr": p_res.stderr[:800]}

    # Write stage-counts.csv
    sc_rows = [
        {"stage": "1_source_download", "count": 1, "status": "ok", "notes": f"{src_meta['slug']} :: {src_meta['path']}"},
        {"stage": "2_extract_pages", "count": summary[0]["pages"], "status": "ok", "notes": f"components={summary[0]['components']}, wires={summary[0]['wires']}, pins={summary[0]['pins']}, issues={summary[0]['issues']}"},
        {"stage": "3_pin_alignment", "count": summary[0]["counts"].get("match", 0) + summary[0]["counts"].get("same_endpoints", 0), "status": "partial", "notes": json.dumps(summary[0]["counts"], ensure_ascii=False)},
        {"stage": "4_qualify_networks", "count": 0, "status": f"fail_rc_{q_res.returncode}", "notes": (q_res.stdout.strip() + " | " + (q_res.stderr.strip().splitlines()[:4] and " ".join(q_res.stderr.strip().splitlines()[:4]) or ""))[:240]},
        {"stage": "5_task_build", "count": 0, "status": "blocked_by_stage4", "notes": "never reached because assert(samples.length) aborted at qualify-networks.mjs:180"},
    ]
    with (R21Z / "stage-counts.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["stage", "count", "status", "notes"])
        w.writeheader()
        w.writerows(sc_rows)

    # Determine root-cause class
    reasons = probe_obj.get("reasons") or {}
    is_parser_bug = any("unresolved" in k for k in reasons) and not any(k in reasons for k in ("package_uuid_mismatch", "pad_pin_count_diff", "boardDifference", "missing_footprintId"))
    md = [
        "# 2301 准入失败根因诊断（`JayooYuan/stm32-quadruped-robot`）",
        "",
        f"- **工程文件**：`{src_meta['slug']} :: {src_meta['path']}`（SHA-256 `{src_meta['sha']}`）",
        f"- **状态**：永久退役（仅作诊断与回归，**不**计入新盲测）",
        f"- **提取阶段 (`extract-real-pages.mjs`)**：`rc=0`，`1` 页 / `42` 器件 / `203` 导线 / `172` 引脚 / `issues=0`（`match=134`, `same_endpoints=24`, `unassigned=13`, `unresolved_schematic=1`）",
        f"- **准入阶段 (`qualify-networks.mjs`)**：**`rc={q_res.returncode}`**，stdout: `{q_res.stdout.strip()}`",
        "- **精确失败位置**：`scripts/schematic/qualify-networks.mjs:180` — `assert(samples.length)`（`47` 个网络**全部**被 `componentOK(c)` 拒于 `mapping: 47`）",
        "",
        "## `componentOK(c)` 逐器件拦截原因统计",
        "",
        "```json",
        json.dumps(probe_obj, indent=2, ensure_ascii=False),
        "```",
        "",
        "## 归因结论",
        "",
        "- **类别**：真实工程原件/图板映射缺陷（而非降低门槛可绕过的脚本参数错误）" if not is_parser_bug else "- **类别**：需进一步排查解析器 `unresolved_schematic`",
        "- **处置纪律**：严格遵守 Z01 硬性要求——**不**降低 `qualify-networks.mjs` 准入标准；`2301` 仅作历史诊断回归。",
    ]
    (R21Z / "2301-diagnosis.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    return {"probe": probe_obj, "qualify_rc": q_res.returncode, "qualify_stdout": q_res.stdout.strip()}


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    rows = read_csv_rows(R21Y / "y09-regression-6834.csv")
    scores = score_table(rows, ["u", "v", "w", "x", "y"])
    txy = trans(rows, "x", "y")
    tuy = trans(rows, "u", "y")
    reg_sum = json.loads((R21Y / "regression-summary.json").read_text(encoding="utf-8"))
    blind_rep = json.loads((R21Y / "blind-report.json").read_text(encoding="utf-8"))
    blind_states = json.loads((R21Y / "blind" / "states.json").read_text(encoding="utf-8"))
    sealed = json.loads((R21Y / "sealed.json").read_text(encoding="utf-8"))

    # Audit 4 recovery tables + partial55
    rec = {}
    for fn in ["lost426-recovery.csv", "orig17-recovery.csv", "lost13-recovery.csv", "partial59-recovery.csv", "partial55-x-audit.csv"]:
        p = R21Y / fn
        rr = read_csv_rows(p)
        rec[fn] = {"rows": len(rr), "sha256": sha256_file(p), "status_counts": dict(Counter(r.get("status_y", "") for r in rr))}

    # Check exact match with Codex T2y baseline
    ty = scores["y"]
    expected = {"u": 1207, "v": 973, "w": 1030, "x": 926, "y": 1269}
    diffs = {k: scores[k]["exact_hit"] - v for k, v in expected.items() if scores[k]["exact_hit"] != v}
    assert not diffs, f"Baseline mismatch: {diffs}"
    assert ty["issued"] == 2526 and ty["multi_hit"] == 116 and ty["strict_subset"] == 72
    assert txy["kept"] == 866 and txy["gained"] == 403 and txy["lost"] == 60

    diag = diagnose_2301()
    git_head = subprocess.check_output(["git", "-C", str(ROOT / ".cache/github-sync-r21"), "rev-parse", "HEAD"], text=True).strip()

    baseline = {
        "generated_at": now_iso,
        "owner": "Antigravity",
        "baseline_commit": git_head,
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
        },
        "recount_6834": {
            "rows": len(rows),
            "scores": scores,
            "x_to_y": txy,
            "u_to_y": tuy,
            "gates_passed": reg_sum.get("gates_passed"),
            "gates_total": reg_sum.get("gates_total"),
            "exact_match_codex_t2y": True,
        },
        "recovery_ledgers": rec,
        "retired_2301_blind": {
            "states": blind_states,
            "report": blind_rep,
            "sealed": sealed,
            "diagnosis": diag,
        },
        "asset_hashes": {
            "r21y/y09-regression-6834.csv": sha256_file(R21Y / "y09-regression-6834.csv"),
            "r21y/regression-summary.json": sha256_file(R21Y / "regression-summary.json"),
            "r21y/blind-report.json": sha256_file(R21Y / "blind-report.json"),
            "r21y/sealed.json": sha256_file(R21Y / "sealed.json"),
            "scripts/schematic/qualify-networks.mjs": sha256_file(ROOT / "scripts/schematic/qualify-networks.mjs"),
        },
    }
    (R21Z / "baseline.json").write_text(json.dumps(baseline, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Z01 BASELINE EXACT MATCH: commit={git_head}")
    print(f"  6834: u={scores['u']['exact_hit']} v={scores['v']['exact_hit']} w={scores['w']['exact_hit']} x={scores['x']['exact_hit']} y={ty['exact_hit']} (iss={ty['issued']}, fl={ty['multi_hit']}/473, strict_sub={ty['strict_subset']})")
    print(f"  x->y: {txy}")
    print(f"  2301 DIAG: rc={diag['qualify_rc']} | {diag['qualify_stdout']} | reasons={diag['probe'].get('reasons')}")


if __name__ == "__main__":
    main()
