# 本机启动：PostgreSQL、Redis、API(8001)、ARQ、Vite。已在跑的进程会跳过。
$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$PgCtl = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_ctl.exe"
$PgIsReady = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_isready.exe"
$PgData = Join-Path $Root ".local\pgdata"
$PgLog = Join-Path $Root ".local\pg.log"
$RedisDir = Join-Path $Root ".local\redis"
$RedisCli = Join-Path $RedisDir "redis-cli.exe"
$Backend = Join-Path $Root "backend"
$Frontend = Join-Path $Root "frontend"
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "未找到 $Python。全新 Windows 环境请直接运行 .\scripts\quickstart.ps1（Docker 一键启动），或先在 backend 目录创建虚拟环境：python -m venv .venv && .\.venv\Scripts\pip install -r requirements.lock"
}
if (-not (Test-Path (Join-Path $Frontend "node_modules"))) {
    Write-Host "Installing frontend dependencies..."
    & npm.cmd ci --prefix $Frontend
}
$ComfyRoot = Join-Path $Root ".local\ComfyUI"
$ComfyPython = Join-Path $ComfyRoot ".venv\Scripts\python.exe"
$LmStudioCli = Join-Path $env:USERPROFILE ".lmstudio\bin\lms.exe"
$BackendEnv = Join-Path $Backend ".env"
$VlmProvider = ""
$LocalQaEnabled = $false
if (Test-Path $BackendEnv) {
    $providerLine = Get-Content $BackendEnv |
        Where-Object { $_ -match "^VLM_PROVIDER=" } |
        Select-Object -First 1
    if ($providerLine) {
        $VlmProvider = ($providerLine -split "=", 2)[1].Trim().ToLowerInvariant()
    }
    $qaLine = Get-Content $BackendEnv |
        Where-Object { $_ -match "^LOCAL_VLM_QA_ENABLED=" } |
        Select-Object -First 1
    if ($qaLine) {
        $LocalQaEnabled = ($qaLine -split "=", 2)[1].Trim().ToLowerInvariant() -eq "true"
    }
}

function Test-Port([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $pending = $client.ConnectAsync("127.0.0.1", $Port)
        return $pending.Wait(800) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Wait-Port([int]$Port, [int]$TimeoutSeconds = 30) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        if (Test-Port $Port) { return $true }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    return $false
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
    if (Test-Path $PgIsReady) {
        & $PgIsReady -h 127.0.0.1 -p 5432 -U postgres 2>$null | Out-Null
        return $LASTEXITCODE -eq 0
    }
    return Test-Port 5432
}

function Test-Redis {
    if (-not (Test-Path $RedisCli)) { return $false }
    try {
        $pong = (& $RedisCli -h 127.0.0.1 -p 6379 ping 2>$null | Select-Object -Last 1)
        return "$pong".Trim() -eq "PONG"
    } catch {
        return $false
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
} elseif (Test-Path $PgCtl) {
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
    Write-Warning "Bundled PostgreSQL runtime was not found. Set DATABASE_URL to an existing database."
}

if (Test-Redis) {
    Write-Host "Redis already running"
} elseif (Test-Port 6379) {
    throw "Port 6379 is occupied, but Redis PING failed. Stop the stale process and retry."
} elseif (Test-Path (Join-Path $RedisDir "redis-server.exe")) {
    Start-Process -FilePath (Join-Path $RedisDir "redis-server.exe") -ArgumentList "redis.windows.conf" -WorkingDirectory $RedisDir -WindowStyle Hidden
    if (Wait-Check { Test-Redis }) {
        Write-Host "Redis started"
    } else {
        throw "Redis did not answer PING on port 6379."
    }
} else {
    throw "未检测到运行中的 Redis（6379 端口）且未找到 .local\redis\redis-server.exe。请先启动本机 Redis，或直接改用 Docker 一键脚本：.\scripts\quickstart.ps1"
}

if (Test-Comfy) {
    Write-Host "ComfyUI already healthy on 8188"
} elseif (Test-Port 8188) {
    throw "Port 8188 is occupied, but ComfyUI /system_stats is not responding successfully."
} elseif (Test-Path $ComfyPython) {
    Start-Process -FilePath $ComfyPython `
        -ArgumentList @("main.py", "--listen", "127.0.0.1", "--port", "8188") `
        -WorkingDirectory $ComfyRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $Root ".local\comfyui.log") `
        -RedirectStandardError (Join-Path $Root ".local\comfyui.err.log")
    if (Wait-Check { Test-Comfy } 120) {
        Write-Host "ComfyUI started on 8188"
    } else {
        throw "ComfyUI did not become healthy on port 8188. Check .local\comfyui.err.log."
    }
} else {
    Write-Warning "ComfyUI runtime was not found at $ComfyRoot. Image and video rendering will be unavailable."
}

if ($VlmProvider -eq "local" -or $LocalQaEnabled) {
    if (Test-Http "http://127.0.0.1:1234/v1/models") {
        Write-Host "LM Studio local VLM server already healthy on 1234"
    } elseif (Test-Path $LmStudioCli) {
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

if (Test-Http "http://127.0.0.1:8001/api/health") {
    Write-Host "API already healthy on 8001"
} elseif (Test-Port 8001) {
    throw "Port 8001 is occupied, but /api/health is not responding successfully."
} else {
    Start-Process -FilePath $Python -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8001" -WorkingDirectory $Backend -WindowStyle Hidden
    if (Wait-Check { Test-Http "http://127.0.0.1:8001/api/health" } 45) {
        Write-Host "API started on 8001"
    } else {
        throw "API did not become healthy on port 8001."
    }
}

$worker = Get-CimInstance Win32_Process |
    Where-Object {
        $_.CommandLine -match '-m\s+arq\s+app\.worker\.WorkerSettings'
    } |
    Select-Object -First 1
if (-not $worker) {
    Start-Process -FilePath $Python `
        -ArgumentList "-m", "arq", "app.worker.WorkerSettings" `
        -WorkingDirectory $Backend `
        -WindowStyle Hidden
    Write-Host "ARQ worker started"
} else {
    Write-Host "ARQ worker already running"
}

if (Test-Http "http://127.0.0.1:5173/") {
    Write-Host "Vite already responding on 5173"
} elseif (Test-Port 5173) {
    throw "Port 5173 is occupied, but the Vite page is not responding."
} else {
    Start-Process -FilePath "npm.cmd" -ArgumentList "run", "dev" -WorkingDirectory $Frontend -WindowStyle Hidden
    if (Wait-Check { Test-Http "http://127.0.0.1:5173/" } 45) {
        Write-Host "Vite started"
    } else {
        throw "Vite did not return a page on port 5173."
    }
}

Write-Host "Open http://127.0.0.1:5173/"
