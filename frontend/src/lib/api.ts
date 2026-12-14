import { AgentTicket } from "@/types/workspace";
import type {
  ControlCenterAlertsResponse,
  ControlCenterDelegationMember,
  ControlCenterEventsQuery,
  ControlCenterEventsResponse,
  ControlCenterRetentionPolicy,
  ControlCenterTeamMember,
} from "@/types/controlCenter";

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  user?: T;
  data?: T;
  workspaces?: any[];
  workspace?: any;
  stats?: any;
  conversations?: any[];
  tickets?: any[];
  customers?: any[];
  agents?: any[];
  agencies?: any[];
  establishments?: any[];
  establishment?: any;
  aiConfig?: any;
  articles?: any[];
  whatsappConfig?: any;
  analytics?: any;
  errors?: Array<{ field: string; message: string }>;
  [key: string]: any;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "/api";

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

  const headers = new Headers(options.headers || {});
  if (!headers.has("Content-Type") && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: "include", // Required to send and receive HttpOnly session cookies
  });

  const data = await res.json().catch(() => ({
    success: false,
    message: "Réponse serveur invalide.",
  }));

  if (!res.ok) {
    const error: any = new Error(data.message || `Erreur requête (${res.status})`);
    error.status = res.status;
    error.code = data.code;
    error.data = data;
    throw error;
  }

  return data;
}

