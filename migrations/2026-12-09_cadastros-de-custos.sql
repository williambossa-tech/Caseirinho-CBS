-- Cadastros de custos no banco: insumos, produtos, receitas, regras tributárias, módulos e cenários.
-- Cada alteração grava uma nova versão; o serviço só lê e inclui (sem UPDATE nem DELETE), então o histórico fica preservado.
-- Aplicar com uma conta administradora, depois de testar em banco separado e com autorização.
-- Confirme antes que simulador_cbs é o papel usado no DATABASE_URL do serviço no Railway.
-- A definição da tabela é a mesma de db.py (CADASTROS).
-- Reversão: 2026-12-09_cadastros-de-custos_reverter.sql
BEGIN;
CREATE TABLE IF NOT EXISTS caseirinho_cbs.cadastros (
    tipo text NOT NULL CHECK (tipo ~ '^[a-z]{1,20}$'),
    id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
    versao integer NOT NULL CHECK (versao >= 1),
    dados jsonb CHECK (dados IS NULL OR jsonb_typeof(dados) = 'object'),
    origem text NOT NULL,
    criado_em timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tipo, id, versao)
);
GRANT SELECT, INSERT ON caseirinho_cbs.cadastros TO simulador_cbs;
COMMIT;
