// Statut « prêt » avant chaque manche.
// Un joueur devient prêt en appuyant sur « Jouer » (avant la première manche) ou « Manche suivante ».
// La manche commence quand tous les joueurs assis (avec assez de crédits) sont prêts. 30 s après le premier
// « prêt », ceux qui n'ont pas appuyé « passent » : la manche part sans eux (s'il reste au moins 2 joueurs prêts).
// Un joueur qui a passé 3 manches de suite est retiré de la table au début de la 4e.
import { MIN_PLAYERS } from "./settlement.ts";

/** Délai laissé aux autres joueurs après le premier « prêt ». */
export const READY_SECONDS = 30;
/** Nombre de manches passées de suite au-delà duquel le joueur est retiré de la table. */
export const MAX_PASSES = 3;

export interface ReadyState {
  /** Joueurs prêts pour la prochaine manche. */
  ready: string[];
  /** Heure (ISO) du premier « prêt » : départ des 30 s. */
  since: string | null;
  /** Les 30 s sont écoulées : les joueurs non prêts passent, la manche part dès que 2 joueurs sont prêts. */
  expired: boolean;
  /** Manches passées de suite, par joueur. */
  passes: Record<string, number>;
}

export function emptyReady(passes: Record<string, number> = {}): ReadyState {
  return { ready: [], since: null, expired: false, passes };
}

/** Heure limite (ISO) pour se déclarer prêt, ou null si personne n'est encore prêt. */
export function readyDeadline(s: ReadyState): string | null {
  return s.since ? new Date(Date.parse(s.since) + READY_SECONDS * 1000).toISOString() : null;
}

/** Le joueur appuie sur « Jouer » ou « Manche suivante ». */
export function markReady(s: ReadyState, id: string, now: Date): ReadyState {
  if (s.ready.includes(id)) return s;
  return { ...s, ready: [...s.ready, id], since: s.since ?? now.toISOString() };
}

/** Le joueur quitte la table : il n'est plus prêt et son compteur de passes disparaît. */
export function removeFromReady(s: ReadyState, id: string): ReadyState {
  const { [id]: _, ...passes } = s.passes;
  const ready = s.ready.filter((p) => p !== id);
  return { ...s, ready, since: ready.length ? s.since : null, expired: ready.length ? s.expired : false, passes };
}

/**
 * Faut-il lancer la manche ? `seats` = joueurs assis (ordre de jeu), `eligible` = ceux qui ont assez de crédits.
 * `graceMs` : marge réseau après les 30 s. Renvoie les joueurs de la manche (ordre des places) ou null s'il faut encore attendre.
 */
export function playersToStart(
  s: ReadyState,
  seats: readonly string[],
  eligible: readonly string[],
  now: Date,
  graceMs = 0,
): string[] | null {
  const ready = seats.filter((p) => eligible.includes(p) && s.ready.includes(p));
  if (ready.length < MIN_PLAYERS) return null;
  const everyone = seats.every((p) => !eligible.includes(p) || s.ready.includes(p));
  return everyone || isExpired(s, now, graceMs) ? ready : null;
}

/** Les 30 s sont-elles écoulées ? `graceMs` laisse une marge pour la latence réseau. */
export function isExpired(s: ReadyState, now: Date, graceMs = 0): boolean {
  if (s.expired) return true;
  const deadline = readyDeadline(s);
  return !!deadline && now.getTime() > Date.parse(deadline) + graceMs;
}

/**
 * Au début d'une manche : les joueurs assis qui ne jouent pas passent la manche.
 * Ceux qui avaient déjà passé 3 manches de suite sont retirés de la table.
 */
export function countPasses(
  passes: Record<string, number>,
  seats: readonly string[],
  playing: readonly string[],
): { seats: string[]; passes: Record<string, number>; sitOut: string[]; removed: string[] } {
  const next: Record<string, number> = {};
  const kept: string[] = [];
  const sitOut: string[] = [];
  const removed: string[] = [];
  for (const p of seats) {
    if (playing.includes(p)) {
      kept.push(p);
      continue;
    }
    const n = passes[p] ?? 0;
    if (n >= MAX_PASSES) {
      removed.push(p);
      continue;
    }
    kept.push(p);
    sitOut.push(p);
    next[p] = n + 1;
  }
  return { seats: kept, passes: next, sitOut, removed };
}
