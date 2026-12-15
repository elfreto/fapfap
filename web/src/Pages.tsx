import { useCallback, useEffect, useRef, useState } from "react";
import { type PersonalInfo, STAKES, TABLE_PASSWORD_MAX, UNIT, checkTablePassword, isFreeStake, playable, requiredBalance } from "@fapfap/engine";
import { ApiError, type BonusesData, type LobbyTable, type Me, type ProfileData, call } from "./api.ts";
import { BonusSection, WinStatusLine } from "./Bonuses.tsx";
import { Avatar, type AvatarChoice, AvatarPicker } from "./Avatar.tsx";
import { ChangePassword, SetPassword } from "./Login.tsx";
import { PersonalSection } from "./Personal.tsx";

export type MainPage = "home" | "salon" | "profil" | "admin";

const fmt = (n: number) => n.toLocaleString("fr-FR");
/** Montant avec l'unité Ꞙ. */
const amt = (n: number) => `${fmt(n)}\u00a0${UNIT}`;
/** Solde jouable : argent réel + bonus. */
const total = (me: Me) => playable(me.balance, me.bonus_balance ?? 0);
const dayFmt = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** Barre de navigation commune aux pages ; l'onglet Administration n'apparaît que pour les administrateurs. */
export function NavBar({ page, onPage, isAdmin = false }: { page: MainPage | null; onPage: (p: MainPage) => void; isAdmin?: boolean }) {
  const items: Array<{ id: MainPage; label: string; icon: string }> = [
    { id: "home", label: "Accueil", icon: "⌂" },
    { id: "salon", label: "Salon", icon: "♣" },
    { id: "profil", label: "Profil", icon: "☺" },
  ];
  if (isAdmin) items.push({ id: "admin", label: "Admin", icon: "⚙" });
  return (
    <nav className="nav-bar" aria-label="Pages" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>
      {items.map((it) => (
        <button key={it.id} type="button" className={page === it.id ? "on" : ""} aria-current={page === it.id ? "page" : undefined} onClick={() => onPage(it.id)}>
          <span aria-hidden="true">{it.icon}</span>
          {it.label}
        </button>
      ))}
    </nav>
  );
}

function PageHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="tx-head page-head">
      <h1>{title}</h1>
      {children}
    </header>
  );
}

type SuitId = "zing" | "black" | "koubi" | "tchaka";

/** Formes des 4 enseignes (cadre 100 × 100). */
const SUIT_PATH: Record<SuitId, string> = {
  zing: "M50 3 Q66 30 89 50 Q66 70 50 97 Q34 70 11 50 Q34 30 50 3Z",
  koubi: "M50 90 C20 68 5 52 5 33 C5 18 16 8 30 8 C40 8 47 14 50 23 C53 14 60 8 70 8 C84 8 95 18 95 33 C95 52 80 68 50 90Z",
  black:
    "M50 4 C78 28 94 42 94 59 C94 73 84 81 72 81 C63 81 56 77 52.5 70 C53.5 80 57.5 88 66 95 L34 95 C42.5 88 46.5 80 47.5 70 C44 77 37 81 28 81 C16 81 6 73 6 59 C6 42 22 28 50 4Z",
  tchaka:
    "M50 7 A19 19 0 0 1 64.5 38.3 A19 19 0 1 1 53.6 69 C54.5 81 58.5 89 66 95 L34 95 C41.5 89 45.5 81 46.4 69 A19 19 0 1 1 35.5 38.3 A19 19 0 0 1 50 7Z",
};

