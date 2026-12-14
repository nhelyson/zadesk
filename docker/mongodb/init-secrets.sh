#!/bin/sh
set -eu

# Initialisation idempotente des secrets internes dans un volume Docker Linux natif.
# Resout le probleme Windows/Docker Desktop ou les bind mounts exposent des droits 0777
# rejetes par mongod (keyFile) et mongot (passwordFile).

SECRETS_DIR="/etc/mongodb-secrets"
MONGOT_DATA_DIR="/var/lib/mongot"
KEYFILE="${SECRETS_DIR}/keyfile"
MONGOT_PASSFILE="${SECRETS_DIR}/passwordFile"

mkdir -p "${SECRETS_DIR}" "${MONGOT_DATA_DIR}"

if [ ! -f "${KEYFILE}" ]; then
  echo "[mongo-secrets-init] Generation d'un nouveau keyFile persistant (756 octets)..."
  node -e "process.stdout.write(require('crypto').randomBytes(756).toString('base64'))" > "${KEYFILE}"
else
  echo "[mongo-secrets-init] keyFile persistant deja present (conserve)."
fi

if [ -z "${MONGO_MONGOT_PASSWORD:-}" ]; then
  echo "[mongo-secrets-init] ERREUR: MONGO_MONGOT_PASSWORD est vide." >&2
  exit 1
fi

# Important: aucun retour a la ligne final dans passwordFile (exigence mongot 1.79.1)
printf '%s' "${MONGO_MONGOT_PASSWORD}" > "${MONGOT_PASSFILE}"

chown 1000:1000 "${SECRETS_DIR}" "${KEYFILE}" "${MONGOT_PASSFILE}" "${MONGOT_DATA_DIR}"
chmod 700 "${SECRETS_DIR}"
chmod 400 "${KEYFILE}" "${MONGOT_PASSFILE}"
chmod 750 "${MONGOT_DATA_DIR}"

echo "[mongo-secrets-init] Permissions Unix appliquees (UID 1000, mode 400 sur keyfile et passwordFile)."
