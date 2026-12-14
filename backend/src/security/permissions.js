/**
 * Centralized RBAC and granular permissions matrix for Zadesk
 */

export const ROLES = {
  OWNER: "OWNER",
  ADMIN: "ADMIN",
  MANAGER: "MANAGER", // Superviseur SAV
  AGENT: "AGENT",     // Agent SAV
};

export const PERMISSIONS = {
  // Tickets
  TICKETS_VIEW_ASSIGNED: "tickets:view_assigned",
  TICKETS_VIEW_SHARED: "tickets:view_shared",
  TICKETS_VIEW_ALL: "tickets:view_all",
  TICKETS_CREATE: "tickets:create",
  TICKETS_UPDATE_ASSIGNED: "tickets:update_assigned",
  TICKETS_RESOLVE_ASSIGNED: "tickets:resolve_assigned",
  TICKETS_REASSIGN: "tickets:reassign",
  TICKETS_SHARE: "tickets:share",

  // Conversations
  CONVERSATIONS_VIEW_ASSIGNED: "conversations:view_assigned",
  CONVERSATIONS_VIEW_SHARED: "conversations:view_shared",
  CONVERSATIONS_VIEW_ALL: "conversations:view_all",
  CONVERSATIONS_REPLY: "conversations:reply",
  CONVERSATIONS_INTERNAL_NOTE: "conversations:internal_note",
  CONVERSATIONS_REASSIGN: "conversations:reassign",
  CONVERSATIONS_LINK_TICKET: "conversations:link_ticket",

  // Team & Agent management
  TEAM_VIEW: "team:view",
  TEAM_MANAGE: "team:manage",
  SKILLS_VALIDATE: "skills:validate",

  // Profile
  PROFILE_VIEW_SELF: "profile:view_self",
  PROFILE_UPDATE_SELF: "profile:update_self",

  // Reports & Settings
  REPORTS_VIEW: "reports:view",
  SETTINGS_MANAGE: "settings:manage",

  // Control Center & Team Activity Supervision
  VIEW_TEAM_ACTIVITY: "team_activity:view",
  DELEGATE_TEAM_ACTIVITY: "team_activity:delegate",

  // AI Conversation Supervision & Human Takeover
  AI_CONVERSATIONS_VIEW: "ai_conversations:view",
  AI_CONVERSATIONS_TAKEOVER: "ai_conversations:takeover",
};

export const DELEGABLE_PERMISSIONS = [PERMISSIONS.VIEW_TEAM_ACTIVITY];
export const AI_SUPERVISION_DELEGABLE_PERMISSIONS = [
  PERMISSIONS.AI_CONVERSATIONS_VIEW,
  PERMISSIONS.AI_CONVERSATIONS_TAKEOVER,
];
export const DELEGATION_ELIGIBLE_ROLES = [ROLES.ADMIN, ROLES.MANAGER];

/**
 * Role to permissions mapping.
 * Note: ADMIN keeps all 22 historical permissions (including SETTINGS_MANAGE)
 * while excluding VIEW_TEAM_ACTIVITY and DELEGATE_TEAM_ACTIVITY by default.
 */
export const ROLE_PERMISSIONS = {
  [ROLES.OWNER]: Object.values(PERMISSIONS),
  [ROLES.ADMIN]: Object.values(PERMISSIONS).filter(
    (p) => p !== PERMISSIONS.VIEW_TEAM_ACTIVITY && p !== PERMISSIONS.DELEGATE_TEAM_ACTIVITY
  ),
  [ROLES.MANAGER]: [
    PERMISSIONS.TICKETS_VIEW_ASSIGNED,
    PERMISSIONS.TICKETS_VIEW_SHARED,
    PERMISSIONS.TICKETS_VIEW_ALL,
    PERMISSIONS.TICKETS_CREATE,
    PERMISSIONS.TICKETS_UPDATE_ASSIGNED,
    PERMISSIONS.TICKETS_RESOLVE_ASSIGNED,
    PERMISSIONS.TICKETS_REASSIGN,
    PERMISSIONS.TICKETS_SHARE,
    PERMISSIONS.CONVERSATIONS_VIEW_ASSIGNED,
    PERMISSIONS.CONVERSATIONS_VIEW_SHARED,
    PERMISSIONS.CONVERSATIONS_VIEW_ALL,
    PERMISSIONS.CONVERSATIONS_REPLY,
    PERMISSIONS.CONVERSATIONS_INTERNAL_NOTE,
    PERMISSIONS.CONVERSATIONS_REASSIGN,
    PERMISSIONS.CONVERSATIONS_LINK_TICKET,
    PERMISSIONS.TEAM_VIEW,
    PERMISSIONS.SKILLS_VALIDATE,
    PERMISSIONS.PROFILE_VIEW_SELF,
    PERMISSIONS.PROFILE_UPDATE_SELF,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.AI_CONVERSATIONS_VIEW,
    PERMISSIONS.AI_CONVERSATIONS_TAKEOVER,
  ],
  [ROLES.AGENT]: [
    PERMISSIONS.TICKETS_VIEW_ASSIGNED,
    PERMISSIONS.TICKETS_VIEW_SHARED,
    PERMISSIONS.TICKETS_CREATE,
    PERMISSIONS.TICKETS_UPDATE_ASSIGNED,
    PERMISSIONS.TICKETS_RESOLVE_ASSIGNED,
    PERMISSIONS.CONVERSATIONS_VIEW_ASSIGNED,
    PERMISSIONS.CONVERSATIONS_VIEW_SHARED,
    PERMISSIONS.CONVERSATIONS_REPLY,
    PERMISSIONS.CONVERSATIONS_INTERNAL_NOTE,
    PERMISSIONS.CONVERSATIONS_LINK_TICKET,
    PERMISSIONS.PROFILE_VIEW_SELF,
    PERMISSIONS.PROFILE_UPDATE_SELF,
  ],
};

/**
 * Check if a role has a given permission statically
 */
export function hasPermission(role, permission) {
  if (!role) return false;
  const perms = ROLE_PERMISSIONS[role] || [];
  return perms.includes(permission);
}

/**
 * Check effective workspace permission for an active membership,
 * accounting for explicit OWNER-granted delegations (ADMIN / MANAGER only).
 */
export function hasWorkspacePermission(membership, permission) {
  if (!membership || membership.status !== "ACTIVE" || !permission) {
    return false;
  }
  if (membership.role === ROLES.OWNER) {
    return true;
  }
  if (hasPermission(membership.role, permission)) {
    return true;
  }
  if (
    DELEGABLE_PERMISSIONS.includes(permission) &&
    DELEGATION_ELIGIBLE_ROLES.includes(membership.role) &&
    Array.isArray(membership.delegatedPermissions)
  ) {
    return membership.delegatedPermissions.includes(permission);
  }
  if (
    AI_SUPERVISION_DELEGABLE_PERMISSIONS.includes(permission) &&
    Array.isArray(membership.delegatedPermissions)
  ) {
    return membership.delegatedPermissions.includes(permission);
  }
  return false;
}

/**
 * Default automatic conversation/ticket assignment participation per role.
 * OWNER, ADMIN and MANAGER are excluded by default (opt-in only) so supervision
 * never hijacks customer conversations unless explicitly enabled by the user.
 */
export function getDefaultAutoAssignmentForRole(role) {
  return role === ROLES.AGENT;
}
