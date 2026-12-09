"""Cadastros de custos no banco (API /api/cadastros). Dados fictícios."""
import json
import os
import unittest

import psycopg

from apoio import AUTH, JSON, RAIZ, TEST_DB

from app import app  # noqa: E402
from db import connect, migrate  # noqa: E402


class CadastrosSemBanco(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_exige_login_e_cabecalho_do_formulario(self):
        self.assertEqual(self.client.get("/api/cadastros").status_code, 401)
        resposta = self.client.post("/api/cadastros", json={"alteracoes": []}, headers=AUTH)
        self.assertEqual(resposta.status_code, 403)

    def test_corpo_que_nao_e_json_e_recusado(self):
        resposta = self.client.post("/api/cadastros", data="x", headers=JSON)
        self.assertEqual(resposta.status_code, 400)


@unittest.skipUnless(TEST_DB, "defina TEST_DATABASE_URL com um banco local descartável")
class CadastrosComBanco(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        migrate()

    def setUp(self):
        with connect() as conn:
            conn.execute("TRUNCATE caseirinho_cbs.cadastros")
        self.client = app.test_client()

    def tearDown(self):
        os.environ["DATABASE_URL"] = TEST_DB

    def salvar(self, *alteracoes, origem="teste"):
        return self.client.post("/api/cadastros", json={"origem": origem, "alteracoes": list(alteracoes)},
                                headers=JSON)

    def listar(self):
        resposta = self.client.get("/api/cadastros", headers=AUTH)
        self.assertEqual(resposta.status_code, 200)
        return resposta.get_json()

    def linhas(self):
        with connect() as conn:
            return conn.execute("SELECT tipo, id, versao FROM caseirinho_cbs.cadastros ORDER BY 1, 2, 3").fetchall()

    def test_cria_altera_e_guarda_historico(self):
        r = self.salvar({"tipo": "insumo", "id": "i-farinha", "base": None, "dados": {"nome": "Farinha fictícia"}})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["gravadas"], [{"tipo": "insumo", "id": "i-farinha", "versao": 1}])
        r = self.salvar({"tipo": "insumo", "id": "i-farinha", "base": 1, "dados": {"nome": "Farinha fictícia T1"}})
        self.assertEqual(r.get_json()["gravadas"][0]["versao"], 2)
        entidades = self.listar()["entidades"]
        self.assertEqual(len(entidades), 1)
        self.assertEqual(entidades[0]["dados"], {"nome": "Farinha fictícia T1"})
        self.assertEqual(entidades[0]["versao"], 2)
        self.assertEqual(entidades[0]["origem"], "teste")
        historico = self.client.get("/api/cadastros/insumo/i-farinha/historico", headers=AUTH).get_json()["versoes"]
        self.assertEqual([v["versao"] for v in historico], [2, 1])
        self.assertEqual(historico[1]["dados"], {"nome": "Farinha fictícia"})

    def test_versao_desatualizada_e_recusada_sem_gravar_nada_do_lote(self):
        self.salvar({"tipo": "insumo", "id": "i-sal", "base": None, "dados": {"nome": "Sal"}})
        self.salvar({"tipo": "insumo", "id": "i-sal", "base": 1, "dados": {"nome": "Sal refinado"}})
        r = self.salvar({"tipo": "produto", "id": "p-novo", "base": None, "dados": {"nome": "Pão"}},
                        {"tipo": "insumo", "id": "i-sal", "base": 1, "dados": {"nome": "Sal grosso"}})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.get_json()["conflitos"], [{"tipo": "insumo", "id": "i-sal", "versao": 2}])
        self.assertEqual([tuple(x.values()) for x in self.linhas()], [("insumo", "i-sal", 1), ("insumo", "i-sal", 2)])
        # Criar de novo uma entidade que já existe também é conflito.
        r = self.salvar({"tipo": "insumo", "id": "i-sal", "base": None, "dados": {"nome": "Outro"}})
        self.assertEqual(r.status_code, 409)

    def test_exclusao_preserva_historico_e_permite_recriar(self):
        self.salvar({"tipo": "produto", "id": "p-1", "base": None, "dados": {"nome": "Pão"}})
        self.assertEqual(self.salvar({"tipo": "produto", "id": "p-1", "base": 1, "dados": None}).status_code, 200)
        lista = self.listar()
        self.assertEqual(lista["entidades"], [])
        self.assertEqual(lista["excluidos"], [{"tipo": "produto", "id": "p-1", "versao": 2}])
        self.assertEqual(self.salvar({"tipo": "produto", "id": "p-1", "base": 2, "dados": {"nome": "Pão"}}).status_code, 200)
        self.assertEqual(len(self.listar()["entidades"]), 1)
        self.assertEqual(len(self.linhas()), 3)

    def test_simulacao_salva_nao_muda(self):
        self.salvar({"tipo": "simulacao", "id": "s-1", "base": None, "dados": {"resultado": 1}})
        r = self.salvar({"tipo": "simulacao", "id": "s-1", "base": 1, "dados": {"resultado": 2}})
        self.assertEqual(r.status_code, 409)
        r = self.salvar({"tipo": "simulacao", "id": "s-1", "base": 1, "dados": None})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.listar()["entidades"][0]["dados"], {"resultado": 1})

    def test_validacao(self):
        casos = [
            [],
            [{"tipo": "outro", "id": "x", "base": None, "dados": {}}],
            [{"tipo": "insumo", "id": "Maiúscula", "base": None, "dados": {}}],
            [{"tipo": "insumo", "id": "x", "base": None, "dados": [1]}],
            [{"tipo": "insumo", "id": "x", "base": None, "dados": None}],
            [{"tipo": "insumo", "id": "x", "base": 0, "dados": {}}],
            [{"tipo": "insumo", "id": "x", "base": True, "dados": {}}],
            [{"tipo": "insumo", "id": "x", "base": None, "dados": {}}, {"tipo": "insumo", "id": "x", "base": None, "dados": {}}],
            [{"tipo": "insumo", "id": "x", "base": None, "dados": {"t": "a" * 600_000}}],
        ]
        for alteracoes in casos:
            with self.subTest(alteracoes=str(alteracoes)[:80]):
                r = self.client.post("/api/cadastros", json={"alteracoes": alteracoes}, headers=JSON)
                self.assertEqual(r.status_code, 400)
                self.assertIn("erro", r.get_json())
        self.assertEqual(self.linhas(), [])
        self.assertEqual(self.client.get("/api/cadastros/outro/x/historico", headers=AUTH).status_code, 400)

    def test_exportar(self):
        self.salvar({"tipo": "regra", "id": "cbs-2027", "base": None, "dados": {"aliquota": 11.2}},
                    {"tipo": "insumo", "id": "i-x", "base": None, "dados": {"nome": "X"}})
        self.salvar({"tipo": "insumo", "id": "i-x", "base": 1, "dados": None})
        r = self.client.get("/api/cadastros/exportar", headers=AUTH)
        self.assertEqual(r.status_code, 200)
        self.assertIn("attachment", r.headers["Content-Disposition"])
        corpo = json.loads(r.get_data(as_text=True))
        self.assertEqual(corpo["formato"], "caseirinho-cadastros")
        self.assertEqual([(e["tipo"], e["id"]) for e in corpo["entidades"]], [("regra", "cbs-2027")])

    def test_permissao_do_servico_migracao_e_reversao(self):
        """Com o papel restrito do serviço: sem a migração, a API avisa e não grava; com ela, grava; sem UPDATE/DELETE."""
        role = "cbs_app_teste"
        try:
            with psycopg.connect(TEST_DB, autocommit=True) as admin:
                if not admin.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (role,)).fetchone():
                    admin.execute(f"CREATE ROLE {role} LOGIN")
                admin.execute(f"GRANT USAGE ON SCHEMA caseirinho_cbs TO {role}")
                admin.execute(f"REVOKE ALL ON caseirinho_cbs.cadastros FROM {role}")
        except psycopg.Error as exc:
            self.skipTest(f"o banco de teste não permite criar papéis: {exc}")

        def aplicar(arquivo):
            sql = (RAIZ / "migrations" / arquivo).read_text().replace("simulador_cbs", role)
            with psycopg.connect(TEST_DB, autocommit=True) as admin:
                admin.execute(sql)

        os.environ["DATABASE_URL"] = psycopg.conninfo.make_conninfo(TEST_DB, user=role)
        novo = {"tipo": "insumo", "id": "i-1", "base": None, "dados": {"nome": "Fictício"}}
        r = self.client.get("/api/cadastros", headers=AUTH)
        self.assertEqual(r.status_code, 503)
        self.assertIn("migração pendente", r.get_json()["erro"])
        self.assertEqual(self.salvar(novo).status_code, 503)
        aplicar("2026-12-09_cadastros-de-custos.sql")  # idempotente: a tabela já existe no banco de teste
        self.assertEqual(self.salvar(novo).status_code, 200)
        self.assertEqual(len(self.listar()["entidades"]), 1)
        with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
            for sql in ("UPDATE caseirinho_cbs.cadastros SET dados = '{}'", "DELETE FROM caseirinho_cbs.cadastros"):
                with self.subTest(sql=sql), self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    with conn.transaction():
                        conn.execute(sql)
        aplicar("2026-12-09_cadastros-de-custos_reverter.sql")
        self.assertEqual(self.client.get("/api/cadastros", headers=AUTH).status_code, 503)
        os.environ["DATABASE_URL"] = TEST_DB
        self.assertEqual(len(self.linhas()), 1)  # reverter não apaga os dados


if __name__ == "__main__":
    unittest.main()
