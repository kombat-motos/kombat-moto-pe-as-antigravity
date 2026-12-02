// server/modules/ozzy/ozzy.routes.ts
import { Router, Response } from 'express';
import { OzzyService } from './ozzy.service.js';

export interface OzzyRouterDeps {
  service: OzzyService;
  authenticateToken: any;
  hasPermission?: (user: any, mod: string, action: string) => boolean;
}

export function createOzzyRouter(deps: OzzyRouterDeps): Router {
  const router = Router();
  const { service, authenticateToken } = deps;

  const isAdminOrManager = (user: any) => ['ADMIN', 'GERENTE'].includes(String(user?.role || '').toUpperCase());
  const actor = (req: any) => req.user?.name || req.user?.username || 'Administrador';

  // Visão geral + KPIs reais
  router.get('/overview', authenticateToken, (req: any, res: Response) => {
    res.json({
      ...service.getAdminOverview(req.user.id),
      categories: service.getCategories(),
      role: req.user?.role || 'ADMIN',
      can_manage: isAdminOrManager(req.user)
    });
  });

  // Conversas & Chat
  router.get('/conversations', authenticateToken, (req: any, res: Response) => {
    res.json(service.listConversations(req.user.id, req.query.search ? String(req.query.search) : undefined));
  });

  router.post('/conversations', authenticateToken, (req: any, res: Response) => {
    res.status(201).json(service.createConversation(req.user.id, req.body?.title || 'Nova Conversa', req.body?.mode || 'ADMIN'));
  });

  router.patch('/conversations/:id', authenticateToken, (req: any, res: Response) => {
    res.json(service.renameConversation(req.user.id, req.params.id, req.body?.title || ''));
  });

  router.get('/conversations/:id/messages', authenticateToken, (req: any, res: Response) => {
    res.json(service.getConversationMessages(req.user.id, req.params.id));
  });

  router.post('/chat', authenticateToken, async (req: any, res: Response) => {
    try {
      const { message, conversation_id, mode, attachment_name } = req.body;
      if (!message || !String(message).trim()) return res.status(400).json({ error: 'Digite uma pergunta.' });
      const result = await service.answerQuestion({
        userId: req.user.id,
        message: String(message),
        conversationId: conversation_id || null,
        mode: mode === 'VIRTUAL' ? 'VIRTUAL' : 'ADMIN',
        userRole: req.user?.role || 'ADMIN',
        actorName: actor(req),
        attachmentName: attachment_name || undefined,
        dryRun: false
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao conversar com a Ozzy' });
    }
  });

  router.post('/messages/:id/feedback', authenticateToken, (req: any, res: Response) => {
    res.json(service.submitFeedback(req.user.id, req.params.id, req.body?.rating || 'CORRETA', req.body?.note));
  });

  // Ensinar a Ozzy (Prévia + Confirmação)
  router.post('/teach/interpret', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Apenas administradores podem ensinar novas regras.' });
    if (!req.body?.text?.trim()) return res.status(400).json({ error: 'Digite o que deseja ensinar à Ozzy.' });
    res.json(service.interpretTeaching(req.user.id, req.body.text, req.body.audience));
  });

  router.post('/teach/confirm', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Apenas administradores podem salvar conhecimentos.' });
    try {
      res.status(201).json(service.confirmTeaching(req.user.id, req.body, actor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Biblioteca ("O que a Ozzy sabe")
  router.get('/knowledge', authenticateToken, (req: any, res: Response) => {
    res.json(service.listKnowledge(req.user.id, {
      search: req.query.search ? String(req.query.search) : undefined,
      category: req.query.category ? String(req.query.category) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      audience: req.query.audience ? String(req.query.audience) : undefined
    }));
  });

  router.put('/knowledge/:id', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão para alterar conhecimentos.' });
    try {
      res.json(service.updateKnowledge(req.user.id, req.params.id, req.body, actor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/knowledge/:id/versions', authenticateToken, (req: any, res: Response) => {
    res.json(service.getKnowledgeVersions(req.user.id, req.params.id));
  });

  router.post('/knowledge/:id/restore/:versionId', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão para restaurar versões.' });
    try {
      res.json(service.restoreKnowledgeVersion(req.user.id, req.params.id, req.params.versionId, actor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/knowledge/:id', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão para excluir conhecimentos.' });
    res.json(service.deleteKnowledge(req.user.id, req.params.id));
  });

  // Palavras e apelidos da loja (Dicionário simplificado)
  router.get('/dictionary', authenticateToken, (req: any, res: Response) => {
    res.json(service.listDictionary(req.user.id));
  });

  router.post('/dictionary', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão para editar apelidos da loja.' });
    if (!req.body?.term?.trim() || !req.body?.meaning?.trim()) return res.status(400).json({ error: 'Termo e significado são obrigatórios.' });
    res.status(201).json(service.createDictionaryTerm(req.user.id, req.body));
  });

  router.delete('/dictionary/:id', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão.' });
    res.json(service.deleteDictionaryTerm(req.user.id, req.params.id));
  });

  // Análise da empresa (Estoque, Financeiro, Oficina)
  router.get('/analytics/business', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) {
      return res.json({
        restricted: true,
        workshop: service.analytics.getWorkshopIntelligence(req.user.id, 3)
      });
    }
    res.json({
      financial: service.analytics.getFinancialIntelligence(req.user.id),
      comparison: service.analytics.compareCurrentVsPreviousMonth(req.user.id),
      stock: service.analytics.getStockIntelligence(req.user.id),
      workshop: service.analytics.getWorkshopIntelligence(req.user.id, 3)
    });
  });

  // Central de alertas
  router.get('/alerts', authenticateToken, (req: any, res: Response) => {
    res.json({
      alerts: service.listAlerts(req.user.id, req.query.status ? String(req.query.status) : 'ABERTO'),
      rules: service.analytics.getAlertRules(req.user.id)
    });
  });

  router.post('/alerts/sweep', authenticateToken, (req: any, res: Response) => {
    res.json(service.analytics.runAlertSweep(req.user.id));
  });

  router.patch('/alerts/:id', authenticateToken, (req: any, res: Response) => {
    res.json(service.updateAlertStatus(req.user.id, req.params.id, req.body?.status || 'RESOLVIDO'));
  });

  router.put('/alerts/rules', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão para alterar regras de alertas.' });
    res.json(service.updateAlertRules(req.user.id, req.body));
  });

  // Ações assistidas (aprovação / rejeição)
  router.post('/actions/:id/decide', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Apenas administradores podem aprovar ações.' });
    res.json(service.decideActionProposal(req.user.id, req.params.id, Boolean(req.body?.approve), actor(req)));
  });

  // Ozzy Virtual (Atendimento ao cliente)
  router.get('/virtual/config', authenticateToken, (req: any, res: Response) => {
    res.json(service.getVirtualConfig(req.user.id));
  });

  router.put('/virtual/config', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) return res.status(403).json({ error: 'Sem permissão.' });
    res.json(service.updateVirtualConfig(req.user.id, req.body));
  });

  // Testar a Ozzy (Simulador seguro sem alterar dados reais)
  router.post('/test', authenticateToken, async (req: any, res: Response) => {
    try {
      const { question, domain } = req.body;
      if (!question?.trim()) return res.status(400).json({ error: 'Informe uma pergunta para testar.' });
      const mode = domain === 'atendimento' || domain === 'compatibilidade' ? 'VIRTUAL' : 'ADMIN';
      const result = await service.answerQuestion({
        userId: req.user.id,
        message: String(question),
        mode,
        userRole: req.user?.role || 'ADMIN',
        actorName: actor(req),
        dryRun: true
      });
      res.json({ ...result, domain: domain || 'geral', mode });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Motor de IA (OpenAI Responses API) & Controle Financeiro de Consumo
  router.get('/engine/config', authenticateToken, (req: any, res: Response) => {
    const cfg = service.getEngineConfig(req.user.id);
    if (!isAdminOrManager(req.user)) {
      return res.json({
        provider: cfg.provider,
        model: cfg.model,
        api_key_configured: cfg.api_key_configured,
        last_connection_status: cfg.last_connection_status,
        can_manage: false
      });
    }
    res.json({ ...cfg, can_manage: true });
  });

  router.put('/engine/config', authenticateToken, async (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) {
      return res.status(403).json({ error: 'Apenas administradores ou gerentes podem configurar a chave e os limites da OpenAI.' });
    }
    try {
      const updated = await service.updateEngineConfig(req.user.id, req.body || {});
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erro ao salvar configurações da OpenAI.' });
    }
  });

  router.post('/engine/models', authenticateToken, async (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para listar modelos da conta OpenAI.' });
    }
    try {
      const result = await service.refreshOpenAIModels(req.user.id, req.body?.api_key);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Falha ao consultar modelos disponíveis na OpenAI.' });
    }
  });

  router.get('/engine/usage', authenticateToken, (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para consultar consumo financeiro de IA.' });
    }
    res.json(service.getUsageSummary(req.user.id));
  });

  router.post('/engine/test-connection', authenticateToken, async (req: any, res: Response) => {
    if (!isAdminOrManager(req.user)) {
      return res.status(403).json({ error: 'Apenas administradores ou gerentes podem testar a conexão OpenAI.' });
    }
    res.json(await service.testEngineConnection(req.user.id, req.body || {}));
  });

  return router;
}
