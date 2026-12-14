import Redis from "ioredis";
import fs from "fs/promises";
import path from "path";

const REDIS_URL = process.env.REDIS_URL || "redis://redis:6379";
const RAG_STORAGE_PATH = process.env.RAG_STORAGE_PATH || "/data/rag-docs";
const HEARTBEAT_KEY = "zadesk:rag-worker:heartbeat";

async function check() {
  const redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    lazyConnect: true,
  });

  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error("Redis ping failed");
    }

    const heartbeat = await redis.get(HEARTBEAT_KEY);
    if (!heartbeat) {
      throw new Error("RAG worker heartbeat missing or expired in Redis");
    }

    await fs.access(path.resolve(RAG_STORAGE_PATH));
    await redis.quit();
    process.exit(0);
  } catch (err) {
    console.error(`[rag-worker healthcheck] ${err.message}`);
    try {
      redis.disconnect();
    } catch {
      // ignore
    }
    process.exit(1);
  }
}

check();
