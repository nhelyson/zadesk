# Infrastructure RAG Zalisk — Guide d'exploitation

## 1. Architecture et versions épinglées

| Service | Image / Source | Rôle | Réseau(x) | Limite RAM |
| :--- | :--- | :--- | :--- | :--- |
| `mongo-secrets-init` | `node:22-alpine` | Génère `keyfile` + `passwordFile` en mode `0400` / UID `1000` dans le volume interne `mongodb_secrets` (compatible Windows/Docker Desktop) | `rag-network` | - |
| `mongodb-rag` | `mongodb/mongodb-community-server:9.0.8-ubi9-slim` | Base documentaire & vectorielle isolée (`zalisk_rag`, Replica Set `rs0`, auth SCRAM, UID `1000`) | `rag-network` (`internal: true`) | `1024m` |
| `mongo-init` | `mongodb/mongodb-community-server:9.0.8-ubi9-slim` | Initialisation idempotente de `rs0`, de l'utilisateur `searchCoordinator` (`mongotUser`) et de l'utilisateur applicatif limité à `zalisk_rag` | `rag-network` | - |
| `mongot-rag` | `mongodb/mongodb-community-search:1.79.1` | Moteur `$vectorSearch` / `$search` (Lucene + HNSW), UID `1000`, `healthCheck`/`metrics` restreints à `127.0.0.1` | `rag-network` (`internal: true`) | `1536m` (`-Xmx768m`) |
| `rag-worker` | `./backend/Dockerfile` (`src/workers/ragWorkerRunner.js`) | Worker BullMQ indépendant sur la file `rag-ingestion`, non-root UID `1000`, heartbeat Redis | `zadesk-network`, `rag-network` | `512m` |

- **Isolation stricte :** `frontend` et `nginx` n'ont accès ni à `rag-network`, ni à `CLOUDFLARE_API_TOKEN`, ni à `MONGODB_RAG_URI`.
- **Résilience conversations :** `backend` n'a aucun `depends_on: mongodb-rag`, se connecte en lazy avec circuit breaker (`backend/src/config/mongoRag.js`) et `RAG_ENABLED=false` par défaut. Une coupure de `mongodb-rag` ou `mongot-rag` ne bloque jamais `/api/health` (`HTTP 200`, `database: "connected"`) ni les conversations humaines.
- **Note production :** `mongot` ↔ `mongod` fonctionne en TLS désactivé sur le réseau interne Docker local `rag-network` ; pour un déploiement multi-hôtes en production, activer TLS/mTLS dans `docker/mongodb/mongod.conf` et `docker/mongot/config.yml`, et chiffrer les volumes disque OS (MongoDB Community n'incluant pas WiredTiger Encryption at Rest).

## 2. Volumes persistants

- `mongodb_data` (`/data/db`) & `mongodb_config` (`/data/configdb`) : données MongoDB RAG.
- `mongot_data` (`/var/lib/mongot`) : index Lucene/HNSW dérivés.
- `mongodb_secrets` : `keyfile` et `passwordFile` en permissions Unix `0400` (jamais versionnés).
- `rag_documents` (`/data/rag-docs`) : fichiers originaux versionnés `/data/rag-docs/{workspaceId}/{documentId}/v{version}/{sha256}_{uuid}.{ext}`.
- `rag_tmp` (`/tmp/rag-work`) : répertoire temporaire purgé après chaque job.
- `chat_uploads` (`/app/uploads`) : pièces jointes du chat (séparées de `rag_documents`).

## 3. Commandes de démarrage et vérification

```powershell
# Validation de la configuration Compose
docker compose config -q

# Démarrage complet sans jamais supprimer de volumes
docker compose up -d

# Statut des services et santé
docker ps --format "table {{.Names}}\t{{.Status}}"

# Vérification de l'API et de l'état RAG
curl.exe --noproxy "*" http://127.0.0.1/api/health
```

## 4. Sauvegarde et restauration

### Sauvegarde (non destructive)
```powershell
powershell -ExecutionPolicy Bypass -File .\docker\backups\backup-rag.ps1
```
Produit un répertoire horodaté dans `docker/backups/rag/<YYYYMMDD_HHmmss>/` contenant :
- `mongodb_rag_<timestamp>.archive.gz` (`mongodump --oplog --gzip`)
- `rag_documents_<timestamp>.tar.gz`
- `manifest.json`

Les secrets (`.env` et `keyfile`) doivent être sauvegardés séparément dans un coffre chiffré hors Git.

### Restauration
1. Démarrer `mongodb-rag` et `mongo-init` (sans `mongot-rag` actif pendant la restauration massive) :
   ```powershell
   docker compose stop mongot-rag rag-worker
   ```
2. Restaurer MongoDB :
   ```powershell
   docker run --rm --network zadesk_rag-network `
     -e "MONGO_USER=<MONGO_ROOT_USER>" -e "MONGO_PASS=<MONGO_ROOT_PASSWORD>" -e "ARCHIVE_NAME=<mongodb_rag_xxx.archive.gz>" `
     -v "<CHEMIN_DOSSIER_BACKUP>:/backup:ro" `
     mongo:latest sh -c 'mongorestore --host "rs0/mongodb-rag:27017" --username "$MONGO_USER" --password "$MONGO_PASS" --authenticationDatabase admin --oplogReplay --archive="/backup/$ARCHIVE_NAME" --gzip --drop'
   ```
3. Restaurer les documents originaux dans `zadesk_rag_documents` :
   ```powershell
   docker run --rm -v zadesk_rag_documents:/target -v "<CHEMIN_DOSSIER_BACKUP>:/backup:ro" `
     node:22-alpine tar xzf /backup/<rag_documents_xxx.tar.gz> -C /target
   ```
4. Redémarrer `mongot-rag` et `rag-worker` :
   - Si les index `mongot` sont reconstruits automatiquement depuis `mongodb-rag`, aucun geste supplémentaire n'est requis.
   - Si un snapshot filesystem de `mongot_data` est restauré, **supprimer impérativement `/var/lib/mongot/serverId.txt`** avant de redémarrer `mongot-rag`.
   ```powershell
   docker compose start mongot-rag rag-worker
   ```
