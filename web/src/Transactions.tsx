import { useCallback, useEffect, useState } from "react";
import {
  DEPOSIT_MAX,
  DEPOSIT_MIN,
  PAYMENT_METHODS,
  type PaymentMethod,
  STATUS_LABELS,
  WITHDRAW_MAX,
  WITHDRAW_MIN,
  checkAmount,
  checkRequest,
  withdrawFee,
  normalizePhone,
  PHONE_FORMAT_HINT,
  methodInfo,
  BONUS_CAP,
  CGU_VERSION,
  UNIT,
  firstDepositBonus,
} from "@fapfap/engine";
import { ApiError, type BonusMove, type BonusesData, type Me, type PaymentAccount, type Transaction, call } from "./api.ts";
import { BonusSection, firstDepositOpen } from "./Bonuses.tsx";

const fmt = (n: number) => n.toLocaleString("fr-FR");
/** Montant avec l'unité Ꞙ. */
const amt = (n: number) => `${fmt(n)}\u00a0${UNIT}`;
const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
type View = "accueil" | "depot" | "retrait";

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Page Transactions : solde, boutons Dépôt et Retrait, demandes récentes (modèle fourni par LeCerf, sans IBAN). */
export function Transactions({ token, me, onMe, onBack }: { token: string; me: Me; onMe: (me: Me) => void; onBack: () => void }) {
  const [view, setView] = useState<View>("accueil");
  const [txs, setTxs] = useState<Transaction[] | null>(null);
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [bonuses, setBonuses] = useState<BonusesData | null>(null);
  const [moves, setMoves] = useState<BonusMove[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ me: Me; transactions: Transaction[]; accounts: PaymentAccount[]; bonusMoves?: BonusMove[] } & Partial<BonusesData>>("transactions", { token });
    setTxs(r.transactions);
    setAccounts(r.accounts);
    setBonuses(r.bonuses ? { bonuses: r.bonuses, realRounds: r.realRounds ?? 0, paidWins: r.paidWins ?? 0 } : null);
    setMoves(r.bonusMoves ?? []);
    onMe(r.me);
  }, [token, onMe]);

  useEffect(() => {
    load().catch((e) => setError(errText(e)));
  }, [load]);

  function done(me: Me, tx: Transaction, message: string) {
    onMe(me);
    setTxs((t) => [tx, ...(t ?? [])]);
    setNotice(message);
    setView("accueil");
    // Un retrait peut avoir annulé le bonus : on relit l'état du bonus.
    load().catch(() => undefined);
  }

  const title = view === "depot" ? "Demande de dépôt" : view === "retrait" ? "Demande de retrait" : "Transactions";
  return (
    <main className="screen tx-screen">
      <header className="tx-head">
        <button
          type="button"
          className="tx-icon"
          aria-label="Retour"
          onClick={() => {
            if (view === "accueil") onBack();
            else setView("accueil");
          }}
        >
          ‹
        </button>
        <h1>{title}</h1>
        {view === "accueil" && (
          <button type="button" className="tx-icon tx-plus" aria-label="Nouveau dépôt" onClick={() => setView("depot")}>
            +
          </button>
        )}
      </header>

      {view === "accueil" && (
        <Accueil
          me={me}
          token={token}
          bonuses={bonuses}
          moves={moves}
          onBonuses={(m, d) => {
            onMe(m);
            setBonuses(d);
            load().catch(() => undefined);
          }}
          txs={txs}
          error={error}
          notice={notice}
          onOpen={(v) => {
            setNotice(null);
            setView(v);
          }}
          onCancel={async (id) => {
            setError(null);
            try {
              const r = await call<{ me: Me }>("cancel_transaction", { token, id });
              onMe(r.me);
              setTxs((t) => (t ?? []).map((x) => (x.id === id ? { ...x, status: "annulee" } : x)));
            } catch (e) {
              setError(errText(e));
            }
          }}
        />
      )}
      {view === "depot" && (
        <Depot
          token={token}
          me={me}
          onMe={onMe}
          bonusAvailable={firstDepositOpen(bonuses)}
          accounts={accounts}
          onDone={(m, tx) => done(m, tx, "Demande de dépôt envoyée. Ton solde sera mis à jour après vérification.")}
        />
      )}
      {view === "retrait" && (
        <Retrait token={token} me={me} bonusActive={!!bonuses?.bonuses.some((b) => b.status === "actif")} onDone={(m, tx) => done(m, tx, "Demande de retrait envoyée. Le montant est réservé jusqu'au traitement.")} />
      )}
    </main>
  );
}

