import { RAG_COLLECTIONS } from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";

function assertWorkspaceId(workspaceId) {
  const clean = String(workspaceId || "").trim();
  if (!clean) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_ACCESS_DENIED,
      "workspaceId obligatoire pour toute opération Copilote (isolation multi-tenant).",
      400
    );
  }
  return clean;
}

let copilotIndexesReady = false;

/**
 * Ensures idempotency & query indexes on `conversation_copilot_insights`.
 * Strictly isolated from RAG knowledge_sources / knowledge_chunks.
 */
export async function ensureCopilotIndexes(db) {
  if (copilotIndexesReady) return;
  const col = db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS);
  await Promise.all([
    col.createIndex(
      { workspaceId: 1, conversationId: 1, messageId: 1 },
      { unique: true, name: "uniq_ws_conv_message_copilot" }
    ),
    col.createIndex(
      { workspaceId: 1, conversationId: 1, createdAt: -1 },
      { name: "idx_ws_conv_copilot_latest" }
    ),
    col.createIndex(
      { workspaceId: 1, insightId: 1 },
      { unique: true, name: "uniq_ws_insight_id" }
    ),
  ]);
  copilotIndexesReady = true;
}

/**
 * Strictly workspace-isolated MongoDB repository for Copilot insights & proposal traceability.
 */
export const copilotRepository = {
  async findByMessageId(db, workspaceId, conversationId, messageId) {
    const ws = assertWorkspaceId(workspaceId);
    if (!messageId) return null;
    return db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS).findOne(
      {
        workspaceId: ws,
        conversationId: String(conversationId || ""),
        messageId: String(messageId),
      },
      { projection: { _id: 0 } }
    );
  },

  async findByInsightId(db, workspaceId, conversationId, insightId) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS).findOne(
      {
        workspaceId: ws,
        conversationId: String(conversationId || ""),
        insightId: String(insightId || ""),
      },
      { projection: { _id: 0 } }
    );
  },

  async findLatestByConversation(db, workspaceId, conversationId) {
    const ws = assertWorkspaceId(workspaceId);
    return db
      .collection(RAG_COLLECTIONS.COPILOT_INSIGHTS)
      .find(
        { workspaceId: ws, conversationId: String(conversationId || "") },
        { projection: { _id: 0 } }
      )
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(1)
      .next();
  },

  async listByConversation(db, workspaceId, conversationId, limit = 10) {
    const ws = assertWorkspaceId(workspaceId);
    const safeLimit = Math.min(30, Math.max(1, Number(limit) || 10));
    return db
      .collection(RAG_COLLECTIONS.COPILOT_INSIGHTS)
      .find(
        { workspaceId: ws, conversationId: String(conversationId || "") },
        { projection: { _id: 0 } }
      )
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(safeLimit)
      .toArray();
  },

  async upsertInsight(db, doc) {
    const ws = assertWorkspaceId(doc.workspaceId);
    const now = new Date();
    const col = db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS);

    await col.updateOne(
      {
        workspaceId: ws,
        conversationId: String(doc.conversationId),
        messageId: String(doc.messageId),
      },
      {
        $set: {
          ...doc,
          workspaceId: ws,
          updatedAt: now,
        },
        $setOnInsert: {
          createdAt: now,
        },
      },
      { upsert: true }
    );
  },

  async updateInsightById(db, workspaceId, conversationId, insightId, setFields) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS).updateOne(
      {
        workspaceId: ws,
        conversationId: String(conversationId || ""),
        insightId: String(insightId || ""),
      },
      {
        $set: {
          ...setFields,
          updatedAt: new Date(),
        },
      }
    );
  },
};
