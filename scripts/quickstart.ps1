<#
.SYNOPSIS
  EcomFlow Studio — Windows 一键 Docker 启动脚本（零手工配置，自动迁移与初始化）
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1 -Lan -Port 5173
#>
param(
    [int]$Port = 5173,
    [switch]$Lan
)

$ErrorActionPreference = "Stop"
$Repo = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $Repo

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "未检测到 docker 命令。请先安装 Docker Desktop for Windows（使用 WSL2 / Linux 容器模式）。"
}

try {
    docker info *> $null
} catch {
    throw "Docker Desktop 未运行。请先启动 Docker Desktop 并确认已切换到 Linux 容器模式后重试。"
}

# 如根目录存在 .env，自动注入其中的 AI Key / ComfyUI 配置
$EnvFile = Join-Path $Repo ".env"
if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $pair = $line -split "=", 2
            $key = $pair[0].Trim()
            $val = $pair[1].Trim().Trim('"').Trim("'")
            if ($key -and -not [Environment]::GetEnvironmentVariable($key, "Process")) {
                [Environment]::SetEnvironmentVariable($key, $val, "Process")
            }
        }
    }
}

$BindHost = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }
$env:ECOMFLOW_LOCAL_PORT = "$Port"
$env:ECOMFLOW_BIND_HOST = $BindHost

Write-Host "[1/3] 构建并启动 EcomFlow Studio（监听 ${BindHost}:${Port}）..." -ForegroundColor Cyan
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build --wait --wait-timeout 180 frontend arq_worker
if ($LASTEXITCODE -ne 0) {
    Write-Warning "启动失败。若为镜像拉取超时，请在 Docker Desktop -> Settings -> Docker Engine 配置镜像源后重试。"
    Write-Warning "查看日志：docker compose -f docker-compose.yml -f docker-compose.local.yml logs --tail=80"
    exit $LASTEXITCODE
}

Write-Host "[2/3] 确认默认品牌与排版模板已初始化..." -ForegroundColor Cyan
docker compose -f docker-compose.yml -f docker-compose.local.yml exec -T api python -m scripts.seed_defaults --if-empty | Out-Null

Write-Host "[3/3] 探活检查..." -ForegroundColor Cyan
try {
    $ready = Invoke-RestMethod "http://127.0.0.1:${Port}/api/ready" -TimeoutSec 5
    Write-Host ("就绪状态：" + ($ready | ConvertTo-Json -Compress)) -ForegroundColor Green
} catch {
    Write-Warning "接口探活暂未返回 ready，请稍后刷新或执行 docker compose logs api 检查。"
}

Write-Host ""
Write-Host "==============================================" -ForegroundColor Green
Write-Host " EcomFlow Studio 已启动！" -ForegroundColor Green
Write-Host " 本机访问：http://127.0.0.1:${Port}"
if ($Lan) {
    $ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -ExpandProperty IPAddress -First 2
    foreach ($ip in $ips) {
        Write-Host " 局域网访问：http://${ip}:${Port}"
    }
    Write-Host " 注意：如其他设备/手机访问不通，请在 Windows 防火墙放行 TCP ${Port} 端口。"
}
Write-Host " 首次打开页面请设置管理员密码，并在「设置与管理 -> 引擎与模型」接入真实 AI Key 或 ComfyUI。"
Write-Host "==============================================" -ForegroundColor Green
