-- Bind one canonical D1 memory space to one authenticated OIDC identity.
-- The old bearer capability remains valid during the compatibility period.
CREATE TABLE IF NOT EXISTS identity_memory_spaces (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  space_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (issuer, subject),
  FOREIGN KEY (space_id) REFERENCES memory_spaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_identity_memory_space
  ON identity_memory_spaces(space_id);
