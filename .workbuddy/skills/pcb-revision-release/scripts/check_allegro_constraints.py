import argparse
import csv
import json
import sys
from decimal import Decimal, InvalidOperation

def load_table(path, expected):
    header = ["key", "limit_ps"] if expected else ["key", "limit_ps", "mode", "waiver"]
    rows = {}
    with open(path, encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != header:
            raise ValueError(f"{path} 列名或列序错误，应为 {','.join(header)}")
        for row in reader:
            location = f"{path} 第 {reader.line_num} 行"
            if len(row) != len(header):
                raise ValueError(f"{location} 列数错误")
            fields = [value.strip() for value in row]
            if any(not value or "\r" in value or "\n" in value for value in fields):
                raise ValueError(f"{location} 有空字段或换行")
            key, raw_limit = fields[:2]
            if key in rows:
                raise ValueError(f"{location} 对象键重复：{key}")
            try:
                limit = Decimal(raw_limit)
            except InvalidOperation:
                raise ValueError(f"{location} 限值不是十进制数") from None
            if not limit.is_finite() or limit < 0:
                raise ValueError(f"{location} 限值须为有限、非负的 ps 数值")
            if expected:
                rows[key] = limit
            else:
                mode, waiver = fields[2:]
                if mode not in {"enabled", "disabled", "unknown"}:
                    raise ValueError(f"{location} 检查状态应为 enabled、disabled 或 unknown")
                rows[key] = (limit, mode, waiver)
    if not rows:
        raise ValueError(f"{path} 无数据行，请核查导出范围")
    return rows

def compare(expected, observed):
    results = {}
    for key in sorted(expected.keys() | observed.keys()):
        if key not in expected:
            results[key] = ["意外成员"]
        elif key not in observed:
            results[key] = ["预期约束缺失"]
        else:
            limit, mode, waiver = observed[key]
            issues = []
            if limit != expected[key]:
                issues.append(f"有效限值不符，要求 {expected[key]} ps，实际 {limit} ps")
            if mode == "disabled":
                issues.append("检查禁用")
            elif mode == "unknown":
                issues.append("检查模式未知")
            if waiver == "unknown":
                issues.append("例外状态未知")
            elif waiver != "none":
                issues.append("有例外待核 " + waiver)
            results[key] = issues or ["覆盖匹配"]
    return results

def self_test():
    expected = {pair: 10 for pair in ("TX0", "TX1", "TX2", "TX3", "TX4")}
    actual = {"TX0": (10, "enabled", "none"), "TX2": (10, "disabled", "none"),
              "TX3": (10, "enabled", "W7"), "TX4": (16, "enabled", "none"),
              "AUX": (10, "enabled", "none")}
    result = compare(expected, actual)
    assert result == {
        "TX0": ["覆盖匹配"], "TX1": ["预期约束缺失"], "TX2": ["检查禁用"],
        "TX3": ["有例外待核 W7"], "TX4": ["有效限值不符，要求 10 ps，实际 16 ps"],
        "AUX": ["意外成员"]}
    baseline = {key: (limit, "enabled", "none") for key, limit in expected.items()}
    assert all(row == ["覆盖匹配"] for row in compare(expected, baseline).values())
    assert compare({"P": 10}, {"P": (10, "unknown", "unknown")})["P"] == [
        "检查模式未知", "例外状态未知"]
    assert compare({"P": 10}, {"P": (16, "disabled", "W8")})["P"] == [
        "有效限值不符，要求 10 ps，实际 16 ps", "检查禁用", "有例外待核 W8"]
    return result

def main():
    parser = argparse.ArgumentParser(description="对账对内偏斜约束覆盖（单位 ps）")
    parser.add_argument("expected", nargs="?", help="归一化预期 CSV")
    parser.add_argument("actual", nargs="?", help="归一化有效约束 CSV")
    args = parser.parse_args()
    if args.expected is None:
        result = self_test()
        print("合成样例自测通过，以下是故意植入的差异：", file=sys.stderr)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if args.actual is None:
        parser.error("需要同时提供 expected.csv 和 actual.csv")
    try:
        result = compare(load_table(args.expected, True), load_table(args.actual, False))
    except (OSError, UnicodeError, ValueError, csv.Error) as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(any(issues != ["覆盖匹配"] for issues in result.values()))

if __name__ == "__main__":
    raise SystemExit(main())
