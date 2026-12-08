/**
 * Dépôts et retraits (page Transactions), sur le modèle fourni par LeCerf le 23/11/2026.
 * Pas de virement IBAN. Chaque opération est une demande vérifiée par un administrateur :
 * - dépôt : le joueur envoie le transfert puis saisit sa référence ; le solde est crédité à la validation ;
 * - retrait : le montant + les frais (withdrawFee) sont réservés (retirés du solde) jusqu'au traitement ;
 *   un refus ou une annulation les rend.
 */
export type TransactionKind = "depot" | "retrait";
export type PaymentMethod = "paypal" | "mobile_money" | "orange_money";
export type TransactionStatus = "en_attente" | "validee" | "refusee" | "annulee";

export interface PaymentMethodInfo {
  id: PaymentMethod;
  label: string;
  /** Ce que le joueur indique pour recevoir un retrait. */
  account: "phone" | "email";
}

/** Tous les moyens connus, y compris ceux retirés (pour afficher l'historique). */
export const KNOWN_PAYMENT_METHODS: readonly PaymentMethodInfo[] = [
  { id: "paypal", label: "PayPal", account: "email" },
  { id: "mobile_money", label: "Mobile Money", account: "phone" },
  { id: "orange_money", label: "Orange Money", account: "phone" },
];

/** Moyens proposés pour les nouveaux dépôts et retraits (PayPal retiré par LeCerf le 03/12/2026). */
export const PAYMENT_METHODS: readonly PaymentMethodInfo[] = KNOWN_PAYMENT_METHODS.filter((m) => m.id !== "paypal");

export const STATUS_LABELS: Record<TransactionStatus, string> = {
  en_attente: "En attente",
  validee: "Validée",
  refusee: "Refusée",
  annulee: "Annulée",
};

export const DEPOSIT_MIN = 500;
export const DEPOSIT_MAX = 500_000;
/** Retrait minimum 100 et maximum 500 000 (LeCerf, 08/12/2026). */
export const WITHDRAW_MIN = 100;
export const WITHDRAW_MAX = 500_000;
/** Demandes en attente autorisées en même temps par joueur. */
export const MAX_PENDING = 3;

export function methodInfo(id: string): PaymentMethodInfo | undefined {
  return KNOWN_PAYMENT_METHODS.find((m) => m.id === id);
}

/**
 * Numéro Orange Money / MTN Mobile Money (LeCerf, 08/12/2026) : exactement +237 puis 9 chiffres commençant par 6,
 * sans espace ni tiret (sinon le numéro est rejeté). Les 9 chiffres seuls (6XXXXXXXX) reçoivent +237 automatiquement.
 * Renvoie les chiffres avec l'indicatif (2376XXXXXXXX), ou null.
 */
export function normalizePhone(raw: string): string | null {
  const v = raw.trim();
  if (/^6\d{8}$/.test(v)) return `237${v}`;
  return /^\+2376\d{8}$/.test(v) ? v.slice(1) : null;
}

export const PHONE_FORMAT_HINT = "+237 suivi de 9 chiffres commençant par 6, sans espace ni tiret (ex. +237690000000 ou 690000000)";

export function isEmail(raw: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(raw.trim());
}

/** Référence du transfert saisie après un dépôt (identifiant ou nom de l'envoi). */
export function cleanReference(raw: string): string | null {
  const ref = raw.trim().replace(/\s+/g, " ");
  return ref.length >= 3 && ref.length <= 80 ? ref : null;
}

const fmt = (n: number) => n.toLocaleString("fr-FR");

/**
 * Frais de retrait ajoutés au montant demandé, selon le moyen (LeCerf, 08/12/2026, 2e version) :
 * - Orange Money : 54 de 100 à 4 999 ; 1 % + 4 de 5 000 à 399 999 ; 4 004 de 400 000 à 500 000 ;
 * - Mobile Money : 54 de 100 à 4 166 ; 1,2 % + 4 de 4 167 à 333 332 ; 4 004 de 333 333 à 500 000.
 * Les pourcentages sont arrondis au franc le plus proche (4 167 en MoMo → 54, comme la tranche précédente). Le joueur est débité du montant demandé + les frais.
 */
export function withdrawFee(method: string, amount: number): number {
  if (!Number.isInteger(amount) || amount <= 0) return 0;
  if (method === "orange_money") {
    if (amount <= 4_999) return 54;
    if (amount <= 399_999) return Math.round(amount / 100) + 4;
    return 4_004;
  }
  if (method === "mobile_money") {
    if (amount <= 4_166) return 54;
    if (amount <= 333_332) return Math.round((amount * 12) / 1000) + 4;
    return 4_004;
  }
  return 0;
}