/** Enseigne brillante : rouge (zing, koubi) ou noire (black, tchaka), avec reflet. */
function SuitBadge({ suit, label }: { suit: SuitId; label: string }) {
  const red = suit === "zing" || suit === "koubi";
  const g = `hs-${suit}`;
  return (
    <svg className={`home-suit home-suit-${suit} ${red ? "is-red" : "is-black"}`} viewBox="0 0 100 100" role="img" aria-label={label}>
      <defs>
        <linearGradient id={`${g}-f`} x1="0" y1="0" x2="0.35" y2="1">
          {red ? (
            <>
              <stop offset="0" stopColor="#ff7a7e" />
              <stop offset="0.38" stopColor="#e3101c" />
              <stop offset="1" stopColor="#6d0008" />
            </>
          ) : (
            <>
              <stop offset="0" stopColor="#6b6b74" />
              <stop offset="0.4" stopColor="#1d1d22" />
              <stop offset="1" stopColor="#000" />
            </>
          )}
        </linearGradient>
        <linearGradient id={`${g}-s`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={red ? "#ffd0d2" : "#d9d9e0"} />
          <stop offset="0.5" stopColor={red ? "#a3000c" : "#55555c"} />
          <stop offset="1" stopColor={red ? "#ff6b72" : "#a9a9b2"} />
        </linearGradient>
        <clipPath id={`${g}-c`}>
          <path d={SUIT_PATH[suit]} />
        </clipPath>
      </defs>
      <path d={SUIT_PATH[suit]} fill={`url(#${g}-f)`} stroke={`url(#${g}-s)`} strokeWidth="2.2" strokeLinejoin="round" />
      <ellipse cx="36" cy="26" rx="30" ry="15" transform="rotate(-24 36 26)" fill="#fff" opacity="0.28" clipPath={`url(#${g}-c)`} />
    </svg>
  );
}

/**
 * Accueil (maquette LeCerf) : FAP FAP au centre entouré des 4 enseignes (zing en haut, black à gauche,
 * koubi en bas, tchaka à droite), le joueur et son solde, les boutons Jouer et Règle du jeu, puis le Korat.
 * Palette noir, rouge, sombre et brillant.
 */
export function HomePage(props: { me: Me; onPage: (p: MainPage) => void; onRules: () => void; bonusOffers?: number; onBonuses?: () => void }) {
  const { me } = props;
  return (
    <main className="screen page-screen home-screen">
      <div className="home">
        <div className="home-emblem">
          <SuitBadge suit="zing" label="Zing" />
          <SuitBadge suit="black" label="Black" />
          <h1 className="home-title">
            FAP<span> </span>FAP
          </h1>
          <SuitBadge suit="tchaka" label="Tchaka" />
          <SuitBadge suit="koubi" label="Koubi" />
        </div>

        <button type="button" className="home-player" onClick={() => props.onPage("profil")} aria-label={`${me.pseudo}, solde ${amt(me.balance)}${(me.bonus_balance ?? 0) > 0 ? ` et bonus ${amt(me.bonus_balance ?? 0)}` : ""} : voir le profil`}>
          <span className="home-name">
            <Avatar id={me.id} name={me.pseudo} avatar={me.avatar} className="avatar-mini" />
            <b>{me.pseudo}</b>
          </span>
          <span className="home-balance">
            <b>{fmt(me.balance)}</b> <small>{UNIT}</small>
            {(me.bonus_balance ?? 0) > 0 && <small className="home-bonus">+ {amt(me.bonus_balance ?? 0)} bonus</small>}
          </span>
        </button>

        {(props.bonusOffers ?? 0) > 0 && (
          <button type="button" className="home-offer" onClick={props.onBonuses}>
            🎁 {props.bonusOffers === 1 ? "Un bonus t'attend : accepte-le ou refuse-le" : `${props.bonusOffers} bonus t'attendent : accepte-les ou refuse-les`}
          </button>
        )}

        <div className="home-actions">
          <button type="button" className="home-btn home-btn-play" onClick={() => props.onPage("salon")}>
            Jouer
          </button>
          <button type="button" className="home-btn home-btn-rules" onClick={props.onRules}>
            Règle du jeu
          </button>
        </div>

        <section className="home-korat" aria-labelledby="korat-title">
          <span className="home-korat-3" aria-hidden="true">
            3
          </span>
          <h2 id="korat-title">Korat</h2>
          <p>
            Le Korat, c'est <b>gagner le dernier pli (le 5e) avec un 3</b>. La victoire vaut double : chaque adversaire paie <b>2 × la mise</b> au lieu
            d'une.
          </p>
          <p>Dès la distribution, un carré de 7 ou des cartes qui totalisent 16 comptent aussi comme un Korat.</p>
          <p className="home-korat-note">C'est pour ça qu'une mise est gardée de côté dans la caisse Korat pendant chaque manche.</p>
        </section>
        <nav className="home-legal" aria-label="Informations légales">
          <a className="legal-link" href="/cgu" target="_blank" rel="noopener">
            Conditions générales d'utilisation
          </a>
          <a className="legal-link" href="/confidentialite" target="_blank" rel="noopener">
            Politique de confidentialité
          </a>
        </nav>
      </div>
      <NavBar page="home" onPage={props.onPage} isAdmin={me.is_admin} />
    </main>
  );
}

/** Formulaire de création : mise, places, table publique ou privée. */
/** Durée de la recherche d'une table existante avant de créer la sienne. */
const SEARCH_MS = 10_000;
/** Intervalle entre deux recherches. */
const SEARCH_EVERY_MS = 2_000;

/**
 * Fenêtre « Recherche d'une table… » : cherche une table publique ouverte de même mise et mêmes places
 * pendant 10 s, puis crée la table (le serveur cherche encore une dernière fois avant de la créer).
 */
export function TableSearch(props: {
  stake: number;
  capacity: number;
  onFind: (stake: number, capacity: number) => Promise<boolean>;
  onCreate: (stake: number, capacity: number, password: string | null) => Promise<void>;
  onCancel: () => void;
  onError: (message: string) => void;
}) {
  const { stake, capacity } = props;
  const latest = useRef(props);
  latest.current = props;
  const [left, setLeft] = useState(SEARCH_MS / 1000);
  useEffect(() => {
    let stop = false;
    const started = Date.now();
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((SEARCH_MS - (Date.now() - started)) / 1000))), 250);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      try {
        while (!stop && Date.now() - started < SEARCH_MS - SEARCH_EVERY_MS / 2) {
          if (await latest.current.onFind(stake, capacity)) return;
          await wait(Math.min(SEARCH_EVERY_MS, Math.max(0, SEARCH_MS - (Date.now() - started))));
        }
        if (stop) return;
        await wait(Math.max(0, SEARCH_MS - (Date.now() - started)));
        if (!stop) await latest.current.onCreate(stake, capacity, null);
      } catch (e) {
        if (!stop) latest.current.onError(errText(e));
      }
    })();
    return () => {
      stop = true;
      clearInterval(tick);
    };
  }, [stake, capacity]);
  return (
    <div className="search-back" role="dialog" aria-modal="true" aria-labelledby="search-title">
      <div className="search-sheet">
        <span className="search-grip" aria-hidden="true" />
        <button type="button" className="search-close" aria-label="Annuler la recherche" onClick={props.onCancel}>
          ✕
        </button>
        <div className="search-orb" aria-hidden="true">
          <span className="search-ring" />
          <span className="search-suits">
            <b className="noir">♠</b>
            <b className="rouge">{"\u2665\uFE0E"}</b>
          </span>
        </div>
        <h2 id="search-title">Recherche d'une table…</h2>
        <p>
          On cherche une table publique de <b>{capacity} joueurs</b>{" "}
          {isFreeStake(stake) ? (
            <>
              en <b>partie gratuite</b>
            </>
          ) : (
            <>
              avec une mise de <b>{amt(stake)}</b>
            </>
          )}
          . Si aucune table n'est trouvée après 10
          secondes, ta table est créée automatiquement avec ces critères et tu es dirigé vers le jeu.
        </p>
        <div className="search-bar" aria-hidden="true">
          <span style={{ animationDuration: `${SEARCH_MS}ms` }} />
        </div>
        <p className="search-left" aria-live="polite">
          {left > 0 ? `Création dans ${left} s` : "Création de la table…"}
        </p>
        <button type="button" className="btn ghost search-cancel" onClick={props.onCancel}>
          Annuler
        </button>
      </div>
    </div>
  );
}

