"""Build sanitized .cache/R21-T2z-review.zip (strictly excludes .epro/.epro2, PDFs, .pt/.npz, raw data, credentials)."""
import hashlib
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[2]
OUT_ZIP = ROOT / ".cache" / "R21-T2z-review.zip"

INCLUDE_FILES = [
    "docs/R21-T2Z-REPORT.md",
    "docs/R21-T2S-ANTIGRAVITY.md",
    "docs/R21-HALF-HANDOFF.md",
    "docs/EXECUTION-PLAN.md",
    "docs/HANDOFF.md",
    ".cache/r21z/baseline.json",
    ".cache/r21z/z01-fix-verify.json",
    ".cache/r21z/z01-2301-before-after.json",
    ".cache/r21z/z02-git-probe.json",
    ".cache/r21z/sources.csv",
    ".cache/r21z/exclusions.csv",
    ".cache/r21z/splits.json",
    ".cache/r21z/quality.json",
    ".cache/r21z/blind-protocol.json",
    ".cache/r21z/parts/part-diff.csv",
    ".cache/r21z/parts/sht30-diagnosis.json",
    ".cache/r21z/parts/independent-audit.json",
    ".cache/r21z/z05-designs/z05-summary.json",
    ".cache/r21z/layout/metrics.csv",
    ".cache/r21z/layout/summary.json",
    ".cache/r21z/z08-model-card.json",
    ".cache/r21z/regression-summary.json",
    ".cache/r21z/transitions.csv",
    ".cache/r21z/groups/trace.csv",
    ".cache/r21z/groups/t2y-116-protection.csv",
    ".cache/r21z/lost426-recovery.csv",
    ".cache/r21z/orig17-recovery.csv",
    ".cache/r21z/lost13-recovery.csv",
    ".cache/r21z/partial59-recovery.csv",
    ".cache/r21z/partial72-y-audit.csv",
    ".cache/r21z/blind/lock.json",
    ".cache/r21z/blind/sealed.json",
    ".cache/r21z/blind/blind-report.json",
    ".cache/r21z/epro2-adapter-verify.json",
    ".cache/r21z/epro2-parse-report.json",
    ".cache/r21z/2301-diagnosis-full.json",
    ".cache/r21z/nl-architect/nl-architect-summary.json",
    ".cache/r21z/erc-independent/summary.json",
    ".cache/r21z/layout/visual-audit.json",
    ".cache/r21z/blind-v2/lock.json",
]

FORBIDDEN_EXTS = {".epro", ".epro2", ".pdf", ".pt", ".pth", ".npz", ".ckpt", ".zip", ".key", ".pem", ".env"}

def main():
    count = 0
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # Include all r21z_* scripts
        for p in sorted((ROOT / "scripts" / "schematic").glob("r21z_*")):
            if p.is_file() and p.suffix.lower() not in FORBIDDEN_EXTS:
                zf.write(p, p.relative_to(ROOT).as_posix())
                count += 1
        for rel in INCLUDE_FILES:
            p = ROOT / rel
            if p.exists() and p.is_file() and p.suffix.lower() not in FORBIDDEN_EXTS:
                zf.write(p, rel)
                count += 1
    sha = hashlib.sha256(OUT_ZIP.read_bytes()).hexdigest()
    (ROOT / ".cache" / "R21-T2z-review.zip.sha256").write_text(f"{sha}  R21-T2z-review.zip\n", encoding="utf-8")
    print(f"ZIP_READY: {OUT_ZIP} entries={count} bytes={OUT_ZIP.stat().st_size} sha256={sha}")

if __name__ == "__main__":
    main()
