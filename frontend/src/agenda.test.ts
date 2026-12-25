import { describe, it, expect } from "vitest";
import { addDays, agendaDates, initialAgenda } from "./agenda.ts";

describe("agenda dates", () => {
  it("crosses month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("shows the Sunday-to-Saturday week around a date", () => {
    const week = agendaDates("week", "2026-12-30");
    expect([week[0], week[6], week.length]).toEqual(["2026-12-27", "2027-01-02", 7]);
    expect(agendaDates("day", "2026-12-30")).toEqual(["2026-12-30"]);
  });

  it("opens on today when the URL's range covers it", () => {
    const today = "2026-12-26";
    expect(initialAgenda(undefined, undefined, today)).toEqual({ view: "week", anchor: today });
    expect(initialAgenda("2026-12-01", "2027-01-01", today)).toEqual({ view: "week", anchor: today });
    expect(initialAgenda("2027-01-03", "2027-01-10", today)).toEqual({ view: "week", anchor: "2027-01-03" });
    expect(initialAgenda("2026-12-29", "2026-12-30", today)).toEqual({ view: "day", anchor: "2026-12-29" });
  });
});
