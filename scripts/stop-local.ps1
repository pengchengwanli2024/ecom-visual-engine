param(
    [switch]$IncludeComfyUI,
    [switch]$IncludeInfrastructure
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PgCtl = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_ctl.exe"
$PgData = Join-Path $Root ".local\pgdata"
$RedisCli = Join-Path $Root ".local\redis\redis-cli.exe"

function Stop-ProjectProcesses(
    [string]$Label,
    [string]$Pattern
) {
    $matches = Get-CimInstance Win32_Process |
        Where-Object {
            $_.CommandLine -and
            $_.CommandLine.IndexOf($Root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $_.CommandLine -match $Pattern
        }
    foreach ($process in $matches) {
        Write-Host "Stopping $Label PID $($process.ProcessId)"
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if (-not $matches) {
        Write-Host "$Label is not running"
    }
}

Stop-ProjectProcesses "API" "uvicorn\s+app\.main:app"
Stop-ProjectProcesses "ARQ worker" "-m\s+arq\s+app\.worker\.WorkerSettings"
Stop-ProjectProcesses "Vite" "vite(?:\.js)?"

if ($IncludeComfyUI) {
    Stop-ProjectProcesses "ComfyUI" "ComfyUI.*main\.py"
}

if ($IncludeInfrastructure) {
    if (Test-Path $PgCtl) {
        & $PgCtl status -D $PgData 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "Stopping PostgreSQL"
            & $PgCtl stop -D $PgData -m fast -w
        } else {
            Write-Host "PostgreSQL is not running"
        }
    }
    if (Test-Path $RedisCli) {
        $pong = (& $RedisCli -h 127.0.0.1 -p 6379 ping 2>$null | Select-Object -Last 1)
        if ("$pong".Trim() -eq "PONG") {
            Write-Host "Stopping Redis"
            & $RedisCli -h 127.0.0.1 -p 6379 shutdown
        } else {
            Write-Host "Redis is not running"
        }
    }
}

Write-Host "Local project processes stopped."
