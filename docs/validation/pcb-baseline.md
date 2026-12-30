# M0 可信基线与环境核验报告

日期：2026-12-24 · 工作目录：`E:\LCEDA-main\LCEDA-main` · 执行人：Antigravity（反重力）

## 1. 运行环境与进程状态

| 项目 | 实测值 |
|---|---|
| Node.js | `v22.23.2` |
| npm | `10.9.8` |
| Git 状态 | 非 Git 仓库（`fatal: not a git repository`）；改动前源码已全量备份至 `.cache/backups/20261224-pre-m1/` |
| 监听端口（3102–3105） | `3103` (PID 11988)、`3104` (PID 34548)、`3105` (PID 40200)；`3102` 未占用。未终止或新起服务实例 |
| `lceda-pro session list` | 探测时无活跃会话输出（只读离线快照回归，未触及客户端写入） |
| 矫正缓存归档 | 执行 `verify-51-correction.mjs` 前已归档原 `.cache/51-correction-verified.json` → `.cache/51-correction-verified.20261224-preM0.json` |

## 2. 关键输入与正式学习库摘要（SHA-256）

| 文件 | SHA-256 | 说明 |
|---|---|---|
| `.cache/51-verified.json` | `CD05E084734A6DDDF44457B370045A787D70089171A49E7CA1CF2BBE135DC7A6` | 51 实机只读快照（`2026-12-24T11:39:33.634Z`，63 器件 / 63 封装 / 523 线段 / 24 过孔） |
| `data/learned-patterns.json` | `E841FE2E533DE6EFF22D9D330299512EA2EDA73949823822466E103A3C0D363F` | 正式学习库 Rev.15，14 条记录（`2026-12-18T10:27:45.048Z`），只读未改动 |
| `package.json` | `FBBCB21EE7C9EB822CB9CFAC328A360AA998F804AEF7E17560E6917F4D187648` | 工程配置基线 |

### 改动前源文件备份清单（`.cache/backups/20261224-pre-m1/`）

- `src/lib/pcbRouter.ts`: `F71440735A37CC92823C7638E646AFFC126101676EC0DBF11C4919FF4013B3FA`
- `src/lib/livePcbRouting.ts`: `26A649A4F280A6044FC52F0537B6126891018A823947081179506860B1B4B2`
- `src/lib/usbPathReview.ts`: `B7875D76DCFCE5F7648A6623BA95F46C843628027EA86D5F196120891882B838`
- `src/lib/advancedPcbFeatures.ts`: `D6F6EBD6C4423522924A7B9BB491CD7C1A37BE67D201BA7CF2F6DDCBC004CE0A`
- `src/lib/boardCorrection.ts`: `FC5E4AD56854963DDB080C1591B4AF2834DD3471A20ECF96E0AC31ABC4307F33`
- `src/lib/correctionReview.ts`: `7B20F162A422989A7C35ACC3BAF4F0C4B0A6AFC247516B5EC5DA30CCD2AA0B45`
- `src/lib/edaAnalyzer.ts`: `F001CFF81491885809F249FE79E4F1ABE74A34C1BB08445171C0E1B6D489C93F`

## 3. 基线回归命令与结果

| 命令 | 退出码 | 耗时 | 关键输出 |
|---|---:|---:|---|
| `npm run lint` (`tsc --noEmit`) | `0` | `11,150 ms` | 0 类型错误 |
| `node --import tsx scripts/verify-51-live.mjs .cache/51-verified.json` | `0` | `1,425 ms` | U4→USB1 引脚 6/7 差 `6.552 mm`（10.935/17.487），8/5 差 `4.262 mm`（10.586/14.848）；剩余警告 `MFG-GATE-01`、`SI-DIFF-SKEW-01`；提示 22 条 |
| `node --import tsx scripts/verify-51-correction.mjs .cache/51-verified.json` | `0` | `8,618 ms` | 13 个候选 GND 过孔（最近邻 `1.616–1.868 mm`）；USB 试算新增 `存在 0.20mm 碎线段: 网络 UD+ (TOP)`，自动筛选拒绝采用 |
| `npm run build` (`vite build`) | `0` | `20,314 ms` | 1715 modules transformed，构建成功（已有 >500 kB chunk 提示） |

## 4. 本机可用真实对照板卡清单（供 M1/M2 独立验证）

1. **51 单片机最小系统_copy**：`.cache/51-verified.json`（63 封装、523 线段、24 过孔；USB 网名 `UD+`/`UD-`，晶振网名 `X1`/`X2`）
2. **智慧交通实采板**：`.cache/cap.json`（69 封装、1116 线段；USB 网名 `UD+`/`UD-`，晶振网名 `OSC_IN`/`OSC_OUT`/`OSC32_IN`/`OSC32_OUT`）
3. **STM32F103C8T6 真实设计板**：`data/designs/stm32f103c8t6-compact-8pin-58x45/project.json` 等（使用 `USB_DP`/`USB_DM`、`OSC_IN`/`OSC_OUT` 等不同命名体系）
