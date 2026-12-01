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
$Psql = Join-Path $Root ".local\pgsql-dist\pgsql\bin\psql.exe"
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
if (-not (Test-Path $Psql)) {
    throw "Bundled psql was not found at $Psql"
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

$env:PGPASSWORD = [Uri]::UnescapeDataString($userInfo[1])
try {
    & $PgRestore -h 127.0.0.1 -p 5432 -U $userInfo[0] -d $uri.AbsolutePath.Trim('/') `
        --clean --if-exists --no-owner --no-privileges $databaseBackup
    if ($LASTEXITCODE -ne 0) {
        throw "pg_restore failed with exit code $LASTEXITCODE"
    }
    & $Psql -h 127.0.0.1 -p 5432 -U $userInfo[0] -d $uri.AbsolutePath.Trim('/') `
        -v ON_ERROR_STOP=1 `
        -c "UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL;"
    if ($LASTEXITCODE -ne 0) {
        throw "failed to revoke restored sessions"
    }
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

if ($mediaBackup -and -not $SkipMedia) {
    $mediaTarget = Join-Path $Backend "data\uploads"
    New-Item -ItemType Directory -Path $mediaTarget -Force | Out-Null
    Expand-Archive -LiteralPath $mediaBackup -DestinationPath $mediaTarget -Force
}

Write-Host "Restore completed. All restored login sessions were revoked."
Write-Host "Restart API and Worker before accepting traffic."
