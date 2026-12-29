import { useCallback, useEffect, useState } from "react";
import { ADMIN_BONUS_AMOUNT, ADMIN_BONUS_MIN_WINS, PAYMENT_METHODS, REFUSE_REASONS, REFUSE_REASON_MAX, STATUS_LABELS, checkPaymentAccount, checkRefuseReason, methodInfo } from "@fapfap/engine";
import { type AdminPlayer, type AdminTable, type AdminTotals, type AdminTransaction, type HistoryPageData, type Me, type PaymentAccount, call } from "./api.ts";
import { Avatar } from "./Avatar.tsx";
import { HistoryList, useHistory } from "./History.tsx";
import { type PushState, disablePush, enablePush, pushState } from "./push.ts";

const fmt = (n: number) => n.toLocaleString("fr-FR");
const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => dateFmt.format(new Date(iso)).replace(",", "");
type Tab = "attente" | "bilan" | "traitees" | "coordonnees" | "joueurs" | "tables" | "historique";
/** Relecture automatique des demandes. */
const REFRESH_MS = 20_000;

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Pseudo d'une demande, même si le compte a été supprimé depuis. */
const txWho = (t: AdminTransaction) => t.player?.pseudo ?? (t.player_pseudo ? `${t.player_pseudo} (compte supprimé)` : "?");

/**
 * Page admin : valider ou refuser les dépôts et retraits, gérer joueurs et tables.
 * Les coordonnées de dépôt et la nomination des admins sont réservées à l'administrateur principal.
 */
