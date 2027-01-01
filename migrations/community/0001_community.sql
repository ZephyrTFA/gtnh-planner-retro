-- Community hub data for the separate gtnh-planner-community D1 database.
-- Accounts and sessions stay in the planner DB; author_id references users.id
-- there without a cross-database foreign key.

CREATE TABLE community_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  game_version TEXT NOT NULL DEFAULT '',
  dataset_version TEXT NOT NULL DEFAULT '',
  plan_key TEXT NOT NULL UNIQUE,
  thumbnail_data_url TEXT,
  needs TEXT NOT NULL DEFAULT '[]',
  outputs TEXT NOT NULL DEFAULT '[]',
  total_eu_t REAL NOT NULL DEFAULT 0,
  machine_count INTEGER NOT NULL DEFAULT 0,
  node_count INTEGER NOT NULL DEFAULT 0,
  storage_count INTEGER NOT NULL DEFAULT 0,
  edge_count INTEGER NOT NULL DEFAULT 0,
  highest_tier TEXT,
  highest_tier_index INTEGER NOT NULL DEFAULT -1,
  upvotes INTEGER NOT NULL DEFAULT 0,
  downvotes INTEGER NOT NULL DEFAULT 0,
  score INTEGER GENERATED ALWAYS AS (upvotes - downvotes) STORED,
  downloads INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  uploader_key TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT NOT NULL DEFAULT '',
  is_public INTEGER NOT NULL DEFAULT 1,
  icon TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  tags_text TEXT NOT NULL DEFAULT '',
  stats_version TEXT NOT NULL DEFAULT '',
  comment_count INTEGER NOT NULL DEFAULT 0,
  last_comment_at INTEGER,
  last_activity_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX community_plans_public_created_idx
  ON community_plans(is_public, deleted_at, created_at DESC);
CREATE INDEX community_plans_author_idx ON community_plans(author_id, deleted_at);
CREATE INDEX community_plans_score_idx ON community_plans(score DESC);
CREATE INDEX community_plans_downloads_idx ON community_plans(downloads DESC);
CREATE INDEX community_plans_views_idx ON community_plans(views DESC);
CREATE INDEX community_plans_machine_idx ON community_plans(machine_count DESC);
CREATE INDEX community_plans_nodes_idx ON community_plans(node_count DESC);
CREATE INDEX community_plans_tier_idx ON community_plans(highest_tier_index DESC);
CREATE INDEX community_plans_activity_idx ON community_plans(last_activity_at DESC);
CREATE INDEX community_plans_comments_idx ON community_plans(comment_count DESC);

CREATE TABLE community_votes (
  plan_id TEXT NOT NULL REFERENCES community_plans(id) ON DELETE CASCADE,
  voter_key TEXT NOT NULL,
  value INTEGER NOT NULL CHECK(value IN (-1, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(plan_id, voter_key)
);

CREATE TABLE community_comments (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES community_plans(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX community_comments_plan_idx
  ON community_comments(plan_id, deleted_at, created_at);

CREATE TABLE community_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_key TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX community_events_window_idx
  ON community_events(actor_key, action, created_at DESC);
