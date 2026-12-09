-- Reverte 2026-12-09_cadastros-de-custos.sql sem apagar dados: o serviço perde o acesso e a tabela fica guardada.
-- Para apagar de vez (irreversível), exporte antes os cadastros e rode à parte: DROP TABLE caseirinho_cbs.cadastros;
BEGIN;
REVOKE SELECT, INSERT ON caseirinho_cbs.cadastros FROM simulador_cbs;
COMMIT;
