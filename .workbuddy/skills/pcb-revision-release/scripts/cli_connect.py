"""Find the domestic LCEDA Pro desktop CLI and query its local endpoint (Python 3)."""
import argparse
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

MINIMUM = (4, 1, 70)
BANNER = re.compile(r"^\s*(?:JLCEDA|LCEDA)[ -]+Pro\s+[vV]?(\d+\.\d+\.\d+(?:[.+-][\w.-]+)?)", re.I | re.M)


def bundle_binary(bundle):
    try:
        info = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
        name = info["CFBundleExecutable"]
        if info.get("CFBundleIdentifier", "").lower() == "cn.lceda.pro" or name.lower() == "lceda-pro":
            if name == Path(name).name:
                return bundle / "Contents/MacOS" / name
    except (OSError, KeyError, ValueError, plistlib.InvalidFileException):
        pass


def candidates(explicit):
    if explicit:
        path = Path(explicit).expanduser()
        yield bundle_binary(path) if path.suffix.lower() == ".app" else path
        return
    for directory in os.get_exec_path():
        binary = shutil.which("lceda-pro", path=directory) if directory else None
        if binary:
            yield Path(binary)
    if sys.platform == "darwin":
        for root in (Path("/Applications"), Path.home() / "Applications"):
            for bundle in sorted(root.glob("*.app")):
                yield bundle_binary(bundle)
    elif os.name == "nt":
        for var in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            if os.environ.get(var):
                base = Path(os.environ[var])
                for root in (base, base / "Programs"):
                    yield root / "lceda-pro/lceda-pro.exe"
    elif sys.platform.startswith("linux"):
        for path in ("/opt/lceda-pro/lceda-pro", "/opt/LCEDA-Pro/lceda-pro", "/usr/bin/lceda-pro"):
            yield Path(path)


