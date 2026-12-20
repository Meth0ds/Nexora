import { expect, it } from "vitest";
import { recordingContext } from "./recording-context";
import { entryKeys, saveKey } from "./platform";

const dates = {
  today: "2026-12-19",
  previous: "2026-12-16",
  selected: "2026-12-17",
  day: "2026-12-18",
  opening: "2026-12-01",
};
it.each(["today", "current", "last"] as const)(
  "la elección explícita prevalece sobre %s",
  (preference) => {
    expect(recordingContext({ ...dates, preference }).date).toBe(
      dates.selected,
    );
  },
);
it("descarta fechas anteriores a la apertura y días inexistentes", () => {
  expect(
    recordingContext({
      ...dates,
      selected: "2026-11-30",
      previous: "2026-02-30",
      preference: "last",
    }).date,
  ).toBe(dates.today);
  expect(
    recordingContext({ ...dates, opening: "2027-01-01", preference: "current" })
      .date,
  ).toBe("2027-01-01");
});
it("restaura la preferencia al quitar la elección", () => {
  const base = { ...dates, selected: "" };
  expect(recordingContext({ ...base, preference: "last" }).date).toBe(
    dates.previous,
  );
  expect(recordingContext({ ...base, preference: "current" }).date).toBe(
    dates.day,
  );
});
it.each([true, false])("los atajos coinciden con la ayuda (Mac %s)", (mac) => {
  const event = {
    key: "Enter",
    ctrlKey: !mac,
    metaKey: mac,
    altKey: false,
    shiftKey: false,
  };
  expect(saveKey(event, mac)).toBe("save");
  expect(saveKey({ ...event, shiftKey: true }, mac)).toBe("again");
  expect(saveKey({ ...event, altKey: true }, mac)).toBeNull();
  expect(saveKey(event, !mac)).toBeNull();
  expect(entryKeys({ incomeKey: "i", expenseKey: "g" }, mac).expense).toMatch(
    /G$/,
  );
});
