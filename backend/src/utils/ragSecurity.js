import dns from "dns/promises";
import net from "net";
import http from "http";
import https from "https";
import { env } from "../config/env.js";

const ALLOWED_PROTOCOLS = new Set(["https:", "http:"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "host.docker.internal",
  "gateway.docker.internal",
  "metadata.google.internal",
  "metadata",
  "postgres",
  "redis",
  "backend",
  "frontend",
  "nginx",
  "worker",
  "rag-worker",
  "mongodb-rag",
  "mongot-rag",
]);

function ipv4ToInt(ip) {
  return ip
    .split(".")
    .reduce((acc, octet) => ((acc << 8) | Number.parseInt(octet, 10)) >>> 0, 0);
}

function inIpv4Cidr(ipInt, network, prefixLen) {
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(network) & mask);
}

/**
 * Returns true if an IPv4 or IPv6 address belongs to any private, loopback,
 * link-local, CGNAT, Docker bridge, multicast or reserved range.
 */
export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:172.18.0.2)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
  }

  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return (
      inIpv4Cidr(n, "0.0.0.0", 8) ||        // Current network
      inIpv4Cidr(n, "10.0.0.0", 8) ||       // RFC1918
      inIpv4Cidr(n, "100.64.0.0", 10) ||    // CGNAT (RFC6598)
      inIpv4Cidr(n, "127.0.0.0", 8) ||      // Loopback
      inIpv4Cidr(n, "169.254.0.0", 16) ||   // Link-local & Cloud metadata
      inIpv4Cidr(n, "172.16.0.0", 12) ||    // RFC1918 + Docker bridge networks
      inIpv4Cidr(n, "192.0.0.0", 24) ||     // IETF protocol assignments
      inIpv4Cidr(n, "192.0.2.0", 24) ||     // TEST-NET-1
      inIpv4Cidr(n, "192.168.0.0", 16) ||   // RFC1918
      inIpv4Cidr(n, "198.18.0.0", 15) ||    // Benchmarking
      inIpv4Cidr(n, "198.51.100.0", 24) ||  // TEST-NET-2
      inIpv4Cidr(n, "203.0.113.0", 24) ||   // TEST-NET-3
      inIpv4Cidr(n, "224.0.0.0", 4) ||      // Multicast
      inIpv4Cidr(n, "240.0.0.0", 4)         // Reserved / broadcast
    );
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    const firstSegment = ip.split(":")[0] || "";
    const firstWord = Number.parseInt(firstSegment || "0", 16);
    if ((firstWord & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique local
    if ((firstWord & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((firstWord & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    return false;
  }

  return true;
}

/**
 * Validates an external URL and resolves its DNS records to guarantee that
 * every target IP is public (mitigating SSRF and DNS rebinding).
 */
export async function validateExternalUrl(rawUrl, options = {}) {
  const { requireHttps = env.IS_PROD } = options;

  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL invalide.");
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Protocole non autorisé : ${parsed.protocol}`);
  }

  if (requireHttps && parsed.protocol !== "https:") {
    throw new Error("Seul le protocole HTTPS est autorisé pour l'import d'URL.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Les identifiants embarqués dans l'URL sont interdits.");
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new Error(`Port réseau non autorisé : ${parsed.port}`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname)) {
    throw new Error("Hôte interdit.");
  }

  // Block single-label internal DNS names (Docker service names) and local suffixes
  if (
    !net.isIP(hostname) &&
    (!hostname.includes(".") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".localhost"))
  ) {
    throw new Error("Les hôtes internes ou locaux sont interdits.");
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error("Adresse IP privée ou réservée interdite.");
    }
    return {
      url: parsed,
      pinnedAddress: hostname,
      family: net.isIPv6(hostname) ? 6 : 4,
    };
  }

  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Résolution DNS impossible.");
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("L'URL pointe vers une adresse IP privée ou réservée.");
    }
  }

  const chosen = records.find((r) => r.family === 4) || records[0];
  return {
    url: parsed,
    pinnedAddress: chosen.address,
    family: chosen.family,
  };
}

/**
 * Performs an SSRF-hardened HTTP(S) GET request with pinned DNS lookup,
 * manual redirect revalidation, strict timeout, and streaming byte cap.
 */
export async function safeFetchExternalUrl(rawUrl, options = {}) {
  const {
    maxRedirects = 3,
    maxBytes = 10 * 1024 * 1024,
    timeoutMs = env.RAG_URL_FETCH_TIMEOUT_MS,
    requireHttps = env.IS_PROD,
  } = options;

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const { url, pinnedAddress, family } = await validateExternalUrl(currentUrl, {
      requireHttps,
    });

    const response = await new Promise((resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      const req = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (url.protocol === "https:" ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: "GET",
          servername: url.protocol === "https:" ? url.hostname : undefined,
          lookup: (_host, _opts, cb) => cb(null, pinnedAddress, family),
          timeout: timeoutMs,
          headers: {
            "User-Agent": "Zalisk-RAG-Fetcher/1.0",
            Accept: "text/html,application/pdf,text/plain,text/markdown;q=0.9,*/*;q=0.1",
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            resolve({ redirectTo: new URL(res.headers.location, url).toString() });
            return;
          }

          const chunks = [];
          let total = 0;
          res.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
              req.destroy(new Error("Taille maximale du document distant dépassée."));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            resolve({
              status,
              contentType: String(res.headers["content-type"] || ""),
              finalUrl: url.toString(),
              buffer: Buffer.concat(chunks),
            });
          });
          res.on("error", reject);
        }
      );

      req.on("timeout", () => {
        req.destroy(new Error("Délai d'attente dépassé lors de la récupération de l'URL."));
      });
      req.on("error", reject);
      req.end();
    });

    if (response.redirectTo) {
      if (hop === maxRedirects) {
        throw new Error("Nombre maximal de redirections atteint.");
      }
      currentUrl = response.redirectTo;
      continue;
    }

    return response;
  }

  throw new Error("Échec de récupération sécurisée de l'URL.");
}
