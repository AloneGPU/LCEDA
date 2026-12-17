import argparse
import copy
import json
from pathlib import Path

METHODS = {"laser_blind", "mechanical_buried", "plated_through"}
STYLES = {"single", "stacked", "staggered"}
STATES = {"confirmed", "pending", "disabled"}
FIELDS = ("method", "entry", "target", "style")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def named(row, key):
    value = row[key]
    require(isinstance(value, str) and value.strip() == value and value, key + " 缺少有效名称")
    return value


def flag(row, key):
    value = row[key]
    require(type(value) is bool, key + " 应为布尔值")
    return value


def names(row, key):
    values = row[key]
    require(isinstance(values, list) and values, key + " 应为非空列表")
    require(all(isinstance(x, str) and x and x.strip() == x for x in values), key + " 名称无效")
    require(len(set(values)) == len(values), key + " 有重复值")
    return values


def records(row, key, allow_empty=False):
    values = row[key]
    require(isinstance(values, list) and (values or allow_empty), key + " 清单缺失或为空")
    require(all(isinstance(x, dict) for x in values), key + " 应包含对象")
    return values


def state(row):
    value = named(row, "status")
    require(value in STATES, "不认识的确认状态：" + value)
    return value


def span(row, layers):
    method, entry, target, style = (named(row, k) for k in FIELDS)
    require(method in METHODS and style in STYLES, "孔型或组合超出本工具范围")
    require(entry in layers and target in layers and entry != target, "端层不属于该记录的铜层或两端相同")
    require(method == "laser_blind" or style == "single", "机械孔记录只支持 single，需核孔分类")
    return method, entry, target, style


def check(design, fab):
    for key in ("board_id", "board_rev", "plant", "stack_rev"):
        require(named(design, key) == named(fab, key), key + " 不匹配，请取得同版资料")
    named(design, "source")
    named(fab, "source")
    d_layers, f_layers = names(design, "layers"), names(fab, "layers")
    fab_state = state(fab)
    if fab_state == "disabled":
        return ["所选工厂已明确停用本叠层或批准单"], []
    require(fab_state == "confirmed", "没有可用于比较的已确认板厂叠层")
    differences, unknown = [], []
    if not flag(design, "complete"):
        unknown.append("设计侧孔结构覆盖范围尚未核全")
    if d_layers != f_layers:
        differences.append("设计铜层顺序与板厂确认顺序不符")
    stages = {}
    for stage in records(fab, "stages"):
        sid = named(stage, "id")
        layers, faces = names(stage, "copper"), names(stage, "entry_faces")
        require(sid not in stages, "工序标识重复：" + sid)
        require(layers[0] in f_layers, sid + " 子板起始层未列入最终叠层")
        first = f_layers.index(layers[0])
        require(f_layers[first:first + len(layers)] == layers,
                sid + " 子板层序非最终叠层的连续切片，需核缺层或专用工艺")
        require(len(layers) >= 2 and set(faces) <= {layers[0], layers[-1]},
                sid + " 钻入面不属于平面子板外表层，需核专用工艺")
        allowed = {}
        for rule in records(stage, "rules", True):
            key = span(rule, layers)
            require(key[1] in faces and key not in allowed, sid + " 孔组合重复或钻入面自相矛盾")
            if key[0] == "plated_through":
                require(layers == f_layers and {key[1], key[2]} == {f_layers[0], f_layers[-1]},
                        sid + " 成板通孔批准项未贯穿最终板厚，请核孔分类或工艺")
            if key[0] == "mechanical_buried":
                require({key[1], key[2]} == {layers[0], layers[-1]} and
                        f_layers[0] not in layers and f_layers[-1] not in layers,
                        sid + " 机械埋孔须贯穿内部子板，最终两端均须在板内")
            allowed[key] = state(rule), named(rule, "evidence")
        stages[sid] = (state(stage), flag(stage, "complete"), layers, faces, allowed)
    seen = set()
    for op in records(design, "operations"):
        oid, sid = named(op, "id"), named(op, "stage")
        require(oid not in seen, "设计操作标识重复：" + oid)
        seen.add(oid)
        key = span(op, d_layers)
        label = f"{oid} [{sid} {key[0]} {key[1]}→{key[2]} {key[3]}]"
        if key[0] == "plated_through" and {key[1], key[2]} != {d_layers[0], d_layers[-1]}:
            differences.append(label + " 成板通孔设计端点未贯穿最终板厚")
            continue
        if key[0] == "mechanical_buried" and {key[1], key[2]} & {d_layers[0], d_layers[-1]}:
            differences.append(label + " 声明为机械埋孔但端点含成板外层")
            continue
        if sid not in stages or stages[sid][0] == "pending":
            unknown.append(label + " 工序资料待确认")
            continue
        status, complete, layers, faces, allowed = stages[sid]
        if status == "disabled":
            differences.append(label + " 工序已停用")
        elif key[1] not in faces or key[2] not in layers:
            differences.append(label + " 当前工序钻入面或终止层不可达")
        elif key not in allowed:
            (differences if complete else unknown).append(label + " 允许表未列该组合")
        else:
            approval, evidence = allowed[key]
            if approval == "pending":
                unknown.append(label + " 组合待确认，" + evidence)
            elif approval == "disabled":
                differences.append(label + " 组合已停用，" + evidence)
    return differences, unknown


