import { useCallback, useEffect, useState } from "react";
import { PAYMENT_METHODS, STATUS_LABELS, checkPaymentAccount, methodInfo } from "@fapfap/engine";
import { type AdminPlayer, type AdminTotals, type AdminTransaction, type HistoryPageData, type PaymentAccount, call } from "./api.ts";
import { Avatar } from "./Avatar.tsx";
import { HistoryList, useHistory } from "./History.tsx";

const fmt = (n: number) => n.toLocaleString("fr-FR");
const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => dateFmt.format(new Date(iso)).replace(",", "");
type Tab = "attente" | "traitees" | "coordonnees" | "joueurs" | "historique";
/** Relecture automatique des demandes. */
const REFRESH_MS = 20_000;

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Page admin : valider ou refuser les dépôts et retraits, saisir les coordonnées de dépôt. */
export function Admin({ token, onBack, nav }: { token: string; onBack: () => void; nav?: React.ReactNode }) {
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

  async function decide(t: AdminTransaction, status: "validee" | "refusee") {
    setError(null);
    setNotice(null);
    try {
      await call("admin_close", { token, id: t.id, status });
      const verb = status === "validee" ? "validé" : "refusé";
      const who = t.player?.pseudo ?? "?";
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

      {totals && (
        <section className="adm-totals" aria-label="Totaux">
          <div className="adm-total">
            <span className="adm-total-label">Contributions au courtier</span>
            <b className="adm-total-value">{fmt(totals.commissions)}</b>
            <span className="muted small">10 % des gains de chaque manche</span>
          </div>
          <div className="adm-total">
            <span className="adm-total-label">Argent des joueurs</span>
            <b className="adm-total-value">{fmt(totals.players_balance)}</b>
            <span className="muted small">
              {totals.players} joueur{totals.players > 1 ? "s" : ""}
              {reserved > 0 && ` · + ${fmt(reserved)} en retraits en attente`}
            </span>
          </div>
        </section>
      )}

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
        <button type="button" role="tab" aria-selected={tab === "historique"} className={tab === "historique" ? "on" : ""} onClick={() => setTab("historique")}>
          Historique
        </button>
        <button type="button" role="tab" aria-selected={tab === "coordonnees"} className={tab === "coordonnees" ? "on" : ""} onClick={() => setTab("coordonnees")}>
          Coordonnées
        </button>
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
          pending.map((t) => <PendingCard key={t.id} t={t} onDecide={(s) => decide(t, s)} />)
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
                      {t.player?.pseudo ?? "?"} · {t.kind === "depot" ? "Dépôt" : "Retrait"} · {methodInfo(t.method)?.label}
                    </b>
                    <span className="tx-date">
                      Demandé {when(t.created_at)}
                      {t.processed_at && ` · traité ${when(t.processed_at)}`}
                    </span>
                    {(t.reference || t.account) && <span className="tx-ref">{t.reference ?? t.account}</span>}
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

      {tab === "historique" && <AllHistory token={token} of={historyOf} onPlayer={(id, pseudo) => setHistoryOf({ id, pseudo })} onClear={() => setHistoryOf(null)} />}

      {tab === "coordonnees" && (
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

function PendingCard({ t, onDecide }: { t: AdminTransaction; onDecide: (s: "validee" | "refusee") => Promise<void> }) {
  const [confirm, setConfirm] = useState<"validee" | "refusee" | null>(null);
  const [busy, setBusy] = useState(false);
  const depot = t.kind === "depot";
  async function go(s: "validee" | "refusee") {
    setBusy(true);
    await onDecide(s);
    setBusy(false);
    setConfirm(null);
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
          <b>{t.player?.pseudo ?? "?"}</b> <span className="muted">(solde {fmt(t.player?.balance ?? 0)})</span>
        </dd>
        <dt>Moyen</dt>
        <dd>{methodInfo(t.method)?.label}</dd>
        <dt>{depot ? "Référence" : "Envoyer à"}</dt>
        <dd className="adm-ref">{(depot ? t.reference : t.account) ?? "?"}</dd>
      </dl>
      <p className="tx-hint adm-help">
        {depot
          ? "Vérifie que le transfert est bien arrivé avec cette référence avant de valider : le joueur sera crédité."
          : "Envoie d'abord l'argent au joueur, puis valide. Refuser lui rend le montant réservé."}
      </p>
      {confirm ? (
        <div className="adm-actions">
          <button type="button" className={`adm-btn ${confirm === "validee" ? "ok" : "ko"}`} disabled={busy} onClick={() => void go(confirm)}>
            {confirm === "validee" ? (depot ? "Confirmer : créditer le joueur" : "Confirmer : argent envoyé") : "Confirmer le refus"}
          </button>
          <button type="button" className="tx-back-btn" disabled={busy} onClick={() => setConfirm(null)}>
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

/** Onglet Joueurs : tous les utilisateurs, en ligne ou hors ligne, avec les bonus de 100 et 200 crédits. */
function Players({ token, onHistory, onBonus }: { token: string; onHistory: (id: string, pseudo: string) => void; onBonus: (msg: string) => void }) {
  const [players, setPlayers] = useState<AdminPlayer[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<"tous" | "en_ligne">("tous");
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; amount: number } | null>(null);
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

  async function give(p: AdminPlayer, amount: number) {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ balance: number }>("admin_bonus", { token, player: p.id, amount });
      setPlayers((list) => list?.map((x) => (x.id === p.id ? { ...x, balance: r.balance } : x)) ?? null);
      onBonus(`Bonus de ${fmt(amount)} crédits donné à ${p.pseudo}. Nouveau solde : ${fmt(r.balance)}.`);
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
  const shown = players.filter((p) => (filter === "tous" || p.online) && (!q || p.pseudo.toLowerCase().includes(q)));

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
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {shown.length === 0 ? (
        <p className="muted small">Aucun joueur.</p>
      ) : (
        <ul className="adm-plist">
          {shown.map((p) => {
            const asking = confirm?.id === p.id ? confirm.amount : null;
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
                      {p.is_admin && <span className="adm-badge">admin</span>}
                    </b>
                    <span className={`adm-pstatus ${p.online ? "on" : ""}`}>
                      {p.online ? "En ligne" : `Hors ligne · ${lastSeen(p.last_seen, now)}`}
                      {p.table_id && ` · table ${p.table_id}`}
                    </span>
                  </div>
                  <span className="tx-amt">{fmt(p.balance)}</span>
                </div>
                {asking ? (
                  <div className="adm-pactions">
                    <button type="button" className="adm-btn ok" disabled={busy} onClick={() => void give(p, asking)}>
                      Confirmer +{asking} à {p.pseudo}
                    </button>
                    <button type="button" className="tx-back-btn" disabled={busy} onClick={() => setConfirm(null)}>
                      Annuler
                    </button>
                  </div>
                ) : (
                  <div className="adm-pactions">
                    <button type="button" className="adm-bonus" onClick={() => setConfirm({ id: p.id, amount: 100 })}>
                      Bonus +100
                    </button>
                    <button type="button" className="adm-bonus" onClick={() => setConfirm({ id: p.id, amount: 200 })}>
                      Bonus +200
                    </button>
                    <button type="button" className="tx-back-btn" onClick={() => onHistory(p.id, p.pseudo)}>
                      Historique
                    </button>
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
