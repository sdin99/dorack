-- Events, reports and agent snapshots outlive the seven-day process history.
-- Preserve readings and collection settings, but drop their duplicate lists.
UPDATE monitoring.events SET kept = kept - 'processes' WHERE kept ? 'processes';
--> statement-breakpoint
UPDATE monitoring.agents SET report = report #- '{processes,top}' WHERE report->'processes' ? 'top';
--> statement-breakpoint
UPDATE monitoring.reports AS r SET content = jsonb_set(content, '{changes}', (
  SELECT jsonb_agg(item - 'top' ORDER BY n)
  FROM jsonb_array_elements(r.content->'changes') WITH ORDINALITY AS changes(item, n)
)) WHERE jsonb_path_exists(content, '$.changes[*].top');
--> statement-breakpoint
DELETE FROM monitoring.processes WHERE at <= now() - interval '168 hours';