function CreateTable({
  me,
  onCreate,
  onFind,
  onClose,
}: {
  me: Me;
  onCreate: (stake: number, capacity: number, password: string | null) => Promise<void>;
  onFind: (stake: number, capacity: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const [stake, setStake] = useState(() => (STAKES as readonly number[]).find((s) => s === 100 && total(me) >= requiredBalance(s)) ?? STAKES[0]);
  const [capacity, setCapacity] = useState(4);
  const [privee, setPrivee] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = privee && password ? checkTablePassword(password) : null;
  const ready = !privee || (!!password && !problem);
  return (
    <form
      className="tx-card salon-create"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setError(null);
        if (!privee) {
          // Table publique : on cherche d'abord une table existante avec les mêmes critères.
          setSearching(true);
          return;
        }
        setBusy(true);
        try {
          await onCreate(stake, capacity, privee ? password : null);
        } catch (err) {
          setError(errText(err));
          setBusy(false);
        }
      }}
    >
      {searching && (
        <TableSearch
          stake={stake}
          capacity={capacity}
          onFind={onFind}
          onCreate={onCreate}
          onCancel={() => setSearching(false)}
          onError={(m) => {
            setSearching(false);
            setError(m);
          }}
        />
      )}
      <h2>Créer une table</h2>
      <label>Type de table</label>
      <div className="seg">
        <button type="button" className={!privee ? "on" : ""} onClick={() => setPrivee(false)}>
          Publique
        </button>
        <button type="button" className={privee ? "on" : ""} onClick={() => setPrivee(true)}>
          🔒 Privée
        </button>
      </div>
      <p className="tx-hint">
        {privee
          ? "Seuls ceux qui ont le mot de passe peuvent s'asseoir."
          : "Tout le monde peut s'asseoir depuis le Salon. Si une table publique de même mise et même nombre de places a une place libre, tu y es placé."}
      </p>
      {privee && (
        <>
          <label htmlFor="table-pw">Mot de passe de la table</label>
          <input id="table-pw" type="text" autoComplete="off" maxLength={TABLE_PASSWORD_MAX} placeholder="Au moins 4 caractères" value={password} onChange={(e) => setPassword(e.target.value)} />
        </>
      )}
      <label htmlFor="stake">Mise</label>
      <select id="stake" value={stake} onChange={(e) => setStake(Number(e.target.value) as typeof stake)}>
        {STAKES.map((s) => (
          <option key={s} value={s} disabled={total(me) < requiredBalance(s)}>
            {isFreeStake(s) ? "Gratuite" : amt(s)} {total(me) < requiredBalance(s) ? "(solde insuffisant)" : ""}
          </option>
        ))}
      </select>
      {isFreeStake(stake) && <p className="tx-hint">Partie gratuite : pas de mise ni de caisse Korat, personne ne gagne ni ne perd rien.</p>}
      <label>Nombre de places</label>
      <div className="seg">
        {[2, 3, 4].map((n) => (
          <button type="button" key={n} className={n === capacity ? "on" : ""} onClick={() => setCapacity(n)}>
            {n}
          </button>
        ))}
      </div>
      {(problem || error) && <p className="error">{problem ?? error}</p>}
      <div className="row two">
        <button className="btn primary" disabled={busy || !ready}>
          Créer la table
        </button>
        <button type="button" className="btn ghost" onClick={onClose}>
          Annuler
        </button>
      </div>
    </form>
  );
}

