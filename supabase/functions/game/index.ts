// Serveur de jeu FapFap (Supabase Edge Function, Deno).
// Le serveur fait autorité : il mélange, distribue, garde les mains secrètes, valide chaque action
// et applique les mouvements de solde une seule fois par manche.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import * as E from "./engine/index.ts";
import { cleanSubscription, connectionNotice, notifyAdmins, pushPublicKey, transactionNotice } from "./notify.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Marge accordée au-delà du délai de jeu pour la latence réseau. */
const GRACE_MS = 2000;

const PLAYER_COLS = "id, pseudo, balance, bonus_balance, table_id, avatar, is_admin, is_super_admin, has_login, auth_provider, cgu_version";
const TX_COLS = "id, kind, method, amount, fee, reference, account, status, refuse_reason, created_at";

/** Limites par personne. Une partie normale fait moins de 30 appels par minute. */
const CALLS_PER_MINUTE = 120;
const REGISTRATIONS_PER_HOUR = 5;
const REGISTRATIONS_PER_DAY = 15;
/** Essais de connexion par mot de passe : par connexion et par pseudo, sur 15 minutes. */
const LOGIN_TRIES_PER_CALLER = 20;
const LOGIN_TRIES_PER_PSEUDO = 10;
// Recommandation OWASP pour PBKDF2-SHA256. Les anciens hachages (100 000) restent valides : le nombre est stocké avec.
const PBKDF2_ITERATIONS = 600_000;
/** Essais de mot de passe de table privée, par connexion, sur 15 minutes. */
const TABLE_PASSWORD_TRIES = 20;
/** Les tables fermées sont supprimées après ce délai. */
const CLOSED_TABLE_TTL_MS = 24 * 3600 * 1000;
/** Dernier passage enregistré au plus une fois par minute ; « en ligne » = vu dans les 3 dernières minutes. */
const SEEN_EVERY_MS = 60_000;
/** Une session sans aucune activité pendant 30 jours expire : il faut se reconnecter. */
const SESSION_IDLE_MS = 30 * 24 * 3600_000;
const ONLINE_MS = 3 * 60_000;
/**
 * Notification « joueur en ligne » pour l'admin principal (LeCerf 29/12/2026) : envoyée quand un joueur se connecte
 * ou revient dans l'appli après au moins 30 minutes sans activité. Un rafraîchissement n'en renvoie pas.
 */
const RETURN_AFTER_MS = 30 * 60_000;
/** Manches par page d'historique. */
const HISTORY_PAGE = 30;
// replay_v : version du déroulé enregistré (null pour les manches qu'on ne peut pas revoir).
const HISTORY_COLS = "id, table_id, round_no, stake, players, winner, reason, payout, special, commission, created_at, replay_v:replay->v";

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

interface Player {
  id: string;
  pseudo: string;
  /** Argent réel (retirable). */
  balance: number;
  /** Bonus bloqués (jamais misés, passent en argent réel quand les mises atteignent 30 × le bonus en 7 jours). */
  bonus_balance?: number;
  /** Version des CGU acceptée (null : pas encore acceptées). */
  cgu_version?: string | null;
  table_id: string | null;
  avatar: string | null;
  is_admin?: boolean;
  /** Administrateur principal : nomme les admins et gère les coordonnées de dépôt. */
  is_super_admin?: boolean;
  has_login?: boolean;
  auth_provider?: string | null;
}

interface TableRow {
  id: string;
  stake: number;
  capacity: number;
  seats: string[];
  status: "waiting" | "playing" | "closed";
  round_no: number;
  first_player: string | null;
  state: {
    round: E.RoundState | null;
    deadline: string | null;
    /** Statut « prêt » pour la prochaine manche et manches passées de suite. */
    ready?: E.ReadyState;
    /** Joueurs assis qui passent la manche en cours. */
    sitOut?: string[];
  };
  version: number;
  is_private?: boolean;
  password_hash?: string | null;
  created_by?: string | null;
}

/** Solde jouable : argent réel seulement (bonus bloqué, LeCerf 15/12/2026). */
function playable(p: Player | undefined): number {
  return p ? E.playable(p.balance, p.bonus_balance ?? 0) : 0;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function randomCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 5 }, () => letters[E.cryptoRandomInt(letters.length)]).join("");
}

/** Appels récents par personne (jeton de session, sinon adresse), gardés en mémoire du serveur. */
const recentCalls = new Map<string, number[]>();

function allowCall(who: string): boolean {
  const now = Date.now();
  const calls = (recentCalls.get(who) ?? []).filter((t) => now - t < 60_000);
  calls.push(now);
  recentCalls.set(who, calls);
  if (recentCalls.size > 5000) {
    for (const [k, v] of recentCalls) if (now - v[v.length - 1]! > 60_000) recentCalls.delete(k);
  }
  return calls.length <= CALLS_PER_MINUTE;
}

/** Adresse du joueur, hachée : elle ne sert qu'à compter. */
async function callerKey(req: Request): Promise<string> {
  // Adresse posée par Cloudflare (non falsifiable par le client) ; le 1er élément de x-forwarded-for, lui,
  // peut être choisi par le client et servait à contourner les limites d'inscription et de connexion.
  const forwarded = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ip = req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-real-ip")?.trim() || forwarded[forwarded.length - 1] || "inconnue";
  return (await sha256(`fapfap:${ip}`)).slice(0, 24);
}

/** Inscriptions : limite stricte par adresse, comptée en base. */
async function allowRegistration(caller: string): Promise<boolean> {
  const [hour, day] = await Promise.all([
    db.rpc("rate_hit", { p_key: `reg:${caller}`, p_seconds: 3600, p_max: REGISTRATIONS_PER_HOUR }),
    db.rpc("rate_hit", { p_key: `reg:${caller}`, p_seconds: 86400, p_max: REGISTRATIONS_PER_DAY }),
  ]);
  if (hour.error) throw hour.error;
  if (day.error) throw day.error;
  return hour.data === true && day.data === true;
}

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function unb64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** Mot de passe haché : « pbkdf2$itérations$sel$empreinte ». */
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, iter, salt, hash] = stored.split("$");
  if (algo !== "pbkdf2" || !iter || !salt || !hash) return false;
  const got = await pbkdf2(password, unb64(salt), Number(iter));
  const want = unb64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i]! ^ want[i]!;
  return diff === 0;
}

/** Motif de recherche d'un pseudo, sans tenir compte des majuscules (%, _ et \ neutralisés). */
function pseudoPattern(pseudo: string): string {
  return pseudo.replace(/[\\%_]/g, (c) => "\\" + c);
}

async function pseudoTaken(pseudo: string, exceptId?: string): Promise<boolean> {
  let q = db.from("players").select("id").ilike("pseudo", pseudoPattern(pseudo));
  if (exceptId) q = q.neq("id", exceptId);
  const { data, error } = await q.limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Travail lancé après la réponse au joueur (notifications) : une panne ne bloque jamais l'action. */
function background(work: Promise<unknown>) {
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  const safe = work.catch((e) => console.error("tâche de fond", e));
  if (runtime?.waitUntil) runtime.waitUntil(safe);
}

/** Prévient l'admin principal qu'un joueur arrive dans l'appli (jamais pour lui-même). */
function announceArrival(p: Pick<Player, "id" | "pseudo" | "is_super_admin">, kind: "retour" | "inscription") {
  if (p.is_super_admin) return;
  background(notifyAdmins(db, connectionNotice(p, kind), { superAdmin: true }));
}

/** Absent depuis assez longtemps pour que son arrivée soit annoncée. */
function returning(lastSeen: string | null | undefined): boolean {
  return !lastSeen || Date.now() - Date.parse(lastSeen) >= RETURN_AFTER_MS;
}

/** Nouvelle session : un nouveau jeton remplace le précédent (une session à la fois par compte). */
async function openSession(playerId: string): Promise<{ token: string; me: Player }> {
  const token = randomToken();
  const { data: before } = await db.from("players").select("last_seen").eq("id", playerId).maybeSingle();
  const { data, error } = await db.from("players").update({ token_hash: await sha256(token), last_seen: new Date().toISOString() }).eq("id", playerId).select(PLAYER_COLS).single();
  if (error) throw error;
  if (returning(before?.last_seen)) announceArrival(data as Player, "retour");
  return { token, me: data as Player };
}

async function allowLogin(caller: string, pseudo: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    db.rpc("rate_hit", { p_key: `login:${caller}`, p_seconds: 900, p_max: LOGIN_TRIES_PER_CALLER }),
    db.rpc("rate_hit", { p_key: `login-pseudo:${pseudo.toLowerCase()}`, p_seconds: 900, p_max: LOGIN_TRIES_PER_PSEUDO }),
  ]);
  if (a.error) throw a.error;
  if (b.error) throw b.error;
  return a.data === true && b.data === true;
}

