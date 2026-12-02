import { describe, expect, it } from "vitest";
import { countPasses, emptyReady, isExpired, markReady, playersToStart, readyDeadline, removeFromReady } from "../src/ready.ts";

const T0 = new Date("2026-12-02T10:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const seats = ["A", "B", "C"];

describe("statut prêt", () => {
  it("lance la manche dès que tous les joueurs sont prêts", () => {
    let s = markReady(emptyReady(), "A", T0);
    expect(readyDeadline(s)).toBe(at(30).toISOString());
    s = markReady(s, "B", at(5));
    expect(playersToStart(s, seats, seats, at(6))).toBeNull();
    s = markReady(s, "C", at(10));
    expect(playersToStart(s, seats, seats, at(10))).toEqual(["A", "B", "C"]);
    expect(s.since).toBe(T0.toISOString());
  });

  it("au bout de 30 s, la manche part sans les joueurs non prêts", () => {
    let s = markReady(emptyReady(), "B", T0);
    s = markReady(s, "A", at(3));
    expect(playersToStart(s, seats, seats, at(29))).toBeNull();
    expect(isExpired(s, at(31))).toBe(true);
    expect(playersToStart(s, seats, seats, at(31))).toEqual(["A", "B"]);
  });

  it("attend un 2e joueur prêt même après 30 s, puis part aussitôt", () => {
    let s = markReady(emptyReady(), "A", T0);
    expect(playersToStart(s, seats, seats, at(40))).toBeNull();
    s = { ...s, expired: true };
    s = markReady(s, "C", at(60));
    expect(playersToStart(s, seats, seats, at(60))).toEqual(["A", "C"]);
  });

  it("un joueur sans assez de crédits ne bloque pas le départ", () => {
    let s = markReady(emptyReady(), "A", T0);
    s = markReady(s, "B", T0);
    expect(playersToStart(s, seats, ["A", "B"], T0)).toEqual(["A", "B"]);
  });

  it("quitter la table retire le statut prêt", () => {
    let s = markReady(emptyReady({ A: 2 }), "A", T0);
    s = removeFromReady(s, "A");
    expect(s).toEqual(emptyReady());
  });
});

describe("manches passées", () => {
  it("compte les manches passées de suite et remet à zéro quand le joueur joue", () => {
    const r = countPasses({ B: 1 }, ["A", "B", "C"], ["A", "B"]);
    expect(r).toEqual({ seats: ["A", "B", "C"], passes: { C: 1 }, sitOut: ["C"], removed: [] });
  });

  it("retire le joueur au début de la 4e manche après 3 manches passées", () => {
    let passes: Record<string, number> = {};
    for (let i = 0; i < 3; i++) {
      const r = countPasses(passes, seats, ["A", "B"]);
      expect(r.removed).toEqual([]);
      passes = r.passes;
    }
    expect(passes).toEqual({ C: 3 });
    const fourth = countPasses(passes, seats, ["A", "B"]);
    expect(fourth.removed).toEqual(["C"]);
    expect(fourth.seats).toEqual(["A", "B"]);
    expect(fourth.passes).toEqual({});
  });
});
