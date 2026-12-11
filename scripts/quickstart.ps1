<#
.SYNOPSIS
  EcomFlow Studio — Windows 一键 Docker 启动脚本（零手工配置，自动迁移与初始化，支持局域网访问）
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1 -Lan -Port 5173
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1 -Lan -SkipBuild
#>
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 5173,
    [switch]$Lan,
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$Repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Repo

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "未检测到 docker 命令。请先安装 Docker Desktop for Windows（使用 WSL2 / Linux 容器模式）。"
}

try {
    & docker compose version *> $null
    if ($LASTEXITCODE -ne 0) { throw "compose v2 missing" }
} catch {
    throw "未检测到 Docker Compose v2 插件。请升级 Docker Desktop for Windows 后重试。"
}

try {
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) { throw "daemon down" }
} catch {
    throw "Docker Desktop 未运行。请先启动 Docker Desktop 并确认已切换到 Linux 容器模式后重试。"
}

# 如根目录存在 .env，以 UTF-8 读取并注入其中的 AI Key / 本地 ComfyUI / LM Studio 配置（兼容 UTF-8 BOM）
$EnvFile = Join-Path $Repo ".env"
if (Test-Path -LiteralPath $EnvFile) {
    Get-Content -LiteralPath $EnvFile -Encoding UTF8 | ForEach-Object {
        $line = $_.TrimStart([char]0xFEFF).Trim()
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

$ComposeBase = @("compose", "-f", "docker-compose.yml", "-f", "docker-compose.local.yml")
& docker @ComposeBase config --quiet
if ($LASTEXITCODE -ne 0) {
    throw "Docker Compose 配置校验失败。请确认 Docker Desktop 版本 >= 4.24（支持 Compose v2.24+）。"
}

Write-Host "[1/3] 构建并启动 EcomFlow Studio（监听 ${BindHost}:${Port}）..." -ForegroundColor Cyan
$UpArgs = @($ComposeBase + @("up", "-d"))
if (-not $SkipBuild) {
    $UpArgs += "--build"
}
$UpArgs += @("--wait", "--wait-timeout", "240", "frontend", "arq_worker")
& docker @UpArgs
if ($LASTEXITCODE -ne 0) {
    Write-Warning "启动失败。若为镜像拉取超时，请在 Docker Desktop -> Settings -> Docker Engine 配置镜像源后重试。"
    Write-Warning "查看日志：docker compose -f docker-compose.yml -f docker-compose.local.yml logs --tail=80"
    exit $LASTEXITCODE
}

Write-Host "[2/3] 确认默认品牌套件与排版模板已初始化..." -ForegroundColor Cyan
& docker @ComposeBase exec -T api python -m scripts.seed_defaults --if-empty
if ($LASTEXITCODE -ne 0) {
    Write-Warning "默认数据初始化返回非零退出码，请执行 docker compose logs api 检查。"
}

Write-Host "[3/3] 探活检查（最多等待 30 秒）..." -ForegroundColor Cyan
$ready = $null
$deadline = (Get-Date).AddSeconds(30)
do {
    try {
        $candidate = Invoke-RestMethod "http://127.0.0.1:${Port}/api/ready" -TimeoutSec 5
        if ($candidate -and $candidate.ready -eq $true) {
            $ready = $candidate
            break
        }
    } catch {
        # 等待 Nginx 与 API 就绪
    }
    Start-Sleep -Seconds 1
} while ((Get-Date) -lt $deadline)

if ($ready) {
    Write-Host ("就绪状态：" + ($ready | ConvertTo-Json -Compress)) -ForegroundColor Green
} else {
    Write-Warning "接口探活暂未返回 ready，请执行：powershell -File .\scripts\doctor-local.ps1 -Docker -Port ${Port}"
}

Write-Host ""
Write-Host "==============================================" -ForegroundColor Green
Write-Host " EcomFlow Studio 已启动！" -ForegroundColor Green
Write-Host " 本机访问：http://127.0.0.1:${Port}"
if ($Lan) {
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike "127.*" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.InterfaceAlias -notlike "*vEthernet*" -and
            $_.InterfaceAlias -notlike "*WSL*"
        } |
        Select-Object -ExpandProperty IPAddress -Unique -First 3
    if (-not $ips) {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
            Select-Object -ExpandProperty IPAddress -Unique -First 2
    }
    foreach ($ip in $ips) {
        Write-Host " 局域网访问：http://${ip}:${Port}"
    }
    Write-Host " 若局域网设备访问不通，请以管理员权限放行防火墙端口："
    Write-Host "   New-NetFirewallRule -DisplayName 'EcomFlow Studio ${Port}' -Direction Inbound -Protocol TCP -LocalPort ${Port} -Action Allow"
}
Write-Host " 诊断命令：powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\doctor-local.ps1 -Docker -Port ${Port}"
Write-Host " 首次打开页面请设置管理员密码，并在「系统设置 -> 引擎模型」接入本地 ComfyUI/LM Studio 或云端 Key。"
Write-Host "==============================================" -ForegroundColor Green
