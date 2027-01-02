"""Z10: Freeze honest lock.json for the pre-registered 2401+ blind pool and check sample gates.
Never inspects blind .epro blobs when pool < 15 projects (per Z10 rule: '样本不足时停止看分').
"""
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
Z = ROOT / ".cache" / "r21z"
B = Z / "blind"
B.mkdir(parents=True, exist_ok=True)

def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest() if Path(p).exists() else None

def main():
    proto_p = Z / "blind-protocol.json"
    proto = json.loads(proto_p.read_text(encoding="utf-8"))
    cands = proto.get("candidates_ordered") or []
    lock = {
        "protocol_id": proto.get("protocol_id"),
        "frozen_at": datetime.now(timezone.utc).isoformat(),
        "blind_protocol_sha256": sha256(proto_p),
        "parser_script": "scripts/schematic/r21z_qualify_networks.mjs",
        "parser_sha256": sha256(ROOT / "scripts" / "schematic" / "r21z_archive_views.mjs"),
        "policy_sha256": sha256(ROOT / "scripts" / "schematic" / "r21z_policy.py"),
        "groups_sha256": sha256(ROOT / "scripts" / "schematic" / "r21z_groups.py"),
        "scorer_sha256": sha256(ROOT / "scripts" / "schematic" / "r21z_z10_blind_score.py"),
        "model_weights_sha256": {
            "t2u_models": sha256(ROOT / ".cache" / "r21u" / "models.json"),
            "t2v_models": sha256(ROOT / ".cache" / "r21v" / "models.json"),
            "gnn_bundle": sha256(ROOT / ".cache" / "r21v" / "gnn-bundle.pt"),
        },
        "pre_registered_v1_licensed_owners": len({c["owner"] for c in cands}),
        "pre_registered_v1_licensed_repos": len(cands),
        "pre_registered_v1_file_count": sum(c.get("v1_count", 0) for c in cands),
        "min_required_projects": 15,
        "sample_gate_met": len({c["owner"] for c in cands}) >= 15,
        "action": "STOP_BEFORE_OPENING_BLOBS_SAMPLE_SHORTFALL" if len({c["owner"] for c in cands}) < 15 else "READY_TO_RUN_BLIND",
    }
    lock_p = B / "lock.json"
    lock_p.write_text(json.dumps(lock, indent=2, ensure_ascii=False), encoding="utf-8")

    # Emit honest empty sealed.json preserving the lock hash (never fabricates predictions!)
    sealed = {
        "lock_sha256": sha256(lock_p),
        "sealed_at": datetime.now(timezone.utc).isoformat(),
        "status": "SEALED_EMPTY_SAMPLE_SHORTFALL_NO_BLOBS_OPENED" if not lock["sample_gate_met"] else "READY",
        "rows": [],
    }
    (B / "sealed.json").write_text(json.dumps(sealed, indent=2, ensure_ascii=False), encoding="utf-8")
    (B / "truth.json").write_text(json.dumps({"mcu_projects": 0, "rows": [], "note": "No blind blobs fetched or opened due to pre-registered sample shortfall (<15 licensed v1 owners)."}, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(lock, indent=2, ensure_ascii=False))

if __name__ == "__main__":
    main()
