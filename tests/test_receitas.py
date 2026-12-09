"""Importação da planilha de receitas. A planilha é fictícia e imita a estrutura da original."""
import re
import unittest
from datetime import datetime
from io import BytesIO

from openpyxl import Workbook

from apoio import AUTH, JSON, TEST_DB

from app import app, csrf_token  # noqa: E402
from db import connect, migrate  # noqa: E402
import receitas  # noqa: E402

# (aba, nome, farinha kg, corte g, itens [(nome, %, ordem lab)], observações [(rótulo, valor)], revisão)
PAO_A = ("REC Pão Alfa", "Pão Alfa 500 g", 10, 500,
         [("Farinha", 0.7, None), ("Farinha integral", 0.3, None), ("Água", 0.6, None), ("Açúcar", 0.05, 1),
          ("Sal", 0.02, 2)],
         [("Rendimento real (1)", 20), ("Absorção", 0.6), ("Rendimento real (2)", 33)], datetime(2026, 11, 5))
PAO_B = ("REC Mini Beta", "Mini Beta", 5, 40,
         [("Farinha", 1, None), ("Óleo de soja", 0.04, None), ("Açucar", 0.08, 1), ("Fermento", 0.03, 2)],
         [("Absorção", 0.55), ("Rendimento em pacotes (unid. ÷ 12)", "=C9/12"),
          ("Farelo de trigo (cobertura por receita)", 0.3), ("Peso do produto final", "100 g (4 unidades)")], None)
TESTE = ("REC Gama", "Teste Pão Gama", 2, 100,
         [("Farinha", 0.9, None), ("Água", 0.5, None), ("Sal", "#REF!", 1)], [("Rendimento real", 30)], None)


def aba_receita(book, aba, nome, farinha, corte, itens, observacoes, revisao, erro_no_rotulo=False):
    ws = book.create_sheet(aba)
    ws["B1"], ws["D1"], ws["D2"], ws["E2"], ws["D3"] = "RECEITA DE PRODUÇÃO", "Data de emissão:", "Data de revisão:", revisao, "Nº revisão:"
    ws["B3"], ws["A5"], ws["C5"] = nome, "Elaborador:", "Aprovada por:"
    ws["A6"], ws["C6"] = "Total de farinha do lote (kg):", farinha
    ws["A7"], ws["C7"] = "Peso de corte (g):", corte
    ws["A8"], ws["C8"] = "Total da massa (kg):", "=SUM(D12:D37)"
    ws["A9"], ws["C9"] = "Rendimento teórico (unidades):", '=IF(N(C7)>0,C8/(C7/1000),"")'
    ws["A10"] = '=IF(COUNTA(#REF!)=0,"","PARÂMETROS E OBSERVAÇÕES")' if erro_no_rotulo else "PARÂMETROS E OBSERVAÇÕES"
    for c, t in zip("ABCDE", ("Nº", "Ingrediente", "% Farinha", "Peso (kg)", "Pré-pesagem Lab. (ordem)")):
        ws[f"{c}11"] = t
    for n, (item, pct, lab) in enumerate(itens):
        linha = 12 + n
        ws[f"B{linha}"], ws[f"C{linha}"], ws[f"E{linha}"] = item, pct, lab
        ws[f"D{linha}"] = f'=IF(OR($B{linha}="",$C{linha}=""),"",$C{linha}*$C$6)'
    ws["A39"] = "OBSERVAÇÕES DA RECEITA"
    for n, (rotulo, valor) in enumerate(observacoes):
        ws[f"A{40 + n}"], ws[f"C{40 + n}"] = rotulo, valor
    for prefixo in ("LAB", "PAD"):  # pesagens derivadas: repetem os ingredientes por fórmula
        derivada = book.create_sheet(f"{prefixo} {aba[4:]}")
        derivada["B3"] = f"='{aba}'!$B$3"
        for n in range(len(itens)):
            derivada[f"B{13 + n}"] = f"=INDEX('{aba}'!$B$12:$B$37,{n + 1})"
            derivada[f"C{13 + n}"] = f"=INDEX('{aba}'!$D$12:$D$37,{n + 1})"


