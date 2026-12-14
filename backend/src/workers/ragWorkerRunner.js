import { Worker, UnrecoverableError } from "bullmq";
import { createBullMQConnection, BULLMQ_PREFIX } from "../config/bullmqRedis.js";
import { QUEUE_NAMES } from "../queues/queueManager.js";
import { env, getRagEnvDiagnostics } from "../config/env.js";
import { closeMongoRag, getRagDb, getRagHealthStatus, RagUnavailableError } from "../config/mongoRag.js";
import { verifyRagStoragePermissions } from "../utils/ragStorage.js";
import { INGESTION_STAGES } from "../rag/ragConfig.js";
import { isRetryableRagError } from "../rag/ragErrors.js";
import { runDocumentIngestionPipeline } from "../rag/ingestionPipeline.js";
import {
  analyzeConversationAttachment,
  VISION_JOB_NAME,
} from "../rag/vision/visionAnalysisService.js";
import {
  COPILOT_JOB_NAME,
  runConversationCopilotAnalysis,
} from "../rag/copilot/copilotService.js";
import {
  COGNITIVE_EVENT_JOB_NAME,
  processCognitiveEvent,
} from "../rag/cognitive/cognitiveBrainService.js";
import {
  detectExplicitHumanRequest,
  executeControlledAutomation,
  isActiveWaitingRoomEligible,
  stripMessageMetadataComments,
} from "../rag/copilot/autoExecutionService.js";
import { COPILOT_AUTONOMY_MODES } from "../rag/ragConfig.js";
import { getWorkspaceAiAutomationConfig } from "../services/aiAutomationConfigService.js";
import { publishPublicChatEvent } from "../services/pulseEventService.js";
import { setAgentTyping } from "../services/typingService.js";
import { prisma } from "../lib/prisma.js";
import { cacheService } from "../cache/cacheService.js";
import { logger } from "../utils/logger.js";

export const RAG_HEARTBEAT_KEY = "zadesk:rag-worker:heartbeat";
const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_TTL_SEC = 35;

let ragWorker = null;
let heartbeatRedis = null;
let heartbeatTimer = null;
let isShuttingDown = false;

/**
 * Custom backoff strategy for RAG jobs:
 * - Honors Retry-After on HTTP 429 (Cloudflare Workers AI rate limits)
 * - Uses jittered exponential backoff for transient errors
 */
function ragBackoffStrategy(attemptsMade, _type, err) {
  if (err?.status === 429 && err?.retryAfterMs > 0) {
    return err.retryAfterMs;
  }
  const base = Math.min(Math.pow(2, Math.max(0, attemptsMade - 1)) * 3000, 60_000);
  return Math.round(base + Math.random() * 750);
}

/**
 * Processor for the dedicated `rag-ingestion` BullMQ queue.
 * Orchestrates INGEST_DOCUMENT -> EXTRACT_DOCUMENT -> CHUNK_DOCUMENT -> GENERATE_EMBEDDINGS -> INDEX_DOCUMENT.
 */
