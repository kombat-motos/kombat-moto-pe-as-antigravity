import Database from "better-sqlite3";
import { OzzyService } from "../ozzy/ozzy.service.js";

/**
 * Unifica o widget flutuante de IA (AIAssistant) com a instância única oficial do OzzyService,
 * garantindo que Chat Flutuante, Conversar com a Ozzy, Análise da Empresa e Simulador usem o mesmo motor.
 */
export class AIService {
  private ozzy: OzzyService;

  constructor(private db: Database.Database, sharedOzzy?: OzzyService) {
    this.ozzy = sharedOzzy || new OzzyService(db);
  }

  async processChat(
    userId: number,
    message: string,
    conversationId: string | null,
    _context: any,
    user?: any
  ): Promise<any> {
    const res = await this.ozzy.answerQuestion({
      userId,
      message,
      conversationId: conversationId || null,
      mode: "ADMIN",
      userRole: user?.role || "ADMIN",
      actorName: user?.name || user?.username || "Operador"
    });

    return {
      success: true,
      conversationId: res.conversation_id,
      message: res.reply,
      structured_data: res.structured_data || null,
      modules_consulted: res.modules_consulted || [],
      metrics: res.metrics || null
    };
  }
}
