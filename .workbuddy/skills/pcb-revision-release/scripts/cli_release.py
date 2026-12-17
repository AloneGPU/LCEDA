"""Select the official LCEDA Pro desktop release for this host. No installation."""
import argparse
import hashlib
from html.parser import HTMLParser
from http.client import HTTPException
import json
import os
from pathlib import Path
import platform
import re
import struct
import subprocess
import sys
import tempfile
from urllib.parse import urljoin, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
import zipfile

PAGE = "https://lceda.cn/page/download"
FLOOR = (4, 1, 70)
PACK = re.compile(r"lceda-pro-(mac|linux|windows7|windows)-(x64|arm64|loong64|sw64)-(\d+(?:\.\d+){2,3})\.(zip|exe)")


def official(url):
    parts = urlsplit(url)
    host = parts.hostname or ""
    return (parts.scheme == "https" and not parts.username and not parts.password
            and parts.port in (None, 443) and (host == "lceda.cn" or host.endswith(".lceda.cn")))


class OfficialRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not official(newurl):
            raise ValueError("下载重定向超出已核对的官网范围，请使用官网按钮")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url):
    if not official(url):
        raise ValueError("需要官方 HTTPS 链接")
    return build_opener(OfficialRedirect()).open(Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=30)


def ver(s):
    if not re.fullmatch(r"\d+(?:\.\d+){0,3}", s):
        raise ValueError("版本号须为点分数字")
    return tuple(map(int, s.split(".")))


def release_version(label):
    match = re.fullmatch(r"[vV]?(\d+\.\d+\.\d+)(?:[.+-][0-9A-Za-z-]+)*", label)
    if not match:
        raise ValueError("需要三段发布版本号，可含客户端构建标识")
    return ver(match.group(1))


def native_host():
    system, cpu, release = platform.system(), platform.machine().lower(), platform.release()
    if system == "Darwin":
        release = platform.mac_ver()[0]
        arm = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.optional.arm64"], capture_output=True)
        if arm.stdout.strip() == b"1":
            cpu = "arm64"
        system = "mac"
    elif system == "Windows":
        import ctypes
        api = ctypes.windll.kernel32
        process, native = ctypes.c_ushort(), ctypes.c_ushort()
        probe = getattr(api, "IsWow64Process2", None)
        if probe and probe(api.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(native)):
            cpu = {0x8664:"x64", 0xaa64:"arm64"}.get(native.value, "unknown")
        else:
            cpu = os.environ.get("PROCESSOR_ARCHITEW6432", cpu).lower()
        win = sys.getwindowsversion()
        kernel = getattr(win, "platform_version", (win.major, win.minor, win.build))
        release = ".".join(map(str, kernel))
        system = "windows7" if kernel[:2] == (6, 1) else "windows"
    else:
        system = system.lower()
    aliases = {"amd64":"x64", "x86_64":"x64", "aarch64":"arm64", "loongarch64":"loong64"}
    return system, aliases.get(cpu, cpu), release


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.items = []
        self.href = None
        self.row = []
        self.column = 0
        self.label = ""

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row, self.column = [], 0
        elif tag == "td":
            self.column += 1
        elif tag == "a":
            self.href = dict(attrs).get("href", "")
            self.caption = []
            self.requirement = " ".join(self.row + [self.label]).strip()

    def handle_data(self, data):
        if self.href is not None:
            self.caption.append(data)
        elif data.strip():
            self.label = data.strip()
            if self.column == 1:
                self.row.append(self.label)

    def handle_endtag(self, tag):
        if tag == "a" and self.href is not None:
            name = "".join(self.caption).strip()
            if PACK.fullmatch(name):
                self.items.append((name, self.href, self.requirement))
            self.href = None
        if tag == "tr":
            self.column = 0


def collect(html, host, minimum):
    system, cpu, release = host
    dom = Links()
    dom.feed(html)
    result = dict(page=PAGE, platform=system, arch=cpu, os_version=release)
    candidates = {}
    for name, href, required in dom.items:
        os_id, arch, version, suffix = PACK.fullmatch(name).groups()
        expected = "exe" if os_id.startswith("windows") else "zip"
        if (os_id, arch, suffix) == (system, cpu, expected) and release_version(version) >= minimum:
            candidates.setdefault(name, set()).add((href, required))
    if len(candidates) != 1:
        return dict(result, status="manual_review", reason="当前页面未给出唯一满足版本与架构的推荐专业版安装包")
    name, entries = next(iter(candidates.items()))
    if len(entries) != 1:
        return dict(result, status="manual_review", reason="同一文件对应多个下载按钮，请核实")
    href, required = next(iter(entries))
    result.update(button=name, version=PACK.fullmatch(name).group(3), os_requirement=required)
    low = re.search(r"(\d+(?:\.\d+)*)(?:及)?以上", required)
    local = re.match(r"\d+(?:\.\d+){0,3}", release)
    if low and (not local or ver(local.group()) < ver(low.group(1))):
        return dict(result, status="manual_review", reason="系统不满足此包最低要求或无法确认")
    # Only the visible href may authorize a public download. data-url is button metadata.
    link = urljoin(PAGE, href)
    if not href or not official(link) or not urlsplit(link).path.endswith("/" + name):
        return dict(result, status="browser_download_required")
    return dict(result, status="direct_download_available", url=link)


