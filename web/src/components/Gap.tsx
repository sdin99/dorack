import { useTranslation } from "react-i18next";
import { gap } from "@/i18n/units";

/** Between two sentences: a space, or nothing in Japanese and Chinese. */
export function Gap() {
  const { i18n } = useTranslation();
  return <>{gap(i18n.language)}</>;
}
