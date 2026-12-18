import type { DayStatus, EventType, Role } from "./types";

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "Super administrateur", admin: "Administrateur", hr_manager: "Responsable RH",
  site_manager: "Chef de chantier / site", team_leader: "Chef d'équipe", employee: "Employé",
};
export const EVENT_LABEL: Record<EventType, string> = {
  ENTRY: "Entrée", EXIT: "Sortie", HOURLY: "Contrôle photo", BREAK_START: "Début de pause", BREAK_END: "Fin de pause",
  TRAVEL_START: "Départ en déplacement", SITE_CHANGE: "Arrivée sur un site",
};
export const STATUS: Record<DayStatus, { label: string; tone: "ok" | "warn" | "bad" | "info" | "muted" }> = {
  worked: { label: "Travaillé", tone: "ok" },
  worked_holiday: { label: "Travaillé (férié)", tone: "info" },
  worked_rest_day: { label: "Travaillé (repos)", tone: "info" },
  in_progress: { label: "En cours", tone: "info" },
  missing_punch: { label: "Pointage manquant", tone: "warn" },
  leave: { label: "Absence autorisée", tone: "muted" },
  holiday: { label: "Férié", tone: "muted" },
  absent_unjustified: { label: "Absence injustifiée", tone: "bad" },
  absent_justified: { label: "Absence justifiée", tone: "muted" },
  not_expected: { label: "Non attendu", tone: "muted" },
  no_record: { label: "Aucun pointage", tone: "warn" },
  planned: { label: "Prévu", tone: "muted" },
  rest_day: { label: "Repos", tone: "muted" },
};
export const FLAG_LABEL: Record<string, string> = {
  offline: "Pointé hors ligne",
  site_not_assigned: "Site non affecté",
  no_site: "Site non indiqué",
  no_position: "Position non fournie",
  outside_geofence: "Hors zone du site",
  low_accuracy: "Position imprécise",
  missing_exit: "Sortie manquante",
  missing_entry: "Entrée manquante",
  missed_hourly_check: "Contrôle photo manqué",
  break_too_short: "Pause insuffisante",
};
export const flagLabel = (f: string) => FLAG_LABEL[f] ?? f;
export const SITE_KIND: Record<string, string> = { office: "Bureau", site: "Chantier", remote: "Télétravail", other: "Autre" };
export const GEOFENCE_MODE: Record<string, string> = { off: "Pas de contrôle", flag: "Signaler hors zone", enforce: "Refuser hors zone" };
export const REQUEST_STATUS: Record<string, string> = { pending: "En attente", approved: "Validée", rejected: "Refusée", cancelled: "Annulée" };
export const CORRECTION_KIND: Record<string, string> = { add: "Ajouter un pointage", void: "Annuler un pointage", retime: "Corriger l'heure" };
