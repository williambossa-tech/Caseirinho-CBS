"""Testes do app. Rode com: python -m unittest discover -s tests -v

Os testes com banco só rodam com TEST_DATABASE_URL apontando para um PostgreSQL
local e descartável: eles apagam as tabelas do esquema caseirinho_cbs.
"""
import base64
import os
import re
import sys
import unittest
from datetime import date
from io import BytesIO
from pathlib import Path

import psycopg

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


def planilha_fiscal(linhas, aliquota=0.1124):
    """Planilha Fiscal-io fictícia. linhas: (chave, ano-mês, situação, base, redutor, crédito)."""
    from openpyxl import Workbook
    book = Workbook()
    sheet = book.active
    sheet.title = "Fiscal-io"
    sheet.append(["Chave", "Status", "Ano-Mês", "Crédito CBS simulado (R$)", "Base provisória CBS (R$)",
                  "Redutor aplicado", "Situação do cálculo", "Status"])
    for chave, mes, situacao, base, redutor, credito in linhas:
        sheet.append([chave, "Autorizada", mes, credito, base, redutor, situacao, "OK"])
    book.create_sheet("CBS")["C7"] = aliquota
    data = BytesIO()
    book.save(data)
    data.seek(0)
    return data


SIMULADA = ("3" * 44, "2026.09", "Simulado", 1000, 0.6, 44.96)  # 1.000 × 11,24% × 40%
PENDENTE = ("4" * 44, "2026.09", "Pendente", None, None, None)
CANCELADA = ("5" * 44, "2026.10", "Cancelada", None, None, None)