/** Échéances des bonus de premier dépôt : vérifiées au plus une fois par minute par instance (et après chaque manche). */
let lastBonusExpiry = 0;
async function expireBonuses() {
  if (Date.now() - lastBonusExpiry < 60_000) return;
  lastBonusExpiry = Date.now();
  const { error } = await db.rpc("bonus_expire_due");
  if (error) console.error("bonus_expire_due", error.message);
  // Offres de bonus quotidien non acceptées dans les 7 jours.
  const daily = await db.rpc("daily_bonus_expire");
  if (daily.error) console.error("daily_bonus_expire", daily.error.message);
}

/**
 * Bonus quotidien (LeCerf, 29/12/2026) : propose 1 % des gains de chaque journée terminée (minuit, heure du joueur)
 * depuis la dernière fois. tz = fuseau du navigateur ; la base ignore un fuseau inconnu et ne compte chaque gain qu'une fois.
 */
async function offerDailyBonus(playerId: string, tz: unknown) {
  const { error } = await db.rpc("daily_bonus_offer", { p_player: playerId, p_tz: typeof tz === "string" && tz.length <= 64 ? tz : null });
  if (error) console.error("daily_bonus_offer", error.message);
}

/** Bonus du joueur (proposés, en cours, terminés), les plus récents d'abord, avec ses compteurs. */
async function loadBonuses(playerId: string): Promise<{ bonuses: E.BonusInfo[]; realRounds: number; paidWins: number }> {
  const [b, c] = await Promise.all([
    db
      .from("bonuses")
      .select("id, kind, status, initial, wagered, target, expires_at, converted, balance")
      .eq("player_id", playerId)
      .order("id", { ascending: false }),
    db.from("players").select("real_rounds, paid_wins").eq("id", playerId).single(),
  ]);
  if (b.error) throw b.error;
  if (c.error) throw c.error;
  return {
    bonuses: (b.data ?? []).map((x) => ({
      id: Number(x.id),
      kind: x.kind,
      status: x.status,
      initial: Number(x.initial),
      wagered: Number(x.wagered),
      target: Number(x.target),
      expiresAt: x.expires_at,
      balance: Number(x.balance ?? 0),
      converted: x.converted == null ? null : Number(x.converted),
    })),
    realRounds: Number(c.data.real_rounds ?? 0),
    paidWins: Number(c.data.paid_wins ?? 0),
  };
}

/** Derniers mouvements du solde bonus. */
async function loadBonusMoves(playerId: string) {
  const { data, error } = await db
    .from("bonus_ledger")
    .select("id, amount, wager, reason, table_id, round_no, created_at")
    .eq("player_id", playerId)
    .order("id", { ascending: false })
    .limit(30);
  if (error) throw error;
  return data ?? [];
}

async function auth(token: unknown): Promise<Player> {
  await expireBonuses();
  if (typeof token !== "string" || token.length < 32) throw new HttpError(401, "Session invalide, reconnectez-vous");
  const { data, error } = await db
    .from("players")
    .select(`${PLAYER_COLS}, last_seen`)
    .eq("token_hash", await sha256(token))
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(401, "Session invalide, reconnectez-vous");
  const { last_seen, ...player } = data as Player & { last_seen: string | null };
  if (!last_seen || Date.now() - Date.parse(last_seen) > SESSION_IDLE_MS) {
    // Session restée inactive trop longtemps : le jeton est remplacé, il ne servira plus.
    await db.from("players").update({ token_hash: await sha256(randomToken()) }).eq("id", player.id);
    throw new HttpError(401, "Session expirée, reconnectez-vous");
  }
  // Statut « en ligne » de la page admin.
  if (!last_seen || Date.now() - Date.parse(last_seen) > SEEN_EVERY_MS) {
    // Mise à jour conditionnelle : si plusieurs appels arrivent ensemble, un seul « gagne » et annonce le retour.
    const q = db.from("players").update({ last_seen: new Date().toISOString() }).eq("id", player.id);
    const { data: won } = await (last_seen ? q.eq("last_seen", last_seen) : q.is("last_seen", null)).select("id");
    if ((won ?? []).length > 0 && returning(last_seen)) announceArrival(player, "retour");
  }
  return player;
}

async function requireAdmin(token: unknown): Promise<Player> {
  const p = await auth(token);
  if (!p.is_admin) throw new HttpError(403, "Page réservée à l'administrateur");
  return p;
}

/** Réservé à l'administrateur principal (coordonnées de dépôt, nomination des admins). */
async function requireSuperAdmin(token: unknown): Promise<Player> {
  const p = await requireAdmin(token);
  if (!p.is_super_admin) throw new HttpError(403, "Réservé à l'administrateur principal");
  return p;
}

async function loadTable(code: unknown): Promise<TableRow> {
  if (typeof code !== "string") throw new HttpError(400, "Code de table manquant");
  const { data, error } = await db.from("game_tables").select("*").eq("id", code.toUpperCase()).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Table introuvable");
  return data as TableRow;
}

async function loadPlayers(ids: string[]): Promise<Record<string, Player>> {
  if (ids.length === 0) return {};
  const { data, error } = await db.from("players").select(PLAYER_COLS).in("id", ids);
  if (error) throw error;
  return Object.fromEntries((data as Player[]).map((p) => [p.id, p]));
}

function roundActive(t: TableRow): boolean {
  return !!t.state.round && !t.state.round.result;
}

/** Ce que tout le monde peut voir (aucune main secrète, sauf victoire spéciale terminée). */
function publicRound(r: E.RoundState | null) {
  if (!r) return null;
  const showAll = r.result?.reason === "special";
  return {
    players: r.players.map((p) => ({
      id: p,
      cardsLeft: r.hands[p]!.length,
      abandoned: r.abandoned.includes(p),
      lateAbandoned: (r.lateAbandoned ?? []).includes(p),
      dealtHand: showAll ? r.dealtHands[p] : undefined,
    })),
    tricks: r.tricks,
    turn: r.turn,
    result: r.result,
    abandonOpen: !r.result && !E.thirdTrickStarted(r),
  };
}

function publicData(t: TableRow, players: Record<string, Player>) {
  const ids = new Set([...t.seats, ...(t.state.round?.players ?? [])]);
  return {
    id: t.id,
    stake: t.stake,
    capacity: t.capacity,
    isPrivate: !!t.is_private,
    status: t.status,
    seats: t.seats,
    roundNo: t.round_no,
    nextFirstPlayer: t.first_player,
    deadline: t.state.deadline,
    names: Object.fromEntries([...ids].map((id) => [id, players[id]?.pseudo ?? "?"])),
    balances: Object.fromEntries([...ids].map((id) => [id, playable(players[id])])),
    avatars: Object.fromEntries([...ids].map((id) => [id, players[id]?.avatar ?? null])),
    round: publicRound(t.state.round),
    ready: t.state.ready?.ready ?? [],
    readyDeadline: t.state.ready ? E.readyDeadline(t.state.ready) : null,
    readyExpired: !!t.state.ready?.expired,
    passes: t.state.ready?.passes ?? {},
    sitOut: t.state.sitOut ?? [],
  };
}

/** Une table et ses joueurs, tels qu'ils viennent d'être lus ou enregistrés. */
interface Loaded {
  table: TableRow;
  players: Record<string, Player>;
}

type Change = Partial<Pick<TableRow, "seats" | "status" | "round_no" | "first_player" | "state">>;
type Ledger = Array<{ player_id: string | null; amount: number; reason: string }>;

/** Enregistre la table (contrôle de version + crédits), relit les joueurs pour la vue publique. */
async function commit(
  t: TableRow,
  change: Change,
  ledger: Ledger = [],
): Promise<Loaded> {
  const next: TableRow = { ...t, ...change };
  // Les soldes publiés doivent refléter le règlement qui va être appliqué.
  const players = await loadPlayers([...new Set([...next.seats, ...(next.state.round?.players ?? [])])]);
  // Même règle que commit_table : le bonus est bloqué, mises et gains ne touchent que l'argent réel.
  for (const l of ledger) {
    const pl = l.player_id ? players[l.player_id] : undefined;
    if (pl) pl.balance += l.amount;
  }
  // Manche terminée par ce changement (règlement dans le journal) : on l'ajoute à l'historique.
  const r = next.state.round;
  const history = r?.result && ledger.some((l) => l.reason === "manche")
    ? {
        stake: next.stake,
        players: r.players.map((id) => ({ id, pseudo: players[id]?.pseudo ?? "?", net: r.result!.settlement.net[id] ?? 0 })),
        winner: r.result.winner,
        reason: r.result.reason,
        payout: r.result.payout,
        special: r.result.special ? (E.SPECIAL_RULES.find((s) => s.kind === r.result!.special!.special.kind)?.label ?? null) : null,
        commission: r.result.settlement.commission,
        // Déroulé pour « Revoir la manche » : mains distribuées, plis carte par carte, abandons.
        replay: { v: 1, dealt: r.dealtHands, tricks: r.tricks, abandoned: r.abandoned, lateAbandoned: r.lateAbandoned ?? [] },
      }
    : null;
  const { error } = await db.rpc("commit_table", {
    p_id: t.id,
    p_version: t.version,
    p_seats: next.seats,
    p_status: next.status,
    p_round_no: next.round_no,
    p_first_player: next.first_player,
    p_state: next.state,
    // Lisible par tous (temps réel) : seulement un signal de changement, rien sur les joueurs.
    p_public: { id: next.id },
    p_ledger: ledger,
    p_history: history,
  });
  if (error) {
    if (error.message.includes("version_conflict")) throw new HttpError(409, "conflict");
    throw error;
  }
  return { table: { ...next, version: t.version + 1 }, players };
}

