import type { SupabaseClient } from "@supabase/supabase-js";
import type { Card, RoundResult, Trick } from "@fapfap/engine";

// Clés publiques par conception : la clé « publishable » ne donne accès qu'à la vue publique des tables.
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? "https://ywrfjeplubwnvjmtyguh.supabase.co";
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY ?? "sb_publishable_tQMqkolhUtrgqr6rUvpI8w_UqsANYOT";

let client: Promise<SupabaseClient> | null = null;
/** Client temps réel, chargé seulement à l'arrivée sur une table (l'accueil s'affiche sans l'attendre). */
export function realtimeClient(): Promise<SupabaseClient> {
  client ??= import("@supabase/supabase-js").then((m) => m.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } }));
  return client;
}

export interface Me {
  id: string;
  pseudo: string;
  /** Argent réel (retirable). */
  balance: number;
  /** Bonus bloqués : ni misés ni retirables avant le déblocage (mises de 30 × le bonus en 7 jours). */
  bonus_balance?: number;
  /** Version des CGU acceptée (null : pas encore acceptées). */
  cgu_version?: string | null;
  table_id?: string | null;
  avatar?: string | null;
  is_admin?: boolean;
  /** Administrateur principal : nomme les admins et gère les coordonnées de dépôt. */
  is_super_admin?: boolean;
  /** Le joueur peut se reconnecter (mot de passe, Google ou Facebook). */
  has_login?: boolean;
  auth_provider?: "google" | "facebook" | null;
}

export interface PublicRound {
  players: Array<{ id: string; cardsLeft: number; abandoned: boolean; lateAbandoned?: boolean; dealtHand?: Card[] }>;
  tricks: Trick[];
  turn: string | null;
  result: RoundResult | null;
  /** Le bouton Abandonner est encore disponible (avant le début du 3e pli). */
  abandonOpen?: boolean;
}

export interface PublicTable {
  id: string;
  stake: number;
  capacity: number;
  /** Table privée : il faut son mot de passe pour s'y asseoir. */
  isPrivate?: boolean;
  status: "waiting" | "playing" | "closed";
  seats: string[];
  roundNo: number;
  nextFirstPlayer: string | null;
  deadline: string | null;
  names: Record<string, string>;
  balances: Record<string, number>;
  avatars?: Record<string, string | null>;
  round: PublicRound | null;
  /** Joueurs prêts pour la prochaine manche (« Jouer » ou « Manche suivante »). */
  ready?: string[];
  /** Fin des 30 s laissées aux autres après le premier « prêt ». */
  readyDeadline?: string | null;
  /** Les 30 s sont écoulées : les joueurs non prêts passent. */
  readyExpired?: boolean;
  /** Manches passées de suite, par joueur (retiré de la table au début de la 4e). */
  passes?: Record<string, number>;
  /** Joueurs assis qui passent la manche en cours. */
  sitOut?: string[];
}

export interface TableView {
  me: Me;
  table: PublicTable;
  hand: Card[];
  legal: Card[];
  serverTime: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Fuseau horaire du navigateur (« Africa/Douala »), null s'il est inconnu. */
const TIME_ZONE: string | null = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
})();

