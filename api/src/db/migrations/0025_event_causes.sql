-- What may have caused an event is worked out while the minutes around it are
-- there, and stays as it was. Null: before this version, or not looked at yet.
ALTER TABLE monitoring.events ADD COLUMN causes jsonb;
--> statement-breakpoint
ALTER TABLE monitoring.events ADD COLUMN causes_at timestamptz;
--> statement-breakpoint
-- What a person says it was. Dorack never fills this in.
ALTER TABLE monitoring.events ADD COLUMN label text CHECK (label IN ('outage', 'planned'));
--> statement-breakpoint
-- The names in an event, to be found by: servers, programs and processes.
ALTER TABLE monitoring.events ADD COLUMN words text NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE FUNCTION monitoring.event_words() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.words := lower(concat_ws(E'\n', NEW.facts->>'name', NEW.facts->>'program',
    (SELECT string_agg(concat_ws(' ', o->>'name', o->>'program'), E'\n') FROM jsonb_array_elements(coalesce(NEW.facts->'others', '[]')) o),
    (SELECT string_agg(DISTINCT p->>'name', E'\n') FROM jsonb_array_elements(coalesce(NEW.kept->'processes', '[]')) one, jsonb_array_elements(one->'list') p)));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER event_words BEFORE INSERT OR UPDATE OF facts, kept ON monitoring.events
  FOR EACH ROW EXECUTE FUNCTION monitoring.event_words();
--> statement-breakpoint
UPDATE monitoring.events SET facts = facts;
