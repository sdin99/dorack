// /api/events — long-lived SSE stream broadcasting app events to the
// connected client (UI). Each browser tab opens one EventSource; chokidar
// emits → eventBus → this handler writes to the stream → React Query
// invalidations in the client.
//
// Auth: mounted under /api/* which already runs requireAuth. EventSource
// sends the session cookie automatically (same-origin).

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { eventBus, type DorackEvent } from "../events.js";
import { sessionLives } from "../lib/session.js";
import { holdStream } from "../lib/streams.js";

export const eventsRoutes = new Hono();

eventsRoutes.get("/", (c) => {
  // nginx holds a response back until its buffer fills, unless told not to.
  c.header("X-Accel-Buffering", "no");
  const session = c.get("session");
  return streamSSE(c, async (stream) => {
    const onEvent = (ev: DorackEvent) => {
      // Fire-and-forget — Hono buffers writes; awaiting here would block
      // the emitter's other listeners.
      stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) }).catch(() => {});
    };
    eventBus.on("event", onEvent);

    // Until the client aborts, or the session is over or may do something else
    // now. The page then connects again by itself.
    let end = () => {};
    const over = new Promise<void>(resolve => { end = resolve; });
    const release = holdStream(session, () => { stream.abort(); end(); });
    // It may have ended just before that, or from the command line, or by its age.
    const check = () => sessionLives(session).then(lives => { if (!lives) { stream.abort(); end(); } }, () => {});
    void check();

    // Heartbeat — keeps proxies (Cloudflare, Traefik) from idling out the
    // connection. Also lets the client notice silent disconnects.
    const hb = setInterval(() => {
      stream.writeSSE({ event: "ping", data: "" }).catch(() => {});
      void check();
    }, 25_000);

    stream.onAbort(() => {
      eventBus.off("event", onEvent);
      clearInterval(hb);
      release();
      end();
    });

    // Tell the client we're alive. The client uses this to do a full
    // invalidate-on-reconnect — anything missed during the disconnect
    // window gets refetched naturally.
    await stream.writeSSE({
      event: "connected",
      data: JSON.stringify({ at: new Date().toISOString() }),
    });

    // Hono returns from streamSSE when this promise resolves; an unresolving
    // promise is the idiomatic way to hold the connection open.
    await over;
  });
});
