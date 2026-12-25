import type { Messenger } from "@/lib/data-source/api";

export const messengerNames: Record<Messenger, string> = { discord: "Discord", telegram: "Telegram" };

const known = ["name", "address", "token", "chat", "blocked", "busy", "tags", "secret", "many", "missing", "gone", "forum", "rejected", "limited", "server", "unreachable", "timeout", "unreadable", "baseUrl"];
/** The words for what went wrong with a channel. Some name the messenger, as `app`. Anything unknown is just a failed request. */
export const channelError = (code?: string | null) => "notify.error." + (code && known.includes(code) ? code : "failed");
