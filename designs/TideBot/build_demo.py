"""Build self-contained TideBot.html from demo.template.html and pet.wasm."""
import base64
from pathlib import Path

base = Path(__file__).resolve().parent
wasm = (base / "pet.wasm").read_bytes()
template = (base / "demo.template.html").read_text(encoding="utf8")
assert "@@WASM@@" in template, "Missing @@WASM@@ placeholder in demo.template.html"
b64 = base64.b64encode(wasm).decode("ascii")
out = template.replace("@@WASM@@", b64)
target = base / "TideBot.html"
target.write_text(out, encoding="utf8")
print(f"Built {target} ({len(out)} chars, embedded pet.wasm = {len(wasm)} bytes)")
