import { describe, expect, it } from "vitest";
import {
  adminBonusKind,
  bonusKindLabel,
  bonusKindReason,
  bonusExpiry,
  bonusWarning,
  conversionAmount,
  firstDepositBonus,
  settle,
  splitGain,
  splitPayment,
  splitRound,
  wagerTarget,
} from "../src/index.ts";

describe("bonus de premier dépôt (cahier des charges du 14/12/2026)", () => {
  it("100 % du premier dépôt, dès 500, plafonné à 2 000 (tableau du § 3)", () => {
    expect(firstDepositBonus(400)).toBe(0);
    expect(firstDepositBonus(500)).toBe(500);
    expect(firstDepositBonus(1000)).toBe(1000);
    expect(firstDepositBonus(2000)).toBe(2000);
    expect(firstDepositBonus(2500)).toBe(2000);
  });

  it("wagering = 30 × B₀ et conversion plafonnée à 10 × B₀", () => {
    expect(wagerTarget(500)).toBe(15_000);
    expect(wagerTarget(2000)).toBe(60_000);
    expect(conversionAmount(1150, 1000)).toBe(1150);
    expect(conversionAmount(25_000, 1000)).toBe(10_000);
  });

  it("valable 15 jours (360 h)", () => {
    const d = new Date("2026-12-14T10:00:00Z");
    expect(bonusExpiry(d).toISOString()).toBe("2026-12-29T10:00:00.000Z");
  });

  it("une mise puise d'abord dans l'argent réel", () => {
    expect(splitPayment(500, 200)).toEqual({ real: 200, bonus: 300 });
    expect(splitPayment(500, 800)).toEqual({ real: 500, bonus: 0 });
    expect(splitPayment(500, 0)).toEqual({ real: 0, bonus: 500 });
  });

  it("exemples du § 5.3 : gain net réparti au prorata de la mise", () => {
    expect(splitGain(500, 500, 200)).toEqual({ real: 200, bonus: 300 });
    expect(splitGain(920, 500, 0)).toEqual({ real: 0, bonus: 920 });
    expect(splitGain(460, 500, 500)).toEqual({ real: 460, bonus: 0 });
  });

  it("Ꞙ entiers : la part réelle est arrondie en faveur du joueur", () => {
    expect(splitGain(46, 25, 10)).toEqual({ real: 19, bonus: 27 }); // 18,4 → 19
  });

  it("une manche à 3 : chaque caisse varie selon sa mise, la somme et la commission s'équilibrent", () => {
    const s = settle({ stake: 100, players: ["A", "B", "C"], winner: "A", payout: "korat", abandoned: [] });
    const split = splitRound(s.net, 100, { A: { real: 50, bonus: 1000 }, B: { real: 150, bonus: 500 }, C: { real: 1000, bonus: 0 } });
    expect(split.A).toEqual({ real: 184, bonus: 184 }); // 368 net, mise moitié réel / moitié bonus
    expect(split.B).toEqual({ real: -150, bonus: -50 });
    expect(split.C).toEqual({ real: -200, bonus: 0 });
    const total = Object.values(split).reduce((t, x) => t + x.real + x.bonus, 0);
    expect(total + s.commission).toBe(0);
  });

  it("prévient 48 h puis 24 h avant l'échéance", () => {
    const now = new Date("2026-12-14T10:00:00Z");
    expect(bonusWarning({ status: "actif", expiresAt: "2026-12-17T10:00:00Z" }, now)).toBeNull();
    expect(bonusWarning({ status: "actif", expiresAt: "2026-12-16T09:00:00Z" }, now)).toMatch(/48 h/);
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
