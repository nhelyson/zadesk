#!/usr/bin/env bash
set -euo pipefail

# Initialisation 100% idempotente du replica set rs0 et des comptes MongoDB RAG.
# Aucun secret n'est affiche dans stdout/stderr.

HOST="mongodb-rag:27017"
AUTH_URI="mongodb://${MONGO_ROOT_USER}:${MONGO_ROOT_PASSWORD}@${HOST}/admin?authSource=admin&directConnection=true"

echo "[mongo-init] Attente de la disponibilite de ${HOST}..."
for i in $(seq 1 30); do
  PING_OK=$(mongosh "${AUTH_URI}" --quiet --eval "db.adminCommand({ ping: 1 }).ok" 2>/dev/null || echo "0")
  if [ "${PING_OK}" = "1" ]; then
    break
  fi
  sleep 2
done

echo "[mongo-init] Verification / initialisation du replica set rs0..."
mongosh "${AUTH_URI}" --quiet --eval '
  try {
    const status = rs.status();
    if (status && status.ok === 1) {
      print("[mongo-init] Replica set rs0 deja initialise.");
    }
  } catch (e) {
    if (e.code === 94 || (e.message && e.message.includes("NotYetInitialized"))) {
      print("[mongo-init] Initialisation du replica set mono-noeud rs0...");
      rs.initiate({
        _id: "rs0",
        members: [{ _id: 0, host: "mongodb-rag:27017" }]
      });
    } else {
      throw e;
    }
  }
'

echo "[mongo-init] Attente de l election du noeud PRIMARY sur rs0..."
for i in $(seq 1 30); do
  IS_PRIMARY=$(mongosh "${AUTH_URI}" --quiet --eval "db.hello().isWritablePrimary" 2>/dev/null || echo "false")
  if [ "${IS_PRIMARY}" = "true" ]; then
    echo "[mongo-init] Noeud PRIMARY pret."
    break
  fi
  sleep 2
done

if [ "${IS_PRIMARY:-false}" != "true" ]; then
  echo "[mongo-init] ERREUR: rs0 n a pas atteint l etat PRIMARY." >&2
  exit 1
fi

echo "[mongo-init] Synchronisation idempotente de l utilisateur technique searchCoordinator et de l utilisateur applicatif RAG..."
mongosh "${AUTH_URI}" --quiet --eval '
  const mongotUser = process.env.MONGO_MONGOT_USER || "mongotUser";
  const mongotPwd = process.env.MONGO_MONGOT_PASSWORD;
  const ragDbName = process.env.MONGO_RAG_DB || "zalisk_rag";
  const ragAppUser = process.env.MONGO_RAG_APP_USER || "zalisk_rag_app";
  const ragAppPwd = process.env.MONGO_RAG_APP_PASSWORD;

  if (!mongotPwd || !ragAppPwd) {
    throw new Error("Variables MONGO_MONGOT_PASSWORD ou MONGO_RAG_APP_PASSWORD manquantes.");
  }

  const adminDb = db.getSiblingDB("admin");
  if (adminDb.getUser(mongotUser)) {
    adminDb.updateUser(mongotUser, {
      pwd: mongotPwd,
      roles: [{ role: "searchCoordinator", db: "admin" }]
    });
    print("[mongo-init] Utilisateur searchCoordinator mis a jour.");
  } else {
    adminDb.createUser({
      user: mongotUser,
      pwd: mongotPwd,
      roles: [{ role: "searchCoordinator", db: "admin" }]
    });
    print("[mongo-init] Utilisateur searchCoordinator cree.");
  }

  const ragDb = db.getSiblingDB(ragDbName);
  if (ragDb.getUser(ragAppUser)) {
    ragDb.updateUser(ragAppUser, {
      pwd: ragAppPwd,
      roles: [{ role: "readWrite", db: ragDbName }]
    });
    print("[mongo-init] Utilisateur applicatif RAG mis a jour sur " + ragDbName + ".");
  } else {
    ragDb.createUser({
      user: ragAppUser,
      pwd: ragAppPwd,
      roles: [{ role: "readWrite", db: ragDbName }]
    });
    print("[mongo-init] Utilisateur applicatif RAG cree sur " + ragDbName + ".");
  }
'

echo "[mongo-init] Initialisation MongoDB RAG terminee avec succes."
