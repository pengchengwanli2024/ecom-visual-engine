param(
    [Parameter(Mandatory = $true)]
    [string]$BackupDirectory,
    [switch]$Apply,
    [string]$DatabaseUrl = "",
    [switch]$SkipMedia
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Backend = Join-Path $Root "backend"
$EnvPath = Join-Path $Root ".env"
$PgRestore = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_restore.exe"
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
$BackupDirectory = (Resolve-Path $BackupDirectory).Path
$Manifest = Get-ChildItem -LiteralPath $BackupDirectory -Filter "manifest_*.json" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1

if (-not $Manifest) {
    throw "No backup manifest was found in $BackupDirectory"
}
$record = Get-Content -LiteralPath $Manifest.FullName -Raw | ConvertFrom-Json
$databaseBackup = Join-Path $BackupDirectory $record.database
if (-not (Test-Path $databaseBackup)) {
    throw "Database backup is missing: $databaseBackup"
}
$actualHash = (Get-FileHash -Algorithm SHA256 $databaseBackup).Hash
if ($actualHash -ne $record.database_sha256) {
    throw "Database backup checksum does not match the manifest"
}

$mediaBackup = if ($record.media) { Join-Path $BackupDirectory $record.media } else { $null }
if ($mediaBackup -and -not (Test-Path $mediaBackup)) {
    throw "Media backup is missing: $mediaBackup"
}
if ($mediaBackup) {
    $mediaHash = (Get-FileHash -Algorithm SHA256 $mediaBackup).Hash
    if ($mediaHash -ne $record.media_sha256) {
        throw "Media backup checksum does not match the manifest"
    }
}

Write-Host "Validated backup: $($Manifest.FullName)"
Write-Host "Database restore target: $(Split-Path $databaseBackup -Leaf)"
if (-not $Apply) {
    Write-Host "Dry run only. Re-run with -Apply after stopping API and Worker."
    exit 0
}

if (-not (Test-Path $PgRestore)) {
    throw "Bundled pg_restore was not found at $PgRestore"
}
if (-not (Test-Path $Python)) {
    throw "Backend Python was not found at $Python"
}
if ($DatabaseUrl) {
    $databaseUrl = $DatabaseUrl
} else {
    $databaseLine = Get-Content $EnvPath | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
    if (-not $databaseLine) {
        throw "DATABASE_URL is missing from .env"
    }
    $databaseUrl = $databaseLine -replace '^DATABASE_URL=', ''
}
$databaseUrl = $databaseUrl -replace 'postgresql\+asyncpg', 'postgresql'
$uri = [Uri]$databaseUrl
$userInfo = $uri.UserInfo.Split(':', 2)
$databaseName = [Uri]::UnescapeDataString($uri.AbsolutePath.Trim('/'))
$port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
if ($uri.Scheme -ne "postgresql" -or $uri.Host -notin @("127.0.0.1", "localhost") -or
    -not $databaseName -or $userInfo.Length -ne 2) {
    throw "Provide a local PostgreSQL URL with a database name, username and password."
}

$previousPassword = $env:PGPASSWORD
$previousDatabase = $env:DATABASE_URL
$env:PGPASSWORD = [Uri]::UnescapeDataString($userInfo[1])
$env:DATABASE_URL = $databaseUrl -replace '^postgresql:', 'postgresql+asyncpg:'
Push-Location $Backend
try {
    & $PgRestore -h $uri.Host -p $port -U ([Uri]::UnescapeDataString($userInfo[0])) -d $databaseName `
        --clean --if-exists --exit-on-error --single-transaction --no-owner --no-privileges $databaseBackup
    if ($LASTEXITCODE -ne 0) {
        throw "pg_restore failed with exit code $LASTEXITCODE"
    }
    & $Python -m alembic upgrade head
    if ($LASTEXITCODE -ne 0) {
        throw "Restored database migration failed. Keep API and Worker stopped."
    }
    & $Python -m scripts.prepare_restored_database
    if ($LASTEXITCODE -ne 0) {
        throw "Restored database preparation failed. Keep API and Worker stopped."
    }
} finally {
    Pop-Location
    $env:PGPASSWORD = $previousPassword
    $env:DATABASE_URL = $previousDatabase
}

if ($mediaBackup -and -not $SkipMedia) {
    $mediaTarget = Join-Path $Backend "data\uploads"
    New-Item -ItemType Directory -Path $mediaTarget -Force | Out-Null
    Expand-Archive -LiteralPath $mediaBackup -DestinationPath $mediaTarget -Force
}

Write-Host "Restore completed. Review the paused workflow, listing, render receipt, and digest counts before accepting traffic."
Write-Host "Start with WORKFLOW_HTTP_WRITES_ENABLED=false, LISTING_WRITES_ENABLED=false, and INTEL_DIGEST_DELIVERY_ENABLED=false while reconciling external records."