/**
 * Frais de transfert payés par l'organisateur pour chaque retrait validé (Bilan, LeCerf 08/12/2026) :
 * 0,2 % du montant demandé (arrondi au franc le plus proche) + 4. Ils ne sont pas débités au joueur.
 */
export function transferFee(requested: number): number {
  if (!Number.isInteger(requested) || requested <= 0) return 0;
  return Math.round((requested * 2) / 1000) + 4;
}

/** Étape « Montant » du dépôt et montant du retrait (avec ses frais quand le moyen est connu). */
export function checkAmount(kind: TransactionKind, amount: number, available: number, method?: string): string | null {
  if (!Number.isInteger(amount) || amount <= 0) return "Saisis un montant valide";
  if (kind === "depot") {
    if (amount < DEPOSIT_MIN) return `Dépôt minimum : ${fmt(DEPOSIT_MIN)}`;
    if (amount > DEPOSIT_MAX) return `Dépôt maximum : ${fmt(DEPOSIT_MAX)}`;
  } else {
    if (amount < WITHDRAW_MIN) return `Retrait minimum : ${fmt(WITHDRAW_MIN)}`;
    if (amount > WITHDRAW_MAX) return `Retrait maximum : ${fmt(WITHDRAW_MAX)}`;
    const total = amount + (method ? withdrawFee(method, amount) : 0);
    if (total > available) return method ? `Solde insuffisant : ${fmt(total)} avec les frais` : "Solde retirable insuffisant";
  }
  return null;
}

/** Vérifie une demande complète ; renvoie le message à afficher, ou null si elle est valable. */
export function checkRequest(
  kind: TransactionKind,
  r: { method: string; amount: number; reference?: string; account?: string },
  available: number,
): string | null {
  const amountProblem = checkAmount(kind, r.amount, available, r.method);
  if (amountProblem) return amountProblem;
  const m = PAYMENT_METHODS.find((x) => x.id === r.method);
  if (!m) return "Choisis un moyen de paiement";
  if (kind === "depot") {
    if (!cleanReference(r.reference ?? "")) return "Saisis la référence du transfert";
  } else if (m.account === "phone") {
    if (!normalizePhone(r.account ?? "")) return `Numéro invalide : ${PHONE_FORMAT_HINT}`;
  } else if (!isEmail(r.account ?? "")) {
    return "Adresse PayPal invalide";
  }
  return null;
}

/** Compte de réception conservé pour un retrait (numéro sans espaces ou adresse PayPal). */
export function cleanAccount(method: string, raw: string): string | null {
  const m = methodInfo(method);
  if (!m) return null;
  if (m.account === "phone") {
    const d = normalizePhone(raw);
    return d ? `+${d}` : null;
  }
  return isEmail(raw) ? raw.trim().toLowerCase() : null;
}

/**
 * Clé d'unicité d'une référence de dépôt : sans espaces ni différence de majuscules.
 * Une même référence ne peut servir qu'une fois (règle de LeCerf du 23/11/2026) ; la base applique la même clé.
 */
export function referenceKey(raw: string): string {
  return raw.replace(/\s+/g, "").toLowerCase();
}

/** Coordonnées de dépôt saisies par l'administrateur. */
export function checkPaymentAccount(a: { account: string; ussd: string; note: string }): string | null {
  if (a.account.length > 120) return "Coordonnées trop longues (120 caractères maximum)";
  if (a.ussd.length > 60) return "Code USSD trop long (60 caractères maximum)";
  if (a.ussd && !/^[*#\d{}a-z]+$/i.test(a.ussd)) return "Le code USSD ne peut contenir que des chiffres, *, # et {montant}";
  if (a.note.length > 200) return "Note trop longue (200 caractères maximum)";
  return null;
}

/** Raison d'un refus, montrée au joueur dans son historique (LeCerf, 05/12/2026). */
export const REFUSE_REASON_MIN = 3;
export const REFUSE_REASON_MAX = 200;
/** Raisons proposées en un clic à l'administrateur (il peut aussi écrire la sienne). */
export const REFUSE_REASONS: readonly string[] = [
  "Transfert non reçu",
  "Référence introuvable ou incorrecte",
  "Montant reçu différent du montant demandé",
  "Numéro de réception invalide",
];

export function cleanRefuseReason(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function checkRefuseReason(raw: string): string | null {
  const r = cleanRefuseReason(raw);
  if (r.length < REFUSE_REASON_MIN) return "Indique la raison du refus : le joueur la verra";
  if (r.length > REFUSE_REASON_MAX) return `Raison trop longue (${REFUSE_REASON_MAX} caractères maximum)`;
  return null;
}
