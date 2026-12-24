import { useTranslation } from "react-i18next";
import type { ReadState } from "@/lib/data-source/DorackData";

export function ReadNotice({ state, source }: {
  state: ReadState; source: "inventory" | "alerts";
}) {
  const { t, i18n } = useTranslation();
  if (!state.failed && !state.pending) return null;
  return <div className="read-notice" role={state.failed ? "alert" : "status"}
    data-testid={source + "-notice"}>
    <div>
      <strong>{t("readState." + source + (state.failed ? "Failed" : "Loading"))}</strong>
      {state.failed && state.updated > 0 && <small>{t("readState.last", {
        time: new Date(state.updated).toLocaleString(i18n.language),
      })}</small>}
    </div>
    {state.failed && <button type="button" disabled={state.fetching} onClick={state.retry}>
      {t(state.fetching ? "readState.retrying" : "readState.retry")}
    </button>}
  </div>;
}
