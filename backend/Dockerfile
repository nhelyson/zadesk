# Dockerfile Backend Node.js (hardened non-root execution)
FROM node:22-alpine AS base

# Install OpenSSL needed by Prisma on Alpine
RUN apk add --no-cache openssl libc6-compat

WORKDIR /app

# Copy dependency definitions and prisma schema first for caching
COPY package*.json ./
COPY prisma ./prisma/

RUN npm install --legacy-peer-deps

# Generate Prisma Client
RUN npx prisma generate

# Copy the rest of the application code
COPY . .

# Prepare persistent & temporary mount directories owned by non-root `node` (UID 1000)
RUN mkdir -p /app/uploads/chat-attachments /data/rag-docs /tmp/rag-work \
  && chown -R node:node /app /data/rag-docs /tmp/rag-work

USER node

EXPOSE 4000

CMD ["npm", "start"]
