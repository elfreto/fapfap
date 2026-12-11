import { useWakeLock } from "./wakeLock.ts";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Card, SPECIAL_RULES, STARTING_CREDITS, cardId, isFreeStake, requiredBalance, sameCard, tableAmounts } from "@fapfap/engine";
import { ApiError, type TableView, call, realtimeClient } from "./api.ts";
import { Avatar, type AvatarChoice, AvatarPicker } from "./Avatar.tsx";
import { CardFace, sortHand, cardLabel } from "./cards.tsx";
import { Rules } from "./Rules.tsx";
import { DepositModal } from "./Transactions.tsx";
import { isMuted, playCard, playDeal, playKorat, playTimeWarning, playVictory, playDefeat, setMusic, setMuted } from "./sound.ts";

const fmt = (n: number) => n.toLocaleString("fr-FR");
/** Durée de l'animation Korat avant l'alerte de victoire ou défaite. */
const KORAT_MS = 2000;
/** Distribution animée : les cartes arrivent une à une de dos, puis la main se retourne à 4 s du son de distribution. */
const DEAL_FLIP_MS = 4000;
/** Durée du retournement de la main. */
const FLIP_MS = 600;

export function Table({
  token,
  view,
  setView,
  onLeave,
}: {
  token: string;
  view: TableView;
  setView: (v: TableView) => void;
  onLeave: () => void;
}) {
  useWakeLock();
  const { table, me, legal } = view;
  const hand = useMemo(() => sortHand(view.hand), [view.hand]);
  // Manche terminée qu'on n'affiche plus (décision LeCerf) : à l'arrivée sur la table (retour, page rechargée)
  // et, pour tous, dès qu'un joueur quitte ou rejoint la table après la fin de la manche. La table repart vide.
  const [clearedRound, setClearedRound] = useState<number | null>(() => (table.round?.result ? table.roundNo : null));
  const seatsKey = table.seats.join(",");
  const lastSeats = useRef(seatsKey);
  useEffect(() => {
    if (lastSeats.current === seatsKey) return;
    lastSeats.current = seatsKey;
    if (table.round?.result) setClearedRound(table.roundNo);
  }, [seatsKey, table.round, table.roundNo]);
  const round = table.round?.result && clearedRound === table.roundNo ? null : table.round;
  const code = table.id;
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "abandon" | "leave">(null);
  const [showRules, setShowRules] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [deposit, setDeposit] = useState(false);
  const [picker, setPicker] = useState(false);
  const [mute, setMute] = useState(isMuted);
  const clockOffset = useRef(0);
  const ticking = useRef(false);
  const live = useRef(false);

  useEffect(() => {
    clockOffset.current = Date.parse(view.serverTime) - Date.now();
  }, [view.serverTime]);

  const refresh = useCallback(async () => {
    try {
      const v = await call<TableView>("view", { token, code });
      setView(v);
      setOffline(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) setOffline(true);
    }
  }, [token, code, setView]);

  // Temps réel : chaque changement de la table publique déclenche une relecture de ma vue.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void realtimeClient().then((supabase) => {
      if (cancelled) return;
      const channel = supabase
        .channel(`table-${code}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "table_public", filter: `id=eq.${code}` }, () => {
          void refresh();
        })
        .subscribe((status) => {
          live.current = status === "SUBSCRIBED";
        });
      stop = () => void supabase.removeChannel(channel);
    });
    // Filet de sécurité : relecture espacée quand le temps réel fonctionne, rapprochée sinon ; rien si l'onglet est caché.
    let last = Date.now();
    const poll = setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - last < (live.current ? 15000 : 4000)) return;
      last = Date.now();
      void refresh();
    }, 2000);
    const onVisible = () => {
      if (!document.hidden) {
        last = Date.now();
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      cancelled = true;
      live.current = false;
      stop?.();
    };
  }, [code, refresh]);

  // L'horloge ne tourne que pendant une manche ou pendant les 30 s du statut prêt (elle sert au compte à rebours).
  const readyWindow = (!round || !!round.result) && !!table.readyDeadline && !table.readyExpired;
  const clockOn = (!!round && !round.result) || readyWindow;
  useEffect(() => {
    if (!clockOn) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [clockOn]);

  const act = useCallback(
    async (action: string, params: Record<string, unknown> = {}) => {
      setError(null);
      try {
        const v = await call<TableView>(action, { token, code, ...params });
        setView(v);
        setOffline(false);
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) setOffline(true);
        setError(e instanceof Error ? e.message : String(e));
        void refresh();
      }
    },
    [token, code, setView, refresh],
  );

  const active = !!round && !round.result;
  const deadline = table.deadline ? Date.parse(table.deadline) : null;
  const remaining = active && deadline ? Math.max(0, Math.ceil((deadline - (now + clockOffset.current)) / 1000)) : null;

  // Délai dépassé : n'importe quel joueur demande au serveur d'appliquer l'abandon.
  useEffect(() => {
    if (!active || !deadline || ticking.current) return;
    if (now + clockOffset.current > deadline + 2500) {
      ticking.current = true;
      void call<TableView>("tick", { token, code })
        .then(setView)
        .catch(() => undefined)
        .finally(() => {
          ticking.current = false;
        });
    }
  }, [now, active, deadline, token, code, setView]);

  // Statut prêt : 30 s après le premier « prêt », n'importe quel joueur demande au serveur de faire passer les autres.
  const readyDeadline = readyWindow ? Date.parse(table.readyDeadline!) : null;
  const readyLeft = readyDeadline ? Math.max(0, Math.ceil((readyDeadline - (now + clockOffset.current)) / 1000)) : null;
  useEffect(() => {
    if (!readyDeadline || ticking.current) return;
    if (now + clockOffset.current > readyDeadline + 2500) {
      ticking.current = true;
      void call<TableView>("tick", { token, code })
        .then(setView)
        .catch(() => undefined)
        .finally(() => {
          ticking.current = false;
        });
    }
  }, [now, readyDeadline, token, code, setView]);
  const readyIds = table.ready ?? [];
  const isReady = (id: string) => readyIds.includes(id);
  /** Le joueur passe : la manche en cours se joue sans lui, ou les 30 s sont écoulées sans qu'il soit prêt. */
  const isPassing = (id: string) =>
    active ? (table.sitOut ?? []).includes(id) : readyIds.length > 0 && !isReady(id) && (!!table.readyExpired || readyLeft === 0);
  const passCount = (id: string) => table.passes?.[id] ?? 0;

  const myTurn = active && round!.turn === me.id;
  const inRound = !!round && round.players.some((p) => p.id === me.id);
  const iAbandoned = !!round?.players.find((p) => p.id === me.id)?.abandoned;
  const stillPlaying = active && inRound && !iAbandoned;
  const abandonOpen = stillPlaying && round!.abandonOpen !== false;
  const trick = round ? round.tricks[round.tricks.length - 1]! : null;
  const isLegal = (c: Card) => legal.some((l) => sameCard(l, c));
  const name = (id: string) => table.names[id] ?? "?";
  const enoughToStart = table.seats.filter((id) => (table.balances[id] ?? 0) >= requiredBalance(table.stake)).length >= 2;
  // Distribution animée, synchronisée avec le son de distribution (lancés ensemble au début de chaque manche).
  const [dealStart, setDealStart] = useState<number | null>(null);
  const [dealNow, setDealNow] = useState(0);
  // Dernière manche dont la distribution a été lancée. Si la vue reçue est déjà une nouvelle manche (rendu en cours,
  // avant l'effet qui lance la distribution), on est en distribution dès ce rendu : sinon une victoire spéciale
  // dès la donne déclencherait les sons et l'alerte de fin de manche avant l'animation.
  const [dealtRound, setDealtRound] = useState(table.roundNo);
  const pendingDeal = table.roundNo !== dealtRound;
  useEffect(() => {
    if (dealStart === null) return;
    setDealNow(dealStart);
    const t = setInterval(() => {
      const t2 = Date.now();
      if (t2 - dealStart >= DEAL_FLIP_MS + FLIP_MS) setDealStart(null);
      else setDealNow(t2);
    }, 50);
    return () => clearInterval(t);
  }, [dealStart]);
  const dealElapsed = pendingDeal ? 0 : dealStart === null ? Infinity : dealNow - dealStart;
  const dealing = dealElapsed < DEAL_FLIP_MS;
  const flipping = !dealing && dealElapsed < DEAL_FLIP_MS + FLIP_MS;
  /**
   * Cartes déjà reçues par un joueur pendant la distribution, comme la vraie donne (décision LeCerf) :
   * 3 cartes au premier joueur, puis 3 au suivant… jusqu'au dernier, puis 2 cartes chacun dans le même ordre.
   */
  const dealtTo = (id: string): number => {
    const ids = round?.players.map((p) => p.id) ?? [];
    const idx = ids.indexOf(id);
    if (idx < 0) return 0;
    const n = ids.length;
    const total = n * 5;
    const dealt = Math.min(total, Math.floor(Math.max(0, dealElapsed) / (DEAL_FLIP_MS / total)) + 1);
    // Cartes données avant la passe de 2 : 3 par joueur déjà servi, plus la part en cours.
    const first = Math.min(3, Math.max(0, Math.min(dealt, 3 * n) - 3 * idx));
    const second = Math.min(2, Math.max(0, dealt - 3 * n - 2 * idx));
    return first + second;
  };

  // Fin de manche : animation Korat (2 s) s'il y a lieu, puis alerte de victoire ou défaite. Un joueur assis hors manche voit le tableau des comptes.
  const [phase, setPhase] = useState<"korat" | "alert" | "detail" | "hidden">("alert");
  const resultKey = round?.result ? `${table.roundNo}` : "";
  const isKorat = round?.result?.payout === "korat";
  useEffect(() => {
    if (!resultKey || dealing) return; // victoire spéciale dès la donne : on attend la fin de la distribution
    if (!isKorat) return setPhase("alert");
    setPhase("korat");
    playKorat();
    const t = setTimeout(() => setPhase("alert"), KORAT_MS);
    return () => clearTimeout(t);
  }, [resultKey, isKorat, dealing]);

  // Sons : distribution au début de chaque manche, claquement à chaque carte jouée.
  const playCount = round ? round.tricks.reduce((n, t) => n + t.plays.length, 0) : 0;
  const lastSeen = useRef<{ roundNo: number; plays: number } | null>(null);
  useEffect(() => {
    const prev = lastSeen.current;
    lastSeen.current = { roundNo: table.roundNo, plays: playCount };
    if (table.roundNo !== dealtRound) setDealtRound(table.roundNo);
    if (!prev || !round) return; // rien à l'ouverture de la table
    if (table.roundNo !== prev.roundNo) {
      playDeal(round.players.length * 5);
      setDealStart(Date.now());
    } else if (playCount > prev.plays) playCard();
  }, [table.roundNo, playCount, round, dealtRound]);

  // Musique de fond en boucle tant qu'on est à la table, y compris entre les manches ; arrêtée en quittant la table.
  useEffect(() => {
    setMusic(true);
    return () => setMusic(false);
  }, []);

  // Plus que 30 s pour jouer : bip et vibreur, une fois par tour, chez le joueur qui doit jouer.
  const warnKey = myTurn ? (table.deadline ?? "") : "";
  const warned = useRef("");
  useEffect(() => {
    if (!warnKey || remaining === null || warned.current === warnKey) return;
    if (remaining <= 30 && remaining > 0) {
      warned.current = warnKey;
      playTimeWarning();
    }
  }, [warnKey, remaining]);

  // Son de victoire chez le gagnant, de défaite chez les perdants, une fois par manche, quand l'alerte apparaît.
  // Pas en cas de Korat : la fanfare Korat (environ 4 s) joue encore quand l'alerte apparaît.
  const iWon = !!round?.result && round.result.winner === me.id;
  const cheered = useRef(resultKey); // rien si la manche était déjà finie à l'ouverture de la table
  useEffect(() => {
    if (phase !== "alert" || dealing || !inRound || !resultKey || cheered.current === resultKey) return;
    cheered.current = resultKey;
    if (isKorat) return;
    if (iWon) playVictory();
    else playDefeat();
  }, [phase, dealing, iWon, inRound, resultKey, isKorat]);

  // Places autour de la table : moi en bas, puis les autres dans l'ordre de jeu, sens inverse des aiguilles d'une montre (droite, haut, gauche).
  // Un joueur qui a quitté la table n'y apparaît plus. Pendant la manche en cours, sa place reste vide
  // mais ses cartes déjà posées restent visibles (elles comptent pour l'enseigne demandée).
  const sides = useMemo(
    () => seatLayout(table.seats, round && !round.result ? round.players.map((p) => p.id) : [], me.id, table.capacity),
    [table.seats, round, me.id, table.capacity],
  );
  const playsBy = useMemo(() => {
    const m: Record<string, Array<{ card: Card; trick: number; won: boolean }>> = {};
    for (const t of round?.tricks ?? []) {
      for (const pl of t.plays) (m[pl.player] ??= []).push({ card: pl.card, trick: t.number, won: t.winner === pl.player });
    }
    return m;
  }, [round]);

  async function share() {
    const url = `${location.origin}/?t=${code}`;
    const text = table.isPrivate ? `Rejoins ma table privée FapFap (code ${code}). Demande-moi le mot de passe.` : `Rejoins ma table FapFap (code ${code})`;
    try {
      if (navigator.share) await navigator.share({ title: "FapFap", text, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* partage annulé */
    }
  }

  const ended = !!round?.result;
  const selectedCard = selected ? hand.find((c) => cardId(c) === selected) : undefined;
  const canPlaySelected = myTurn && !!selectedCard && isLegal(selectedCard);
  const seated = table.seats.includes(me.id);
  const iReady = isReady(me.id);
  const myBalanceOk = (table.balances[me.id] ?? 0) >= requiredBalance(table.stake);
  const canStart = (!round || ended) && enoughToStart && seated && !iReady && myBalanceOk;
  function jouer() {
    if (canPlaySelected) {
      setSelected(null);
      void act("play", { card: selected });
    } else if (canStart) void act("ready");
  }
  // Sommes de la manche en cours : pot (1 × la mise par joueur) et caisse Korat du joueur (1 × la mise).
  const amounts = tableAmounts(table.stake, active ? round!.players.length : 0);
  // Partie gratuite : ni mise, ni caisse Korat, ni pot.
  const free = isFreeStake(table.stake);
  const myBalance = table.balances[me.id] ?? me.balance;
  const available = active && inRound ? Math.max(0, myBalance - amounts.lockedPerPlayer) : myBalance;

  async function saveAvatar(choice: AvatarChoice) {
    await call("avatar", { token, ...choice });
    await refresh();
  }

  return (
    <main className="game">
      <div className="hud hud-center">
        <dl className="hud-info">
          {free ? (
            <div>
              <dt>Partie</dt>
              <dd>Gratuite</dd>
            </div>
          ) : (
            <>
              <div>
                <dt>Caisse Korat</dt>
                <dd>{fmt(amounts.koratFund)}</dd>
              </div>
              <div>
                <dt>Mise</dt>
                <dd>{fmt(table.stake)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Solde</dt>
            <dd>{fmt(available)}</dd>
          </div>
        </dl>
      </div>

      {offline && <div className="banner warn">Connexion interrompue, reconnexion en cours…</div>}

      <div className="arena">
        <div className="table-wrap">
        {/* 4 fauteuils en cuir, un par côté, sous le rebord de la table */}
        {(["top", "right", "bottom", "left"] as const).map((s) => (
          <span key={s} className={`chair chair-${s}`} aria-hidden="true" />
        ))}
        <div className="board">
          <div className="rail rail-l" />
          <div className="rail rail-r" />
          <div className="felt">
            <span className="chevrons chevrons-near" />
            <span className="chevrons chevrons-far" />
          </div>
          <div className="felt-line" aria-hidden="true">
            {(["near", "far"] as const).map((end) => (
              <svg key={end} className={`felt-cap cap-${end}`} viewBox="0 0 100 100">
                <path id={`cap-arc-${end}`} d="M 26 50 A 24 24 0 0 0 74 50" fill="none" />
                <text><textPath href={`#cap-arc-${end}`} startOffset="50%" textAnchor="middle">FAP FAP</textPath></text>
              </svg>
            ))}
          </div>
          {ended && !dealing && phase === "korat" && (
            <div className="korat-boom" role="status" aria-label="Korat">
              <span className="kb-flash" />
              <span className="kb-rays" />
              <span className="kb-ring" />
              <span className="kb-ring kb-ring2" />
              {Array.from({ length: 14 }, (_, i) => (
                <span key={i} className="kb-spark" style={{ "--a": `${i * 25.7}deg`, "--d": `${(i % 4) * 0.06}s` } as CSSProperties} />
              ))}
              <span className="kb-word">KORAT</span>
            </div>
          )}

          <div className="center-info">
            {!round && (
              <>
                <p>{table.seats.length < 2
                    ? `Partagez le code ${code}${table.isPrivate ? " et le mot de passe" : ""} pour inviter vos amis.`
                    : readyIds.length === 0
                      ? "Tout le monde est prêt ? Appuyez sur Jouer."
                      : `Prêts : ${readyIds.length}/${table.seats.length}${readyLeft !== null ? ` · ${readyLeft} s` : ""}`}</p>
                {table.seats.length < table.capacity && (
                  <button type="button" className="btn small" onClick={share}>
                    {copied ? "Lien copié" : "Inviter"}
                  </button>
                )}
              </>
            )}
            {active && trick && (
              <>
                <div className="pot">
                  <span className="pot-round">Manche n°{table.roundNo}</span>
                  <span className="pot-label">{free ? "Partie" : "Pot"}</span>
                  <span className="pot-value">
                    {free ? "Gratuite" : fmt(amounts.pot)}
                  </span>
                </div>
              </>
            )}
            {ended && phase === "hidden" && (
              <button type="button" className="btn small primary" onClick={() => setPhase(inRound ? "alert" : "detail")}>
                Voir le résultat
              </button>
            )}
          </div>

          {sides.map(({ side, id: who }) => {
            // Joueur parti en cours de manche : place libre, seules ses cartes posées restent.
            const gone = !!who && !table.seats.includes(who);
            const id = gone ? null : who;
            const rp = id ? round?.players.find((p) => p.id === id) : undefined;
            const isTurn = !!id && active && round!.turn === id;
            const plays = who ? playsBy[who] ?? [] : [];
            return (
              <div key={side} className={`seat seat-${side} ${rp?.abandoned || (id && !rp && isPassing(id)) ? "out" : ""}`}>
                <div className={`badge ${isTurn ? "turn" : ""} ${id ? "" : "empty"}`}>
                  {id ? <Avatar id={id} name={name(id)} avatar={table.avatars?.[id] ?? (id === me.id ? me.avatar : null)} /> : <div className="avatar">?</div>}
                  <div className="pill">
                    <span className="pname">{id ? name(id) : "Place libre"}</span>
                    {rp?.abandoned && <span className="ptag">Abandon</span>}
                    {id && !rp && isPassing(id) && <span className="ptag">Passe{passCount(id) > 0 ? ` ${passCount(id)}/3` : ""}</span>}
                    {id && !rp && active && !isPassing(id) && <span className="ptag">Prochaine manche</span>}
                    {id && !active && isReady(id) && <span className="ptag ready">Prêt</span>}
                    {isTurn && remaining !== null && !dealing && <span className={`ptimer ${remaining <= 10 ? "hurry" : ""}`}>{remaining} s</span>}
                  </div>
                </div>
                {side !== "bottom" && rp && !rp.abandoned && (!ended || dealing) && (
                  <div className="backs">
                    {Array.from({ length: dealing ? Math.min(5, dealtTo(rp.id)) : rp.cardsLeft }, (_, i) => (
                      <span key={i} className={`cardback ${dealing ? "deal-in" : ""}`} />
                    ))}
                  </div>
                )}
                <div className="played-cards">
                  {plays.map((pl) => (
                    <CardFace
                      key={cardId(pl.card)}
                      card={pl.card}
                      size="sm"
                      state={trick && pl.trick === trick.number && !ended ? "current" : pl.won ? "won" : "old"}
                    />
                  ))}
                </div>
                {side === "bottom" && (
                  <div className="my-hand">
                    {dealing &&
                      hand.slice(0, dealtTo(me.id)).map((c, i) => {
                        const off = i - (hand.length - 1) / 2;
                        return (
                          <div key={cardId(c)} className="fan" style={{ transform: `rotate(${off * 7}deg) translateY(calc(${Math.abs(off) * 1.2} * var(--u)))` }}>
                            <span className="cardback card-back-lg deal-in" />
                          </div>
                        );
                      })}
                    {!dealing && hand.map((c, i) => {
                      const cid = cardId(c);
                      const legalCard = myTurn && isLegal(c);
                      const state = !myTurn ? undefined : selected === cid ? "selected" : legalCard ? "legal" : "illegal";
                      const off = i - (hand.length - 1) / 2;
                      return (
                        <div key={cid} className={`fan ${flipping ? "flip-in" : ""}`} style={{ transform: `rotate(${off * 7}deg) translateY(calc(${Math.abs(off) * 1.2} * var(--u)))` }}>
                          <CardFace
                            card={c}
                            size="lg"
                            state={state}
                            onClick={
                              legalCard
                                ? () => {
                                    if (selected === cid) {
                                      setSelected(null);
                                      void act("play", { card: cid });
                                    } else setSelected(cid);
                                  }
                                : undefined
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        </div>
      </div>

      <div className="msg-line">
        {error ? (
          <span className="error">{error}</span>
        ) : dealing ? (
          <span>Distribution des cartes…</span>
        ) : myTurn ? (
          <span className="your-turn">
            À vous de jouer {remaining !== null && <b className={remaining <= 10 ? "hurry" : ""}>{remaining} s</b>}
            {!canPlaySelected && <span className="muted"> · choisissez une carte</span>}
          </span>
        ) : iAbandoned && active ? (
          <span>Vous avez abandonné cette manche.</span>
        ) : active && !inRound && isPassing(me.id) ? (
          <span>Vous passez cette manche ({passCount(me.id)}/3). Appuyez sur Jouer à la fin de la manche pour revenir.</span>
        ) : active && !inRound ? (
          <span>Vous jouerez à la prochaine manche.</span>
        ) : !active && !seated && !inRound ? (
          <span>Vous n'êtes plus assis à cette table (3 manches passées de suite).</span>
        ) : !active && iReady ? (
          <span>Vous êtes prêt. En attente des autres joueurs{readyLeft !== null ? ` (${readyLeft} s)` : ""}…</span>
        ) : !active && isPassing(me.id) ? (
          <span>Vous passez. Appuyez sur Jouer pour la prochaine manche (au bout de 3 manches passées, vous quittez la table).</span>
        ) : !active && readyLeft !== null && seated ? (
          <span>Appuyez sur Jouer : {readyLeft} s avant de passer la manche.</span>
        ) : null}
      </div>

      <nav className="actions">
        <button type="button" className="act act-green" disabled={!canPlaySelected && !canStart} onClick={jouer}>
          <span className="ico play" /> Jouer
        </button>
        <button type="button" className="act act-red" disabled={!abandonOpen} onClick={() => setConfirm("abandon")}>
          <span className="ico">✕</span> Abandonner
        </button>
        <button type="button" className="act act-navy" onClick={() => setMenu(true)}>
          <span className="ico">⚙</span> Options
        </button>
      </nav>

      {menu && (
        <div className="modal" role="dialog" aria-modal="true" onClick={() => setMenu(false)}>
          <div className="modal-box menu" onClick={(e) => e.stopPropagation()}>
            <h2>Options</h2>
            <p className="muted small">
              Table {code} · {table.seats.length}/{table.capacity} joueurs · Votre solde : {fmt(table.balances[me.id] ?? me.balance)} crédits
            </p>
            <button type="button" className="btn" onClick={share}>
              {copied ? "Lien copié" : "Inviter des amis"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMenu(false);
                setPicker(true);
              }}
            >
              Changer d'avatar
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMuted(!mute);
                setMute(!mute);
              }}
            >
              {mute ? "Activer le son" : "Couper le son"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMenu(false);
                setShowRules(true);
              }}
            >
              Règles du jeu
            </button>
            {seated && !myBalanceOk && (
              <div className="menu-low">
                <p>
                  <b>Solde insuffisant</b> : il faut au moins {fmt(requiredBalance(table.stake))} crédits (2 × la mise) pour jouer à cette table.
                </p>
                {(table.balances[me.id] ?? me.balance) < STARTING_CREDITS && STARTING_CREDITS >= requiredBalance(table.stake) ? (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={reloading}
                    onClick={async () => {
                      setReloading(true);
                      setError(null);
                      try {
                        await call("reload", { token });
                        await refresh();
                        setMenu(false);
                      } catch (e) {
                        setError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setReloading(false);
                      }
                    }}
                  >
                    {reloading ? "Recharge…" : `Recharger le compte (${fmt(STARTING_CREDITS)})`}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setMenu(false);
                    setDeposit(true);
                  }}
                >
                  Faire un dépôt
                </button>
              </div>
            )}
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setMenu(false);
                setConfirm("leave");
              }}
            >
              Quitter la table
            </button>
            <button type="button" className="btn ghost" onClick={() => setMenu(false)}>
              Fermer
            </button>
          </div>
        </div>
      )}

      {round?.result && !dealing && phase === "alert" && inRound && (
        <div className="modal" role="dialog" aria-modal="true">
          <Outcome
            view={view}
            name={name}
            won={round.result.winner === me.id}
            gross={round.result.settlement.gain}
            onHide={() => setPhase("hidden")}
            onNext={() => act("ready")}
            canNext={canStart}
            waiting={iReady ? readyLeft : undefined}
            lowBalance={seated && !myBalanceOk ? { balance: table.balances[me.id] ?? 0, needed: requiredBalance(table.stake) } : null}
            onReload={async () => {
              await call("reload", { token });
              await refresh();
            }}
            onDeposit={() => setDeposit(true)}
          />
        </div>
      )}
      {deposit && (
        <DepositModal
          token={token}
          onClose={() => {
            setDeposit(false);
            void refresh();
          }}
        />
      )}
      {round?.result && !dealing && (phase === "detail" || (phase === "alert" && !inRound)) && (
        <div className="modal" role="dialog" aria-modal="true">
          <Result view={view} name={name} onNext={() => act("ready")} canNext={canStart} waiting={iReady ? readyLeft : undefined} onHide={() => setPhase("hidden")} />
        </div>
      )}

      {confirm && (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="modal-box">
            {confirm === "abandon" ? (
              <>
                <h2>Abandonner la manche ?</h2>
                <p>{free ? "Partie gratuite : vous ne paierez rien, mais vous ne pourrez plus jouer cette manche." : `Vous paierez ${fmt(table.stake)} crédits au vainqueur et ne pourrez plus jouer cette manche.`}</p>
              </>
            ) : stillPlaying && !abandonOpen ? (
              <>
                <h2>Impossible de quitter maintenant</h2>
                <p>À partir du 3e pli, on ne peut plus abandonner : terminez la manche (sans jouer, vous abandonnez au bout de 60 s).</p>
              </>
            ) : (
              <>
                <h2>Quitter la table ?</h2>
                <p>{stillPlaying ? free ? "Une manche est en cours : vous l'abandonnerez (partie gratuite, rien à payer)." : `Une manche est en cours : vous abandonnerez et paierez ${fmt(table.stake)} crédits.` : "Vous pourrez revenir avec le code de la table."}</p>
              </>
            )}
            <div className="row">
              <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
                {confirm === "leave" && stillPlaying && !abandonOpen ? "Compris" : "Annuler"}
              </button>
              {!(confirm === "leave" && stillPlaying && !abandonOpen) && (
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    const what = confirm;
                    setConfirm(null);
                    if (what === "abandon") void act("abandon");
                    else onLeave();
                  }}
                >
                  {confirm === "abandon" ? "Abandonner" : "Quitter"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {picker && <AvatarPicker me={{ ...me, avatar: table.avatars?.[me.id] ?? me.avatar }} onSave={saveAvatar} onClose={() => setPicker(false)} />}
      {showRules && <Rules onClose={() => setShowRules(false)} />}
    </main>
  );
}

type Side = "bottom" | "left" | "top" | "right";
const LAYOUTS: Record<number, Side[]> = { 2: ["bottom", "top"], 3: ["bottom", "right", "left"], 4: ["bottom", "right", "top", "left"] };

/** Associe chaque côté de la table à un joueur (ordre de jeu anti-horaire à partir de moi, en bas). */
function seatLayout(seats: string[], roundPlayers: string[], me: string, capacity: number): Array<{ side: Side; id: string | null }> {
  const all = [...seats, ...roundPlayers.filter((p) => !seats.includes(p))];
  const order = rotateFrom(all, me);
  const n = Math.min(4, Math.max(2, capacity, order.length));
  return LAYOUTS[n]!.map((side, i) => ({ side, id: order[i] ?? null }));
}

function rotateFrom(list: string[], start: string): string[] {
  const i = list.indexOf(start);
  return i < 0 ? list : [...list.slice(i), ...list.slice(0, i)];
}

/** Alerte de fin de manche : victoire (avec le gain brut) ou défaite. */
function Outcome({
  view,
  name,
  won,
  gross,
  onHide,
  onNext,
  canNext,
  waiting,
  lowBalance,
  onReload,
  onDeposit,
}: {
  view: TableView;
  name: (id: string) => string;
  won: boolean;
  /** Solde sous 2 × la mise après la manche : on ne peut pas jouer la suivante. */
  lowBalance: { balance: number; needed: number } | null;
  /** Recharge gratuite du prototype (jusqu'au crédit de départ, STARTING_CREDITS). */
  onReload: () => Promise<void>;
  /** Dépôt sans quitter la table. */
  onDeposit: () => void;
  gross: number;
  onHide: () => void;
  onNext: () => void;
  canNext: boolean;
  /** Défini quand le joueur est prêt : secondes restantes avant le départ sans les autres (null si écoulées). */
  waiting?: number | null;
}) {
  const res = view.table.round!.result!;
  const special = res.special ? SPECIAL_RULES.find((r) => r.kind === res.special!.special.kind) : null;
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  // La recharge remonte le solde au crédit de départ : utile seulement en dessous, et s'il suffit pour la mise.
  const canReload = !!lowBalance && lowBalance.balance < STARTING_CREDITS && STARTING_CREDITS >= lowBalance.needed;
  return (
    <div className={`outcome ${won ? "win" : "lost"}`}>
      <p className="outcome-round">Manche n°{view.table.roundNo}</p>
      <h2 className="outcome-title">{won ? "TU AS WIN LE GUIO" : "TU AS LOST LE GUIO"}</h2>
      {won && !isFreeStake(view.table.stake) && (
        <p className="outcome-gain">
          <b>+ {fmt(gross)}</b>
          <span>Pot brut avant commission</span>
        </p>
      )}
      {isFreeStake(view.table.stake) && (
        <p className="outcome-gain">
          <span>Partie gratuite : aucun crédit gagné ni perdu</span>
        </p>
      )}
      {res.reason === "special" && (
        <>
          <p className="outcome-special">Victoire spéciale : {special?.label ?? ""}</p>
          <AllHands view={view} name={name} />
        </>
      )}
      {lowBalance && (
        <div className="outcome-low" role="alert">
          <b>Solde insuffisant</b>
          <span>
            Ton solde ({fmt(lowBalance.balance)}) est inférieur à 2 × la mise ({fmt(lowBalance.needed)}) : tu ne peux pas jouer la manche suivante.
          </span>
          {canReload ? (
            <button
              type="button"
              className="btn primary"
              disabled={reloading}
              onClick={async () => {
                setReloading(true);
                setReloadError(null);
                try {
                  await onReload();
                } catch (e) {
                  setReloadError(e instanceof Error ? e.message : String(e));
                } finally {
                  setReloading(false);
                }
              }}
            >
              {reloading ? "Recharge…" : `Recharger mon compte (${fmt(STARTING_CREDITS)})`}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onDeposit}>
            Faire un dépôt
          </button>
          {reloadError && <span className="outcome-low-err">{reloadError}</span>}
        </div>
      )}
      <div className="outcome-actions">
        <button type="button" className="btn ghost" onClick={onHide}>
          Voir la table
        </button>
        <button type="button" className="btn primary" disabled={!canNext} onClick={onNext}>
          {waiting !== undefined ? "Prêt ✓" : "Manche suivante"}
        </button>
      </div>
      {waiting !== undefined && <p className="outcome-wait">En attente des autres joueurs{waiting !== null ? ` · ${waiting} s` : ""}</p>}
    </div>
  );
}

/** Mains distribuées de tous les joueurs (montrées quand la manche se gagne par une main spéciale). */
function AllHands({ view, name }: { view: TableView; name: (id: string) => string }) {
  const res = view.table.round!.result!;
  return (
    <div className="all-hands">
      {view.table.round!.players.map((p) => (
        <div key={p.id} className={`all-hand ${p.id === res.winner ? "win" : ""}`}>
          <div>
            {name(p.id)} {p.id === res.winner && <span className="tag gold">Gagnant</span>}
          </div>
          <div className="row tight">
            {sortHand(p.dealtHand ?? []).map((c) => (
              <CardFace key={cardId(c)} card={c} size="sm" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Result({
  view,
  name,
  onNext,
  canNext,
  waiting,
  onHide,
}: {
  view: TableView;
  name: (id: string) => string;
  onNext: () => void;
  canNext: boolean;
  waiting?: number | null;
  onHide: () => void;
}) {
  const { table } = view;
  const res = table.round!.result!;
  const s = res.settlement;
  const special = res.special ? SPECIAL_RULES.find((r) => r.kind === res.special!.special.kind) : null;
  const how =
    res.reason === "special"
      ? `Victoire spéciale : ${special?.label ?? ""}`
      : res.reason === "last_standing"
        ? "Tous les autres joueurs ont abandonné"
        : `Gagne le 5e pli avec le ${cardLabel(res.winningCard!)}`;
  return (
    <div className="result">
      <button type="button" className="btn small ghost result-hide" onClick={onHide}>
        Voir la table
      </button>
      <h2>
        {res.winner === view.me.id ? "Vous gagnez la manche !" : `${table.names[res.winner]} gagne la manche`}
      </h2>
      <p>
        {how}
        {res.payout === "korat" && <b className="korat"> · Korat</b>}
      </p>
      {res.reason === "special" && <AllHands view={view} name={name} />}
      {isFreeStake(table.stake) ? (
        <p className="muted small">
          Partie gratuite : aucun crédit gagné ni perdu.
          {table.nextFirstPlayer && ` Prochaine manche : ${name(table.nextFirstPlayer)} commence.`}
        </p>
      ) : (
      <>
      <table className="payments">
        <thead>
          <tr>
            <th>Joueur</th>
            <th>Résultat</th>
            <th>Nouveau solde</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(s.net).map(([id, net]) => (
            <tr key={id}>
              <td>
                {name(id)}
                {table.round!.players.find((p) => p.id === id)?.abandoned ? " (abandon)" : ""}
              </td>
              <td className={net >= 0 ? "pos" : "neg"}>
                {net >= 0 ? "+" : ""}
                {fmt(net)}
              </td>
              <td>{fmt(table.balances[id] ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Gain {fmt(s.gain)} − contribution du croupier 10 % ({fmt(s.commission)}).
        {table.nextFirstPlayer && ` Prochaine manche : ${name(table.nextFirstPlayer)} commence.`}
      </p>
      </>
      )}
      <button type="button" className="btn primary" disabled={!canNext} onClick={onNext}>
        {waiting !== undefined ? "Prêt ✓" : "Manche suivante"}
      </button>
      {waiting !== undefined ? (
        <p className="muted small">En attente des autres joueurs{waiting !== null ? ` · ${waiting} s` : ""}</p>
      ) : (
        !canNext && <p className="muted small">{isFreeStake(table.stake) ? "Il faut au moins 2 joueurs." : "Il faut au moins 2 joueurs avec 2 × la mise."}</p>
      )}
    </div>
  );
}
