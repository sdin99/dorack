import { useTranslation } from "react-i18next";
import { fromNow } from "@/i18n/units";
import { useNow } from "@/lib/use-now";

// Live-ticking age label. Isolated so only this span re-renders each second,
// not the whole detail panel.
export function HealthAge({ iso }: { iso: string }) {
  const { i18n } = useTranslation();
  const seconds = Math.floor((useNow() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const [size, unit]: [number, "day" | "hour" | "minute" | "second"] = seconds >= 86400 ? [86400, "day"] : seconds >= 3600 ? [3600, "hour"]
    : seconds >= 60 ? [60, "minute"] : [1, "second"];
  return <time dateTime={iso} title={new Date(iso).toLocaleString(i18n.language)}>{fromNow(i18n.language, -Math.floor(seconds / size), unit, { style: "narrow", numeric: "auto" })}</time>;
}
