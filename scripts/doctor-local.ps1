$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Backend = Join-Path $Root "backend"
$PgIsReady = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_isready.exe"
$RedisCli = Join-Path $Root ".local\redis\redis-cli.exe"
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
$Model = Join-Path $Root ".local\ComfyUI\models\checkpoints\v1-5-pruned-emaonly.safetensors"
$results = [System.Collections.Generic.List[object]]::new()

function Test-Port([int]$Port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        return $client.ConnectAsync("127.0.0.1", $Port).Wait(1200) -and $client.Connected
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

& $PgIsReady -h 127.0.0.1 -p 5432 -U postgres 2>$null | Out-Null
Add-Result "PostgreSQL" ($LASTEXITCODE -eq 0) "127.0.0.1:5432"

$redisPong = if (Test-Path $RedisCli) {
    (& $RedisCli -h 127.0.0.1 -p 6379 ping 2>$null | Select-Object -Last 1)
} else {
    ""
}
Add-Result "Redis" ("$redisPong".Trim() -eq "PONG") "127.0.0.1:6379"

$apiHealth = Test-Http "http://127.0.0.1:8001/api/health"
Add-Result "API health" $apiHealth "http://127.0.0.1:8001/api/health"

$ready = $null
$readyOk = $false
try {
    $readyResponse = Invoke-WebRequest "http://127.0.0.1:8001/api/ready" -UseBasicParsing -TimeoutSec 8
    $ready = $readyResponse.Content | ConvertFrom-Json
    $readyOk = ($ready.checks.database -eq $true) -and ($ready.checks.redis -eq $true)
} catch {
    $readyOk = $false
}
Add-Result "API readiness" $readyOk "database=$($ready.checks.database), redis=$($ready.checks.redis), object_storage=$($ready.checks.object_storage)"
Add-Result "Object storage" ($ready.checks.object_storage -eq $true) "optional for local fallback" $false

$frontendOk = Test-Http "http://127.0.0.1:5173/"
Add-Result "Frontend" $frontendOk "http://127.0.0.1:5173"

$worker = Get-CimInstance Win32_Process |
    Where-Object {
        $_.CommandLine -match '-m\s+arq\s+app\.worker\.WorkerSettings'
    } |
    Select-Object -First 1
$workerOk = [bool]$worker
Add-Result "ARQ worker" $workerOk "module: python -m arq"

$comfyOk = Test-Http "http://127.0.0.1:8188/system_stats"
Add-Result "ComfyUI" $comfyOk "http://127.0.0.1:8188"

$lmOk = Test-Http "http://127.0.0.1:1234/v1/models"
Add-Result "LM Studio" $lmOk "http://127.0.0.1:1234/v1/models"

$migrationOk = $false
$migrationDetail = "Alembic unavailable"
if (Test-Path $Python) {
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

$modelOk = (Test-Path $Model) -and ((Get-Item $Model).Length -gt 1GB)
$modelSize = if (Test-Path $Model) {
    "{0:N2} GB" -f ((Get-Item $Model).Length / 1GB)
} else {
    "missing"
}
Add-Result "Image model" $modelOk $modelSize

$results | Format-Table check, status, detail -AutoSize
$failures = @($results | Where-Object { $_.status -eq "FAIL" })
if ($failures.Count -gt 0) {
    Write-Error "$($failures.Count) critical local checks failed."
    exit 1
}
Write-Host "Local system is ready for use."
