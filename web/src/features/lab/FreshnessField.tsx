import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { useSorack } from "@/lib/data-source/SorackData";

// Zero inherits the installation default and is omitted from the saved probe.
export function FreshnessField({ value, interval = 0, onChange }: {
  value: number; interval?: number; onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  const { collector } = useSorack();
  const sweep = collector?.intervalMs || 30000;
  const inherited = collector?.freshnessMultiplier ?? 2;
  const period = Math.max(1, Math.ceil((interval - Math.min(500, sweep / 10)) / sweep)) * sweep;
  return <div className="freshness-field">
    <span>{t("health.validity")}</span>
    <Dropdown ariaLabel={t("health.validity")} value={String(value)}
      options={[0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => {
        const multiple = n || inherited;
        const duration = t("sw.seconds", { count: multiple * period / 1000 });
        return { value: String(n), label: t(n ? "health.custom" : "health.inherit", { multiple, duration }) };
      })}
      onChange={v => onChange(Number(v))} />
  </div>;
}
