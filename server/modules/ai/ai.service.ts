import Database from "better-sqlite3";
import { OzzyService } from "../ozzy/ozzy.service.js";

/**
 * Unifica o widget flutuante de IA (AIAssistant) com o motor oficial Ozzy IA 2.0 + OpenAI Responses API,
 * preservando compatibilidade total com o contrato { success, conversationId, message, structured_data }.
 */
export class AIService {
  private ozzy: OzzyService;

  constructor(private db: Database.Database) {
    this.ozzy = new OzzyService(db);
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
      modules_consulted: res.modules_consulted || []
    };
  }
}
