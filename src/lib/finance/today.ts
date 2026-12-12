// "Hoje" no fuso do produto. `toISOString()` usa UTC e, a partir das 21h no
// Recife, já devolveria o dia (ou o mês) seguinte.
export const APP_TIME_ZONE = "America/Recife";

// yyyy-MM-dd
export function todayISO(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: APP_TIME_ZONE });
}

// yyyy-MM
export function currentMonthISO(now: Date = new Date()): string {
  return todayISO(now).slice(0, 7);
}
