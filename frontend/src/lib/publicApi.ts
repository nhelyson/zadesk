import { PublicCompany, PublicCategory, PublicCompanyListResponse } from "@/types/public";

const API_BASE = typeof window !== "undefined" ? "/api/public" : (process.env.INTERNAL_API_URL || "http://backend:4000/api/public");

/**
 * Fetch list of public companies with search and filters
 */
export async function fetchPublicCompanies(params: {
  search?: string;
  category?: string;
  city?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<PublicCompanyListResponse> {
  const query = new URLSearchParams();
  if (params.search) query.set("search", params.search);
  if (params.category && params.category !== "all" && params.category !== "Toutes") query.set("category", params.category);
  if (params.city && params.city !== "all") query.set("city", params.city);
  if (params.limit) query.set("limit", String(params.limit));
  if (params.offset) query.set("offset", String(params.offset));

  try {
    const res = await fetch(`${API_BASE}/companies?${query.toString()}`, {
      next: { revalidate: 60 },
    });
    const json = await res.json();
    if (json.success) {
      if (json.companies) {
        return {
          companies: json.companies,
          total: json.total || json.companies.length,
          limit: json.limit || 20,
          offset: json.offset || 0,
        };
      }
      if (json.data?.companies) {
        return json.data;
      }
    }
    return { companies: [], total: 0, limit: 20, offset: 0 };
  } catch (err) {
    console.error("Failed to fetch public companies:", err);
    return { companies: [], total: 0, limit: 20, offset: 0 };
  }
}

/**
 * Fetch popular companies
 */
export async function fetchPopularCompanies(): Promise<PublicCompany[]> {
  try {
    const res = await fetch(`${API_BASE}/companies/popular`, {
      next: { revalidate: 120 },
    });
    const json = await res.json();
    if (json.success) {
      return json.companies || json.data?.companies || [];
    }
    return [];
  } catch (err) {
    console.error("Failed to fetch popular companies:", err);
    return [];
  }
}

/**
 * Fetch categories with counts
 */
export async function fetchPublicCategories(): Promise<PublicCategory[]> {
  try {
    const res = await fetch(`${API_BASE}/companies/categories`, {
      next: { revalidate: 300 },
    });
    const json = await res.json();
    if (json.success) {
      return json.categories || json.data?.categories || [];
    }
    return [];
  } catch (err) {
    console.error("Failed to fetch public categories:", err);
    return [];
  }
}

/**
 * Fetch single company by slug (always fresh to immediately reflect workspace settings)
 */
export async function fetchCompanyBySlug(slug: string): Promise<PublicCompany | null> {
  try {
    const res = await fetch(`${API_BASE}/companies/${encodeURIComponent(slug)}`, {
      cache: "no-store",
    });
    const json = await res.json();
    if (json.success) {
      return json.company || json.data?.company || null;
    }
    return null;
  } catch (err) {
    console.error(`Failed to fetch company ${slug}:`, err);
    return null;
  }
}

/**
 * Send real chat message to company SAV desk from public portal
 */
export interface PublicChatAttachmentPayload {
  name: string;
  type: string;
  size: number;
  dataBase64: string;
}

export interface PublicChatReplyTo {
  id: string;
  senderName: string;
  preview: string;
}

export async function sendPublicChatMessage(
  slug: string,
  data: {
    message: string;
    attachments?: PublicChatAttachmentPayload[];
    replyTo?: PublicChatReplyTo | null;
    conversationId?: string | null;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string;
    channel?: "PORTAL" | "WEB_WIDGET";
    token?: string | null;
  }
): Promise<{ success: boolean; status?: number; conversationId?: string; sessionToken?: string; customerName?: string; message?: any; error?: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (data.token) {
      headers["x-conversation-token"] = data.token;
    }
    const res = await fetch(`${API_BASE}/companies/${encodeURIComponent(slug)}/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        message: data.message,
        attachments: data.attachments,
        replyTo: data.replyTo || undefined,
        conversationId: data.conversationId,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        customerEmail: data.customerEmail,
        channel: data.channel,
      }),
    });
    const json = await res.json();
    return { status: res.status, ...json };
  } catch (err: any) {
    console.error(`Failed to send public chat message to ${slug}:`, err);
    return { success: false, error: err.message };
  }
}

export interface PublicWidgetConfigPayload {
  company: {
    name: string;
    slug: string;
    category?: string | null;
    logoUrl?: string | null;
    brandColor?: string | null;
    description?: string | null;
    establishments?: Array<{
      id: string;
      name: string;
      address?: string | null;
      city?: string | null;
      phone?: string | null;
      openingHours?: string | null;
      type?: string | null;
    }>;
  };
  widget: {
    enabled: boolean;
    position: "right" | "left";
    accentColor: string;
    welcomeMessage: string;
    launcherLabel: string;
    showBranding: boolean;
  };
  originAllowed: boolean;
}

export async function fetchPublicWidgetConfig(
  slug: string,
  hostOrigin?: string
): Promise<{ success: boolean; data?: PublicWidgetConfigPayload; error?: string }> {
  try {
    const qs = hostOrigin ? `?hostOrigin=${encodeURIComponent(hostOrigin)}` : "";
    const res = await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/widget-config${qs}`,
      { cache: "no-store" }
    );
    const json = await res.json();
    if (!res.ok || !json?.success) {
      return { success: false, error: json?.message || "Widget indisponible." };
    }
    return { success: true, data: json.data || json };
  } catch (err: any) {
    return { success: false, error: err?.message || "Erreur réseau." };
  }
}

export interface PublicHandoffStatus {
  phase: "AI_ACTIVE" | "SEARCHING_ADVISOR" | "WAITING_OFFLINE" | "ADVISOR_JOINED" | "RESOLVED";
  advisorFirstName?: string | null;
  hasContactEmail?: boolean;
}

export interface PublicLinkedTicket {
  reference: string;
  title: string;
  status: string;
  clientStatusLabel: string;
  handlingMode: "REMOTE" | "IN_AGENCY" | "HYBRID" | string;
  trackingPath?: string | null;
  qrPayload?: string;
  hasCustomerEmail?: boolean;
  maskedCustomerEmail?: string | null;
  resolutionSummary?: string | null;
  autoCloseAt?: string | null;
  activeEstablishment?: {
    id: string;
    name: string;
    address: string;
    city: string;
    phone?: string | null;
    openingHours?: string | null;
  } | null;
  progressionSteps?: Array<{
    key: string;
    label: string;
    state: "completed" | "current" | "upcoming";
    at?: string | null;
  }>;
  satisfaction?: {
    score: number;
    tags?: string[];
    comment?: string | null;
    submittedAt?: string | null;
  } | null;
  canConfirmOrContest?: boolean;
  canRateSatisfaction?: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Fetch real chat history from company SAV desk
 */
export async function fetchPublicChatMessages(
  slug: string,
  conversationId: string,
  token?: string | null
): Promise<{
  success: boolean;
  status?: number;
  messages?: any[];
  linkedTickets?: PublicLinkedTicket[];
  conversation?: any;
  typing?: { isEnterpriseTyping: boolean; typingAgentName: string | null };
  handoffStatus?: PublicHandoffStatus | null;
  error?: string;
  message?: string;
}> {
  try {
    const headers: Record<string, string> = {};
    if (token) {
      headers["x-conversation-token"] = token;
    }
    const res = await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}`,
      {
        cache: "no-store",
        headers,
      }
    );
    const json = await res.json();
    return { status: res.status, ...json };
  } catch (err: any) {
    console.error(`Failed to fetch public chat messages for ${slug}:`, err);
    return { success: false, error: err.message };
  }
}

export async function postPublicChatTyping(
  slug: string,
  conversationId: string,
  isTyping: boolean,
  token?: string | null
): Promise<void> {
  try {
    if (!token) return;
    await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}/typing`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-conversation-token": token,
        },
        body: JSON.stringify({ isTyping }),
        keepalive: !isTyping,
      }
    );
  } catch {
    // Signal éphémère non critique
  }
}

