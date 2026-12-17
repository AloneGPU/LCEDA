#!/usr/bin/env python3
"""Bounded KiCad CLI discovery and optional read-only IPC / isolated CLI smoke.

Python >= 3.9. Default operation uses only the standard library and does not
install software, launch the GUI, alter settings, or open a user's board.
See ../references/kicad.md for evidence, scope, exit codes and limitations.
"""
import argparse
import datetime
import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET


CAPABILITIES = {
    "schematic_erc": ["sch", "erc"],
    "schematic_pdf": ["sch", "export", "pdf"],
    "schematic_netlist": ["sch", "export", "netlist"],
    "schematic_bom": ["sch", "export", "bom"],
    "pcb_drc": ["pcb", "drc"],
    "pcb_gerbers": ["pcb", "export", "gerbers"],
    "pcb_drill": ["pcb", "export", "drill"],
    "pcb_position": ["pcb", "export", "pos"],
    "pcb_step": ["pcb", "export", "step"],
    "pcb_svg": ["pcb", "export", "svg"],
    "pcb_native_resave": ["pcb", "upgrade"],
}


def safe_text(value):
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    text = str(value or "")
    token = os.environ.get("KICAD_API_TOKEN", "")
    return text.replace(token, "<redacted>") if token else text


def run(argv, timeout, cwd=None):
    """No shell; every subprocess has a deadline. Capture actual exit status."""
    evidence = {"argv": [str(x) for x in argv]}
    try:
        result = subprocess.run(argv, capture_output=True, timeout=timeout,
                                cwd=cwd, env={**os.environ, "LC_ALL": "C"})
        evidence.update(status="executed", returncode=result.returncode,
                        stdout=safe_text(result.stdout)[:16000],
                        stderr=safe_text(result.stderr)[:6000])
    except subprocess.TimeoutExpired as exc:
        evidence.update(status="timeout", returncode=None,
                        stdout=safe_text(exc.stdout)[:16000],
                        stderr=safe_text(exc.stderr)[:6000])
    except OSError as exc:
        evidence.update(status="execution_failed", returncode=None,
                        error=safe_text(exc))
    return evidence


def successful(evidence):
    return evidence.get("status") == "executed" and evidence.get("returncode") == 0


def candidates(explicit=None):
    """Bounded known install roots only. Do not scan disks, services or ports."""
    if explicit:
        return [Path(explicit).expanduser().absolute()]
    paths = []
    found = shutil.which("kicad-cli")
    if found:
        paths.append(Path(found))
    system = platform.system()
    if system == "Darwin":
        for root in (Path("/Applications"), Path.home() / "Applications"):
            paths.extend((root / "KiCad/KiCad.app/Contents/MacOS/kicad-cli",
                          root / "KiCad.app/Contents/MacOS/kicad-cli"))
    elif system == "Windows":
        for env_name in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)", "LOCALAPPDATA"):
            root = os.environ.get(env_name)
            if not root:
                continue
            for folder in (Path(root) / "KiCad", Path(root) / "Programs/KiCad"):
                paths.extend((folder / "bin/kicad-cli.exe",))
                if folder.is_dir():
                    try:
                        children = list(folder.iterdir())
                    except OSError:
                        continue
                    versions = sorted(children, key=lambda p: tuple(
                        int(n) for n in re.findall(r"\d+", p.name)), reverse=True)
                    paths.extend(p / "bin/kicad-cli.exe" for p in versions[:32] if p.is_dir())
    else:
        paths.extend(Path(p) for p in ("/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli",
                                      "/opt/kicad/bin/kicad-cli", "/snap/bin/kicad-cli"))
    unique = []
    seen = set()
    for path in paths:
        key = os.path.normcase(str(path.absolute()))
        if key not in seen:
            unique.append(path.absolute())
            seen.add(key)
    return unique