async function processRagJob(job) {
  const { name, data = {} } = job;
  const attempt = (job.attemptsMade || 0) + 1;
  const maxAttempts = job.opts?.attempts || 3;

  logger.info(`[Worker:RAG] Début job ${job.id} (${name}) tentative ${attempt}/${maxAttempts}`, {
    workspaceId: data.workspaceId || "system",
    sourceId: data.sourceId || null,
    targetVersion: data.targetVersion || null,
  });

  if (name === "rag.health_ping") {
    const ragHealth = await getRagHealthStatus();
    return {
      ok: true,
      jobId: job.id,
      ragHealth,
      timestamp: new Date().toISOString(),
    };
  }

  if (name === INGESTION_STAGES.INGEST_DOCUMENT) {
    if (!env.RAG_ENABLED) {
      throw new RagUnavailableError("RAG désactivé (RAG_ENABLED=false) : job différé.");
    }

    const { workspaceId, sourceId, jobId, targetVersion } = data;
    if (!workspaceId || !sourceId || !jobId || !targetVersion) {
      throw new UnrecoverableError("Payload de job RAG incomplet (workspaceId/sourceId/jobId/targetVersion).");
    }

    try {
      const db = await getRagDb();
      return await runDocumentIngestionPipeline(
        {
          db,
          workspaceId,
          sourceId,
          jobId,
          targetVersion,
          attempt,
          maxAttempts,
        },
        {
          onProgress: async (progress, stage) => {
            await job.updateProgress({ progress, stage }).catch(() => {});
          },
        }
      );
    } catch (err) {
      if (!isRetryableRagError(err)) {
        // Permanent error (corrupted file, unsupported format, SSRF blocked, empty doc) — do not retry
        throw new UnrecoverableError(err?.message || "Erreur permanente d'ingestion RAG.");
      }
      throw err;
    }
  }

  if (name === VISION_JOB_NAME) {
    if (!env.VISION_ENABLED) {
      return {
        skipped: true,
        reason: "VISION_DISABLED",
        attachmentId: data.attachmentId || null,
      };
    }

    const { workspaceId, conversationId, messageId, attachmentId, fileName, originalName, declaredMime, customerQuestion, confrontWithRag } = data;
    if (!workspaceId || !conversationId || !fileName) {
      throw new UnrecoverableError("Payload de job Vision incomplet (workspaceId/conversationId/fileName).");
    }

    try {
      return await analyzeConversationAttachment(
        {
          workspaceId,
          conversationId,
          messageId: messageId || null,
          attachmentId: attachmentId || null,
          fileName,
          originalName: originalName || fileName,
          declaredMime: declaredMime || "",
          customerQuestion: customerQuestion || "",
          confrontWithRag: Boolean(confrontWithRag && env.RAG_ENABLED),
        },
        {
          onProgress: async (progress, stage) => {
            await job.updateProgress({ progress, stage }).catch(() => {});
          },
        }
      );
    } catch (err) {
      if (!isRetryableRagError(err)) {
        throw new UnrecoverableError(err?.message || "Erreur permanente d'analyse Vision.");
      }
      throw err;
    }
  }

  if (name === COGNITIVE_EVENT_JOB_NAME) {
    const { workspaceId, conversationId, eventType } = data;
    if (!workspaceId || !conversationId || !eventType) {
      throw new UnrecoverableError("Payload COGNITIVE_EVENT incomplet (workspaceId/conversationId/eventType).");
    }
    const wsConfig = await getWorkspaceAiAutomationConfig(workspaceId).catch(() => null);
    return processCognitiveEvent({
      ...data,
      proactivityConfig: data.proactivityConfig || wsConfig?.proactivity,
      autonomyMode: data.autonomyMode || wsConfig?.autonomyMode || COPILOT_AUTONOMY_MODES.COPILOT,
    });
  }

  if (name === COPILOT_JOB_NAME) {
    if (!env.RAG_ENABLED && !env.VISION_ENABLED) {
      return {
        skipped: true,
        reason: "COPILOT_DISABLED",
        messageId: data.messageId || null,
      };
    }

    const { workspaceId, conversationId, messageId, customerMessage, conversationCategory, attachments } = data;
    if (!workspaceId || !conversationId || !messageId) {
      throw new UnrecoverableError("Payload de job Copilote incomplet (workspaceId/conversationId/messageId).");
    }

    const convLockKey = `zalisk:conv_ai_lock:${workspaceId}:${conversationId}`;
    return cacheService.withDistributedLock(
      convLockKey,
      { ttlMs: 45_000, waitTimeoutMs: 30_000, pollIntervalMs: 120 },
      async () => {
        let emittedTyping = false;
        let typingKeepAliveTimer = null;
        try {
          // Parallel pre-fetch: recent messages + workspace AI config + conversation state in 1 round-trip
          const [rawRecent, wsAiConfig, convState] = await Promise.all([
            prisma.conversationMessage
              .findMany({
                where: {
                  conversationId,
                  isInternalNote: false,
                },
                orderBy: { createdAt: "desc" },
                take: 10,
                select: {
                  id: true,
                  senderType: true,
                  senderName: true,
                  content: true,
                  createdAt: true,
                },
              })
              .catch(() => []),
            getWorkspaceAiAutomationConfig(workspaceId).catch(() => null),
            prisma.conversation
              .findFirst({
                where: { id: conversationId, workspaceId },
                select: {
                  status: true,
                  assignedAgentId: true,
                  aiPaused: true,
                  aiPausedReason: true,
                  aiAutoReplyCount: true,
                  aiClarificationCount: true,
                  aiDiagnosticSent: true,
                  aiSupervisionState: true,
                },
              })
              .catch(() => null),
          ]);

          const recentMessages = rawRecent.reverse().map((m) => ({
            id: m.id,
            senderType: m.senderType,
            senderName: m.senderName,
            content: stripMessageMetadataComments(m.content),
            createdAt: m.createdAt,
          }));

          // Pre-LLM freshness guard: if a newer CUSTOMER message already arrived for this conversation,
          // supersede this older job so only the latest consolidated state produces a reply.
          const customerMessages = recentMessages.filter((m) => m.senderType === "CUSTOMER");
          const latestCustomerMsg = customerMessages[customerMessages.length - 1] || null;
          const triggerMsg = customerMessages.find((m) => String(m.id) === String(messageId)) || null;
          if (
            latestCustomerMsg &&
            String(latestCustomerMsg.id) !== String(messageId) &&
            (!triggerMsg || new Date(latestCustomerMsg.createdAt).getTime() >= new Date(triggerMsg.createdAt).getTime())
          ) {
            logger.info(
              `[Worker:RAG] Job Copilote obsolète ignoré (${conversationId}, msg=${messageId} remplacé par ${latestCustomerMsg.id})`
            );
            return {
              skipped: true,
              reason: "SUPERSEDED_BY_NEWER_MESSAGE",
              messageId,
              supersededBy: latestCustomerMsg.id,
            };
          }

          const isAutoActiveOnThread =
            wsAiConfig?.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION &&
            !wsAiConfig?.automationGuards?.agentSuspended &&
            convState &&
            convState.status !== "RESOLVED" &&
            convState.status !== "CLOSED" &&
            (!convState.aiPaused || isActiveWaitingRoomEligible(convState));

          // Persistent Redis + SSE live typing indicator with 4s keep-alive so indicator never vanishes early
          if (isAutoActiveOnThread) {
            emittedTyping = true;
            const pushAiTyping = () => {
              setAgentTyping({
                conversationId,
                userId: "ai-assistant",
                agentName: "Assistant",
                isTyping: true,
                ttlSeconds: 12,
              }).catch(() => {});
              publishPublicChatEvent(conversationId, {
                type: "TYPING",
                isEnterpriseTyping: true,
                typingAgentName: "Assistant",
              }).catch(() => {});
            };
            pushAiTyping();
            typingKeepAliveTimer = setInterval(pushAiTyping, 4000);
          }

          // Only skip fallback triage draft when explicit human request or hard safety ceiling is already hit
          const maxTurns = wsAiConfig?.automationGuards?.maxConsecutiveAutoReplies ?? 6;
          const maxClarif = wsAiConfig?.automationGuards?.maxClarificationTurns ?? 2;
          const currentClarif = Number(convState?.aiClarificationCount || 0);
          const skipTriageDraft = Boolean(
            isAutoActiveOnThread &&
              (detectExplicitHumanRequest(customerMessage || "") ||
                Number(convState.aiAutoReplyCount || 0) >= maxTurns ||
                currentClarif >= maxClarif)
          );

          const insight = await runConversationCopilotAnalysis(
            {
              workspaceId,
              conversationId,
              messageId,
              jobId: job.id ? String(job.id) : null,
              customerMessage: customerMessage || "",
              conversationCategory: conversationCategory || null,
              attachments: Array.isArray(attachments) ? attachments : [],
              recentMessages,
              skipTriageDraft,
              clarificationCount: currentClarif,
            },
            {
              aiConfig: wsAiConfig || undefined,
              awaitCacheStore: false,
            }
          );

          // Execute Controlled Automation ONLY when enabled for this workspace (COPILOT mode is a strict no-op).
          // Retryable infrastructure failures are propagated to BullMQ so retries actually execute.
          let automationResult = null;
          if (insight && !insight.deduplicated) {
            try {
              automationResult = await executeControlledAutomation({
                workspaceId,
                conversationId,
                messageId,
                customerMessage: customerMessage || "",
                recentMessages,
                insight,
                wsAiConfig,
              });
            } catch (autoErr) {
              logger.warn(
                `[Worker:RAG] Erreur exécution Automatisation contrôlée (${conversationId}): ${autoErr.message}`
              );
              const isPermanentAutoError = autoErr?.retryable === false || (autoErr?.statusCode >= 400 && autoErr?.statusCode < 500);
              if (!isPermanentAutoError) {
                throw autoErr;
              }
            }
          }

          return {
            ...insight,
            automationResult,
          };
        } catch (err) {
          if (err?.code === "DISTRIBUTED_LOCK_TIMEOUT" || err?.retryable === true) {
            throw err;
          }
          if (!isRetryableRagError(err)) {
            throw new UnrecoverableError(err?.message || "Erreur permanente d'analyse Copilote.");
          }
          throw err;
        } finally {
          if (typingKeepAliveTimer) {
            clearInterval(typingKeepAliveTimer);
            typingKeepAliveTimer = null;
          }
          if (emittedTyping) {
            setAgentTyping({
              conversationId,
              userId: "ai-assistant",
              agentName: "Assistant",
              isTyping: false,
            }).catch(() => {});
            publishPublicChatEvent(conversationId, {
              type: "TYPING",
              isEnterpriseTyping: false,
              typingAgentName: null,
            }).catch(() => {});
          }
        }
      }
    );
  }

  throw new UnrecoverableError(`Type de job RAG inconnu : ${name}`);
}

