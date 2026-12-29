import type { Payout } from "./special.ts";

/** Mise 0 = partie gratuite (LeCerf, 11/12/2026) : ni mise, ni caisse Korat, personne ne gagne ni ne perd rien. */
export const FREE_STAKE = 0;
export const STAKES = [FREE_STAKE, 25, 50, 100, 200, 300, 400, 500, 1000, 2000, 5000, 10000] as const;

export function isFreeStake(stake: number): boolean {
  return stake === FREE_STAKE;
}

/** Libellé d'une mise : « Gratuite » ou le montant. */
export function stakeLabel(stake: number): string {
  return isFreeStake(stake) ? "Gratuite" : stake.toLocaleString("fr-FR");
}
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
/** Commission de la plateforme : 10 % du gain brut (LeCerf, 29/12/2026 ; 8 % du 14/12 au 29/12/2026). */
export const COMMISSION_PERCENT = 10;
/** Solde de départ d'un nouveau compte : 0 (LeCerf, 14/12/2026). Il faut faire un dépôt pour jouer avec de l'argent. */
export const STARTING_CREDITS = 0;

export function isValidStake(stake: number): boolean {
  return (STAKES as readonly number[]).includes(stake);
}

export function isValidCapacity(capacity: number): boolean {
  return Number.isInteger(capacity) && capacity >= MIN_PLAYERS && capacity <= MAX_PLAYERS;
}

/** Solde minimum (argent réel seulement, le bonus bloqué ne compte pas) pour s'asseoir et pour jouer chaque manche : 2 × la mise. */
export function requiredBalance(stake: number): number {
  return 2 * stake;
}

export function canPlay(balance: number, stake: number): boolean {
  return balance >= requiredBalance(stake);
}

/** Commission : 10 % du gain brut, arrondie à l'unité inférieure (en faveur du joueur). Jamais sur la mise rendue. */
export function commissionOf(gain: number): number {
  return Math.floor((gain * COMMISSION_PERCENT) / 100);
}

export interface SettlementInput {
  stake: number;
  players: readonly string[];
  winner: string;
  payout: Payout;
  abandoned: readonly string[];
  /** Abandons après le début du 3e pli. */
  lateAbandoned?: readonly string[];
  /** Les abandons tardifs paient 2 × la mise (vainqueur par Korat ou resté seul en jeu). */
  lateDouble?: boolean;
}

export interface Settlement {
  stake: number;
  winner: string;
  payout: Payout;
  /** Montant payé par chaque perdant. */
  paidBy: Record<string, number>;
  /** Ce que le vainqueur reçoit de ses adversaires, sans sa propre mise. */
  gain: number;
  commission: number;
  /** Variation de solde de chaque joueur sur la manche (somme + commission = 0). */
  net: Record<string, number>;
}

/**
 * Chaque joueur a bloqué 2 × la mise avant la manche (1 × au pot, 1 × de côté),
 * donc personne ne peut devoir plus que ce qu'il a bloqué et aucun solde ne devient négatif.
 */
export function settle(input: SettlementInput): Settlement {
  const { stake, players, winner, payout, abandoned, lateAbandoned = [], lateDouble = false } = input;
  if (!players.includes(winner)) throw new Error("Le vainqueur ne fait pas partie de la manche");
  if (abandoned.includes(winner)) throw new Error("Un joueur qui a abandonné ne peut pas gagner");
  const paidBy: Record<string, number> = {};
  let gain = 0;
  for (const p of players) {
    if (p === winner) continue;
    let owed: number;
    if (lateAbandoned.includes(p)) owed = lateDouble ? 2 * stake : stake;
    else if (abandoned.includes(p)) owed = stake; // abandon avant le 3e pli : toujours 1 × la mise
    else owed = payout === "korat" ? 2 * stake : stake;
    paidBy[p] = owed;
    gain += owed;
  }
  const commission = commissionOf(gain);
  const net: Record<string, number> = {};
  for (const p of players) net[p] = p === winner ? gain - commission : -paidBy[p]!;
  return { stake, winner, payout, paidBy, gain, commission, net };
}

/**
 * Sommes bloquées pendant une manche : chaque joueur met 1 × la mise au pot (total affiché
 * au centre) et 1 × la mise dans sa caisse Korat, qui sert à payer le double en cas de Korat.
 * La caisse Korat affichée est celle du joueur : 1 × la mise, quel que soit le nombre de joueurs.
 */
export function tableAmounts(stake: number, playersInRound: number): { pot: number; koratFund: number; lockedPerPlayer: number } {
  return { pot: stake * playersInRound, koratFund: playersInRound > 0 ? stake : 0, lockedPerPlayer: requiredBalance(stake) };
}
