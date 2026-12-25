// Prints the settings of a new installation:
//   docker compose run --rm init >> .env
import { randomBytes } from "node:crypto";

if (process.env.POSTGRES_PASSWORD) {
  // New secrets would lock the existing database and stored tokens.
  console.error(".env already has settings. Nothing was added.");
  process.exitCode = 1;
} else if (process.stdout.isTTY) {
  console.error("Save the settings to a file: docker compose run --rm init >> .env");
  process.exitCode = 2;
} else {
  process.stdout.write(`# Secrets of this installation. Keep a copy with your backups.
POSTGRES_PASSWORD=${randomBytes(32).toString("hex")}
DORACK_AUTH_SECRET=${randomBytes(48).toString("base64")}
DORACK_GIT_TOKEN_KEY=${randomBytes(32).toString("base64")}

# First sign-in. Later changes here have no effect.
DORACK_ADMIN_USERNAME=admin
DORACK_ADMIN_PASSWORD=${randomBytes(18).toString("base64url")}

# Set this to true once Dorack is opened over HTTPS.
DORACK_COOKIE_SECURE=false

# Address and port on this computer. Settings: https://dorack.dev/docs/compose/
# DORACK_BIND_ADDRESS=127.0.0.1
# DORACK_BIND_PORT=18301
`);
  // Not on stdout, which goes to .env.
  console.error(`Next: docker compose up -d --wait
Dorack opens on this server only. From another computer: https://dorack.dev/docs/#2-sign-in`);
}
