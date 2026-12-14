/**
 * Bonus de premier dépôt (cahier des charges de LeCerf du 14/12/2026).
 *
 * - Le premier dépôt validé d'au moins 500 Ꞙ donne un bonus de 100 %, plafonné à 2 000 Ꞙ (B₀), valable 15 jours.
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

export type BonusStatus = "actif" | "converti" | "expire" | "annule";

export const BONUS_STATUS_LABELS: Record<BonusStatus, string> = {
  actif: "En cours",
  converti: "Converti en argent réel",
  expire: "Expiré",
  annule: "Annulé (retrait demandé)",
};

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
  status: BonusStatus;
  /** Bonus initial B₀. */
  initial: number;
  /** Cumul des mises comptées. */
  wagered: number;
  /** Objectif : 30 × B₀. */
  target: number;
  expiresAt: string;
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
  if (info.status !== "actif") return null;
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
