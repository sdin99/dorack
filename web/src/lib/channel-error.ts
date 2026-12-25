import type { Messenger } from "@/lib/data-source/api";

export const messengerNames: Record<Messenger, string> = { discord: "Discord", telegram: "Telegram", ntfy: "ntfy", webhook: "Webhook" };

const known = ["name", "address", "token", "chat", "blocked", "busy", "host", "topic", "access", "url", "header", "stranger", "absent", "moved", "certificate", "tags", "secret", "many", "missing", "gone", "forum", "rejected", "limited", "server", "unreachable", "timeout", "unreadable", "baseUrl"];
// These run anywhere and are set up by hand, so more can be wrong than with a messenger.
const own: Partial<Record<Messenger, Record<string, string>>> = {
  ntfy: { denied: "deniedTopic", again: "againToken", unreachable: "unreachableServer" },
  webhook: { denied: "deniedHeader", again: "againHeader", unreachable: "unreachableServer" },
};
/** The words for what went wrong with a channel. Some name the messenger, as `app`. Anything unknown is just a failed request. */
export const channelError = (code?: string | null, kind?: Messenger) => "notify.error." + (kind && code && own[kind]?.[code] || (code && known.includes(code) ? code : "failed"));
