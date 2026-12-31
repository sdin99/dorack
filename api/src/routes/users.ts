// The accounts, for admins: who there is, what they may do, a link to choose a
// password with, and what everybody did.
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { GROUPS, note, peopleInActivity, readActivity } from "../lib/activity.js";
import { isRole } from "../lib/access.js";
import { addUser, changeUser, deleteUser, findUser, listUsers, newLink, userName } from "../lib/accounts.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { reauth } from "../lib/reauth.js";
import { destroyAllSessions } from "../lib/session.js";
import { turnOff } from "../lib/two-factor.js";

export const usersRoutes = new Hono();
usersRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
const id = "{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}";
const STATUS = { role: 403, self: 409, missing: 404, taken: 409, suspended: 409 } as const;
const refused = (c: Context, error: keyof typeof STATUS) => c.json({ error }, STATUS[error]);
const bodyOf = async (c: Context) => (await c.req.json().catch(() => null) ?? {}) as Record<string, unknown>;

/** What gives or takes the rights of an admin needs the password again, or a borrowed session would be enough for it. */
async function confirmed(c: Context, password: unknown) {
  const asked = await reauth(c.get("user").id, password);
  return asked === "ok" ? null : asked === "limited" ? c.json({ error: "limited" }, 429) : c.json({ error: "password" }, 403);
}

usersRoutes.get("/", async c => c.json({ me: c.get("user").id, users: await listUsers() }));

usersRoutes.get("/activity", async c => {
  const { user, group, before } = c.req.query(), known = GROUPS.find(one => one === group);
  if (user && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(user) || group && !known || before && !/^[1-9]\d{0,14}$/.test(before)) return c.json({ error: "invalid" }, 400);
  const [found, people] = await Promise.all([readActivity({ user, group: known, before: before ? Number(before) : undefined }), before ? undefined : peopleInActivity()]);
  return c.json({ ...found, people });
});

usersRoutes.post("/", async c => {
  const { username, role, password } = await bodyOf(c), name = userName(username);
  if (!name) return c.json({ error: "username" }, 400);
  if (!isRole(role)) return c.json({ error: "invalid" }, 400);
  const no = role === "admin" && await confirmed(c, password);
  if (no) return no;
  const made = await addUser(getCookie(c, SESSION_COOKIE)!, name, role);
  if (typeof made === "string") return refused(c, made);
  note(c, "user.add", name, { role });
  return c.json({ id: made.user.id, token: made.token, expiresAt: made.expiresAt }, 201);
});

usersRoutes.patch(`/:id${id}`, async c => {
  const { role, suspended, password } = await bodyOf(c), uid = c.req.param("id");
  if (role !== undefined && !isRole(role) || suspended !== undefined && typeof suspended !== "boolean" || role === undefined && suspended === undefined) return c.json({ error: "invalid" }, 400);
  const before = await findUser(uid);
  if (!before) return refused(c, "missing");
  // To make somebody an admin, and to let one in again.
  const no = (role ?? before.role) === "admin" && (role !== undefined && before.role !== "admin" || suspended === false && before.suspendedAt) && await confirmed(c, password);
  if (no) return no;
  const done = await changeUser(getCookie(c, SESSION_COOKIE)!, uid, { role, suspended });
  if (typeof done === "string") return refused(c, done);
  if (role !== undefined && role !== done.user.role) note(c, "user.role", done.user.username, { role });
  if (suspended !== undefined && suspended !== !!done.user.suspendedAt) note(c, suspended ? "user.suspend" : "user.resume", done.user.username);
  return c.json({ ok: true });
});

usersRoutes.post(`/:id${id}/:action`, async c => {
  const uid = c.req.param("id"), action = c.req.param("action"), cookie = getCookie(c, SESSION_COOKIE)!;
  if (!["link", "sign-out", "two-factor-off", "delete"].includes(action)) return c.json({ error: "not_found" }, 404);
  const user = await findUser(uid), { password } = await bodyOf(c);
  if (!user) return refused(c, "missing");
  if (uid === c.get("user").id) return refused(c, "self");
  const no = (action === "delete" || action === "two-factor-off" || action === "link" && user.role === "admin") && await confirmed(c, password);
  if (no) return no;
  if (action === "link") {
    const made = await newLink(cookie, uid);
    if (typeof made === "string") return refused(c, made);
    note(c, "user.link", user.username);
    return c.json({ token: made.token, expiresAt: made.expiresAt });
  }
  if (action === "delete") {
    const done = await deleteUser(cookie, uid);
    if (typeof done === "string") return refused(c, done);
    note(c, "user.delete", user.username);
  } else if (action === "sign-out") {
    if (await destroyAllSessions(uid)) note(c, "user.sign-out", user.username);
  } else if (await turnOff(uid)) {
    await destroyAllSessions(uid);
    note(c, "user.two-factor-off", user.username);
  }
  return c.json({ ok: true });
});