// Workspace API service
export const workspaceApi = {
  getUserWorkspaces: async () => {
    const res = await apiRequest('/workspaces');
    return res.data?.workspaces || res.workspaces || [];
  },

  getOnboardingDraft: async () => {
    const res = await apiRequest('/workspaces/onboarding/draft');
    return res.data || res;
  },

  saveOnboardingDraft: async (step: number, data: any) => {
    const res = await apiRequest('/workspaces/onboarding/draft', {
      method: 'PUT',
      body: JSON.stringify({ step, data }),
    });
    return res.data || res;
  },

  checkCompanyName: async (name: string, country = 'Congo') => {
    const params = new URLSearchParams({ name, country });
    const res = await apiRequest(`/workspaces/check-name?${params.toString()}`);
    return res.data || res;
  },

  createWorkspace: async (data: {
    name: string;
    slug?: string;
    category?: string;
    description?: string;
    logoUrl?: string;
    supportWhatsApp?: string;
    supportPhone?: string;
    supportEmail?: string;
    address?: string;
    city?: string;
    country?: string;
    openingHours?: string;
    supportCategories?: string[];
    initialAgents?: Array<{ email: string; role: string }>;
    [key: string]: any;
  }) => {
    const res = await apiRequest('/workspaces', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data?.workspace || res.workspace || res.data;
  },

  getWorkspace: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}`);
    return res.data?.workspace || res.workspace || res.data;
  },

  updateWorkspace: async (workspaceId: string, data: Record<string, any>) => {
    const res = await apiRequest(`/workspaces/${workspaceId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data?.workspace || res.workspace || res.data;
  },

  getDashboardStats: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/dashboard`);
    return res.data?.stats || res.stats || res.data || res;
  },

  getConversations: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/conversations`);
    return res.conversations || [];
  },

  getTickets: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/tickets`);
    return res.tickets || [];
  },

  getCustomers: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/customers`);
    return res.customers || [];
  },

  getAgents: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agents`);
    return res.agents || [];
  },

  getTeamMembers: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/team`);
    return res.team || res.members || [];
  },

  updateAgentStatus: async (
    workspaceId: string,
    agentId: string,
    data: { maxCapacity?: number; autoAssignmentEnabled?: boolean; title?: string; phone?: string }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agents/${agentId}/status`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.profile;
  },

  getSkills: async (workspaceId: string, includeInactive = false) => {
    const qs = includeInactive ? '?includeInactive=true' : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/skills${qs}`);
    return res.skills || [];
  },

  createSkill: async (workspaceId: string, data: { name: string; description?: string }) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/skills`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.skill;
  },

  updateSkill: async (
    workspaceId: string,
    skillId: string,
    data: { name?: string; description?: string | null; isActive?: boolean }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/skills/${skillId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.skill;
  },

  assignAgentSkill: async (workspaceId: string, agentId: string, skillId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/agents/${agentId}/skills`, {
      method: 'POST',
      body: JSON.stringify({ skillId }),
    });
  },

  removeAgentSkill: async (workspaceId: string, agentId: string, skillId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/agents/${agentId}/skills/${skillId}`, {
      method: 'DELETE',
    });
  },

  getInvitations: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/invitations`);
    return res.invitations || [];
  },

  createInvitation: async (workspaceId: string, email: string, role: string) => {
    return apiRequest(`/workspaces/${workspaceId}/invitations`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
  },

  cancelInvitation: async (workspaceId: string, invitationId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/invitations/${invitationId}`, {
      method: 'DELETE',
    });
  },

  getAgencies: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agencies`);
    return res.agencies || res.establishments || [];
  },

  getEstablishments: async (
    workspaceId: string,
    params?: { search?: string; type?: string; isActive?: boolean; isPublic?: boolean }
  ) => {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.type) query.append('type', params.type);
    if (params?.isActive !== undefined) query.append('isActive', String(params.isActive));
    if (params?.isPublic !== undefined) query.append('isPublic', String(params.isPublic));

    const queryString = query.toString();
    const endpoint = `/workspaces/${workspaceId}/establishments${queryString ? `?${queryString}` : ''}`;
    const res = await apiRequest(endpoint);
    return {
      establishments: res.establishments || res.data?.establishments || [],
      total: res.total || res.data?.total || 0,
      types: res.types || res.data?.types || [],
    };
  },

  getEstablishment: async (workspaceId: string, establishmentId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/establishments/${establishmentId}`);
    return res.establishment || res.data?.establishment || res.data;
  },

  createEstablishment: async (workspaceId: string, data: Record<string, any>) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/establishments`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.establishment || res.data?.establishment || res.data;
  },

  updateEstablishment: async (
    workspaceId: string,
    establishmentId: string,
    data: Record<string, any>
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/establishments/${establishmentId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.establishment || res.data?.establishment || res.data;
  },

  deleteEstablishment: async (workspaceId: string, establishmentId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/establishments/${establishmentId}`, {
      method: 'DELETE',
    });
  },

  getAiConfig: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/ai-config`);
    return res.data?.aiConfig || res.aiConfig || res.data || res;
  },

  updateAiConfig: async (workspaceId: string, data: Record<string, any>) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/ai-config`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.data?.aiConfig || res.aiConfig || res.data || res;
  },

  getKnowledge: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/knowledge`);
    return res.articles || [];
  },

  listKnowledgeSources: async (
    workspaceId: string,
    params?: {
      status?: string;
      type?: string;
      category?: string;
      search?: string;
      sortBy?: string;
      sortDir?: 'asc' | 'desc';
      page?: number;
      limit?: number;
    }
  ) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.type) query.set('type', params.type);
    if (params?.category) query.set('category', params.category);
    if (params?.search) query.set('search', params.search);
    if (params?.sortBy) query.set('sortBy', params.sortBy);
    if (params?.sortDir) query.set('sortDir', params.sortDir);
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources${qs ? `?${qs}` : ''}`);
  },

  getKnowledgeSourceDetail: async (workspaceId: string, sourceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources/${sourceId}`);
  },

  uploadKnowledgeDocument: async (
    workspaceId: string,
    payload: { file: File; name?: string; category?: string; replaceSourceId?: string }
  ) => {
    const formData = new FormData();
    formData.append('file', payload.file);
    if (payload.name?.trim()) formData.append('name', payload.name.trim());
    if (payload.category?.trim()) formData.append('category', payload.category.trim());
    if (payload.replaceSourceId) formData.append('replaceSourceId', payload.replaceSourceId);
    return apiRequest(`/workspaces/${workspaceId}/knowledge/documents`, {
      method: 'POST',
      body: formData,
    });
  },

  updateKnowledgeSource: async (
    workspaceId: string,
    sourceId: string,
    data: { name?: string; category?: string }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources/${sourceId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  retryKnowledgeSource: async (workspaceId: string, sourceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources/${sourceId}/retry`, {
      method: 'POST',
    });
  },

  reindexKnowledgeSource: async (workspaceId: string, sourceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources/${sourceId}/reindex`, {
      method: 'POST',
    });
  },

  deleteKnowledgeSource: async (workspaceId: string, sourceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/sources/${sourceId}`, {
      method: 'DELETE',
    });
  },

  queryKnowledgeRag: async (
    workspaceId: string,
    data: { question: string; responseMode?: 'concise' | 'detailed'; maxSources?: number }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/knowledge/query`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getWhatsAppConfig: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/whatsapp`);
    return res.data || res;
  },

  connectWhatsApp: async (
    workspaceId: string,
    data: { code: string; wabaId?: string; phoneNumberId?: string }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/whatsapp/connect`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  disconnectWhatsApp: async (workspaceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/whatsapp/disconnect`, {
      method: 'POST',
    });
  },

  getAnalytics: async (workspaceId: string, days: 7 | 30 | 90 = 30) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/analytics?days=${days}`);
    return res.analytics;
  },

  getWidgetConfig: async (workspaceId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/widget-config`);
  },

  updateWidgetConfig: async (
    workspaceId: string,
    data: {
      enabled?: boolean;
      position?: 'right' | 'left';
      accentColor?: string;
      welcomeMessage?: string;
      launcherLabel?: string;
      allowedDomains?: string[];
      allowLocalhost?: boolean;
      showBranding?: boolean;
    }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/widget-config`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
};

// Agent Space API service
export interface AgentTicketsResult {
  total: number;
  tickets: AgentTicket[];
  limit: number;
  offset: number;
}

export const agentApi = {
  getDashboardStats: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/dashboard`);
    return res.data;
  },

  getMyTickets: async (
    workspaceId: string,
    params?: { status?: string; priority?: string; search?: string; page?: number; limit?: number }
  ): Promise<AgentTicketsResult> => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.priority) query.set('priority', params.priority);
    if (params?.search) query.set('search', params.search);
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets${qs ? `?${qs}` : ''}`);
    const tickets = Array.isArray(res.tickets)
      ? res.tickets
      : Array.isArray(res.data?.tickets)
      ? res.data.tickets
      : Array.isArray(res.data)
      ? res.data
      : [];
    const total = typeof res.total === 'number'
      ? res.total
      : typeof res.data?.total === 'number'
      ? res.data.total
      : tickets.length;
    const limit = typeof res.limit === 'number' ? res.limit : 20;
    const offset = typeof res.offset === 'number' ? res.offset : 0;
    return { total, tickets, limit, offset };
  },

  getSharedTickets: async (workspaceId: string): Promise<AgentTicket[]> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/shared`);
    if (Array.isArray(res.data)) return res.data;
    if (Array.isArray(res.tickets)) return res.tickets;
    if (Array.isArray(res.shares)) return res.shares.map((s: any) => s.ticket || s);
    return [];
  },

  getHistoryTickets: async (workspaceId: string): Promise<AgentTicket[]> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/history`);
    if (Array.isArray(res.tickets)) return res.tickets;
    if (Array.isArray(res.data?.tickets)) return res.data.tickets;
    if (Array.isArray(res.data)) return res.data;
    return [];
  },

  getTicketDetails: async (workspaceId: string, ticketId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}`);
    return res.ticket || res.data?.ticket || res.data || res;
  },

  createTicket: async (
    workspaceId: string,
    data: {
      title: string;
      description: string;
      category: string;
      priority?: string;
      customerName: string;
      customerPhone?: string;
      customerEmail?: string;
      dueAt?: string;
      handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
      sourceOrigin?: 'MANUAL' | 'AI_PROPOSED' | 'CONVERSATION';
      recommendedEstablishmentId?: string | null;
      selectedEstablishmentId?: string | null;
      conversationId?: string | null;
    }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.ticket || res.data?.ticket || res.data || res;
  },

  updateTicketStatus: async (workspaceId: string, ticketId: string, status: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    return res.ticket || res.data?.ticket || res.data || res;
  },

  updateTicket: async (
    workspaceId: string,
    ticketId: string,
    data: {
      status?: string;
      priority?: string;
      note?: string;
      isPublic?: boolean;
      resolutionSummary?: string;
      handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
      recommendedEstablishmentId?: string | null;
      selectedEstablishmentId?: string | null;
      customerEmail?: string | null;
    }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.ticket || res.data?.ticket || res.data || res;
  },

  resendTicketEmail: async (
    workspaceId: string,
    ticketId: string,
    data?: { customerEmail?: string }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}/resend-email`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    });
  },

  shareTicket: async (
    workspaceId: string,
    ticketId: string,
    data: { targetAgentId: string; accessLevel: 'READ_ONLY' | 'CONTRIBUTE'; expiresAt?: string }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}/share`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  revokeTicketShare: async (workspaceId: string, ticketId: string, agentId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}/shares/${agentId}`, {
      method: 'DELETE',
    });
    return res.data || res;
  },

  attachMessageToTicket: async (
    workspaceId: string,
    ticketId: string,
    data: { messageId: string; isPublic?: boolean; note?: string | null }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}/attach-message`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data || res;
  },

  reassignTicket: async (
    workspaceId: string,
    ticketId: string,
    data: { newAgentId: string; reason: string; handoffSummary?: string }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/tickets/${ticketId}/reassign`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.ticket || res.data || res;
  },

  lookupReceptionTicket: async (workspaceId: string, query: string) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/reception/lookup?q=${encodeURIComponent(query)}`
    );
    return res.ticket || res.data?.ticket || null;
  },

  listReceptionVisits: async (workspaceId: string, establishmentId?: string) => {
    const qs = establishmentId ? `?establishmentId=${encodeURIComponent(establishmentId)}` : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/reception/visits${qs}`);
    return res.visits || res.data?.visits || [];
  },

  checkInReceptionTicket: async (
    workspaceId: string,
    ticketId: string,
    data: { establishmentId?: string | null; orientationNote?: string; orientToAgentId?: string | null }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/reception/${ticketId}/check-in`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.ticket || res.data?.ticket || res;
  },

  getTicketConfig: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/ticket-config`);
    return res.config || res.data?.config || { autoCloseDelayHours: 72, autoCloseReminderHoursBefore: 12, allowCustomerAgencySelection: true };
  },

  updateTicketConfig: async (
    workspaceId: string,
    data: { autoCloseDelayHours?: number; autoCloseReminderHoursBefore?: number; allowCustomerAgencySelection?: boolean }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/ticket-config`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.config || res.data?.config || res;
  },

  getConversations: async (
    workspaceId: string,
    scope?: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai',
    options?: { search?: string; limit?: number; offset?: number }
  ) => {
    const params = new URLSearchParams();
    if (scope && scope !== 'default') params.set('scope', scope);
    if (options?.search && options.search.trim()) params.set('search', options.search.trim());
    if (options?.limit) params.set('limit', String(options.limit));
    if (typeof options?.offset === 'number') params.set('offset', String(options.offset));
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations${qs}`);
    return res.conversations || res.data?.conversations || (Array.isArray(res.data) ? res.data : []);
  },

  rebalanceConversations: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/rebalance`, {
      method: 'POST',
    });
    return res.data || res;
  },

  updateConversationStatus: async (
    workspaceId: string,
    conversationId: string,
    status: 'ACTIVE' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED'
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    return res.conversation || res.data?.conversation || res;
  },

  toggleConversationAiPause: async (
    workspaceId: string,
    conversationId: string,
    paused: boolean
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/ai-pause`, {
      method: 'PATCH',
      body: JSON.stringify({ paused }),
    });
    return res.conversation || res.data?.conversation || res;
  },

  takeOverConversation: async (
    workspaceId: string,
    conversationId: string,
    reason?: string
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    return res.data || res;
  },

  acceptHandoffProposal: async (workspaceId: string, conversationId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/handoff/accept`, {
      method: 'POST',
    });
    return res.data || res;
  },

  declineHandoffProposal: async (
    workspaceId: string,
    conversationId: string,
    reason?: string
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/handoff/decline`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    return res.data || res;
  },

  proposeConversationHandoff: async (
    workspaceId: string,
    conversationId: string,
    payload?: { targetRole?: string; reasonLabel?: string }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/handoff/propose`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    return res.data || res;
  },

  reassignConversation: async (
    workspaceId: string,
    conversationId: string,
    data: { newAgentId: string | null; reason?: string }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/reassign`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.conversation || res.data?.conversation || res;
  },

  getConversationAssignments: async (workspaceId: string, conversationId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/assignments`);
    return res.assignments || res.data?.assignments || [];
  },

  listConversationShares: async (workspaceId: string, conversationId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/shares`);
    return res.shares || res.data?.shares || [];
  },

  shareConversation: async (
    workspaceId: string,
    conversationId: string,
    data: { targetAgentId: string; accessLevel: 'READ_ONLY' | 'CONTRIBUTE'; expiresAt?: string | null }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/share`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.share || res.data?.share || res;
  },

  revokeConversationShare: async (workspaceId: string, conversationId: string, agentId: string) => {
    return apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/share/${agentId}`, {
      method: 'DELETE',
    });
  },

  requestConversationAssistance: async (
    workspaceId: string,
    conversationId: string,
    data: { message?: string }
  ) => {
    return apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/assistance`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getConversationDetails: async (
    workspaceId: string,
    conversationId: string,
    options?: { limit?: number; beforeId?: string }
  ) => {
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.beforeId) params.set('beforeId', options.beforeId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}${qs}`);
    return res.conversation || res.data?.conversation || res.data;
  },

  sendMessage: async (
    workspaceId: string,
    conversationId: string,
    data: {
      content: string;
      isInternalNote?: boolean;
      attachments?: Array<{ name: string; type: string; size?: number; dataBase64: string }>;
      replyTo?: { id: string; senderName: string; preview: string } | null;
    }
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return res.message || res.data?.message || res.data || res;
  },

  sendTyping: async (workspaceId: string, conversationId: string, isTyping: boolean) => {
    return apiRequest(`/workspaces/${workspaceId}/agent/conversations/${conversationId}/typing`, {
      method: 'POST',
      body: JSON.stringify({ isTyping }),
    });
  },

  getConversationCopilot: async (workspaceId: string, conversationId: string) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/copilot`
    );
    return res.data || res;
  },

  triggerConversationCopilot: async (
    workspaceId: string,
    conversationId: string,
    options?: { forceRefresh?: boolean }
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/copilot/analyze`,
      {
        method: 'POST',
        body: JSON.stringify({ forceRefresh: Boolean(options?.forceRefresh) }),
      }
    );
    return res.data?.insight || res.insight || res.data || res;
  },

  reformulateCopilotProposal: async (
    workspaceId: string,
    conversationId: string,
    insightId: string,
    tone: 'concise' | 'empathetic' | 'detailed'
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/copilot/${insightId}/reformulate`,
      {
        method: 'POST',
        body: JSON.stringify({ tone }),
      }
    );
    return res.data || res;
  },

  trackCopilotProposalEvent: async (
    workspaceId: string,
    conversationId: string,
    insightId: string,
    data: { eventType: 'EDITED' | 'USED' | 'SENT'; edited?: boolean; sentMessageId?: string }
  ) => {
    return apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/copilot/${insightId}/track`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  },

  createConversation: async (
    workspaceId: string,
    data: {
      customerName: string;
      customerPhone?: string;
      customerEmail?: string;
      category?: string;
      priority?: string;
      initialMessage?: string;
    }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/conversations`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.conversation || res.data?.conversation || res.data;
  },

  receiveCustomerMessage: async (
    workspaceId: string,
    conversationId: string,
    data: { content: string; customerName?: string }
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/customer-messages`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return res.message || res.data?.message || res.data;
  },

  getPulseStreamUrl: (workspaceId: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || '/api';
    return `${base}/workspaces/${workspaceId}/agent/pulse/stream`;
  },

  linkConversationTicket: async (
    workspaceId: string,
    conversationId: string,
    data: {
      title?: string;
      description?: string;
      priority?: string;
      category?: string;
      ticketId?: string;
      assignedAgentId?: string | null;
      handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
      sourceOrigin?: 'MANUAL' | 'AI_PROPOSED' | 'CONVERSATION';
      recommendedEstablishmentId?: string | null;
      customerEmail?: string;
      customerPhone?: string;
    }
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${conversationId}/ticket`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return res.ticket || res.data || res;
  },

  getProfile: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/profile`);
    return res.profile || res.data?.profile || res.data;
  },

  updateProfile: async (
    workspaceId: string,
    data: {
      availability?: 'AVAILABLE' | 'BUSY' | 'DND';
      autoAssignmentEnabled?: boolean;
      maxCapacity?: number;
      phone?: string;
      title?: string;
      notificationEmail?: boolean;
      notificationApp?: boolean;
    }
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/profile`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.profile ? { profile: res.profile } : res.data || res;
  },

  getPresence: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/presence`);
    return res.data || res;
  },

  sendPresenceHeartbeat: async (workspaceId: string, data: { tabId: string; idleMs: number }) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/presence/heartbeat`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data || res;
  },

  getPushVapidKey: async (workspaceId: string): Promise<string | null> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/push/vapid-key`);
    return res.data?.publicKey || res.publicKey || null;
  },

  getPushStatus: async (workspaceId: string, endpoint?: string) => {
    const qs = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/push/status${qs}`);
    return res.data || res;
  },

  subscribePush: async (workspaceId: string, subscription: PushSubscriptionJSON) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/push/subscribe`, {
      method: 'POST',
      body: JSON.stringify({ subscription }),
    });
    return res.data || res;
  },

  unsubscribePush: async (workspaceId: string, endpoint?: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/push/subscribe`, {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    });
    return res.data || res;
  },

  getBadges: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/badges`);
    return res.badges || res.data?.badges || null;
  },

  getNotifications: async (
    workspaceId: string,
    params?: { unreadOnly?: boolean; limit?: number; beforeCreatedAt?: string; sinceCreatedAt?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.unreadOnly) qs.set('unreadOnly', 'true');
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.beforeCreatedAt) qs.set('beforeCreatedAt', params.beforeCreatedAt);
    if (params?.sinceCreatedAt) qs.set('sinceCreatedAt', params.sinceCreatedAt);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/notifications${suffix}`);
    const payload = res.data || res;
    return {
      notifications: payload.notifications || [],
      unreadCount: Number(payload.unreadCount || 0),
      hasMore: Boolean(payload.hasMore),
    };
  },

  markNotificationRead: async (workspaceId: string, notificationId: string) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'POST' }
    );
    return res.data || res;
  },

  markAllNotificationsRead: async (workspaceId: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/agent/notifications/read-all`, {
      method: 'POST',
    });
    return res.data || res;
  },

  markConversationRead: async (
    workspaceId: string,
    conversationId: string,
    lastReadMessageId?: string | null
  ) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${encodeURIComponent(conversationId)}/read`,
      {
        method: 'POST',
        body: JSON.stringify(lastReadMessageId ? { lastReadMessageId } : {}),
      }
    );
    return res.data || res;
  },

  markConversationUnread: async (workspaceId: string, conversationId: string) => {
    const res = await apiRequest(
      `/workspaces/${workspaceId}/agent/conversations/${encodeURIComponent(conversationId)}/unread`,
      { method: 'POST' }
    );
    return res.data || res;
  },
};

// Auth API service
export const authApi = {
  getMe: async () => {
    const res = await apiRequest('/auth/me');
    return res.user;
  },

  logout: async () => {
    return apiRequest('/auth/logout', { method: 'POST' });
  },
};

export const commercialApi = {
  getUsage: async (workspaceId: string) => {
    const res = await apiRequest(`/commercial/usage?workspaceId=${encodeURIComponent(workspaceId)}`);
    return res.usage || res.data?.usage || null;
  },

  getHistory: async (workspaceId: string) => {
    const res = await apiRequest(`/commercial/history?workspaceId=${encodeURIComponent(workspaceId)}`);
    return {
      subscription: res.subscription ?? res.data?.subscription ?? null,
      usage: res.usage ?? res.data?.usage ?? null,
      receipts: res.receipts ?? res.data?.receipts ?? [],
      intents: res.intents ?? res.data?.intents ?? [],
    };
  },
};

export const controlCenterApi = {
  getEvents: async (
    workspaceId: string,
    query: ControlCenterEventsQuery = {}
  ): Promise<ControlCenterEventsResponse> => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, val]) => {
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        params.set(key, String(val));
      }
    });
    const qs = params.toString() ? `?${params.toString()}` : "";
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/events${qs}`);
    const payload = res.data || res;
    return {
      events: payload.events || [],
      hasMore: Boolean(payload.hasMore),
      nextCursorCommitSeq: payload.nextCursorCommitSeq || null,
      snapshotLatestCommitSeq: String(payload.snapshotLatestCommitSeq || "0"),
      minAvailableCommitSeq: String(payload.minAvailableCommitSeq || "0"),
    };
  },

  getTeamStatus: async (workspaceId: string): Promise<ControlCenterTeamMember[]> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/team-status`);
    return res.members || res.data?.members || [];
  },

  getAlerts: async (
    workspaceId: string,
    { limit = 40, includeAcknowledged = false }: { limit?: number; includeAcknowledged?: boolean } = {}
  ): Promise<ControlCenterAlertsResponse> => {
    const params = new URLSearchParams({
      limit: String(limit),
      includeAcknowledged: includeAcknowledged ? "true" : "false",
    });
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/alerts?${params.toString()}`);
    const payload = res.data || res;
    return {
      activeOperationalAlerts: payload.activeOperationalAlerts || {
        unassignedConversationsCount: 0,
        unassignedConversations: [],
        pendingHelpRequestsCount: 0,
        pendingHelpRequests: [],
      },
      historicalAlertEvents: payload.historicalAlertEvents || [],
    };
  },

  acknowledgeAlert: async (workspaceId: string, auditLogId: string, note?: string) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/alerts/${auditLogId}/acknowledge`, {
      method: "POST",
      body: JSON.stringify(note && note.trim() ? { note: note.trim() } : {}),
    });
    return res.acknowledgement || res.data?.acknowledgement || res.data;
  },

  markSeen: async (workspaceId: string, upToCommitSeq?: string | null) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/mark-seen`, {
      method: "POST",
      body: JSON.stringify(upToCommitSeq ? { upToCommitSeq } : {}),
    });
    return res.badge || res.data?.badge || null;
  },

  getStreamUrl: (workspaceId: string, lastEventId?: string | null) => {
    const base = `${API_BASE}/workspaces/${workspaceId}/control-center/stream`;
    if (lastEventId !== undefined && lastEventId !== null && String(lastEventId).trim() !== "") {
      return `${base}?lastEventId=${encodeURIComponent(String(lastEventId))}`;
    }
    return base;
  },

  getRetention: async (workspaceId: string): Promise<ControlCenterRetentionPolicy> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/retention`);
    return res.retention || res.data?.retention || { operationalDays: 365, sensitiveDays: 730 };
  },

  updateRetention: async (
    workspaceId: string,
    data: ControlCenterRetentionPolicy
  ): Promise<ControlCenterRetentionPolicy> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/control-center/retention`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return res.retention || res.data?.retention || data;
  },

  getDelegations: async (workspaceId: string): Promise<ControlCenterDelegationMember[]> => {
    const res = await apiRequest(`/workspaces/${workspaceId}/permissions/delegations`);
    return res.members || res.data?.members || [];
  },

  updateMemberDelegation: async (
    workspaceId: string,
    targetUserId: string,
    viewTeamActivity: boolean
  ) => {
    const res = await apiRequest(`/workspaces/${workspaceId}/members/${targetUserId}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ viewTeamActivity }),
    });
    return res.member || res.data?.member || res.data;
  },
};

