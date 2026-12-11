<#
.SYNOPSIS
  EcomFlow Studio — Windows 本机原生启动脚本（PostgreSQL、Redis、API、ARQ、Vite；已在跑的进程会跳过）
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1 -Lan -Port 5173
#>
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 5173,
    [ValidateRange(1024, 65535)]
    [int]$ApiPort = 8001,
    [switch]$Lan
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PgCtl = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_ctl.exe"
$PgIsReady = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_isready.exe"
$PgData = Join-Path $Root ".local\pgdata"
$PgLog = Join-Path $Root ".local\pg.log"
$RedisDir = Join-Path $Root ".local\redis"
$RedisCli = Join-Path $RedisDir "redis-cli.exe"
$Backend = Join-Path $Root "backend"
$Frontend = Join-Path $Root "frontend"
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $Python)) {
    throw "未找到 $Python。全新 Windows 环境推荐使用 Docker 一键启动：.\scripts\quickstart.ps1 -Lan；如需原生运行，请先在 backend 目录创建虚拟环境：python -m venv .venv; .\.venv\Scripts\pip install -r requirements.lock"
}
if (-not (Test-Path -LiteralPath (Join-Path $Frontend "node_modules"))) {
    Write-Host "Installing frontend dependencies..."
    & npm.cmd ci --prefix $Frontend
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
}
$ComfyRoot = Join-Path $Root ".local\ComfyUI"
$ComfyPython = Join-Path $ComfyRoot ".venv\Scripts\python.exe"
$LmStudioCli = Join-Path $env:USERPROFILE ".lmstudio\bin\lms.exe"
$LogDir = Join-Path $Root ".local\logs"
if (-not (Test-Path -LiteralPath $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}
$BackendEnv = Join-Path $Backend ".env"
$RootEnv = Join-Path $Root ".env"
$ActiveEnvFile = if (Test-Path -LiteralPath $BackendEnv) {
    $BackendEnv
} elseif (Test-Path -LiteralPath $RootEnv) {
    $RootEnv
} else {
    ""
}
$VlmProvider = ""
$LocalQaEnabled = $false
if ($ActiveEnvFile) {
    $envLines = Get-Content -LiteralPath $ActiveEnvFile -Encoding UTF8
    foreach ($rawLine in $envLines) {
        $line = $rawLine.TrimStart([char]0xFEFF).Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $pair = $line -split "=", 2
            $key = $pair[0].Trim()
            $val = $pair[1].Trim().Trim('"').Trim("'")
            if ($key -and -not [Environment]::GetEnvironmentVariable($key, "Process")) {
                [Environment]::SetEnvironmentVariable($key, $val, "Process")
            }
            if ($key -eq "VLM_PROVIDER") { $VlmProvider = $val.ToLowerInvariant() }
            if ($key -eq "LOCAL_VLM_QA_ENABLED") { $LocalQaEnabled = ($val.ToLowerInvariant() -eq "true") }
        }
    }
}

function Test-Port([int]$TargetPort) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $pending = $client.ConnectAsync("127.0.0.1", $TargetPort)
        return $pending.Wait(800) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Wait-Check([scriptblock]$Check, [int]$TimeoutSeconds = 30) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        if (& $Check) { return $true }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Test-Postgres {
    if (Test-Path -LiteralPath $PgIsReady) {
        & $PgIsReady -h 127.0.0.1 -p 5432 -U postgres 2>$null | Out-Null
        return $LASTEXITCODE -eq 0
    }
    $sysPgIsReady = Get-Command pg_isready -ErrorAction SilentlyContinue
    if ($sysPgIsReady) {
        & $sysPgIsReady.Source -h 127.0.0.1 -p 5432 2>$null | Out-Null
        return $LASTEXITCODE -eq 0
    }
    return Test-Port 5432
}

