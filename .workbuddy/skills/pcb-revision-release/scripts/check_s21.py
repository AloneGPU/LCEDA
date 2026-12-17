import argparse
import math
from pathlib import Path

import numpy as np
import skrf

parser = argparse.ArgumentParser(description="核对两端口网络已有采样点的正向插损")
parser.add_argument("file", type=Path)
parser.add_argument("frequency_hz", type=float)
parser.add_argument("limit_db", type=float)
parser.add_argument("--z0-ohm", type=float, required=True)
parser.add_argument("--renormalize", action="store_true")
parser.add_argument("--guard-db", type=float, default=0.0)
args = parser.parse_args()
values = (args.frequency_hz, args.limit_db, args.z0_ohm, args.guard_db)
if not all(math.isfinite(v) for v in values) or min(values) < 0:
    parser.error("频率、阻抗和 dB 参数须为有限非负数")
if args.frequency_hz == 0 or args.z0_ohm == 0:
    parser.error("频率和参考阻抗须为正数")
if args.file.suffix.lower() not in {".s2p", ".ts"}:
    parser.error("需要两端口 Touchstone 文本文件")

net = skrf.Network()
try:
    net.read_touchstone(args.file)
except Exception as error:
    parser.error(f"Touchstone 文本解析失败：{error}")
if net.nports != 2 or list(getattr(net, "port_modes", ())) != ["S", "S"]:
    parser.error("需要两个单端口，差分数据须另行确认端口并转混模")
points = np.flatnonzero(np.isclose(net.f, args.frequency_hz, rtol=1e-12, atol=1e-6))
if len(points) != 1:
    parser.error("目标频点须有唯一的原始样本")
point = net[int(points[0])]
source_z = point.z0[0].copy()
if (not np.isfinite(source_z).all() or (source_z.imag != 0).any()
        or (source_z.real <= 0).any()):
    parser.error("本示例限两个端口均为正实数参考阻抗")
eps = np.finfo(float).eps

def passive_at_point(matrix):
    if not np.isfinite(matrix).all():
        parser.error("该频点 S 矩阵包含非有限数")
    try:
        sigma_max = np.linalg.svd(matrix, compute_uv=False)[0]
    except np.linalg.LinAlgError as error:
        parser.error(f"该点无源性检查未收敛：{error}")
    if sigma_max > 1 + 64 * eps:
        parser.error("该点数据超出无源界限，请复核校准、去嵌和测量不确定度")

passive_at_point(point.s[0])
same_z = np.allclose(source_z.real, args.z0_ohm, rtol=64 * eps, atol=0)
print(f"端口 1/2 文件参考 {source_z[0].real:g}/{source_z[1].real:g} Ω，"
      f"目标 {args.z0_ohm:g} Ω")
if not same_z:
    if not args.renormalize:
        parser.error("参考阻抗不一致，确认端口与规格后才可显式重归一化")
    try:
        point.renormalize(args.z0_ohm)
    except (ValueError, ArithmeticError, np.linalg.LinAlgError) as error:
        parser.error(f"该点阻抗换算失败：{error}")
    passive_at_point(point.s[0])
    print("已按目标阻抗重归一化")
amplitude = abs(point.s[0, 1, 0])
if amplitude == 0:
    parser.error("该点 S21 为零，需核模型零点或仪器动态范围")
loss = -20 * math.log10(amplitude)
margin = args.limit_db - loss
guard = args.guard_db
roundoff = 64 * eps * max(1.0, abs(loss), args.limit_db, guard)
if abs(margin) <= roundoff:
    margin = 0.0
if margin >= guard - roundoff:
    status, code = "该点满足限值", 0
elif margin < -guard - roundoff:
    status, code = "该点超限", 1
else:
    status, code = "临界，按项目规则复核", 2
print(f"{point.f[0]:g} Hz，插损 {loss:.6g} dB，余量 {margin:+.6g} dB，"
      f"判定带 {guard:g} dB，{status}" + ("（名义比较）" if guard == 0 else ""))
raise SystemExit(code)
