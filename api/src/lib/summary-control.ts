import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { summaryControl } from "../db/schema.js";
import { summaryStatus } from "./summary-transport.js";
import type { Tx } from "./software-links.js";

// A missing control row is an outage, never permission to proceed.
export async function summaryState(tx: Pick<Tx, "select"> = db, lock?: "share" | "update") {
  const query = tx.select({ paused: summaryControl.paused, revision: summaryControl.revision,
    stopGeneration: summaryControl.stopGeneration })
    .from(summaryControl).where(eq(summaryControl.id, 1));
  const [state] = await (lock ? query.for(lock) : query);
  if (!state) throw new Error("Missing summary control");
  return state;
}

// Take the shared lock only at the decision point, after any inventory wait.
// A pause followed by a resume must also invalidate work already in flight.
export async function stillOpen(tx: Tx, revision: number) {
  const current = await summaryState(tx, "share");
  return summaryStatus() === "ready" && !current.paused && current.revision === revision;
}