def cli_probe(explicit, timeout):
    result = {"status": "not_found", "candidates": [], "selected": None,
              "capabilities": {}, "scope": "CLI availability and help only"}
    for path in candidates(explicit):
        candidate = {"path": str(path), "exists": path.is_file()}
        result["candidates"].append(candidate)
        if not path.is_file():
            continue
        evidence = run([str(path), "version"], timeout)
        candidate["version_probe"] = evidence
        version = re.search(r"(?m)^\s*(\d+)\.(\d+)\.(\d+)([^\r\n]*)", evidence.get("stdout", ""))
        if not successful(evidence) or not version:
            candidate["status"] = "not_verified_as_kicad_cli"
            continue
        result.update(status="available", selected=str(path),
                      version=version.group(0).strip(), major=int(version.group(1)))
        break
    if result["selected"] is None:
        if any(c["exists"] for c in result["candidates"]):
            result["status"] = "failed"
        return result
    for name, command in CAPABILITIES.items():
        evidence = run([result["selected"], *command, "--help"], timeout)
        text = evidence.get("stdout", "") + evidence.get("stderr", "")
        present = successful(evidence) and "Usage:" in text
        result["capabilities"][name] = {
            "status": "help_available" if present else "unsupported_or_probe_failed",
            "operation_executed": False, "evidence": evidence,
        }
    if any(c["status"] != "help_available" for c in result["capabilities"].values()):
        result["status"] = "partial"
    return result


def ipc_worker(socket_path, timeout_ms):
    """Executed in an isolated subprocess so even imports cannot hang the caller."""
    result = {"status": "not_verified", "read_only": True, "documents": [],
              "scope": "GetVersion and GetOpenDocuments(DOCTYPE_PCB) only"}
    try:
        from kipy import KiCad
        from kipy.proto.common.types import DocumentType
        from google.protobuf.json_format import MessageToDict
    except Exception as exc:
        result.update(status="dependency_unavailable", error=safe_text(exc),
                      next_step="Use an existing Python with compatible kicad-python; install only with authorization.")
        return result
    try:
        result["package_version"] = importlib.metadata.version("kicad-python")
    except importlib.metadata.PackageNotFoundError:
        result["package_version"] = "unknown"
    try:
        client = KiCad(socket_path=socket_path, timeout_ms=timeout_ms)
        version = client.get_version()
        result["server_version"] = {
            key: getattr(version, key, None) for key in ("major", "minor", "patch", "full_version")
        }
        result["api_build_version"] = str(client.get_api_version())
        docs = client.get_open_documents(DocumentType.DOCTYPE_PCB)
        result["documents"] = [MessageToDict(d, preserving_proto_field_name=True) for d in docs]
        result["status"] = "connected_with_document" if docs else "connected_no_board"
        result["identity_verified_for_editing"] = False
        result["note"] = "Compare the returned document/project identity with the intended working copy before any separate editing action."
    except Exception as exc:
        result.update(status="connection_failed", error=safe_text(exc),
                      next_step="Check running PCB Editor, API enablement, actual socket/pipe, selected Python and package compatibility.")
    return result


def ipc_probe(args):
    command = [sys.executable, str(Path(__file__).resolve()), "--_ipc-worker",
               "--ipc-timeout-ms", str(args.ipc_timeout_ms)]
    if args.socket:
        command.extend(["--socket", args.socket])
    evidence = run(command, max(5.0, 4 * args.ipc_timeout_ms / 1000 + 2))
    if not successful(evidence):
        return {"status": "worker_failed", "read_only": True, "evidence": evidence}
    try:
        result = json.loads(evidence["stdout"])
        result["worker_stderr"] = evidence.get("stderr", "")
        return result
    except (ValueError, TypeError):
        return {"status": "invalid_worker_output", "read_only": True, "evidence": evidence}


def sexpr(source):
    """Parse this script's tiny smoke fixture, never rewrite arbitrary projects."""
    tokens = re.findall(r'"(?:\\.|[^"\\])*"|[()]|[^\s()]+', source)
    stack, roots = [], []
    for token in tokens:
        if token == "(":
            node = []
            (stack[-1] if stack else roots).append(node)
            stack.append(node)
        elif token == ")":
            if not stack:
                raise ValueError("unbalanced smoke fixture")
            stack.pop()
        else:
            if not stack:
                raise ValueError("atom outside smoke fixture")
            stack[-1].append(json.loads(token) if token.startswith('"') else token)
    if stack or len(roots) != 1:
        raise ValueError("incomplete smoke fixture")
    return roots[0]


