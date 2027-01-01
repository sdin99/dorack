import { useTranslation } from "react-i18next";
import type { EventDetail } from "@/lib/data-source/api";
import { useEventText } from "./event-text";
import { useSizes, useWhen } from "./parts";
import { MINUTE } from "./range";
import { useSpell } from "./RangePicker";
import { recordOf } from "./record";
import { RecordDialog } from "./RecordDialog";

export function EventRunbook({ event, onClose, onSaved }: { event: EventDetail; onClose: () => void; onSaved: (id: string) => void }) {
  const { t, i18n } = useTranslation(), text = useEventText(), { clock } = useWhen(), { memoryOf } = useSizes(), spell = useSpell();
  const start = () => recordOf(t, event, text, { clock, memoryOf, span: event.to === null || event.to - event.from < MINUTE ? spell({ from: event.from, to: event.from + 1 }) : spell({ from: event.from, to: event.to }),
    day: new Date(event.from).toLocaleDateString(i18n.language, { month: "short", day: "numeric" }), zone: new Intl.DateTimeFormat(i18n.language, { timeZoneName: "short" }).formatToParts(event.from).find(part => part.type === "timeZoneName")?.value ?? "" });
  return <RecordDialog heading={t("monitoring.record.open")} start={start} category="postmortem" meta={{ event: event.id }} onClose={onClose} onSaved={onSaved} />;
}
