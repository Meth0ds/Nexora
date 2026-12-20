import { isBookDate } from "./money";
import type { DevicePreferences } from "./device-preferences";

export function recordingContext(input: {
  selected: string;
  day: string;
  today: string;
  previous: string;
  opening: string;
  preference: DevicePreferences["entryDate"];
}) {
  const valid = (date: string) => isBookDate(date) && date >= input.opening;
  if (valid(input.selected))
    return { date: input.selected, source: "Fecha elegida" };
  if (input.preference === "last" && valid(input.previous))
    return { date: input.previous, source: "Último registro" };
  if (input.preference === "current" && valid(input.day))
    return { date: input.day, source: "Vista por día" };
  return input.opening > input.today
    ? { date: input.opening, source: "Apertura" }
    : { date: input.today, source: "Hoy" };
}