/** Une table du Salon, avec la saisie du mot de passe pour une table privée. */
function LobbyRow({ t, me, ask, onJoin }: { t: LobbyTable; me: Me; ask: boolean; onJoin: (code: string, password?: string) => Promise<void> }) {
  const [askPw, setAskPw] = useState(ask);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = t.players.some((p) => p.id === me.id);
  const full = t.players.length >= t.capacity;
  const poor = total(me) < requiredBalance(t.stake);
  const blocked = !mine && (full || poor);

  async function join(pw?: string) {
    setBusy(true);
    setError(null);
    try {
      await onJoin(t.id, pw);
    } catch (e) {
      if (e instanceof ApiError && e.code === "table_password") setAskPw(true);
      setError(errText(e));
      setBusy(false);
    }
  }

  return (
    <li className={`salon-table${t.isPrivate ? " private" : ""}`}>
      <div className="salon-top">
        <div className={`salon-stake${isFreeStake(t.stake) ? " free" : ""}`}>
          <b>{isFreeStake(t.stake) ? "Gratuit" : fmt(t.stake)}</b>
          <small>{isFreeStake(t.stake) ? "sans mise" : "mise"}</small>
        </div>
        <div className="salon-info">
          <p>
            <b>{t.isPrivate ? "🔒 Table privée" : "Table publique"}</b> <span className="muted">· {t.id}</span>
          </p>
          <p className="small muted">
            {t.host ? `Créée par ${t.host} · ` : ""}
            {t.status === "playing" ? "Manche en cours" : "En attente de joueurs"}
          </p>
        </div>
        <span className={`salon-seats${full ? " full" : ""}`}>
          {t.players.length}/{t.capacity}
        </span>
      </div>
      <div className="salon-bottom">
        <div className="salon-players">
          {t.players.map((p) => (
            <Avatar key={p.id} id={p.id} name={p.pseudo} avatar={p.avatar} className="avatar-mini salon-avatar" />
          ))}
          {Array.from({ length: Math.max(0, t.capacity - t.players.length) }, (_, i) => (
            <span key={`free${i}`} className="salon-free" aria-label="Place libre" />
          ))}
        </div>
        {!askPw && (
          <button
            type="button"
            className={`btn small${blocked ? "" : " primary"}`}
            disabled={busy || blocked}
            onClick={() => (mine || !t.isPrivate ? join() : setAskPw(true))}
          >
            {mine ? "Revenir" : full ? "Complète" : poor ? "Solde insuffisant" : "Rejoindre"}
          </button>
        )}
      </div>
      {askPw && !mine && (
        <form
          className="row tight salon-pw"
          onSubmit={(e) => {
            e.preventDefault();
            if (password) void join(password);
          }}
        >
          <input type="text" autoComplete="off" aria-label="Mot de passe de la table" placeholder="Mot de passe de la table" value={password} autoFocus onChange={(e) => setPassword(e.target.value)} />
          <button className="btn small primary" disabled={busy || !password}>
            Entrer
          </button>
        </form>
      )}
      {error && <p className="error small">{error}</p>}
    </li>
  );
}

