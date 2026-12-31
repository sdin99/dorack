// The live connections of open pages, by the session they belong to. One that
// is open goes on until it is closed here, whatever happens to the session.
const open = new Map<string, Set<() => void>>();

export function holdStream(session: string, end: () => void) {
  const all = open.get(session) ?? new Set();
  open.set(session, all.add(end));
  return () => { if (all.delete(end) && !all.size) open.delete(session); };
}

/** The page asks again right away, and is told then what it may still do. */
export function endStreams(sessions: string[]) {
  for (const id of sessions) for (const end of [...open.get(id) ?? []]) end();
}