function Test-Redis {
    if (Test-Path -LiteralPath $RedisCli) {
        try {
            $pong = (& $RedisCli -h 127.0.0.1 -p 6379 ping 2>$null | Select-Object -Last 1)
            if ("$pong".Trim() -eq "PONG") { return $true }
        } catch {
            # fall through to raw RESP PING
        }
    }
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        if (-not ($client.ConnectAsync("127.0.0.1", 6379).Wait(800) -and $client.Connected)) {
            return $false
        }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 1000
        $stream.WriteTimeout = 1000
        $payload = [System.Text.Encoding]::ASCII.GetBytes("*1`r`n`$4`r`nPING`r`n")
        $stream.Write($payload, 0, $payload.Length)
        $buf = New-Object byte[] 64
        $read = $stream.Read($buf, 0, $buf.Length)
        if ($read -le 0) { return $false }
        $reply = [System.Text.Encoding]::ASCII.GetString($buf, 0, $read)
        return $reply.StartsWith("+PONG") -or $reply.StartsWith("-NOAUTH")
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Test-Http([string]$Url) {
    try {
        $response = Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 3
        return $response.StatusCode -ge 200 -and $response.StatusCode -lt 400
    } catch {
        return $false
    }
}

function Test-Comfy {
    return Test-Http "http://127.0.0.1:8188/system_stats"
}

if (Test-Postgres) {
    Write-Host "PostgreSQL already running"
} elseif (Test-Path -LiteralPath $PgCtl) {
    if (Test-Port 5432) {
        throw "Port 5432 is occupied, but PostgreSQL readiness check failed."
    }
    try {
        & $PgCtl start -D $PgData -l $PgLog -w
    } catch {
        Write-Warning "PostgreSQL start command failed: $($_.Exception.Message)"
    }
    if (Wait-Check { Test-Postgres }) {
        Write-Host "PostgreSQL started"
    } else {
        throw "PostgreSQL did not start on port 5432. Check $PgLog"
    }
} else {
    Write-Warning "Bundled PostgreSQL runtime was not found. Ensure PostgreSQL is running or DATABASE_URL points to an existing database."
}

if (Test-Redis) {
    Write-Host "Redis already running"
} elseif (Test-Port 6379) {
    throw "Port 6379 is occupied, but Redis PING failed. Stop the stale process and retry."
} elseif (Test-Path -LiteralPath (Join-Path $RedisDir "redis-server.exe")) {
    Start-Process -FilePath (Join-Path $RedisDir "redis-server.exe") -ArgumentList "redis.windows.conf" -WorkingDirectory $RedisDir -WindowStyle Hidden
    if (Wait-Check { Test-Redis }) {
        Write-Host "Redis started"
    } else {
        throw "Redis did not answer PING on port 6379."
    }
} else {
    throw "未检测到运行中的 Redis（6379 端口）且未找到 .local\redis\redis-server.exe。请先启动本机 Redis/Memurai，或直接改用 Docker 一键脚本：.\scripts\quickstart.ps1 -Lan"
}

if (Test-Comfy) {
    Write-Host "ComfyUI already healthy on 8188"
} elseif (Test-Port 8188) {
    Write-Warning "Port 8188 is occupied, but ComfyUI /system_stats did not respond cleanly."
} elseif (Test-Path -LiteralPath $ComfyPython) {
    Start-Process -FilePath $ComfyPython `
        -ArgumentList @("main.py", "--listen", "127.0.0.1", "--port", "8188") `
        -WorkingDirectory $ComfyRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $Root ".local\comfyui.log") `
        -RedirectStandardError (Join-Path $Root ".local\comfyui.err.log")
    if (Wait-Check { Test-Comfy } 120) {
        Write-Host "ComfyUI started on 8188"
    } else {
        Write-Warning "ComfyUI did not become healthy on port 8188. Check .local\comfyui.err.log."
    }
} else {
    Write-Warning "ComfyUI runtime was not found at $ComfyRoot. Local ComfyUI rendering will be unavailable until started."
}

if ($VlmProvider -eq "local" -or $LocalQaEnabled) {
    if (Test-Http "http://127.0.0.1:1234/v1/models") {
        Write-Host "LM Studio local VLM server already healthy on 1234"
    } elseif (Test-Path -LiteralPath $LmStudioCli) {
        & $LmStudioCli server start --port 1234 --bind 127.0.0.1 | Out-Null
        if (Wait-Check { Test-Http "http://127.0.0.1:1234/v1/models" } 45) {
            Write-Host "LM Studio local VLM server started on 1234"
        } else {
            Write-Warning "LM Studio started but the local VLM API did not become ready."
        }
    } else {
        Write-Warning "Local VLM or local QA is enabled, but LM Studio CLI was not found."
    }
}

# 自动执行 Alembic 迁移与默认品牌/排版模板初始化
Push-Location $Backend
try {
    & $Python -m alembic upgrade head
    if ($LASTEXITCODE -ne 0) { throw "Alembic migration failed" }
    & $Python -m scripts.seed_defaults --if-empty
} finally {
    Pop-Location
}

if (Test-Http "http://127.0.0.1:${ApiPort}/api/health") {
    Write-Host "API already healthy on ${ApiPort}"
} elseif (Test-Port $ApiPort) {
    throw "Port ${ApiPort} is occupied, but /api/health is not responding successfully."
} else {
    $ApiOutLog = Join-Path $LogDir "api.out.log"
    $ApiErrLog = Join-Path $LogDir "api.err.log"
    Start-Process -FilePath $Python `
        -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "$ApiPort", "--no-proxy-headers" `
        -WorkingDirectory $Backend `
        -WindowStyle Hidden `
        -RedirectStandardOutput $ApiOutLog `
        -RedirectStandardError $ApiErrLog
    if (Wait-Check { Test-Http "http://127.0.0.1:${ApiPort}/api/health" } 45) {
        Write-Host "API started on ${ApiPort}"
    } else {
        throw "API did not become healthy on port ${ApiPort}. Check $ApiErrLog"
    }
}

