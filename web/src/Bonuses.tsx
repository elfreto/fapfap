import { useState } from "react";
import {
  ACTIVITY_BONUSES,
  BONUS_CAP,
  BONUS_DAYS,
  BONUS_WAGER,
  BONUS_MIN_DEPOSIT,
  BONUS_STATUS_LABELS,
  type BonusInfo,
  DAILY_BONUS_PERCENT,
  UNIT,
  WIN_STATUSES,
  bonusKindLabel,
  bonusKindReason,
  bonusTarget,
  bonusWarning,
  isDailyBonus,
  timeLeftLabel,
  winStatus,
} from "@fapfap/engine";
import { type BonusMove, type BonusesData, type Me, call } from "./api.ts";

const fmt = (n: number) => n.toLocaleString("fr-FR");
const amt = (n: number) => `${fmt(n)} ${UNIT}`;
const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

const MOVE_LABELS: Record<BonusMove["reason"], string> = {
  credit: "Bonus accepté",
  manche: "Manche comptée",
  conversion: "Bonus débloqué (argent réel)",
  expiration: "Bonus expiré",
  annulation: "Bonus annulé (retrait)",
};

/** Le joueur n'a encore jamais eu de bonus de premier dépôt. */
export function firstDepositOpen(data: BonusesData | null | undefined): boolean {
  return !!data && !data.bonuses.some((b) => b.kind === "premier_depot");
}

/** Statut de victoire (Bronze → Platinum) et progression vers le suivant. */
export function WinStatusLine({ wins }: { wins: number }) {
  const { current, next } = winStatus(wins);
  return (
    <div className="win-status">
      <span className={`win-badge ${current?.id ?? "aucun"}`}>{current ? current.label : "Sans statut"}</span>
      <span className="muted small">
        {fmt(wins)} victoire{wins > 1 ? "s" : ""}
        {next ? ` · ${next.label} à ${fmt(next.wins)} (+${amt(next.wins)} de bonus)` : " · statut maximum"}
      </span>
    </div>
  );
}

/**
 * Bonus du joueur : bonus à accepter ou refuser, bonus bloqués (jauge des manches, temps restant),
 * bonus passés, paliers à venir et mouvements du solde bonus.
 */
