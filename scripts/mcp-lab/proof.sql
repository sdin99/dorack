-- Applied after registration.sql, to an empty, isolated proof project only.
CREATE TABLE enrollment.proof_policy (
  id integer PRIMARY KEY CHECK (id = 1),
  issuance_version integer NOT NULL CHECK (issuance_version > 0),
  issuer_hash text NOT NULL CHECK (issuer_hash ~ '^[0-9a-f]{64}$')
);
CREATE TABLE enrollment.challenges (
  id uuid PRIMARY KEY, installation uuid NOT NULL,
  generation integer NOT NULL, epoch integer NOT NULL,
  nonce_hash text NOT NULL UNIQUE, csr_hash text NOT NULL,
  issued timestamptz NOT NULL DEFAULT statement_timestamp(),
  deadline timestamptz NOT NULL DEFAULT statement_timestamp() + interval '60 seconds',
  consumed timestamptz, attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  CHECK (deadline <= issued + interval '60 seconds')
);
CREATE INDEX challenges_issued ON enrollment.challenges (issued);
ALTER TABLE enrollment.requests
  ADD FOREIGN KEY (id) REFERENCES enrollment.challenges(id),
  ADD COLUMN proof_version integer NOT NULL CHECK (proof_version = 1),
  ADD COLUMN csr_der bytea NOT NULL CHECK (octet_length(csr_der) BETWEEN 1 AND 4096),
  ADD COLUMN csr_hash text NOT NULL CHECK (csr_hash = encode(sha256(csr_der), 'hex')),
  ADD COLUMN issuer_hash text NOT NULL CHECK (issuer_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN issuance_version integer NOT NULL;
CREATE FUNCTION enrollment.keep_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable enrollment evidence';
END $$;
CREATE TRIGGER keep_evidence BEFORE UPDATE OF id, installation, peer, generation, epoch,
  started, proof_version, csr_der, csr_hash, issuer_hash, issuance_version ON enrollment.requests
  FOR EACH ROW EXECUTE FUNCTION enrollment.keep_evidence();