def run(exe, *args):
    return subprocess.run([str(exe), *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=90 if args[0] in ("open", "invoke") else 12)


def probe(explicit=None):
    seen, matches, failures = set(), [], []
    for path in candidates(explicit):
        if path is None or not path.is_file():
            continue
        exe = path.absolute()
        identity = os.path.normcase(os.path.realpath(str(exe)))
        if identity in seen:
            continue
        seen.add(identity)
        try:
            reply = run(exe, "--help")
            help_text = reply.stdout + "\n" + reply.stderr
            banner = BANNER.search(help_text)
            if reply.returncode or not banner:
                failures.append({"path": str(exe), "reason": "no_domestic_cli_banner"})
                continue
            version = banner.group(1)
            release = tuple(map(int, re.match(r"(\d+)\.(\d+)\.(\d+)", version).groups()))
            has_commands = all(re.search(r"^\s*" + name + r"\b", help_text, re.M)
                               for name in ("doctor", "open", "session", "invoke", "doc"))
            matches.append((release, has_commands, version, exe))
        except (OSError, subprocess.TimeoutExpired) as error:
            failures.append({"path": str(exe), "reason": type(error).__name__})
    if not matches:
        return {"status": "probe_failed" if seen else "not_found", "attempts": failures}
    release, has_commands, version, exe = max(matches, key=lambda m: (m[0] >= MINIMUM and m[1], m[0], m[1]))
    result = {"executable": str(exe), "version": version}
    if release < MINIMUM or not has_commands:
        return dict(result, status="upgrade_required", reason="old_version" if release < MINIMUM else "commands_missing")
    try:
        reply = run(exe, "doctor")
        data = json.loads(reply.stdout.lstrip("\ufeff").strip())
        if reply.returncode or not isinstance(data, dict) or data.get("ok") is not True or not isinstance(data.get("value"), dict):
            return dict(result, status="doctor_error", reason="unsuccessful_response")
        value = data["value"]
        for field in ("connected", "versionMatch", "bridgeVersion", "endpoint"):
            result[field] = value.get(field)
        if value.get("connected") is False:
            status = "disconnected"
        elif value.get("connected") is True and value.get("versionMatch") is False:
            status = "version_mismatch"
        elif value.get("connected") is True and value.get("versionMatch") is True:
            status = "connected"
        else:
            status = "identity_unconfirmed"
        return dict(result, status=status)
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        return dict(result, status="doctor_error", reason=type(error).__name__)



class CliError(Exception):
    pass


def call(exe, *args):
    reply = run(exe, *args)
    data = json.loads(reply.stdout.lstrip("\ufeff").strip())
    if reply.returncode or not isinstance(data, dict) or data.get("ok") is not True:
        error = data.get("error") if isinstance(data, dict) else None
        code = error.get("code") if isinstance(error, dict) else "cli_error"
        raise CliError(str(code or "cli_error"))
    return data.get("value")


def sessions(exe):
    rows = call(exe, "session", "list")
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise CliError("invalid_session_list")
    return [row for row in rows if row.get("status") == "alive"]


def same_project(raw_path, target):
    if not isinstance(raw_path, str) or not Path(raw_path).is_absolute():
        return False
    try:
        return Path(raw_path).samefile(target)
    except OSError:
        return False


def connect_project(report, requested):
    if report["status"] not in ("connected", "disconnected"):
        return report
    target = Path(requested).expanduser().resolve()
    if target.is_dir() and target.suffix.lower() != ".eprj3":
        try:
            entries = [p for p in target.iterdir() if p.suffix.lower() == ".eprj3"]
        except OSError:
            return dict(report, status="project_entry_unconfirmed", path=str(target))
        if len(entries) != 1:
            return dict(report, status="project_entry_unconfirmed", path=str(target))
        target = entries[0].resolve()
    if not (target.is_file() or target.is_dir()):
        return dict(report, status="project_not_found", path=str(target))

    exe = report["executable"]
    sid, created, safe_to_close = None, False, False
    read_only = ("return {isClient:eda.sys_Environment.isClient(),"
                 "version:eda.sys_Environment.getEditorCurrentVersion(),probe:6*7};")
    result = dict(report, path=str(target))
    try:
        before = sessions(exe) if report["status"] == "connected" else []
        matches = [row for row in before if same_project(row.get("path"), target)]
        if len(matches) > 1:
            raise CliError("ambiguous_sessions")
        if matches:
            sid = matches[0].get("sessionId")
            opened = {}
        else:
            opened = call(exe, "open", "--path", str(target), "--headless", "true")
            if not isinstance(opened, dict):
                raise CliError("invalid_open_reply")
            sid = opened.get("sessionId")
            if not sid or any(row.get("sessionId") == sid for row in before):
                raise CliError("new_session_unconfirmed")
            created = True
        if not isinstance(sid, str) or not sid:
            raise CliError("invalid_session_id")
        result.update(sessionId=sid, created=created)
        for attempt in range(3):
            endpoint = call(exe, "doctor")
            if not isinstance(endpoint, dict) or endpoint.get("connected") is not False or attempt == 2:
                break
            time.sleep(0.5)
        if not isinstance(endpoint, dict) or endpoint.get("connected") is not True or endpoint.get("versionMatch") is not True:
            raise CliError("endpoint_unconfirmed")
        result.update({key: endpoint.get(key) for key in ("connected", "versionMatch", "bridgeVersion", "endpoint")})
        alive = sessions(exe)
        own_rows = [row for row in alive if row.get("sessionId") == sid]
        if len(own_rows) != 1:
            raise CliError("session_not_alive")
        row = own_rows[0]
        paths = [p for p in (opened.get("path"), row.get("path")) if p]
        if any(not same_project(p, target) for p in paths):
            raise CliError("project_path_mismatch")
        safe_to_close = created and row.get("origin") == "cli" and row.get("headless") is True
        if any(other.get("sessionId") != sid and same_project(other.get("path"), target) for other in alive):
            raise CliError("ambiguous_sessions")
        identity = call(exe, "invoke", "--session", sid, "--code", read_only)
        if not isinstance(identity, dict) or identity.get("isClient") is not True or identity.get("probe") != 42:
            raise CliError("probe_failed")
        pattern = r"[vV]?(\d+\.\d+\.\d+)(?:[.+-]([\w.-]+))?"
        runtime = re.fullmatch(pattern, str(identity.get("version", "")).strip())
        expected = re.fullmatch(pattern, report["version"])
        if not runtime or not expected or runtime[1] != expected[1]:
            raise CliError("runtime_version_mismatch")
        if runtime[2] and expected[2] and runtime[2].lower() != expected[2].lower():
            raise CliError("runtime_build_mismatch")
        if not paths:
            info = call(exe, "invoke", "--session", sid, "--code", "return await eda.dmt_Project.getCurrentProjectInfo();")
            info_paths = [info.get(k) for k in ("projectPath", "filePath", "path") if info.get(k)] if isinstance(info, dict) else []
            if not info_paths or not all(same_project(p, target) for p in info_paths):
                raise CliError("project_identity_unconfirmed")
        unknown_peers = [r.get("sessionId") for r in alive if r.get("sessionId") != sid and not r.get("path")]
        return dict(result, status="session_ready", runtimeVersion=identity["version"],
                    otherSessionsWithoutPath=unknown_peers)
    except (ValueError, OSError, subprocess.TimeoutExpired, CliError) as error:
        result.update(status="project_connection_failed", reason=str(error) if isinstance(error, CliError) else type(error).__name__)
        if created:
            result["cleanup"] = "ownership_or_endpoint_unconfirmed"
        if safe_to_close:
            try:
                call(exe, "session", "close", "--session", sid, "--destroy")
                result["cleanup"] = "still_alive" if any(r.get("sessionId") == sid for r in sessions(exe)) else "closed"
            except (ValueError, OSError, subprocess.TimeoutExpired, CliError):
                result["cleanup"] = "unconfirmed"
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", help="Path to the domestic desktop executable or macOS app bundle")
    parser.add_argument("--project", help="Connect to this existing local project and retain its session")
    args = parser.parse_args()
    report = probe(args.exe)
    if args.project:
        report = connect_project(report, args.project)
    print(json.dumps(report, ensure_ascii=True))
    sys.exit(0 if report["status"] in ("connected", "disconnected", "session_ready") else 1)
