CREATE TABLE opportunity_playbooks (
  id text PRIMARY KEY,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  current_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE opportunity_playbook_versions (
  playbook_id text NOT NULL REFERENCES opportunity_playbooks(id),
  version integer NOT NULL,
  doc_md text NOT NULL,
  config jsonb NOT NULL,
  published_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (playbook_id, version)
);
