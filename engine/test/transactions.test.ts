import { describe, expect, it } from "vitest";
import { PAYMENT_METHODS, checkAmount, withdrawFee, transferFee, checkRefuseReason, cleanRefuseReason, checkPaymentAccount, checkRequest, cleanAccount, cleanReference, normalizePhone, referenceKey } from "../src/transactions.ts";

describe("transactions", () => {
  it("propose Mobile Money et Orange Money, sans IBAN ni PayPal", () => {
    expect(PAYMENT_METHODS.map((m) => m.label)).toEqual(["Mobile Money", "Orange Money"]);
  });
  it("contrôle les montants", () => {
    expect(checkAmount("depot", 5000, 0)).toBeNull();
    expect(checkAmount("depot", 100, 0)).toMatch(/minimum/);
    expect(checkAmount("depot", 1_000_000, 0)).toMatch(/maximum/);
    expect(checkAmount("retrait", 500, 10_000)).toBeNull();
    expect(checkAmount("retrait", 99, 10_000)).toMatch(/minimum/);
    expect(checkAmount("retrait", 600_000, 1_000_000)).toMatch(/maximum/);
    expect(checkAmount("retrait", 1_000, 1_053, "orange_money")).toMatch(/frais/);
    expect(checkAmount("retrait", 1_000, 1_054, "orange_money")).toBeNull();
    expect(checkAmount("retrait", 20_000, 10_000)).toMatch(/insuffisant/);
    expect(checkAmount("depot", 12.5, 0)).toMatch(/valide/);
  });
  it("demande la référence du transfert pour un dépôt", () => {
    expect(checkRequest("depot", { method: "orange_money", amount: 5000, reference: "PP2611.1612" }, 0)).toBeNull();
    expect(checkRequest("depot", { method: "orange_money", amount: 5000, reference: " " }, 0)).toMatch(/référence/);
    expect(cleanReference("  MP  2611 ")).toBe("MP 2611");
  });
  it("demande un numéro ou une adresse PayPal pour un retrait", () => {
    expect(checkRequest("retrait", { method: "mobile_money", amount: 2000, account: "+237699001122" }, 5000)).toBeNull();
    expect(checkRequest("retrait", { method: "mobile_money", amount: 2000, account: "12" }, 5000)).toMatch(/Numéro invalide/);
    // PayPal n'est plus proposé (LeCerf, 03/12/2026).
    expect(checkRequest("retrait", { method: "paypal", amount: 2000, account: "moi@exemple.fr" }, 5000)).toMatch(/moyen de paiement/);
    expect(checkRequest("depot", { method: "paypal", amount: 2000, reference: "ABC123" }, 5000)).toMatch(/moyen de paiement/);
    expect(checkRequest("retrait", { method: "iban", amount: 2000, account: "FR76" }, 5000)).toMatch(/moyen/);
  });
  it("nettoie le compte de réception", () => {
    expect(normalizePhone("+237699001122")).toBe("237699001122");
    expect(normalizePhone("+237 699-00-11-22")).toBeNull();
    expect(normalizePhone("+237 699001122")).toBeNull();
    expect(normalizePhone("699001122")).toBe("237699001122");
    expect(cleanAccount("mobile_money", "699001122")).toBe("+237699001122");
    expect(normalizePhone("699 001 122")).toBeNull();
    expect(normalizePhone("+237 799 00 11 22")).toBeNull();
    expect(normalizePhone("+237 69 00 11 22")).toBeNull();
    expect(normalizePhone("+33 6 12 34 56 78")).toBeNull();
    expect(cleanAccount("orange_money", "+237699001122")).toBe("+237699001122");
    expect(cleanAccount("orange_money", "+237 699 00 11 22")).toBeNull();
    expect(cleanAccount("paypal", " Moi@Exemple.fr ")).toBe("moi@exemple.fr");
  });
});

describe("référence unique et coordonnées admin", () => {
  it("ignore espaces et majuscules", () => {
    expect(referenceKey(" MP2311 ab ")).toBe(referenceKey("mp2311AB"));
    expect(referenceKey("MP1")).not.toBe(referenceKey("MP2"));
  });
  it("vérifie les coordonnées de dépôt", () => {
    expect(checkPaymentAccount({ account: "+237 670 00 00 00", ussd: "*126*1*1*670000000*{montant}#", note: "" })).toBeNull();
    expect(checkPaymentAccount({ account: "", ussd: "*126*<script>", note: "" })).not.toBeNull();
    expect(checkPaymentAccount({ account: "x".repeat(121), ussd: "", note: "" })).not.toBeNull();
  });
  it("exige une raison de refus lisible", () => {
    expect(checkRefuseReason("  ")).toMatch(/raison/);
    expect(checkRefuseReason("ok")).toMatch(/raison/);
    expect(checkRefuseReason("Transfert non reçu")).toBeNull();
    expect(checkRefuseReason("x".repeat(201))).toMatch(/trop longue/);
    expect(cleanRefuseReason("  Référence   fausse \n")).toBe("Référence fausse");
  });
});

describe("frais de retrait", () => {
  it("Orange Money", () => {
    expect(withdrawFee("orange_money", 100)).toBe(54);
    expect(withdrawFee("orange_money", 4_999)).toBe(54);
    expect(withdrawFee("orange_money", 5_000)).toBe(54);
    expect(withdrawFee("orange_money", 10_001)).toBe(104);
    expect(withdrawFee("orange_money", 399_999)).toBe(4_004);
    expect(withdrawFee("orange_money", 400_000)).toBe(4_004);
    expect(withdrawFee("orange_money", 500_000)).toBe(4_004);
  });
  it("Mobile Money", () => {
    expect(withdrawFee("mobile_money", 100)).toBe(54);
    expect(withdrawFee("mobile_money", 4_166)).toBe(54);
    expect(withdrawFee("mobile_money", 4_167)).toBe(54);
    expect(withdrawFee("mobile_money", 10_000)).toBe(124);
    expect(withdrawFee("mobile_money", 333_332)).toBe(4_004);
    expect(withdrawFee("mobile_money", 333_333)).toBe(4_004);
  });
  it("frais de transfert", () => {
    expect(transferFee(10_000)).toBe(24);
    expect(transferFee(100)).toBe(4);
  });
});