/** Durée de la distribution animée à l'écran (avec une petite marge réseau), ajoutée au délai du premier tour. */
const DEAL_ANIMATION_MS = 5000;

function deadlineIn(ms = E.TURN_SECONDS * 1000): string {
  return new Date(Date.now() + ms).toISOString();
}

/** Après chaque changement de manche : règlement si terminée, sinon nouveau délai. */
function afterRound(t: TableRow, round: E.RoundState): { change: Change; ledger: Ledger } {
  if (!round.result) {
    const prevTurn = t.state.round?.turn;
    const keep = prevTurn === round.turn && t.state.round?.tricks.length === round.tricks.length && t.state.deadline;
    // Nouveau délai de jeu dès que le joueur attendu change.
    return { change: { state: { ...t.state, round, deadline: keep ? t.state.deadline : deadlineIn() } }, ledger: [] };
  }
  const s = round.result.settlement;
  const ledger: Ledger = Object.entries(s.net).map(([player_id, amount]) => ({ player_id, amount, reason: "manche" }));
  if (s.commission > 0) ledger.push({ player_id: null, amount: s.commission, reason: "commission" });
  return {
    change: {
      status: "waiting",
      first_player: E.nextFirstPlayer(t.seats.length ? t.seats : round.players, round.result.winner, t.seats.length ? t.seats : round.players),
      state: { ...t.state, round, deadline: null },
    },
    ledger,
  };
}

/**
 * Entre deux manches : lance la manche si les joueurs prêts le permettent (tous prêts, ou 30 s écoulées et au moins 2 prêts),
 * sinon enregistre l'attente. Au départ, les joueurs non prêts passent la manche ; après 3 manches passées de suite, ils sont retirés.
 */
function lobbyChange(t: TableRow, seats: string[], ready: E.ReadyState, players: Record<string, Player>, now = new Date()): { change: Change; ledger: Ledger } {
  const eligible = seats.filter((id) => E.canPlay(playable(players[id]), t.stake));
  const playing = E.playersToStart(ready, seats, eligible, now, GRACE_MS);
  if (!playing) {
    const waiting = { ...ready, expired: E.isExpired(ready, now, GRACE_MS) };
    return { change: { seats, state: { ...t.state, ready: waiting } }, ledger: [] };
  }
  const { seats: kept, passes, sitOut } = E.countPasses(ready.passes, seats, playing);
  const prev = t.first_player && t.seats.includes(t.first_player) ? t.first_player : t.seats[0]!;
  const first = playing.includes(prev) ? prev : E.nextFirstPlayer(t.seats, prev, playing);
  const round = E.newRound({ stake: t.stake, seats: playing, firstPlayer: first });
  const roundNo = t.round_no + 1;
  const tt: TableRow = { ...t, seats: kept, round_no: roundNo, state: { ...t.state, round: null, deadline: null, ready: E.emptyReady(passes), sitOut } };
  const { change, ledger } = afterRound(tt, round);
  // Premier tour : on ajoute la durée de la distribution animée (cartes une à une puis retournement, 4,6 s côté écran).
  if (change.state?.deadline) change.state.deadline = deadlineIn(E.TURN_SECONDS * 1000 + DEAL_ANIMATION_MS);
  return { change: { seats: kept, round_no: roundNo, status: round.result ? "waiting" : "playing", ...change }, ledger };
}

/** Le joueur est-il engagé dans une manche non terminée (même après abandon) ? */
async function engagedTable(playerId: string): Promise<string | null> {
  const { data, error } = await db
    .from("game_tables")
    .select("id, state")
    .eq("status", "playing")
    .contains("state", { round: { players: [playerId] } });
  if (error) throw error;
  const row = (data ?? []).find((r: { state: TableRow["state"] }) => r.state.round && !r.state.round.result);
  return row ? (row as { id: string }).id : null;
}

/** Retire le joueur de la table où il est assis (abandon si la manche est en cours). */
async function leaveCurrent(player: Player) {
  if (!player.table_id) return;
  const t = await loadTable(player.table_id);
  let round = t.state.round;
  let extra: ReturnType<typeof afterRound> | null = null;
  if (round && !round.result && round.players.includes(player.id) && !round.abandoned.includes(player.id)) {
    if (!E.canAbandon(round, player.id)) {
      throw new HttpError(400, "À partir du 3e pli, on ne peut plus quitter la manche : seul le délai de 60 s fait abandonner");
    }
    round = E.abandon(round, player.id);
  }
  const seats = t.seats.filter((s) => s !== player.id);
  const ready = E.removeFromReady(t.state.ready ?? E.emptyReady(), player.id);
  const tt = { ...t, seats, state: { ...t.state, ready } };
  if (round && round !== t.state.round) extra = afterRound(tt, round);
  const roundLive = !!round && !round.result;
  if (!extra && !roundLive && seats.length > 0) {
    // Entre deux manches : si tous les joueurs restants sont prêts, la manche part.
    const lobby = lobbyChange(t, seats, ready, await loadPlayers(seats));
    await commit(t, lobby.change, lobby.ledger);
    return;
  }
  const status = seats.length === 0 && !roundLive ? "closed" : extra?.change.status ?? t.status;
  await commit(t, { state: tt.state, ...extra?.change, seats, status }, extra?.ledger ?? []);
}

/**
 * Table publique : assoit le joueur à une table ouverte de même mise et mêmes places qui a une place libre,
 * sinon (create) crée la table. Recherche et placement se font en une transaction verrouillée côté base.
 * Renvoie null si aucune table n'a été trouvée et que la création n'était pas demandée.
 */
async function seatOrCreate(p: Player, stake: number, capacity: number, create: boolean) {
  if (create) {
    // Ménage : les tables fermées depuis plus d'un jour sont supprimées.
    await db.from("game_tables").delete().eq("status", "closed").lt("updated_at", new Date(Date.now() - CLOSED_TABLE_TTL_MS).toISOString());
  }
  type Seated = { id: string; created: boolean } | null;
  let seated: Seated = null;
  for (let i = 0; i < 5; i++) {
    const { data, error } = await db.rpc("seat_or_create_table", { p_player: p.id, p_stake: stake, p_capacity: capacity, p_create: create, p_code: randomCode() });
    if (!error) {
      seated = data as Seated;
      break;
    }
    // Code déjà pris par une autre table : on retente avec un autre code.
    if (error.code !== "23505" || i === 4) throw error;
  }
  if (!seated) return null;
  // Publie la vue de la table avec le nouveau joueur.
  const t = await loadTable(seated.id);
  let loaded: Loaded;
  try {
    loaded = await commit(t, {});
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 409) throw e;
    // Un autre joueur vient d'arriver et a déjà publié la table : on relit simplement.
    const fresh = await loadTable(seated.id);
    loaded = { table: fresh, players: await loadPlayers([...new Set([...fresh.seats, ...(fresh.state.round?.players ?? [])])]) };
  }
  return { ...viewOf(p, loaded), created: seated.created };
}

/**
 * Supprime un compte (par un admin : by = son id ; par le joueur lui-même : by = null).
 * Jamais un administrateur. Le joueur doit avoir fini sa manche et n'avoir aucune demande en attente ;
 * s'il est assis entre deux manches, il est d'abord levé de la table.
 * L'historique des manches et les transactions sont gardés (pseudo figé).
 */
