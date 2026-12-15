import { describe, expect, it } from "vitest";
import { checkPersonal, cleanPersonalPhone } from "../src/index.ts";

const today = new Date(2026, 11, 15);

describe("informations personnelles", () => {
  it("téléphone +237 et 9 chiffres", () => {
    expect(cleanPersonalPhone("+237690000000")).toBe("+237690000000");
    expect(cleanPersonalPhone("690000000")).toBe("+237690000000");
    expect(cleanPersonalPhone("+237 690000000")).toBeNull();
    expect(cleanPersonalPhone("+23769000000")).toBeNull();
  });
  it("champs facultatifs, contrôlés s'ils sont remplis", () => {
    expect(checkPersonal({}, today)).toEqual({ value: { fullName: null, birthDate: null, phone: null, email: null } });
    expect(checkPersonal({ fullName: "  Jean-Paul   N'Dour ", birthDate: "1990-05-02", phone: "677777777", email: "Jean@Mail.com" }, today)).toEqual({
      value: { fullName: "Jean-Paul N'Dour", birthDate: "1990-05-02", phone: "+237677777777", email: "jean@mail.com" },
    });
    expect(checkPersonal({ birthDate: "2008-12-16" }, today)).toMatchObject({ error: expect.stringMatching(/18 ans/) });
    expect(checkPersonal({ birthDate: "2008-12-15" }, today)).toMatchObject({ value: { birthDate: "2008-12-15" } });
    expect(checkPersonal({ birthDate: "1990-02-30" }, today)).toMatchObject({ error: expect.stringMatching(/invalide/) });
    expect(checkPersonal({ email: "pas-un-mail" }, today)).toMatchObject({ error: expect.stringMatching(/e-mail/) });
    expect(checkPersonal({ fullName: "J3an" }, today)).toMatchObject({ error: expect.stringMatching(/Nom/) });
  });
});
