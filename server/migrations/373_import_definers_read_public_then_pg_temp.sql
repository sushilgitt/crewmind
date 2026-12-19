-- Every import definer reads public, then pg_temp last — the rule migration
-- 289's test holds every security definer to (definer-search-path.test.ts).
-- 370 and 372 wrote `set search_path = public` on the functions they made or
-- made again, which leaves pg_temp first by Postgres's own rule: a temporary
-- table the session made could stand in for a table in public. Nothing in
-- them changes; only their path.
alter function import_file_end(uuid) set search_path = public, pg_temp;
alter function import_file_touch(uuid, jsonb) set search_path = public, pg_temp;
alter function import_files_lapse() set search_path = public, pg_temp;
alter function import_lapsed_where(uuid) set search_path = public, pg_temp;
alter function import_logged(uuid, text) set search_path = public, pg_temp;
alter function import_report_add(uuid, jsonb) set search_path = public, pg_temp;
alter function import_taken_add(uuid, integer[]) set search_path = public, pg_temp;
alter function imports_here() set search_path = public, pg_temp;
alter function linear_import_claim() set search_path = public, pg_temp;
alter function linear_import_finish(uuid, text) set search_path = public, pg_temp;
alter function linear_import_stop(uuid) set search_path = public, pg_temp;
alter function linear_imports_clear() set search_path = public, pg_temp;
alter function project_importing(uuid) set search_path = public, pg_temp;
