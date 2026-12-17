MISSING = object()
def three_way(base, upstream, local):
    if upstream == local:
        return "一致", local
    if local == base:
        return "采用模块修改", upstream
    if upstream == base:
        return "保留实例修改", local
    return "冲突待决", MISSING

base = {"Rf_ohm": 10000, "Riso_ohm": 33, "cal": "standard"}
upstream = {"Rf_ohm": 12000, "Riso_ohm": 47, "cal": "standard"}
channels = {
    "CH1": dict(base), "CH2": dict(base),
    "CH3": dict(base, Rf_ohm=12000),
    "CH4": dict(base, Rf_ohm=20000, cal="wide"),
}
for channel, local in channels.items():
    decisions = {key: three_way(base.get(key, MISSING),
                                upstream.get(key, MISSING),
                                local.get(key, MISSING))
                 for key in base.keys() | upstream.keys() | local.keys()}
    assert decisions["Riso_ohm"] == ("采用模块修改", 47)
    if channel == "CH4":
        assert decisions["Rf_ohm"] == ("冲突待决", MISSING)
        assert decisions["cal"] == ("保留实例修改", "wide")
    elif channel == "CH3":
        assert decisions["Rf_ohm"] == ("一致", 12000)
    else:
        assert decisions["Rf_ohm"] == ("采用模块修改", 12000)
    print(channel, {key: value[0] for key, value in sorted(decisions.items())})
assert three_way(33, MISSING, 47)[0] == "冲突待决"  # 上游删除，本地已改
assert three_way(MISSING, 47, MISSING) == ("采用模块修改", 47)
assert three_way(33, MISSING, 33) == ("采用模块修改", MISSING)
