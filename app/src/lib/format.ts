// Display helpers. All calculations happen in the database; these only format.
export const TZ_DEFAULT = "Europe/Paris";

export function fmtMinutes(min: number | null | undefined, opts: { zero?: string; sign?: boolean } = {}): string {
  if (min == null || Number.isNaN(min)) return "–";
  const m = Math.round(min);
  if (m === 0) return opts.zero ?? "0 h 00";
  const sign = m < 0 ? "-" : opts.sign ? "+" : "";
  const a = Math.abs(m);
  return `${sign}${Math.floor(a / 60)} h ${String(a % 60).padStart(2, "0")}`;
}

/** Decimal hours for exports (payroll tools expect 7,50 rather than 7 h 30). */
export function decimalHours(min: number | null | undefined): string {
  if (min == null) return "";
  return (Math.round(min) / 60).toFixed(2).replace(".", ",");
}

export function fmtTime(iso: string | null | undefined, tz = TZ_DEFAULT): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: tz });
}
export function fmtDateTime(iso: string | null | undefined, tz = TZ_DEFAULT): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: tz });
}
export function fmtDay(day: string, style: "short" | "long" = "short"): string {
  const d = parseDay(day);
  return d.toLocaleDateString("fr-FR", style === "long"
    ? { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
    : { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
}

/** "YYYY-MM-DD" handled as a calendar date (UTC midnight), never shifted by the browser time zone. */
export function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function addDays(day: string, n: number): string {
  const d = parseDay(day); d.setUTCDate(d.getUTCDate() + n); return toDay(d);
}
/** Today's calendar date in a time zone (not the UTC date). */
export function todayIn(tz = TZ_DEFAULT, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const from = toDay(new Date(Date.UTC(y, m - 1, 1)));
  const to = toDay(new Date(Date.UTC(y, m, 0)));
  return { from, to };
}
export function weekRange(day: string): { from: string; to: string } {
  const d = parseDay(day); const iso = (d.getUTCDay() + 6) % 7;
  const from = addDays(day, -iso); return { from, to: addDays(from, 6) };
}
export function fmtMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
}
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7);
}
/** Local wall-clock time in tz -> ISO instant (DST aware). Used for correction forms. */
export function localToIso(day: string, time: string, tz = TZ_DEFAULT): string {
  const [y, mo, d] = day.split("-").map(Number); const [h, mi] = time.split(":").map(Number);
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(guess)).map(p => [p.type, p.value]));
    const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
    const diff = Date.UTC(y, mo - 1, d, h, mi) - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess).toISOString();
}
export const personName = (p: { full_name?: string | null; email?: string | null } | undefined | null) =>
  (p?.full_name || p?.email || "—");
