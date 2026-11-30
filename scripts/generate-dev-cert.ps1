param(
    [string]$OutputDirectory = ""
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $Root ".local\certs"
}
$OpenSslCandidates = @(
    "C:\Program Files\Git\usr\bin\openssl.exe",
    "C:\Program Files\OpenSSL-Win64\bin\openssl.exe"
)
$OpenSsl = $OpenSslCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $OpenSsl) {
    throw "OpenSSL was not found. Install OpenSSL or use Git for Windows."
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$Cert = Join-Path $OutputDirectory "dev.crt"
$Key = Join-Path $OutputDirectory "dev.key"

& $OpenSsl req -x509 -nodes -newkey rsa:2048 -sha256 -days 30 `
    -keyout $Key -out $Cert `
    -subj "/CN=localhost" `
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" `
    -addext "keyUsage=digitalSignature,keyEncipherment" `
    -addext "extendedKeyUsage=serverAuth"
if ($LASTEXITCODE -ne 0) {
    throw "OpenSSL failed with exit code $LASTEXITCODE"
}

Write-Host "Development certificate: $Cert"
Write-Host "Development private key: $Key"
Write-Host "Run with: docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d --build"
