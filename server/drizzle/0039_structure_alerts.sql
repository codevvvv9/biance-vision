CREATE TABLE structure_alert_rules (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conditions jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  effective_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX structure_alert_rules_owner_idx ON structure_alert_rules (owner_id, updated_at DESC);
--> statement-breakpoint
CREATE INDEX structure_alert_rules_active_series_idx
  ON structure_alert_rules ((conditions->>'marketType'), (conditions->>'symbol')) WHERE enabled;
--> statement-breakpoint
CREATE TABLE structure_alert_periods (
  rule_id text NOT NULL REFERENCES structure_alert_rules(id) ON DELETE CASCADE,
  interval text NOT NULL,
  status text NOT NULL DEFAULT 'waiting_close',
  open_time bigint,
  matched boolean,
  evaluated_at bigint,
  PRIMARY KEY (rule_id, interval)
);
--> statement-breakpoint
CREATE TABLE structure_alert_events (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id text NOT NULL,
  interval text NOT NULL,
  open_time bigint NOT NULL,
  triggered_at bigint NOT NULL,
  evidence jsonb NOT NULL,
  UNIQUE (rule_id, interval, open_time)
);
--> statement-breakpoint
CREATE INDEX structure_alert_events_owner_idx ON structure_alert_events (owner_id, triggered_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE structure_alert_settings (
  owner_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version text NOT NULL,
  provider text NOT NULL,
  encrypted_url text NOT NULL,
  status text NOT NULL DEFAULT 'untested',
  tested_at bigint
);
--> statement-breakpoint
CREATE TABLE structure_alert_deliveries (
  event_id text PRIMARY KEY REFERENCES structure_alert_events(id) ON DELETE CASCADE,
  settings_version text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  due_at bigint NOT NULL,
  lease_id text
);
--> statement-breakpoint
CREATE INDEX structure_alert_deliveries_pending_idx ON structure_alert_deliveries (due_at) WHERE status = 'pending';
