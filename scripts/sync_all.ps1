<#
  scripts/sync_all.ps1
  Sincronização Unificada Kombat Moto Peças (PC da Loja <-> PC de Casa):
  GitHub (origin/main) <-> Local <-> Google Drive (G:\Meu Drive\antigravity1)

  Uso:
    .\scripts\sync_all.ps1                                   # Sincronização completa (pull + push + Drive)
    .\scripts\sync_all.ps1 -Mode pull                        # Puxa últimas atualizações do GitHub
    .\scripts\sync_all.ps1 -Mode push -AutoCommit            # Comita, envia pro GitHub e espelha no Drive
    .\scripts\sync_all.ps1 -Mode push -AutoCommit -CommitMessage "feat: descricao"
#>

param(
    [ValidateSet("both", "pull", "push")]
    [string]$Mode = "both",
    [switch]$AutoCommit,
    [string]$CommitMessage = ""
)

$ErrorActionPreference = "Stop"

function Write-Step {
    param([string]$Message)
    Write-Host "`n========================================================" -ForegroundColor Cyan
    Write-Host "  $Message" -ForegroundColor Yellow
    Write-Host "========================================================" -ForegroundColor Cyan
}

function Get-GoogleDrivePath {
    $drives = Get-PSDrive -PSProvider FileSystem
    foreach ($d in $drives) {
        $p1 = Join-Path $d.Root "Meu Drive\antigravity1"
        $p2 = Join-Path $d.Root "My Drive\antigravity1"
        if (Test-Path $p1) { return $p1 }
        if (Test-Path $p2) { return $p2 }
    }
    foreach ($d in $drives) {
        $p1 = Join-Path $d.Root "Meu Drive"
        $p2 = Join-Path $d.Root "My Drive"
        if (Test-Path $p1) { return (Join-Path $p1 "antigravity1") }
        if (Test-Path $p2) { return (Join-Path $p2 "antigravity1") }
    }
    $userGdrive = Join-Path $env:USERPROFILE "Google Drive\Meu Drive\antigravity1"
    if (Test-Path (Split-Path $userGdrive)) { return $userGdrive }
    return $null
}

$localPath = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $localPath

Write-Step "1. SINCRONIZANDO COM GITHUB (origin/main) [$Mode]"
Write-Host "Diretório local: $localPath" -ForegroundColor Gray
Write-Host "Computador: $env:COMPUTERNAME" -ForegroundColor Gray

# Auto-commit opcional antes de sincronizar
if ($AutoCommit -and ($Mode -eq "push" -or $Mode -eq "both")) {
    $dirty = git status --porcelain
    if ($dirty) {
        $msg = if ($CommitMessage) {
            $CommitMessage
        } else {
            $ts = Get-Date -Format "dd/MM/yyyy HH:mm"
            "chore(sync): sincronizacao automatica ($env:COMPUTERNAME - $ts)"
        }
        Write-Host "Salvando alterações locais no Git..." -ForegroundColor Green
        git add -A
        git commit -m "$msg"
    } else {
        Write-Host "Nenhuma alteração pendente para commit." -ForegroundColor Gray
    }
}

# Pull seguro com rebase + autostash
$pkgBefore = if (Test-Path "package.json") { (Get-FileHash "package.json").Hash } else { "" }

try {
    git fetch origin main
    $behind = [int](git rev-list --count HEAD..origin/main).Trim()
    if ($behind -gt 0) {
        Write-Host "Baixando $behind atualização(ões) do outro computador via GitHub..." -ForegroundColor Green
        git pull --rebase --autostash origin main
    } else {
        Write-Host "Branch local já está alinhado com o GitHub (0 commits atrás)." -ForegroundColor Green
    }

    # Se package.json mudou após o pull, instala dependências automaticamente
    $pkgAfter = if (Test-Path "package.json") { (Get-FileHash "package.json").Hash } else { "" }
    if ($pkgBefore -ne $pkgAfter -and $pkgAfter -ne "") {
        Write-Host "package.json atualizado! Executando npm install..." -ForegroundColor Yellow
        & npm.cmd install
    }

    if ($Mode -eq "push" -or $Mode -eq "both") {
        $ahead = [int](git rev-list --count origin/main..HEAD).Trim()
        if ($ahead -gt 0) {
            Write-Host "Enviando $ahead atualização(ões) locais para o GitHub (e Railway)..." -ForegroundColor Green
            git push origin main
        } else {
            Write-Host "Nenhum commit pendente para envio ao GitHub." -ForegroundColor Gray
        }
    }
} catch {
    Write-Warning "Aviso no Git: $($_.Exception.Message)"
    throw
}

# Espelhamento no Google Drive (em modo push ou both)
if ($Mode -eq "push" -or $Mode -eq "both") {
    Write-Step "2. SINCRONIZANDO COM GOOGLE DRIVE"
    $gdrivePath = Get-GoogleDrivePath

    if (-not $gdrivePath) {
        Write-Warning "Google Drive não encontrado montado neste computador. GitHub foi sincronizado com sucesso."
    } else {
        Write-Host "Google Drive detectado em: $gdrivePath" -ForegroundColor Green
        if (-not (Test-Path $gdrivePath)) {
            New-Item -ItemType Directory -Path $gdrivePath -Force | Out-Null
        }

        $cleanLocal = $localPath.ToString().TrimEnd('\')
        $cleanGdrive = $gdrivePath.ToString().TrimEnd('\')

        $robocopyCmd = "robocopy `"$cleanLocal`" `"$cleanGdrive`" /MIR /XD .git node_modules dist backups .cache .system_generated .gemini /XF *.db-shm *.db-wal index.lock tmp_*.db* Deploy_HostGator.zip /R:1 /W:1 /MT:8 /NP /NFL /NDL"
        $exitCode = (Start-Process -FilePath "cmd.exe" -ArgumentList "/c $robocopyCmd" -NoNewWindow -Wait -PassThru).ExitCode

        if ($exitCode -le 7) {
            Write-Host "Sincronização com o Google Drive concluída! (Código: $exitCode)" -ForegroundColor Green
        } else {
            Write-Warning "Robocopy finalizou com código $exitCode."
        }
    }
}

Write-Step "3. STATUS FINAL"
Write-Host "✓ GitHub (origin/main): Sincronizado" -ForegroundColor Green
Write-Host "✓ Local ($localPath): Pronto para trabalho" -ForegroundColor Green
if ($Mode -eq "push" -or $Mode -eq "both") {
    Write-Host "✓ Google Drive: Atualizado" -ForegroundColor Green
}
Write-Host "`nPC da Loja e PC de Casa alinhados!`n" -ForegroundColor Cyan
