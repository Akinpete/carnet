/** "SAMEDI 22 NOV": dates are shown in French, in the mono label style. */
export function frenchDayLabel(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "short",
    timeZone,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month").replace(".", "")}`.toUpperCase();
}

/** Today as YYYY-MM-DD in the learner's time zone (the journal's day). */
export function isoDay(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(date);
}

/** "Mardi 13 octobre": a journal page's title, from YYYY-MM-DD. */
export function frenchLongDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const s = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
