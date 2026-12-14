import { RAG_COLLECTIONS, VISION_ANALYSIS_STATUS } from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";

function assertWorkspaceId(workspaceId) {
  const clean = String(workspaceId || "").trim();
  if (!clean) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_ACCESS_DENIED,
      "workspaceId obligatoire pour toute opération d'analyse Vision (isolation multi-tenant).",
      400
    );
  }
  return clean;
}

let visionIndexesReady = false;

/**
 * Ensures indexes on `attachment_analyses` (strictly separated from RAG knowledge_sources / knowledge_chunks).
 */
export async function ensureVisionIndexes(db) {
  if (visionIndexesReady) return;
  const col = db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES);
  await Promise.all([
    col.createIndex(
      { workspaceId: 1, conversationId: 1, attachmentId: 1 },
      { unique: true, name: "uniq_ws_conv_attachment" }
    ),
    col.createIndex(
      { workspaceId: 1, conversationId: 1, checksum: 1 },
      { name: "idx_ws_conv_checksum" }
    ),
    col.createIndex(
      { workspaceId: 1, conversationId: 1, updatedAt: -1 },
      { name: "idx_ws_conv_updated" }
    ),
  ]);
  visionIndexesReady = true;
}

/**
 * Strictly workspace-isolated repository for conversation attachment Vision analyses.
 * NEVER touches `knowledge_sources` or `knowledge_chunks`.
 */
export const visionRepository = {
  async findByAttachmentId(db, workspaceId, conversationId, attachmentId) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES).findOne({
      workspaceId: ws,
      conversationId: String(conversationId || ""),
      attachmentId: String(attachmentId || ""),
    });
  },

  async findCompletedByChecksum(db, workspaceId, conversationId, checksum) {
    const ws = assertWorkspaceId(workspaceId);
    if (!checksum) return null;
    return db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES).findOne({
      workspaceId: ws,
      conversationId: String(conversationId || ""),
      checksum,
      status: VISION_ANALYSIS_STATUS.COMPLETED,
    });
  },

  async listByConversation(db, workspaceId, conversationId, limit = 50) {
    const ws = assertWorkspaceId(workspaceId);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    return db
      .collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES)
      .find(
        { workspaceId: ws, conversationId: String(conversationId || "") },
        { projection: { _id: 0 } }
      )
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .toArray();
  },

  /**
   * Atomically creates or claims an analysis record for `(workspaceId, conversationId, attachmentId)`
   * to prevent duplicate concurrent processing of the exact same attachment.
   */
  async upsertAnalysisState(db, doc) {
    const ws = assertWorkspaceId(doc.workspaceId);
    const now = new Date();
    const col = db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES);

    await col.updateOne(
      {
        workspaceId: ws,
        conversationId: String(doc.conversationId),
        attachmentId: String(doc.attachmentId),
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

  async updateAnalysisProgress(db, workspaceId, conversationId, attachmentId, fields) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES).updateOne(
      {
        workspaceId: ws,
        conversationId: String(conversationId),
        attachmentId: String(attachmentId),
      },
      {
        $set: {
          ...fields,
          updatedAt: new Date(),
        },
      }
    );
  },
};
