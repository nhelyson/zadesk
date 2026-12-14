import { Router } from "express";
import { requireWorkspaceRole } from "../middleware/requireAuth.js";
import {
  deleteSourceController,
  getSourceDetailController,
  handleSingleDocumentUpload,
  importUrlController,
  listSourcesController,
  queryKnowledgeController,
  reindexSourceController,
  retrySourceController,
  updateSourceController,
  uploadDocumentController,
} from "../controllers/knowledgeController.js";

const router = Router({ mergeParams: true });

// Consultation des sources & progression (membres actifs du workspace uniquement)
router.get("/sources", listSourcesController);
router.get("/sources/:sourceId", getSourceDetailController);

// Importation, relance et réindexation (OWNER, ADMIN, MANAGER)
router.post(
  "/documents",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  handleSingleDocumentUpload,
  uploadDocumentController
);

router.post(
  "/urls",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  importUrlController
);

router.patch(
  "/sources/:sourceId",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  updateSourceController
);

router.post(
  "/sources/:sourceId/retry",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  retrySourceController
);

router.post(
  "/sources/:sourceId/reindex",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  reindexSourceController
);

// Test interne protégé du moteur RAG Retrieval & Answer (OWNER, ADMIN, MANAGER)
// Ne publie jamais de message dans une conversation.
router.post(
  "/query",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  queryKnowledgeController
);

// Suppression contrôlée d'une source et de ses chunks (OWNER, ADMIN)
router.delete(
  "/sources/:sourceId",
  requireWorkspaceRole(["OWNER", "ADMIN"]),
  deleteSourceController
);

export default router;