export function Admin({ token, me, onBack, nav }: { token: string; me: Me; onBack: () => void; nav?: React.ReactNode }) {
  const isBoss = !!me.is_super_admin;
  const [tab, setTab] = useState<Tab>("attente");
  const [pending, setPending] = useState<AdminTransaction[] | null>(null);
  const [done, setDone] = useState<AdminTransaction[]>([]);
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [totals, setTotals] = useState<AdminTotals | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Historique filtré sur un joueur (depuis l'onglet Joueurs ou un pseudo de l'historique). */
  const [historyOf, setHistoryOf] = useState<{ id: string; pseudo: string } | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ pending: AdminTransaction[]; done: AdminTransaction[]; accounts: PaymentAccount[]; totals?: AdminTotals }>("admin_list", { token });
    setPending(r.pending);
    setTotals(r.totals ?? null);
    setDone(r.done);
    setAccounts(r.accounts);
  }, [token]);

  useEffect(() => {
    load().catch((e) => setError(errText(e)));
    const id = setInterval(() => load().catch(() => undefined), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  async function decide(t: AdminTransaction, status: "validee" | "refusee", reason?: string) {
    setError(null);
    setNotice(null);
    try {
      await call("admin_close", { token, id: t.id, status, reason });
      const verb = status === "validee" ? "validé" : "refusé";
      const who = txWho(t);
      setNotice(`${t.kind === "depot" ? "Dépôt" : "Retrait"} de ${fmt(t.amount)} pour ${who} ${verb}.`);
    } catch (e) {
      setError(errText(e));
    }
    await load().catch((e) => setError(errText(e)));
  }

  const count = pending?.length ?? 0;
  const reserved = (pending ?? []).filter((t) => t.kind === "retrait").reduce((sum, t) => sum + t.amount, 0);
  return (
    <main className={`screen tx-screen adm-screen${nav ? " with-nav" : ""}`}>
      <header className="tx-head">
        <button type="button" className="tx-icon" aria-label="Retour" onClick={onBack}>
          ‹
        </button>
        <h1>Administration</h1>
        <button type="button" className="tx-icon adm-refresh" aria-label="Actualiser" onClick={() => load().catch((e) => setError(errText(e)))}>
          ↻
        </button>
      </header>

      <AdminPush token={token} />

      <nav className="adm-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "attente"} className={tab === "attente" ? "on" : ""} onClick={() => setTab("attente")}>
          En attente {count > 0 && <span className="adm-count">{count}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "traitees"} className={tab === "traitees" ? "on" : ""} onClick={() => setTab("traitees")}>
          Traitées
        </button>
        <button type="button" role="tab" aria-selected={tab === "joueurs"} className={tab === "joueurs" ? "on" : ""} onClick={() => setTab("joueurs")}>
          Joueurs
        </button>
        <button type="button" role="tab" aria-selected={tab === "tables"} className={tab === "tables" ? "on" : ""} onClick={() => setTab("tables")}>
          Tables
        </button>
        {isBoss && (
          <button type="button" role="tab" aria-selected={tab === "bilan"} className={tab === "bilan" ? "on" : ""} onClick={() => setTab("bilan")}>
            Bilan
          </button>
        )}
        <button type="button" role="tab" aria-selected={tab === "historique"} className={tab === "historique" ? "on" : ""} onClick={() => setTab("historique")}>
          Historique
        </button>
        {isBoss && (
          <button type="button" role="tab" aria-selected={tab === "coordonnees"} className={tab === "coordonnees" ? "on" : ""} onClick={() => setTab("coordonnees")}>
            Coordonnées
          </button>
        )}
      </nav>

      {notice && <p className="tx-done">{notice}</p>}
      {error && <p className="error">{error}</p>}

      {tab === "attente" &&
        (pending === null ? (
          <p className="muted small">Chargement…</p>
        ) : pending.length === 0 ? (
          <section className="tx-card">
            <p className="muted">Aucune demande en attente.</p>
          </section>
        ) : (
          pending.map((t) => <PendingCard key={t.id} t={t} onDecide={(s, reason) => decide(t, s, reason)} />)
        ))}

      {tab === "traitees" && (
        <section className="tx-card tx-recent">
          <h2>50 dernières demandes traitées</h2>
          {done.length === 0 ? (
            <p className="muted small">Rien pour le moment.</p>
          ) : (
            <ul className="tx-list">
              {done.map((t) => (
                <li key={t.id}>
                  <div className="tx-main">
                    <b>
                      {txWho(t)} · {t.kind === "depot" ? "Dépôt" : "Retrait"} · {methodInfo(t.method)?.label}
                    </b>
                    <span className="tx-date">
                      Demandé {when(t.created_at)}
                      {t.processed_at && ` · traité ${when(t.processed_at)}`}
                    </span>
                    {(t.reference || t.account) && <span className="tx-ref">{t.reference ?? t.account}</span>}
                    {(t.fee ?? 0) > 0 && <span className="tx-ref">Dont {fmt(t.fee ?? 0)} de frais</span>}
                    {t.status === "refusee" && t.refuse_reason && <span className="tx-reason">Raison : {t.refuse_reason}</span>}
                  </div>
                  <span className="tx-amt">{fmt(t.amount)}</span>
                  <span className={`tx-status ${t.status}`}>{STATUS_LABELS[t.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "joueurs" && (
        <Players
          token={token}
          isBoss={isBoss}
          meId={me.id}
          onHistory={(id, pseudo) => {
            setHistoryOf({ id, pseudo });
            setTab("historique");
          }}
          onBonus={(msg) => {
            setError(null);
            setNotice(msg);
            void load().catch(() => undefined);
          }}
        />
      )}

      {tab === "tables" && (
        <Tables
          token={token}
          onClosed={(msg) => {
            setError(null);
            setNotice(msg);
          }}
        />
      )}

      {tab === "bilan" && isBoss && (totals ? <AdminTotalsTables totals={totals} reserved={reserved} /> : <p className="muted">Chargement…</p>)}
      {tab === "historique" && <AllHistory token={token} of={historyOf} onPlayer={(id, pseudo) => setHistoryOf({ id, pseudo })} onClear={() => setHistoryOf(null)} />}

      {tab === "coordonnees" && isBoss && (
        <Accounts
          key={accounts.map((a) => `${a.method}:${a.account}:${a.ussd}:${a.note}`).join("|")}
          accounts={accounts}
          onSave={async (rows) => {
            setError(null);
            setNotice(null);
            await call("admin_accounts", { token, accounts: rows });
            setAccounts(rows);
            setNotice("Coordonnées enregistrées. Les joueurs les voient à l'étape Transfert du dépôt.");
          }}
        />
      )}
      {nav}
    </main>
  );
}

function PendingCard({ t, onDecide }: { t: AdminTransaction; onDecide: (s: "validee" | "refusee", reason?: string) => Promise<void> }) {
  const [confirm, setConfirm] = useState<"validee" | "refusee" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const depot = t.kind === "depot";
  const reasonProblem = confirm === "refusee" ? checkRefuseReason(reason) : null;
  async function go(s: "validee" | "refusee") {
    if (s === "refusee" && reasonProblem) return;
    setBusy(true);
    await onDecide(s, s === "refusee" ? reason : undefined);
    setBusy(false);
    setConfirm(null);
    setReason("");
  }
  return (
    <section className={`tx-card adm-card ${t.kind}`}>
      <div className="adm-top">
        <span className={`adm-kind ${t.kind}`}>{depot ? "↑ Dépôt" : "↓ Retrait"}</span>
        <span className="tx-date">{when(t.created_at)}</span>
      </div>
      <div className="adm-amount">{fmt(t.amount)}</div>
      <dl className="adm-info">
        <dt>Joueur</dt>
        <dd>
          <b>{txWho(t)}</b> {t.player && <span className="muted">(solde {fmt(t.player.balance)})</span>}
        </dd>
        <dt>Moyen</dt>
        <dd>{methodInfo(t.method)?.label}</dd>
        <dt>{depot ? "Référence" : "Envoyer à"}</dt>
        <dd className="adm-ref">{(depot ? t.reference : t.account) ?? "?"}</dd>
        {!depot && (t.fee ?? 0) > 0 && (
          <>
            <dt>Montant à envoyer</dt>
            <dd>
              <b>{fmt(t.amount - (t.fee ?? 0))}</b> <span className="muted">(+ {fmt(t.fee ?? 0)} de frais)</span>
            </dd>
          </>
        )}
      </dl>
      <p className="tx-hint adm-help">
        {depot
          ? "Vérifie que le transfert est bien arrivé avec cette référence avant de valider : son solde sera mis à jour (et son bonus de premier dépôt ajouté si c'est son premier dépôt)."
          : "Envoie d'abord l'argent au joueur, puis valide. Refuser lui rend le montant réservé."}
      </p>
      {confirm === "refusee" && (
        <div className="adm-reason">
          <label htmlFor={`reason-${t.id}`}>Raison du refus (le joueur la verra)</label>
          <div className="adm-reason-chips">
            {REFUSE_REASONS.map((r) => (
              <button type="button" key={r} className={reason === r ? "on" : ""} onClick={() => setReason(r)}>
                {r}
              </button>
            ))}
          </div>
          <textarea
            id={`reason-${t.id}`}
            rows={2}
            maxLength={REFUSE_REASON_MAX}
            placeholder="Ou écris ta propre raison"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      )}
      {confirm ? (
        <div className="adm-actions">
          <button
            type="button"
            className={`adm-btn ${confirm === "validee" ? "ok" : "ko"}`}
            disabled={busy || (confirm === "refusee" && !!reasonProblem)}
            onClick={() => void go(confirm)}
          >
            {confirm === "validee" ? (depot ? "Confirmer : créditer le joueur" : "Confirmer : argent envoyé") : "Confirmer le refus"}
          </button>
          <button
            type="button"
            className="tx-back-btn"
            disabled={busy}
            onClick={() => {
              setConfirm(null);
              setReason("");
            }}
          >
            Annuler
          </button>
        </div>
      ) : (
        <div className="adm-actions">
          <button type="button" className="adm-btn ok" onClick={() => setConfirm("validee")}>
            Valider
          </button>
          <button type="button" className="adm-btn ko" onClick={() => setConfirm("refusee")}>
            Refuser
          </button>
        </div>
      )}
    </section>
  );
}

function Accounts({ accounts, onSave }: { accounts: PaymentAccount[]; onSave: (rows: PaymentAccount[]) => Promise<void> }) {
  const [rows, setRows] = useState<PaymentAccount[]>(() =>
    PAYMENT_METHODS.map((m) => accounts.find((a) => a.method === m.id) ?? { method: m.id, account: "", ussd: "", note: "" }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (i: number, k: keyof Omit<PaymentAccount, "method">, v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const problem = rows.map((r) => checkPaymentAccount(r)).find(Boolean) ?? null;

  return (
    <form
      className="tx-card tx-flow"
      onSubmit={async (e) => {
        e.preventDefault();
        if (problem) return;
        setBusy(true);
        setError(null);
        try {
          await onSave(rows);
        } catch (err) {
          setError(errText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="tx-lead">Ce que les joueurs voient à l'étape « Transfert » d'un dépôt. Dans le code USSD, {"{montant}"} est remplacé par le montant du dépôt.</p>
      {rows.map((r, i) => {
        const info = methodInfo(r.method)!;
        return (
          <fieldset key={r.method} className="adm-fieldset">
            <legend>{info.label}</legend>
            <label htmlFor={`acc-${r.method}`}>{info.account === "email" ? "Adresse PayPal" : "Numéro de réception"}</label>
            <input
              id={`acc-${r.method}`}
              value={r.account}
              maxLength={120}
              placeholder={info.account === "email" ? "adresse@exemple.com" : "+237 6XX XX XX XX"}
              onChange={(e) => set(i, "account", e.target.value)}
            />
            {info.account === "phone" && (
              <>
                <label htmlFor={`ussd-${r.method}`}>Code USSD (facultatif)</label>
                <input
                  id={`ussd-${r.method}`}
                  value={r.ussd}
                  maxLength={60}
                  placeholder="*126*1*1*6XXXXXXXX*{montant}#"
                  onChange={(e) => set(i, "ussd", e.target.value)}
                />
              </>
            )}
            <label htmlFor={`note-${r.method}`}>Note pour les joueurs (facultatif)</label>
            <input id={`note-${r.method}`} value={r.note} maxLength={200} placeholder="Ex. nom du titulaire" onChange={(e) => set(i, "note", e.target.value)} />
          </fieldset>
        );
      })}
      {(problem || error) && <p className="error">{problem ?? error}</p>}
      <button className="tx-cta" disabled={busy || !!problem}>
        Enregistrer
      </button>
    </form>
  );
}

const seenFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Dernier passage, en clair : « il y a 5 min », « il y a 3 h », sinon la date. */
function lastSeen(iso: string | null, now: number): string {
  if (!iso) return "jamais vu";
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 24 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return seenFmt.format(new Date(iso)).replace(",", "");
}

type PlayerAction = { kind: "bonus"; amount: number } | { kind: "delete" } | { kind: "admin"; on: boolean };

/**
 * Onglet Joueurs : tous les utilisateurs, en ligne ou hors ligne, avec le bonus de fidélité de 100 Ꞙ (à partir de 1 000 victoires,
 * une fois par mois, proposé au joueur comme les autres bonus),
 * la suppression d'un compte (jamais un admin) et, pour l'administrateur principal, la nomination des admins.
 */
function Players({
  token,
  isBoss,
  meId,
  onHistory,
  onBonus,
}: {
  token: string;
  isBoss: boolean;
  meId: string;
  onHistory: (id: string, pseudo: string) => void;
  onBonus: (msg: string) => void;
}) {
  const [players, setPlayers] = useState<AdminPlayer[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<"tous" | "en_ligne" | "admins">("tous");
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; action: PlayerAction } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ players: AdminPlayer[]; serverTime: string }>("admin_players", { token });
    setPlayers(r.players);
    setNow(Date.parse(r.serverTime) || Date.now());
  }, [token]);

  useEffect(() => {
    load().catch((e) => setError(errText(e)));
    const id = setInterval(() => load().catch(() => undefined), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  async function run(p: AdminPlayer, action: PlayerAction) {
    setBusy(true);
    setError(null);
    try {
      if (action.kind === "bonus") {
        await call("admin_bonus", { token, player: p.id, amount: action.amount });
        setPlayers((list) => list?.map((x) => (x.id === p.id ? { ...x, admin_bonus_this_month: true } : x)) ?? null);
        onBonus(`Bonus de ${fmt(action.amount)} Ꞙ proposé à ${p.pseudo} : il doit l'accepter dans son espace Bonus.`);
      } else if (action.kind === "delete") {
        const r = await call<{ pseudo: string; balance: number }>("admin_delete_player", { token, player: p.id });
        setPlayers((list) => list?.filter((x) => x.id !== p.id) ?? null);
        onBonus(`Compte de ${r.pseudo} supprimé${r.balance > 0 ? ` (${fmt(r.balance)} Ꞙ perdus)` : ""}.`);
      } else {
        await call("admin_set_admin", { token, player: p.id, admin: action.on });
        setPlayers((list) => list?.map((x) => (x.id === p.id ? { ...x, is_admin: action.on } : x)) ?? null);
        onBonus(action.on ? `${p.pseudo} est maintenant administrateur (sans accès aux coordonnées).` : `${p.pseudo} n'est plus administrateur.`);
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  if (!players) return error ? <p className="error">{error}</p> : <p className="muted small">Chargement…</p>;
  const online = players.filter((p) => p.online).length;
  const q = search.trim().toLowerCase();
  const shown = players.filter(
    (p) => (filter === "tous" || (filter === "en_ligne" ? p.online : p.is_admin)) && (!q || p.pseudo.toLowerCase().includes(q)),
  );

  return (
    <section className="tx-card adm-players">
      <div className="adm-players-head">
        <h2>Joueurs</h2>
        <span className="muted small">
          <span className="dot on" /> {online} en ligne · {players.length - online} hors ligne
        </span>
      </div>
      <div className="adm-players-tools">
        <input type="search" placeholder="Rechercher un pseudo" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Rechercher un pseudo" />
        <div className="adm-seg" role="group" aria-label="Filtre">
          <button type="button" className={filter === "tous" ? "on" : ""} onClick={() => setFilter("tous")}>
            Tous
          </button>
          <button type="button" className={filter === "en_ligne" ? "on" : ""} onClick={() => setFilter("en_ligne")}>
            En ligne
          </button>
          <button type="button" className={filter === "admins" ? "on" : ""} onClick={() => setFilter("admins")}>
            Admins
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {shown.length === 0 ? (
        <p className="muted small">Aucun joueur.</p>
      ) : (
        <ul className="adm-plist">
          {shown.map((p) => {
            const asking = confirm?.id === p.id ? confirm.action : null;
            const canDelete = !p.is_admin && p.id !== meId;
            const canToggleAdmin = isBoss && !p.is_super_admin && p.id !== meId;
            const canBonus = (p.paid_wins ?? 0) >= ADMIN_BONUS_MIN_WINS && !p.admin_bonus_this_month;
            return (
              <li key={p.id}>
                <div className="adm-pmain">
                  <span className="adm-pav">
                    <Avatar id={p.id} name={p.pseudo} avatar={p.avatar} className="avatar-mini" />
                    <span className={`dot ${p.online ? "on" : "off"}`} aria-hidden="true" />
                  </span>
                  <div className="adm-pinfo">
                    <b>
                      {p.pseudo}
                      {p.is_super_admin ? <span className="adm-badge">admin principal</span> : p.is_admin && <span className="adm-badge">admin</span>}
                    </b>
                    <span className={`adm-pstatus ${p.online ? "on" : ""}`}>
                      {p.online ? "En ligne" : `Hors ligne · ${lastSeen(p.last_seen, now)}`}
                      {p.table_id && ` · table ${p.table_id}`}
                    </span>
                  </div>
                  <span className="tx-amt">{fmt(p.balance)}</span>
                </div>
                {asking ? (
                  <div className="adm-pconfirm">
                    {asking.kind === "delete" && (
                      <p className="small">
                        Supprimer définitivement le compte de <b>{p.pseudo}</b> ?
                        {p.balance > 0 && (
                          <>
                            {" "}
                            Son solde de <b>{fmt(p.balance)} Ꞙ</b> sera perdu.
                          </>
                        )}{" "}
                        Ses manches restent dans l'historique.
                      </p>
                    )}
                    {asking.kind === "admin" && (
                      <p className="small">
                        {asking.on ? (
                          <>
                            Nommer <b>{p.pseudo}</b> administrateur ? Il pourra valider ou refuser les transactions, donner des bonus, supprimer des joueurs et fermer des
                            tables, mais ne verra pas les coordonnées de dépôt.
                          </>
                        ) : (
                          <>
                            Retirer le rôle d'administrateur à <b>{p.pseudo}</b> ?
                          </>
                        )}
                      </p>
                    )}
                    <div className="adm-pactions">
                      <button
                        type="button"
                        className={`adm-btn ${asking.kind === "delete" || (asking.kind === "admin" && !asking.on) ? "ko" : "ok"}`}
                        disabled={busy}
                        onClick={() => void run(p, asking)}
                      >
                        {asking.kind === "bonus"
                          ? `Proposer ${asking.amount} Ꞙ de bonus à ${p.pseudo}`
                          : asking.kind === "delete"
                            ? "Oui, supprimer le compte"
                            : asking.on
                              ? "Oui, nommer admin"
                              : "Oui, retirer le rôle"}
                      </button>
                      <button type="button" className="tx-back-btn" disabled={busy} onClick={() => setConfirm(null)}>
                        Annuler
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="adm-pactions">
                    {canBonus && (
                      <button
                        type="button"
                        className="adm-bonus"
                        onClick={() => setConfirm({ id: p.id, action: { kind: "bonus", amount: ADMIN_BONUS_AMOUNT } })}
                      >
                        Bonus +{ADMIN_BONUS_AMOUNT}
                      </button>
                    )}
                    {p.admin_bonus_this_month && <span className="muted small">Bonus du mois proposé</span>}
                    <button type="button" className="tx-back-btn" onClick={() => onHistory(p.id, p.pseudo)}>
                      Historique
                    </button>
                    {canToggleAdmin && (
                      <button type="button" className="tx-back-btn" onClick={() => setConfirm({ id: p.id, action: { kind: "admin", on: !p.is_admin } })}>
                        {p.is_admin ? "Retirer admin" : "Nommer admin"}
                      </button>
                    )}
                    {canDelete && (
                      <button type="button" className="adm-danger" onClick={() => setConfirm({ id: p.id, action: { kind: "delete" } })}>
                        Supprimer
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Onglet Tables : tables ouvertes, avec leurs joueurs, et fermeture par l'administrateur. */
function Tables({ token, onClosed }: { token: string; onClosed: (msg: string) => void }) {
  const [tables, setTables] = useState<AdminTable[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ tables: AdminTable[] }>("admin_tables", { token });
    setTables(r.tables);
  }, [token]);

  useEffect(() => {
    load().catch((e) => setError(errText(e)));
    const id = setInterval(() => load().catch(() => undefined), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  async function close(t: AdminTable) {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ cancelled: boolean }>("admin_close_table", { token, code: t.id });
      setTables((list) => list?.filter((x) => x.id !== t.id) ?? null);
      onClosed(`Table ${t.id} fermée${r.cancelled ? " : la manche en cours a été annulée, personne n'a payé" : ""}.`);
    } catch (e) {
      setError(errText(e));
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  if (!tables) return error ? <p className="error">{error}</p> : <p className="muted small">Chargement…</p>;
  return (
    <section className="tx-card adm-players">
      <div className="adm-players-head">
        <h2>Tables ouvertes</h2>
        <span className="muted small">
          {tables.length} table{tables.length > 1 ? "s" : ""} · {tables.filter((t) => t.roundLive).length} en jeu
        </span>
      </div>
      {error && <p className="error">{error}</p>}
      {tables.length === 0 ? (
        <p className="muted small">Aucune table ouverte.</p>
      ) : (
        <ul className="adm-plist">
          {tables.map((t) => (
            <li key={t.id}>
              <div className="adm-pmain">
                <div className="adm-pinfo">
                  <b>
                    Table {t.id}
                    {t.isPrivate && <span className="adm-badge">privée</span>}
                  </b>
                  <span className={`adm-pstatus ${t.roundLive ? "on" : ""}`}>
                    {t.roundLive ? `Manche n°${t.roundNo} en cours` : "En attente"} · {t.players.length}/{t.capacity} joueurs
                    {t.host && ` · créée par ${t.host}`}
                  </span>
                  <span className="adm-tplayers">{t.players.length ? t.players.map((p) => p.pseudo).join(", ") : "Personne n'est assis"}</span>
                </div>
                <span className="tx-amt">{t.stake === 0 ? "Gratuite" : `Mise ${fmt(t.stake)}`}</span>
              </div>
              {confirm === t.id ? (
                <div className="adm-pconfirm">
                  <p className="small">
                    Fermer la table <b>{t.id}</b> ? Tous les joueurs sont renvoyés à l'accueil.
                    {t.roundLive && " La manche en cours est annulée : personne ne paie ni ne gagne."}
                  </p>
                  <div className="adm-pactions">
                    <button type="button" className="adm-btn ko" disabled={busy} onClick={() => void close(t)}>
                      Oui, fermer la table
                    </button>
                    <button type="button" className="tx-back-btn" disabled={busy} onClick={() => setConfirm(null)}>
                      Annuler
                    </button>
                  </div>
                </div>
              ) : (
                <div className="adm-pactions">
                  <button type="button" className="adm-danger" onClick={() => setConfirm(t.id)}>
                    Fermer la table
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Onglet Historique : toutes les manches de tous les joueurs, ou celles d'un joueur. */
function AllHistory({
  token,
  of,
  onPlayer,
  onClear,
}: {
  token: string;
  of: { id: string; pseudo: string } | null;
  onPlayer: (id: string, pseudo: string) => void;
  onClear: () => void;
}) {
  const player = of?.id ?? null;
  const load = useCallback((before: number | null) => call<HistoryPageData>("admin_history", { token, before, player }), [token, player]);
  const h = useHistory(load);
  return (
    <>
      <div className="adm-hist-head">
        {of ? (
          <>
            <span>
              Manches de <b>{of.pseudo}</b>
            </span>
            <button type="button" className="tx-back-btn" onClick={onClear}>
              Tous les joueurs
            </button>
          </>
        ) : (
          <span className="muted small">Toutes les manches, les plus récentes d'abord. Touchez un pseudo pour ne voir que ses manches.</span>
        )}
      </div>
      <HistoryList token={token} rounds={h.rounds} more={h.more} busy={h.busy} error={h.error} onMore={() => void h.loadMore()} onPlayer={onPlayer} meId={player ?? undefined} />
    </>
  );
}

/** Libellé le plus long : il fixe la largeur de la 1re colonne de tous les tableaux du bilan (+ 1 espace). */
const SUM_LABEL_SIZER = "Joués (passés en réel)\u00a0\u00a0\u00a0";

/** Tableau à deux colonnes : libellé | montant. */
/** Ligne du Bilan : libellé, montant et, en option, "good" pour la mettre en gras et en vert. */
type TotalsRow = [string, number] | [string, number, "good"];

function TotalsTable({ title, rows }: { title: string; rows: TotalsRow[] }) {
  return (
    <table className="adm-sum">
      <caption>{title}</caption>
      <tbody>
        {rows.map(([label, value, tone]) => (
          <tr key={label} className={tone === "good" ? "adm-sum-good" : undefined}>
            <th scope="row">
              {label}
              <span className="adm-sum-sizer" aria-hidden="true">
                {SUM_LABEL_SIZER}
              </span>
            </th>
            <td>{fmt(value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Onglet Bilan (montants en Ꞙ) : Orange Money, Mobile Money, Total, Bonus joueurs, Commission et Solde.
 * Seuls les dépôts et retraits validés comptent.
 */
function AdminTotalsTables({ totals, reserved }: { totals: AdminTotals; reserved: number }) {
  const m = totals.methods ?? {};
  const om = m.orange_money ?? { depots: 0, retraits: 0 };
  const momo = m.mobile_money ?? { depots: 0, retraits: 0 };
  const depots = Object.values(m).reduce((sum, x) => sum + x.depots, 0);
  const retraits = Object.values(m).reduce((sum, x) => sum + x.retraits, 0);
  const transfert = totals.transfer_fees ?? 0;
  // Total disponible = dépôts - retraits - frais de transfert (plus de solde de départ : chaque joueur commence à 0).
  const disponible = depots - retraits - transfert;
  // Rakeback = bonus joueurs payés par la plateforme (imputé sur la commission, cahier des charges § 7.3) :
  // bonus converti en argent réel (le bonus bloqué ne se mise plus depuis le 15/12/2026 ; « joué » ne reste que pour l'historique).
  const d = totals.deposit_bonus ?? null;
  // + bonus quotidiens de 1 % acceptés (versés en argent réel, pris sur les commissions, LeCerf 29/12/2026).
  const rakeback = d ? d.converted + d.played + (d.daily ?? 0) : 0;
  const commissionNette = totals.commissions - rakeback;
  return (
    <section className="adm-sums" aria-label="Bilan">
      <TotalsTable
        title="Orange Money"
        rows={[
          ["Dépôt OM", om.depots],
          ["Retrait OM", om.retraits],
          ["OM disponible", om.depots - om.retraits],
        ]}
      />
      <TotalsTable
        title="Mobile Money"
        rows={[
          ["Dépôt MoMo", momo.depots],
          ["Retrait MoMo", momo.retraits],
          ["MoMo disponible", momo.depots - momo.retraits],
        ]}
      />
      <TotalsTable
        title="Total"
        rows={[
          ["Dépôt total", depots],
          ["Retrait total", retraits],
          ["Frais de transfert", transfert],
          ["Total disponible", disponible],
        ]}
      />
      {d && (
        <TotalsTable
          title={`Bonus joueurs (${fmt(d.count)} accepté${d.count > 1 ? "s" : ""})`}
          rows={[
            ["Proposés en attente", d.offered],
            ["Refusés", d.refused],
            ["Acceptés", d.credited],
            ["En cours", d.active],
            ["Convertis en argent réel", d.converted],
            ["Expirés", d.expired],
            ["Annulés par un retrait", d.cancelled],
            ["Bonus quotidiens versés (1 %)", d.daily ?? 0],
          ]}
        />
      )}
      <TotalsTable
        title="Commission"
        rows={[
          ["Commissions", totals.commissions],
          ["Rakeback", rakeback],
          ["Commission nette", commissionNette],
        ]}
      />
      <TotalsTable
        title="Solde"
        rows={[
          // Argent réel des joueurs (somme des soldes).
          ["Solde des joueurs", totals.players_balance],
          // Ce qui revient à la maison : commission nette - frais de transfert (LeCerf, 14/12/2026).
          ["Solde de la maison", commissionNette - transfert, "good"],
        ]}
      />
      <p className="muted small adm-sums-note">
        Montants en Ꞙ, dépôts et retraits validés seulement. Le bonus bloqué n'est pas de l'argent réel : il ne compte qu'une fois débloqué.
        {reserved > 0 && ` ${fmt(reserved)} en retraits en attente.`}
      </p>
    </section>
  );
}

/** Notifications de dépôt et de retrait sur le téléphone de l'admin (un abonnement par appareil). */
function AdminPush({ token }: { token: string }) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    pushState().then(setState, () => setState("unsupported"));
  }, []);

  async function run(fn: (token: string) => Promise<PushState>) {
    setBusy(true);
    setError(null);
    try {
      setState(await fn(token));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!state) return null;
  return (
    <div className={`adm-push ${state}`}>
      {state === "on" && (
        <>
          <span>🔔 Notifications activées sur cet appareil</span>
          <button type="button" className="adm-push-off" disabled={busy} onClick={() => void run(disablePush)}>
            Désactiver
          </button>
        </>
      )}
      {state === "off" && (
        <button type="button" className="adm-push-on" disabled={busy} onClick={() => void run(enablePush)}>
          🔔 Être notifié des dépôts et retraits sur ce téléphone
        </button>
      )}
      {state === "denied" && <span>Notifications bloquées : autorise-les pour ce site dans les réglages du navigateur.</span>}
      {state === "ios-install" && <span>Sur iPhone, ajoute FapFap à l'écran d'accueil (Partager › Sur l'écran d'accueil), puis ouvre-la depuis l'icône pour activer les notifications.</span>}
      {state === "unsupported" && <span>Ce navigateur ne gère pas les notifications.</span>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
