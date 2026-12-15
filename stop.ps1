[CmdletBinding()]
param(
    [switch]$Volumes,
    [switch]$KeepDocker
)

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Root) {
    $Root = (Get-Location).Path
}

function Stop-ProcessTree {
    param([int]$ProcessId)
    if ($ProcessId -le 0) {
        return $false
    }
    $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $proc) {
        return $false
    }
    $null = cmd.exe /c "taskkill /PID $ProcessId /T /F >nul 2>&1"
    return $true
}

function Stop-PortProcess {
    param(
        [int]$Port,
        [string]$Label
    )
    $allowedNames = @("node", "java", "cmd", "firebase")
    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        return
    }
    $stoppedAny = $false
    $seenPids = @{}
    foreach ($conn in $conns) {
        $targetPid = [int]$conn.OwningProcess
        if ($targetPid -le 0 -or $seenPids.ContainsKey($targetPid)) {
            continue
        }
        $seenPids[$targetPid] = $true
        $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
        if ($proc -and ($allowedNames -contains $proc.ProcessName.ToLowerInvariant())) {
            if (Stop-ProcessTree -ProcessId $targetPid) {
                Write-Host "[OK] Stopped $Label on port $Port ($($proc.ProcessName) PID: $targetPid)." -ForegroundColor Green
                $stoppedAny = $true
            }
        }
    }
    if (-not $stoppedAny) {
        Write-Host "[INFO] Port $Port checked ($Label)." -ForegroundColor Cyan
    }
}

$runDir = Join-Path $Root ".run"
$pidsPath = Join-Path $runDir "pids.json"

if (Test-Path $pidsPath) {
    try {
        $pidInfo = Get-Content -Path $pidsPath -Raw | ConvertFrom-Json
        if ($pidInfo.adminWebPid) {
            if (Stop-ProcessTree -ProcessId ([int]$pidInfo.adminWebPid)) {
                Write-Host "[OK] Stopped Admin Web (PID: $($pidInfo.adminWebPid))." -ForegroundColor Green
            }
        }
        if ($pidInfo.authEmulatorPid) {
            if (Stop-ProcessTree -ProcessId ([int]$pidInfo.authEmulatorPid)) {
                Write-Host "[OK] Stopped Firebase Auth Emulator (PID: $($pidInfo.authEmulatorPid))." -ForegroundColor Green
            }
        }
    } catch {
        Write-Host "[WARN] Could not parse .run\pids.json; falling back to port cleanup." -ForegroundColor Yellow
    }
}

Stop-PortProcess -Port 3000 -Label "Admin Web"
Stop-PortProcess -Port 9099 -Label "Firebase Auth Emulator"
Stop-PortProcess -Port 4000 -Label "Firebase Emulator UI"

if (-not $KeepDocker) {
    $composeFile = Join-Path $Root "backend\compose.yaml"
    $backendEnvPath = Join-Path $Root "backend\.env"
    Write-Host "[STEP] Stopping Backend Docker Compose stack..." -ForegroundColor Green
    if (Test-Path $backendEnvPath) {
        if ($Volumes) {
            docker compose -f $composeFile --env-file $backendEnvPath down -v
        } else {
            docker compose -f $composeFile --env-file $backendEnvPath down
        }
    } else {
        if ($Volumes) {
            docker compose -f $composeFile down -v
        } else {
            docker compose -f $composeFile down
        }
    }
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] Backend Docker Compose stack stopped." -ForegroundColor Green
    } else {
        Write-Host "[WARN] docker compose down returned exit code $LASTEXITCODE." -ForegroundColor Yellow
    }
} else {
    Write-Host "[INFO] Keeping Backend Docker containers running (-KeepDocker)." -ForegroundColor Cyan
}

if (Test-Path $pidsPath) {
    Remove-Item -Path $pidsPath -Force -ErrorAction SilentlyContinue
}

Write-Host "[DONE] PARKING_APP stopped." -ForegroundColor Green