export async function call<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/game`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
      // tz : fuseau du joueur, pour le bonus quotidien à minuit heure locale.
      body: JSON.stringify({ action, tz: TIME_ZONE, ...params }),
    });
  } catch {
    throw new ApiError(0, "Connexion interrompue, nouvelle tentative…");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "Erreur inattendue", body.code);
  return body as T;
}

const TOKEN_KEY = "fapfap.token";

export function loadToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* navigation privée : la session ne survivra pas au rechargement */
  }
}

export interface Transaction {
  id: number;
  kind: "depot" | "retrait";
  method: "paypal" | "mobile_money" | "orange_money";
  /** Total : pour un retrait, montant demandé + frais (le joueur reçoit amount - fee). */
  amount: number;
  /** Frais de retrait inclus dans amount (0 pour un dépôt). */
  fee?: number;
  reference: string | null;
  account: string | null;
  status: "en_attente" | "validee" | "refusee" | "annulee";
  /** Raison donnée par l'administrateur quand il refuse la demande. */
  refuse_reason?: string | null;
  created_at: string;
}

/** Coordonnées où envoyer un dépôt, renseignées par l'administrateur. */
export interface PaymentAccount {
  method: Transaction["method"];
  account: string;
  ussd: string;
  note: string;
}

/** Demande vue par l'administrateur, avec le joueur concerné. */
export interface AdminTransaction extends Transaction {
  processed_at: string | null;
  /** Null si le compte a été supprimé (voir player_pseudo). */
  player: { pseudo: string; balance: number } | null;
  /** Pseudo recopié à la suppression du compte. */
  player_pseudo?: string | null;
}

/** Totaux de la page admin. */
export interface AdminTotals {
  /** Somme des commissions (10 % du gain brut de chaque manche ; 8 % du 14/12 au 29/12/2026, 10 % avant). */
  commissions: number;
  /** Somme des soldes de tous les joueurs. */
  players_balance: number;
  players: number;
  /** Dépôts et retraits validés, par moyen de paiement (orange_money, mobile_money…). */
  methods?: Record<string, { depots: number; retraits: number }>;
  /** Frais de transfert des retraits validés (0,2 % + 4 du montant demandé), payés par l'organisateur. */
  transfer_fees?: number;
  /** Ꞙ offerts autrefois (soldes de départ du prototype, bonus des admins, recharges gratuites) : plus affichés au Bilan. */
  bonus?: { starting: number; bonus: number; reloads: number } | null;
  /**
   * Bonus joueurs (premier dépôt, activité, victoires) : accepté, proposé, refusé, en cours (soldes bonus), converti en argent réel, joué (bonus misé passé
   * en argent réel chez d'autres joueurs ou en commission), expiré, annulé par un retrait.
   */
  deposit_bonus?: {
    credited: number;
    count: number;
    offered: number;
    refused: number;
    active: number;
    converted: number;
    played: number;
    expired: number;
    cancelled: number;
    /** Bonus quotidiens de 1 % versés en argent réel. */
    daily?: number;
  } | null;
}

/** Bonus du joueur et compteurs des bonus d'activité (manches avec argent réel) et de victoire. */
export interface BonusesData {
  bonuses: import("@fapfap/engine").BonusInfo[];
  realRounds: number;
  paidWins: number;
}

/** Mouvement du solde bonus. */
export interface BonusMove {
  id: number;
  amount: number;
  wager: number;
  reason: "credit" | "manche" | "conversion" | "expiration" | "annulation";
  table_id: string | null;
  round_no: number | null;
  created_at: string;
}

export type LoginProvider = "google" | "facebook";

let authClient: Promise<SupabaseClient> | null = null;
/** Client Supabase Auth, utilisé seulement pour la connexion Google ou Facebook (aller-retour PKCE). */
export function oauthClient(): Promise<SupabaseClient> {
  authClient ??= import("@supabase/supabase-js").then((m) =>
    m.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { flowType: "pkce", persistSession: true, detectSessionInUrl: false, storageKey: "fapfap.oauth", autoRefreshToken: false },
    }),
  );
  return authClient;
}

/** Fournisseurs activés dans Supabase (Google, Facebook). */
export async function enabledProviders(): Promise<Record<LoginProvider, boolean>> {
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_KEY } });
    const body = await res.json();
    return { google: body?.external?.google === true, facebook: body?.external?.facebook === true };
  } catch {
    return { google: false, facebook: false };
  }
}

/** Part vers Google ou Facebook ; le retour se fait sur la page actuelle avec ?code=… */
export async function startOAuth(provider: LoginProvider) {
  const sb = await oauthClient();
  const back = new URL(location.href);
  back.searchParams.delete("code");
  const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: back.toString() } });
  if (error) throw new ApiError(400, error.message);
}

/** Au retour de Google ou Facebook : échange le code contre une session Supabase, puis contre un jeton du jeu. */
export async function finishOAuth(): Promise<{ token: string; me: Me } | null> {
  const url = new URL(location.href);
  const code = url.searchParams.get("code");
  const failure = url.searchParams.get("error_description");
  if (!code && !failure) return null;
  url.searchParams.delete("code");
  url.searchParams.delete("error");
  url.searchParams.delete("error_code");
  url.searchParams.delete("error_description");
  history.replaceState(null, "", url);
  if (failure) throw new ApiError(400, `Connexion annulée : ${failure}`);
  const sb = await oauthClient();
  const { data, error } = await sb.auth.exchangeCodeForSession(code!);
  if (error || !data.session) throw new ApiError(400, "Connexion Google ou Facebook interrompue, réessaie");
  try {
    return await call<{ token: string; me: Me }>("oauth_login", { access_token: data.session.access_token });
  } finally {
    await sb.auth.signOut({ scope: "local" }).catch(() => undefined);
  }
}

/** Table ouverte affichée dans le Salon. */
export interface LobbyTable {
  id: string;
  stake: number;
  capacity: number;
  status: "waiting" | "playing";
  isPrivate: boolean;
  host: string | null;
  players: Array<{ id: string; pseudo: string; avatar: string | null }>;
  createdAt: string;
}

/** Données de la page Profil. */
export interface ProfileData {
  createdAt: string;
  rounds: number;
  wins: number;
  gained: number;
  lost: number;
}

/** Manche terminée, telle qu'enregistrée dans l'historique. */
export interface HistoryRound {
  id: number;
  table_id: string;
  /** Numéro de la manche à sa table. */
  round_no: number;
  stake: number | null;
  /** Joueurs dans l'ordre de jeu, avec leur variation de solde (après commission pour le vainqueur). */
  players: Array<{ id: string; pseudo: string; net: number }>;
  winner: string | null;
  reason: "fifth_trick" | "special" | "last_standing" | null;
  payout: "simple" | "korat" | null;
  special: string | null;
  commission: number;
  created_at: string;
  /** Version du déroulé enregistré ; absent pour les manches qu'on ne peut pas revoir. */
  replay_v?: number | null;
}

/** Déroulé d'une manche terminée, pour « Revoir la manche ». */
export interface RoundReplay {
  v: number;
  /** Mains distribuées, par joueur. */
  dealt: Record<string, Card[]>;
  tricks: Trick[];
  abandoned: string[];
  lateAbandoned: string[];
}

export interface HistoryPageData {
  rounds: HistoryRound[];
  /** D'autres manches plus anciennes existent. */
  more: boolean;
}

/** Joueur vu par l'administrateur. */
export interface AdminPlayer {
  id: string;
  pseudo: string;
  balance: number;
  table_id: string | null;
  avatar: string | null;
  is_admin: boolean;
  is_super_admin?: boolean;
  last_seen: string | null;
  created_at: string;
  online: boolean;
  /** Manches payantes gagnées (le bonus admin demande au moins 1 000 victoires). */
  paid_wins?: number | null;
  /** Bonus admin déjà proposé ce mois-ci. */
  admin_bonus_this_month?: boolean;
}

/** Table ouverte vue par l'administrateur (onglet Tables). */
export interface AdminTable {
  id: string;
  stake: number;
  capacity: number;
  status: "waiting" | "playing";
  roundNo: number;
  /** Une manche est en cours : la fermeture l'annule (personne ne paie). */
  roundLive: boolean;
  isPrivate: boolean;
  host: string | null;
  players: Array<{ id: string; pseudo: string; avatar: string | null }>;
  createdAt: string;
  updatedAt: string;
}
