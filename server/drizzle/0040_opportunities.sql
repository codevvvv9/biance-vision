CREATE TABLE opportunity_settings (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  playbook_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  market_type text NOT NULL,
  symbols jsonb NOT NULL,
  params jsonb NOT NULL,
  settings_key text NOT NULL,
  effective_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (owner_id, playbook_id)
);
--> statement-breakpoint
CREATE TABLE opportunity_periods (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  playbook_id text NOT NULL,
  market_type text NOT NULL,
  symbol text NOT NULL,
  interval text NOT NULL,
  status text NOT NULL DEFAULT 'waiting_close',
  state jsonb,
  open_time bigint,
  evaluated_at bigint,
  PRIMARY KEY (owner_id, playbook_id, market_type, symbol, interval)
);
--> statement-breakpoint
CREATE TABLE opportunities (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  playbook_id text NOT NULL,
  market_type text NOT NULL,
  symbol text NOT NULL,
  interval text NOT NULL,
  open_time bigint NOT NULL,
  close_time bigint NOT NULL,
  known_at bigint NOT NULL,
  kind text NOT NULL,
  grade text NOT NULL,
  direction text NOT NULL,
  outcome jsonb,
  status text NOT NULL DEFAULT 'active',
  expires_at bigint,
  notified boolean NOT NULL DEFAULT false,
  mute_reason text,
  report jsonb NOT NULL,
  created_at bigint NOT NULL,
  UNIQUE (owner_id, playbook_id, market_type, symbol, interval, open_time, kind)
);
--> statement-breakpoint
CREATE INDEX opportunities_owner_idx ON opportunities (owner_id, created_at, id);
--> statement-breakpoint
CREATE TABLE opportunity_actions (
  id text PRIMARY KEY,
  opportunity_id text NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  action text NOT NULL,
  payload jsonb,
  created_at bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX opportunity_actions_opportunity_idx ON opportunity_actions (opportunity_id, created_at);
--> statement-breakpoint
CREATE TABLE opportunity_deliveries (
  opportunity_id text PRIMARY KEY REFERENCES opportunities(id) ON DELETE CASCADE,
  settings_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  due_at bigint NOT NULL,
  lease_id text
);
--> statement-breakpoint
-- 下单时关联机会（可空；结算统计复用既有 outcomeSource 语义）
ALTER TABLE event_quotes ADD COLUMN opportunity_id text;
--> statement-breakpoint
CREATE INDEX event_quotes_opportunity_idx ON event_quotes (opportunity_id) WHERE opportunity_id IS NOT NULL;