def planilha_receitas(alterar=None):
    book = Workbook()
    sumario = book.active
    sumario.title = "Sumário"
    for c, t in zip("ABCDEFGIJK", ("Nº", "Produto", "Receita", "Pesagem Laboratório", "Pesagem Padaria", "Revisão",
                                     "Conferência", "Aba da receita (digitar)", "Aba pesagem laboratório (digitar)",
                                     "Aba pesagem padaria (digitar)")):
        sumario[f"{c}5"] = t
    for n, receita in enumerate((PAO_A, PAO_B, TESTE)):
        receita = alterar(receita) if alterar else receita
        aba_receita(book, *receita, erro_no_rotulo=receita is PAO_A)
        sufixo = receita[0][4:]
        sumario[f"A{6 + n}"], sumario[f"G{6 + n}"] = n + 1, "OK"
        sumario[f"I{6 + n}"], sumario[f"J{6 + n}"], sumario[f"K{6 + n}"] = receita[0], f"LAB {sufixo}", f"PAD {sufixo}"
    aba_receita(book, "REC MODELO", "NOME DO PRODUTO", None, None, [], [], None)
    conf = book.create_sheet("Conferência")
    conf.append(["CONFERÊNCIA DA PLANILHA ORIGINAL"])
    conf.append(["Nº", "Produto", "Item", "O que encontrei", "Como ficou na nova planilha", "Ação sugerida"])
    conf.append([1, "Pão Alfa 500 g", "Dois 'rendimento real'", "Valores 20 e 33.", "Mantidos os dois.", "Definir qual vale."])
    conf.append([2, "Mini Beta / Teste Pão Gama", "Nomes", "Acentos variados.", "Padronizado.", "—"])
    conf.append([3, "Vários produtos", "Sem data de revisão", "Só alguns tinham data.", "Virou campo.", "Preencher."])
    conf.append([4, "Beta / Pão", "Ambíguo", "Texto.", "—", "Conferir."])
    data = BytesIO()
    book.save(data)
    return data.getvalue()