/** Salon : toutes les tables ouvertes, création d'une table publique ou privée, accès par code. */
export function SalonPage(props: {
  token: string;
  me: Me;
  onMe: (me: Me) => void;
  onPage: (p: MainPage) => void;
  onCreate: (stake: number, capacity: number, password: string | null) => Promise<void>;
  onFind: (stake: number, capacity: number) => Promise<boolean>;
  onJoin: (code: string, password?: string) => Promise<void>;
  askCode: string | null;
}) {
  const { token, onMe } = props;
  const [tables, setTables] = useState<LobbyTable[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const [filter, setFilter] = useState<"all" | "public" | "private">("all");
  const [code, setCode] = useState(props.askCode ?? "");
  const [codePw, setCodePw] = useState("");
  const [needPw, setNeedPw] = useState(!!props.askCode);
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(props.askCode ? "Cette table est privée : saisis son mot de passe" : null);

  const load = useCallback(async () => {
    try {
      const r = await call<{ me: Me; tables: LobbyTable[] }>("lobby", { token });
      setTables(r.tables);
      onMe(r.me);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [token, onMe]);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10_000);
    return () => clearInterval(id);
  }, [load]);

  const shown = (tables ?? []).filter((t) => filter === "all" || (filter === "private") === t.isPrivate);

  return (
    <main className="screen page-screen">
      <div className="tx-screen">
        <PageHead title="Salon">
          <button type="button" className="tx-icon" aria-label="Actualiser" onClick={() => void load()}>
            ↻
          </button>
        </PageHead>
        {create ? (
          <CreateTable me={props.me} onCreate={props.onCreate} onFind={props.onFind} onClose={() => setCreate(false)} />
        ) : (
          <button type="button" className="btn primary salon-new" onClick={() => setCreate(true)}>
            + Créer une table
          </button>
        )}

        <section className="tx-card">
          <div className="salon-head">
            <h2>Tables ouvertes</h2>
            <div className="seg salon-filter">
              {(
                [
                  ["all", "Toutes"],
                  ["public", "Publiques"],
                  ["private", "Privées"],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className={filter === id ? "on" : ""} onClick={() => setFilter(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {error && <p className="error">{error}</p>}
          {tables === null && !error && <p className="muted">Chargement…</p>}
          {tables !== null && shown.length === 0 && <p className="muted">Aucune table ouverte pour le moment. Crée la première !</p>}
          <ul className="salon-list">
            {shown.map((t) => (
              <LobbyRow key={t.id} t={t} me={props.me} ask={props.askCode === t.id} onJoin={props.onJoin} />
            ))}
          </ul>
        </section>

        <section className="tx-card">
          <h2>Rejoindre avec un code</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (code.trim().length < 5) return;
              setCodeBusy(true);
              setCodeError(null);
              try {
                await props.onJoin(code.trim().toUpperCase(), needPw ? codePw : undefined);
              } catch (err) {
                if (err instanceof ApiError && err.code === "table_password") setNeedPw(true);
                setCodeError(errText(err));
                setCodeBusy(false);
              }
            }}
          >
            <div className="row tight">
              <input placeholder="Code (ex. K7M2Q)" aria-label="Code de la table" value={code} maxLength={5} onChange={(e) => setCode(e.target.value.toUpperCase())} />
              {!needPw && (
                <button className="btn" disabled={codeBusy || code.trim().length < 5}>
                  Rejoindre
                </button>
              )}
            </div>
            {needPw && (
              <div className="row tight">
                <input type="text" autoComplete="off" aria-label="Mot de passe de la table" placeholder="Mot de passe de la table" value={codePw} onChange={(e) => setCodePw(e.target.value)} />
                <button className="btn primary" disabled={codeBusy || code.trim().length < 5 || !codePw}>
                  Entrer
                </button>
              </div>
            )}
            {codeError && <p className="error">{codeError}</p>}
          </form>
        </section>
      </div>
      <NavBar page="salon" onPage={props.onPage} isAdmin={props.me.is_admin} />
    </main>
  );
}

/** Profil : identité, mode de connexion, statistiques, avatar, mot de passe et déconnexion. */
export function ProfilePage(props: {
  token: string;
  me: Me;
  onMe: (me: Me) => void;
  onPage: (p: MainPage) => void;
  onTransactions: () => void;
  onHistory: () => void;
  onAvatar: (choice: AvatarChoice) => Promise<void>;
  onSetPassword: (password: string) => Promise<void>;
  onChangePassword: (current: string, password: string) => Promise<void>;
  onLogout: () => void;
  /** Suppression confirmée : le compte n'existe plus. */
  onDeleted: () => void;
}) {
  const { token, me, onMe } = props;
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [bonuses, setBonuses] = useState<BonusesData | null>(null);
  const [personal, setPersonal] = useState<PersonalInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [changePw, setChangePw] = useState(false);
  const [logout, setLogout] = useState(false);

  useEffect(() => {
    call<{ me: Me; profile: ProfileData; personal?: PersonalInfo } & Partial<BonusesData>>("profile", { token })
      .then((r) => {
        setProfile(r.profile);
        setPersonal(r.personal ?? null);
        if (r.bonuses) setBonuses({ bonuses: r.bonuses, realRounds: r.realRounds ?? 0, paidWins: r.paidWins ?? 0 });
        onMe(r.me);
      })
      .catch((e) => setError(errText(e)));
  }, [token, onMe]);

  const login = me.auth_provider === "google" ? "Gmail" : me.auth_provider === "facebook" ? "Facebook" : me.has_login ? "Pseudo et mot de passe" : "Aucun (choisis un mot de passe)";
  const winRate = profile && profile.rounds > 0 ? Math.round((100 * profile.wins) / profile.rounds) : null;
  const net = profile ? profile.gained - profile.lost : 0;

  return (
    <main className="screen page-screen">
      <div className="tx-screen">
        <PageHead title="Profil" />
        <section className="tx-card profile-card">
          <button type="button" className="profile-avatar profile-big" onClick={() => setPicker(true)} aria-label="Changer d'avatar">
            <Avatar id={me.id} name={me.pseudo} avatar={me.avatar} className="avatar-big" />
            <span className="profile-edit">✎</span>
          </button>
          <h2>{me.pseudo}</h2>
          {me.is_admin && <span className="profile-badge">{me.is_super_admin ? "Administrateur principal" : "Administrateur"}</span>}
          <dl className="profile-facts">
            <div>
              <dt>Argent réel</dt>
              <dd>{amt(me.balance)}</dd>
            </div>
            {(me.bonus_balance ?? 0) > 0 && (
              <div>
                <dt>Bonus</dt>
                <dd>{amt(me.bonus_balance ?? 0)}</dd>
              </div>
            )}
            <div>
              <dt>Connexion</dt>
              <dd>{login}</dd>
            </div>
            <div>
              <dt>Membre depuis</dt>
              <dd>{profile ? dayFmt.format(new Date(profile.createdAt)) : "…"}</dd>
            </div>
          </dl>
          {bonuses && <WinStatusLine wins={bonuses.paidWins} />}
        </section>

        <PersonalSection token={token} initial={personal} />

        <BonusSection
          token={token}
          me={me}
          data={bonuses}
          onChange={(m, d) => {
            onMe(m);
            setBonuses(d);
          }}
        />

        <section className="tx-card">
          <h2>Statistiques</h2>
          {error && <p className="error">{error}</p>}
          <div className="profile-stats">
            <div>
              <b>{profile ? fmt(profile.rounds) : "…"}</b>
              <small>manches jouées</small>
            </div>
            <div>
              <b>{profile ? fmt(profile.wins) : "…"}</b>
              <small>manches gagnées</small>
            </div>
            <div>
              <b>{winRate === null ? "–" : `${winRate} %`}</b>
              <small>de victoires</small>
            </div>
            <div>
              <b className={net > 0 ? "up" : net < 0 ? "down" : ""}>{profile ? `${net > 0 ? "+" : ""}${fmt(net)}` : "…"}</b>
              <small>bilan des manches</small>
            </div>
          </div>
          {profile && (
            <p className="small muted">
              Gagné : {fmt(profile.gained)} · Perdu : {fmt(profile.lost)} (après commission)
            </p>
          )}
        </section>

        <section className="tx-card profile-actions">
          <h2>Mon compte</h2>
          <button type="button" className="btn" onClick={props.onHistory}>
            Mes parties (historique)
          </button>
          <button type="button" className="btn" onClick={props.onTransactions}>
            Dépôt et retrait
          </button>
          {!me.has_login && <SetPassword onSave={props.onSetPassword} />}
          {me.has_login &&
            !me.auth_provider &&
            (changePw ? (
              <ChangePassword onSave={props.onChangePassword} onClose={() => setChangePw(false)} />
            ) : (
              <button type="button" className="btn" onClick={() => setChangePw(true)}>
                Changer de mot de passe
              </button>
            ))}
          {logout ? (
            <div className="logout-confirm" role="alertdialog" aria-labelledby="logout-title">
              <p id="logout-title">
                <b>Se déconnecter ?</b>
              </p>
              <p className="small">
                {me.has_login ? (
                  me.auth_provider ? (
                    <>Tu pourras revenir avec le bouton {me.auth_provider === "google" ? "Gmail" : "Facebook"}.</>
                  ) : (
                    <>
                      Tu pourras revenir avec ton pseudo <b>{me.pseudo}</b> et ton mot de passe.
                    </>
                  )
                ) : (
                  <>
                    Ce compte n'a pas de mot de passe : une fois déconnecté, tu ne pourras plus revenir sur <b>{me.pseudo}</b> ni sur son solde de {amt(me.balance)}.
                    Choisis d'abord un mot de passe ci-dessus.
                  </>
                )}
              </p>
              <div className="row">
                <button type="button" className="btn danger" onClick={props.onLogout}>
                  Me déconnecter
                </button>
                <button type="button" className="btn ghost" onClick={() => setLogout(false)}>
                  Annuler
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn ghost logout" onClick={() => setLogout(true)}>
              Déconnexion
            </button>
          )}
          <DeleteAccount token={token} me={me} onDeleted={props.onDeleted} />
          <a className="legal-link" href="/cgu" target="_blank" rel="noopener">
            Conditions générales d'utilisation
          </a>
          <a className="legal-link" href="/confidentialite" target="_blank" rel="noopener">
            Politique de confidentialité
          </a>
        </section>
      </div>
      <NavBar page="profil" onPage={props.onPage} isAdmin={me.is_admin} />
      {picker && <AvatarPicker me={me} onSave={props.onAvatar} onClose={() => setPicker(false)} />}
    </main>
  );
}

/** « Supprimer mon compte » : confirmation en tapant SUPPRIMER (et le mot de passe pour un compte pseudo + mot de passe). */
function DeleteAccount({ token, me, onDeleted }: { token: string; me: Me; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsPassword = !!me.has_login && !me.auth_provider;

  if (me.is_admin) {
    return (
      <p className="small muted">
        {me.is_super_admin
          ? "Le compte de l'administrateur principal ne peut pas être supprimé."
          : "Administrateur : demande à l'administrateur principal de te retirer ce rôle avant de pouvoir supprimer ton compte."}
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" className="btn ghost delete-account" onClick={() => setOpen(true)}>
        Supprimer mon compte
      </button>
    );
  }
  const ready = word.trim().toUpperCase() === "SUPPRIMER" && (!needsPassword || password.length > 0);
  return (
    <form
      className="logout-confirm delete-confirm"
      role="alertdialog"
      aria-labelledby="delete-title"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        setError(null);
        try {
          await call("delete_account", { token, password: needsPassword ? password : undefined });
          onDeleted();
        } catch (err) {
          setError(errText(err));
          setBusy(false);
        }
      }}
    >
      <p id="delete-title">
        <b>Supprimer définitivement ton compte ?</b>
      </p>
      <p className="small">
        Ton pseudo <b>{me.pseudo}</b>, ton avatar et ton solde disparaissent. Cette action est irréversible.
        {me.balance > 0 && (
          <>
            {" "}
            Tes <b>{amt(me.balance)}</b> seront perdus : fais d'abord une demande de retrait si tu veux les récupérer.
          </>
        )}
      </p>
      <p className="small muted">Impossible pendant une manche ou avec une demande de dépôt ou de retrait en attente.</p>
      {needsPassword && (
        <input type="password" autoComplete="current-password" placeholder="Ton mot de passe" aria-label="Ton mot de passe" value={password} onChange={(e) => setPassword(e.target.value)} />
      )}
      <input type="text" autoComplete="off" placeholder="Tape SUPPRIMER pour confirmer" aria-label="Tape SUPPRIMER pour confirmer" value={word} onChange={(e) => setWord(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="submit" className="btn danger" disabled={!ready || busy}>
          Supprimer mon compte
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setWord("");
            setPassword("");
            setError(null);
          }}
        >
          Annuler
        </button>
      </div>
    </form>
  );
}
