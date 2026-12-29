/**
 * Bonus joueurs (cahier des charges de LeCerf du 14/12/2026, bonus bloqué depuis le 15/12/2026).
 *
 * - Bonus proposés, jamais crédités d'office : le joueur accepte ou refuse. Plusieurs bonus peuvent être
 *   actifs en même temps, chacun avec son propre solde, valable 7 jours à partir de l'acceptation.
 * - Premier dépôt validé d'au moins 500 Ꞙ : bonus de 100 %, plafonné à 2 000 Ꞙ (B₀).
 * - Activité : 100, 200, 500, 1 000 Ꞙ à 100, 200, 500, 1 000 manches jouées avec de l'argent réel.
 * - Victoires (manches payantes gagnées) : statuts Bronze (50), Argent (250), Or (500), Diamant (1 000),
 *   Platinum (2 000), chacun avec un bonus égal au nombre de victoires.
 * - Bonus BLOQUÉ (LeCerf, 15/12/2026) : il ne sert jamais à miser, même si l'argent réel manque.
 *   Les mises et les gains ne touchent que l'argent réel (plus de collusion possible pour transformer le bonus).
 * - Déblocage (LeCerf, 15/12/2026) : quand le joueur a misé au total 30 × le bonus (somme des mises de ses manches
 *   payantes, gagnées ou perdues) dans les 7 jours qui suivent l'acceptation, le montant exact du bonus passe en argent réel.
 *   Le montant converti est plafonné à 1 × le bonus.
 * - À l'échéance, ou si le joueur demande un retrait avant le déblocage, le bonus passe à 0.
 *
 * La base applique les mêmes règles (fonction commit_table et bonus_*), ce fichier sert à l'affichage et aux tests.
 */
export const BONUS_MIN_DEPOSIT = 500;
export const BONUS_PERCENT = 100;
export const BONUS_CAP = 2_000;
/** Durée pour débloquer un bonus, à partir de son acceptation (LeCerf, 15/12/2026 : 7 jours au lieu de 15). */
export const BONUS_DAYS = 7;
/** Total des mises à atteindre avant l'échéance pour débloquer le bonus : 30 × le bonus. */
export const BONUS_WAGER = 30;
/** Montant maximum converti en argent réel : 1 × le bonus (LeCerf, 15/12/2026, au lieu de 10 ×). */
export const BONUS_MAX_CONVERSION = 1;

/** Total des mises à atteindre pour débloquer un bonus de ce montant. */
export function bonusTarget(initial: number): number {
  return BONUS_WAGER * initial;
}

/** Montant passé en argent réel au déblocage : le bonus, jamais plus d'1 × le bonus initial. */
export function bonusConversion(initial: number, balance = initial): number {
  return Math.max(0, Math.min(balance, BONUS_MAX_CONVERSION * initial));
}
/** Le joueur est prévenu 48 h puis 24 h avant l'échéance. */
export const BONUS_WARNING_HOURS = [48, 24] as const;

export type BonusStatus = "propose" | "refuse" | "actif" | "converti" | "expire" | "annule";

export const BONUS_STATUS_LABELS: Record<BonusStatus, string> = {
  propose: "À accepter",
  refuse: "Refusé",
  actif: "Bloqué",
  converti: "Débloqué (passé en argent réel)",
  expire: "Expiré",
  annule: "Annulé (retrait demandé)",
};

/** Bonus d'activité : seuil de manches jouées avec de l'argent réel = montant du bonus. */
export const ACTIVITY_BONUSES = [100, 200, 500, 1000] as const;

/** Statuts de victoire : seuil de victoires = montant du bonus. */
export const WIN_STATUSES = [
  { id: "bronze", label: "Bronze", wins: 50 },
  { id: "argent", label: "Argent", wins: 250 },
  { id: "or", label: "Or", wins: 500 },
  { id: "diamant", label: "Diamant", wins: 1000 },
  { id: "platinum", label: "Platinum", wins: 2000 },
] as const;

export type WinStatus = (typeof WIN_STATUSES)[number];

/**
 * Bonus de fidélité donné par un admin (LeCerf, 14/12/2026) : 100 Ꞙ, seulement aux joueurs qui ont au moins 1 000 victoires,
 * une fois par mois civil (heure du Cameroun). Proposé au joueur comme les autres bonus (accepter / refuser, mêmes règles).
 */
export const ADMIN_BONUS_AMOUNT = 100;
export const ADMIN_BONUS_MIN_WINS = 1_000;

