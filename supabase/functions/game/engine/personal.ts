/**
 * Informations personnelles du Profil (LeCerf, 15/12/2026) : nom et prénom, date de naissance,
 * téléphone au format +237 suivi de 9 chiffres, e-mail. Chaque champ est facultatif ; s'il est rempli, il doit être valide.
 */
import { isEmail } from "./transactions.ts";

export interface PersonalInfo {
  fullName: string | null;
  /** AAAA-MM-JJ. */
  birthDate: string | null;
  /** +237XXXXXXXXX. */
  phone: string | null;
  email: string | null;
}

export const FULL_NAME_MAX = 80;
/** FapFap est réservé aux personnes de 18 ans ou plus (CGU). */
export const MIN_AGE = 18;
export const PERSONAL_PHONE_HINT = "+237 suivi de 9 chiffres, sans espace (ex. +237690000000)";

const NAME_RE = /^[\p{L}][\p{L}' .-]*$/u;

/** Nom et prénom : espaces en trop retirés ; null si vide. */
export function cleanFullName(raw: string): string | null {
  const v = raw.trim().replace(/\s+/g, " ");
  return v === "" ? null : v;
}

/** Téléphone : +237 puis 9 chiffres ; 9 chiffres seuls reçoivent +237. null si invalide. */
export function cleanPersonalPhone(raw: string): string | null {
  const v = raw.trim();
  if (/^\d{9}$/.test(v)) return `+237${v}`;
  return /^\+237\d{9}$/.test(v) ? v : null;
}

/** Âge révolu à une date donnée (AAAA-MM-JJ). */
export function ageOn(birthDate: string, today = new Date()): number {
  const [y = 0, m = 0, d = 0] = birthDate.split("-").map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

function validDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y = 0, m = 0, d = 0] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1900;
}

/** Contrôle et mise en forme des champs saisis. Renvoie l'erreur à afficher, ou les valeurs à enregistrer. */
export function checkPersonal(input: { fullName?: string; birthDate?: string; phone?: string; email?: string }, today = new Date()):
  | { error: string }
  | { value: PersonalInfo } {
  const fullName = cleanFullName(input.fullName ?? "");
  if (fullName !== null) {
    if (fullName.length < 3 || fullName.length > FULL_NAME_MAX || !NAME_RE.test(fullName)) {
      return { error: "Nom et prénom invalides : lettres, espaces, apostrophes et tirets seulement" };
    }
  }
  const b = (input.birthDate ?? "").trim();
  let birthDate: string | null = null;
  if (b !== "") {
    if (!validDate(b)) return { error: "Date de naissance invalide" };
    if (ageOn(b, today) < MIN_AGE) return { error: `Il faut avoir ${MIN_AGE} ans ou plus pour jouer à FapFap` };
    if (ageOn(b, today) > 120) return { error: "Date de naissance invalide" };
    birthDate = b;
  }
  const p = (input.phone ?? "").trim();
  let phone: string | null = null;
  if (p !== "") {
    phone = cleanPersonalPhone(p);
    if (!phone) return { error: `Téléphone invalide : ${PERSONAL_PHONE_HINT}` };
  }
  const e = (input.email ?? "").trim();
  let email: string | null = null;
  if (e !== "") {
    if (!isEmail(e) || e.length > 254) return { error: "Adresse e-mail invalide" };
    email = e.toLowerCase();
  }
  return { value: { fullName, birthDate, phone, email } };
}
