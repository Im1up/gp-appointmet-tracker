-- Shared figures. Each figure is one row, kept against its site, so two people editing
-- different cells never overwrite each other and sites never mix. `rev` says when a row last
-- changed; browsers ask for their site's rows newer than the last rev they saw. A removed
-- figure stays as the value 'null' so others hear about it.
CREATE TABLE IF NOT EXISTS figures (
  site  TEXT NOT NULL,
  key   TEXT NOT NULL,
  value TEXT NOT NULL,
  rev   INTEGER NOT NULL,
  PRIMARY KEY (site, key)
);
CREATE INDEX IF NOT EXISTS figures_site_rev ON figures (site, rev);

CREATE TABLE IF NOT EXISTS counter (
  id  INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL
);
INSERT OR IGNORE INTO counter (id, rev) VALUES (1, 0);

-- Saves already applied, so resending one after a dropped connection doesn't count it twice.
CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
