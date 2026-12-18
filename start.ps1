[CmdletBinding()]
param(
    [switch]$NoBuild,
    [switch]$SkipAuthEmulator,
    [switch]$SkipAdminWeb,
    [switch]$OpenBrowser
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Root) {
    $Root = (Get-Location).Path
}

function Read-EnvMap {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) {
        return $map
    }
    foreach ($rawLine in (Get-Content -Path $Path)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) {
            continue
        }
        $eqIdx = $line.IndexOf("=")
        if ($eqIdx -lt 1) {
            continue
        }
        $key = $line.Substring(0, $eqIdx).Trim()
        $val = $line.Substring($eqIdx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        $map[$key] = $val
    }
    return $map
}

function Test-PortListening {
    param([int]$Port)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    return $null -ne $conn
}

function Wait-PortListening {
    param(
        [int]$Port,
        [int]$TimeoutSeconds,
        [string]$ServiceName,
        [System.Diagnostics.Process]$ProcessObj
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-PortListening -Port $Port) {
            return $true
        }
        if ($null -ne $ProcessObj -and $ProcessObj.HasExited) {
            Write-Host "[ERROR] $ServiceName exited early with code $($ProcessObj.ExitCode)." -ForegroundColor Red
            return $false
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Wait-HttpReady {
    param(
        [string]$Url,
        [int]$TimeoutSeconds
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200) {
                return $true
            }
        } catch {
            # Ignore transient errors while containers start up
        }
        Start-Sleep -Milliseconds 1000
    }
    return $false
}

$backendEnvPath = Join-Path $Root "backend\.env"
if (-not (Test-Path $backendEnvPath)) {
    Write-Host "[ERROR] Missing backend\.env. Copy backend\.env.example to backend\.env and configure it first." -ForegroundColor Red
    exit 1
}

$null = docker info 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] Docker daemon is not running. Please start Docker Desktop and try again." -ForegroundColor Red
    exit 1
}

$runDir = Join-Path $Root ".run"
if (-not (Test-Path $runDir)) {
    New-Item -ItemType Directory -Path $runDir -Force | Out-Null
}
$pidsPath = Join-Path $runDir "pids.json"

$existingPids = @{
    authEmulatorPid = $null
    adminWebPid = $null
}
if (Test-Path $pidsPath) {
    try {
        $prev = Get-Content -Path $pidsPath -Raw | ConvertFrom-Json
        if ($prev.authEmulatorPid) {
            $p = Get-Process -Id ([int]$prev.authEmulatorPid) -ErrorAction SilentlyContinue
            if ($p) { $existingPids.authEmulatorPid = [int]$prev.authEmulatorPid }
        }
        if ($prev.adminWebPid) {
            $p = Get-Process -Id ([int]$prev.adminWebPid) -ErrorAction SilentlyContinue
            if ($p) { $existingPids.adminWebPid = [int]$prev.adminWebPid }
        }
    } catch {
        # Ignore malformed pid file
    }
}

$backendEnv = Read-EnvMap -Path $backendEnvPath
$adminEnvPath = Join-Path $Root "admin-web\.env"
$adminEnv = Read-EnvMap -Path $adminEnvPath

$firebaseProjectId = $backendEnv["FIREBASE_PROJECT_ID"]
if (-not $firebaseProjectId) {
    $firebaseProjectId = "iot-parking-smart"
}
$authEmulatorHost = $backendEnv["FIREBASE_AUTH_EMULATOR_HOST"]
$apiPort = 8080
if ($backendEnv["API_PORT"]) {
    $parsedPort = 0
    if ([int]::TryParse($backendEnv["API_PORT"], [ref]$parsedPort) -and $parsedPort -gt 0) {
        $apiPort = $parsedPort
    }
}

$viteProjectId = $adminEnv["VITE_FIREBASE_PROJECT_ID"]
$viteUseEmulator = $adminEnv["VITE_USE_EMULATOR"]
if ($viteUseEmulator -eq "true" -and $viteProjectId -and ($viteProjectId -ne $firebaseProjectId)) {
    Write-Host "[WARN] FIREBASE_PROJECT_ID in backend\.env ('$firebaseProjectId') differs from VITE_FIREBASE_PROJECT_ID in admin-web\.env ('$viteProjectId'). Sync both so auth tokens match." -ForegroundColor Yellow
}

$authOutLog = Join-Path $runDir "auth-emulator.log"
$authErrLog = Join-Path $runDir "auth-emulator.err.log"
$adminOutLog = Join-Path $runDir "admin-web.log"
$adminErrLog = Join-Path $runDir "admin-web.err.log"
$emulatorDataDir = Join-Path $runDir "emulator-data"
$exportMetadata = Join-Path $emulatorDataDir "firebase-export-metadata.json"

