import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { createSession } from "../src/services/sessionService.js";
import { processAutoCloseTickets } from "../src/services/ticketLifecycleService.js";

function authCookie(token) {
  return `${COOKIE_NAME}=${token}`;
}

function extractTokenFromPath(trackingPath) {
  const m = String(trackingPath || "").match(/[?&]t=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

describe("GESTION DES TICKETS ZALISK — Validation E2E des 17 critères d'acceptation", () => {
  const suffix = `tkt-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let wsA;
  let wsB;
  let ownerA;
  let agentA1;
  let agentA2;
  let ownerB;
  let tokOwnerA;
  let tokAgentA1;
  let tokAgentA2;
  let tokOwnerB;

  let estA1;
  let estA2;
  let estB1;

  let convSimple;
  let convActionable;

  let ticket1;
  let ticket1Token;
  let ticket2;
  let ticketAutoClose;

  before(async () => {
    [ownerA, agentA1, agentA2, ownerB] = await Promise.all([
      prisma.user.create({
        data: {
          email: `owner-a-${suffix}@zalisk.test`,
          firstName: "Aline",
          lastName: "Superviseur",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `agent-a1-${suffix}@zalisk.test`,
          firstName: "Bruno",
          lastName: "ConseillerUn",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `agent-a2-${suffix}@zalisk.test`,
          firstName: "Celine",
          lastName: "ConseillerDeux",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `owner-b-${suffix}@zalisk.test`,
          firstName: "David",
          lastName: "AutreEntreprise",
          emailVerified: true,
        },
      }),
    ]);

    wsA = await prisma.workspace.create({
      data: {
        name: `Entreprise Alpha ${suffix}`,
        slug: `alpha-${suffix}`,
        memberships: {
          create: [
            { userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
            { userId: agentA1.id, role: "AGENT", status: "ACTIVE" },
            { userId: agentA2.id, role: "AGENT", status: "ACTIVE" },
          ],
        },
      },
    });

    wsB = await prisma.workspace.create({
      data: {
        name: `Entreprise Beta ${suffix}`,
        slug: `beta-${suffix}`,
        memberships: {
          create: [{ userId: ownerB.id, role: "OWNER", status: "ACTIVE" }],
        },
      },
    });

    [estA1, estA2, estB1] = await Promise.all([
      prisma.establishment.create({
        data: {
          workspaceId: wsA.id,
          name: "Agence Centre-Ville",
          city: "Brazzaville",
          address: "12 Avenue de la Paix",
          phone: "+242061112233",
          openingHours: "Lun-Sam 08h-18h",
          isActive: true,
          isPublic: true,
        },
      }),
      prisma.establishment.create({
        data: {
          workspaceId: wsA.id,
          name: "Agence Pointe-Noire",
          city: "Pointe-Noire",
          address: "45 Boulevard Loango",
          phone: "+242064445566",
          openingHours: "Lun-Ven 08h30-17h30",
          isActive: true,
          isPublic: true,
        },
      }),
      prisma.establishment.create({
        data: {
          workspaceId: wsB.id,
          name: "Agence Beta Externe",
          city: "Kinshasa",
          address: "99 Avenue Externe",
          isActive: true,
          isPublic: true,
        },
      }),
    ]);

    const [sOwnerA, sA1, sA2, sOwnerB] = await Promise.all([
      createSession(ownerA.id),
      createSession(agentA1.id),
      createSession(agentA2.id),
      createSession(ownerB.id),
    ]);
    tokOwnerA = sOwnerA.sessionToken;
    tokAgentA1 = sA1.sessionToken;
    tokAgentA2 = sA2.sessionToken;
    tokOwnerB = sOwnerB.sessionToken;

    // Conversation 1: simple informational question (must NOT propose a ticket)
    convSimple = await prisma.conversation.create({
      data: {
        workspaceId: wsA.id,
        customerName: "Client Curieux",
        customerEmail: `curieux-${suffix}@client.test`,
        status: "ACTIVE",
        assignedAgentId: agentA1.id,
        messages: {
          create: [
            {
              senderType: "CUSTOMER",
              senderName: "Client Curieux",
              content: "Bonjour, quels sont vos horaires d'ouverture et votre adresse ?",
            },
          ],
        },
      },
    });

    // Conversation 2: actionable defect problem (must PROPOSE_NEW, never auto-create)
    convActionable = await prisma.conversation.create({
      data: {
        workspaceId: wsA.id,
        customerName: "Jean Mbemba",
        customerPhone: "+242069998877",
        customerEmail: `jean-${suffix}@client.test`,
        status: "ACTIVE",
        assignedAgentId: agentA1.id,
        messages: {
          create: [
            {
              senderType: "CUSTOMER",
              senderName: "Jean Mbemba",
              content:
                "Bonjour, le décodeur livré avec ma commande CMD-4092 est défectueux, il ne s'allume plus du tout depuis hier.",
            },
          ],
        },
      },
    });
  });

  after(async () => {
    const wsIds = [wsA?.id, wsB?.id].filter(Boolean);
    const userIds = [ownerA?.id, agentA1?.id, agentA2?.id, ownerB?.id].filter(Boolean);
    if (wsIds.length > 0) {
      await prisma.workspaceNotification.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.ticketActivity.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticketAssignment.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticketShare.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticket.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.conversationMessage.deleteMany({ where: { conversation: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.conversation.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.establishment.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.membership.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: { in: wsIds } } }).catch(() => {});
    }
    if (userIds.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  });

  it("1-2. Demande simple -> pas de ticket ; problème avéré -> proposition IA sans création automatique", async () => {
    const simpleRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/conversations/${convSimple.id}/copilot`)
      .set("Cookie", authCookie(tokAgentA1));

    assert.equal(simpleRes.status, 200);
    const simpleProp = simpleRes.body?.ticketProposal || simpleRes.body?.data?.ticketProposal;
    assert.ok(simpleProp, "ticketProposal doit être retourné par le Copilote");
    assert.equal(simpleProp.action, "NONE", "Une demande d'horaires/adresse ne doit pas proposer de ticket");

    const actRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/copilot`)
      .set("Cookie", authCookie(tokAgentA1));

    assert.equal(actRes.status, 200);
    const prop = actRes.body?.ticketProposal || actRes.body?.data?.ticketProposal;
    assert.equal(prop.action, "PROPOSE_NEW");
    assert.equal(prop.requiresHumanValidation, true);
    assert.ok(prop.draft?.title, "Le brouillon doit proposer un titre");
    assert.ok(prop.draft?.description, "Le brouillon doit proposer une description");
    assert.ok(Array.isArray(prop.draft?.collectedInfo) && prop.draft.collectedInfo.length > 0);
    assert.ok(
      prop.draft.collectedInfo.some((line) => line.includes("CMD-4092")),
      "La référence commande CMD-4092 doit être extraite"
    );

    // Verify zero auto-creation in PostgreSQL
    const countInDb = await prisma.ticket.count({ where: { workspaceId: wsA.id } });
    assert.equal(countInDb, 0, "L'IA ne doit jamais créer le ticket automatiquement");
  });

  it("3-5. Validation humaine, réutilisation anti-doublon et tickets multiples sur une même conversation", async () => {
    // Agent validates and creates ticket 1 from conversation
    const createRes = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/ticket`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({
        title: "Décodeur défectueux commande CMD-4092",
        description: "Le décodeur livré sur CMD-4092 ne s'allume plus.",
        category: "SAV Produit / Panne",
        priority: "HIGH",
        handlingMode: "REMOTE",
        sourceOrigin: "AI_PROPOSED",
      });

    assert.ok([200, 201].includes(createRes.status), `Expected 200/201, got ${createRes.status}`);
    ticket1 = createRes.body?.ticket || createRes.body?.data?.ticket;
    assert.ok(ticket1?.id);
    assert.equal(ticket1.sourceOrigin, "AI_PROPOSED");
    assert.equal(ticket1.conversationId, convActionable.id);
    assert.ok(ticket1.trackingPath, "Un lien de suivi sécurisé doit être généré");
    assert.equal(ticket1.qrPayload, `zalisk:ticket:${ticket1.reference}`);
    ticket1Token = extractTokenFromPath(ticket1.trackingPath);
    assert.ok(ticket1Token && ticket1Token.length >= 20);

    // Customer sends follow-up about the SAME defect -> AI must suggest REUSE_EXISTING
    await prisma.conversationMessage.create({
      data: {
        conversationId: convActionable.id,
        senderType: "CUSTOMER",
        senderName: "Jean Mbemba",
        content: "Le décodeur défectueux de ma commande CMD-4092 ne s'allume toujours pas malgré le redémarrage.",
      },
    });

    const reuseRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/copilot`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(reuseRes.status, 200);
    const reuseProp = reuseRes.body?.ticketProposal || reuseRes.body?.data?.ticketProposal;
    assert.equal(reuseProp?.action, "REUSE_EXISTING");
    assert.equal(reuseProp?.existingTicket?.id, ticket1.id);

    // Customer raises a SECOND distinct problem (double payment) -> AI must propose a NEW ticket
    await prisma.conversationMessage.create({
      data: {
        conversationId: convActionable.id,
        senderType: "CUSTOMER",
        senderName: "Jean Mbemba",
        content: "Par ailleurs, j'ai constaté un double prélèvement sur mon paiement mobile money de 25000 FCFA.",
      },
    });

    const secondPropRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/copilot`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(secondPropRes.status, 200);
    const secondProp = secondPropRes.body?.ticketProposal || secondPropRes.body?.data?.ticketProposal;
    assert.equal(secondProp?.action, "PROPOSE_NEW");

    const createRes2 = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/ticket`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({
        title: "Double prélèvement paiement mobile money",
        description: "Client débité deux fois de 25 000 FCFA.",
        category: "Paiement / Facturation",
        priority: "URGENT",
        handlingMode: "REMOTE",
        sourceOrigin: "AI_PROPOSED",
      });
    assert.ok([200, 201].includes(createRes2.status), `Expected 200/201, got ${createRes2.status}`);
    ticket2 = createRes2.body?.ticket || createRes2.body?.data?.ticket;
    assert.ok(ticket2?.id && ticket2.id !== ticket1.id);
    assert.equal(ticket2.conversationId, convActionable.id);
  });

  it("6-7. Transfert traçable (motif obligatoire + résumé) et partage READ_ONLY / CONTRIBUTE avec révocation", async () => {
    // Reassign WITHOUT reason -> 400
    const badTransfer = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/reassign`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({ newAgentId: agentA2.id, reason: "   " });
    assert.equal(badTransfer.status, 400, "Un transfert sans motif doit être refusé");

    // Reassign WITH mandatory reason + handoffSummary -> 200
    const okTransfer = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/reassign`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({
        newAgentId: agentA2.id,
        reason: "Escalade technique décodeur",
        handoffSummary: "Alimentation vérifiée, remplacement matériel à prévoir en agence.",
      });
    assert.equal(okTransfer.status, 200);

    const dbTicket = await prisma.ticket.findUnique({
      where: { id: ticket1.id },
      include: { assignments: { orderBy: { createdAt: "desc" } } },
    });
    assert.equal(dbTicket.assignedAgentId, agentA2.id);
    assert.equal(dbTicket.assignments[0].reason, "Escalade technique décodeur");
    assert.equal(
      dbTicket.assignments[0].handoffSummary,
      "Alimentation vérifiée, remplacement matériel à prévoir en agence."
    );

    // Share with agentA1 as READ_ONLY -> must NOT change assignedAgentId
    const shareRes = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/share`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({ targetAgentId: agentA1.id, accessLevel: "READ_ONLY" });
    assert.ok([200, 201].includes(shareRes.status), `Expected 200/201, got ${shareRes.status}`);

    const afterShare = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.equal(afterShare.assignedAgentId, agentA2.id, "Le partage ne doit pas changer le responsable");

    // READ_ONLY agent can view ticket, CANNOT mutate it (403)
    const roRead = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(roRead.status, 200);

    const roWrite = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ status: "IN_PROGRESS" });
    assert.equal(roWrite.status, 403, "Un agent READ_ONLY ne doit pas pouvoir modifier le ticket");

    // Revoke share -> agentA1 loses access immediately
    const revokeRes = await request(app)
      .delete(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/shares/${agentA1.id}`)
      .set("Cookie", authCookie(tokAgentA2));
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(afterRevoke.status, 403, "Après révocation, l'agent ne doit plus accéder au ticket");

    // Share with agentA1 as CONTRIBUTE -> CAN read AND write/update note, WITHOUT changing assignedAgentId
    const contributeShare = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/share`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({ targetAgentId: agentA1.id, accessLevel: "CONTRIBUTE" });
    assert.ok([200, 201].includes(contributeShare.status));

    const contribWrite = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ note: "Vérification technique par collaborateur CONTRIBUTE.", isPublic: false });
    assert.equal(contribWrite.status, 200, "Un agent CONTRIBUTE doit pouvoir contribuer sur le ticket");

    const afterContrib = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.equal(
      afterContrib.assignedAgentId,
      agentA2.id,
      "La contribution d'un agent partagé ne doit pas changer le responsable principal"
    );

    // Revoke CONTRIBUTE share cleanly
    const revokeContrib = await request(app)
      .delete(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}/shares/${agentA1.id}`)
      .set("Cookie", authCookie(tokAgentA2));
    assert.equal(revokeContrib.status, 200);

    const afterRevokeContrib = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ note: "Ne doit pas passer après révocation" });
    assert.equal(afterRevokeContrib.status, 403);
  });

  it("8. Espace de suivi client sans compte : token obligatoire, zéro fuite interne, réponse + pièce jointe", async () => {
    // Add one internal note (MUST STAY HIDDEN) and one public note (MUST BE VISIBLE)
    await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({
        note: "NOTE INTERNE SECRETE : verifier garantie fournisseur XYZ-999",
        isPublic: false,
      });

    await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({
        note: "Merci de nous transmettre une photo de l'étiquette au dos du décodeur.",
        isPublic: true,
      });

    // Missing token -> 401/403
    const noTok = await request(app).get(`/api/public/tickets/${ticket1.reference}`);
    assert.ok([401, 403].includes(noTok.status));

    // Wrong token -> 403
    const badTok = await request(app).get(
      `/api/public/tickets/${ticket1.reference}?t=mauvais-token-invalide-123456`
    );
    assert.equal(badTok.status, 403);

    // Valid token -> 200, zero internal note leak, zero real agent name leak
    const pubRes = await request(app).get(
      `/api/public/tickets/${ticket1.reference}?t=${encodeURIComponent(ticket1Token)}`
    );
    assert.equal(pubRes.status, 200);
    const bodyText = JSON.stringify(pubRes.body);
    assert.equal(bodyText.includes("NOTE INTERNE SECRETE"), false, "Aucune note interne ne doit fuiter");
    assert.equal(bodyText.includes("ConseillerDeux"), false, "Le nom réel de l'agent ne doit pas fuiter");
    assert.equal(
      bodyText.includes("photo de l'étiquette"),
      true,
      "La consigne publique doit être visible"
    );

    // Customer posts reply + tiny 1x1 PNG attachment
    const tinyPngBase64 =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const replyRes = await request(app)
      .post(`/api/public/tickets/${ticket1.reference}/reply?t=${encodeURIComponent(ticket1Token)}`)
      .send({
        content: "Voici la photo du numéro de série au dos de mon décodeur.",
        attachments: [
          {
            name: "etiquette-serie.png",
            type: "image/png",
            size: 68,
            dataBase64: tinyPngBase64,
          },
        ],
      });
    assert.ok([200, 201].includes(replyRes.status), `Expected 200/201, got ${replyRes.status}`);
    const replyTicket = replyRes.body?.ticket || replyRes.body?.data?.ticket;
    const customerTimeline = (replyTicket?.timeline || []).filter((e) => e.type === "CUSTOMER_REPLY");
    const savedAttachments = customerTimeline[customerTimeline.length - 1]?.attachments || [];
    assert.equal(savedAttachments.length, 1);

    // Customer can download their attachment with valid token, blocked without token
    const attFileName = savedAttachments[0].fileName;
    const dlNoTok = await request(app).get(
      `/api/public/tickets/${ticket1.reference}/attachments/${encodeURIComponent(attFileName)}`
    );
    assert.ok([401, 403].includes(dlNoTok.status));

    const dlOk = await request(app).get(
      `/api/public/tickets/${ticket1.reference}/attachments/${encodeURIComponent(attFileName)}?t=${encodeURIComponent(ticket1Token)}`
    );
    assert.equal(dlOk.status, 200);
  });

  it("9-11. Parcours Hybride/Agence sur le même ticket, choix d'agence sécurisé, QR Accueil & arrivée distincte du statut", async () => {
    // Switch same ticket REMOTE -> HYBRID with recommended estA1
    const hybridRes = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({
        status: "IN_PROGRESS",
        handlingMode: "HYBRID",
        recommendedEstablishmentId: estA1.id,
      });
    assert.equal(hybridRes.status, 200);
    const updated = hybridRes.body?.data?.ticket || hybridRes.body?.ticket;
    assert.equal(updated.id, ticket1.id, "Le changement de parcours ne doit jamais créer un nouveau ticket");
    assert.equal(updated.handlingMode, "HYBRID");

    // Customer tries to choose Workspace B's agency -> 404
    const badAgency = await request(app)
      .patch(`/api/public/tickets/${ticket1.reference}/agency?t=${encodeURIComponent(ticket1Token)}`)
      .send({ establishmentId: estB1.id });
    assert.equal(badAgency.status, 404, "Le client ne peut pas choisir une agence d'une autre entreprise");

    // Customer chooses authorized agency estA2 of Workspace A -> 200
    const okAgency = await request(app)
      .patch(`/api/public/tickets/${ticket1.reference}/agency?t=${encodeURIComponent(ticket1Token)}`)
      .send({ establishmentId: estA2.id });
    assert.equal(okAgency.status, 200);

    // Cross-workspace QR lookup by Workspace B owner -> 404
    const crossLookup = await request(app)
      .get(
        `/api/workspaces/${wsB.id}/agent/reception/lookup?q=${encodeURIComponent(
          `zalisk:ticket:${ticket1.reference}`
        )}`
      )
      .set("Cookie", authCookie(tokOwnerB));
    assert.equal(crossLookup.status, 404, "L'isolation multi-tenant doit bloquer tout QR externe");

    // Reception lookup inside Workspace A via QR payload -> 200
    const lookupOk = await request(app)
      .get(
        `/api/workspaces/${wsA.id}/agent/reception/lookup?q=${encodeURIComponent(
          `zalisk:ticket:${ticket1.reference}`
        )}`
      )
      .set("Cookie", authCookie(tokOwnerA));
    assert.equal(lookupOk.status, 200);
    const lookupTicket = lookupOk.body?.ticket || lookupOk.body?.data?.ticket;
    assert.equal(lookupTicket?.id, ticket1.id);
    assert.equal(lookupTicket?.status, "IN_PROGRESS");

    // Reception check-in records arrival WITHOUT modifying ticket.status
    const checkInRes = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/reception/${ticket1.id}/check-in`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({
        establishmentId: estA2.id,
        orientationNote: "Client installé au guichet technique 2.",
      });
    assert.equal(checkInRes.status, 200);
    const afterCheckIn = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.ok(afterCheckIn.agencyArrivedAt, "agencyArrivedAt doit être horodaté");
    assert.equal(afterCheckIn.agencyEstablishmentId, estA2.id);
    assert.equal(
      afterCheckIn.status,
      "IN_PROGRESS",
      "L'arrivée en agence est un événement distinct et ne doit pas modifier le statut du ticket"
    );

    const visitsRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/reception/visits`)
      .set("Cookie", authCookie(tokOwnerA));
    assert.equal(visitsRes.status, 200);
    const visits = visitsRes.body?.visits || visitsRes.body?.data?.visits || [];
    assert.ok(visits.some((v) => v.id === ticket1.id && Boolean(v.agencyArrivedAt)));
  });

  it("12-13. Résolution, contestation client (réouverture du même ticket) puis confirmation finale", async () => {
    // Agent resolves ticket with public summary
    const resolveRes = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({
        status: "RESOLVED",
        resolutionSummary: "Décodeur remplacé en agence Pointe-Noire et testé devant le client.",
      });
    assert.equal(resolveRes.status, 200);

    let dbTicket = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.equal(dbTicket.status, "RESOLVED");
    assert.ok(dbTicket.autoCloseAt, "Une date de clôture automatique doit être calculée");

    // Customer contests resolution -> SAME ticket reopens, reopenCount increments, autoCloseAt cleared
    const contestRes = await request(app)
      .post(
        `/api/public/tickets/${ticket1.reference}/contest-resolution?t=${encodeURIComponent(ticket1Token)}`
      )
      .send({ reason: "De retour chez moi, les chaînes HD affichent encore erreur E14." });
    assert.equal(contestRes.status, 200);

    dbTicket = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.equal(dbTicket.id, ticket1.id);
    assert.equal(dbTicket.status, "OPEN", "La contestation doit rouvrir le même ticket");
    assert.equal(dbTicket.reopenCount, 1);
    assert.equal(dbTicket.resolvedAt, null);
    assert.equal(dbTicket.autoCloseAt, null);

    // Agent resolves again, then customer CONFIRMS resolution -> CLOSED
    await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticket1.id}`)
      .set("Cookie", authCookie(tokAgentA2))
      .send({
        status: "RESOLVED",
        resolutionSummary: "Droits HD réactivés à distance sur la carte à puce.",
      });

    const confirmRes = await request(app)
      .post(
        `/api/public/tickets/${ticket1.reference}/confirm-resolution?t=${encodeURIComponent(ticket1Token)}`
      )
      .send({ comment: "Tout fonctionne parfaitement maintenant, merci !" });
    assert.equal(confirmRes.status, 200);

    dbTicket = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
    assert.equal(dbTicket.status, "CLOSED");
    assert.ok(dbTicket.resolutionConfirmedAt);
    assert.equal(dbTicket.autoCloseAt, null);
  });

  it("14-17. Clôture automatique configurable (RBAC, rappel, clôture + AuditLog) & notifications centralisées", async () => {
    // AGENT cannot modify ticket-config (403)
    const agentCfg = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/ticket-config`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ autoCloseDelayHours: 24 });
    assert.equal(agentCfg.status, 403, "Un agent ne doit pas pouvoir modifier les règles workspace");

    // OWNER configures autoCloseDelayHours = 24, reminder = 6h before
    const ownerCfg = await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/ticket-config`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({
        autoCloseDelayHours: 24,
        autoCloseReminderHoursBefore: 6,
        allowCustomerAgencySelection: true,
      });
    assert.equal(ownerCfg.status, 200);
    const savedCfg = ownerCfg.body?.config || ownerCfg.body?.data?.config;
    assert.equal(savedCfg?.autoCloseDelayHours, 24);

    // Create & resolve a dedicated ticket to verify pre-closure reminder + auto-close sweep
    const createRes = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({
        title: "Test clôture automatique sans réponse client",
        description: "Vérification du délai configurable de clôture automatique.",
        category: "Support",
        priority: "MEDIUM",
        customerName: "Client Silencieux",
        customerEmail: `silencieux-${suffix}@client.test`,
      });
    assert.ok([200, 201].includes(createRes.status), `Expected 200/201, got ${createRes.status}`);
    ticketAutoClose = createRes.body?.ticket || createRes.body?.data?.ticket;

    await request(app)
      .patch(`/api/workspaces/${wsA.id}/agent/tickets/${ticketAutoClose.id}`)
      .set("Cookie", authCookie(tokOwnerA))
      .send({
        status: "RESOLVED",
        resolutionSummary: "Problème corrigé côté serveur.",
      });

    const beforeSweep = await prisma.ticket.findUnique({ where: { id: ticketAutoClose.id } });
    assert.equal(beforeSweep.status, "RESOLVED");
    assert.ok(beforeSweep.autoCloseAt);

    // Simulate time at +19h (within 6h reminder window, before 24h deadline)
    const reminderTime = new Date(beforeSweep.autoCloseAt.getTime() - 5 * 3600 * 1000);
    await processAutoCloseTickets(reminderTime);

    const afterReminder = await prisma.ticket.findUnique({ where: { id: ticketAutoClose.id } });
    assert.equal(afterReminder.status, "RESOLVED", "Ne doit pas clôturer avant l'échéance");
    assert.ok(afterReminder.autoCloseNotifiedAt, "Le rappel pré-clôture doit être enregistré");

    // Simulate time at +25h (past deadline)
    const closeTime = new Date(beforeSweep.autoCloseAt.getTime() + 3600 * 1000);
    await processAutoCloseTickets(closeTime);

    const afterClose = await prisma.ticket.findUnique({
      where: { id: ticketAutoClose.id },
      include: { activities: true },
    });
    assert.equal(afterClose.status, "CLOSED", "Le ticket doit être clôturé automatiquement");
    assert.ok(afterClose.closedAt);
    assert.ok(afterClose.activities.some((a) => a.type === "AUTO_CLOSE_REMINDER"));
    assert.ok(afterClose.activities.some((a) => a.type === "AUTO_CLOSED"));

    // Verify AuditLog traceability for auto-close
    const auditClose = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        action: "TICKET_AUTO_CLOSED",
        entityId: ticketAutoClose.id,
      },
    });
    assert.ok(auditClose, "Un journal d'audit TICKET_AUTO_CLOSED doit exister");

    // Verify notifications were persisted in Notification Center for stakeholders
    const notifs = await prisma.workspaceNotification.findMany({
      where: { workspaceId: wsA.id },
    });
    const types = new Set(notifs.map((n) => n.type));
    assert.ok(types.has("TICKET_CUSTOMER_REPLY"), "Notification réponse client attendue");
    assert.ok(types.has("TICKET_AGENCY_ARRIVAL"), "Notification arrivée en agence attendue");
    assert.ok(types.has("TICKET_REOPENED"), "Notification réouverture/contestation attendue");
    assert.ok(types.has("TICKET_AUTO_CLOSED"), "Notification clôture auto attendue");
  });

  it("18. Sérialisation BigInt (GET /api/workspaces/:id + Redis), synchro Portail ↔ Conversation et rattachement IA validé", async () => {
    // A. BigInt serialization on GET /api/workspaces/:workspaceId (lastAuditSeq preserved as decimal string)
    await prisma.workspace.update({
      where: { id: wsA.id },
      data: { lastAuditSeq: 9007199254740995n }, // > Number.MAX_SAFE_INTEGER to verify exact precision!
    });

    const wsRes = await request(app)
      .get(`/api/workspaces/${wsA.id}`)
      .set("Cookie", authCookie(tokOwnerA));
    assert.equal(wsRes.status, 200, "GET /api/workspaces/:id ne doit jamais échouer sur BigInt");
    const wsPayload = wsRes.body?.workspace || wsRes.body?.data?.workspace;
    assert.equal(
      wsPayload?.lastAuditSeq,
      "9007199254740995",
      "lastAuditSeq doit préserver sa précision exacte en chaîne JSON"
    );

    // Second read hits cache cleanly
    const wsResCached = await request(app)
      .get(`/api/workspaces/${wsA.id}`)
      .set("Cookie", authCookie(tokOwnerA));
    assert.equal(wsResCached.status, 200);
    assert.equal((wsResCached.body?.workspace || wsResCached.body?.data?.workspace)?.lastAuditSeq, "9007199254740995");

    // B. Unified Portal <-> Origin Conversation sync without duplicates + real progressionSteps
    const portalRes = await request(app).get(
      `/api/public/tickets/${ticket1.reference}?t=${encodeURIComponent(ticket1Token)}`
    );
    assert.equal(portalRes.status, 200);
    const portalTkt = portalRes.body?.ticket || portalRes.body?.data?.ticket;
    assert.equal(portalTkt.hasLinkedConversation, true);
    assert.ok(Array.isArray(portalTkt.progressionSteps) && portalTkt.progressionSteps.length >= 5);
    assert.ok(Array.isArray(portalTkt.documents) && portalTkt.documents.length >= 1);

    // Check that the portal reply sent in test 8 was mirrored into origin ConversationMessage
    const convMsgs = await prisma.conversationMessage.findMany({
      where: { conversationId: convActionable.id },
      orderBy: { createdAt: "asc" },
    });
    const mirrored = convMsgs.find((m) => m.content.includes("photo du numéro de série"));
    assert.ok(mirrored, "Le message envoyé depuis le portail doit apparaître dans la conversation d'origine");

    // Check deduplication: the portal reply appears ONCE in portalTkt.messages (not twice!)
    const occurrences = (portalTkt.messages || []).filter((m) =>
      String(m.content || "").includes("photo du numéro de série")
    );
    assert.equal(occurrences.length, 1, "Un message portail synchronisé ne doit jamais être dupliqué");

    // C. AI follow-up precision detection + human-validated attachment without mutating original message
    const followUpMsg = await prisma.conversationMessage.create({
      data: {
        conversationId: convActionable.id,
        senderType: "CUSTOMER",
        senderName: "Jean Mbemba",
        content: "Voici mon numéro de série SN-88412 en complément pour mon dossier.",
      },
    });

    const copRes = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/conversations/${convActionable.id}/copilot`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(copRes.status, 200);
    const followUpProp = copRes.body?.ticketProposal || copRes.body?.data?.ticketProposal;
    assert.equal(followUpProp?.action, "REUSE_EXISTING");
    assert.equal(followUpProp?.suggestedAttachment?.messageId, followUpMsg.id);
    assert.equal(followUpProp?.suggestedAttachment?.alreadyAttached, false);

    // Agent validates attaching followUpMsg to ticket2 (open ticket on convActionable)
    const attach1 = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket2.id}/attach-message`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ messageId: followUpMsg.id, isPublic: true });
    assert.equal(attach1.status, 200);
    assert.equal(attach1.body?.alreadyAttached, false);

    // Idempotent second call -> alreadyAttached: true
    const attach2 = await request(app)
      .post(`/api/workspaces/${wsA.id}/agent/tickets/${ticket2.id}/attach-message`)
      .set("Cookie", authCookie(tokAgentA1))
      .send({ messageId: followUpMsg.id, isPublic: true });
    assert.equal(attach2.status, 200);
    assert.equal(attach2.body?.alreadyAttached, true);

    // Original ConversationMessage remains strictly intact (never rewritten/deleted)
    const origAfter = await prisma.conversationMessage.findUnique({ where: { id: followUpMsg.id } });
    assert.equal(
      origAfter?.content,
      "Voici mon numéro de série SN-88412 en complément pour mon dossier."
    );
  });
});
