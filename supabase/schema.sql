-- Probaho database schema.
-- Run once in the Supabase SQL editor (Dashboard → SQL Editor → New query → paste → Run).
-- Safe to run again: every statement is idempotent.
--
-- The API writes with the service-role key, which bypasses row-level security. RLS is enabled
-- with no policies, so the public anon key can read or change nothing. Newer Supabase projects no
-- longer grant table privileges to service_role automatically, so this script grants them.

-- ---------- reference data ----------

create table if not exists dma_master (
  dma_id          text primary key check (dma_id ~ '^DMA-[A-Z]{3}-[0-9]{3}$'),
  name            text not null,
  zone_code       text not null,
  centroid_lat    double precision not null,
  centroid_lon    double precision not null,
  population_est  integer check (population_est >= 0),
  pipe_km_est     double precision check (pipe_km_est >= 0),
  parent_dma_id   text,
  source          text not null,
  batch_id        text
);

create table if not exists dma_boundaries (
  dma_id     text primary key references dma_master (dma_id),
  name       text,
  geometry   jsonb not null,
  generated  boolean not null default false,  -- true: square drawn around the centroid, not supplied
  source     text not null,
  batch_id   text
);

create table if not exists critical_sites (
  site_id    text primary key,
  name       text not null,
  site_type  text not null check (site_type in ('school', 'clinic', 'hospital', 'other')),
  dma_id     text not null references dma_master (dma_id),
  lat        double precision not null,
  lon        double precision not null,
  source     text not null,
  batch_id   text
);

create table if not exists crews (
  crew_id             text primary key,
  crew_name           text not null,
  crew_type           text not null check (crew_type in ('acoustic_survey', 'excavation_repair', 'pressure_survey', 'meter_audit')),
  assignee_role       text,
  shift               text not null check (shift in ('day', 'night')),
  shift_start         timestamptz not null,
  shift_end           timestamptz not null,
  status              text not null check (status in ('available', 'busy', 'off_shift')),
  base_zone_code      text,
  max_jobs_per_shift  integer check (max_jobs_per_shift >= 1),
  source              text not null,
  batch_id            text
);

create table if not exists landmark_gazetteer (
  landmark_id  text primary key,
  landmark     text not null,
  aliases      text not null,  -- pipe-separated, as in the organizers' schema
  dma_id       text not null references dma_master (dma_id),
  lat          double precision not null,
  lon          double precision not null,
  source       text not null,
  batch_id     text
);

-- ---------- signals ----------

create table if not exists dma_metrics (
  dma_id                  text not null references dma_master (dma_id),
  ts                      timestamptz not null,
  obs_kind                text not null check (obs_kind in ('daily', 'intraday_check', 'flag_overlay')),
  metered_consumption_kl  double precision check (metered_consumption_kl >= 0),
  night_flow_kl_h         double precision check (night_flow_kl_h >= 0),
  inflow_kl               double precision check (inflow_kl >= 0),
  data_quality_flags      text[] not null,
  source                  text not null,   -- starter | generated_v1 | holdout | upload | scenario_*
  is_generated            boolean not null default false,
  values_observed_at      timestamptz,     -- when the metric values were actually measured
  flags_applied_at        timestamptz,     -- when a flag-only overlay was applied (Scenario C)
  batch_id                text,
  primary key (dma_id, ts, obs_kind)
);

create table if not exists citizen_reports (
  report_id     text primary key,
  ts            timestamptz not null,
  channel       text not null check (channel in ('app', 'call_center', 'social', 'ward_booth')),
  text          text not null check (char_length(text) <= 2000),
  language      text not null check (language in ('bn', 'en', 'mixed')),
  landmark      text,
  dma_id_hint   text,
  lat           double precision,
  lon           double precision,
  duplicate_of  text,
  source        text not null,
  batch_id      text
);

create table if not exists work_orders (
  wo_id                text primary key,
  dma_id               text not null references dma_master (dma_id),
  opened_at            timestamptz not null,
  type                 text not null check (type in ('suspected_leak', 'meter_audit', 'pressure_survey', 'illegal_connection_review')),
  status               text not null check (status in ('open', 'assigned', 'in_progress', 'closed', 'escalated')),
  priority_hint        text check (priority_hint in ('low', 'medium', 'high')),
  sla_hours_remaining  double precision,
  assignee_role        text,
  closed_at            timestamptz,
  resolution_code      text,
  notes                text,
  source               text not null,
  batch_id             text
);

create table if not exists pressure_events (
  event_id      text primary key,
  dma_id        text not null references dma_master (dma_id),
  ts_start      timestamptz not null,
  ts_end        timestamptz,              -- null: the event is still ongoing
  severity      text not null check (severity in ('low', 'medium', 'high')),
  pressure_kpa  double precision not null,
  sensor_id     text,
  feed_status   text check (feed_status in ('live', 'stale', 'offline')),
  source        text not null,
  batch_id      text
);

-- ground_truth_tag is split off at ingest and kept here for offline validation only.
-- No ranking code reads this table.
create table if not exists validation_truth (
  dma_id            text not null,
  ts                timestamptz not null,
  obs_kind          text not null,
  ground_truth_tag  text not null,
  note              text,
  source            text not null,
  batch_id          text,
  primary key (dma_id, ts, obs_kind)
);

-- ---------- ingest audit ----------

create table if not exists ingest_batches (
  batch_id      text primary key,
  entity        text not null,
  filename      text not null,
  source        text not null,
  received_at   timestamptz not null,
  accepted      integer not null,
  rejected      integer not null,
  warnings      jsonb not null default '[]',
  quirks        jsonb not null default '{}',
  duration_ms   double precision not null,
  db_sync       text not null
);
-- arrival order: several batches can share one received_at second
alter table ingest_batches add column if not exists seq bigint generated always as identity;

create table if not exists ingest_rejections (
  id           bigint generated always as identity primary key,
  batch_id     text not null references ingest_batches (batch_id) on delete cascade,
  entity       text not null,
  filename     text not null,
  row_number   integer not null,
  reasons      jsonb not null,
  row_preview  jsonb not null,   -- PII-redacted
  received_at  timestamptz not null
);

create index if not exists dma_metrics_dma_ts on dma_metrics (dma_id, ts);
create index if not exists ingest_rejections_batch on ingest_rejections (batch_id);

-- ---------- security: service role only ----------

do $$
declare t text;
begin
  foreach t in array array['dma_master', 'dma_boundaries', 'critical_sites', 'crews', 'landmark_gazetteer',
                           'dma_metrics', 'citizen_reports', 'work_orders', 'pressure_events',
                           'validation_truth', 'ingest_batches', 'ingest_rejections']
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

grant usage on schema public to service_role;
grant select, insert, update, delete, truncate on
  dma_master, dma_boundaries, critical_sites, crews, landmark_gazetteer, dma_metrics, citizen_reports,
  work_orders, pressure_events, validation_truth, ingest_batches, ingest_rejections
  to service_role;
grant usage, select on all sequences in schema public to service_role;

-- "Reset to baseline" in the app empties every table in one statement, then reloads the Data_Pack.
create or replace function probaho_reset() returns void
language sql security definer set search_path = public as $$
  truncate ingest_rejections, ingest_batches, validation_truth, dma_metrics, citizen_reports,
           work_orders, pressure_events, critical_sites, crews, landmark_gazetteer,
           dma_boundaries, dma_master restart identity;
$$;
revoke execute on function probaho_reset() from public, anon, authenticated;
grant execute on function probaho_reset() to service_role;

-- make the new tables visible to the API immediately
notify pgrst, 'reload schema';