async function deleteAccount(target: Player, by: string | null): Promise<{ pseudo: string; balance: number }> {
  const self = by === null;
  if (target.is_admin) throw new HttpError(400, "Un administrateur ne peut pas être supprimé : retire-lui d'abord le rôle");
  if (await engagedTable(target.id)) {
    throw new HttpError(400, self ? "Termine d'abord ta manche en cours" : `${target.pseudo} joue une manche : réessaie à la fin de la manche`);
  }
  if (target.table_id) await leaveCurrent(target);
  const { data, error } = await db.rpc("delete_player", { p_player: target.id, p_by: by });
  if (error) {
    const m = String(error.message);
    if (m.includes("joueur_introuvable")) throw new HttpError(400, "Joueur introuvable");
    if (m.includes("joueur_admin")) throw new HttpError(400, "Un administrateur ne peut pas être supprimé");
    if (m.includes("joueur_a_table") || m.includes("manche_en_cours")) throw new HttpError(409, "conflict");
    if (m.includes("demandes_en_attente")) {
      throw new HttpError(400, self
        ? "Tu as une demande de dépôt ou de retrait en attente : annule-la ou attends son traitement"
        : `${target.pseudo} a une demande de dépôt ou de retrait en attente : traite-la d'abord`);
    }
    throw error;
  }
  const gone = data as { pseudo: string; balance: number; avatar: string | null; auth_user_id: string | null };
  await removeOldPhoto(gone.avatar, null);
  if (gone.auth_user_id) await db.auth.admin.deleteUser(gone.auth_user_id).catch(() => undefined);
  return { pseudo: gone.pseudo, balance: gone.balance };
}

const PHOTO_PREFIX = `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/avatars/`;

/** Valide le choix d'avatar et renvoie la valeur à enregistrer (photo envoyée dans le stockage). */
async function saveAvatar(p: Player, body: Record<string, unknown>): Promise<string | null> {
  if (body.kind === "initials") return null;
  if (body.kind === "preset") {
    const value = `preset:${String(body.preset ?? "")}`;
    if (!E.presetAvatar(value)) throw new HttpError(400, "Avatar inconnu");
    return value;
  }
  if (body.kind !== "photo" || typeof body.image !== "string") throw new HttpError(400, "Choix d'avatar invalide");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(body.image.replace(/^data:image\/jpeg;base64,/, "")), (c) => c.charCodeAt(0));
  } catch {
    throw new HttpError(400, "Image illisible");
  }
  if (bytes.length > E.AVATAR_MAX_BYTES) throw new HttpError(400, "Image trop lourde");
  const size = E.jpegSize(bytes);
  if (!size) throw new HttpError(400, "L'image doit être une photo JPEG");
  if (size.width < E.AVATAR_MIN_PX || size.height < E.AVATAR_MIN_PX) {
    throw new HttpError(400, `Photo trop petite : ${E.AVATAR_MIN_PX} × ${E.AVATAR_MIN_PX} pixels minimum`);
  }
  const path = `${p.id}/${randomToken().slice(0, 12)}.jpg`;
  const { error } = await db.storage.from("avatars").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return PHOTO_PREFIX + path;
}

async function removeOldPhoto(old: string | null, current: string | null) {
  if (!old || old === current || !old.startsWith(PHOTO_PREFIX)) return;
  await db.storage.from("avatars").remove([old.slice(PHOTO_PREFIX.length)]).catch(() => undefined);
}

/** Vue d'un joueur à partir d'un état déjà en mémoire (aucune lecture en base). */
function viewOf(player: Player, { table: t, players }: Loaded) {
  const r = t.state.round;
  return {
    me: { id: player.id, pseudo: player.pseudo, balance: players[player.id]?.balance ?? player.balance, bonus_balance: players[player.id]?.bonus_balance ?? player.bonus_balance ?? 0, cgu_version: player.cgu_version ?? null, avatar: players[player.id]?.avatar ?? player.avatar, is_admin: player.is_admin, is_super_admin: player.is_super_admin, has_login: player.has_login, auth_provider: player.auth_provider },
    table: publicData(t, players),
    hand: r ? r.hands[player.id] ?? [] : [],
    legal: r ? E.legalCards(r, player.id) : [],
    serverTime: new Date().toISOString(),
  };
}