def receive(result, directory, save):
    directory.mkdir(parents=True, exist_ok=True)
    dest = directory / result["button"]
    if dest.exists():
        raise FileExistsError(f"目标已存在：{dest}")
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        part = Path(staging) / "package.part"
        save(part)
        if dest.suffix == ".zip":
            with part.open("rb") as f:
                if f.read(4) != b"PK\x03\x04":
                    raise ValueError("缺少 ZIP 文件头")
            with zipfile.ZipFile(part) as z:
                if not any(not i.is_dir() for i in z.infolist()) or z.testzip() is not None:
                    raise ValueError("ZIP 无文件或 CRC 校验失败")
        else:
            with part.open("rb") as f:
                if f.read(2) != b"MZ":
                    raise ValueError("不是 Windows 安装程序")
                f.seek(60)
                offset = struct.unpack("<I", f.read(4))[0]
                f.seek(offset)
                if f.read(4) != b"PE\x00\x00":
                    raise ValueError("缺少 PE 签名")
        digest = hashlib.sha256()
        with part.open("rb") as f:
            for block in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(block)
        size = part.stat().st_size
        os.link(part, dest)  # atomic, never replace an existing package
        return dict(result, status="downloaded", path=str(dest.resolve()), bytes=size, sha256=digest.hexdigest())


def download(result, directory):
    def save(part):
        with fetch(result["url"]) as src, part.open("wb") as dst:
            if src.status != 200 or src.headers.get_content_type() in ("text/html", "application/json"):
                raise ValueError("服务器未返回完整安装包")
            for block in iter(lambda: src.read(1024 * 1024), b""):
                dst.write(block)
            declared = src.headers.get("Content-Length")
            if declared is not None and dst.tell() != int(declared):
                raise ValueError("下载长度不符")
    return receive(result, directory, save)


class BrowserHandoff(Exception):
    pass


def from_button(page, prior, host, minimum, directory):
    page.goto(PAGE, wait_until="domcontentloaded", timeout=30000)
    if not official(page.url):
        return dict(prior, reason="请在宿主浏览器处理官网登录或页面跳转")
    current = collect(page.content(), host, minimum)
    if "button" not in current:
        return dict(prior, reason="官网当前页面未显示相应安装包，请在宿主浏览器核实")
    if current["status"] == "manual_review":
        return current
    if current["status"] == "direct_download_available":
        return download(current, directory)
    button = page.get_by_role("link", name=current["button"], exact=True)
    if button.count() != 1 or not button.is_visible():
        return dict(current, reason="未找到唯一可见的官方下载按钮")

    def click_and_save(part):
        with page.expect_download(timeout=20000) as event:
            button.click(timeout=5000)
        item = event.value
        if not official(item.url) or item.suggested_filename != current["button"]:
            item.cancel()
            raise BrowserHandoff("官方按钮转到其他下载域或文件名不符，请由宿主浏览器核实")
        item.save_as(str(part))

    return receive(current, directory, click_and_save)


def browser_download(prior, host, minimum, directory):
    try:
        from playwright.sync_api import Error, sync_playwright
    except ImportError:
        return dict(prior, reason="当前 Python 没有 Playwright，请用宿主浏览器")
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(accept_downloads=True)
            try:
                return from_button(context.new_page(), prior, host, minimum, directory)
            finally:
                context.close()
                browser.close()
    except BrowserHandoff as error:
        return dict(prior, reason=str(error))
    except Error:
        return dict(prior, reason="无可用浏览器或官网未完成下载。请在宿主浏览器处理登录、确认或重试。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--page-file", type=Path, help="本次从官方下载页取得的 HTML 快照")
    parser.add_argument("--min-version", default="4.1.70", help="已安装版本或任务最低版本")
    parser.add_argument("--download-dir", type=Path, help="有公开直链时将包下载到此目录")
    parser.add_argument("--browser", action="store_true", help="有 Playwright 时使用独立浏览器点击官网按钮，须指定 --download-dir")
    args = parser.parse_args()
    if args.browser and not args.download_dir:
        parser.error("--browser 需要 --download-dir")
    try:
        host, minimum = native_host(), max(FLOOR, release_version(args.min_version))
        if args.page_file:
            result = collect(args.page_file.read_text(encoding="utf-8-sig"), host, minimum)
        else:
            try:
                with fetch(PAGE) as resp:
                    result = collect(resp.read(8 * 1024 * 1024).decode("utf-8"), host, minimum)
            except (OSError, HTTPException, ValueError) as e:
                result = dict(status="browser_download_required", page=PAGE, reason=str(e))
        if args.browser and result["status"] == "browser_download_required":
            result = browser_download(result, host, minimum, args.download_dir)
        elif result["status"] == "direct_download_available" and args.download_dir:
            result = download(result, args.download_dir)
    except (OSError, HTTPException, ValueError, zipfile.BadZipFile, struct.error) as e:
        result = dict(status="error", page=PAGE, reason=str(e))
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["status"] in ("direct_download_available", "downloaded") else 2


if __name__ == "__main__":
    sys.exit(main())