@unittest.skipUnless(TEST_DB, "defina TEST_DATABASE_URL com um banco local descartável")
class FiscalIoPelaTela(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        migrate()

    def setUp(self):
        os.environ["DATABASE_URL"] = TEST_DB
        with connect() as conn:
            conn.execute("TRUNCATE caseirinho_cbs.documentos, caseirinho_cbs.itens, caseirinho_cbs.vendas")
        self.client = app.test_client()

    def tearDown(self):
        os.environ["DATABASE_URL"] = TEST_DB

    def enviar(self, *arquivos):
        data = {"csrf": csrf_token(), "planilhas": [(planilha, nome) for planilha, nome in arquivos]}
        return self.client.post("/fiscal-io", data=data, headers=AUTH, content_type="multipart/form-data")

    def confirmar(self, pagina):
        token = re.search(r'name="token" value="([0-9a-f]{32})"', pagina).group(1)
        return self.client.post("/fiscal-io/confirmar", data={"csrf": csrf_token(), "token": token}, headers=AUTH)

    def documentos(self):
        with connect() as conn:
            return conn.execute("SELECT chave, situacao, credito FROM caseirinho_cbs.documentos ORDER BY chave").fetchall()

    def test_aba_simulacao_tem_envio_de_planilhas(self):
        page = self.client.get("/", headers=AUTH).get_data(as_text=True)
        self.assertIn('action="/fiscal-io"', page)
        self.assertIn('name="planilhas" accept=".xlsx" multiple', page)

    def test_confere_antes_e_grava_so_ao_confirmar(self):
        response = self.enviar((planilha_fiscal([SIMULADA, PENDENTE, CANCELADA]), "Fiscal-io-ficticio.xlsx"))
        page = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn("Confirmar importação", page)
        self.assertIn("<td>09/2026</td><td>2</td><td>1</td><td>1</td><td>0</td><td>44,96</td><td>2</td>", page)
        self.assertIn("<td>10/2026</td><td>1</td><td>0</td><td>0</td><td>1</td><td>0,00</td><td>1</td>", page)
        self.assertEqual(self.documentos(), [])  # nada gravado antes da confirmação
        response = self.confirmar(page)
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.headers["Location"].endswith("/#apuracao"))
        self.assertEqual([(r["situacao"], str(r["credito"])) for r in self.documentos()],
                         [("Simulado", "44.96"), ("Pendente", "None"), ("Cancelada", "0.00")])
        # O mesmo envio não pode ser confirmado duas vezes.
        self.assertEqual(self.confirmar(page).status_code, 410)

    def test_reenvio_mostra_notas_alteradas_e_sem_mudanca(self):
        self.confirmar(self.enviar((planilha_fiscal([SIMULADA, PENDENTE]), "a.xlsx")).get_data(as_text=True))
        classificada = ("4" * 44, "2026.09", "Simulado", 500, 0, 56.2)
        page = self.enviar((planilha_fiscal([SIMULADA, classificada]), "b.xlsx")).get_data(as_text=True)
        self.assertIn("<td>0</td><td>1</td><td>1</td></tr>", page)  # novas, alteradas, sem mudança
        self.confirmar(page)
        self.assertEqual([str(r["credito"]) for r in self.documentos()], ["44.96", "56.20"])

    def test_varias_planilhas_no_mesmo_envio(self):
        page = self.enviar((planilha_fiscal([SIMULADA]), "set.xlsx"),
                           (planilha_fiscal([CANCELADA]), "out.xlsx")).get_data(as_text=True)
        self.assertIn("set.xlsx · out.xlsx", page)
        self.assertEqual(self.confirmar(page).status_code, 303)
        self.assertEqual(len(self.documentos()), 2)

    def test_erros_de_validacao_nao_gravam(self):
        casos = [
            ((planilha_fiscal([SIMULADA[:5] + (40.00,)]), "x.xlsx"), "x.xlsx, linha 2: Divergência no crédito calculado"),
            ((planilha_fiscal([SIMULADA], aliquota=0.12), "x.xlsx"), "Alíquota diferente da premissa do cenário."),
            ((planilha_fiscal([("123", "2026.09", "Pendente", None, None, None)]), "x.xlsx"), "Chave fiscal inválida"),
            ((BytesIO(b"texto"), "notas.txt"), "notas.txt: envie a planilha exportada do Fiscal-io em .xlsx."),
            ((BytesIO(b"PK falso"), "quebrada.xlsx"), "Planilha inválida ou ilegível."),
        ]
        for arquivo, mensagem in casos:
            with self.subTest(mensagem=mensagem):
                response = self.enviar(arquivo)
                self.assertEqual(response.status_code, 400)
                self.assertIn(mensagem, response.get_data(as_text=True))
        duplicada = self.enviar((planilha_fiscal([SIMULADA]), "a.xlsx"), (planilha_fiscal([SIMULADA]), "b.xlsx"))
        self.assertIn("O lote contém chaves repetidas", duplicada.get_data(as_text=True))
        self.assertEqual(self.documentos(), [])

    def test_sem_arquivo_e_token_invalido(self):
        self.assertEqual(self.client.post("/fiscal-io", data={"csrf": csrf_token()}, headers=AUTH).status_code, 400)
        invalido = self.client.post("/fiscal-io/confirmar", data={"csrf": csrf_token(), "token": "../x"}, headers=AUTH)
        self.assertEqual(invalido.status_code, 400)
        expirado = self.client.post("/fiscal-io/confirmar", data={"csrf": csrf_token(), "token": "0" * 32}, headers=AUTH)
        self.assertEqual(expirado.status_code, 410)

    def test_chave_ja_lancada_como_venda_e_recusada(self):
        with connect() as conn:
            conn.execute("""INSERT INTO caseirinho_cbs.itens VALUES
                (%s,'1','venda','2026-09-01','Venda fictícia','Manual',100,0,11.24)""", (SIMULADA[0],))
        response = self.enviar((planilha_fiscal([SIMULADA]), "x.xlsx"))
        self.assertEqual(response.status_code, 400)
        self.assertIn("Há chaves já lançadas como vendas ou serviços", response.get_data(as_text=True))

    def test_permissao_do_servico_migracao_e_reversao(self):
        """Usuário restrito como no README: sem permissão, nada é gravado; a migração libera; a reversão volta a bloquear."""
        role = "cbs_app_teste"
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        try:
            with psycopg.connect(TEST_DB, autocommit=True) as admin:
                if not admin.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (role,)).fetchone():
                    admin.execute(f"CREATE ROLE {role} LOGIN")
                admin.execute(f"""GRANT USAGE ON SCHEMA caseirinho_cbs TO {role};
                    GRANT SELECT ON ALL TABLES IN SCHEMA caseirinho_cbs TO {role};
                    GRANT INSERT ON caseirinho_cbs.itens TO {role};
                    GRANT INSERT, UPDATE ON caseirinho_cbs.vendas TO {role};
                    REVOKE INSERT, UPDATE ON caseirinho_cbs.documentos FROM {role};""")
        except psycopg.Error as exc:
            self.skipTest(f"o banco de teste não permite criar papéis: {exc}")

        def aplicar(arquivo):
            sql = (migrations / arquivo).read_text().replace("simulador_cbs", role)
            with psycopg.connect(TEST_DB, autocommit=True) as admin:
                admin.execute(sql)

        os.environ["DATABASE_URL"] = psycopg.conninfo.make_conninfo(TEST_DB, user=role)
        page = self.enviar((planilha_fiscal([SIMULADA]), "x.xlsx")).get_data(as_text=True)
        self.assertIn("Confirmar importação", page)  # a conferência só precisa de leitura
        negado = self.confirmar(page)
        self.assertEqual(negado.status_code, 503)
        self.assertIn("Nada foi gravado", negado.get_data(as_text=True))
        self.assertEqual(self.documentos(), [])
        aplicar("2026-12-09_fiscal-io-pela-tela.sql")
        self.assertEqual(self.confirmar(page).status_code, 303)  # o mesmo envio pode ser confirmado após a liberação
        self.assertEqual(len(self.documentos()), 1)
        aplicar("2026-12-09_fiscal-io-pela-tela_reverter.sql")
        page = self.enviar((planilha_fiscal([PENDENTE]), "y.xlsx")).get_data(as_text=True)
        self.assertEqual(self.confirmar(page).status_code, 503)
        self.assertEqual(len(self.documentos()), 1)


if __name__ == "__main__":
    unittest.main()
