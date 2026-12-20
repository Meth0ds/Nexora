import { it, expect } from "vitest";
import { profileIdentity, readMapping } from "./import-profile";
const sheet = {
  sheet: null,
  separator: ";",
  headers: ["Fecha", "Concepto", "Importe"],
};
it("reutiliza un formato solo en el mismo origen y detecta cambios de columna o separador", async () => {
  const identity = await profileIdentity("a", "C:/tpv/abril.csv", sheet);
  expect(await profileIdentity("a", "C:\\tpv\\mayo.CSV", sheet)).toEqual(
    identity,
  );
  expect(identity.key).not.toContain("tpv");
  expect((await profileIdentity("b", "C:/tpv/abril.csv", sheet)).key).not.toBe(
    identity.key,
  );
  expect((await profileIdentity("a", "C:/otro/abril.csv", sheet)).key).not.toBe(
    identity.key,
  );
  const raw = JSON.stringify({
    format: identity.signature,
    mapping: { date: 0, concept: 1, amount: 2 },
  });
  expect(readMapping(raw, identity.signature, 3)?.amount).toBe(2);
  for (const change of [
    { separator: "," },
    { headers: [...sheet.headers].reverse() },
  ]) {
    const next = await profileIdentity("a", "C:/tpv/mayo.csv", {
      ...sheet,
      ...change,
    });
    expect(next.key).toBe(identity.key);
    expect(readMapping(raw, next.signature, 3)).toBeNull();
  }
});
it("descarta columnas inexistentes, unidades y formatos inválidos", () => {
  for (const mapping of [
    { amount: 3 },
    { amount: -1 },
    { date_format: "bad" },
    { cents: "false" },
  ]) {
    expect(
      readMapping(JSON.stringify({ format: "x", mapping }), "x", 3),
    ).toBeNull();
  }
});