class LeituraDaPlanilha(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.plano = receitas.ler(planilha_receitas(), "Receitas ficticias.xlsx")
        cls.por_aba = {r["aba"]: r for r in cls.plano["receitas"]}

    def pend(self, aba, codigo):
        return [p for p in self.por_aba[aba]["pendencias"] if p["codigo"].startswith(codigo)]

    def test_so_abas_rec_viram_receitas(self):
        self.assertEqual(sorted(self.por_aba), ["REC Gama", "REC Mini Beta", "REC Pão Alfa"])
        motivos = {i["aba"]: i["motivo"] for i in self.plano["ignoradas"]}
        self.assertEqual(motivos["REC MODELO"], "modelo")
        self.assertEqual(motivos["LAB Pão Alfa"], "pesagem derivada da receita")
        self.assertEqual(len(self.plano["ignoradas"]), 9)  # 3 modelos + 6 pesagens
        self.assertEqual(self.por_aba["REC Pão Alfa"]["derivadas"], ["LAB Pão Alfa", "PAD Pão Alfa"])
        self.assertEqual(len(self.por_aba["REC Pão Alfa"]["itens"]), 5)  # LAB/PAD não somam ingredientes de novo

    def test_recalcula_massa_e_rendimento_com_percentual_de_panificacao(self):
        r = self.por_aba["REC Pão Alfa"]
        self.assertAlmostEqual(r["massa"], 10 * (0.7 + 0.3 + 0.6 + 0.05 + 0.02))  # 16,7 kg: soma > 100%
        self.assertAlmostEqual(r["rendimento"]["teorico"], 16.7 / 0.5)
        self.assertFalse(self.pend("REC Pão Alfa", "farinhas-100"))  # só as farinhas somam 100%
        self.assertEqual(r["revisao"]["data"], "2026-11-05")

    def test_dois_rendimentos_reais_nao_sao_escolhidos(self):
        r = self.por_aba["REC Pão Alfa"]
        self.assertEqual([x["valor"] for x in r["rendimento"]["reais"]], [20, 33])
        self.assertIsNone(r["rendimento"]["usar"])
        self.assertEqual(self.pend("REC Pão Alfa", "rendimento-duplo")[0]["gravidade"], "bloqueia")

    def test_erro_de_formula_so_no_rotulo_avisa_sem_bloquear(self):
        erro = self.pend("REC Pão Alfa", "erro-formula-A10")
        self.assertEqual(len(erro), 1)
        self.assertEqual(erro[0]["gravidade"], "aviso")
        self.assertIn("não entra no cálculo", erro[0]["texto"])

    def test_erro_ou_vazio_no_calculo_nao_vira_zero(self):
        r = self.por_aba["REC Gama"]
        sal = next(i for i in r["itens"] if i["nome"] == "Sal")
        self.assertIsNone(sal["pct"])
        self.assertIsNone(r["massa"])  # sem um %, não há massa total
        self.assertIsNone(r["rendimento"]["teorico"])
        gravidades = {p["codigo"].split("-1")[0]: p["gravidade"] for p in r["pendencias"]}
        self.assertEqual(gravidades["sem-pct"], "bloqueia")
        self.assertEqual(self.pend("REC Gama", "erro-formula-C14")[0]["gravidade"], "bloqueia")
        self.assertEqual(self.pend("REC Gama", "farinhas-100")[0]["gravidade"], "aviso")  # 90%
        self.assertEqual(r["uso"], "teste")

    def test_pacote_de_12_fica_explicito_e_a_confirmar(self):
        r = self.por_aba["REC Mini Beta"]
        self.assertEqual(r["conversao"], {"unidade": "pacote", "un_por_embalagem": 12, "confirmada": False,
                                          "origem": "Rendimento em pacotes (unid. ÷ 12) (linha 41)"})
        self.assertTrue(self.pend("REC Mini Beta", "conversao-pacote"))
        self.assertEqual(r["rendimento"]["usar"], "teorico")  # sem rendimento real: custo provisório
        self.assertTrue(self.pend("REC Mini Beta", "sem-real"))
        cobertura = r["adicionais"][0]
        self.assertEqual((cobertura["qtd"], cobertura["un"], cobertura["incluir"]), (0.3, None, False))
        self.assertIn("4 unidades e 100 g", self.pend("REC Mini Beta", "peso-final")[0]["texto"])

    def test_conferencia_vinculada_por_nome_e_ambigua_fica_geral(self):
        self.assertTrue(self.pend("REC Pão Alfa", "conferencia-3"))
        self.assertTrue(self.pend("REC Mini Beta", "conferencia-4"))
        self.assertTrue(self.pend("REC Gama", "conferencia-4"))
        gerais = {c["linha"]: c["sem_vinculo"] for c in self.plano["conferencia_geral"]}
        self.assertEqual(gerais[5], ["Vários produtos"])
        self.assertEqual(gerais[6], ["Pão"])  # "Pão" casa com mais de uma receita
        self.assertTrue(self.pend("REC Mini Beta", "conferencia-6"))  # "Beta" casa só com Mini Beta

    def test_arquivo_sem_receitas_e_recusado(self):
        book = Workbook()
        data = BytesIO()
        book.save(data)
        with self.assertRaises(ValueError):
            receitas.ler(data.getvalue(), "vazio.xlsx")


@unittest.skipUnless(TEST_DB, "defina TEST_DATABASE_URL com um banco local descartável")
class ImportacaoComBanco(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        migrate()

    def setUp(self):
        with connect() as conn:
            conn.execute("TRUNCATE caseirinho_cbs.cadastros")
        self.client = app.test_client()

    def enviar(self, dados=None, nome="Receitas ficticias.xlsx"):
        dados = planilha_receitas() if dados is None else dados
        return self.client.post("/receitas/importar", data={"csrf": csrf_token(), "arquivo": (BytesIO(dados), nome)},
                                headers=AUTH, content_type="multipart/form-data")

    def confirmar(self, pagina):
        token = re.search(r'name="token" value="([0-9a-f]{32})"', pagina).group(1)
        return self.client.post("/receitas/confirmar", data={"csrf": csrf_token(), "token": token}, headers=AUTH)

    def entidades(self):
        return {(e["tipo"], e["id"]): e for e in self.client.get("/api/cadastros", headers=AUTH).get_json()["entidades"]}

    def contar(self):
        with connect() as conn:
            return conn.execute("SELECT count(*) AS n FROM caseirinho_cbs.cadastros").fetchone()["n"]

    def test_confere_antes_grava_ao_confirmar_e_reimportar_nao_duplica(self):
        resposta = self.enviar()
        pagina = resposta.get_data(as_text=True)
        self.assertEqual(resposta.status_code, 200)
        self.assertIn("Confirmar importação", pagina)
        self.assertIn("3 produtos novos", pagina)
        self.assertIn("20 e 33: escolher", pagina)
        self.assertEqual(self.contar(), 0)
        resposta = self.confirmar(pagina)
        self.assertEqual(resposta.status_code, 303)
        self.assertTrue(resposta.headers["Location"].endswith("/#prod"))
        e = self.entidades()
        tipos = sorted(t for t, _ in e)
        self.assertEqual(tipos.count("produto"), 3)
        self.assertEqual(tipos.count("receita"), 3)
        self.assertEqual(tipos.count("importacao"), 1)
        # Açúcar e Açucar viram um só insumo; Farinha, Farinha integral, Água, Sal, Óleo de soja, Fermento.
        insumos = sorted(i for t, i in e if t == "insumo")
        self.assertEqual(insumos, ["i-acucar", "i-agua", "i-farinha", "i-farinha-integral", "i-fermento",
                                   "i-oleo-de-soja", "i-sal"])
        self.assertEqual(e[("insumo", "i-acucar")]["dados"]["precos"], [])  # sem preço: custo pendente
        receita = e[("receita", "r-pao-alfa")]["dados"]
        self.assertEqual(receita["origem"]["aba"], "REC Pão Alfa")
        self.assertEqual(receita["origem"]["arquivo"], "Receitas ficticias.xlsx")
        self.assertEqual(receita["itens"][0]["linha"], 12)
        self.assertEqual(e[("produto", "p-mini-beta")]["dados"]["unidade"], "pacote")
        self.assertEqual(e[("produto", "p-gama")]["dados"]["uso"], "teste")
        total = self.contar()
        # Mesmo arquivo de novo: nada muda.
        pagina = self.enviar().get_data(as_text=True)
        self.assertIn("Nenhuma alteração", pagina)
        self.assertNotIn("Confirmar importação", pagina)
        self.assertEqual(self.contar(), total)

    def test_reimportacao_alterada_preserva_decisoes_da_tela(self):
        self.confirmar(self.enviar().get_data(as_text=True))
        atual = self.entidades()[("receita", "r-pao-alfa")]
        dados = atual["dados"]
        dados["rendimento"].update(usar="real", escolhido=33, confirmado=True)
        dados["itens"][0]["insumo"] = "i-farinha-integral"  # remapeado na tela
        r = self.client.post("/api/cadastros", headers=JSON, json={"alteracoes": [
            {"tipo": "receita", "id": "r-pao-alfa", "base": atual["versao"], "dados": dados}]})
        self.assertEqual(r.status_code, 200)
        self.assertIn("Nenhuma alteração", self.enviar().get_data(as_text=True))  # decisão na tela não é desfeita

        def mais_sal(receita):
            if receita[0] != "REC Pão Alfa":
                return receita
            itens = [(n, 0.03 if n == "Sal" else p, o) for n, p, o in receita[4]]
            return receita[:4] + (itens,) + receita[5:]
        pagina = self.enviar(planilha_receitas(mais_sal)).get_data(as_text=True)
        self.assertIn("sal: % alterado", pagina)
        self.assertEqual(self.confirmar(pagina).status_code, 303)
        novo = self.entidades()[("receita", "r-pao-alfa")]["dados"]
        self.assertEqual(novo["versao"], 2)
        self.assertEqual((novo["rendimento"]["usar"], novo["rendimento"]["escolhido"]), ("real", 33))
        self.assertEqual(novo["itens"][0]["insumo"], "i-farinha-integral")
        historico = self.client.get("/api/cadastros/receita/r-pao-alfa/historico", headers=AUTH).get_json()["versoes"]
        self.assertEqual(len(historico), 3)  # importação, decisão na tela, reimportação

    def test_ingrediente_casa_com_insumo_existente_e_ignora_exemplo(self):
        self.client.post("/api/cadastros", headers=JSON, json={"alteracoes": [
            {"tipo": "insumo", "id": "i-acucar-refinado", "base": None,
             "dados": {"nome": "Açúcar refinado", "apelidos": ["acucar"], "precos": []}},
            {"tipo": "insumo", "id": "i9", "base": None, "dados": {"nome": "Sal", "demo": True, "precos": []}}]})
        pagina = self.enviar().get_data(as_text=True)
        self.confirmar(pagina)
        e = self.entidades()
        alfa = e[("receita", "r-pao-alfa")]["dados"]
        self.assertEqual(next(i["insumo"] for i in alfa["itens"] if i["nome"] == "Açúcar"), "i-acucar-refinado")
        self.assertEqual(next(i["insumo"] for i in alfa["itens"] if i["nome"] == "Sal"), "i-sal")
        self.assertNotIn(("insumo", "i-acucar"), e)

    def test_erros_de_envio(self):
        self.assertEqual(self.enviar(b"nao e planilha").status_code, 400)
        self.assertEqual(self.enviar(planilha_receitas(), nome="receitas.xls").status_code, 400)
        r = self.client.post("/receitas/importar", data={"csrf": csrf_token()}, headers=AUTH)
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/receitas/confirmar", data={"csrf": csrf_token(), "token": "x"}, headers=AUTH)
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/receitas/confirmar", data={"csrf": csrf_token(), "token": "0" * 32}, headers=AUTH)
        self.assertEqual(r.status_code, 410)
        self.assertEqual(self.contar(), 0)

    def test_aba_produtos_tem_envio_de_receitas(self):
        pagina = self.client.get("/", headers=AUTH).get_data(as_text=True)
        self.assertIn('action="/receitas/importar"', pagina)
        self.assertIn('data-aba="prod"', pagina)


if __name__ == "__main__":
    unittest.main()
