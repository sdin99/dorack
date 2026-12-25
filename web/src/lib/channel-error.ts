const known = ["name", "address", "tags", "secret", "many", "missing", "gone", "forum", "rejected", "limited", "server", "unreachable", "timeout", "unreadable", "baseUrl"];
/** The words for what went wrong with a channel. Anything unknown is just a failed request. */
export const channelError = (code?: string | null) => "notify.error." + (code && known.includes(code) ? code : "failed");
