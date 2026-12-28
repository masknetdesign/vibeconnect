-- Abertura pública protegida: eventos de autenticação p/ limite durável por IP.
-- IP e e-mail nunca são gravados em claro: só hash SHA-256.
CREATE TABLE IF NOT EXISTS auth_events(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, ip_hash TEXT NOT NULL,
  email_hash TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_auth_events_kind_ip_time
  ON auth_events(kind, ip_hash, created_at);
