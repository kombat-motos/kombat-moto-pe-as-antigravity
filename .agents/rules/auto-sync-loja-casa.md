---
trigger: always_on
description: Sincronizacao automatica obrigatoria entre PC da Loja e PC de Casa antes e depois de cada comando.
---

# Sincronizacao Automatica Obrigatoria (PC da Loja <-> PC de Casa)

O usuario trabalha durante o dia no **PC da Loja** e a noite no **PC de Casa** neste mesmo repositorio (`origin/main` no GitHub + espelho no Google Drive `G:\Meu Drive\antigravity1`).

Para que ambos os computadores estejam **sempre atualizados e prontos para trabalho**, siga rigorosamente este ciclo em TODA tarefa que envolva leitura ou edicao de codigo:

## 1. Ao INICIAR qualquer tarefa (antes de editar arquivos)
Execute imediatamente:
```powershell
git pull --rebase --autostash origin main
```
- Isso garante que este computador recebeu tudo o que foi feito no outro PC antes de qualquer alteracao.
- Se `package.json` mudar apos o pull, execute `npm.cmd install`.

## 2. Ao FINALIZAR qualquer comando / alteracao (sem perguntar)
Assim que terminar qualquer implementacao, ajuste ou correcao:
1. Valide o build:
   ```powershell
   npm.cmd run build
   ```
2. Sincronize automaticamente (commit + rebase + push para GitHub/Railway + espelho no Google Drive):
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/sync_all.ps1 -Mode push -AutoCommit -CommitMessage "<mensagem clara do que foi feito>"
   ```
3. Nunca pergunte se deve sincronizar, commitar ou dar push — execute automaticamente ao final do comando e informe no resumo final que o codigo ja esta sincronizado entre Loja e Casa.