def smoke_objects(path, marker, text_uuid):
    tree = sexpr(path.read_text(encoding="utf-8"))
    if tree[0] != "kicad_pcb":
        raise ValueError("not a board")
    texts = [x for x in tree if isinstance(x, list) and x and x[0] == "gr_text"]
    rects = [x for x in tree if isinstance(x, list) and x and x[0] == "gr_rect"]
    if len(texts) != 1 or len(rects) != 1 or texts[0][1] != marker:
        raise ValueError("unexpected smoke object collection")
    attrs = {x[0]: x[1:] for x in texts[0][2:] if isinstance(x, list) and x}
    if attrs.get("layer") != ["F.SilkS"] or attrs.get("uuid") != [text_uuid]:
        raise ValueError("smoke marker layer/UUID changed")
    if [float(v) for v in attrs.get("at", [])[:2]] != [16.0, 15.0]:
        raise ValueError("smoke marker position changed")
    return {"text_count": len(texts), "rectangle_count": len(rects), "marker": marker,
            "text_uuid": text_uuid, "position_mm": [16, 15], "layer": "F.SilkS"}


def smoke(cli, timeout, parent):
    result = {"status": "failed", "scope": "isolated synthetic PCB CLI resave, independent reopen and SVG export",
              "gui_editing": "not_tested", "electrical_design_validation": "not_tested", "steps": []}
    folder = Path(tempfile.mkdtemp(prefix="kicad-connect-smoke-", dir=parent)).resolve()
    result["directory"] = str(folder)
    board = folder / "connect_smoke.kicad_pcb"
    marker = "KICAD_CONNECT_SMOKE_" + uuid.uuid4().hex[:12]
    text_uuid, rect_uuid = str(uuid.uuid4()), str(uuid.uuid4())
    source = f'''(kicad_pcb (version 20240108) (generator "kicad_connect_smoke")
      (general (thickness 1.6)) (paper "A4")
      (layers (0 "F.Cu" signal) (31 "B.Cu" signal)
        (36 "B.SilkS" user "b.silkscreen") (37 "F.SilkS" user "f.silkscreen")
        (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))
      (setup (pad_to_mask_clearance 0))
      (gr_rect (start 10 10) (end 60 30) (stroke (width 0.05) (type default))
        (fill none) (layer "Edge.Cuts") (uuid "{rect_uuid}"))
      (gr_text "{marker}" (at 16 15) (layer "F.SilkS") (uuid "{text_uuid}")
        (effects (font (size 1 1) (thickness 0.15))))
    )'''
    board.write_text(source, encoding="utf-8")
    result["generated_sha256"] = hashlib.sha256(board.read_bytes()).hexdigest()
    try:
        result["generated_objects"] = smoke_objects(board, marker, text_uuid)
        for attempt in ("native_resave", "independent_reopen_resave"):
            evidence = run([cli, "pcb", "upgrade", "--force", str(board)], timeout, folder)
            result["steps"].append({"name": attempt, "evidence": evidence})
            if not successful(evidence):
                raise RuntimeError(attempt + " failed")
            result["steps"][-1]["objects"] = smoke_objects(board, marker, text_uuid)
        svg = folder / "smoke.svg"
        evidence = run([cli, "pcb", "export", "svg", "--layers", "F.SilkS,Edge.Cuts",
                        "--mode-single", "--output", str(svg), str(board)], timeout, folder)
        result["steps"].append({"name": "independent_reopen_export", "evidence": evidence})
        if not successful(evidence) or not svg.is_file() or not svg.stat().st_size:
            raise RuntimeError("SVG export did not produce a non-empty artifact")
        root = ET.parse(svg).getroot()
        if root.tag.split("}")[-1] != "svg" or not any(
            e.tag.split("}")[-1] in {"path", "polyline", "polygon", "line", "rect", "text"}
            for e in root.iter()
        ):
            raise RuntimeError("SVG has no supported drawable objects")
        result.update(status="passed", native_objects=smoke_objects(board, marker, text_uuid),
                      visual_review="not_performed", final_sha256=hashlib.sha256(board.read_bytes()).hexdigest(),
                      svg_sha256=hashlib.sha256(svg.read_bytes()).hexdigest())
    except Exception as exc:
        result["error"] = safe_text(exc)
    result["note"] = "Fixture contains graphics only; success is not a circuit/ERC/DRC, GUI or real project editing pass. Retained under the reported unique directory."
    (folder / "smoke_result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return result


class Parser(argparse.ArgumentParser):
    def error(self, message):
        print(json.dumps({"status": "invalid_arguments", "error": message, "exit_code": 64}, ensure_ascii=False))
        raise SystemExit(64)


def main():
    parser = Parser(description=__doc__)
    parser.add_argument("--cli", help="Explicit kicad-cli executable file; no shell command strings")
    parser.add_argument("--timeout", type=float, default=10, help="Per CLI process deadline in seconds (0 < n <= 60)")
    parser.add_argument("--ipc", action="store_true", help="Optional read-only live IPC identity probe; requires existing kicad-python")
    parser.add_argument("--socket", help="Actual IPC socket/pipe URI from the chosen instance; requires --ipc")
    parser.add_argument("--ipc-timeout-ms", type=int, default=2000)
    parser.add_argument("--smoke", action="store_true", help="Create a NEW isolated synthetic PCB and test CLI resave/reopen/export")
    parser.add_argument("--smoke-parent", help="Existing directory for a new unique smoke subdirectory (default: OS temp)")
    parser.add_argument("--output", help="New .json report file; existing files are never overwritten")
    parser.add_argument("--_ipc-worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not math.isfinite(args.timeout) or not 0 < args.timeout <= 60:
        parser.error("--timeout must be finite and in (0, 60]")
    if not 1 <= args.ipc_timeout_ms <= 10000:
        parser.error("--ipc-timeout-ms must be in [1, 10000]")
    if args.socket and not (args.ipc or args._ipc_worker):
        parser.error("--socket requires --ipc")
    if args.smoke_parent and not args.smoke:
        parser.error("--smoke-parent requires --smoke")
    if args.smoke_parent and not Path(args.smoke_parent).is_dir():
        parser.error("--smoke-parent must be an existing directory")
    if args.output and Path(args.output).suffix.lower() != ".json":
        parser.error("--output must be a new .json file")
    if args._ipc_worker:
        print(json.dumps(ipc_worker(args.socket, args.ipc_timeout_ms), ensure_ascii=False))
        return 0
    report = {
        "schema_version": 1,
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "platform": {"system": platform.system(), "release": platform.release(),
                     "machine": platform.machine(), "python": sys.version.split()[0], "python_executable": sys.executable},
        "cli": cli_probe(args.cli, args.timeout),
        "ipc": {"status": "not_requested"}, "smoke": {"status": "not_requested"},
        "editing": {"schematic": "not_verified", "pcb_gui_or_ipc": "not_verified"},
        "production_ready": False,
    }
    code = 0
    if report["cli"]["status"] in {"not_found", "failed"}:
        code = 2
    elif report["cli"]["status"] == "partial":
        code = 3
    if args.ipc:
        report["ipc"] = ipc_probe(args)
        if report["ipc"]["status"] != "connected_with_document":
            code = code or 4
    if args.smoke:
        if report["cli"]["selected"] is None:
            report["smoke"] = {"status": "not_run", "reason": "No verified CLI"}
        elif any(report["cli"]["capabilities"][key]["status"] != "help_available"
                 for key in ("pcb_native_resave", "pcb_svg")):
            report["smoke"] = {"status": "not_run", "reason": "Required help probes did not succeed"}
            code = code or 5
        else:
            try:
                report["smoke"] = smoke(report["cli"]["selected"], args.timeout, args.smoke_parent)
            except Exception as exc:
                report["smoke"] = {"status": "failed", "error": safe_text(exc)}
            if report["smoke"]["status"] != "passed":
                code = code or 5
    report["status"] = "requested_probes_passed" if code == 0 else "requested_probes_incomplete"
    report["exit_code"] = code
    if args.output:
        try:
            with Path(args.output).open("x", encoding="utf-8") as handle:
                handle.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
        except OSError as exc:
            code = 6
            report.update(status="report_write_failed", exit_code=code, output_error=safe_text(exc))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return code


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"status": "probe_error", "error": safe_text(exc),
                          "exit_code": 70, "production_ready": False}, ensure_ascii=False))
        sys.exit(70)