/** Type du bonus admin pour un mois donné : « admin_2026-12 » (un seul par joueur et par mois). */
export function adminBonusKind(at: Date = new Date()): string {
  // Cameroun : UTC+1 toute l'année.
  const d = new Date(at.getTime() + 60 * 60 * 1000);
  return `admin_${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Statut atteint (null avant 50 victoires) et prochain palier. */
export function winStatus(wins: number): { current: WinStatus | null; next: WinStatus | null } {
  let current: WinStatus | null = null;
  for (const s of WIN_STATUSES) if (wins >= s.wins) current = s;
  const next = WIN_STATUSES.find((s) => wins < s.wins) ?? null;
  return { current, next };
}

/** Libellé d'un bonus à partir de sa sorte (premier_depot, activite_100, victoire_bronze…). */
export function bonusKindLabel(kind: string): string {
  if (kind === "premier_depot") return "Bonus de premier dépôt";
  const a = /^activite_(\d+)$/.exec(kind);
  if (a) return `Bonus ${Number(a[1]).toLocaleString("fr-FR")} manches`;
  const w = /^victoire_(\w+)$/.exec(kind);
  const st = w ? WIN_STATUSES.find((s) => s.id === w[1]) : undefined;
  if (st) return `Statut ${st.label}`;
  if (/^admin_\d{4}-\d{2}$/.test(kind)) return "Bonus de fidélité";
  if (isDailyBonus(kind)) return "Bonus quotidien";
  return "Bonus";
}

/** Pourquoi le bonus a été proposé. */
export function bonusKindReason(kind: string): string {
  if (kind === "premier_depot") return "pour ton premier dépôt";
  const a = /^activite_(\d+)$/.exec(kind);
  if (a) return `pour ${Number(a[1]).toLocaleString("fr-FR")} manches jouées avec de l'argent réel`;
  const w = /^victoire_(\w+)$/.exec(kind);
  const st = w ? WIN_STATUSES.find((s) => s.id === w[1]) : undefined;
  if (st) return `pour tes ${st.wins.toLocaleString("fr-FR")} victoires`;
  const m = /^admin_(\d{4})-(\d{2})$/.exec(kind);
  if (m) return `offert par l'équipe FapFap pour ${m[2]}/${m[1]}`;
  const q = /^quotidien_(\d{4})-(\d{2})-(\d{2})$/.exec(kind);
  if (q) return `${DAILY_BONUS_PERCENT} % de tes gains du ${q[3]}/${q[2]}/${q[1]}`;
  return "";
}

/**
 * Bonus quotidien (LeCerf, 29/12/2026) : chaque jour à minuit (heure du joueur), 1 % de ses gains de la journée écoulée
 * lui est proposé en ARGENT RÉEL (pas bloqué) ; s'il l'accepte, il est versé tout de suite sur son solde.
 * Gains = ce que le joueur a reçu sur ses manches payantes gagnées, commission déduite (sans sa mise rendue),
 * additionnés sur la journée puis arrondis au Ꞙ inférieur. Pris sur les commissions (Rakeback du Bilan).
 * Valable 7 jours comme les autres bonus (BONUS_DAYS) : une offre non acceptée dans ce délai expire.
 * La base applique la règle (fonction daily_bonus_offer).
 */
export const DAILY_BONUS_PERCENT = 1;

/** Bonus quotidien pour les gains d'une journée. */
export function dailyBonus(gains: number): number {
  if (!Number.isFinite(gains) || gains <= 0) return 0;
  return Math.floor((gains * DAILY_BONUS_PERCENT) / 100);
}

/** Sorte d'un bonus quotidien : « quotidien_2026-12-28 ». */
export function isDailyBonus(kind: string): boolean {
  return /^quotidien_\d{4}-\d{2}-\d{2}$/.test(kind);
}

/** Bonus initial B₀ pour un premier dépôt. */
export function firstDepositBonus(deposit: number): number {
  if (!Number.isFinite(deposit) || deposit < BONUS_MIN_DEPOSIT) return 0;
  return Math.min(Math.floor((deposit * BONUS_PERCENT) / 100), BONUS_CAP);
}

/** Échéance : 7 jours après l'acceptation. */
export function bonusExpiry(from: Date): Date {
  return new Date(from.getTime() + BONUS_DAYS * 24 * 3600 * 1000);
}

/** Solde jouable : l'argent réel seulement, le bonus bloqué ne se mise jamais (LeCerf, 15/12/2026). */
export function playable(real: number, _bonus = 0): number {
  return real;
}

export interface BonusInfo {
  id: number;
  kind: string;
  status: BonusStatus;
  /** Bonus initial B₀. */
  initial: number;
  /** Total des mises des manches payantes jouées depuis l'acceptation. */
  wagered: number;
  /** Objectif : 30 × le bonus. */
  target: number;
  /** Échéance (null tant que le bonus n'est pas accepté). */
  expiresAt: string | null;
  /** Solde de ce bonus (actif seulement ; le solde bonus du joueur est la somme des bonus actifs). */
  balance?: number;
  /** Montant passé en argent réel à la conversion. */
  converted?: number | null;
}

/** Heures restantes avant l'échéance (0 si dépassée). */
export function hoursLeft(expiresAt: string, now = new Date()): number {
  return Math.max(0, (Date.parse(expiresAt) - now.getTime()) / 3_600_000);
}

/** Texte « 3 j 4 h », « 5 h » ou « moins d'une heure ». */
export function timeLeftLabel(expiresAt: string, now = new Date()): string {
  const h = Math.floor(hoursLeft(expiresAt, now));
  if (h < 1) return hoursLeft(expiresAt, now) > 0 ? "moins d'une heure" : "terminé";
  const d = Math.floor(h / 24);
  return d > 0 ? `${d} j ${h % 24} h` : `${h} h`;
}

/** Avertissement 48 h puis 24 h avant l'échéance (null sinon). */
export function bonusWarning(info: Pick<BonusInfo, "status" | "expiresAt">, now = new Date()): string | null {
  if (info.status !== "actif" || !info.expiresAt) return null;
  const h = hoursLeft(info.expiresAt, now);
  if (h <= 0 || h > BONUS_WARNING_HOURS[0]) return null;
  return h <= BONUS_WARNING_HOURS[1]
    ? `Ton bonus expire dans moins de 24 h : mise ${BONUS_WAGER} × ton bonus pour le débloquer.`
    : `Ton bonus expire dans moins de 48 h : mise ${BONUS_WAGER} × ton bonus pour le débloquer.`;
}

/** Unité de l'application (aucune devise affichée). */
export const UNIT = "Ꞙ";

/** Montant avec l'unité : « 1 500 Ꞙ ». */
export function amountLabel(n: number): string {
  return `${n.toLocaleString("fr-FR")} ${UNIT}`;
}

/** Version des CGU que le joueur doit accepter avant son dépôt. */
export const CGU_VERSION = "2026-12-29";