/**
 * Dépôt depuis une table (LeCerf : la recharge doit être possible sans quitter la table).
 * Même parcours que la page Transactions ; le solde est crédité quand l'admin valide la demande.
 */
export function DepositModal({ token, onClose }: { token: string; onClose: () => void }) {
  const [accounts, setAccounts] = useState<PaymentAccount[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [bonusAvailable, setBonusAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Transaction | null>(null);

  useEffect(() => {
    call<{ me: Me; accounts: PaymentAccount[] } & Partial<BonusesData>>("transactions", { token })
      .then((r) => {
        setAccounts(r.accounts);
        setMe(r.me);
        setBonusAvailable(!!r.bonuses && !r.bonuses.some((b) => b.kind === "premier_depot"));
      })
      .catch((e) => setError(errText(e)));
  }, [token]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Faire un dépôt">
      <div className="modal-box dep-modal">
        <div className="dep-modal-head">
          <h2>Recharger le compte</h2>
          <button type="button" className="tx-icon" aria-label="Fermer" onClick={onClose}>
            ✕
          </button>
        </div>
        {sent ? (
          <>
            <p className="tx-done">
              Demande de dépôt de {amt(sent.amount)} envoyée. Ton solde sera mis à jour dès que l'organisateur l'aura validée : tu peux rester à la table.
            </p>
            <button type="button" className="btn primary" onClick={onClose}>
              Retour à la table
            </button>
          </>
        ) : error ? (
          <p className="error">{error}</p>
        ) : !accounts || !me ? (
          <p className="muted small">Chargement…</p>
        ) : (
          <Depot token={token} me={me} onMe={setMe} bonusAvailable={bonusAvailable} accounts={accounts} onDone={(_me, tx) => setSent(tx)} />
        )}
      </div>
    </div>
  );
}

function Accueil({
  me,
  token,
  bonuses,
  moves,
  onBonuses,
  txs,
  error,
  notice,
  onOpen,
  onCancel,
}: {
  me: Me;
  token: string;
  bonuses: BonusesData | null;
  moves: BonusMove[];
  onBonuses: (me: Me, data: BonusesData) => void;
  txs: Transaction[] | null;
  error: string | null;
  notice: string | null;
  onOpen: (v: View) => void;
  onCancel: (id: number) => Promise<void>;
}) {
  const [hidden, setHidden] = useState(false);
  const reserved = (txs ?? []).filter((t) => t.kind === "retrait" && t.status === "en_attente").reduce((s, t) => s + t.amount, 0);
  return (
    <>
      <section className="tx-balance">
        <div className="tx-balance-label">
          Argent réel
          <button type="button" className="tx-eye" aria-label={hidden ? "Afficher le solde" : "Masquer le solde"} onClick={() => setHidden(!hidden)}>
            {hidden ? "◡" : "◉"}
          </button>
        </div>
        <div className="tx-balance-value">
          {hidden ? "••••" : fmt(me.balance)}
          <span className="tx-unit">{UNIT}</span>
        </div>
        <div className="tx-reserved">
          {(me.bonus_balance ?? 0) > 0 && <>Bonus : {hidden ? "••••" : amt(me.bonus_balance ?? 0)}</>}
          {(me.bonus_balance ?? 0) > 0 && reserved > 0 && " · "}
          {reserved > 0 && `${amt(reserved)} réservés`}
          {(me.bonus_balance ?? 0) === 0 && reserved === 0 && "Solde retirable"}
        </div>
        <div className="tx-chips" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </section>

      {notice && <p className="tx-done">{notice}</p>}
      {error && <p className="error">{error}</p>}

      <div className="tx-actions">
        <button type="button" className="tx-action depot" onClick={() => onOpen("depot")}>
          <span className="tx-arrow">↑</span>
          <span>
            <b>Dépôt</b>
            <small>Ajouter des fonds</small>
          </span>
        </button>
        <button type="button" className="tx-action retrait" onClick={() => onOpen("retrait")}>
          <span className="tx-arrow">↓</span>
          <span>
            <b>Retrait</b>
            <small>Retirer des fonds</small>
          </span>
        </button>
      </div>

      <BonusSection token={token} me={me} data={bonuses} moves={moves} onChange={onBonuses} />

      <section className="tx-card tx-recent">
        <h2>Demandes récentes</h2>
        {txs === null ? (
          <p className="muted small">Chargement…</p>
        ) : txs.length === 0 ? (
          <p className="muted small">Aucune demande pour le moment.</p>
        ) : (
          <ul className="tx-list">
            {txs.map((t) => (
              <li key={t.id}>
                <div className="tx-main">
                  <b>
                    {t.kind === "depot" ? "Dépôt" : "Retrait"} · {methodInfo(t.method)?.label}
                  </b>
                  <span className="tx-date">{dateFmt.format(new Date(t.created_at)).replace(",", "")}</span>
                  {t.reference && <span className="tx-ref">{t.reference}</span>}
                  {(t.fee ?? 0) > 0 && <span className="tx-ref">Dont {fmt(t.fee ?? 0)} de frais</span>}
                  {t.status === "refusee" && t.refuse_reason && <span className="tx-reason">Raison du refus : {t.refuse_reason}</span>}
                  {t.status === "en_attente" && (
                    <button type="button" className="tx-cancel" onClick={() => void onCancel(t.id)}>
                      Annuler la demande
                    </button>
                  )}
                </div>
                <span className="tx-amt">{amt(t.amount)}</span>
                <span className={`tx-status ${t.status}`}>{STATUS_LABELS[t.status]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="muted small tx-proto">
        <a href="/cgu" target="_blank" rel="noopener">
          Conditions générales d'utilisation
        </a>
      </p>
    </>
  );
}

function MethodPicker({ value, onChange }: { value: PaymentMethod | null; onChange: (m: PaymentMethod) => void }) {
  return (
    <div className="pm-grid">
      {PAYMENT_METHODS.map((m) => (
        <button key={m.id} type="button" className={`pm ${value === m.id ? "on" : ""}`} aria-pressed={value === m.id} onClick={() => onChange(m.id)}>
          {m.label}
        </button>
      ))}
    </div>
  );
}

function AmountInput({ id, value, onChange, autoFocus }: { id: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <input
      id={id}
      className="tx-amount"
      inputMode="numeric"
      placeholder="Ex. 5000"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, "").slice(0, 7))}
    />
  );
}

function Depot({
  token,
  me,
  onMe,
  bonusAvailable,
  accounts,
  onDone,
}: {
  token: string;
  me: Me;
  onMe: (me: Me) => void;
  /** Le joueur n'a encore jamais eu de bonus : son premier dépôt validé en donnera un. */
  bonusAvailable: boolean;
  accounts: PaymentAccount[];
  onDone: (me: Me, tx: Transaction) => void;
}) {
  const [step, setStep] = useState(1);
  const needCgu = me.cgu_version !== CGU_VERSION;
  const [cguChecked, setCguChecked] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = Number(amount);
  const amountProblem = amount ? checkAmount("depot", value, 0) : null;
  const acc = accounts.find((a) => a.method === method);
  const ussd = acc?.ussd ? acc.ussd.replaceAll("{montant}", String(value)) : "";

  async function acceptCgu() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ me: Me }>("accept_cgu", { token, version: CGU_VERSION });
      onMe(r.me);
      setStep(2);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ me: Me; transaction: Transaction }>("deposit", { token, method, amount: value, reference });
      onDone(r.me, r.transaction);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="tx-card tx-flow">
      <p className="tx-kicker">Ajouter des fonds</p>
      <h2>Demande de dépôt</h2>
      <ol className="tx-steps">
        {["Montant", "Moyen", "Transfert"].map((s, i) => (
          <li key={s} className={step >= i + 1 ? "on" : ""}>
            {i + 1}. {s}
          </li>
        ))}
      </ol>

      {step === 1 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!amount || amountProblem || busy) return;
            if (needCgu) {
              if (cguChecked) void acceptCgu();
            } else setStep(2);
          }}
        >
          <p className="tx-lead">Indique le montant que tu souhaites ajouter à ton solde.</p>
          <label htmlFor="dep-amount">Montant en {UNIT}</label>
          <AmountInput id="dep-amount" value={amount} onChange={setAmount} autoFocus />
          <p className="tx-hint">
            De {amt(DEPOSIT_MIN)} à {amt(DEPOSIT_MAX)}
          </p>
          {amountProblem && <p className="error">{amountProblem}</p>}
          {bonusAvailable && (
            <p className="bonus-preview">
              {amount && !amountProblem && firstDepositBonus(value) > 0 ? (
                <>
                  Premier dépôt : <b>+{amt(firstDepositBonus(value))}</b> de bonus proposé à la validation.
                </>
              ) : (
                <>Premier dépôt : bonus de 100 %, jusqu'à {amt(BONUS_CAP)}.</>
              )}
            </p>
          )}
          {needCgu && (
            <label className="cgu-check">
              <input type="checkbox" checked={cguChecked} onChange={(e) => setCguChecked(e.target.checked)} />
              <span>
                J'ai 18 ans ou plus, j'ai lu et j'accepte les{" "}
                <a href="/cgu" target="_blank" rel="noopener">
                  conditions générales d'utilisation
                </a>
                .
              </span>
            </label>
          )}
          {error && step === 1 && <p className="error">{error}</p>}
          <button className="tx-cta" disabled={busy || !amount || !!amountProblem || (needCgu && !cguChecked)}>
            Continuer
          </button>
        </form>
      )}

      {step === 2 && (
        <>
          <p className="tx-lead">Choisis ton moyen de paiement.</p>
          <MethodPicker
            value={method}
            onChange={(m) => {
              setMethod(m);
              setStep(3);
            }}
          />
          <button type="button" className="tx-back-btn" onClick={() => setStep(1)}>
            ← Retour au montant
          </button>
        </>
      )}

      {step === 3 && method && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!checkRequest("depot", { method, amount: value, reference }, 0) && !busy) void confirm();
          }}
        >
          <div className="tx-transfer">
            {ussd ? (
              <>
                <span>Appuie pour composer le transfert {methodInfo(method)!.label}</span>
                <a href={`tel:${ussd.replaceAll("#", "%23")}`}>{ussd}</a>
              </>
            ) : acc?.account ? (
              <>
                <span>
                  Envoie {fmt(value)} par {methodInfo(method)!.label} à
                </span>
                <b>{acc.account}</b>
              </>
            ) : (
              <span>Les coordonnées {methodInfo(method)!.label} ne sont pas encore renseignées. Contacte l'organisateur.</span>
            )}
            {acc?.note && <small>{acc.note}</small>}
          </div>
          <p className="tx-lead">Après le transfert, saisis sa référence. Ton solde sera mis à jour après vérification.</p>
          <label htmlFor="dep-ref">Référence du transfert</label>
          <input id="dep-ref" placeholder="ID ou nom de l'envoi" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <button className="tx-cta" disabled={busy || !!checkRequest("depot", { method, amount: value, reference }, 0)}>
            Confirmer la demande
          </button>
          <button type="button" className="tx-back-btn" onClick={() => setStep(2)}>
            ← Changer de moyen
          </button>
        </form>
      )}
    </section>
  );
}