$worker = Get-CimInstance Win32_Process |
    Where-Object {
        $_.CommandLine -match '-m\s+arq\s+app\.worker\.WorkerSettings'
    } |
    Select-Object -First 1
if (-not $worker) {
    $WorkerOutLog = Join-Path $LogDir "worker.out.log"
    $WorkerErrLog = Join-Path $LogDir "worker.err.log"
    Start-Process -FilePath $Python `
        -ArgumentList "-m", "arq", "app.worker.WorkerSettings" `
        -WorkingDirectory $Backend `
        -WindowStyle Hidden `
        -RedirectStandardOutput $WorkerOutLog `
        -RedirectStandardError $WorkerErrLog
    Write-Host "ARQ worker started (logs: $WorkerErrLog)"
} else {
    Write-Host "ARQ worker already running"
}

$ViteHost = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }
if (Test-Http "http://127.0.0.1:${Port}/") {
    Write-Host "Vite already responding on ${Port}"
} elseif (Test-Port $Port) {
    throw "Port ${Port} is occupied, but the Vite page is not responding."
} else {
    $env:VITE_HOST = $ViteHost
    $env:VITE_PORT = "$Port"
    $env:VITE_API_TARGET = "http://127.0.0.1:${ApiPort}"
    $ViteOutLog = Join-Path $LogDir "vite.out.log"
    $ViteErrLog = Join-Path $LogDir "vite.err.log"
    Start-Process -FilePath "npm.cmd" `
        -ArgumentList "run", "dev" `
        -WorkingDirectory $Frontend `
        -WindowStyle Hidden `
        -RedirectStandardOutput $ViteOutLog `
        -RedirectStandardError $ViteErrLog
    if (Wait-Check { Test-Http "http://127.0.0.1:${Port}/" } 45) {
        Write-Host "Vite started on ${ViteHost}:${Port}"
    } else {
        throw "Vite did not return a page on port ${Port}. Check $ViteErrLog"
    }
}

Write-Host "Open http://127.0.0.1:${Port}/"
Write-Host "Logs: $LogDir"
if ($Lan) {
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike "127.*" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.InterfaceAlias -notlike "*vEthernet*" -and
            $_.InterfaceAlias -notlike "*WSL*"
        } |
        Select-Object -ExpandProperty IPAddress -Unique -First 3
    foreach ($ip in $ips) {
        Write-Host "LAN URL: http://${ip}:${Port}/"
    }
    Write-Host "若局域网设备访问不通，请以管理员权限放行防火墙端口："
    Write-Host "  New-NetFirewallRule -DisplayName 'EcomFlow Studio ${Port}' -Direction Inbound -Protocol TCP -LocalPort ${Port} -Action Allow"
}
