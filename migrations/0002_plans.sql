CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  short_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  current_revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS plans_owner_idx ON plans(owner_id, deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS plans_short_idx ON plans(short_id);

CREATE TABLE IF NOT EXISTS plan_revisions (
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (plan_id, revision)
);
