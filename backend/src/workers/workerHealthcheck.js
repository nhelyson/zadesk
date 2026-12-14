import Redis from "ioredis";
import { Prisma, PrismaClient } from "@prisma/client";

const REDIS_URL = process.env.REDIS_URL || "redis://redis:6379";
const HEARTBEAT_KEY = "zadesk:worker:heartbeat";
const MAX_HEARTBEAT_AGE_MS = 40_000;

async function check() {
  const redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    lazyConnect: true,
  });
  const prisma = new PrismaClient();

  try {
    // 1. Verify embedded Prisma Client matches required ticket lifecycle fields
    const ticketFields =
      Prisma.dmmf?.datamodel?.models?.find((m) => m.name === "Ticket")?.fields?.map((f) => f.name) || [];
    if (!ticketFields.includes("autoCloseAt") || !ticketFields.includes("handlingMode")) {
      throw new Error("Prisma Client DMMF in worker is outdated (missing autoCloseAt/handlingMode)");
    }

    // 2. Verify live Redis connectivity and fresh worker operational heartbeat
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error("Redis ping failed");
    }

    const rawHeartbeat = await redis.get(HEARTBEAT_KEY);
    if (!rawHeartbeat) {
      throw new Error("Worker operational heartbeat missing or expired in Redis");
    }

    let hb;
    try {
      hb = JSON.parse(rawHeartbeat);
    } catch {
      throw new Error("Worker heartbeat payload is malformed");
    }

    if (!hb.workersReady || hb.activeWorkers < hb.expectedWorkers) {
      throw new Error(`BullMQ workers not ready (${hb.activeWorkers}/${hb.expectedWorkers})`);
    }

    const ageMs = Date.now() - new Date(hb.updatedAt || 0).getTime();
    if (!Number.isFinite(ageMs) || ageMs > MAX_HEARTBEAT_AGE_MS) {
      throw new Error(`Worker heartbeat stale (${Math.round(ageMs / 1000)}s old)`);
    }

    if (hb.lastAutoCloseError) {
      throw new Error(`Ticket auto-close sweep failing: ${hb.lastAutoCloseError}`);
    }

    // 3. Verify live PostgreSQL connectivity
    await prisma.$queryRaw`SELECT 1`;

    await Promise.all([redis.quit().catch(() => {}), prisma.$disconnect().catch(() => {})]);
    process.exit(0);
  } catch (err) {
    console.error(`[zadesk-worker healthcheck] ${err.message}`);
    try {
      redis.disconnect();
    } catch {}
    await prisma.$disconnect().catch(() => {});
    process.exit(1);
  }
}

check();
