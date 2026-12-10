[CmdletBinding(DefaultParameterSetName = 'Start')]
param(
    [Parameter(ParameterSetName = 'Start')]
    [switch]$CheckOnly,
    [Parameter(ParameterSetName = 'Candidate', Mandatory = $true)]
    [switch]$VerifyCandidate,
    [ValidateRange(1024, 65535)]
    [int]$Port = 5274,
    [ValidatePattern('^[a-z0-9][a-z0-9_-]*$')]
    [string]$ProjectName = 'ecomflow-windows-video',
    [Parameter(ParameterSetName = 'Start')]
    [ValidateSet('16:9', '9:16')]
    [string]$AspectRatio = '9:16',
    [Parameter(ParameterSetName = 'Start')]
    [ValidateSet('5s', '8s', '10s')]
    [string]$Duration = '5s',
    [Parameter(ParameterSetName = 'Verify', Mandatory = $true)]
    [string]$VerifyDeliveryZip,
    [Parameter(ParameterSetName = 'Verify')]
    [string]$FirstFrame,
    [Parameter(ParameterSetName = 'Verify')]
    [string]$TaskId,
    [Parameter(ParameterSetName = 'Verify')]
    [string]$AmazonZip,
    [Parameter(ParameterSetName = 'Verify')]
    [string]$OzonZip,
    [Parameter(ParameterSetName = 'Verify')]
    [string]$BrowserTiming,
    [Parameter(ParameterSetName = 'Verify')]
    [switch]$RequireProductionEvidence
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Compose = @(
    'compose', '--project-name', $ProjectName,
    '-f', 'docker-compose.yml',
    '-f', 'docker-compose.local.yml',
    '-f', 'docker-compose.windows-video.yml'
)

function Invoke-Compose {
    & docker @Compose @args
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose command failed (exit $LASTEXITCODE). Check the preceding output."
    }
}

function Get-ExistingFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "File not found: $Path"
    }
    return (Resolve-Path -LiteralPath $Path).Path
}

function Test-CandidateSource {
    $ManifestPath = Get-ExistingFile (Join-Path $Root 'WINDOWS-CANDIDATE.json')
    $Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $Entries = @($Manifest.files.PSObject.Properties)
    if (
        $Manifest.candidate -notmatch '^ecomflow-windows-video-[a-f0-9]{12}$' -or
        $Manifest.source_sha256 -notmatch '^[a-f0-9]{64}$' -or
        $Manifest.candidate -cne "ecomflow-windows-video-$($Manifest.source_sha256.Substring(0,12))" -or
        $Entries.Count -eq 0 -or $Entries.Count -ne $Manifest.source_file_count
    ) {
        throw 'Invalid Windows candidate manifest.'
    }

    foreach ($Entry in $Entries) {
        $Name = $Entry.Name
        if (
            $Entry.Value -notmatch '^[a-f0-9]{64}$' -or
            $Name -match '[<>:"\\|?*\x00-\x1f]' -or
            $Name -match '(^|/)(?:\.{1,2})?(/|$)'
        ) {
            throw "Invalid candidate manifest entry: $Name"
        }
        $File = Get-ExistingFile (Join-Path $Root $Name)
        if ((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ine $Entry.Value) {
            throw "Candidate source checksum mismatch: $Name"
        }
    }
    [pscustomobject]@{
        candidate = $Manifest.candidate
        source_sha256 = $Manifest.source_sha256
        verified_files = $Entries.Count
    } | ConvertTo-Json -Compress
}

if ($VerifyCandidate) {
    Test-CandidateSource
    return
}

$VerifyMounts = @()
$VerifyOptions = @()
$VerifyScript = 'scripts.verify_h3_delivery'
if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $ZipFile = Get-ExistingFile $VerifyDeliveryZip
    $VerifyMounts += @('--volume', "${ZipFile}:/evidence/delivery.zip:ro")
    $FrameOption = '--first-frame'
    $TaskOption = '--task-id'
    if ($AmazonZip -or $OzonZip) {
        if (-not $AmazonZip -or -not $OzonZip) { throw 'Provide both AmazonZip and OzonZip with the TikTok delivery ZIP.' }
        $AmazonFile = Get-ExistingFile $AmazonZip
        $OzonFile = Get-ExistingFile $OzonZip
        $VerifyMounts += @('--volume', "${AmazonFile}:/evidence/amazon.zip:ro", '--volume', "${OzonFile}:/evidence/ozon.zip:ro")
        $VerifyScript = 'scripts.verify_marketplace_delivery'
        $VerifyOptions += @('--amazon', '/evidence/amazon.zip', '--ozon', '/evidence/ozon.zip', '--tiktok', '/evidence/delivery.zip')
        if ($RequireProductionEvidence) {
            $VerifyOptions += '--require-production-evidence'
        }
        if ($BrowserTiming) {
            $TimingFile = Get-ExistingFile $BrowserTiming
            $VerifyMounts += @('--volume', "${TimingFile}:/evidence/browser-delivery-timing.json:ro")
            $VerifyOptions += @('--browser-timing', '/evidence/browser-delivery-timing.json')
        }
        $FrameOption = '--h3-first-frame'
        $TaskOption = '--h3-task-id'
    }
    else {
        if ($BrowserTiming -or $RequireProductionEvidence) {
            throw 'Browser timing and production evidence require the Amazon, Ozon and TikTok ZIPs.'
        }
        $VerifyOptions += '/evidence/delivery.zip'
    }
    if ($FirstFrame) {
        $FrameFile = Get-ExistingFile $FirstFrame
        $VerifyMounts += @('--volume', "${FrameFile}:/evidence/first-frame:ro")
        $VerifyOptions += @($FrameOption, '/evidence/first-frame')
    }
    if ($TaskId) {
        $VerifyOptions += @($TaskOption, $TaskId)
    }
}

$PreviousPort = $env:ECOMFLOW_LOCAL_PORT
Push-Location $Root
try {
    $env:ECOMFLOW_LOCAL_PORT = "$Port"
    Invoke-Compose config --quiet
    Invoke-Compose build arq_worker
    if ($PSCmdlet.ParameterSetName -eq 'Verify') {
        Invoke-Compose run --rm --no-deps @VerifyMounts arq_worker python -m $VerifyScript @VerifyOptions
        return
    }
    Invoke-Compose run --rm --no-deps arq_worker python -m scripts.check_video_workflow `
        --check-scene-qa --aspect-ratio $AspectRatio --duration $Duration
    if ($CheckOnly) {
        return
    }

    Invoke-Compose up --build -d --wait --wait-timeout 180 frontend arq_worker
    Invoke-Compose exec -T api python -m scripts.seed_defaults --if-empty
    $Url = "http://127.0.0.1:$Port"
    $Status = Invoke-RestMethod "$Url/api/ready" -TimeoutSec 10
    if (-not ($Status.ready -and $Status.checks.database -and $Status.checks.redis -and $Status.checks.object_storage)) {
        throw "Workbench dependency checks did not pass at $Url/api/ready."
    }
    Write-Host "Open $Url"
} finally {
    $env:ECOMFLOW_LOCAL_PORT = $PreviousPort
    Pop-Location
}
