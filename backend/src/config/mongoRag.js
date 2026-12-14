import { MongoClient } from "mongodb";
import { env } from "./env.js";
import { logger } from "../utils/logger.js";

/**
 * Controlled domain error raised whenever the RAG subsystem is disabled,
 * circuit-broken, or temporarily unreachable. Core conversations must never
 * crash or return 500 when this error is caught.
 */
export class RagUnavailableError extends Error {
  constructor(message = "Le service RAG est temporairement indisponible.", cause = null) {
    super(message);
    this.name = "RagUnavailableError";
    this.code = "RAG_UNAVAILABLE";
    this.status = 503;
    this.statusCode = 503;
    if (cause) this.cause = cause;
  }
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

let client = null;
let connectPromise = null;

const circuit = {
  state: "CLOSED", // CLOSED | OPEN | HALF_OPEN
  failures: 0,
  openedAt: 0,
  lastError: null,
};

function recordSuccess() {
  circuit.state = "CLOSED";
  circuit.failures = 0;
  circuit.openedAt = 0;
  circuit.lastError = null;
}

function recordFailure(err) {
  circuit.failures += 1;
  circuit.lastError = err?.message || "MongoDB RAG error";
  if (circuit.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuit.state = "OPEN";
    circuit.openedAt = Date.now();
    logger.warn(
      `[MongoRAG] Circuit breaker OUVERT après ${circuit.failures} échecs consécutifs (${circuit.lastError})`
    );
  }
}

function assertCircuitAllowsAttempt() {
  if (circuit.state !== "OPEN") return;
  const elapsed = Date.now() - circuit.openedAt;
  if (elapsed >= CIRCUIT_COOLDOWN_MS) {
    circuit.state = "HALF_OPEN";
    return;
  }
  throw new RagUnavailableError(
    `Service RAG en mode dégradé (nouvelle tentative dans ${Math.ceil((CIRCUIT_COOLDOWN_MS - elapsed) / 1000)}s).`
  );
}

/**
 * Lazily connects to the dedicated MongoDB RAG replica set.
 * Never invoked eagerly at Express boot so core conversations remain 100% isolated.
 *
 * @param {{ bypassFeatureFlag?: boolean }} [options]
 * @returns {Promise<import("mongodb").MongoClient>}
 */
export async function getMongoRagClient(options = {}) {
  const { bypassFeatureFlag = false } = options;

  if (!bypassFeatureFlag && !env.RAG_ENABLED) {
    throw new RagUnavailableError("Le module RAG est désactivé (RAG_ENABLED=false).");
  }

  if (!env.MONGODB_RAG_URI) {
    throw new RagUnavailableError("Configuration MONGODB_RAG_URI absente.");
  }

  assertCircuitAllowsAttempt();

  if (client) {
    return client;
  }

  if (!connectPromise) {
    const newClient = new MongoClient(env.MONGODB_RAG_URI, {
      appName: "zalisk-rag",
      maxPoolSize: 10,
      minPoolSize: 0,
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
      socketTimeoutMS: 5000,
      retryWrites: true,
      retryReads: true,
    });

    connectPromise = newClient
      .connect()
      .then(() => {
        client = newClient;
        recordSuccess();
        logger.info(`[MongoRAG] Connexion lazy établie vers la base "${env.MONGO_RAG_DB}".`);
        return client;
      })
      .catch(async (err) => {
        recordFailure(err);
        try {
          await newClient.close();
        } catch {
          // ignore close errors on failed connect
        }
        throw new RagUnavailableError("Impossible de joindre MongoDB RAG.", err);
      })
      .finally(() => {
        connectPromise = null;
      });
  }

  return connectPromise;
}

/**
 * Returns the isolated RAG database handle.
 * @param {{ bypassFeatureFlag?: boolean }} [options]
 * @returns {Promise<import("mongodb").Db>}
 */
export async function getRagDb(options = {}) {
  const mongoClient = await getMongoRagClient(options);
  return mongoClient.db(env.MONGO_RAG_DB);
}

/**
 * Executes a RAG database operation guarded by the circuit breaker and short timeouts.
 * @template T
 * @param {(db: import("mongodb").Db) => Promise<T>} fn
 * @param {{ bypassFeatureFlag?: boolean }} [options]
 * @returns {Promise<T>}
 */
export async function withRagDb(fn, options = {}) {
  try {
    const db = await getRagDb(options);
    const result = await fn(db);
    recordSuccess();
    return result;
  } catch (err) {
    if (err instanceof RagUnavailableError) {
      throw err;
    }
    recordFailure(err);
    throw new RagUnavailableError("Opération MongoDB RAG interrompue.", err);
  }
}

/**
 * Non-blocking health check used by /api/health.
 * Never throws and never causes /api/health to return 503.
 */
export async function getRagHealthStatus() {
  if (!env.RAG_ENABLED) {
    return {
      enabled: false,
      status: "disabled",
      circuit: circuit.state,
    };
  }

  if (!env.MONGODB_RAG_URI) {
    return {
      enabled: true,
      status: "unconfigured",
      circuit: circuit.state,
    };
  }

  if (circuit.state === "OPEN" && Date.now() - circuit.openedAt < CIRCUIT_COOLDOWN_MS) {
    return {
      enabled: true,
      status: "unavailable",
      circuit: circuit.state,
    };
  }

  try {
    const db = await getRagDb();
    await db.command({ ping: 1 }, { maxTimeMS: 2000 });
    recordSuccess();
    return {
      enabled: true,
      status: "connected",
      circuit: circuit.state,
    };
  } catch {
    return {
      enabled: true,
      status: "unavailable",
      circuit: circuit.state,
    };
  }
}

/**
 * Graceful shutdown helper for Express server and RAG worker.
 */
export async function closeMongoRag() {
  if (!client) return;
  const toClose = client;
  client = null;
  try {
    await toClose.close();
    logger.info("[MongoRAG] Connexion MongoDB RAG fermée proprement.");
  } catch (err) {
    logger.warn(`[MongoRAG] Erreur lors de la fermeture MongoDB RAG: ${err.message}`);
  }
}
