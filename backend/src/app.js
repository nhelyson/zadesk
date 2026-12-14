import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import apiRouter from "./routes/index.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { env } from "./config/env.js";
import { jsonSafeReplacer } from "./utils/jsonSafe.js";

const app = express();

// Trust proxy for reverse proxy (Nginx)
app.set("trust proxy", 1);

// Preserve precision when serializing Prisma BigInt values (e.g. lastAuditSeq, seq)
app.set("json replacer", jsonSafeReplacer);

// Security headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  })
);

// CORS configuration
const allowedOrigins = [
  env.FRONTEND_URL,
  "http://localhost",
  "http://localhost:3000",
  "http://localhost:80",
  "http://127.0.0.1",
  "http://127.0.0.1:3000",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, server-to-server)
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, true); // Allow during dev/internal routing
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "X-Workspace-Id"],
  })
);

// Request parsing (supports up to 10mb for base64 encoded logos/covers without HTTP 413)
// Retains exact rawBody buffer for HMAC-SHA256 cryptographic webhook signature verification
app.use(
  express.json({
    limit: "10mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser(env.SESSION_SECRET));

// Root API router prefix
app.use("/api", apiRouter);

// 404 handler for undefined API routes
app.use("/api/*", (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route API introuvable : ${req.method} ${req.originalUrl}`,
  });
});

// Centralized error handler
app.use(errorHandler);

export default app;
