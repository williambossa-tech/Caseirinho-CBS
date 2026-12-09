-- Libera a importação das planilhas Fiscal-io pela tela (aba Simulação).
-- Aplicar com uma conta administradora, depois de testar em banco separado e com autorização.
-- Confirme antes que simulador_cbs é o papel usado no DATABASE_URL do serviço no Railway.
-- Reversão: 2026-12-09_fiscal-io-pela-tela_reverter.sql
BEGIN;
GRANT INSERT, UPDATE ON caseirinho_cbs.documentos TO simulador_cbs;
COMMIT;
