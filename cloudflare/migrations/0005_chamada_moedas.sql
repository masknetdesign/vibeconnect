-- Modelo híbrido: chamada sem curtida mútua cobra moedas por minuto do chamador.
ALTER TABLE calls ADD COLUMN coin_rate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE calls ADD COLUMN billed_minutes INTEGER NOT NULL DEFAULT 0;
