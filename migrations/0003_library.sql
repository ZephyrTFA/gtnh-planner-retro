CREATE TABLE IF NOT EXISTS library_folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS library_folders_owner_idx
  ON library_folders(owner_id, deleted_at, updated_at);

CREATE TABLE IF NOT EXISTS library_design_meta (
  plan_id TEXT PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  icon TEXT,
  folder_id TEXT,
  closed INTEGER NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  "order" INTEGER,
  community_plan_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS library_design_meta_folder_idx
  ON library_design_meta(folder_id);
