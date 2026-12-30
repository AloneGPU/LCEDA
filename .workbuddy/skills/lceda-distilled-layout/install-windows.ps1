#Requires -Version 5.1
<#
.SYNOPSIS
  安装 lceda-distilled-layout Skill 到 Windows 本地目录（默认对接 AloneGPU/LCEDA WorkBuddy 或 Claude Code/Cursor），并检测 lceda-pro (>= 4.1.126) 与 Python 3。
#>
param(
  [string]$TargetRoot = ".\.workbuddy\skills"
)

$ErrorActionPreference = "Stop"
$SkillSource = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillDest = Join-Path $TargetRoot "lceda-distilled-layout"
Write-Host "提示：请在 AloneGPU/LCEDA 仓库根目录运行，或通过 -TargetRoot 指定 <LCEDA路径>\.workbuddy\skills" -ForegroundColor Yellow

Write-Host "== 1. 检查嘉立创EDA专业版 CLI (lceda-pro) ==" -ForegroundColor Cyan
$cli = Get-Command lceda-pro -ErrorAction SilentlyContinue
if (-not $cli) {
  $defaultExe = "C:\Program Files\lceda-pro\lceda-pro.exe"
  if (Test-Path $defaultExe) {
    $cliPath = $defaultExe
  } else {
    Write-Warning "未在 PATH 或默认目录找到 lceda-pro.exe，请先安装嘉立创EDA专业版 v4.1.126+。"
    $cliPath = $null
  }
} else {
  $cliPath = $cli.Source
}

if ($cliPath) {
  Write-Host "已找到 CLI: $cliPath" -ForegroundColor Green
  # 注意：PowerShell 需通过 Out-String 管道捕获 lceda-pro stdout
  & $cliPath doctor | Out-String | Write-Host
}

Write-Host "== 2. 检查 Python 3 环境 ==" -ForegroundColor Cyan
$py = Get-Command python -ErrorAction SilentlyContinue
if ($py) {
  & $py.Source --version
} else {
  Write-Warning "未检测到 python，请安装 Python 3.10+ 后使用 tools/*.py 与 distill/*.py 脚本。"
}

Write-Host "== 3. 复制 Skill 到 $SkillDest ==" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $TargetRoot | Out-Null
if (Test-Path $SkillDest) {
  Remove-Item -Recurse -Force $SkillDest
}
Copy-Item -Recurse -Force $SkillSource $SkillDest
Write-Host "安装完成！已写入：$SkillDest" -ForegroundColor Green
