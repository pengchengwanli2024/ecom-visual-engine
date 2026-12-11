<#
.SYNOPSIS
  EcomFlow Studio — Windows 只读环境与服务健康诊断脚本（同时支持 Docker Compose 与本机原生模式）
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\doctor-local.ps1 -Docker -Port 5173
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\doctor-local.ps1
#>
param(
    [switch]$Docker,
    [ValidateRange(1024, 65535)]
    [int]$Port = 5173,
    [ValidateRange(1024, 65535)]
    [int]$ApiPort = 8001,
    [switch]$RequireLocalGpu
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Backend = Join-Path $Root "backend"
$PgIsReady = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_isready.exe"
$RedisCli = Join-Path $Root ".local\redis\redis-cli.exe"
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
$Model = Join-Path $Root ".local\ComfyUI\models\checkpoints\v1-5-pruned-emaonly.safetensors"
$results = [System.Collections.Generic.List[object]]::new()

function Test-Port([int]$TargetPort) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        return $client.ConnectAsync("127.0.0.1", $TargetPort).Wait(1200) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Test-Http([string]$Url) {
    try {
        $response = Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 6
        return $response.StatusCode -ge 200 -and $response.StatusCode -lt 400
    } catch {
        return $false
    }
}

function Test-RedisResp {
    if (Test-Path -LiteralPath $RedisCli) {
        try {
            $pong = (& $RedisCli -h 127.0.0.1 -p 6379 ping 2>$null | Select-Object -Last 1)
            if ("$pong".Trim() -eq "PONG") { return $true }
        } catch {}
    }
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        if (-not ($client.ConnectAsync("127.0.0.1", 6379).Wait(1200) -and $client.Connected)) { return $false }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 1000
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

function Add-Result(
    [string]$Name,
    [bool]$Ok,
    [string]$Detail,
    [bool]$Critical = $true
) {
    $results.Add([pscustomobject]@{
        check = $Name
        status = if ($Ok) { "PASS" } elseif ($Critical) { "FAIL" } else { "WARN" }
        detail = $Detail
        critical = $Critical
    })
}

$ApiBaseUrl = if ($Docker) { "http://127.0.0.1:${Port}" } else { "http://127.0.0.1:${ApiPort}" }

if ($Docker) {
    $dockerOk = [bool](Get-Command docker -ErrorAction SilentlyContinue)
    Add-Result "Docker CLI" $dockerOk "docker"
    $dockerDaemonOk = $false
    $runningServices = @()
    if ($dockerOk) {
        try {
            & docker info *> $null
            $dockerDaemonOk = ($LASTEXITCODE -eq 0)
        } catch {
            $dockerDaemonOk = $false
        }
    }
    Add-Result "Docker daemon" $dockerDaemonOk "Docker Desktop / Engine"
    if ($dockerDaemonOk) {
        Push-Location $Root
        try {
            $psOutput = & docker compose -f docker-compose.yml -f docker-compose.local.yml ps --status running --services 2>$null
            if ($LASTEXITCODE -eq 0 -and $psOutput) {
                $runningServices = @($psOutput | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
            }
        } catch {
            $runningServices = @()
        } finally {
            Pop-Location
        }
    }
    foreach ($svc in @("postgres", "redis", "api", "arq_worker", "frontend")) {
        $svcOk = $runningServices -contains $svc
        Add-Result "Docker service: $svc" $svcOk ($(if ($svcOk) { "running" } else { "not running" }))
    }
} else {
    $pgOk = $false
    if (Test-Path -LiteralPath $PgIsReady) {
        & $PgIsReady -h 127.0.0.1 -p 5432 -U postgres 2>$null | Out-Null
        $pgOk = ($LASTEXITCODE -eq 0)
    } else {
        $sysPg = Get-Command pg_isready -ErrorAction SilentlyContinue
        if ($sysPg) {
            & $sysPg.Source -h 127.0.0.1 -p 5432 2>$null | Out-Null
            $pgOk = ($LASTEXITCODE -eq 0)
        } else {
            $pgOk = Test-Port 5432
        }
    }
    Add-Result "PostgreSQL" $pgOk "127.0.0.1:5432"
    Add-Result "Redis" (Test-RedisResp) "127.0.0.1:6379"
}

$apiHealth = Test-Http "${ApiBaseUrl}/api/health"
Add-Result "API health" $apiHealth "${ApiBaseUrl}/api/health"

$ready = $null
$readyOk = $false
try {
    $readyResponse = Invoke-WebRequest "${ApiBaseUrl}/api/ready" -UseBasicParsing -TimeoutSec 8
    $ready = $readyResponse.Content | ConvertFrom-Json
    $readyOk = ($ready.checks.database -eq $true) -and ($ready.checks.redis -eq $true)
} catch {
    $readyOk = $false
}
$readyDetail = if ($ready -and $ready.checks) {
    "database=$($ready.checks.database), redis=$($ready.checks.redis), object_storage=$($ready.checks.object_storage)"
} else {
    "unreachable (${ApiBaseUrl}/api/ready)"
}
Add-Result "API readiness" $readyOk $readyDetail
Add-Result "Object storage" ([bool]($ready -and $ready.checks -and $ready.checks.object_storage -eq $true)) "optional for local fallback" $false

$frontendOk = Test-Http "http://127.0.0.1:${Port}/"
Add-Result "Frontend" $frontendOk "http://127.0.0.1:${Port}"

if (-not $Docker) {
    $worker = Get-CimInstance Win32_Process |
        Where-Object {
            $_.CommandLine -match '-m\s+arq\s+app\.worker\.WorkerSettings'
        } |
        Select-Object -First 1
    Add-Result "ARQ worker" ([bool]$worker) "module: python -m arq"
}

$comfyOk = Test-Http "http://127.0.0.1:8188/system_stats"
Add-Result "ComfyUI (local GPU)" $comfyOk "http://127.0.0.1:8188" $RequireLocalGpu

$lmOk = Test-Http "http://127.0.0.1:1234/v1/models"
Add-Result "LM Studio (local LLM/VLM)" $lmOk "http://127.0.0.1:1234/v1/models" $RequireLocalGpu

if (-not $Docker) {
    $migrationOk = $false
    $migrationDetail = "Alembic unavailable"
    if (Test-Path -LiteralPath $Python) {
        $previousErrorAction = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        Push-Location $Backend
        try {
            $current = (& $Python -m alembic current 2>&1 | Out-String)
            $head = (& $Python -m alembic heads 2>&1 | Out-String)
        } finally {
            Pop-Location
            $ErrorActionPreference = $previousErrorAction
        }
        $currentMatches = [regex]::Matches($current, '20\d{6}_\d{4}')
        $headMatches = [regex]::Matches($head, '20\d{6}_\d{4}')
        $currentRevision = if ($currentMatches.Count -gt 0) {
            $currentMatches[$currentMatches.Count - 1].Value
        } else {
            ""
        }
        $headRevision = if ($headMatches.Count -gt 0) {
            $headMatches[$headMatches.Count - 1].Value
        } else {
            ""
        }
        $migrationOk = $currentRevision -eq $headRevision -and -not [string]::IsNullOrWhiteSpace($headRevision)
        $migrationDetail = "current=$currentRevision, head=$headRevision"
    }
    Add-Result "Alembic" $migrationOk $migrationDetail
}

$modelOk = (Test-Path -LiteralPath $Model) -and ((Get-Item -LiteralPath $Model).Length -gt 1GB)
$modelSize = if (Test-Path -LiteralPath $Model) {
    "{0:N2} GB" -f ((Get-Item -LiteralPath $Model).Length / 1GB)
} else {
    "missing (optional unless local SD1.5)"
}
Add-Result "Local SD1.5 checkpoint" $modelOk $modelSize $RequireLocalGpu

$results | Format-Table check, status, detail -AutoSize
$failures = @($results | Where-Object { $_.status -eq "FAIL" })
if ($failures.Count -gt 0) {
    Write-Error "$($failures.Count) critical local checks failed."
    exit 1
}
Write-Host "EcomFlow Studio checks passed." -ForegroundColor Green
