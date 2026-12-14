import { AuditCategory, ControlCenterEvent } from '@/types/controlCenter';

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  AUTH: 'Accès & Sessions',
  PRESENCE: 'Présence',
  CONVERSATION: 'Conversations',
  TICKET: 'Demandes clients',
  TEAM: 'Équipe',
  SECURITY: 'Sécurité',
  BILLING: 'Abonnement',
  SETTINGS: 'Paramètres',
  SYSTEM: 'Système',
};

const AVAILABILITY_LABELS: Record<string, string> = {
  AVAILABLE: 'Disponible',
  BUSY: 'Occupé',
  DND: 'Indisponible (Ne pas déranger)',
};

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'active',
  WAITING_CUSTOMER: 'en attente client',
  RESOLVED: 'résolue',
  CLOSED: 'clôturée',
  OPEN: 'ouvert',
  IN_PROGRESS: 'en cours',
  IN_AGENCY: 'en agence',
};

const CHANNEL_LABELS: Record<string, string> = {
  PORTAL: 'page publique',
  AGENT_OUTBOUND: 'poste agent',
  WHATSAPP: 'WhatsApp',
};

export interface FormattedAuditPresentation {
  actionLabel: string;
  sentence: string;
  objectLabel: string | null;
  contextChips: string[];
  navigationHref: string | null;
  navigationLabel: string | null;
}

function actor(event: ControlCenterEvent): string {
  if (event.actorName) return event.actorName;
  if (event.actorType === 'WORKER') return 'Le moteur automatisé';
  if (event.actorType === 'WEBHOOK') return 'La passerelle de paiement';
  if (event.actorType === 'SYSTEM') return 'Le système Zalisk';
  return 'Un collaborateur';
}

function convTarget(event: ControlCenterEvent): string {
  const customer = event.details?.customerName;
  return customer ? `la conversation avec ${customer}` : 'une conversation';
}

function ticketTarget(event: ControlCenterEvent): string {
  const ref = event.details?.reference;
  return ref ? `le dossier ${ref}` : 'un dossier client';
}

/**
 * Construit une représentation humaine, sobre et exacte pour chacune des actions réelles de AUDIT_ACTIONS,
 * avec un repli sûr pour toute action inconnue ou historique.
 */