export function getPublicChatStreamUrl(slug: string, conversationId: string, token: string): string {
  return `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}/stream?token=${encodeURIComponent(token)}`;
}

export async function fetchPublicPushVapidKey(): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/push/vapid-key`, { cache: "no-store" });
    const json = await res.json();
    return json.publicKey || json.data?.publicKey || null;
  } catch {
    return null;
  }
}

export async function subscribePublicChatPush(
  slug: string,
  conversationId: string,
  subscription: PushSubscriptionJSON,
  token?: string | null
): Promise<{ success: boolean; error?: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["x-conversation-token"] = token;
    const res = await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}/push-subscribe`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ subscription }),
      }
    );
    return await res.json();
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function unsubscribePublicChatPush(
  slug: string,
  conversationId: string,
  endpoint: string,
  token?: string | null
): Promise<{ success: boolean }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["x-conversation-token"] = token;
    const res = await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}/push-subscribe`,
      {
        method: "DELETE",
        headers,
        body: JSON.stringify({ endpoint }),
      }
    );
    return await res.json();
  } catch {
    return { success: false };
  }
}

export async function savePublicChatNotificationEmail(
  slug: string,
  conversationId: string,
  email: string,
  token?: string | null
): Promise<{ success: boolean; error?: string; message?: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["x-conversation-token"] = token;
    const res = await fetch(
      `${API_BASE}/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(conversationId)}/notify-email`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ email }),
      }
    );
    return await res.json();
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
