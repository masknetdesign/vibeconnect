-- Heartbeat da chamada: clientes consultam sinais a cada 2s; sem atividade
-- por 90s a chamada é considerada abandonada e liberada (evita 409 eterno).
ALTER TABLE calls ADD COLUMN last_activity_at TEXT;
