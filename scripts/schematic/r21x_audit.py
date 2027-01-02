"""R21 T2x X05: Source-net risk scanner for X05 blind batch (r21x_audit.py)."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21w_audit as wa

wa.W = Path(".cache/r21x")

if __name__ == "__main__":
    if (wa.W / "blind-pred").exists():
        wa.audit_nets(sorted(int(p.stem) for p in (wa.W / "blind-pred").glob("*.json")), "x05-risk.json")
