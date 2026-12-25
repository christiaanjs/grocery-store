// Date ranges for the phone-sized meal plan.
import { localDateStr } from "./hooks/useUrlState.ts";

export type AgendaView = "day" | "week";

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}

/** The dates on screen. Weeks start on Sunday, as the desktop calendar's do. */
export function agendaDates(view: AgendaView, anchor: string): string[] {
  if (view === "day") return [anchor];
  const start = addDays(anchor, -new Date(`${anchor}T00:00:00`).getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** What to show for a URL's range (`to` is exclusive): today if it covers today. */
export function initialAgenda(from: string | undefined, to: string | undefined, today: string): { view: AgendaView; anchor: string } {
  if (!from) return { view: "week", anchor: today };
  const view = to === addDays(from, 1) ? "day" : "week";
  const coversToday = from <= today && (!to || today < to);
  return { view, anchor: coversToday ? today : from };
}
