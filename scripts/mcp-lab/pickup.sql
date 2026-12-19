-- Only loaded by the disposable pickup project, after issuer.sql.
BEGIN;
CREATE SCHEMA pickup;
REVOKE ALL ON SCHEMA pickup FROM PUBLIC;
CREATE TABLE pickup.tickets (
  request_id uuid PRIMARY KEY REFERENCES enrollment.requests(id),
  ticket_hash text UNIQUE NOT NULL CHECK (ticket_hash ~ '^[0-9a-f]{64}$')
);
CREATE TABLE pickup.challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES pickup.tickets(request_id),
  nonce_hash text UNIQUE NOT NULL CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  leaf text NOT NULL REFERENCES signing.results(leaf),
  issued timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline_ms bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed timestamptz,
  CHECK (deadline_ms <= floor(extract(epoch FROM issued)*1000)+60000)
);
CREATE INDEX pickup_by_request ON pickup.challenges(request_id);
CREATE INDEX pickup_recent ON pickup.challenges(issued);
-- Permission to release is not proof that the peer received the bytes.
CREATE TABLE pickup.releases (
  challenge_id uuid PRIMARY KEY REFERENCES pickup.challenges(id),
  allowed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT USAGE ON SCHEMA pickup TO registration_app;
GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA pickup TO registration_app;
GRANT UPDATE(attempts,consumed) ON pickup.challenges TO registration_app;
COMMIT;
