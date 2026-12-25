import type { TFunction } from "i18next";
import type { Messenger } from "@/lib/data-source/api";

// Only what Dorack can really send to. Mail is no brand, so its name is translated.
const names: Record<Messenger, string | null> = { discord: "Discord", telegram: "Telegram", teams: "Microsoft Teams", ntfy: "ntfy", mail: null, webhook: "Webhook" };
export const messengers = Object.keys(names) as Messenger[];
export const messengerName = (t: TFunction, kind: Messenger) => names[kind] ?? t("notify.mail.name");

const known = ["name", "address", "workflow", "retired", "token", "chat", "blocked", "busy", "host", "topic", "access", "url", "header", "to", "zone", "account", "sender", "smtp", "password", "login", "from", "recipient", "tls", "stranger", "absent", "moved", "certificate", "tags", "secret", "many", "missing", "gone", "forum", "rejected", "limited", "server", "unreachable", "timeout", "unreadable", "baseUrl"];
// These run anywhere and are set up by hand, so more can be wrong than with a messenger.
const own: Partial<Record<Messenger, Record<string, string>>> = {
  ntfy: { denied: "deniedTopic", again: "againToken", unreachable: "unreachableServer" },
  mail: { again: "againPassword", rejected: "rejectedMail", server: "serverMail", unreachable: "unreachableMail", timeout: "timeoutMail", limited: "limitedMail" },
  teams: { denied: "deniedWorkflow", absent: "absentWorkflow" },
  webhook: { denied: "deniedHeader", again: "againHeader", unreachable: "unreachableServer" },
};
/** The words for what went wrong with a channel. Some name the messenger, as `app`. Anything unknown is just a failed request. */
export const channelError = (code?: string | null, kind?: Messenger) => "notify.error." + (kind && code && own[kind]?.[code] || (code && known.includes(code) ? code : "failed"));
