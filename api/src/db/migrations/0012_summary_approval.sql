-- Existing rows describe reads. A successful permission change must be
-- audited without changing last_used_at or counting as a read.
ALTER TABLE auth.summary_reads
  ADD COLUMN operation text NOT NULL DEFAULT 'read',
  ADD CONSTRAINT summary_reads_operation CHECK (
    operation = 'read' OR (operation = 'allow' AND reason = 'ok')
  );
