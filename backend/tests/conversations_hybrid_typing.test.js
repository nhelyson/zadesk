import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { ROLES } from "../src/security/permissions.js";
import { createSession } from "../src/services/sessionService.js";
import {
  setCustomerTyping,
  setAgentTyping,
  getCustomerTypingState,
  getPublicConversationTyping,
} from "../src/services/typingService.js";

function readSseUntil(url, headers = {}, matchFn, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let buffer = "";
      const timer = setTimeout(() => {
        res.destroy();
        reject(new Error(`SSE timeout after ${timeoutMs}ms. Received:\n${buffer}`));
      }, timeoutMs);

      res.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        if (matchFn(buffer)) {
          clearTimeout(timer);
          res.destroy();
          resolve({ status: res.statusCode, buffer });
        }
      });

      res.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    req.on("error", reject);
  });
}

describe("Conversations Hybrides — Typing Temps Réel, Pièces Jointes, Reply-To, Recherche & Pagination", () => {
  const ts = Date.now();
  const authCookie = (token) => `${COOKIE_NAME}=${token}`;

  let ws;
  let ownerUser;
  let agentAssigned;
  let agentReadOnly;
  let agentUnrelated;
  let tokOwner;
  let tokAssigned;
  let tokReadOnly;
  let tokUnrelated;

  let conversationId;
  let publicToken;
  let uploadedAgentFileName;
  let server;
  let baseUrl;

  const TINY_PNG_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  before(async () => {
    [ownerUser, agentAssigned, agentReadOnly, agentUnrelated] = await Promise.all([
      prisma.user.create({
        data: { email: `conv-hybrid-owner-${ts}@test.cg`, firstName: "Claire", lastName: "Patron", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `conv-hybrid-agent1-${ts}@test.cg`, firstName: "Koffi", lastName: "Conseiller", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `conv-hybrid-agent2-${ts}@test.cg`, firstName: "Nadia", lastName: "Lecture", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `conv-hybrid-agent3-${ts}@test.cg`, firstName: "Paul", lastName: "Externe", emailVerified: true },
      }),
    ]);

    ws = await prisma.workspace.create({
      data: {
        name: `Entreprise Hybrid ${ts}`,
        slug: `hybrid-sav-${ts}`,
        isPublic: true,
        memberships: {
          create: [
            { userId: ownerUser.id, role: ROLES.OWNER, status: "ACTIVE" },
            { userId: agentAssigned.id, role: ROLES.AGENT, status: "ACTIVE" },
            { userId: agentReadOnly.id, role: ROLES.AGENT, status: "ACTIVE" },
            { userId: agentUnrelated.id, role: ROLES.AGENT, status: "ACTIVE" },
          ],
        },
      },
    });

    const [sOwner, sAssigned, sReadOnly, sUnrelated] = await Promise.all([
      createSession(ownerUser.id),
      createSession(agentAssigned.id),
      createSession(agentReadOnly.id),
      createSession(agentUnrelated.id),
    ]);
    tokOwner = sOwner.sessionToken;
    tokAssigned = sAssigned.sessionToken;
    tokReadOnly = sReadOnly.sessionToken;
    tokUnrelated = sUnrelated.sessionToken;

    publicToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(publicToken).digest("hex");

    const conv = await prisma.conversation.create({
      data: {
        workspaceId: ws.id,
        customerName: "Jean Client",
        customerPhone: "+242068889900",
        customerEmail: "jean.client@example.cg",
        channel: "WEB_CHAT",
        status: "ACTIVE",
        assignedAgentId: agentAssigned.id,
        publicTokenHash: tokenHash,
      },
    });
    conversationId = conv.id;

    await prisma.conversationShare.create({
      data: {
        conversationId,
        agentId: agentReadOnly.id,
        sharedById: ownerUser.id,
        accessLevel: "READ_ONLY",
      },
    });

    // Seed 4 messages for pagination + search coverage
    for (let i = 1; i <= 4; i += 1) {
      await prisma.conversationMessage.create({
        data: {
          conversationId,
          senderType: i % 2 === 1 ? "CUSTOMER" : "AGENT_REPLY",
          senderId: i % 2 === 1 ? null : agentAssigned.id,
          senderName: i % 2 === 1 ? "Jean Client" : "Koffi Conseiller",
          content: i === 2 ? `Message historique ${i} motcle_facture_xyz` : `Message historique ${i}`,
          isInternalNote: false,
          createdAt: new Date(Date.now() - (5 - i) * 60_000),
        },
      });
    }

    await prisma.ticket.create({
      data: {
        workspaceId: ws.id,
        conversationId,
        reference: `ZAL-${ts.toString().slice(-5)}`,
        title: "Ticket SAV test",
        description: "Test liaison recherche",
        customerName: "Jean Client",
        priority: "MEDIUM",
        status: "OPEN",
        createdById: ownerUser.id,
      },
    });

    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      await fs.rm(path.join(process.cwd(), "uploads", "chat-attachments", conversationId), {
        recursive: true,
        force: true,
      });
    } catch {}
    if (ws) {
      await prisma.auditLog.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.workspace.delete({ where: { id: ws.id } });
    }
    const userIds = [ownerUser?.id, agentAssigned?.id, agentReadOnly?.id, agentUnrelated?.id].filter(Boolean);
    if (userIds.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
  });

  it("1. Bloque le typing client sans jeton valide (403) et le stream public sans jeton (403)", async () => {
    const resNoTok = await request(app)
      .post(`/api/public/companies/${ws.slug}/chat/${conversationId}/typing`)
      .send({ isTyping: true });
    assert.equal(resNoTok.status, 403);

    const resBadStream = await request(app)
      .get(`/api/public/companies/${ws.slug}/chat/${conversationId}/stream?token=invalid`);
    assert.equal(resBadStream.status, 403);
  });

  it("2. Client typing: expose customerTyping à l'agent, zéro écriture DB/AuditLog, effacé à l'envoi avec replyTo", async () => {
    const msgCountBefore = await prisma.conversationMessage.count({ where: { conversationId } });
    const auditCountBefore = await prisma.auditLog.count({ where: { workspaceId: ws.id } });

    const typingRes = await request(app)
      .post(`/api/public/companies/${ws.slug}/chat/${conversationId}/typing`)
      .set("x-conversation-token", publicToken)
      .send({ isTyping: true });
    assert.equal(typingRes.status, 200);
    assert.equal(typingRes.body.isTyping, true);

    const detailRes = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.conversation.customerTyping?.isTyping, true);

    // Vérifier qu'aucun AuditLog ni message n'a été créé pour une frappe
    const msgCountAfterTyping = await prisma.conversationMessage.count({ where: { conversationId } });
    const auditCountAfterTyping = await prisma.auditLog.count({ where: { workspaceId: ws.id } });
    assert.equal(msgCountAfterTyping, msgCountBefore);
    assert.equal(auditCountAfterTyping, auditCountBefore);

    const firstMessageId = detailRes.body.conversation.messages[0].id;
    const sendRes = await request(app)
      .post(`/api/public/companies/${ws.slug}/chat`)
      .set("x-conversation-token", publicToken)
      .send({
        conversationId,
        message: "Voici ma précision",
        replyTo: {
          id: firstMessageId,
          senderName: "Jean Client",
          preview: "Message historique 1",
        },
      });
    assert.ok([200, 201].includes(sendRes.status));
    assert.equal(sendRes.body.message.replyTo?.id, firstMessageId);

    const stateAfterSend = await getCustomerTypingState(conversationId);
    assert.equal(stateAfterSend.isTyping, false);
  });

  it("3. Agent typing: refuse AGENT non autorisé / READ_ONLY (403), autorise l'agent assigné, efface à l'envoi avec pièce jointe", async () => {
    const forbiddenUnrelated = await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/typing`)
      .set("Cookie", authCookie(tokUnrelated))
      .send({ isTyping: true });
    assert.equal(forbiddenUnrelated.status, 403);

    const forbiddenReadOnly = await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/typing`)
      .set("Cookie", authCookie(tokReadOnly))
      .send({ isTyping: true });
    assert.equal(forbiddenReadOnly.status, 403);

    const okTyping = await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/typing`)
      .set("Cookie", authCookie(tokAssigned))
      .send({ isTyping: true });
    assert.equal(okTyping.status, 200);
    assert.equal(okTyping.body.isTyping, true);

    const publicPoll = await request(app)
      .get(`/api/public/companies/${ws.slug}/chat/${conversationId}`)
      .set("x-conversation-token", publicToken);
    assert.equal(publicPoll.status, 200);
    assert.equal(publicPoll.body.typing.isEnterpriseTyping, true);
    assert.equal(publicPoll.body.typing.typingAgentName, "Un conseiller");
    assert.doesNotMatch(JSON.stringify(publicPoll.body), /Koffi/i);

    const targetMsg = publicPoll.body.messages[publicPoll.body.messages.length - 1];

    // Envoi agent avec image seule (sans texte) + replyTo
    const agentSend = await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/messages`)
      .set("Cookie", authCookie(tokAssigned))
      .send({
        content: "",
        attachments: [{ name: "preuve.png", type: "image/png", dataBase64: TINY_PNG_DATA_URL }],
        replyTo: { id: targetMsg.id, senderName: targetMsg.senderName, preview: targetMsg.content },
      });
    assert.equal(agentSend.status, 200);
    assert.equal(agentSend.body.message.attachments.length, 1);
    assert.equal(agentSend.body.message.replyTo?.id, targetMsg.id);

    const attUrl = agentSend.body.message.attachments[0].url;
    assert.ok(attUrl.includes("/agent/conversations/"), `URL corrigée attendue, reçu: ${attUrl}`);
    uploadedAgentFileName = agentSend.body.message.attachments[0].fileName;

    // Vérifie que l'URL de téléchargement agent répond 200
    const dlRes = await request(app).get(attUrl).set("Cookie", authCookie(tokAssigned));
    assert.equal(dlRes.status, 200);

    // Vérifie effacement automatique du typing agent après envoi
    const typingAfterSend = await getPublicConversationTyping(conversationId);
    assert.equal(typingAfterSend.isEnterpriseTyping, false);
  });

  it("4. Expiration TTL automatique des clés typing + recherche multi-champ + pagination progressive", async () => {
    await setCustomerTyping({ conversationId, customerName: "Jean Client", isTyping: true, ttlSeconds: 1 });
    await setAgentTyping({ conversationId, userId: agentAssigned.id, agentName: "Koffi", isTyping: true, ttlSeconds: 1 });
    assert.equal((await getCustomerTypingState(conversationId)).isTyping, true);
    assert.equal((await getPublicConversationTyping(conversationId)).isEnterpriseTyping, true);

    await new Promise((r) => setTimeout(r, 1250));
    assert.equal((await getCustomerTypingState(conversationId)).isTyping, false);
    assert.equal((await getPublicConversationTyping(conversationId)).isEnterpriseTyping, false);

    // Recherche par téléphone
    const byPhone = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations?search=${encodeURIComponent("068889900")}`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(byPhone.status, 200);
    assert.equal(byPhone.body.conversations.length, 1);

    // Recherche par référence ticket
    const refShort = `ZAL-${ts.toString().slice(-5)}`;
    const byTicket = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations?search=${encodeURIComponent(refShort)}`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(byTicket.status, 200);
    assert.equal(byTicket.body.conversations.length, 1);

    // Recherche par contenu d'un message
    const byMsg = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations?search=${encodeURIComponent("motcle_facture_xyz")}`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(byMsg.status, 200);
    assert.equal(byMsg.body.conversations.length, 1);

    // Pagination progressive (?limit=2 puis ?limit=2&beforeId=...)
    const page1 = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}?limit=2`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(page1.status, 200);
    assert.equal(page1.body.conversation.messages.length, 2);
    assert.equal(page1.body.conversation.hasMoreMessages, true);
    assert.ok(page1.body.conversation.totalMessagesCount >= 6);

    const oldestPage1Id = page1.body.conversation.messages[0].id;
    const page2 = await request(app)
      .get(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}?limit=2&beforeId=${oldestPage1Id}`)
      .set("Cookie", authCookie(tokAssigned));
    assert.equal(page2.status, 200);
    assert.equal(page2.body.conversation.messages.length, 2);
    assert.notEqual(page2.body.conversation.messages[0].id, oldestPage1Id);
  });

  it("5. Diffusion SSE en direct: /agent/pulse/stream reçoit le typing client et /public/.../stream reçoit typing + message agent", async () => {
    const agentSsePromise = readSseUntil(
      `${baseUrl}/api/workspaces/${ws.id}/agent/pulse/stream`,
      { Cookie: authCookie(tokAssigned) },
      (buf) => buf.includes("CONVERSATION_TYPING") && buf.includes('"actorType":"CUSTOMER"')
    );

    const publicSsePromise = readSseUntil(
      `${baseUrl}/api/public/companies/${ws.slug}/chat/${conversationId}/stream?token=${encodeURIComponent(publicToken)}`,
      {},
      (buf) => buf.includes("event: TYPING") && buf.includes("event: MESSAGE_CREATED") && buf.includes("Réponse SSE direct")
    );

    await new Promise((r) => setTimeout(r, 150));

    await request(app)
      .post(`/api/public/companies/${ws.slug}/chat/${conversationId}/typing`)
      .set("x-conversation-token", publicToken)
      .send({ isTyping: true });

    await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/typing`)
      .set("Cookie", authCookie(tokAssigned))
      .send({ isTyping: true });

    await request(app)
      .post(`/api/workspaces/${ws.id}/agent/conversations/${conversationId}/messages`)
      .set("Cookie", authCookie(tokAssigned))
      .send({ content: "Réponse SSE direct" });

    const [agentSse, publicSse] = await Promise.all([agentSsePromise, publicSsePromise]);
    assert.equal(agentSse.status, 200);
    assert.equal(publicSse.status, 200);
  });
});