export function formatAuditEvent(
  event: ControlCenterEvent,
  options: { canNavigateObjects?: boolean } = {}
): FormattedAuditPresentation {
  const who = actor(event);
  const d = event.details || {};
  const prev = event.previousValue || {};
  const next = event.newValue || {};
  const chips: string[] = [];

  let actionLabel = event.action.replace(/_/g, ' ').toLowerCase();
  let sentence = `${who} a effectué l'action ${actionLabel}.`;
  let objectLabel: string | null = null;

  switch (event.action) {
    // AUTH & SECURITY
    case 'WORKSPACE_SESSION_STARTED':
      actionLabel = 'Ouverture de session';
      sentence = `${who} s'est connecté à cet espace de travail.`;
      if (d.authMethod) chips.push(`Méthode : ${String(d.authMethod)}`);
      break;
    case 'WORKSPACE_SESSION_ENDED':
      actionLabel = 'Déconnexion';
      sentence = `${who} s'est déconnecté de l'espace de travail.`;
      break;
    case 'AUTH_SESSION_EXPIRED':
      actionLabel = 'Session expirée';
      sentence = `La session de ${event.actorName || 'cet utilisateur'} a expiré automatiquement.`;
      break;
    case 'SECURITY_LOGIN_LOCKOUT':
      actionLabel = 'Verrouillage sécurité';
      sentence = `Connexion temporairement verrouillée pour ${event.actorName || 'un compte'} après plusieurs échecs.`;
      if (d.lockSeconds) chips.push(`Durée : ${d.lockSeconds}s`);
      break;
    case 'SECURITY_UNRECOGNIZED_DEVICE':
      actionLabel = 'Nouvel appareil';
      sentence = `${who} s'est connecté depuis un appareil ou navigateur non reconnu.`;
      if (d.deviceLabel) chips.push(String(d.deviceLabel));
      break;
    case 'TEAM_PERMISSION_GRANTED':
      actionLabel = 'Délégation accordée';
      sentence = `${who} a accordé l'accès au Centre de contrôle à ${d.targetName || 'un responsable'}.`;
      objectLabel = d.targetRole ? String(d.targetRole) : null;
      break;
    case 'TEAM_PERMISSION_REVOKED':
      actionLabel = 'Délégation retirée';
      sentence = `${who} a retiré l'accès au Centre de contrôle à ${d.targetName || 'un responsable'}.`;
      objectLabel = d.targetRole ? String(d.targetRole) : null;
      break;
    case 'AUDIT_ALERT_ACKNOWLEDGED':
      actionLabel = 'Alerte acquittée';
      sentence = `${who} a acquitté une alerte de supervision (${d.targetAction || 'historique'}).`;
      break;

    // PRESENCE & AVAILABILITY
    case 'PRESENCE_ONLINE':
      actionLabel = 'Passage en ligne';
      sentence = `${who} est maintenant en ligne.`;
      if (next.activeSessions) chips.push(`${next.activeSessions} session(s)`);
      break;
    case 'PRESENCE_AWAY':
      actionLabel = 'Passage absent';
      sentence = `${who} est passé en mode absent après une période d'inactivité.`;
      break;
    case 'PRESENCE_OFFLINE_EXPLICIT':
      actionLabel = 'Hors ligne (explicite)';
      sentence = `${who} a quitté l'espace de travail et est désormais hors ligne.`;
      break;
    case 'PRESENCE_OFFLINE_TIMEOUT':
      actionLabel = 'Hors ligne (expiration)';
      sentence = `${event.actorName || 'Un agent'} est passé hors ligne suite à l'expiration de son signal de présence.`;
      break;
    case 'AGENT_AVAILABILITY_CHANGED': {
      const targetName = d.targetName || who;
      const newAvail = AVAILABILITY_LABELS[next.availability] || String(next.availability || 'modifiée');
      actionLabel = 'Disponibilité modifiée';
      if (next.availability === 'DND' || next.availability === 'BUSY') {
        sentence =
          d.targetName && d.targetUserId !== event.userId
            ? `${who} a passé ${targetName} en statut « ${newAvail} ».`
            : `${targetName} est maintenant ${newAvail.toLowerCase()}.`;
      } else {
        sentence =
          d.targetName && d.targetUserId !== event.userId
            ? `${who} a rendu ${targetName} disponible.`
            : `${targetName} est maintenant disponible.`;
      }
      if (prev.availability && next.availability) {
        chips.push(
          `${AVAILABILITY_LABELS[prev.availability] || prev.availability} -> ${newAvail}`
        );
      }
      break;
    }

    // CONVERSATIONS
    case 'CONVERSATION_CREATED': {
      actionLabel = 'Nouvelle conversation';
      const chan = CHANNEL_LABELS[next.channel || d.channel] || d.channel;
      sentence = `Une nouvelle conversation avec ${d.customerName || 'un client'} a été créée${chan ? ` via ${chan}` : ''}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.category) chips.push(String(d.category));
      break;
    }
    case 'CONVERSATION_ASSIGNED':
      actionLabel = 'Conversation attribuée';
      if (event.actorType === 'SYSTEM') {
        sentence = `Grâce au moteur d'attribution, ${convTarget(event)} a été confiée à ${d.assignedAgentName || 'un agent'}.`;
      } else {
        sentence = `${who} a attribué ${convTarget(event)} à ${d.assignedAgentName || 'un agent'}.`;
      }
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.workloadCount && d.maxCapacity) {
        chips.push(`Charge : ${d.workloadCount}/${d.maxCapacity}`);
      }
      break;
    case 'CONVERSATION_UNASSIGNED_QUEUE':
      actionLabel = 'Mise en file d\'attente';
      sentence = `${convTarget(event)} a été placée en file d'attente sans responsable attribué.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.reason) chips.push(String(d.reason));
      break;
    case 'CONVERSATION_REASSIGNED':
      actionLabel = 'Conversation réaffectée';
      if (next.assignedAgentId === null) {
        sentence = `${who} a remis ${convTarget(event)} en file d'attente.`;
      } else {
        sentence = `${who} a réaffecté ${convTarget(event)}${d.targetAgentName ? ` à ${d.targetAgentName}` : ''}.`;
      }
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.reason) chips.push(String(d.reason));
      break;
    case 'CONVERSATION_REPLY_SENT':
      actionLabel = 'Réponse envoyée';
      sentence = `${who} a répondu à ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'CONVERSATION_INTERNAL_NOTE_ADDED':
      actionLabel = 'Note interne';
      sentence = `${who} a ajouté une note interne sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'CONVERSATION_STATUS_CHANGED': {
      const nextSt = STATUS_LABELS[next.status] || next.status || 'modifié';
      actionLabel = 'Statut conversation';
      if (next.status === 'RESOLVED') {
        sentence = `${who} a résolu ${convTarget(event)}.`;
      } else if (next.status === 'CLOSED') {
        sentence = `${who} a clôturé ${convTarget(event)}.`;
      } else if (d.reason === 'CUSTOMER_REOPENED') {
        sentence = `Un client a réouvert ${convTarget(event)}.`;
      } else {
        sentence = `${who} a passé ${convTarget(event)} au statut ${nextSt}.`;
      }
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (prev.status && next.status) chips.push(`${prev.status} -> ${next.status}`);
      break;
    }
    case 'CONVERSATION_SHARED':
      actionLabel = 'Conversation partagée';
      sentence = `${who} a partagé ${convTarget(event)} avec ${d.targetAgentName || 'un collègue'}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (next.accessLevel) chips.push(next.accessLevel === 'CONTRIBUTE' ? 'Contribution' : 'Lecture seule');
      break;
    case 'CONVERSATION_SHARE_REVOKED':
      actionLabel = 'Partage révoqué';
      sentence = `${who} a révoqué le partage sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'CONVERSATION_SHARE_EXPIRED':
      actionLabel = 'Partage expiré';
      sentence = `Un partage temporaire de conversation a expiré automatiquement.`;
      break;
    case 'CONVERSATION_HELP_REQUESTED':
      actionLabel = 'Demande d\'assistance';
      sentence = `${who} a demandé l'assistance d'un responsable sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;

    // SUPERVISION IA & COORDINATION AGENTS
    case 'AI_CONVERSATION_STARTED':
      actionLabel = 'Prise en charge IA démarrée';
      sentence = `L'assistant IA a commencé à traiter ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.category) chips.push(String(d.category));
      break;
    case 'AI_CONVERSATION_COMPLETED':
      actionLabel = 'Traitement IA terminé';
      sentence = `L'assistant IA a clôturé son traitement sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'AI_HANDOFF_PROPOSED':
      actionLabel = 'Relais IA proposé';
      sentence = `L'assistant IA a pressenti ${d.proposedAgentName || 'un conseiller'} pour reprendre ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.targetRole) chips.push(`Rôle : ${String(d.targetRole)}`);
      if (d.reasonCode) chips.push(String(d.reasonCode));
      break;
    case 'AI_HANDOFF_ACCEPTED':
      actionLabel = 'Reprise IA acceptée';
      sentence = `${d.assignedAgentName || who} a accepté la reprise de ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'AI_HANDOFF_DECLINED':
      actionLabel = 'Reprise IA déclinée';
      sentence = `${d.declinedByName || who} a décliné la proposition sur ${convTarget(event)} — nouvelle recherche lancée.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'AI_HANDOFF_NO_CANDIDATE':
      actionLabel = 'Relais IA en attente';
      sentence = `Aucun conseiller disponible pour reprendre ${convTarget(event)} — conversation mise en file d'attente.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.targetRole) chips.push(`Rôle requis : ${String(d.targetRole)}`);
      break;
    case 'AI_HANDOFF_ERROR':
      actionLabel = 'Incident transfert IA';
      sentence = `Une erreur technique est survenue lors du transfert IA de ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'AI_HUMAN_TAKEOVER':
      actionLabel = 'Reprise manuelle humaine';
      sentence = `${d.assignedAgentName || who} a pris la main sur ${convTarget(event)} et suspendu l'IA.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'COPILOT_AUTO_REPLY_SENT':
      actionLabel = 'Réponse automatique IA';
      sentence = `L'assistant IA a envoyé une réponse vérifiée sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'COPILOT_AUTO_CLARIFICATION_SENT':
      actionLabel = 'Clarification IA envoyée';
      sentence = `L'assistant IA a demandé une précision au client sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;
    case 'COPILOT_AUTO_ESCALATED_TO_HUMAN':
      actionLabel = 'Escalade IA vers humain';
      sentence = `L'assistant IA a demandé une intervention humaine sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      if (d.reasonCode) chips.push(String(d.reasonCode));
      break;
    case 'COPILOT_AI_PAUSED_TOGGLED':
      actionLabel = next.aiPaused ? 'IA suspendue' : 'IA réactivée';
      sentence = next.aiPaused
        ? `${who} a suspendu le traitement IA sur ${convTarget(event)}.`
        : `${who} a réactivé le traitement IA sur ${convTarget(event)}.`;
      objectLabel = d.customerName ? String(d.customerName) : null;
      break;

    // TICKETS
    case 'TICKET_CREATED':
      actionLabel = 'Dossier créé';
      sentence = `${who} a créé ${ticketTarget(event)}${d.customerName ? ` pour ${d.customerName}` : ''}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      if (d.priority) chips.push(`Priorité ${d.priority}`);
      break;
    case 'TICKET_ASSIGNED':
      actionLabel = 'Dossier attribué';
      sentence =
        event.actorType === 'SYSTEM'
          ? `${ticketTarget(event)} a été attribué automatiquement${d.assignedAgentName ? ` à ${d.assignedAgentName}` : ''}.`
          : `${who} a attribué ${ticketTarget(event)}${d.assignedAgentName ? ` à ${d.assignedAgentName}` : ''}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;
    case 'TICKET_REASSIGNED':
      actionLabel = 'Dossier réaffecté';
      sentence = `${who} a réaffecté ${ticketTarget(event)}${d.targetAgentName ? ` à ${d.targetAgentName}` : ''}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;
    case 'TICKET_STATUS_CHANGED':
      actionLabel = 'Statut dossier';
      sentence = `${who} a changé le statut de ${ticketTarget(event)} vers ${STATUS_LABELS[next.status] || next.status || 'un nouvel état'}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      if (prev.status && next.status) chips.push(`${prev.status} -> ${next.status}`);
      break;
    case 'TICKET_PRIORITY_CHANGED':
      actionLabel = 'Priorité dossier';
      sentence = `${who} a modifié la priorité de ${ticketTarget(event)} (${prev.priority || '?'} -> ${next.priority || '?'}).`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;
    case 'TICKET_NOTE_ADDED':
      actionLabel = 'Note sur dossier';
      sentence = `${who} a ajouté une note interne sur ${ticketTarget(event)}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;
    case 'TICKET_SHARED':
      actionLabel = 'Dossier partagé';
      sentence = `${who} a partagé ${ticketTarget(event)} avec ${d.targetName || 'un collègue'}.`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;
    case 'TICKET_SHARE_EXPIRED':
      actionLabel = 'Partage dossier expiré';
      sentence = `Un partage temporaire sur un dossier client a expiré automatiquement.`;
      break;
    case 'TICKET_CONVERSATION_LINKED':
      actionLabel = 'Dossier lié';
      sentence = `${who} a lié ${ticketTarget(event)} à une conversation client.`;
      objectLabel = d.reference ? String(d.reference) : null;
      break;

    // TEAM & SKILLS
    case 'TEAM_INVITATION_CREATED':
      actionLabel = 'Invitation envoyée';
      sentence = `${who} a invité un nouveau collaborateur (rôle ${d.role || next.role || 'AGENT'}).`;
      break;
    case 'TEAM_INVITATION_ACCEPTED':
      actionLabel = 'Invitation acceptée';
      sentence = `${who} a rejoint l'équipe en tant que ${d.role || next.role || 'collaborateur'}.`;
      break;
    case 'TEAM_INVITATION_REVOKED':
      actionLabel = 'Invitation annulée';
      sentence = `${who} a annulé une invitation en attente (rôle ${d.role || 'AGENT'}).`;
      break;
    case 'MEMBER_SUSPENDED':
      actionLabel = 'Collaborateur suspendu';
      sentence = `${who} a suspendu l'accès de ${d.targetName || 'un collaborateur'}.`;
      if (d.reason) chips.push(String(d.reason));
      break;
    case 'MEMBER_REACTIVATED':
      actionLabel = 'Collaborateur réactivé';
      sentence = `${who} a réactivé l'accès de ${d.targetName || 'un collaborateur'}.`;
      break;
    case 'MEMBER_COMMERCIAL_REACTIVATED':
      actionLabel = 'Réactivation commerciale';
      sentence = `L'accès de ${d.targetName || 'un collaborateur'} a été réactivé suite à la mise à niveau du forfait.`;
      break;
    case 'SKILL_CREATED':
      actionLabel = 'Compétence créée';
      sentence = `${who} a créé la compétence « ${d.skillName || next.name || 'SAV'} ».`;
      break;
    case 'SKILL_UPDATED':
      actionLabel = 'Compétence modifiée';
      sentence = `${who} a mis à jour la compétence « ${d.skillName || next.name || 'SAV'} ».`;
      break;
    case 'SKILL_ASSIGNED':
      actionLabel = 'Compétence attribuée';
      sentence = `${who} a attribué la compétence « ${d.skillName || 'SAV'} » à ${d.targetName || 'un agent'}.`;
      break;
    case 'SKILL_REMOVED':
      actionLabel = 'Compétence retirée';
      sentence = `${who} a retiré la compétence « ${d.skillName || 'SAV'} » à ${d.targetName || 'un agent'}.`;
      break;
    case 'AGENT_CAPACITY_CHANGED':
      actionLabel = 'Capacité modifiée';
      sentence = `${who} a ajusté la capacité simultanée de ${d.targetName || 'cet agent'} à ${next.maxCapacity ?? '?'} conversations.`;
      if (prev.maxCapacity !== undefined && next.maxCapacity !== undefined) {
        chips.push(`${prev.maxCapacity} -> ${next.maxCapacity}`);
      }
      break;
    case 'AGENT_AUTO_ASSIGN_TOGGLED':
      actionLabel = 'Auto-attribution';
      sentence = `${who} a ${next.autoAssignmentEnabled ? 'activé' : 'désactivé'} l'attribution automatique pour ${d.targetName || 'cet agent'}.`;
      break;

    // SETTINGS & BILLING
    case 'WORKSPACE_SETTINGS_UPDATED':
      actionLabel = 'Paramètres modifiés';
      sentence = `${who} a mis à jour la configuration de l'espace de travail.`;
      if (Array.isArray(d.updatedFields) && d.updatedFields.length > 0) {
        chips.push(d.updatedFields.slice(0, 4).join(', '));
      }
      break;
    case 'ESTABLISHMENT_CREATED':
      actionLabel = 'Établissement créé';
      sentence = `${who} a créé l'établissement « ${next.name || 'SAV'} ».`;
      if (next.city) chips.push(String(next.city));
      break;
    case 'ESTABLISHMENT_UPDATED':
      actionLabel = 'Établissement modifié';
      sentence = `${who} a modifié l'établissement « ${next.name || prev.name || 'SAV'} ».`;
      break;
    case 'ESTABLISHMENT_DELETED':
      actionLabel = 'Établissement supprimé';
      sentence = `${who} a supprimé l'établissement « ${prev.name || 'SAV'} ».`;
      break;
    case 'SUBSCRIPTION_UPGRADED':
      actionLabel = 'Forfait mis à niveau';
      sentence = `L'abonnement est passé de ${prev.plan || '?'} à ${next.plan || '?'}.`;
      if (d.amountXaf) chips.push(`${Number(d.amountXaf).toLocaleString('fr-FR')} ${d.currency || 'XAF'}`);
      break;
    case 'AUDIT_RETENTION_UPDATED':
      actionLabel = 'Rétention modifiée';
      sentence = `${who} a modifié la politique de rétention du Centre de contrôle (${next.operationalDays || '?'}j / ${next.sensitiveDays || '?'}j).`;
      break;

    // Legacy commercial / notifications
    case 'DOWNGRADE_SCHEDULED':
      actionLabel = 'Rétrogradation planifiée';
      sentence = `${who} a programmé un changement de forfait en fin de période.`;
      break;
    case 'DOWNGRADE_APPLIED':
      actionLabel = 'Rétrogradation appliquée';
      sentence = `La rétrogradation programmée du forfait a été appliquée.`;
      break;
    case 'DOWNGRADE_CANCELLED':
    case 'DOWNGRADE_OBSOLETE_CANCELLED':
      actionLabel = 'Rétrogradation annulée';
      sentence = `Une demande de rétrogradation a été annulée.`;
      break;
    case 'INVITATION_EMAIL_DISPATCHED':
    case 'INVITATION_EMAIL_DISPATCHED_POST_ACCEPTANCE':
      actionLabel = 'E-mail d\'invitation';
      sentence = `L'e-mail d'invitation collaborateur (${d.role || 'AGENT'}) a été expédié.`;
      break;

    default:
      break;
  }

  let navigationHref: string | null = null;
  let navigationLabel: string | null = null;

  if (options.canNavigateObjects) {
    if (event.entityType === 'CONVERSATION' && event.entityId) {
      navigationHref = `/app/conversations?id=${encodeURIComponent(event.entityId)}`;
      navigationLabel = 'Ouvrir la conversation';
    } else if (event.entityType === 'TICKET' && event.entityId) {
      navigationHref = `/app/tickets?ticketId=${encodeURIComponent(event.entityId)}`;
      navigationLabel = 'Ouvrir le dossier';
    }
  }

  return {
    actionLabel,
    sentence,
    objectLabel,
    contextChips: chips,
    navigationHref,
    navigationLabel,
  };
}
