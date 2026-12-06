import { getRedisClient, isRedisReady } from "../config/redis.js";

const TYPING_TTL_SEC = 8;
const AGENT_SET_TTL_SEC = 20;

// Fallback mémoire locale si Redis est momentanément indisponible
const memoryCustomerTyping = new Map(); // conversationId -> { customerName, expiresAt }
const memoryAgentTyping = new Map(); // conversationId -> Map<userId, { agentName, expiresAt }>

function customerTypingKey(conversationId) {
  return `zadesk:typing:conv:${conversationId}:customer`;
}

function agentTypingKey(conversationId, userId) {
  return `zadesk:typing:conv:${conversationId}:agent:${userId}`;
}

function agentTypingIndexKey(conversationId) {
  return `zadesk:typing:conv:${conversationId}:agents`;
}

export async function setCustomerTyping({
  conversationId,
  customerName = "Client",
  isTyping = true,
  ttlSeconds = TYPING_TTL_SEC,
}) {
  if (!conversationId) return;
  const now = Date.now();
  const ttl = Math.max(1, Number(ttlSeconds) || TYPING_TTL_SEC);

  if (!isTyping) {
    memoryCustomerTyping.delete(conversationId);
    if (isRedisReady()) {
      await getRedisClient().del(customerTypingKey(conversationId)).catch(() => {});
    }
    return;
  }

  const payload = {
    customerName: String(customerName || "Client").slice(0, 80),
    startedAt: now,
  };
  memoryCustomerTyping.set(conversationId, { ...payload, expiresAt: now + ttl * 1000 });

  if (isRedisReady()) {
    try {
      await getRedisClient().set(
        customerTypingKey(conversationId),
        JSON.stringify(payload),
        "EX",
        ttl
      );
    } catch {}
  }
}

export async function setAgentTyping({
  conversationId,
  userId,
  agentName = "Conseiller SAV",
  isTyping = true,
  ttlSeconds = TYPING_TTL_SEC,
}) {
  if (!conversationId || !userId) return;
  const now = Date.now();
  const ttl = Math.max(1, Number(ttlSeconds) || TYPING_TTL_SEC);

  if (!memoryAgentTyping.has(conversationId)) {
    memoryAgentTyping.set(conversationId, new Map());
  }
  const convMap = memoryAgentTyping.get(conversationId);

  if (!isTyping) {
    convMap.delete(userId);
    if (convMap.size === 0) memoryAgentTyping.delete(conversationId);
    if (isRedisReady()) {
      try {
        const redis = getRedisClient();
        await redis
          .multi()
          .del(agentTypingKey(conversationId, userId))
          .srem(agentTypingIndexKey(conversationId), userId)
          .exec();
      } catch {}
    }
    return;
  }

  const payload = {
    userId,
    agentName: String(agentName || "Conseiller SAV").slice(0, 80),
    startedAt: now,
  };
  convMap.set(userId, { ...payload, expiresAt: now + ttl * 1000 });

  if (isRedisReady()) {
    try {
      const redis = getRedisClient();
      await redis
        .multi()
        .set(agentTypingKey(conversationId, userId), JSON.stringify(payload), "EX", ttl)
        .sadd(agentTypingIndexKey(conversationId), userId)
        .expire(agentTypingIndexKey(conversationId), AGENT_SET_TTL_SEC)
        .exec();
    } catch {}
  }
}

export async function getCustomerTypingState(conversationId) {
  if (!conversationId) return { isTyping: false };
  const now = Date.now();

  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().get(customerTypingKey(conversationId));
      if (!raw) return { isTyping: false };
      const parsed = JSON.parse(raw);
      return {
        isTyping: true,
        customerName: parsed.customerName || "Client",
        startedAt: parsed.startedAt || now,
      };
    } catch {}
  }

  const mem = memoryCustomerTyping.get(conversationId);
  if (!mem || mem.expiresAt <= now) {
    memoryCustomerTyping.delete(conversationId);
    return { isTyping: false };
  }
  return {
    isTyping: true,
    customerName: mem.customerName,
    startedAt: mem.startedAt,
  };
}

export async function getPublicConversationTyping(conversationId) {
  if (!conversationId) return { isEnterpriseTyping: false, typingAgentName: null };
  const now = Date.now();

  if (isRedisReady()) {
    try {
      const redis = getRedisClient();
      const idxKey = agentTypingIndexKey(conversationId);
      const userIds = await redis.smembers(idxKey);
      if (!userIds || userIds.length === 0) {
        return { isEnterpriseTyping: false, typingAgentName: null };
      }
      const keys = userIds.map((uid) => agentTypingKey(conversationId, uid));
      const vals = await redis.mget(...keys);
      const stale = [];
      let activeAgent = null;
      vals.forEach((raw, idx) => {
        if (!raw) {
          stale.push(userIds[idx]);
          return;
        }
        if (!activeAgent) {
          try {
            activeAgent = JSON.parse(raw);
          } catch {}
        }
      });
      if (stale.length > 0) {
        redis.srem(idxKey, ...stale).catch(() => {});
      }
      if (activeAgent) {
        return {
          isEnterpriseTyping: true,
          typingAgentName: activeAgent.agentName || null,
        };
      }
      return { isEnterpriseTyping: false, typingAgentName: null };
    } catch {}
  }

  const convMap = memoryAgentTyping.get(conversationId);
  if (!convMap) return { isEnterpriseTyping: false, typingAgentName: null };
  for (const [uid, entry] of convMap.entries()) {
    if (entry.expiresAt <= now) {
      convMap.delete(uid);
    } else {
      return {
        isEnterpriseTyping: true,
        typingAgentName: entry.agentName || null,
      };
    }
  }
  return { isEnterpriseTyping: false, typingAgentName: null };
}
