-- Reverte 2026-12-09_fiscal-io-pela-tela.sql: a tela volta a recusar a gravação das planilhas.
-- Não desfaz documentos já importados; para isso, restaure o backup feito antes da importação.
BEGIN;
REVOKE INSERT, UPDATE ON caseirinho_cbs.documentos FROM simulador_cbs;
COMMIT;
