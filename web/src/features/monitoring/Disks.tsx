import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GuideLink } from "@/components/GuideLink";
import type { Disk } from "@/lib/data-source/api";
import { isHigh, Level, percent, useSizes, useWhen } from "./parts";

const MOST = 5;
/** Closed to services by systemd. Anything else that an agent cannot see was mounted after it started. */
const CLOSED = /^\/(home|root|run\/user)(\/|$)/;
/** "D: Photos" on Windows, a path everywhere else. */
export const diskName = ({ path, label }: Pick<Disk, "path" | "label">) => /^[a-z]:$/i.test(path) && label ? path + " " + label : path;

/** Every disk of a server, the fullest first. How full they are changes too slowly for a line over an hour. */
export function Disks({ disks, older }: { disks: Disk[]; older: boolean }) {
  const { t } = useTranslation(), { date } = useWhen(), { size } = useSizes(), [all, setAll] = useState(false), shown = all || disks.length <= MOST ? disks : disks.slice(0, MOST - 1);
  const said = ({ path, state, goneSince, left, total }: Disk) => goneSince ? t("monitoring.disks.gone", { date: date(goneSince) }) : state ? t("monitoring.disks." + (state === "hidden" && !CLOSED.test(path) ? "restart" : state))
    : left !== null && total !== null ? t("monitoring.disks.left", { left: size(left), total: size(total) }) : "";
  return <section className="mon-disks" data-testid="disks">
    <h3>{t("usage.names.disk")}<span>{t("monitoring.disks.count", { count: disks.filter(disk => !disk.goneSince).length })}</span></h3>
    <ul>{shown.map(disk => <li key={disk.path} data-high={isHigh(disk.used) || undefined} data-off={disk.used === null || undefined}>
      <div><b>{diskName(disk) || t("monitoring.disks.system")}</b><span>{said(disk)}</span>{disk.used !== null && <strong>{percent(disk.used)}</strong>}</div>
      {disk.used !== null && <Level value={disk.used} />}
      {disk.fullAt && <p>{t("monitoring.why.full", { date: date(disk.fullAt) })}</p>}
    </li>)}</ul>
    {shown.length < disks.length && <button type="button" className="mon-link" onClick={() => setAll(true)}>{t("monitoring.more", { count: disks.length - shown.length })}</button>}
    {disks.some(disk => disk.state === "hidden" && CLOSED.test(disk.path)) && <p className="mon-note"><GuideLink page={{ ko: "agent/#home-디스크-수집", en: "agent/#collecting-home" }} text={t("monitoring.disks.howTo")} /></p>}
    {older && <p className="mon-note">{t("monitoring.disks.older")}</p>}
  </section>;
}
