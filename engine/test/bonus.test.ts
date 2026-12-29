import { describe, expect, it } from "vitest";
import {
  adminBonusKind,
  bonusKindLabel,
  bonusKindReason,
  bonusExpiry,
  bonusWarning,
  BONUS_WAGER,
  bonusConversion,
  bonusTarget,
  canPlay,
  firstDepositBonus,
  playable,
} from "../src/index.ts";

describe("bonus de premier dépôt (cahier des charges du 14/12/2026)", () => {
  it("100 % du premier dépôt, dès 500, plafonné à 2 000 (tableau du § 3)", () => {
    expect(firstDepositBonus(400)).toBe(0);
    expect(firstDepositBonus(500)).toBe(500);
    expect(firstDepositBonus(1000)).toBe(1000);
    expect(firstDepositBonus(2000)).toBe(2000);
    expect(firstDepositBonus(2500)).toBe(2000);
  });

  it("bonus bloqué : jamais misé, il ne compte pas dans le solde jouable (LeCerf, 15/12/2026)", () => {
    expect(playable(50, 2000)).toBe(50);
    expect(canPlay(playable(50, 2000), 100)).toBe(false);
    expect(canPlay(playable(200, 2000), 100)).toBe(true);
  });

  it("débloqué après 30 × le bonus de mises, valable 7 jours, converti à 1 × le bonus au plus", () => {
    expect(BONUS_WAGER).toBe(30);
    expect(bonusTarget(500)).toBe(15_000);
    expect(bonusTarget(2000)).toBe(60_000);
    expect(bonusConversion(2000)).toBe(2000);
    expect(bonusConversion(2000, 25_000)).toBe(2000);
    expect(bonusConversion(2000, 0)).toBe(0);
    const d = new Date("2026-12-15T10:00:00Z");
    expect(bonusExpiry(d).toISOString()).toBe("2026-12-22T10:00:00.000Z");
  });

  it("prévient 48 h puis 24 h avant l'échéance", () => {
    const now = new Date("2026-12-14T10:00:00Z");
    expect(bonusWarning({ status: "actif", expiresAt: "2026-12-17T10:00:00Z" }, now)).toBeNull();
    expect(bonusWarning({ status: "actif", expiresAt: "2026-12-16T09:00:00Z" }, now)).toMatch(/48 h.*30 × ton bonus/);
    expect(bonusWarning({ status: "actif", expiresAt: "2026-12-15T09:00:00Z" }, now)).toMatch(/24 h/);
    expect(bonusWarning({ status: "converti", expiresAt: "2026-12-15T09:00:00Z" }, now)).toBeNull();
  });
});

describe("bonus d'activité et de victoire", () => {
  it("statuts de victoire : Bronze à 50, Platinum à 2 000", async () => {
    const { winStatus } = await import("../src/index.ts");
    expect(winStatus(49)).toMatchObject({ current: null, next: { label: "Bronze" } });
    expect(winStatus(50).current?.label).toBe("Bronze");
    expect(winStatus(999)).toMatchObject({ current: { label: "Or" }, next: { label: "Diamant" } });
    expect(winStatus(2500)).toMatchObject({ current: { label: "Platinum" }, next: null });
  });

  it("libellés des bonus", async () => {
    const { bonusKindLabel, bonusKindReason } = await import("../src/index.ts");
    expect(bonusKindLabel("premier_depot")).toBe("Bonus de premier dépôt");
    expect(bonusKindLabel("activite_500")).toBe("Bonus 500 manches");
    expect(bonusKindLabel("victoire_diamant")).toBe("Statut Diamant");
    expect(bonusKindReason("victoire_bronze")).toBe("pour tes 50 victoires");
  });
});

describe("bonus admin de fidélité", () => {
  it("un type par mois civil, heure du Cameroun", () => {
    expect(adminBonusKind(new Date("2026-12-14T12:00:00Z"))).toBe("admin_2026-12");
    expect(adminBonusKind(new Date("2026-12-31T23:30:00Z"))).toBe("admin_2027-01");
    expect(bonusKindLabel("admin_2026-12")).toBe("Bonus de fidélité");
    expect(bonusKindReason("admin_2026-12")).toContain("12/2026");
  });
});

describe("bonus quotidien", () => {
  it("1 % des gains de la journée, arrondi au Ꞙ inférieur, versé en argent réel", async () => {
    const { dailyBonus, isDailyBonus } = await import("../src/index.ts");
    expect(dailyBonus(0)).toBe(0);
    expect(dailyBonus(99)).toBe(0);
    expect(dailyBonus(184)).toBe(1);
    expect(dailyBonus(12_345)).toBe(123);
    expect(isDailyBonus("quotidien_2026-12-28")).toBe(true);
    expect(isDailyBonus("admin_2026-12")).toBe(false);
    expect(bonusKindLabel("quotidien_2026-12-28")).toBe("Bonus quotidien");
    expect(bonusKindReason("quotidien_2026-12-28")).toBe("1 % de tes gains du 28/12/2026");
  });
});