export function BonusSection({
  token,
  me,
  data,
  moves = [],
  onChange,
}: {
  token: string;
  me: Me;
  data: BonusesData | null | undefined;
  moves?: BonusMove[];
  onChange: (me: Me, data: BonusesData) => void;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refusing, setRefusing] = useState<number | null>(null);
  if (!data) return null;
  const offers = data.bonuses.filter((b) => b.status === "propose");
  const actives = data.bonuses.filter((b) => b.status === "actif");
  const past = data.bonuses.filter((b) => b.status !== "propose" && b.status !== "actif");

  async function answer(b: BonusInfo, action: "bonus_accept" | "bonus_refuse") {
    setBusy(b.id);
    setError(null);
    try {
      const r = await call<{ me: Me } & BonusesData>(action, { token, id: b.id });
      onChange(r.me, { bonuses: r.bonuses, realRounds: r.realRounds, paidWins: r.paidWins });
      setRefusing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const nextActivity = ACTIVITY_BONUSES.find((n) => data.realRounds < n);
  const nextWin = WIN_STATUSES.find((s) => data.paidWins < s.wins);

  return (
    <section className="tx-card bonus-card">
      <h2>Bonus</h2>
      {error && <p className="error">{error}</p>}

      {offers.map((b) => (
        <div key={b.id} className="bonus-offer-item">
          <div className="bonus-head">
            <b>{bonusKindLabel(b.kind)}</b>
            <span className="tx-status bonus-propose">{amt(b.initial)}</span>
          </div>
          {isDailyBonus(b.kind) ? (
            <p className="tx-hint">
              {amt(b.initial)} en argent réel : {bonusKindReason(b.kind)}. Si tu l'acceptes, ils arrivent tout de suite sur ton solde : tu peux les
              miser ou les retirer, sans condition.
              {b.expiresAt ? ` Offre valable encore ${timeLeftLabel(b.expiresAt)}.` : ""}
            </p>
          ) : (
          <p className="tx-hint">
            {amt(b.initial)} de bonus {bonusKindReason(b.kind)}. Il reste bloqué (il ne sert pas à miser) et passe en argent réel quand tu
            as misé {amt(bonusTarget(b.initial))} au total ({BONUS_WAGER} × le bonus) dans les {BONUS_DAYS} jours après l'acceptation. Un retrait avant
            l'annule.
          </p>
          )}
          {refusing === b.id ? (
            <div className="bonus-buttons">
              <button type="button" className="btn danger" disabled={busy !== null} onClick={() => void answer(b, "bonus_refuse")}>
                Refuser définitivement
              </button>
              <button type="button" className="btn ghost" onClick={() => setRefusing(null)}>
                Annuler
              </button>
            </div>
          ) : (
            <div className="bonus-buttons">
              <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void answer(b, "bonus_accept")}>
                Accepter
              </button>
              <button type="button" className="btn ghost" disabled={busy !== null} onClick={() => setRefusing(b.id)}>
                Refuser
              </button>
            </div>
          )}
        </div>
      ))}

      {actives.length > 1 && (
        <div className="tx-row">
          <span>Solde bonus total</span>
          <b>{amt(me.bonus_balance ?? 0)}</b>
        </div>
      )}
      {actives.map((b) => (
        <ActiveBonus key={b.id} bonus={b} />
      ))}

      {actives.length === 0 && offers.length === 0 && (
        <p className="tx-hint">
          {firstDepositOpen(data) ? (
            <>
              Ton premier dépôt (dès {amt(BONUS_MIN_DEPOSIT)}) donne droit à un bonus de <b>100 %</b>, jusqu'à <b>{amt(BONUS_CAP)}</b>.{" "}
            </>
          ) : (
            "Aucun bonus bloqué. "
          )}
          Le bonus reste bloqué : il ne sert pas à miser et se débloque quand tu as misé {BONUS_WAGER} × le bonus en {BONUS_DAYS} jours.
        </p>
      )}

      <p className="tx-hint">
        Bonus quotidien : chaque jour à minuit, {DAILY_BONUS_PERCENT} % de tes gains de la veille t'est proposé en argent réel.
      </p>

      <ul className="bonus-next">
        {nextActivity && (
          <li>
            Manches jouées avec de l'argent réel : <b>{fmt(data.realRounds)}</b> / {fmt(nextActivity)} → +{amt(nextActivity)}
          </li>
        )}
        <li>
          <WinStatusLine wins={data.paidWins} />
        </li>
        {!nextWin && <li className="muted small">Tous les statuts de victoire sont atteints.</li>}
      </ul>

      {past.length > 0 && (
        <details className="bonus-moves">
          <summary>Bonus passés</summary>
          <ul className="tx-list">
            {past.map((b) => (
              <li key={b.id}>
                <div className="tx-main">
                  <b>{bonusKindLabel(b.kind)}</b>
                  <span className="tx-ref">
                    {amt(b.initial)}
                    {b.status === "converti" && !isDailyBonus(b.kind) ? ` · ${amt(b.converted ?? 0)} passés en argent réel` : ""}
                    {isDailyBonus(b.kind) ? ` · ${bonusKindReason(b.kind)}` : ""}
                  </span>
                </div>
                <span className={`tx-status bonus-${b.status}`}>
                  {isDailyBonus(b.kind) && b.status === "converti" ? "Versé en argent réel" : BONUS_STATUS_LABELS[b.status]}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {moves.length > 0 && (
        <details className="bonus-moves">
          <summary>Mouvements des bonus</summary>
          <ul className="tx-list">
            {moves.map((m) => (
              <li key={m.id}>
                <div className="tx-main">
                  <b>
                    {MOVE_LABELS[m.reason]}
                    {m.reason === "manche" && m.round_no ? ` n°${m.round_no}` : ""}
                  </b>
                  <span className="tx-date">{dateFmt.format(new Date(m.created_at)).replace(",", "")}</span>
                </div>
                <span className={`tx-amt ${m.amount > 0 ? "up" : m.amount < 0 ? "down" : "zero"}`}>
                  {m.amount > 0 ? "+" : ""}
                  {fmt(m.amount)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="tx-hint">
        <a href="/cgu#bonus" target="_blank" rel="noopener">
          Conditions des bonus
        </a>
      </p>
    </section>
  );
}

function ActiveBonus({ bonus }: { bonus: BonusInfo }) {
  const pct = Math.min(100, Math.floor((bonus.wagered / Math.max(bonus.target, 1)) * 100));
  const warning = bonusWarning(bonus);
  return (
    <div className="bonus-active">
      <div className="bonus-head">
        <b>{bonusKindLabel(bonus.kind)}</b>
        <span className="tx-status bonus-actif">{BONUS_STATUS_LABELS.actif}</span>
      </div>
      <div className="tx-row">
        <span>Solde bonus</span>
        <b>{amt(bonus.balance ?? 0)}</b>
      </div>
      <div className="bonus-gauge" role="progressbar" aria-valuemin={0} aria-valuemax={bonus.target} aria-valuenow={bonus.wagered} aria-label="Mises">
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="tx-row small">
        <span>
          Mises : {fmt(bonus.wagered)} / {amt(bonus.target)}
        </span>
        {bonus.expiresAt && <span>Reste {timeLeftLabel(bonus.expiresAt)}</span>}
      </div>
      {warning && <p className="bonus-warn">{warning}</p>}
      <p className="tx-hint">
        Bonus bloqué de {amt(bonus.initial)} : il ne sert pas à miser. Quand tes mises atteignent {amt(bonus.target)} ({BONUS_WAGER} × le bonus) avant
        l'échéance, les {amt(bonus.initial)} passent en argent réel. Un retrait avant annule les bonus bloqués.
      </p>
    </div>
  );
}
