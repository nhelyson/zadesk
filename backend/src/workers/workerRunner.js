import { createTicketWorker } from "./ticketWorker.js";
import { createNotificationWorker } from "./notificationWorker.js";
import { createMaintenanceWorker } from "./maintenanceWorker.js";
import { createMetricsWorker } from "./metricsWorker.js";
import { relayAllPendingAuditEvents } from "../services/auditRelayService.js";
import { processAutoCloseTickets } from "../services/ticketLifecycleService.js";
import { createBullMQConnection } from "../config/bullmqRedis.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";

export const WORKER_HEARTBEAT_KEY = "zadesk:worker:heartbeat";
const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_TTL_SEC = 35;

const workers = [];
let isShuttingDown = false;
let autoCloseTimer = null;
let heartbeatTimer = null;
let heartbeatRedis = null;
let lastAutoCloseRunAt = null;
let lastAutoCloseError = null;
let workersReady = false;

async function writeOperationalHeartbeat() {
  if (isShuttingDown || !heartbeatRedis || !workersReady) return;
  try {
    // Verify real DB responsiveness before declaring operational heartbeat
    await prisma.$queryRaw`SELECT 1`;
    const activeCount = workers.filter((w) => w && !w.closing).length;
    if (activeCount < workers.length) {
      return;
    }

    const payload = JSON.stringify({
      pid: process.pid,
      workersReady,
      activeWorkers: activeCount,
      expectedWorkers: workers.length,
      lastAutoCloseRunAt,
      lastAutoCloseError,
      updatedAt: new Date().toISOString(),
    });
    await heartbeatRedis.set(WORKER_HEARTBEAT_KEY, payload, "EX", HEARTBEAT_TTL_SEC);
  } catch (err) {
    logger.warn(`[Zadesk:WorkerRunner] Échec écriture heartbeat opérationnel: ${err.message}`);
  }
}

async function startWorkers() {
  logger.info("=================================================");
  logger.info("[Zadesk:WorkerRunner] Démarrage des Workers BullMQ");
  logger.info("=================================================");

  try {
    const ticketWorker = createTicketWorker();
    const notificationWorker = createNotificationWorker();
    const maintenanceWorker = createMaintenanceWorker();
    const metricsWorker = createMetricsWorker();

    workers.push(ticketWorker, notificationWorker, maintenanceWorker, metricsWorker);

    // Wait for all workers to be fully ready
    await Promise.all(workers.map((w) => w.waitUntilReady()));
    workersReady = true;

    heartbeatRedis = createBullMQConnection("worker-heartbeat");

    // Relais initial des événements d'audit restés en attente avant crash/redémarrage
    relayAllPendingAuditEvents().catch((err) => {
      logger.warn(`[Zadesk:WorkerRunner] Relais audit initial échoué: ${err.message}`);
    });

    // Balayage périodique (60s) de clôture automatique configurable des tickets résolus
    const runAutoCloseSweep = async () => {
      if (isShuttingDown) return;
      try {
        await processAutoCloseTickets();
        lastAutoCloseRunAt = new Date().toISOString();
        lastAutoCloseError = null;
      } catch (err) {
        lastAutoCloseError = err.message || "AUTO_CLOSE_SWEEP_ERROR";
        logger.warn(`[Zadesk:WorkerRunner] Balayage clôture auto tickets échoué: ${err.message}`);
      }
    };

    await runAutoCloseSweep();
    autoCloseTimer = setInterval(runAutoCloseSweep, 60_000);

    await writeOperationalHeartbeat();
    heartbeatTimer = setInterval(writeOperationalHeartbeat, HEARTBEAT_INTERVAL_MS);

    logger.info(`[Zadesk:WorkerRunner] ${workers.length} workers BullMQ actifs et prêts à consommer les tâches.`);
  } catch (err) {
    logger.error(`[Zadesk:WorkerRunner] Échec d'initialisation des workers: ${err.message}`, err);
    process.exit(1);
  }
}

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`[Zadesk:WorkerRunner] Signal ${signal} reçu. Arrêt gracieux des workers...`);

  try {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (autoCloseTimer) {
      clearInterval(autoCloseTimer);
      autoCloseTimer = null;
    }
    if (heartbeatRedis) {
      await heartbeatRedis.del(WORKER_HEARTBEAT_KEY).catch(() => {});
      await heartbeatRedis.quit().catch(() => {});
      heartbeatRedis = null;
    }
    // Stop accepting new jobs and wait for active jobs to finish
    await Promise.all(workers.map((w) => w.close()));
    logger.info("[Zadesk:WorkerRunner] Tous les workers BullMQ ont été arrêtés.");

    // Disconnect Prisma database client
    await prisma.$disconnect();
    logger.info("[Zadesk:WorkerRunner] Connexion PostgreSQL Prisma fermée.");

    process.exit(0);
  } catch (err) {
    logger.error(`[Zadesk:WorkerRunner] Erreur lors de l'arrêt gracieux: ${err.message}`, err);
    process.exit(1);
  }
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// Start workers immediately when script is executed
startWorkers();
