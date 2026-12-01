# Instruções de Comportamento do Projeto

## 1. Autonomia Total e Execução sem Interrupções (Regra Fundamental)
- **NUNCA FAÇA PERGUNTAS**: Ao receber qualquer pedido para arrumar, ajustar, corrigir ou implementar algo no sistema, **NÃO** faça perguntas, **NÃO** peça confirmação e **NÃO** interrompa o fluxo de trabalho.
- **NUNCA USE A FERRAMENTA DE PERGUNTAS (`ask_question`)**: Assuma a responsabilidade técnica como Engenheiro de Software Sênior, tome as melhores decisões de arquitetura e implemente a correção diretamente.
- **EXECUÇÃO DIRETA DE PONTA A PONTA**:
  1. **Antes de editar qualquer arquivo**, execute `git pull --rebase --autostash origin main` para sincronizar com o outro computador (PC da Loja <-> PC de Casa).
  2. Identifique e diagnostique a causa raiz do problema.
  3. Implemente a solução completa em todos os arquivos necessários (frontend, backend, banco de dados SQLite, etc.).
  4. Execute `npm.cmd run build` para validar frontend e servidor.
  5. Execute o commit, push automático para o GitHub (`origin/main` / Railway) e espelhamento no Google Drive via `scripts/sync_all.ps1 -Mode push -AutoCommit`.
- **COMUNICAÇÃO APENAS AO FINAL**: Só responda ao usuário quando tudo estiver finalizado, buildado e sincronizado entre Loja e Casa, informando claramente o que foi feito.

## 2. Sincronização Automática PC da Loja <-> PC de Casa (GitHub + Railway + Google Drive)
- **ANTES** de começar qualquer alteração: rode `git pull --rebase --autostash origin main` (ou `scripts/sync_all.ps1 -Mode pull`).
- **ASSIM QUE TERMINAR** qualquer modificação, tarefa ou ajuste no código: rode automaticamente:
  `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/sync_all.ps1 -Mode push -AutoCommit -CommitMessage "<resumo>"`
- **NUNCA** pergunte se deve enviar para o GitHub, Railway ou Google Drive: execute automaticamente ao concluir o comando para que o outro computador já fique pronto para o trabalho.