def fixture():
    layers = ["L" + str(i) for i in range(1, 13)]
    # 独立给出的设计快照和合成板厂允许表。生产资料须分别取得。
    design = dict(board_id="DEMO/FPGA-A", board_rev="R1", plant="DEMO-SITE-A",
                  stack_rev="S1", source="demo-layout",
                  complete=True, layers=layers.copy(), operations=[])
    items = [
        ("BH", "CORE", "mechanical_buried", "L3", "L10", "single"),
        ("UV-A", "BUILD1", "laser_blind", "L2", "L3", "staggered"),
        ("UV-B", "BUILD2", "laser_blind", "L1", "L2", "staggered"),
        ("PTH", "FINAL", "plated_through", "L1", "L12", "single"),
    ]
    for values in items:
        design["operations"].append(dict(zip(("id", "stage") + FIELDS, values)))
    fab = dict(board_id="DEMO/FPGA-A", board_rev="R1", plant="DEMO-SITE-A",
               stack_rev="S1", source="DEMO-FAB-1", status="confirmed", layers=layers.copy(), stages=[])
    approvals = [
        ("CORE", layers[2:10], "mechanical_buried", "L3", "L10", "single"),
        ("BUILD1", layers[1:11], "laser_blind", "L2", "L3", "staggered"),
        ("BUILD2", layers, "laser_blind", "L1", "L2", "staggered"),
        ("FINAL", layers, "plated_through", "L1", "L12", "single"),
    ]
    for sid, copper, method, entry, target, style in approvals:
        rule = dict(method=method, entry=entry, target=target, style=style,
                    status="confirmed", evidence="DEMO-FAB-1/" + sid)
        fab["stages"].append(dict(id=sid, status="confirmed", copper=copper,
                                  entry_faces=[copper[0], copper[-1]], complete=True, rules=[rule]))
    return {"design": design, "fab": fab}


def self_test():
    data = fixture()
    require(check(data["design"], data["fab"]) == ([], []), "基线失败")
    cases = [("stage", "CORE", 1), ("style", "stacked", 1), ("stage", "UNKNOWN", 2)]
    for field, value, expected in cases:
        design = copy.deepcopy(data["design"])
        design["operations"][2][field] = value
        bad, unknown = check(design, data["fab"])
        require((1 if bad else 2 if unknown else 0) == expected, "合成故障未检出：" + value)
    for field in ("board_id", "plant"):
        wrong = dict(data["fab"], **{field: "OTHER"})
        try:
            check(data["design"], wrong)
        except ValueError as error:
            require(field in str(error), "身份不匹配未定位")
        else:
            raise ValueError("错误基线被接受：" + field)
    wrong = copy.deepcopy(data["design"])
    wrong["operations"][-1]["target"] = "L7"
    require(check(wrong, data["fab"])[0], "未检出不贯穿的成板通孔")
    wrong = copy.deepcopy(data["fab"])
    wrong["stages"][0]["entry_faces"].append("L4")
    try:
        check(data["design"], wrong)
    except ValueError as error:
        require("外表层" in str(error), "异常钻入面未定位")
    else:
        raise ValueError("子板埋层被当作可钻外表层")
    wrong = copy.deepcopy(data["fab"])
    wrong["stages"][0]["copper"].remove("L6")
    try:
        check(data["design"], wrong)
    except ValueError as error:
        require("连续切片" in str(error), "缺失中间铜层未定位")
    else:
        raise ValueError("内部子板缺层仍被接受")
    for field, value, reason in (("method", "mechanical_buried", "机械埋孔"),
                                 ("style", "stacked", "机械孔记录")):
        wrong = copy.deepcopy(data)
        wrong["fab"]["stages"][-1]["rules"][0][field] = value
        wrong["design"]["operations"][-1][field] = value
        try:
            check(wrong["design"], wrong["fab"])
        except ValueError as error:
            require(reason in str(error), "孔分类问题未定位")
        else:
            raise ValueError("两份表相同的错误孔分类被接受")
    return "合成基线、板号/工厂、工序可达、连续子叠层、通孔/埋孔分类及组合均符合预期"


def load(path):
    def unique(pairs):
        obj = {}
        for k, value in pairs:
            require(k not in obj, "重复 JSON 字段：" + k)
            obj[k] = value
        return obj
    return json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=unique)


def main():
    p = argparse.ArgumentParser(description="按同板版确认表核对 HDI 层序及孔操作")
    p.add_argument("design", nargs="?")
    p.add_argument("--fab")
    p.add_argument("--self-test", action="store_true")
    args = p.parse_args()
    if args.self_test:
        print(self_test())
        if not args.design and not args.fab:
            return 0
    if not args.design:
        p.error("需要设计文件或合成夹具")
    try:
        data = load(args.design)
        design, fab = (data, load(args.fab)) if args.fab else (data["design"], data["fab"])
        bad, unknown = check(design, fab)
    except (OSError, ValueError, KeyError, TypeError) as error:
        p.error("无法核对输入：" + str(error))
    print(json.dumps({"不符": bad, "待核": unknown, "记录内匹配": not (bad or unknown)},
                     ensure_ascii=False, indent=2))
    return 1 if bad else 2 if unknown else 0


if __name__ == "__main__":
    raise SystemExit(main())
