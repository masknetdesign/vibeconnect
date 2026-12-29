-- Moedas: pedidos Mercado Pago + livro-razão (ledger) auditável.
-- Saldo = SUM(delta). Crédito de compra é idempotente por (kind, ref).
CREATE TABLE IF NOT EXISTS coin_orders(id TEXT PRIMARY KEY,user_id TEXT,package_id TEXT,
 coins INTEGER,amount_cents INTEGER,status TEXT DEFAULT 'pending',
 mp_preference_id TEXT,mp_payment_id TEXT,created_at TEXT,paid_at TEXT,updated_at TEXT);
CREATE TABLE IF NOT EXISTS coin_ledger(id TEXT PRIMARY KEY,user_id TEXT,delta INTEGER,
 kind TEXT,ref TEXT,created_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS coin_ledger_once ON coin_ledger(kind,ref) WHERE ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS coin_perks(user_id TEXT,kind TEXT,until TEXT,PRIMARY KEY(user_id,kind));
CREATE TABLE IF NOT EXISTS super_likes(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
