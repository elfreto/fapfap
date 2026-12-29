// Notifications des admins (Web Push) : une notification sur le téléphone de chaque admin
// à chaque demande de dépôt ou de retrait (demande de LeCerf du 15/12/2026).
// Clés VAPID dans les secrets de la fonction : VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (et VAPID_SUBJECT facultatif).
import webpush from "npm:web-push@3.6.7";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import * as E from "./engine/index.ts";

const PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "https://jouer.fapfap.fr";
/** Une notification non remise en 12 h n'a plus d'intérêt : la demande est visible dans Admin. */
const TTL_SECONDS = 12 * 3600;

let ready = false;
function setup(): boolean {
  if (ready) return true;
  if (!PUBLIC_KEY || !PRIVATE_KEY) return false;
  webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
  ready = true;
  return true;
}

/** Clé publique donnée au navigateur pour s'abonner (null : notifications pas encore configurées). */
export function pushPublicKey(): string | null {
  return PUBLIC_KEY || null;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Abonnement envoyé par le navigateur : seuls les services de notification connus en https sont acceptés. */
export function cleanSubscription(raw: unknown): PushSubscriptionInput | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof s.endpoint !== "string" || s.endpoint.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) return null;
  if (!/^[A-Za-z0-9_-]+=*$/.test(p256dh) || !/^[A-Za-z0-9_-]+=*$/.test(auth)) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

export interface AdminNotice {
  title: string;
  body: string;
  /** Une notification par demande : une nouvelle demande ne remplace pas la précédente. */
  tag: string;
  url: string;
}

/** Texte de la notification d'une demande de dépôt ou de retrait. */
export function transactionNotice(
  tx: { id: number; kind: string; method: string; amount: number; fee?: number | null; reference?: string | null; account?: string | null },
  player: { pseudo: string; full_name?: string | null; phone?: string | null },
): AdminNotice {
  const method = E.methodInfo(tx.method)?.label ?? tx.method;
  if (tx.kind === "depot") {
    // Nom et numéro du Profil (facultatifs) : le pseudo remplace le nom absent.
    const name = player.full_name?.trim() || player.pseudo;
    const phone = player.phone || "numéro non renseigné";
    return {
      title: `Dépôt ${method} : ${E.amountLabel(tx.amount)}`,
      body: `${name} · ${phone}\nRéférence : ${tx.reference ?? "?"}`,
      tag: `tx-${tx.id}`,
      url: "/admin",
    };
  }
  return {
    title: `Retrait ${method} : ${E.amountLabel(tx.amount - (tx.fee ?? 0))}`,
    body: `À envoyer au ${tx.account ?? "?"}`,
    tag: `tx-${tx.id}`,
    url: "/admin",
  };
}

/** Arrivée d'un joueur dans l'appli (connexion ou retour après une absence), pour l'admin principal. */
export function connectionNotice(player: { id: string; pseudo: string }, kind: "retour" | "inscription"): AdminNotice {
  return kind === "inscription"
    ? { title: `Nouveau joueur : ${player.pseudo}`, body: "Vient de créer son compte", tag: `online-${player.id}`, url: "/admin" }
    : { title: `${player.pseudo} est en ligne`, body: "Vient de se connecter à FapFap", tag: `online-${player.id}`, url: "/admin" };
}

/**
 * Envoie la notification aux appareils abonnés des admins (tous, ou seulement l'admin principal, ou un seul admin).
 * Ne lève jamais d'erreur.
 */
export async function notifyAdmins(
  db: SupabaseClient,
  notice: AdminNotice,
  to: { player?: string; superAdmin?: boolean } = {},
): Promise<number> {
  if (!setup()) return 0;
  try {
    let q = db.from("push_subscriptions").select("endpoint, p256dh, auth, player:players!inner(is_admin, is_super_admin)").eq("player.is_admin", true);
    if (to.superAdmin) q = q.eq("player.is_super_admin", true);
    if (to.player) q = q.eq("player_id", to.player);
    const { data, error } = await q;
    if (error) throw error;
    const payload = JSON.stringify(notice);
    const results = await Promise.all(
      (data ?? []).map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: TTL_SECONDS, urgency: "high" });
          return true;
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          // Abonnement expiré ou retiré par le navigateur : on l'oublie.
          if (status === 404 || status === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
          else console.error("notification admin", status, (e as Error).message);
          return false;
        }
      }),
    );
    return results.filter(Boolean).length;
  } catch (e) {
    console.error("notification admin", e);
    return 0;
  }
}
