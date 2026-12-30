CREATE TABLE IF NOT EXISTS mail_pilot (
  owner TEXT PRIMARY KEY REFERENCES accounts(owner) ON DELETE CASCADE,
  started INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  reference TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'ready'
);
