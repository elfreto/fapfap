import { useEffect, useMemo, useState } from "react";
import { type Card, cardId, sameCard } from "@fapfap/engine";
import { type HistoryRound, type RoundReplay, call } from "./api.ts";
import { CardFace, cardLabel, sortHand } from "./cards.tsx";

const fmt = (n: number) => n.toLocaleString("fr-FR");
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n))}`;
/** Durée d'une étape en lecture automatique. */
const STEP_MS = 1100;

type Step =
  | { kind: "deal" }
  | { kind: "play"; trick: number; index: number; player: string; card: Card }
  | { kind: "end" };

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Étapes du déroulé : distribution, chaque carte posée, puis le résultat. */
function stepsOf(replay: RoundReplay): Step[] {
  const steps: Step[] = [{ kind: "deal" }];
  replay.tricks.forEach((t, ti) => t.plays.forEach((p, i) => steps.push({ kind: "play", trick: ti, index: i, player: p.player, card: p.card })));
  steps.push({ kind: "end" });
  return steps;
}

function howWon(r: HistoryRound): string {
  const korat = r.payout === "korat" ? " (Korat)" : "";
  if (r.reason === "special") return `victoire spéciale${r.special ? ` : ${r.special}` : ""}${korat}`;
  if (r.reason === "last_standing") return `dernier joueur en jeu${korat}`;
  return `5e pli${korat}`;
}

/** « Revoir la manche » : la manche rejouée carte par carte, à son rythme ou en lecture automatique. */
export function Replay({ token, round, onClose }: { token: string; round: HistoryRound; onClose: () => void }) {
  const [data, setData] = useState<{ round: HistoryRound; replay: RoundReplay } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    call<{ round: HistoryRound & { replay: RoundReplay } }>("round_replay", { token, id: round.id })
      .then(({ round: r }) => setData({ round: r, replay: r.replay }))
      .catch((e) => setError(errText(e)));
  }, [token, round.id]);

  const steps = useMemo(() => (data ? stepsOf(data.replay) : []), [data]);
  const last = Math.max(0, steps.length - 1);

  useEffect(() => {
    if (!auto) return;
    if (step >= last) {
      setAuto(false);
      return;
    }
    const t = setTimeout(() => setStep((s) => Math.min(last, s + 1)), STEP_MS);
    return () => clearTimeout(t);
  }, [auto, step, last]);

  const r = data?.round ?? round;
  const names = Object.fromEntries(r.players.map((p) => [p.id, p.pseudo]));
  const name = (id: string) => names[id] ?? "?";

  let body: React.ReactNode;
  if (error) body = <p className="error">{error}</p>;
  else if (!data) body = <p className="muted small">Chargement…</p>;
  else {
    const { replay } = data;
    const cur = steps[step]!;
    // Cartes déjà posées jusqu'à l'étape en cours.
    const played = steps.slice(1, step + 1).filter((s): s is Extract<Step, { kind: "play" }> => s.kind === "play");
    const lastPlay = cur.kind === "play" ? cur : null;
    // Pli affiché au centre : celui de la dernière carte posée (ou le dernier pli à la fin).
    const trickIdx = lastPlay ? lastPlay.trick : cur.kind === "end" ? replay.tricks.length - 1 : -1;
    const trick = trickIdx >= 0 ? replay.tricks[trickIdx]! : null;
    const shownPlays = trick ? (cur.kind === "end" ? trick.plays : trick.plays.slice(0, lastPlay!.index + 1)) : [];
    const trickDone = !!trick && shownPlays.length === trick.plays.length && !!trick.winner;
    const out = new Set([...replay.abandoned, ...replay.lateAbandoned]);

    let caption: string;
    if (cur.kind === "deal") caption = replay.tricks.length === 0 ? "Distribution : la manche se termine sur une victoire spéciale" : "Distribution des cartes";
    else if (cur.kind === "play") caption = `Pli ${cur.trick + 1} : ${name(cur.player)} joue ${cardLabel(cur.card)}`;
    else caption = `Vainqueur : ${name(r.winner ?? "")}, ${howWon(r)}`;

    body = (
      <>
        <p className="rp-caption" aria-live="polite">{caption}</p>

        <div className="rp-trick">
          {trick ? (
            <>
              <span className="rp-trick-no">Pli {trickIdx + 1}/5</span>
              <div className="rp-trick-cards">
                {shownPlays.map((p) => (
                  <div key={cardId(p.card)} className="rp-play">
                    <CardFace card={p.card} size="md" state={trickDone && trick.winningCard && sameCard(p.card, trick.winningCard) ? "winner" : undefined} />
                    <span>{name(p.player)}</span>
                  </div>
                ))}
              </div>
              {trickDone && <span className="rp-trick-win">Remporté par {name(trick.winner!)}</span>}
            </>
          ) : (
            <span className="muted small">{replay.tricks.length === 0 ? (r.special ?? "Victoire spéciale") : "Aucune carte posée"}</span>
          )}
        </div>

        <div className="rp-hands">
          {r.players.map((p) => {
            const dealt = sortHand(replay.dealt[p.id] ?? []);
            const gone = played.filter((x) => x.player === p.id).map((x) => x.card);
            return (
              <div key={p.id} className={`rp-hand${p.id === r.winner && cur.kind === "end" ? " win" : ""}${lastPlay?.player === p.id ? " turn" : ""}`}>
                <div className="rp-hand-name">
                  <b>{p.pseudo}</b>
                  {cur.kind === "end" && p.id === r.winner && <span className="hist-crown">★</span>}
                  {cur.kind === "end" && out.has(p.id) && <span className="rp-tag">abandon</span>}
                  {cur.kind === "end" && <b className={`rp-net ${p.net > 0 ? "up" : p.net < 0 ? "down" : ""}`}>{signed(p.net)}</b>}
                </div>
                <div className="rp-cards">
                  {dealt.map((c) => (
                    <span key={cardId(c)} className={gone.some((g) => sameCard(g, c)) ? "rp-gone" : ""}>
                      <CardFace card={c} size="sm" />
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="rp-controls">
          <button type="button" aria-label="Début" disabled={step === 0} onClick={() => { setAuto(false); setStep(0); }}>⏮</button>
          <button type="button" aria-label="Carte précédente" disabled={step === 0} onClick={() => { setAuto(false); setStep((s) => Math.max(0, s - 1)); }}>◀</button>
          <button type="button" className="rp-play-btn" onClick={() => { if (step >= last) setStep(0); setAuto((a) => !a); }}>
            {auto ? "Pause" : step >= last ? "Revoir" : "Lecture"}
          </button>
          <button type="button" aria-label="Carte suivante" disabled={step >= last} onClick={() => { setAuto(false); setStep((s) => Math.min(last, s + 1)); }}>▶</button>
          <button type="button" aria-label="Fin" disabled={step >= last} onClick={() => { setAuto(false); setStep(last); }}>⏭</button>
        </div>
        <p className="muted small rp-progress">Étape {step + 1}/{steps.length}</p>
      </>
    );
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Manche n°${r.round_no}`}>
      <div className="modal-box rp-box">
        <div className="rp-head">
          <div>
            <h2>Manche n°{r.round_no || "?"}</h2>
            <span className="muted small">
              Table {r.table_id}
              {r.stake !== null && (r.stake === 0 ? " · gratuite" : ` · mise ${fmt(r.stake)}`)}
            </span>
          </div>
          <button type="button" className="tx-icon" aria-label="Fermer" onClick={onClose}>
            ✕
          </button>
        </div>
        {body}
      </div>
    </div>
  );
}