async function handle(body: Record<string, unknown>, caller: string) {
  const action = body.action;
  switch (action) {
    case "register": {
      const pseudo = E.cleanPseudo(String(body.pseudo ?? ""));
      const password = typeof body.password === "string" ? body.password : "";
      const problem = E.checkPseudo(pseudo) ?? E.checkPassword(password);
      if (problem) throw new HttpError(400, problem);
      if (!(await allowRegistration(caller))) {
        throw new HttpError(429, "Trop d'inscriptions depuis cette connexion. Réessayez plus tard.");
      }
      if (await pseudoTaken(pseudo)) throw new HttpError(400, "Ce pseudo est déjà pris");
      const token = randomToken();
      const { data, error } = await db
        .from("players")
        .insert({ pseudo, token_hash: await sha256(token), last_seen: new Date().toISOString(), balance: E.STARTING_CREDITS, password_hash: await hashPassword(password) })
        .select(PLAYER_COLS)
        .single();
      if (error) {
        if (error.code === "23505") throw new HttpError(400, "Ce pseudo est déjà pris");
        throw error;
      }
      announceArrival(data as Player, "inscription");
      return { token, me: data };
    }
    case "login": {
      const pseudo = E.cleanPseudo(String(body.pseudo ?? ""));
      const password = typeof body.password === "string" ? body.password : "";
      if (!pseudo || !password) throw new HttpError(400, "Saisis ton pseudo et ton mot de passe");
      if (!(await allowLogin(caller, pseudo))) throw new HttpError(429, "Trop d'essais. Réessaie dans 15 minutes.");
      const { data, error } = await db.from("players").select("id, password_hash, is_admin").ilike("pseudo", pseudoPattern(pseudo)).not("password_hash", "is", null).limit(2);
      if (error) throw error;
      const rows = (data ?? []) as Array<{ id: string; password_hash: string; is_admin: boolean }>;
      // Même message dans tous les cas, pour ne pas révéler quels pseudos existent.
      if (rows.length !== 1 || !(await verifyPassword(password, rows[0]!.password_hash))) {
        throw new HttpError(401, "Pseudo ou mot de passe incorrect");
      }
      // Administrateurs : connexion Google seulement (validation en 2 étapes de Google), même avec le bon mot de passe.
      if (rows[0]!.is_admin) {
        throw new HttpError(403, "Compte administrateur : connecte-toi avec Google");
      }
      return await openSession(rows[0]!.id);
    }
    case "set_password": {
      // Comptes créés avant les mots de passe (ou via Google/Facebook) : choisir un mot de passe.
      const p = await auth(body.token);
      const password = typeof body.password === "string" ? body.password : "";
      const problem = E.checkPassword(password);
      if (problem) throw new HttpError(400, problem);
      const { data: row, error: readError } = await db.from("players").select("password_hash").eq("id", p.id).single();
      if (readError) throw readError;
      if (row.password_hash) throw new HttpError(400, "Ce compte a déjà un mot de passe");
      if (await pseudoTaken(p.pseudo, p.id)) {
        throw new HttpError(400, "Un autre compte porte déjà ce pseudo : demande à l'organisateur de renommer l'un des deux");
      }
      const { data, error } = await db.from("players").update({ password_hash: await hashPassword(password) }).eq("id", p.id).select(PLAYER_COLS).single();
      if (error) throw error;
      return { me: data };
    }
    case "change_password": {
      const p = await auth(body.token);
      const current = typeof body.current === "string" ? body.current : "";
      const password = typeof body.password === "string" ? body.password : "";
      const problem = E.checkPassword(password);
      if (problem) throw new HttpError(400, problem);
      if (!(await allowLogin(caller, p.pseudo))) throw new HttpError(429, "Trop d'essais. Réessaie dans 15 minutes.");
      const { data: row, error: readError } = await db.from("players").select("password_hash").eq("id", p.id).single();
      if (readError) throw readError;
      if (!row.password_hash) throw new HttpError(400, "Ce compte n'a pas encore de mot de passe");
      if (!(await verifyPassword(current, row.password_hash))) throw new HttpError(400, "Mot de passe actuel incorrect");
      const { data, error } = await db.from("players").update({ password_hash: await hashPassword(password) }).eq("id", p.id).select(PLAYER_COLS).single();
      if (error) throw error;
      return { me: data };
    }
    case "oauth_login": {
      // Retour de Google ou Facebook : le jeton Supabase Auth est vérifié, puis le compte du jeu est retrouvé ou créé.
      const accessToken = typeof body.access_token === "string" ? body.access_token : "";
      if (!accessToken) throw new HttpError(400, "Connexion incomplète");
      const { data: u, error: authError } = await db.auth.getUser(accessToken);
      if (authError || !u.user) throw new HttpError(401, "Connexion Google ou Facebook refusée, réessaie");
      const provider = u.user.app_metadata?.provider;
      // Facebook retiré le 06/12/2026 (PR #46) : seul Google est accepté.
      if (provider !== "google") throw new HttpError(400, "Mode de connexion non pris en charge");
      const { data: existing, error: findError } = await db.from("players").select("id").eq("auth_user_id", u.user.id).maybeSingle();
      if (findError) throw findError;
      if (existing) return await openSession(existing.id);
      if (!(await allowRegistration(caller))) {
        throw new HttpError(429, "Trop d'inscriptions depuis cette connexion. Réessayez plus tard.");
      }
      const meta = u.user.user_metadata ?? {};
      const base = E.pseudoFromName(String(meta.full_name ?? meta.name ?? u.user.email ?? "Joueur"));
      for (let n = 1; n <= 50; n++) {
        const pseudo = E.pseudoVariant(base, n);
        if (await pseudoTaken(pseudo)) continue;
        const token = randomToken();
        const { data, error } = await db
          .from("players")
          .insert({ pseudo, token_hash: await sha256(token), last_seen: new Date().toISOString(), balance: E.STARTING_CREDITS, auth_user_id: u.user.id, auth_provider: provider })
          .select(PLAYER_COLS)
          .single();
        if (error?.code === "23505") continue;
        if (error) throw error;
        announceArrival(data as Player, "inscription");
        return { token, me: data };
      }
      throw new HttpError(500, "Impossible de choisir un pseudo, réessaie");
    }
    case "logout": {
      // Déconnexion : le jeton est remplacé côté serveur, l'ancien ne sert plus à rien (même copié ailleurs).
      const p = await auth(body.token);
      const { error } = await db.from("players").update({ token_hash: await sha256(randomToken()) }).eq("id", p.id);
      if (error) throw error;
      return { ok: true };
    }
    case "me": {
      const p = await auth(body.token);
      await offerDailyBonus(p.id, body.tz);
      return { me: p, ...(await loadBonuses(p.id)) };
    }
    case "bonus_accept":
    case "bonus_refuse": {
      // Un bonus n'est jamais crédité d'office : le joueur l'accepte ou le refuse (LeCerf, 14/12/2026).
      const p = await auth(body.token);
      const { data, error } = await db.rpc(action, { p_player: p.id, p_bonus: Number(body.id) });
      if (error) {
        const m = String(error.message);
        if (m.includes("bonus_deja_actif")) throw new HttpError(400, "Tu as déjà un bonus en cours : attends sa conversion ou son expiration pour accepter celui-ci.");
        if (m.includes("bonus_introuvable")) throw new HttpError(400, "Ce bonus n'est plus disponible");
        throw error;
      }
      // Bonus quotidien : versé en argent réel, le solde change aussi (relu).
      const me = action === "bonus_accept" ? { ...((await loadPlayers([p.id]))[p.id] ?? p), bonus_balance: Number(data) } : p;
      return { me, ...(await loadBonuses(p.id)) };
    }
    case "accept_cgu": {
      // Acceptation des CGU, exigée avant le premier dépôt.
      const p = await auth(body.token);
      if (body.version !== E.CGU_VERSION) throw new HttpError(400, "Les CGU ont changé : recharge la page pour lire la dernière version");
      const { error } = await db.from("players").update({ cgu_version: E.CGU_VERSION, cgu_accepted_at: new Date().toISOString() }).eq("id", p.id);
      if (error) throw error;
      return { me: { ...p, cgu_version: E.CGU_VERSION } };
    }
    case "lobby": {
      // Salon : toutes les tables ouvertes (en attente ou en jeu), les plus récentes d'abord.
      const p = await auth(body.token);
      const { data, error } = await db
        .from("game_tables")
        .select("id, stake, capacity, seats, status, is_private, created_by, created_at")
        .neq("status", "closed")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      type Row = { id: string; stake: number; capacity: number; seats: string[]; status: string; is_private: boolean; created_by: string | null; created_at: string };
      const rows = ((data ?? []) as Row[]).filter((r) => r.seats.length > 0);
      const players = await loadPlayers([...new Set(rows.flatMap((r) => (r.created_by ? [...r.seats, r.created_by] : r.seats)))]);
      const tables = rows.map((r) => ({
        id: r.id,
        stake: r.stake,
        capacity: r.capacity,
        status: r.status,
        isPrivate: r.is_private,
        host: players[r.created_by ?? r.seats[0]!]?.pseudo ?? null,
        players: r.seats.map((id) => ({ id, pseudo: players[id]?.pseudo ?? "?", avatar: players[id]?.avatar ?? null })),
        createdAt: r.created_at,
      }));
      return { me: p, tables };
    }
    case "profile": {
      const p = await auth(body.token);
      const [info, stats] = await Promise.all([
        db.from("players").select("created_at, full_name, birth_date, phone, email").eq("id", p.id).single(),
        db.rpc("player_stats", { p_player: p.id }),
      ]);
      if (info.error) throw info.error;
      if (stats.error) throw stats.error;
      const personal: E.PersonalInfo = {
        fullName: info.data.full_name ?? null,
        birthDate: info.data.birth_date ?? null,
        phone: info.data.phone ?? null,
        email: info.data.email ?? null,
      };
      return { me: p, profile: { createdAt: info.data.created_at, ...stats.data }, personal, ...(await loadBonuses(p.id)) };
    }
    case "save_personal": {
      // Informations personnelles du Profil (facultatives, contrôlées ici).
      const p = await auth(body.token);
      const r = E.checkPersonal({
        fullName: String(body.fullName ?? ""),
        birthDate: String(body.birthDate ?? ""),
        phone: String(body.phone ?? ""),
        email: String(body.email ?? ""),
      });
      if ("error" in r) throw new HttpError(400, r.error);
      const v = r.value;
      const { error } = await db
        .from("players")
        .update({ full_name: v.fullName, birth_date: v.birthDate, phone: v.phone, email: v.email })
        .eq("id", p.id);
      if (error) throw error;
      return { personal: v };
    }
    case "reload": {
      // Plus de recharge gratuite (solde de départ = 0, LeCerf 14/12/2026) : recharger = faire un dépôt.
      await auth(body.token);
      throw new HttpError(400, "Pas de recharge gratuite : fais un dépôt (Profil › Dépôt et retrait).");
    }
    case "transactions": {
      const p = await auth(body.token);
      const [txs, accounts] = await Promise.all([
        db.from("transactions").select(TX_COLS).eq("player_id", p.id).order("created_at", { ascending: false }).limit(30),
        db.from("payment_accounts").select("method, account, ussd, note"),
      ]);
      if (txs.error) throw txs.error;
      if (accounts.error) throw accounts.error;
      await offerDailyBonus(p.id, body.tz);
      const [bonuses, bonusMoves] = await Promise.all([loadBonuses(p.id), loadBonusMoves(p.id)]);
      return { me: p, transactions: txs.data, accounts: accounts.data, ...bonuses, bonusMoves };
    }
    case "deposit":
    case "withdraw": {
      const p = await auth(body.token);
      const kind: E.TransactionKind = action === "deposit" ? "depot" : "retrait";
      const req = {
        method: String(body.method ?? ""),
        amount: Number(body.amount),
        reference: typeof body.reference === "string" ? body.reference : "",
        account: typeof body.account === "string" ? body.account : "",
      };
      const problem = E.checkRequest(kind, req, p.balance);
      if (problem) throw new HttpError(400, problem);
      // CGU acceptées avant tout dépôt (cahier des charges du 14/12/2026).
      if (kind === "depot" && p.cgu_version !== E.CGU_VERSION) {
        throw new HttpError(400, "Lis et accepte les conditions générales d'utilisation avant ton dépôt", "cgu_required");
      }
      // Un retrait avant la conversion annule tous les bonus en cours : le joueur doit l'avoir confirmé.
      let bonusCancelled = false;
      if (kind === "retrait") {
        const bonus = (await loadBonuses(p.id)).bonuses.find((b) => b.status === "actif"); // au moins un bonus en cours
        if (bonus) {
          if (body.cancel_bonus !== true) {
            throw new HttpError(409, `Ce retrait annulera tes bonus bloqués (${E.amountLabel(p.bonus_balance ?? 0)}). Confirme pour continuer.`, "bonus_actif");
          }
          bonusCancelled = true;
        }
      }
      if (kind === "retrait" && p.table_id) throw new HttpError(400, "Quitte ta table avant de demander un retrait");
      // Un joueur qui a quitté une manche en cours lui doit encore sa part : pas de retrait avant la fin de la manche,
      // sinon le règlement ferait passer son solde sous zéro et bloquerait la table.
      if (kind === "retrait" && (await engagedTable(p.id))) throw new HttpError(400, "Attends la fin de la manche que tu as quittée avant de demander un retrait");
      const { data, error } = await db.rpc("request_transaction", {
        p_player: p.id,
        p_kind: kind,
        p_method: req.method,
        p_amount: req.amount,
        p_reference: kind === "depot" ? E.cleanReference(req.reference) : null,
        p_account: kind === "retrait" ? E.cleanAccount(req.method, req.account) : null,
        p_max_pending: E.MAX_PENDING,
        p_fee: kind === "retrait" ? E.withdrawFee(req.method, req.amount) : 0,
      });
      if (error) {
        const m = String(error.message);
        if (m.includes("trop_de_demandes")) throw new HttpError(400, `${E.MAX_PENDING} demandes sont déjà en attente. Attends leur traitement.`);
        if (m.includes("solde_insuffisant")) throw new HttpError(400, "Solde retirable insuffisant (frais compris)");
        if (m.includes("reference_deja_utilisee")) throw new HttpError(400, "Cette référence de transfert a déjà été utilisée");
        throw error;
      }
      // Notification aux admins, envoyée après la réponse au joueur (une panne ne bloque jamais la demande).
      const notice = (async () => {
        // Dépôt : nom et numéro viennent des informations personnelles du Profil.
        const { data: info } = await db.from("players").select("full_name, phone").eq("id", p.id).maybeSingle();
        await notifyAdmins(db, transactionNotice(data.transaction, { pseudo: p.pseudo, full_name: info?.full_name, phone: info?.phone }));
      })();
      background(notice);
      return { me: { ...p, balance: data.balance, bonus_balance: bonusCancelled ? 0 : p.bonus_balance }, transaction: data.transaction };
    }
    case "cancel_transaction": {
      const p = await auth(body.token);
      const { data, error } = await db.rpc("close_transaction", { p_id: Number(body.id), p_status: "annulee", p_player: p.id });
      if (error) {
        if (String(error.message).includes("demande_introuvable")) throw new HttpError(400, "Cette demande ne peut plus être annulée");
        throw error;
      }
      return { me: { ...p, balance: data } };
    }
    case "admin_list": {
      const admin = await requireAdmin(body.token);
      const cols = `${TX_COLS}, processed_at, player_pseudo, player:players!transactions_player_id_fkey(pseudo, balance)`;
      const [pending, done, accounts, caisses, nbPlayers] = await Promise.all([
        db.from("transactions").select(cols).eq("status", "en_attente").order("created_at", { ascending: true }).limit(200),
        db.from("transactions").select(cols).neq("status", "en_attente").order("processed_at", { ascending: false }).limit(50),
        db.from("payment_accounts").select("method, account, ussd, note"),
        // Vue créée avec le schéma initial : somme des soldes (argent réel) et des commissions.
        db.from("caisses").select("soldes_joueurs, caisse_croupier").single(),
        db.from("players").select("id", { count: "exact", head: true }),
      ]);
      for (const r of [pending, done, accounts, caisses, nbPlayers]) if (r.error) throw r.error;
      // Bilan (onglet réservé à l'administrateur principal, LeCerf 08/12/2026) : rien pour les admins secondaires.
      let totals = null;
      if (admin.is_super_admin) {
        // Dépôts et retraits validés, additionnés par moyen de paiement (lus par pages de 1 000 lignes).
        const moyens: Record<string, { depots: number; retraits: number }> = {};
        // Frais de transfert payés par l'organisateur : 0,2 % + 4 du montant demandé de chaque retrait validé.
        let transferFees = 0;
        for (let from = 0; ; from += 1000) {
          const { data, error } = await db.from("transactions").select("kind, method, amount, fee").eq("status", "validee").order("id").range(from, from + 999);
          if (error) throw error;
          for (const t of data ?? []) {
            const m = (moyens[t.method] ??= { depots: 0, retraits: 0 });
            if (t.kind === "depot") m.depots += Number(t.amount);
            else {
              m.retraits += Number(t.amount);
              transferFees += E.transferFee(Number(t.amount) - Number(t.fee ?? 0));
            }
          }
          if ((data ?? []).length < 1000) break;
        }
        // Vue de la migration 20261208010000 ; tant qu'elle n'est pas collée, le tableau Bonus reste vide.
        const [bonus, depot] = await Promise.all([
          db.from("caisses_bonus").select("credits_depart, bonus, recharges").maybeSingle(),
          // Vue de la migration 20261214010000 (bonus joueurs).
          db.from("caisses_bonus_joueurs").select("credite, nombre, propose, refuse, en_cours, converti, joue, expire, annule, quotidien").maybeSingle(),
        ]);
        totals = {
          methods: moyens,
          transfer_fees: transferFees,
          bonus: bonus.error || !bonus.data
            ? null
            : { starting: Number(bonus.data.credits_depart), bonus: Number(bonus.data.bonus), reloads: Number(bonus.data.recharges) },
          deposit_bonus: depot.error || !depot.data
            ? null
            : {
                credited: Number(depot.data.credite),
                count: Number(depot.data.nombre),
                offered: Number(depot.data.propose),
                refused: Number(depot.data.refuse),
                active: Number(depot.data.en_cours),
                converted: Number(depot.data.converti),
                played: Number(depot.data.joue),
                expired: Number(depot.data.expire),
                cancelled: Number(depot.data.annule),
                // Bonus quotidiens de 1 % versés en argent réel (pris sur les commissions).
                daily: Number(depot.data.quotidien ?? 0),
              },
          commissions: Number(caisses.data?.caisse_croupier ?? 0),
          players_balance: Number(caisses.data?.soldes_joueurs ?? 0),
          players: nbPlayers.count ?? 0,
        };
      }
      // Les coordonnées de dépôt ne sont montrées qu'à l'administrateur principal.
      return { pending: pending.data, done: done.data, accounts: admin.is_super_admin ? accounts.data : [], totals };
    }
    case "push_key": {
      // Notifications des admins sur leur téléphone : clé publique pour l'abonnement du navigateur.
      await requireAdmin(body.token);
      return { key: pushPublicKey() };
    }
    case "push_subscribe": {
      const admin = await requireAdmin(body.token);
      const sub = cleanSubscription(body.subscription);
      if (!sub) throw new HttpError(400, "Abonnement aux notifications invalide");
      const { error } = await db.from("push_subscriptions").upsert(
        { endpoint: sub.endpoint, player_id: admin.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth },
        { onConflict: "endpoint" },
      );
      if (error) throw error;
      // Notification d'essai sur cet appareil seulement.
      const sent = await notifyAdmins(db, { title: "Notifications activées", body: admin.is_super_admin ? "Tu seras prévenu à chaque dépôt, retrait et connexion de joueur." : "Tu seras prévenu à chaque dépôt et retrait.", tag: "push-test", url: "/admin" }, { player: admin.id });
      return { ok: true, sent };
    }
    case "push_unsubscribe": {
      const admin = await requireAdmin(body.token);
      if (typeof body.endpoint !== "string") throw new HttpError(400, "Appareil inconnu");
      const { error } = await db.from("push_subscriptions").delete().eq("endpoint", body.endpoint).eq("player_id", admin.id);
      if (error) throw error;
      return { ok: true };
    }
    case "history": {
      // Historique des manches du joueur, les plus récentes d'abord (page suivante : before = plus petit id reçu).
      const p = await auth(body.token);
      let q = db.from("round_history").select(HISTORY_COLS).contains("player_ids", [p.id]);
      if (Number(body.before) > 0) q = q.lt("id", Number(body.before));
      const { data, error } = await q.order("id", { ascending: false }).limit(HISTORY_PAGE);
      if (error) throw error;
      return { me: p, rounds: data, more: (data ?? []).length === HISTORY_PAGE };
    }
    case "round_replay": {
      // Déroulé d'une manche terminée : réservé aux joueurs de la manche et à l'administrateur.
      const p = await auth(body.token);
      const { data, error } = await db.from("round_history").select(`${HISTORY_COLS}, player_ids, replay`).eq("id", Number(body.id)).maybeSingle();
      if (error) throw error;
      if (!data || (!p.is_admin && !(data.player_ids as string[]).includes(p.id))) throw new HttpError(404, "Manche introuvable");
      if (!data.replay) throw new HttpError(400, "Cette manche a été jouée avant l'enregistrement du déroulé : elle ne peut pas être revue");
      const { player_ids: _ids, ...round } = data;
      return { round };
    }
    case "admin_history": {
      // Tous les historiques, ou ceux d'un joueur (player).
      await requireAdmin(body.token);
      let q = db.from("round_history").select(HISTORY_COLS);
      if (typeof body.player === "string" && body.player) q = q.contains("player_ids", [body.player]);
      if (Number(body.before) > 0) q = q.lt("id", Number(body.before));
      const { data, error } = await q.order("id", { ascending: false }).limit(HISTORY_PAGE);
      if (error) throw error;
      return { rounds: data, more: (data ?? []).length === HISTORY_PAGE };
    }
    case "admin_players": {
      // Tous les joueurs, en ligne d'abord, puis par dernier passage.
      await requireAdmin(body.token);
      const [list, given] = await Promise.all([
        db
          .from("players")
          .select("id, pseudo, balance, table_id, avatar, is_admin, is_super_admin, last_seen, created_at, paid_wins")
          .order("last_seen", { ascending: false, nullsFirst: false })
          .limit(1000),
        // Bonus admin déjà donné ce mois-ci (un par joueur et par mois).
        db.from("bonuses").select("player_id").eq("kind", E.adminBonusKind()),
      ]);
      if (list.error) throw list.error;
      if (given.error) throw given.error;
      const givenIds = new Set((given.data ?? []).map((g: { player_id: string }) => g.player_id));
      const now = Date.now();
      const players = (list.data ?? []).map((p: { id: string; last_seen: string | null; paid_wins: number | null }) => ({
        ...p,
        online: !!p.last_seen && now - Date.parse(p.last_seen) < ONLINE_MS,
        admin_bonus_this_month: givenIds.has(p.id),
      }));
      return { players, serverTime: new Date(now).toISOString() };
    }
    case "admin_bonus": {
      const admin = await requireAdmin(body.token);
      const amount = Number(body.amount);
      if (amount !== E.ADMIN_BONUS_AMOUNT) throw new HttpError(400, `Bonus possible : ${E.amountLabel(E.ADMIN_BONUS_AMOUNT)}`);
      // Bonus proposé au joueur (à accepter), seulement à partir de 1 000 victoires et une fois par mois (SQL admin_bonus).
      const { error } = await db.rpc("admin_bonus", { p_player: String(body.player ?? ""), p_amount: amount, p_admin: admin.id });
      if (error) {
        const msg = String(error.message);
        if (msg.includes("joueur_introuvable") || error.code === "22P02") throw new HttpError(400, "Joueur introuvable");
        if (msg.includes("victoires_insuffisantes"))
          throw new HttpError(400, `Bonus réservé aux joueurs qui ont au moins ${E.ADMIN_BONUS_MIN_WINS.toLocaleString("fr-FR")} victoires`);
        if (msg.includes("deja_ce_mois")) throw new HttpError(400, "Ce joueur a déjà reçu son bonus ce mois-ci");
        throw error;
      }
      return { ok: true };
    }
    case "admin_close": {
      const admin = await requireAdmin(body.token);
      const status = body.status === "validee" ? "validee" : body.status === "refusee" ? "refusee" : null;
      if (!status) throw new HttpError(400, "Décision invalide");
      const reason = status === "refusee" ? E.cleanRefuseReason(String(body.reason ?? "")) : null;
      if (reason !== null) {
        const problem = E.checkRefuseReason(reason);
        if (problem) throw new HttpError(400, problem);
      }
      // Un administrateur secondaire ne traite jamais ses propres demandes (sinon il pourrait valider un faux dépôt pour lui-même).
      if (!admin.is_super_admin) {
        const { data: tx, error: txError } = await db.from("transactions").select("player_id").eq("id", Number(body.id)).maybeSingle();
        if (txError) throw txError;
        if (tx?.player_id === admin.id) throw new HttpError(403, "Tu ne peux pas traiter ta propre demande : l'administrateur principal s'en charge");
      }
      const { data, error } = await db.rpc("admin_close_transaction", { p_id: Number(body.id), p_status: status, p_admin: admin.id, p_reason: reason });
      if (error) {
        if (String(error.message).includes("demande_introuvable")) throw new HttpError(400, "Cette demande a déjà été traitée");
        if (String(error.message).includes("raison_obligatoire")) throw new HttpError(400, "Indique la raison du refus : le joueur la verra");
        throw error;
      }
      return { ok: true, balance: data };
    }
    case "admin_accounts": {
      await requireSuperAdmin(body.token);
      const list = Array.isArray(body.accounts) ? body.accounts : [];
      const rows = list.map((a: Record<string, unknown>) => ({
        method: String(a.method ?? ""),
        account: String(a.account ?? "").trim(),
        ussd: String(a.ussd ?? "").replace(/\s+/g, ""),
        note: String(a.note ?? "").trim(),
      }));
      for (const r of rows) {
        if (!E.methodInfo(r.method)) throw new HttpError(400, "Moyen de paiement inconnu");
        const problem = E.checkPaymentAccount(r);
        if (problem) throw new HttpError(400, `${E.methodInfo(r.method)!.label} : ${problem}`);
      }
      const { error } = await db.from("payment_accounts").upsert(rows, { onConflict: "method" });
      if (error) throw error;
      return { ok: true };
    }
    case "admin_set_admin": {
      // Nommer ou retirer un administrateur secondaire (administrateur principal seulement).
      const boss = await requireSuperAdmin(body.token);
      const targetId = String(body.player ?? "");
      const makeAdmin = body.admin === true;
      if (targetId === boss.id) throw new HttpError(400, "Tu es l'administrateur principal");
      const { data: target, error: readError } = await db.from("players").select("id, pseudo, is_super_admin, auth_user_id").eq("id", targetId).maybeSingle();
      if (readError && readError.code !== "22P02") throw readError;
      if (!target) throw new HttpError(400, "Joueur introuvable");
      if (target.is_super_admin) throw new HttpError(400, "L'administrateur principal ne peut pas être modifié");
      // Les administrateurs se connectent seulement avec Google : le compte doit déjà être relié à Google.
      if (makeAdmin && !target.auth_user_id) {
        throw new HttpError(400, `${target.pseudo} doit d'abord se connecter avec Google : les administrateurs n'ont pas de connexion par mot de passe`);
      }
      const { error } = await db.from("players").update({ is_admin: makeAdmin }).eq("id", targetId).eq("is_super_admin", false);
      if (error) throw error;
      return { ok: true, pseudo: target.pseudo, is_admin: makeAdmin };
    }
    case "admin_delete_player": {
      const admin = await requireAdmin(body.token);
      const { data: target, error } = await db.from("players").select(PLAYER_COLS).eq("id", String(body.player ?? "")).maybeSingle();
      if (error && error.code !== "22P02") throw error;
      if (!target) throw new HttpError(400, "Joueur introuvable");
      const gone = await deleteAccount(target as Player, admin.id);
      return { ok: true, ...gone };
    }
    case "delete_account": {
      // « Supprimer mon compte » (Profil). Mot de passe redemandé pour les comptes qui en ont un.
      const p = await auth(body.token);
      if (p.is_admin) {
        throw new HttpError(400, p.is_super_admin
          ? "Le compte de l'administrateur principal ne peut pas être supprimé"
          : "Un administrateur ne peut pas supprimer son compte : demande d'abord à l'administrateur principal de te retirer ce rôle");
      }
      const { data: row, error } = await db.from("players").select("password_hash").eq("id", p.id).single();
      if (error) throw error;
      if (row.password_hash && !p.auth_provider) {
        if (!(await allowLogin(caller, p.pseudo))) throw new HttpError(429, "Trop d'essais. Réessaie dans 15 minutes.");
        const password = typeof body.password === "string" ? body.password : "";
        if (!(await verifyPassword(password, row.password_hash))) throw new HttpError(400, "Mot de passe incorrect");
      }
      const gone = await deleteAccount(p, null);
      return { ok: true, ...gone };
    }
    case "admin_tables": {
      // Tables ouvertes (en attente ou en jeu), pour pouvoir les fermer.
      await requireAdmin(body.token);
      const { data, error } = await db
        .from("game_tables")
        .select("id, stake, capacity, seats, status, round_no, is_private, created_by, created_at, updated_at, state")
        .neq("status", "closed")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      type Row = { id: string; stake: number; capacity: number; seats: string[]; status: string; round_no: number; is_private: boolean; created_by: string | null; created_at: string; updated_at: string; state: TableRow["state"] };
      const rows = (data ?? []) as Row[];
      const players = await loadPlayers([...new Set(rows.flatMap((r) => [...r.seats, ...(r.state.round?.players ?? []), ...(r.created_by ? [r.created_by] : [])]))]);
      const tables = rows.map((r) => ({
        id: r.id,
        stake: r.stake,
        capacity: r.capacity,
        status: r.status,
        roundNo: r.round_no,
        roundLive: !!r.state.round && !r.state.round.result,
        isPrivate: r.is_private,
        host: r.created_by ? players[r.created_by]?.pseudo ?? null : null,
        players: r.seats.map((id) => ({ id, pseudo: players[id]?.pseudo ?? "?", avatar: players[id]?.avatar ?? null })),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
      return { tables };
    }
    case "admin_close_table": {
      // Fermeture par un admin : tout le monde est levé. Une manche en cours est annulée :
      // les crédits ne bougent qu'au règlement de fin de manche, donc personne ne paie.
      await requireAdmin(body.token);
      const t = await loadTable(body.code);
      if (t.status === "closed") throw new HttpError(400, "Cette table est déjà fermée");
      const cancelled = roundActive(t);
      await commit(t, {
        seats: [],
        status: "closed",
        state: { round: null, deadline: null, ready: E.emptyReady(), sitOut: [] },
      });
      return { ok: true, cancelled };
    }
    case "avatar": {
      const p = await auth(body.token);
      const avatar = await saveAvatar(p, body);
      const { error } = await db.from("players").update({ avatar }).eq("id", p.id);
      if (error) throw error;
      await removeOldPhoto(p.avatar, avatar);
      return { me: { ...p, avatar } };
    }
    case "find":
    case "create": {
      // « find » : cherche seulement une table publique ouverte (mêmes mise et places) et y assoit le joueur.
      // « create » : même recherche, puis création si aucune table ne convient (table privée : création directe).
      const p = await auth(body.token);
      const stake = Number(body.stake);
      const capacity = Number(body.capacity);
      const isPrivate = action === "create" && body.private === true;
      const tablePassword = typeof body.password === "string" ? body.password : "";
      if (isPrivate) {
        const problem = E.checkTablePassword(tablePassword);
        if (problem) throw new HttpError(400, problem);
      }
      if (!E.isValidStake(stake)) throw new HttpError(400, "Mise invalide");
      if (!E.isValidCapacity(capacity)) throw new HttpError(400, "Une table accepte 2, 3 ou 4 joueurs");
      if (!E.canPlay(playable(p), stake)) throw new HttpError(400, "Solde insuffisant, recharger");
      if (await engagedTable(p.id)) throw new HttpError(400, "Terminez d'abord votre manche en cours");
      await leaveCurrent(p);
      if (!isPrivate) {
        const seated = await seatOrCreate(p, stake, capacity, action === "create");
        return seated ? { ...seated, found: true } : { found: false };
      }
      // Ménage : les tables fermées depuis plus d'un jour sont supprimées.
      await db.from("game_tables").delete().eq("status", "closed").lt("updated_at", new Date(Date.now() - CLOSED_TABLE_TTL_MS).toISOString());
      const passwordHash = await hashPassword(tablePassword);
      let code = "";
      for (let i = 0; i < 5; i++) {
        code = randomCode();
        const { error } = await db
          .from("game_tables")
          .insert({ id: code, stake, capacity, seats: [], status: "waiting", is_private: true, password_hash: passwordHash, created_by: p.id });
        if (!error) break;
        if (i === 4) throw error;
      }
      const t = await loadTable(code);
      return viewOf(p, await commit(t, { seats: [p.id], first_player: p.id }));
    }
    case "join": {
      const p = await auth(body.token);
      const t = await loadTable(body.code);
      if (t.seats.includes(p.id)) {
        return viewOf(p, { table: t, players: await loadPlayers([...new Set([...t.seats, ...(t.state.round?.players ?? [])])]) });
      }
      if (t.status === "closed") throw new HttpError(400, "Cette table est fermée");
      if (t.seats.length >= t.capacity) throw new HttpError(400, "La table est complète");
      if (t.is_private && !(t.state.round?.players ?? []).includes(p.id)) {
        const given = typeof body.password === "string" ? body.password : "";
        if (!given) throw new HttpError(403, "Cette table est privée : saisis son mot de passe", "table_password");
        const { data: allowed, error: rateError } = await db.rpc("rate_hit", { p_key: `tablepw:${caller}`, p_seconds: 900, p_max: TABLE_PASSWORD_TRIES });
        if (rateError) throw rateError;
        if (allowed !== true) throw new HttpError(429, "Trop d'essais. Réessaie dans 15 minutes.");
        if (!(await verifyPassword(given, t.password_hash ?? ""))) throw new HttpError(403, "Mot de passe de la table incorrect", "table_password");
      }
      if (!E.canPlay(playable(p), t.stake)) throw new HttpError(400, "Solde insuffisant, recharger");
      const engaged = await engagedTable(p.id);
      if (engaged && engaged !== t.id) throw new HttpError(400, "Terminez d'abord votre manche en cours");
      await leaveCurrent(p);
      const fresh = await loadTable(t.id);
      return viewOf(p, await commit(fresh, { seats: [...fresh.seats, p.id], first_player: fresh.first_player ?? p.id }));
    }
    case "leave": {
      const p = await auth(body.token);
      await leaveCurrent(p);
      return { ok: true };
    }
    case "start":
    case "ready": {
      // « Jouer » avant la première manche ou « Manche suivante » : le joueur devient prêt.
      const [p, t] = await Promise.all([auth(body.token), loadTable(body.code)]);
      if (!t.seats.includes(p.id)) throw new HttpError(403, "Vous n'êtes pas assis à cette table");
      if (roundActive(t)) throw new HttpError(400, "Une manche est déjà en cours");
      const players = await loadPlayers(t.seats);
      if (!E.canPlay(playable(players[p.id]), t.stake)) throw new HttpError(400, "Solde insuffisant : il faut au moins 2 × la mise");
      const eligible = t.seats.filter((id) => E.canPlay(playable(players[id]), t.stake));
      if (eligible.length < E.MIN_PLAYERS) {
        throw new HttpError(400, "Il faut au moins 2 joueurs avec un solde d'au moins 2 × la mise");
      }
      const ready = E.markReady(t.state.ready ?? E.emptyReady(), p.id, new Date());
      const { change, ledger } = lobbyChange(t, t.seats, ready, players);
      return viewOf(p, await commit(t, change, ledger));
    }
    case "play":
    case "abandon":
    case "tick": {
      const [p, t] = await Promise.all([auth(body.token), loadTable(body.code)]);
      const r = t.state.round;
      const ready = t.state.ready;
      if (action === "tick" && (!r || r.result) && ready && !ready.expired && E.isExpired(ready, new Date(), GRACE_MS) && t.seats.length > 0) {
        // Les 30 s après le premier « prêt » sont écoulées : les autres passent, la manche part s'il y a au moins 2 joueurs prêts.
        const { change, ledger } = lobbyChange(t, t.seats, ready, await loadPlayers(t.seats));
        return viewOf(p, await commit(t, change, ledger));
      }
      if (action === "tick" && (!r || r.result)) {
        return viewOf(p, { table: t, players: await loadPlayers([...new Set([...t.seats, ...(r?.players ?? [])])]) });
      }
      if (!r || r.result) throw new HttpError(400, "Aucune manche en cours");
      const expired = t.state.deadline && Date.now() > Date.parse(t.state.deadline) + GRACE_MS;
      let round: E.RoundState;
      if (expired && r.turn) {
        // Le délai du joueur attendu est dépassé : il est considéré comme ayant abandonné.
        round = E.timeout(r, r.turn);
      } else if (action === "tick") {
        return viewOf(p, { table: t, players: await loadPlayers([...new Set([...t.seats, ...r.players])]) });
      } else if (action === "abandon") {
        round = E.abandon(r, p.id);
      } else {
        const card = E.parseCardId(String(body.card));
        round = E.playCard(r, p.id, card);
      }
      const { change, ledger } = afterRound(t, round);
      const saved = await commit(t, change, ledger);
      if (expired && action === "play" && r.turn === p.id) throw new HttpError(400, "Temps écoulé : vous avez abandonné la manche");
      return viewOf(p, saved);
    }
    case "view": {
      // Lecture seule, appelée souvent : session et table sont lues en parallèle.
      const [p, t] = await Promise.all([auth(body.token), loadTable(body.code)]);
      const players = await loadPlayers([...new Set([...t.seats, ...(t.state.round?.players ?? [])])]);
      return viewOf(p, { table: t, players });
    }
    default:
      throw new HttpError(400, "Action inconnue");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Requête invalide" }, 400);
  }
  const caller = await callerKey(req);
  const who = typeof body.token === "string" && body.token.length >= 32 ? body.token : caller;
  if (!allowCall(who)) return json({ error: "Trop d'appels à la suite. Patientez une minute." }, 429);
  // En cas d'actions simultanées, on rejoue l'action sur l'état le plus récent.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return json(await handle(body, caller));
    } catch (e) {
      if (e instanceof HttpError && e.status === 409 && attempt < 3) continue;
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      if (e instanceof E.RuleError) return json({ error: e.message, code: e.code }, 400);
      console.error(e);
      return json({ error: "Erreur serveur" }, 500);
    }
  }
  return json({ error: "Table occupée, réessayez" }, 409);
});
