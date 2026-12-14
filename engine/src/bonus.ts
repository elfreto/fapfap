/**
 * Bonus joueurs (cahier des charges de LeCerf du 14/12/2026, puis bonus d'activité et de victoire le même jour).
 *
 * - Bonus proposés, jamais crédités d'office : le joueur accepte ou refuse. Plusieurs bonus peuvent être
 *   actifs en même temps (LeCerf, 14/12/2026), chacun avec son propre solde, valable 15 jours à partir de l'acceptation. Mêmes règles de conversion, d'expiration et de retrait pour tous.
 * - Premier dépôt validé d'au moins 500 Ꞙ : bonus de 100 %, plafonné à 2 000 Ꞙ (B₀).
 * - Activité : 100, 200, 500, 1 000 Ꞙ à 100, 200, 500, 1 000 manches jouées avec de l'argent réel.
 * - Victoires (manches payantes gagnées) : statuts Bronze (50), Argent (250), Or (500), Diamant (1 000),
 *   Platinum (2 000), chacun avec un bonus égal au nombre de victoires.
 * - Deux soldes : argent réel (retirable) et bonus (jouable seulement). Une mise puise d'abord dans l'argent réel.
 * - Gain d'une manche : la mise est rendue à sa caisse d'origine, le gain net (après commission de 8 %)
 *   est réparti au prorata de l'origine de la mise ; la part bonus reste en bonus, sans plafond.
 * - Wagering : quand le cumul des mises depuis le premier dépôt atteint 30 × B₀ avant l'échéance,
 *   le solde bonus passe en argent réel, plafonné à 10 × B₀ (l'excédent est annulé).
 * - À l'échéance, ou si le joueur demande un retrait avant la conversion, le solde bonus passe à 0.
 *
 * La base applique les mêmes règles (fonction commit_table et bonus_*), ce fichier sert à l'affichage et aux tests.
 */
export const BONUS_MIN_DEPOSIT = 500;
export const BONUS_PERCENT = 100;
export const BONUS_CAP = 2_000;
export const BONUS_DAYS = 15;
export const BONUS_WAGER_MULTIPLIER = 30;
export const BONUS_CONVERSION_CAP_MULTIPLIER = 10;
/** Le joueur est prévenu 48 h puis 24 h avant l'échéance. */
export const BONUS_WARNING_HOURS = [48, 24] as const;

export type BonusStatus = "propose" | "refuse" | "actif" | "converti" | "expire" | "annule";

export const BONUS_STATUS_LABELS: Record<BonusStatus, string> = {
  propose: "À accepter",
  refuse: "Refusé",
  actif: "En cours",
  converti: "Converti en argent réel",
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
  return "";
}

/** Bonus initial B₀ pour un premier dépôt. */
export function firstDepositBonus(deposit: number): number {
  if (!Number.isFinite(deposit) || deposit < BONUS_MIN_DEPOSIT) return 0;
  return Math.min(Math.floor((deposit * BONUS_PERCENT) / 100), BONUS_CAP);
}

/** Cumul de mises à atteindre pour convertir le bonus : 30 × B₀. */
export function wagerTarget(initial: number): number {
  return BONUS_WAGER_MULTIPLIER * initial;
}

/** Montant passé en argent réel à la conversion : tout le solde bonus, plafonné à 10 × B₀. */
export function conversionAmount(bonusBalance: number, initial: number): number {
  return Math.max(0, Math.min(bonusBalance, BONUS_CONVERSION_CAP_MULTIPLIER * initial));
}

/** Échéance : 15 jours (360 h) après le dépôt. */
export function bonusExpiry(from: Date): Date {
  return new Date(from.getTime() + BONUS_DAYS * 24 * 3600 * 1000);
}

/** Solde jouable : argent réel + bonus. */
export function playable(real: number, bonus: number): number {
  return real + bonus;
}

/** Part réelle et part bonus d'un paiement : l'argent réel d'abord. */
export function splitPayment(amount: number, real: number): { real: number; bonus: number } {
  const r = Math.min(amount, Math.max(real, 0));
  return { real: r, bonus: amount - r };
}

/**
 * Répartition du gain net du vainqueur, au prorata de l'origine de sa mise.
 * Ꞙ entiers : la part réelle est arrondie à l'unité supérieure (en faveur du joueur), le reste va au bonus.
 */
export function splitGain(netGain: number, stake: number, real: number): { real: number; bonus: number } {
  if (stake <= 0 || netGain <= 0) return { real: netGain, bonus: 0 };
  const stakeReal = Math.min(stake, Math.max(real, 0));
  const r = Math.ceil((netGain * stakeReal) / stake);
  return { real: r, bonus: netGain - r };
}

/**
 * Variation de chaque caisse sur une manche réglée. `net` = variation totale de chaque joueur (settle().net),
 * `wallets` = soldes réels et bonus avant le règlement.
 */
export function splitRound(
  net: Readonly<Record<string, number>>,
  stake: number,
  wallets: Readonly<Record<string, { real: number; bonus: number }>>,
): Record<string, { real: number; bonus: number }> {
  const out: Record<string, { real: number; bonus: number }> = {};
  for (const [id, amount] of Object.entries(net)) {
    const w = wallets[id] ?? { real: 0, bonus: 0 };
    if (amount < 0) {
      const s = splitPayment(-amount, w.real);
      out[id] = { real: 0 - s.real, bonus: s.bonus === 0 ? 0 : -s.bonus };
    } else {
      out[id] = splitGain(amount, stake, w.real);
    }
  }
  return out;
}

export interface BonusInfo {
  id: number;
  kind: string;
  status: BonusStatus;
  /** Bonus initial B₀. */
  initial: number;
  /** Cumul des mises comptées. */
  wagered: number;
  /** Objectif : 30 × B₀. */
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
    ? "Ton bonus expire dans moins de 24 h : atteins l'objectif de mises pour le garder."
    : "Ton bonus expire dans moins de 48 h : atteins l'objectif de mises pour le garder.";
}

/** Unité de l'application (aucune devise affichée). */
export const UNIT = "Ꞙ";

/** Montant avec l'unité : « 1 500 Ꞙ ». */
export function amountLabel(n: number): string {
  return `${n.toLocaleString("fr-FR")} ${UNIT}`;
}

/** Version des CGU que le joueur doit accepter avant son dépôt. */
export const CGU_VERSION = "2026-12-14";
