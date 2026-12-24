import { useTranslation } from "react-i18next";
import { programApi } from "../../../../api/src/lib/program-apis";
import { SOFTWARE } from "./node-detail-schema";

// What a check through a program's own API reads, and why it may not get there.
export function ProgramHint({ type }: { type: string }) {
  const { t } = useTranslation();
  const api = programApi(type);
  if (type === "mcp") return <p className="sw-hint">{t("mcpServer.reads")}</p>;
  if (!api) return null;
  return <p className="sw-hint">{t("sw.reads." + (api.models ? "models" : api.version ? "version" : "status"))}
    {api.local && " " + t("sw.reads.local", { name: SOFTWARE[type].name })}</p>;
}
