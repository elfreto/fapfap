import { useCallback, useEffect, useState } from "react";
import { type HistoryPageData, type HistoryRound, type Me, call } from "./api.ts";
import { Replay } from "./Replay.tsx";

const fmt = (n: number) => n.toLocaleString("fr-FR");
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n))}`;
const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => dateFmt.format(new Date(iso)).replace(",", "");

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Comment la manche a été gagnée. */
function howWon(r: HistoryRound): string {
  const korat = r.payout === "korat" ? " · Korat" : "";
  if (r.reason === "special") return `Victoire spéciale${r.special ? ` : ${r.special}` : ""}${korat}`;
  if (r.reason === "last_standing") return `Dernier joueur en jeu${korat}`;
  if (r.reason === "fifth_trick") return `5e pli${korat}`;
  return "";
}

/**
 * Pages d'historique : charge la première page, puis « Voir plus » avec before = plus petit id reçu.
 * `load` change quand le filtre change, ce qui relance la lecture.
 */
export function useHistory(load: (before: number | null) => Promise<HistoryPageData>) {
  const [rounds, setRounds] = useState<HistoryRound[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (reset: boolean) => {
      setBusy(true);
      setError(null);
      try {
        const before = reset ? null : (rounds?.[rounds.length - 1]?.id ?? null);
        const r = await load(before);
        setRounds((old) => (reset || !old ? r.rounds : [...old, ...r.rounds]));
        setMore(r.more);
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [load, rounds],
  );

  useEffect(() => {
    setRounds(null);
    void fetchPage(true);
    // fetchPage dépend des manches déjà chargées : on ne relance qu'au changement de filtre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return { rounds, more, busy, error, loadMore: () => fetchPage(false), reload: () => fetchPage(true) };
}

/** Liste des manches. `meId` met en avant le résultat du joueur ; `onPlayer` rend les pseudos cliquables (admin). */
export function HistoryList({
  token,
  rounds,
  more,
  busy,
  error,
  onMore,
  meId,
  onPlayer,
  empty = "Aucune manche jouée pour le moment.",
}: {
  token: string;
  rounds: HistoryRound[] | null;
  more: boolean;
  busy: boolean;
  error: string | null;
  onMore: () => void;
  meId?: string;
  onPlayer?: (id: string, pseudo: string) => void;
  empty?: string;
}) {
  const [replaying, setReplaying] = useState<HistoryRound | null>(null);
  if (error && !rounds) return <p className="error">{error}</p>;
  if (!rounds) return <p className="muted small">Chargement…</p>;
  if (rounds.length === 0) {
    return (
      <section className="tx-card">
        <p className="muted">{empty}</p>
      </section>
    );
  }
  return (
    <>
      <ul className="hist-list">
        {rounds.map((r) => {
          const mine = meId ? r.players.find((p) => p.id === meId) : undefined;
          const won = !!meId && r.winner === meId;
          return (
            <li key={r.id} className={`hist-item${mine ? (won ? " won" : " lost") : ""}`}>
              <div className="hist-top">
                <span className="hist-no">Manche n°{r.round_no || "?"}</span>
                <span className="hist-date">{when(r.created_at)}</span>
              </div>
              <div className="hist-meta">
                Table {r.table_id}
                {r.stake !== null && (r.stake === 0 ? " · gratuite" : ` · mise ${fmt(r.stake)}`)}
                {howWon(r) && ` · ${howWon(r)}`}
              </div>
              {mine && (
                <div className={`hist-mine ${won ? "up" : "down"}`}>
                  {won ? "Gagnée" : "Perdue"} <b>{signed(mine.net)}</b>
                </div>
              )}
              <ul className="hist-players">
                {r.players.map((p) => (
                  <li key={p.id} className={p.id === r.winner ? "winner" : ""}>
                    {onPlayer ? (
                      <button type="button" className="hist-link" onClick={() => onPlayer(p.id, p.pseudo)}>
                        {p.pseudo}
                      </button>
                    ) : (
                      <span>{p.id === meId ? `${p.pseudo} (moi)` : p.pseudo}</span>
                    )}
                    {p.id === r.winner && <span className="hist-crown" aria-label="vainqueur">★</span>}
                    <b className={p.net > 0 ? "up" : p.net < 0 ? "down" : ""}>{signed(p.net)}</b>
                  </li>
                ))}
              </ul>
              {r.commission > 0 && <div className="hist-fee">Commission du croupier : {fmt(r.commission)}</div>}
              {r.replay_v ? (
                <button type="button" className="hist-replay" onClick={() => setReplaying(r)}>
                  ▶ Revoir la manche
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {replaying && <Replay token={token} round={replaying} onClose={() => setReplaying(null)} />}
      {error && <p className="error">{error}</p>}
      {more && (
        <button type="button" className="tx-back-btn hist-more" disabled={busy} onClick={onMore}>
          {busy ? "Chargement…" : "Voir plus"}
        </button>
      )}
    </>
  );
}

/** Page « Mes parties » : historique des manches du joueur. */
export function HistoryPage({ token, me, onBack, nav }: { token: string; me: Me; onBack: () => void; nav?: React.ReactNode }) {
  const load = useCallback((before: number | null) => call<HistoryPageData>("history", { token, before }), [token]);
  const h = useHistory(load);
  const rounds = h.rounds ?? [];
  const wins = rounds.filter((r) => r.winner === me.id).length;
  const net = rounds.reduce((s, r) => s + (r.players.find((p) => p.id === me.id)?.net ?? 0), 0);
  return (
    <main className={`screen tx-screen hist-screen${nav ? " with-nav" : ""}`}>
      <header className="tx-head">
        <button type="button" className="tx-icon" aria-label="Retour" onClick={onBack}>
          ‹
        </button>
        <h1>Mes parties</h1>
        <button type="button" className="tx-icon adm-refresh" aria-label="Actualiser" onClick={() => void h.reload()}>
          ↻
        </button>
      </header>
      {rounds.length > 0 && (
        <p className="muted small hist-summary">
          {rounds.length}
          {h.more ? "+" : ""} manche{rounds.length > 1 ? "s" : ""} affichée{rounds.length > 1 ? "s" : ""} · {wins} gagnée{wins > 1 ? "s" : ""} · bilan{" "}
          <b className={net > 0 ? "up" : net < 0 ? "down" : ""}>{signed(net)}</b>
        </p>
      )}
      <HistoryList token={token} rounds={h.rounds} more={h.more} busy={h.busy} error={h.error} onMore={() => void h.loadMore()} meId={me.id} />
      {nav}
    </main>
  );
}
