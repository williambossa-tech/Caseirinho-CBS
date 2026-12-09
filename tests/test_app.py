"""Testes do app. Rode com: python -m unittest discover -s tests -v

Os testes com banco só rodam com TEST_DATABASE_URL apontando para um PostgreSQL
local e descartável: eles apagam as tabelas do esquema caseirinho_cbs.
"""
import base64
import os
import sys
import unittest
from datetime import date
from pathlib import Path

TEST_DB = os.environ.get("TEST_DATABASE_URL", "")
if any(host in TEST_DB for host in ("supabase", "railway", "rlwy.net", "amazonaws")):
    raise RuntimeError("TEST_DATABASE_URL deve apontar para um banco local descartável, nunca para produção.")
# Nunca herda o DATABASE_URL do ambiente: sem banco de teste, qualquer conexão falha.
os.environ["DATABASE_URL"] = TEST_DB or "postgresql://nao-usar.invalid/sem-banco-de-teste"
os.environ["APP_PASSWORD"] = "senha-de-teste"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import app, csrf_token  # noqa: E402
from db import connect, migrate  # noqa: E402

AUTH = {"Authorization": "Basic " + base64.b64encode(b"caseirinho:senha-de-teste").decode()}


class SemBanco(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_exige_login(self):
        self.assertEqual(self.client.get("/").status_code, 401)
        self.assertEqual(self.client.get("/static/simulador.js").status_code, 401)

    def test_serve_script_do_simulador_com_as_cinco_abas(self):
        response = self.client.get("/static/simulador.js", headers=AUTH)
        self.assertEqual(response.status_code, 200)
        script = response.get_data(as_text=True)
        for aba in ("'Simulação'", "'Produtos e receitas'", "'Insumos'", "'Parâmetros'", "'Apuração mensal'"):
            self.assertIn(aba, script)
        self.assertNotIn("claude.use", script)
        response.close()

    def test_post_sem_csrf_e_recusado(self):
        response = self.client.post("/entrada", data={"tipo": "venda"}, headers=AUTH)
        self.assertEqual(response.status_code, 403)

    def test_envio_sem_arquivo_abre_digitacao_com_volta_ao_simulador(self):
        response = self.client.post("/entrada", data={"tipo": "venda", "csrf": csrf_token()}, headers=AUTH)
        page = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn("Conferir lançamento", page)
        self.assertIn('href="/#sim"', page)

    def test_tipo_invalido_e_recusado(self):
        response = self.client.post("/entrada", data={"tipo": "outro", "csrf": csrf_token()}, headers=AUTH)
        self.assertEqual(response.status_code, 400)


@unittest.skipUnless(TEST_DB, "defina TEST_DATABASE_URL com um banco local descartável")
class ComBanco(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        migrate()

    def setUp(self):
        with connect() as conn:
            conn.execute("TRUNCATE caseirinho_cbs.documentos, caseirinho_cbs.itens, caseirinho_cbs.vendas")
        self.client = app.test_client()

    def documento(self, chave="1" * 44, mes=date(2026, 9, 1), credito="100.00", situacao="Simulado"):
        with connect() as conn:
            conn.execute("""INSERT INTO caseirinho_cbs.documentos (chave,mes,arquivo,linha,situacao,credito,origem)
                VALUES (%s,%s,'Fiscal-io-teste.xlsx',2,%s,%s,'[]')""", (chave, mes, situacao, credito))

    def test_pagina_inicial_tem_abas_envio_e_apuracao(self):
        page = self.client.get("/", headers=AUTH).get_data(as_text=True)
        self.assertIn('id="tabs"', page)
        self.assertIn("/static/simulador.js", page)
        self.assertIn('data-aba="sim"', page)
        self.assertIn('data-aba="apuracao"', page)
        self.assertIn('action="/entrada"', page)
        self.assertIn(f'name="csrf" value="{csrf_token()}"', page)
        self.assertIn("Aguardando a importação das planilhas Fiscal-io.", page)
        self.assertNotIn('id="fechamento"', page)

    def test_apuracao_mostra_resultado_da_competencia(self):
        self.documento()
        with connect() as conn:
            conn.execute("INSERT INTO caseirinho_cbs.vendas VALUES ('2026-09-01', 10000, 0, 0)")
        page = self.client.get("/", headers=AUTH).get_data(as_text=True)
        self.assertIn("<td>09/2026</td>", page)
        self.assertIn('id="fechamento"', page)
        # Débito 10.000 × 11,24% = 1.124,00; menos crédito de 100,00 = 1.024,00 a recolher.
        self.assertIn('<td class="n">1.124,00</td>', page)
        self.assertIn('<td class="n">1.024,00</td>', page)

    def test_registrar_volta_para_a_aba_apuracao(self):
        self.documento()
        data = {"csrf": csrf_token(), "arquivo": "Manual", "documento": "NF-1", "item": "1", "tipo": "venda",
                "mes": "2026-09", "descricao": "Pão de forma", "base": "200.00", "redutor": "60"}
        response = self.client.post("/registrar", data=data, headers=AUTH)
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.headers["Location"].endswith("/#apuracao"))
        with connect() as conn:
            row = conn.execute("SELECT cbs FROM caseirinho_cbs.itens WHERE documento='NF-1'").fetchone()
        self.assertEqual(str(row["cbs"]), "8.99")  # 200 × 11,24% × 40%

    def test_fechamento_volta_para_a_aba_apuracao(self):
        self.documento()
        data = {"mes": "2026-09-01", "padrao": "0", "reduzida": "0", "zero": "0"}
        response = self.client.post("/vendas", data=data, headers={**AUTH, "X-CBS-Form": "1"})
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.headers["Location"].endswith("/#apuracao"))

    def test_fechamento_de_mes_sem_movimento_e_recusado(self):
        data = {"mes": "2030-01-01", "padrao": "0", "reduzida": "0", "zero": "0"}
        response = self.client.post("/vendas", data=data, headers={**AUTH, "X-CBS-Form": "1"})
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
