// For someone who cannot sign in but can run commands on the server:
//   node dist/cli/account.js disable-2fa [username]
//   node dist/cli/account.js reset-password [username]
// Both sign the user out everywhere. Nodes, runbooks and connections stay.
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { env } from "../lib/env.js";
import { hashPassword } from "../lib/password.js";
import { destroyAllSessions } from "../lib/session.js";
import { turnOff, twoFactorOf } from "../lib/two-factor.js";

const [action, username = env.ADMIN_USERNAME, ...rest] = process.argv.slice(2);

async function run() {
  if ((action !== "disable-2fa" && action !== "reset-password") || rest.length) {
    console.error("Usage: node dist/cli/account.js disable-2fa|reset-password [username]");
    return 2;
  }
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.username, username));
  if (!user) {
    const names = await db.select({ username: users.username }).from(users);
    console.error(`No user named "${username}". Users: ${names.map(row => row.username).join(", ") || "none"}`);
    return 1;
  }
  if (action === "disable-2fa") {
    if (!await turnOff(user.id)) {
      console.log(`Two-factor authentication is already off for ${username}.`);
      return 0;
    }
    console.log(`Two-factor authentication is off for ${username}. Sign in with the password alone.`);
  } else {
    const password = randomBytes(18).toString("base64url");
    await db.update(users).set({ passwordHash: hashPassword(password) }).where(eq(users.id, user.id));
    console.log(`New password for ${username}: ${password}\nIt is not shown again. Change it under Settings > Account.`);
    if (await twoFactorOf(user.id)) console.log("Two-factor authentication is still on. To turn it off, run disable-2fa.");
  }
  await destroyAllSessions(user.id);
  return 0;
}

process.exit(await run());
