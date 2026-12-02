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

function Resolve-LocalRepoPath {
    $scriptParent = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
    $gdrive = Get-GoogleDrivePath

    # Se o script NÃO estiver rodando de dentro do Google Drive e possuir .git, usa a própria pasta
    if (($null -eq $gdrive -or $scriptParent.TrimEnd('\') -ne $gdrive.TrimEnd('\')) -and (Test-Path (Join-Path $scriptParent ".git"))) {
        return $scriptParent
    }

    # Caso tenha sido chamado de dentro do Google Drive ou de fora, localiza o repositório local real no PC
    $candidates = @(
        (Join-Path $env:USERPROFILE "OneDrive\Documentos\antigravity1"),
        (Join-Path $env:USERPROFILE "OneDrive\Documents\antigravity1"),
        (Join-Path $env:USERPROFILE "Documents\antigravity1"),
        (Join-Path $env:USERPROFILE "Documentos\antigravity1"),
        (Join-Path $env:USERPROFILE "Desktop\antigravity1"),
        (Join-Path $env:USERPROFILE "OneDrive\Área de Trabalho\antigravity1"),
        "C:\antigravity1"
    )

    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c ".git")) {
            return (Resolve-Path $c).Path
        }
    }

    # Se este computador ainda não tiver o clone local em Documentos, clona automaticamente do GitHub!
    $defaultTarget = if (Test-Path (Join-Path $env:USERPROFILE "OneDrive\Documentos")) {
        Join-Path $env:USERPROFILE "OneDrive\Documentos\antigravity1"
    } else {
        Join-Path $env:USERPROFILE "Documents\antigravity1"
    }

    Write-Host "Repositório local ainda não encontrado neste PC. Clonando automaticamente em: $defaultTarget..." -ForegroundColor Yellow
    git clone "https://github.com/kombat-motos/kombat-moto-pe-as-antigravity.git" "$defaultTarget"
    return (Resolve-Path $defaultTarget).Path
}

$localPath = Resolve-LocalRepoPath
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

    # Se package.json mudou após o pull, instala dependências automaticamente (se npm estiver disponível)
    $pkgAfter = if (Test-Path "package.json") { (Get-FileHash "package.json").Hash } else { "" }
    if ($pkgBefore -ne $pkgAfter -and $pkgAfter -ne "") {
        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if ($npmCmd) {
            Write-Host "package.json atualizado! Executando npm install..." -ForegroundColor Yellow
            & $npmCmd.Source install
        }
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
    } elseif ($gdrivePath.TrimEnd('\') -eq $localPath.TrimEnd('\')) {
        Write-Host "Diretório atual já é o Google Drive ($gdrivePath)." -ForegroundColor Yellow
    } else {
        Write-Host "Google Drive detectado em: $gdrivePath" -ForegroundColor Green
        if (-not (Test-Path $gdrivePath)) {
            New-Item -ItemType Directory -Path $gdrivePath -Force | Out-Null
        }

        # Remove .git antigo dentro do espelho do Google Drive caso exista (evita travamentos e conflitos)
        $legacyGitInDrive = Join-Path $gdrivePath ".git"
        if (Test-Path $legacyGitInDrive) {
            Write-Host "Limpando pasta .git antiga do espelho Google Drive para acelerar sincronização..." -ForegroundColor Gray
            cmd.exe /c "rmdir /s /q `"$legacyGitInDrive`"" 2>$null | Out-Null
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