$authPid = $existingPids.authEmulatorPid
if (-not $SkipAuthEmulator -and $authEmulatorHost) {
    if (Test-PortListening -Port 9099) {
        Write-Host "[INFO] Firebase Auth Emulator already listening on port 9099." -ForegroundColor Cyan
    } else {
        $fbCmd = Get-Command firebase -ErrorAction SilentlyContinue
        if (-not $fbCmd) {
            Write-Host "[ERROR] 'firebase' CLI not found. Install firebase-tools or run with -SkipAuthEmulator." -ForegroundColor Red
            exit 1
        }
        $fbCmdLine = "firebase emulators:start --only auth --project $firebaseProjectId"
        if (Test-Path $exportMetadata) {
            Write-Host "[INFO] Importing saved Auth accounts from .run\emulator-data" -ForegroundColor Cyan
            $fbCmdLine = "$fbCmdLine --import=`"$emulatorDataDir`" --export-on-exit=`"$emulatorDataDir`""
        } else {
            $fbCmdLine = "$fbCmdLine --export-on-exit=`"$emulatorDataDir`""
        }
        Write-Host "[STEP] Starting Firebase Auth Emulator (project: $firebaseProjectId)..." -ForegroundColor Green
        $authProc = Start-Process -FilePath "cmd.exe" `
            -ArgumentList "/c", $fbCmdLine `
            -WorkingDirectory $Root `
            -WindowStyle Hidden `
            -RedirectStandardOutput $authOutLog `
            -RedirectStandardError $authErrLog `
            -PassThru
        $authPid = $authProc.Id
        if (-not (Wait-PortListening -Port 9099 -TimeoutSeconds 25 -ServiceName "Firebase Auth Emulator" -ProcessObj $authProc)) {
            Write-Host "[ERROR] Firebase Auth Emulator failed to listen on port 9099. Check $authOutLog and $authErrLog" -ForegroundColor Red
            exit 1
        }
        Write-Host "[OK] Firebase Auth Emulator is ready on 127.0.0.1:9099 (PID: $authPid)." -ForegroundColor Green
    }
} elseif ($SkipAuthEmulator) {
    Write-Host "[INFO] Skipping Firebase Auth Emulator (-SkipAuthEmulator)." -ForegroundColor Cyan
} else {
    Write-Host "[INFO] FIREBASE_AUTH_EMULATOR_HOST is empty; skipping Auth Emulator." -ForegroundColor Cyan
}

$composeFile = Join-Path $Root "backend\compose.yaml"
Write-Host "[STEP] Starting Backend Docker Compose stack..." -ForegroundColor Green
if ($NoBuild) {
    docker compose -f $composeFile --env-file $backendEnvPath up -d
} else {
    docker compose -f $composeFile --env-file $backendEnvPath up --build -d
}
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] Docker Compose failed to start backend stack." -ForegroundColor Red
    exit 1
}

$healthUrl = "http://127.0.0.1:$apiPort/health"
Write-Host "[STEP] Waiting for API Gateway health at $healthUrl ..." -ForegroundColor Green
if (-not (Wait-HttpReady -Url $healthUrl -TimeoutSeconds 45)) {
    Write-Host "[WARN] API Gateway did not respond 200 at $healthUrl within 45s. Check 'docker compose -f backend\compose.yaml logs'." -ForegroundColor Yellow
} else {
    Write-Host "[OK] API Gateway is healthy at $healthUrl." -ForegroundColor Green
}

$adminPid = $existingPids.adminWebPid
if (-not $SkipAdminWeb) {
    $adminDir = Join-Path $Root "admin-web"
    $nodeModulesDir = Join-Path $adminDir "node_modules"
    if (-not (Test-Path $nodeModulesDir)) {
        Write-Host "[STEP] Installing admin-web dependencies (npm install)..." -ForegroundColor Green
        Push-Location $adminDir
        try {
            npm install
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[ERROR] npm install failed in admin-web." -ForegroundColor Red
                exit 1
            }
        } finally {
            Pop-Location
        }
    }

    if (Test-PortListening -Port 3000) {
        Write-Host "[INFO] Admin Web already listening on port 3000." -ForegroundColor Cyan
    } else {
        Write-Host "[STEP] Starting Admin Web & Simulator (http://localhost:3000)..." -ForegroundColor Green
        $adminProc = Start-Process -FilePath "cmd.exe" `
            -ArgumentList "/c", "npm run dev" `
            -WorkingDirectory $adminDir `
            -WindowStyle Hidden `
            -RedirectStandardOutput $adminOutLog `
            -RedirectStandardError $adminErrLog `
            -PassThru
        $adminPid = $adminProc.Id
        if (-not (Wait-PortListening -Port 3000 -TimeoutSeconds 20 -ServiceName "Admin Web" -ProcessObj $adminProc)) {
            Write-Host "[ERROR] Admin Web failed to listen on port 3000. Check $adminOutLog and $adminErrLog" -ForegroundColor Red
            exit 1
        }
        Write-Host "[OK] Admin Web is ready on http://localhost:3000 (PID: $adminPid)." -ForegroundColor Green
    }
} else {
    Write-Host "[INFO] Skipping Admin Web (-SkipAdminWeb)." -ForegroundColor Cyan
}

$pidData = [ordered]@{
    startedAt = (Get-Date).ToString("o")
    authEmulatorPid = $authPid
    adminWebPid = $adminPid
}
$pidData | ConvertTo-Json | Set-Content -Path $pidsPath -Encoding ASCII

Write-Host ""
Write-Host "================ PARKING_APP STARTED ================" -ForegroundColor Green
Write-Host ("  Admin Dashboard : http://localhost:3000")
Write-Host ("  Web Simulator   : http://localhost:3000/?sim=1")
Write-Host ("  API Health      : http://127.0.0.1:{0}/health" -f $apiPort)
if (-not $SkipAuthEmulator -and $authEmulatorHost) {
    Write-Host ("  Auth Emulator   : http://localhost:4000/auth (127.0.0.1:9099)")
    Write-Host ("  Auth data dir   : {0}" -f $emulatorDataDir)
}
Write-Host ("  Logs directory  : {0}" -f $runDir)
Write-Host ("  Stop command    : .\stop.ps1")
Write-Host "=====================================================" -ForegroundColor Green

if ($OpenBrowser -and -not $SkipAdminWeb) {
    Start-Process "http://localhost:3000"
}
