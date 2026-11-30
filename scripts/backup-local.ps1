param(
    [string]$OutputDirectory = ""
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Backend = Join-Path $Root "backend"
$EnvPath = Join-Path $Root ".env"
$PgDump = Join-Path $Root ".local\pgsql-dist\pgsql\bin\pg_dump.exe"
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $Root ".local\backups"
}

if (-not (Test-Path $PgDump)) {
    throw "Bundled pg_dump was not found at $PgDump"
}
if (-not (Test-Path $EnvPath)) {
    throw "Missing .env. Copy .env.example before taking a backup."
}

$databaseLine = Get-Content $EnvPath | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
if (-not $databaseLine) {
    throw "DATABASE_URL is missing from .env"
}
$databaseUrl = ($databaseLine -replace '^DATABASE_URL=', '') -replace 'postgresql\+asyncpg', 'postgresql'
$uri = [Uri]$databaseUrl
$userInfo = $uri.UserInfo.Split(':', 2)
if ($userInfo.Count -ne 2) {
    throw "DATABASE_URL must include a user and password"
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$databaseBackup = Join-Path $OutputDirectory "ecomflow_database_$stamp.dump"
$mediaSource = Join-Path $Backend "data\uploads"
$mediaBackup = Join-Path $OutputDirectory "ecomflow_media_$stamp.zip"

$env:PGPASSWORD = [Uri]::UnescapeDataString($userInfo[1])
try {
    & $PgDump -h 127.0.0.1 -p 5432 -U $userInfo[0] -d $uri.AbsolutePath.Trim('/') -Fc -f $databaseBackup
    if ($LASTEXITCODE -ne 0) {
        throw "pg_dump failed with exit code $LASTEXITCODE"
    }
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

if (Test-Path $mediaSource) {
    Compress-Archive -Path (Join-Path $mediaSource "*") -DestinationPath $mediaBackup -Force
}

$manifest = [ordered]@{
    created_at = (Get-Date).ToUniversalTime().ToString("o")
    database = (Split-Path $databaseBackup -Leaf)
    media = if (Test-Path $mediaBackup) { Split-Path $mediaBackup -Leaf } else { $null }
    database_sha256 = (Get-FileHash -Algorithm SHA256 $databaseBackup).Hash
    media_sha256 = if (Test-Path $mediaBackup) { (Get-FileHash -Algorithm SHA256 $mediaBackup).Hash } else { $null }
}
$manifestPath = Join-Path $OutputDirectory "manifest_$stamp.json"
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

Write-Host "Backup completed: $OutputDirectory"
Write-Host "Database: $databaseBackup"
if (Test-Path $mediaBackup) {
    Write-Host "Media: $mediaBackup"
}
Write-Host "Manifest: $manifestPath"