async function publishHeartbeat() {
  if (!heartbeatRedis || isShuttingDown) return;
  try {
    const payload = JSON.stringify({
      pid: process.pid,
      queue: QUEUE_NAMES.RAG_INGESTION,
      ragEnabled: env.RAG_ENABLED,
      visionEnabled: env.VISION_ENABLED,
      updatedAt: new Date().toISOString(),
    });
    await heartbeatRedis.set(RAG_HEARTBEAT_KEY, payload, "EX", HEARTBEAT_TTL_SEC);
  } catch (err) {
    logger.warn(`[Worker:RAG] Échec publication heartbeat Redis: ${err.message}`);
  }
}

async function startRagWorker() {
  logger.info("=================================================");
  logger.info("[Zalisk:RagWorker] Démarrage du Worker RAG dédié");
  logger.info("=================================================");

  try {
    const diagnostics = getRagEnvDiagnostics();
    logger.info("[Zalisk:RagWorker] Diagnostics environnement (sans secrets)", diagnostics);

    // 1. Verify persistent storage and temporary directories are writable
    const storageInfo = await verifyRagStoragePermissions();
    logger.info("[Zalisk:RagWorker] Volumes de stockage RAG vérifiés", storageInfo);

    // 2. Non-blocking MongoDB RAG probe (an outage must NEVER crash-loop the worker)
    const mongoProbe = await getRagHealthStatus();
    logger.info("[Zalisk:RagWorker] État initial MongoDB RAG", mongoProbe);

    // 3. Dedicated BullMQ connection & worker on isolated queue `rag-ingestion`
    const workerConnection = createBullMQConnection("worker-rag-ingestion");
    heartbeatRedis = createBullMQConnection("worker-rag-heartbeat");

    ragWorker = new Worker(QUEUE_NAMES.RAG_INGESTION, processRagJob, {
      connection: workerConnection,
      prefix: BULLMQ_PREFIX,
      concurrency: Math.max(1, env.RAG_WORKER_CONCURRENCY || 2),
      lockDuration: 180_000,
      maxStalledCount: 2,
      settings: {
        backoffStrategies: {
          ragBackoff: ragBackoffStrategy,
        },
      },
    });

    ragWorker.on("completed", (job, result) => {
      logger.info("[Worker:RAG] Job complété", {
        jobId: job.id,
        jobName: job.name,
        workspaceId: job.data?.workspaceId,
        sourceId: job.data?.sourceId,
        chunkCount: result?.chunkCount,
      });
    });

    ragWorker.on("failed", (job, err) => {
      logger.warn(
        `[Worker:RAG] Job échoué (tentative ${job?.attemptsMade}/${job?.opts?.attempts || 3}): ${err.message}`,
        {
          jobId: job?.id,
          jobName: job?.name,
          workspaceId: job?.data?.workspaceId,
          sourceId: job?.data?.sourceId,
          code: err?.code,
        }
      );
    });

    ragWorker.on("stalled", (jobId) => {
      logger.warn(`[Worker:RAG] Job bloqué détecté (stalled), reprise automatique BullMQ`, { jobId });
    });

    ragWorker.on("error", (err) => {
      logger.warn(`[Worker:RAG] Erreur interne worker (isolée du métier): ${err.message}`);
    });

    await ragWorker.waitUntilReady();

    await publishHeartbeat();
    heartbeatTimer = setInterval(publishHeartbeat, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    logger.info(
      `[Zalisk:RagWorker] Actif sur la file "${QUEUE_NAMES.RAG_INGESTION}" (concurrence=${Math.max(1, env.RAG_WORKER_CONCURRENCY || 2)}).`
    );
  } catch (err) {
    logger.error(`[Zalisk:RagWorker] Échec critique de démarrage: ${err.message}`, err);
    process.exit(1);
  }
}

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`[Zalisk:RagWorker] Signal ${signal} reçu. Arrêt gracieux...`);

  try {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (ragWorker) await ragWorker.close();
    if (heartbeatRedis) {
      await heartbeatRedis.del(RAG_HEARTBEAT_KEY).catch(() => {});
      await heartbeatRedis.quit().catch(() => {});
    }
    await closeMongoRag();
    await prisma.$disconnect().catch(() => {});
    logger.info("[Zalisk:RagWorker] Arrêt gracieux terminé.");
    process.exit(0);
  } catch (err) {
    logger.error(`[Zalisk:RagWorker] Erreur arrêt gracieux: ${err.message}`, err);
    process.exit(1);
  }
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

startRagWorker();