function Retrait({ token, me, bonusActive, onDone }: { token: string; me: Me; bonusActive: boolean; onDone: (me: Me, tx: Transaction) => void }) {
  const [cancelBonus, setCancelBonus] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = Number(amount);
  const amountProblem = amount ? checkAmount("retrait", value, me.balance, method ?? undefined) : null;
  const fee = method && amount ? withdrawFee(method, value) : 0;
  const problem = method
    ? checkRequest("retrait", { method, amount: value, account }, me.balance) ?? (bonusActive && !cancelBonus ? "Confirme l'annulation du bonus" : null)
    : "Choisis un moyen de réception";
  const info = method ? methodInfo(method) : null;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ me: Me; transaction: Transaction }>("withdraw", { token, method, amount: value, account, cancel_bonus: cancelBonus });
      onDone(r.me, r.transaction);
    } catch (e) {
      if (e instanceof ApiError && e.code === "bonus_actif") setCancelBonus(false);
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="tx-card tx-flow"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !busy) void confirm();
      }}
    >
      <p className="tx-kicker">Retirer des fonds</p>
      <h2>Demande de retrait</h2>
      <p className="tx-lead">Le montant et les frais seront bloqués jusqu'au traitement de ta demande.</p>
      <label htmlFor="ret-amount">Montant en {UNIT}</label>
      <AmountInput id="ret-amount" value={amount} onChange={setAmount} />
      <div className="tx-row">
        <span>Solde retirable (argent réel)</span>
        <b>{amt(me.balance)}</b>
      </div>
      <p className="tx-hint">
        Minimum {amt(WITHDRAW_MIN)}, maximum {amt(WITHDRAW_MAX)}. Des frais s'ajoutent selon le moyen de réception. Le bonus ne se retire pas.
      </p>
      <label>Moyen de réception</label>
      <MethodPicker value={method} onChange={setMethod} />
      {fee > 0 && (
        <>
          <div className="tx-row">
            <span>Frais {method === "orange_money" ? "Orange Money" : "Mobile Money"}</span>
            <b>{amt(fee)}</b>
          </div>
          <div className="tx-row">
            <span>Total débité</span>
            <b>{amt(value + fee)}</b>
          </div>
        </>
      )}
      {amountProblem && <p className="error">{amountProblem}</p>}
      {info && (
        <>
          <label htmlFor="ret-account">{info.account === "phone" ? "Numéro de téléphone" : "Adresse PayPal"}</label>
          <input
            id="ret-account"
            type={info.account === "phone" ? "tel" : "email"}
            inputMode={info.account === "phone" ? "tel" : "email"}
            autoComplete={info.account === "phone" ? "tel" : "email"}
            placeholder={info.account === "phone" ? "+2376XXXXXXXX" : "adresse@exemple.com"}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          />
          {info.account === "phone" && (
            <p className={account.trim() && !normalizePhone(account) ? "error" : "tx-hint"}>Format : {PHONE_FORMAT_HINT}</p>
          )}
        </>
      )}
      {bonusActive && (
        <label className="cgu-check bonus-cancel">
          <input type="checkbox" checked={cancelBonus} onChange={(e) => setCancelBonus(e.target.checked)} />
          <span>
            Tes bonus en cours ne sont pas encore convertis : ce retrait les <b>annule</b> et ton solde bonus de{" "}
            <b>{amt(me.bonus_balance ?? 0)}</b> passe à 0. Je confirme.
          </span>
        </label>
      )}
      {error && <p className="error">{error}</p>}
      <button className="tx-cta" disabled={busy || !!problem}>
        Confirmer la demande
      </button>
    </form>
  );
}
