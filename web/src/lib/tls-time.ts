import type { TFunction } from "i18next";

export function timeLeft(ms: number, t: TFunction) {
  if (ms < 60_000) return t("tls.soon");
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return t("tls.days", { count: Math.floor(hours / 24) });
  if (!hours) return t("tls.minutes", { count: minutes });
  return t("tls.hours", { hours, minutes: String(minutes % 60).padStart(2, "0") });
}
