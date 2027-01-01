"""R21 T2v: Unified .epro + .epro2 Ingestion Pipeline (r21v_ingest_unified.py).

Supports BOTH:
  - .epro2 via r21s_ingest (r21s_ep.extract_all + BOM Jaccard < 0.45)
  - .epro (v1) via frozen 4-step Node pipeline:
      extract-real-pages.mjs -> qualify-networks.mjs -> build-pin-tasks.mjs -> build-pin-guard.mjs
    with SHA-256 dedup, blacklist check, LFS check, BOM Jaccard < 0.45, and clean empty-task handling.
"""
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_run as pre
import r21s_ep as ep_s
from r21s_ingest import _ingest_epro2_safe
from r21n_audit import load_train_bom_profiles, jaccard
from r21s_sources import BAD

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
read = pre.read


def _ingest_epro_v1(idx: int, x: dict, raw: bytes, digest: str, profiles: dict):
    tag = f"r21-blind{idx}"
    inp = CACHE / f"{tag}-input"
    inp.mkdir(parents=True, exist_ok=True)
    fname = f"{digest}.epro"
    (inp / fname).write_bytes(raw)
    family = f"v21v_{x['slug'].split('/')[0].lower()}"
    manifest = {
        "boardId": f"epro_{digest[:12]}",
        "familyId": family,
        "sourceHash": digest,
        "sourceKind": "epro",
        "projectName": x["slug"],
        "commit": x["commit"],
        "original": x["path"],
        "fileName": fname,
        "split": "blind",
    }
    (inp / "manifest.jsonl").write_text(json.dumps(manifest, ensure_ascii=False) + "\n", encoding="utf-8")
    # extract-real-pages.mjs reads sources.json.sources[i].sourcePath directly!
    sources_cfg = {"sources": [{"sourcePath": str((inp / fname).resolve()).replace("\\", "/"), "sourceKind": "epro", "authorizationScope": "public_github_readonly"}]}
    (inp / "sources.json").write_text(json.dumps(sources_cfg, ensure_ascii=False), encoding="utf-8")

    def run_node(script, *args, timeout=90):
        return subprocess.run(
            ["node", "--import", "tsx", f"scripts/schematic/{script}", *args],
            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
        )

    # 1. Extract pages (note: extract-real-pages.mjs requires manifest in .cache/<tag>-input and NO pre-existing .cache/<tag>)
    tag_dir = CACHE / tag
    if tag_dir.exists():
        import shutil
        shutil.rmtree(tag_dir)
    r1 = run_node("extract-real-pages.mjs", tag, str(inp))
    if r1.returncode != 0:
        err_line = (r1.stderr or r1.stdout or "").strip().splitlines()
        msg = err_line[-1][:80] if err_line else ""
        return f"extract_err:{r1.returncode}:{msg}"
    epro_jsons = list((CACHE / tag).glob("epro*.json"))
    if not epro_jsons:
        return "no_epro_json"

    # BOM Jaccard < 0.45 check
    bom = {
        str(c["lcscPart"]).strip().upper()
        for pg in read(epro_jsons[0])["pages"]
        for c in pg.get("components", [])
        if c.get("lcscPart")
    }
    if bom:
        overlap, hit_k = max(((jaccard(bom, v), k) for k, v in profiles.items() if v), default=(0.0, ""))
        if overlap >= 0.45:
            return f"near {hit_k} {overlap:.4f}"
        profiles[str(idx)] = bom

    # 2. Qualify networks (exact args from r21j_blind.py!)
    r2 = run_node("qualify-networks.mjs", tag, "blind", "blind", "units")
    if r2.returncode != 0:
        return f"qualify_err:{r2.returncode}"
    # 3. Build pin tasks
    r3 = run_node("build-pin-tasks.mjs", tag)
    if r3.returncode != 0:
        return f"tasks_err:{r3.returncode}"
    tf = CACHE / tag / "tasks-blind.jsonl"
    if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
        return "no_eligible_task"
    # 4. Build pin guard (guardTag first, tag second!)
    r4 = run_node("build-pin-guard.mjs", f"r21-guard2{idx}", tag)
    if r4.returncode != 0:
        return f"guard_err:{r4.returncode}"
    return "ready"


def process(selection, start, out):
    pre.test_dir = out
    out.mkdir(exist_ok=False, parents=True)

    profiles = load_train_bom_profiles()
    seen = pre.prior_owners_and_hashes()[1]
    for f in CACHE.glob("r21-blind*-input/manifest.jsonl"):
        for e in pre.b.g.rows(f):
            seen.add(e["sourceHash"])
    for f in CACHE.glob("r21-blind*/epro*.json"):
        try:
            profiles[str(f)] = {
                str(c["lcscPart"]).strip().upper()
                for pg in read(f)["pages"]
                for c in pg.get("components", [])
                if c.get("lcscPart")
            }
        except Exception:
            pass

    states = {}
    for i, x in enumerate(selection, start):
        assert not BAD.search(x["slug"] + x["path"]) and not pre.forbid_re.search(x["slug"] + x["path"])
        assert not (CACHE / f"r21-blind{i}").exists(), f"r21-blind{i} already exists!"
        try:
            raw = subprocess.check_output(
                ["git", "--git-dir=" + x["gitDir"], "show", x["commit"] + ":" + x["path"]],
                timeout=90,
            )
            digest = pre.sha_bytes(raw)
            pre.put_once(out / f"{i}-source.json", dict(**x, sha=digest))
            if digest in seen:
                states[i] = "duplicate"
            elif raw.startswith(b"version https://git-lfs"):
                states[i] = "lfs"
            elif not zipfile.is_zipfile(io.BytesIO(raw)):
                states[i] = "not_zip"
            else:
                seen.add(digest)
                fmt = x.get("format") or ("epro2" if x["path"].lower().endswith(".epro2") else "epro")
                if fmt == "epro2":
                    pstats = {}
                    boards = list(ep_s.extract_all(raw, stats=pstats))
                    bom = {
                        str(c["lcscPart"]).strip().upper()
                        for a in boards
                        for c in a.get("inventory", {}).values()
                        if c.get("lcscPart")
                    }
                    overlap, key_hit = max(((jaccard(bom, v), k) for k, v in profiles.items() if v), default=(0.0, ""))
                    if bom and overlap >= 0.45:
                        states[i] = f"near {key_hit} {overlap:.4f}"
                    else:
                        profiles[str(i)] = bom
                        states[i] = _ingest_epro2_safe(i, x, raw, digest, boards)
                else:
                    states[i] = _ingest_epro_v1(i, x, raw, digest, profiles)
        except Exception as e:
            states[i] = repr(e)[:160]
        print(f"{i} {x['slug']} [{x.get('format','?')}] -> {states[i]}", flush=True)
        (out / "states.json").write_text(json.dumps(states, indent=2), encoding="utf-8")
    return states
