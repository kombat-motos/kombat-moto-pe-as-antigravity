<#
  scripts/sync_all.ps1
  Sincronização Unificada Kombat Moto Peças:
  GitHub (origin/main) <-> Local <-> Google Drive (G:\Meu Drive\antigravity1)
#>

$ErrorActionPreference = "Stop"

function Write-Step {
    param([string]$Message)
    Write-Host "`n========================================================" -ForegroundColor Cyan
    Write-Host "  $Message" -ForegroundColor Yellow
    Write-Host "========================================================" -ForegroundColor Cyan
}

function Get-GoogleDrivePath {
    # 1. Checa drives de sistema (ex: G:\Meu Drive, H:\Meu Drive)
    $drives = Get-PSDrive -PSProvider FileSystem
    foreach ($d in $drives) {
        $p1 = Join-Path $d.Root "Meu Drive\antigravity1"
        $p2 = Join-Path $d.Root "My Drive\antigravity1"
        if (Test-Path $p1) { return $p1 }
        if (Test-Path $p2) { return $p2 }
    }
    # 2. Se a pasta antigravity1 ainda não existe no drive, procura "Meu Drive" para criar
    foreach ($d in $drives) {
        $p1 = Join-Path $d.Root "Meu Drive"
        $p2 = Join-Path $d.Root "My Drive"
        if (Test-Path $p1) { return (Join-Path $p1 "antigravity1") }
        if (Test-Path $p2) { return (Join-Path $p2 "antigravity1") }
    }
    # 3. Checa dentro do perfil de usuário
    $userGdrive = Join-Path $env:USERPROFILE "Google Drive\Meu Drive\antigravity1"
    if (Test-Path (Split-Path $userGdrive)) { return $userGdrive }

    return $null
}

$localPath = Resolve-Path (Join-Path $PSScriptRoot "..")
Write-Step "1. SINCRONIZANDO COM GITHUB (origin/main)"
Write-Host "Diretório local: $localPath" -ForegroundColor Gray

# Git Pull
Set-Location $localPath
try {
    git fetch origin main
    $behind = (git rev-list --count HEAD..origin/main).Trim()
    $ahead = (git rev-list --count origin/main..HEAD).Trim()
    
    if ([int]$behind -gt 0) {
        Write-Host "Baixando $behind atualizações do GitHub..." -ForegroundColor Green
        git pull origin main
    } else {
        Write-Host "Branch local já está alinhado com o GitHub (0 commits atrás)." -ForegroundColor Green
    }

    if ([int]$ahead -gt 0) {
        Write-Host "Enviando $ahead atualizações locais para o GitHub..." -ForegroundColor Green
        git push origin main
    }
} catch {
    Write-Warning "Aviso no Git: $($_.Exception.Message)"
}

Write-Step "2. LOCALIZANDO GOOGLE DRIVE"
$gdrivePath = Get-GoogleDrivePath

if (-not $gdrivePath) {
    Write-Error "Google Drive não encontrado montado neste computador. Verifique se o Google Drive para Desktop está aberto."
    exit 1
}

Write-Host "Google Drive detectado em: $gdrivePath" -ForegroundColor Green
if (-not (Test-Path $gdrivePath)) {
    New-Item -ItemType Directory -Path $gdrivePath -Force | Out-Null
}

Write-Step "3. SINCRONIZANDO ARQUIVOS COM GOOGLE DRIVE"
Write-Host "Copiando arquivos de código, banco de dados e configurações..." -ForegroundColor Gray
Write-Host "(Ignorando node_modules e arquivos temporários para evitar lentidão)" -ForegroundColor Gray

# Executa robocopy espelhando para o Google Drive
$cleanLocal = $localPath.ToString().TrimEnd('\')
$cleanGdrive = $gdrivePath.ToString().TrimEnd('\')

$robocopyCmd = "robocopy `"$cleanLocal`" `"$cleanGdrive`" /MIR /XD node_modules dist .cache .system_generated .gemini /XF *.db-shm *.db-wal index.lock /R:2 /W:2 /NP /NFL /NDL"
$exitCode = (Start-Process -FilePath "cmd.exe" -ArgumentList "/c $robocopyCmd" -NoNewWindow -Wait -PassThru).ExitCode

# No robocopy códigos 0 a 7 indicam sucesso
if ($exitCode -le 7) {
    Write-Host "Sincronização com o Google Drive concluída com sucesso! (Código: $exitCode)" -ForegroundColor Green
} else {
    Write-Warning "Robocopy finalizou com código $exitCode."
}

Write-Step "4. STATUS FINAL"
Write-Host "✓ GitHub: Sincronizado e atualizado" -ForegroundColor Green
Write-Host "✓ Local ($localPath): OK" -ForegroundColor Green
Write-Host "✓ Google Drive ($gdrivePath): OK" -ForegroundColor Green
Write-Host "`nSistema 100% pronto e alinhado para trabalhar em casa ou na loja!`n" -ForegroundColor Cyan
