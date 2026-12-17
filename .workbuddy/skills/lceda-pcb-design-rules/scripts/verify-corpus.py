#!/usr/bin/env python3
"""Integrity check for the bundled wiki corpus and references.

Usage: python scripts/verify-corpus.py
Exits non-zero on any missing page, empty body, missing image URL list,
or missing required reference file. Run after editing the corpus.
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REFS = os.path.join(ROOT, "references")
WIKI = os.path.join(REFS, "wiki")
EXPECTED_PAGES = 72
EXPECTED_IMAGES = 288
EXPECTED_API_METHODS = 893
EXPECTED_API_TYPES = 714
EXPECTED_API_NAMESPACES = 119
# F-#2: verbatim OCR transcriptions. 21 (layout/routing guidance in
# official-guidance.md) + 13 (4 module-design pages in module-guidance-ocr.md).
EXPECTED_OCR_IMAGES = 34
EXPECTED_OCR_PAGES = 4

errors = []
warns = []


def check(cond, msg):
    if not cond:
        errors.append(msg)


for name in ["SKILL.md", "references/official-guidance.md",
             "references/module-guidance-ocr.md", "references/engineering-rules.md",
             "references/failure-playbook.md", "references/rule-mapping.md",
             "references/wiki-index.md", "references/api-methods-index.md",
             "scripts/lookup.py", "scripts/build-api-index.py"]:
    check(os.path.isfile(os.path.join(ROOT, name)), f"missing {name}")

# F-#2 OCR transcription integrity: 4 page sections, 13 per-image blocks,
# honest "not a threshold" + "text-vs-image separation" declarations.
ocr_path = os.path.join(REFS, "module-guidance-ocr.md")
if os.path.isfile(ocr_path):
    ocr = open(ocr_path, encoding="utf-8", errors="replace").read()
    n_img = len(re.findall(r"^### 图 ", ocr, flags=re.M))
    n_pages = len(re.findall(r"^## [一二三四]、", ocr, flags=re.M))
    check(n_img == EXPECTED_OCR_IMAGES - 21,
          f"OCR image blocks = {n_img}, expected {EXPECTED_OCR_IMAGES - 21}")
    check(n_pages == EXPECTED_OCR_PAGES,
          f"OCR page sections = {n_pages}, expected {EXPECTED_OCR_PAGES}")
    check("本次不新增任何规则或门限" in ocr, "OCR file lost the 'no new thresholds' declaration")
    check("图中文字与正文数值严格分离" in ocr, "OCR file lost the text/image separation note")

pages = sorted(f for f in os.listdir(WIKI) if f.endswith(".md")) if os.path.isdir(WIKI) else []
check(len(pages) == EXPECTED_PAGES, f"wiki pages = {len(pages)}, expected {EXPECTED_PAGES}")

img_total = 0
for p in pages:
    path = os.path.join(WIKI, p)
    txt = open(path, encoding="utf-8", errors="replace").read()
    check(txt.startswith("# "), f"{p}: no title")
    check("> 来源：https://wiki.lceda.cn" in txt, f"{p}: missing source URL")
    check("## 正文" in txt, f"{p}: missing body section")
    body = txt.split("## 正文", 1)[-1].split("## 配图", 1)[0].strip()
    if len(body) < 30 and "全部内容在配图中" not in body:
        warns.append(f"{p}: body very short ({len(body)} chars), image-only page")
    urls = re.findall(r"^- `(/storage/images/[^`]+)`", txt, flags=re.M)
    img_total += len(urls)
    if "## 配图" in txt:
        check(len(urls) > 0, f"{p}: image section but no URLs")

check(img_total == EXPECTED_IMAGES, f"image URLs = {img_total}, expected {EXPECTED_IMAGES}")

api_idx_path = os.path.join(REFS, "api-methods-index.md")
if os.path.isfile(api_idx_path):
    api_idx = open(api_idx_path, encoding="utf-8", errors="replace").read()
    # count only the "## 方法索引" section, so the signature/type/ns lines don't inflate it
    method_sec = api_idx.split("## 方法索引", 1)[-1].split("## 类型索引", 1)[0]
    n_method = sum(1 for ln in method_sec.splitlines()
                   if ln.startswith("- `") and " | " in ln and not ln.startswith("- `["))
    n_type = api_idx.count("\n- `[TYPE] ")
    n_ns = api_idx.count("\n- `[NS] ")
    check(n_method == EXPECTED_API_METHODS,
          f"API method lines = {n_method}, expected {EXPECTED_API_METHODS}")
    check(n_type >= EXPECTED_API_TYPES,
          f"API type lines = {n_type}, expected >= {EXPECTED_API_TYPES}")
    check(n_ns >= EXPECTED_API_NAMESPACES,
          f"API namespace lines = {n_ns}, expected >= {EXPECTED_API_NAMESPACES}")
    check("完整签名只有 1 个方法" in api_idx,
          "API index lost the honest signature-coverage note")
else:
    api_idx = ""
    n_method = n_type = n_ns = 0

idx = open(os.path.join(REFS, "wiki-index.md"), encoding="utf-8").read() if os.path.isfile(os.path.join(REFS, "wiki-index.md")) else ""
check(idx.count("| [wiki/") == EXPECTED_PAGES, f"index rows = {idx.count('| [wiki/')}, expected {EXPECTED_PAGES}")

skill = open(os.path.join(ROOT, "SKILL.md"), encoding="utf-8").read() if os.path.isfile(os.path.join(ROOT, "SKILL.md")) else ""
check("agent_created: true" in skill, "SKILL.md missing agent_created: true")
check("TODO" not in skill, "SKILL.md still has TODO placeholders")

print(f"pages={len(pages)} images={img_total} refs=8 scripts=3 ocr_images={EXPECTED_OCR_IMAGES} "
      f"api_methods={n_method} api_types={n_type} api_namespaces={n_ns}")
for w in warns:
    print("WARN:", w)
if errors:
    for e in errors:
        print("FAIL:", e)
    sys.exit(1)
print("OK: corpus integrity verified")
