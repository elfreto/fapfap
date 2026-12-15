import { useEffect, useState } from "react";
import { MIN_AGE, PERSONAL_PHONE_HINT, type PersonalInfo, checkPersonal } from "@fapfap/engine";
import { call } from "./api.ts";

/** Profil › Informations personnelles (LeCerf, 15/12/2026) : nom et prénom, date de naissance, téléphone, e-mail. */
export function PersonalSection({ token, initial }: { token: string; initial: PersonalInfo | null | undefined }) {
  const [fullName, setFullName] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!initial) return;
    setFullName(initial.fullName ?? "");
    setBirthDate(initial.birthDate ?? "");
    setPhone(initial.phone ?? "");
    setEmail(initial.email ?? "");
  }, [initial]);

  const edit = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    setSaved(false);
    setError(null);
  };

  return (
    <section className="tx-card">
      <h2>Informations personnelles</h2>
      <form
        className="personal-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = checkPersonal({ fullName, birthDate, phone, email });
          if ("error" in r) {
            setError(r.error);
            return;
          }
          setBusy(true);
          setError(null);
          try {
            const res = await call<{ personal: PersonalInfo }>("save_personal", { token, fullName, birthDate, phone, email });
            setFullName(res.personal.fullName ?? "");
            setBirthDate(res.personal.birthDate ?? "");
            setPhone(res.personal.phone ?? "");
            setEmail(res.personal.email ?? "");
            setSaved(true);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor="pi-name">Nom et prénom</label>
        <input id="pi-name" autoComplete="name" maxLength={80} value={fullName} onChange={edit(setFullName)} />
        <label htmlFor="pi-birth">Date de naissance</label>
        <input id="pi-birth" type="date" autoComplete="bday" value={birthDate} onChange={edit(setBirthDate)} />
        <label htmlFor="pi-phone">Téléphone</label>
        <input id="pi-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+237690000000" value={phone} onChange={edit(setPhone)} />
        <label htmlFor="pi-email">E-mail</label>
        <input id="pi-email" type="email" autoComplete="email" maxLength={254} value={email} onChange={edit(setEmail)} />
        <p className="tx-hint">
          Téléphone : {PERSONAL_PHONE_HINT}. FapFap est réservé aux {MIN_AGE} ans et plus. Ces informations restent privées (
          <a href="/confidentialite" target="_blank" rel="noopener">
            confidentialité
          </a>
          ).
        </p>
        {error && <p className="error">{error}</p>}
        {saved && <p className="personal-ok">Informations enregistrées.</p>}
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Enregistrement…" : "Enregistrer"}
        </button>
      </form>
    </section>
  );
}
