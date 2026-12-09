"""Preço de insumo por documento (XML de NF-e ou PDF). Dados fictícios."""
import re
import unittest
from io import BytesIO

from apoio import AUTH, TEST_DB

from app import app, csrf_token  # noqa: E402
from db import connect, migrate  # noqa: E402
import cadastros  # noqa: E402
import precos  # noqa: E402

CHAVE = "35261299999999000199550010000012341000012345"


def nfe(fin="1", frete_total="30.00", itens=None):
    itens = itens or [
        dict(n=1, cod="F25", desc="FARINHA FICTICIA TIPO 1 SC 25KG", ncm="11010010", un="SC", q="10.0000", v="1500.00",
             icms=("1500.00", "0.00", "0.00"), pis=("1500.00", "1.65", "24.75"), cofins=("1500.00", "7.60", "114.00"),
             cbs=("1500.00", "0.90", "13.50"), ibs=("0.05", "0.05", "1.50")),
        dict(n=2, cod="OL1", desc="OLEO FICTICIO", ncm="15079011", un="KG", q="20.0000", v="300.00",
             icms=("300.00", "12.00", "36.00"), pis=None, cofins=None, cbs=None, ibs=None, ipi=("300.00", "5.00", "15.00")),
    ]
    dets = ""
    for i in itens:
        imp = f'<ICMS><ICMS00><vBC>{i["icms"][0]}</vBC><pICMS>{i["icms"][1]}</pICMS><vICMS>{i["icms"][2]}</vICMS></ICMS00></ICMS>'
        if i.get("ipi"):
            imp += f'<IPI><IPITrib><vBC>{i["ipi"][0]}</vBC><pIPI>{i["ipi"][1]}</pIPI><vIPI>{i["ipi"][2]}</vIPI></IPITrib></IPI>'
        if i.get("pis"):
            imp += f'<PIS><PISAliq><vBC>{i["pis"][0]}</vBC><pPIS>{i["pis"][1]}</pPIS><vPIS>{i["pis"][2]}</vPIS></PISAliq></PIS>'
        if i.get("cofins"):
            imp += (f'<COFINS><COFINSAliq><vBC>{i["cofins"][0]}</vBC><pCOFINS>{i["cofins"][1]}</pCOFINS>'
                    f'<vCOFINS>{i["cofins"][2]}</vCOFINS></COFINSAliq></COFINS>')
        if i.get("cbs"):
            imp += (f'<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>{i["cbs"][0]}</vBC>'
                    f'<gIBSUF><pIBSUF>{i["ibs"][0]}</pIBSUF><vIBSUF>0.75</vIBSUF></gIBSUF>'
                    f'<gIBSMun><pIBSMun>{i["ibs"][1]}</pIBSMun><vIBSMun>0.75</vIBSMun></gIBSMun><vIBS>{i["ibs"][2]}</vIBS>'
                    f'<gCBS><pCBS>{i["cbs"][1]}</pCBS><vCBS>{i["cbs"][2]}</vCBS></gCBS></gIBSCBS></IBSCBS>')
        dets += (f'<det nItem="{i["n"]}"><prod><cProd>{i["cod"]}</cProd><xProd>{i["desc"]}</xProd><NCM>{i["ncm"]}</NCM>'
                 f'<CFOP>5101</CFOP><uCom>{i["un"]}</uCom><qCom>{i["q"]}</qCom><vProd>{i["v"]}</vProd></prod>'
                 f'<imposto>{imp}</imposto></det>')
    return (f'<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe{CHAVE}" versao="4.00">'
            f'<ide><nNF>1234</nNF><serie>1</serie><finNFe>{fin}</finNFe><tpNF>1</tpNF><dhEmi>2026-12-02T10:00:00-03:00</dhEmi></ide>'
            f'<emit><CNPJ>99999999000199</CNPJ><xNome>FORNECEDOR FICTICIO LTDA</xNome></emit>{dets}'
            f'<total><ICMSTot><vProd>1800.00</vProd><vFrete>{frete_total}</vFrete></ICMSTot></total>'
            f'</infNFe></NFe></nfeProc>').encode()


def pdf(linhas):
    """PDF mínimo com texto (Helvetica). Sem linhas, um PDF sem texto, como um documento digitalizado."""
    texto = "".join(f"BT /F1 10 Tf 40 {780 - 14 * n} Td ({l}) Tj ET\n" for n, l in enumerate(linhas))
    conteudo = texto.encode("latin-1")
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(conteudo) + conteudo + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"]
    saida, posicoes = b"%PDF-1.4\n", []
    for n, o in enumerate(objs, 1):
        posicoes.append(len(saida))
        saida += b"%d 0 obj\n" % n + o + b"\nendobj\n"
    xref = len(saida)
    saida += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % p for p in posicoes)
    return saida + b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)


class LeituraDeDocumentos(unittest.TestCase):
    def test_nfe_le_itens_tributos_e_rateia_o_frete_da_nota(self):
        plano = precos.ler_xml(nfe())
        doc, (farinha, oleo) = plano["documento"], plano["linhas"]
        self.assertEqual((doc["chave"], doc["numero"], doc["emissao"], doc["cnpj"]), (CHAVE, "1234", "2026-12-02", "99999999000199"))
        self.assertEqual((farinha["quantidade"], farinha["un_compra"], farinha["valor"]), (10.0, "SC", 1500.0))
        self.assertEqual(farinha["tributos"]["pis"], dict(base=1500.0, aliq=1.65, valor=24.75))
        self.assertEqual(farinha["tributos"]["cbs"], dict(base=1500.0, aliq=0.9, valor=13.5))
        self.assertEqual(farinha["tributos"]["ibs"]["valor"], 1.5)
        self.assertAlmostEqual(farinha["tributos"]["ibs"]["aliq"], 0.1)
        self.assertEqual(oleo["tributos"]["ipi"]["valor"], 15.0)
        # Frete só no total da nota: rateado pelo valor dos produtos (1500 e 300 de 1800).
        self.assertEqual((farinha["frete"], oleo["frete"]), (25.0, 5.0))
        self.assertIn("rateado pelo valor dos produtos", plano["rateio"])

    def test_conteudo_da_embalagem_e_sugestao_a_conferir(self):
        farinha, oleo = precos.ler_xml(nfe())["linhas"]
        self.assertEqual((farinha["sugestao"]["conteudo"], farinha["sugestao"]["un"], farinha["sugestao"]["incerto"]), (25.0, "kg", True))
        self.assertEqual((oleo["sugestao"]["conteudo"], oleo["sugestao"]["un"], oleo["sugestao"]["incerto"]), (1.0, "kg", False))
        self.assertEqual(precos.conteudo_sugerido("CX", "COPO FICTICIO 12X500ML")["conteudo"], 6000.0)
        self.assertIsNone(precos.conteudo_sugerido("UN", "TAMPA FICTICIA")["conteudo"])

    def test_recusa_xml_que_nao_forma_preco(self):
        with self.assertRaisesRegex(precos.Erro, "normal da compra"):
            precos.ler_xml(nfe(fin="4"))
        with self.assertRaisesRegex(precos.Erro, "não é de NF-e"):
            precos.ler_xml(b"<CompNfse><Nfse/></CompNfse>")
        with self.assertRaisesRegex(precos.Erro, "inválido"):
            precos.ler_xml(b"<nfe")

    def test_pdf_com_texto_vira_linhas_para_conferir(self):
        plano = precos.ler_pdf(pdf(["ORCAMENTO FICTICIO 05/12/2026", "Acucar cristal ficticio 50 KG 4,20 210,00",
                                    "Fermento ficticio 2 KG 30,00 61,00"]), "orcamento")
        acucar, fermento = plano["linhas"][:2]
        self.assertEqual((acucar["descricao"], acucar["quantidade"], acucar["un_compra"], acucar["valor"]),
                         ("Acucar cristal ficticio", 50.0, "KG", 210.0))
        self.assertIn("valor", acucar["incertos"])
        self.assertIn("não bate", fermento["aviso"])  # 2 × 30 ≠ 61: não corrige, avisa
        self.assertEqual(plano["documento"]["emissao"], "2026-12-05")
        self.assertEqual(len(plano["linhas"]), 4)  # duas linhas lidas e duas em branco para digitar
        self.assertFalse(plano["sem_texto"])

    def test_pdf_sem_texto_nao_inventa_valores(self):
        plano = precos.ler_pdf(pdf([]), "pdf")
        self.assertTrue(plano["sem_texto"])
        self.assertTrue(all(l["valor"] is None and l["quantidade"] is None for l in plano["linhas"]))
        with self.assertRaisesRegex(precos.Erro, "inválido"):
            precos.ler_pdf(b"%PDF-quebrado", "pdf")


@unittest.skipUnless(TEST_DB, "defina TEST_DATABASE_URL com um banco local descartável")
class PrecosComBanco(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        migrate()

    def setUp(self):
        self.client = app.test_client()
        with connect() as conn:
            conn.execute("TRUNCATE caseirinho_cbs.cadastros, caseirinho_cbs.documentos, caseirinho_cbs.itens")
            cadastros.gravar(conn, [
                dict(tipo="insumo", id="i-farinha", base=None, dados=dict(nome="Farinha ficticia", apelidos=[], un="kg", precos=[
                    dict(id="antigo", vigencia="2026-12-10", quantidade=1, conteudo=1, un_conteudo="kg", valor=5, tributos={})])),
                dict(tipo="insumo", id="i-oleo", base=None, dados=dict(nome="Oleo ficticio", apelidos=[], un="l", precos=[])),
            ], "teste")

    def enviar(self, dados, nome="nota.xml", fonte="nfe"):
        return self.client.post("/precos/documento", data={"csrf": csrf_token(), "fonte": fonte, "arquivo": (BytesIO(dados), nome)},
                                headers=AUTH, content_type="multipart/form-data")

    def confirmar(self, pagina, **campos):
        token = re.search(r'name="token" value="([0-9a-f]{32})"', pagina).group(1)
        return self.client.post("/precos/confirmar", data={"csrf": csrf_token(), "token": token, **campos}, headers=AUTH)

    def insumo(self, iid):
        with connect() as conn:
            return cadastros.atuais(conn, [("insumo", iid)])[("insumo", iid)]

    def contagens(self):
        with connect() as conn:
            return [conn.execute(f"SELECT count(*) FROM caseirinho_cbs.{t}").fetchone()["count"] for t in ("documentos", "itens", "vendas")]

    def test_revisa_e_grava_preco_sem_presumir_credito(self):
        antes = self.contagens()
        r = self.enviar(nfe())
        pagina = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn("sugerido pelo nome: conferir", pagina)
        self.assertIn('<option value="i-farinha" selected>', pagina)
        self.assertIn("não está na apuração", pagina)
        self.assertEqual(self.insumo("i-farinha")["versao"], 1)  # nada gravado na revisão
        r = self.confirmar(pagina, incluir_0="1", insumo_0="i-farinha", conteudo_0="25", unc_0="kg", vig_0="2026-12-02",
                           cred_icms_0="zero", cred_pis_0="destacado", credv_cofins_0="100,5")
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True)[:500])
        corpo = r.get_data(as_text=True)
        self.assertIn("Preços gravados", corpo)
        self.assertIn("entra no histórico sem substituí-lo", corpo)  # 02/12 é anterior ao preço de 10/12
        i = self.insumo("i-farinha")
        self.assertEqual(i["versao"], 2)
        novo = [p for p in i["dados"]["precos"] if p["id"] != "antigo"][0]
        self.assertEqual((novo["quantidade"], novo["conteudo"], novo["un_conteudo"], novo["valor"], novo["frete"]), (10.0, 25.0, "kg", 1500.0, 25.0))
        t = novo["tributos"]
        self.assertEqual((t["icms"]["credito"], t["pis"]["credito"], t["cofins"]["credito"]), (0.0, 24.75, 100.5))
        self.assertIsNone(t["cbs"]["credito"])  # destacado sem indicação: crédito não informado
        self.assertFalse(t["cbs"]["incluido"])
        self.assertEqual(novo["documento"]["chave"], CHAVE)
        self.assertFalse(novo["documento"]["na_apuracao"])
        self.assertEqual(i["dados"]["codigos_fornecedor"], [dict(cnpj="99999999000199", codigo="F25", descricao="FARINHA FICTICIA TIPO 1 SC 25KG")])
        self.assertEqual(self.contagens(), antes)  # nada na apuração
        # Reenvio: o item já lançado aparece marcado e não duplica.
        pagina = self.enviar(nfe()).get_data(as_text=True)
        self.assertIn("já lançado", pagina)
        self.assertIn("vínculo anterior deste fornecedor", pagina)
        r = self.confirmar(pagina, incluir_0="1", insumo_0="i-farinha", conteudo_0="25", unc_0="kg", vig_0="2026-12-02")
        self.assertIn("já lançado: ignorado", r.get_data(as_text=True))
        self.assertEqual(self.insumo("i-farinha")["versao"], 2)

    def test_vincula_nota_que_ja_esta_na_apuracao(self):
        with connect() as conn:
            conn.execute("INSERT INTO caseirinho_cbs.documentos VALUES (%s, '2026-12-01', 'Fiscal-io ficticio.xlsx', 2, 'ok', 13.5, '{}')", (CHAVE,))
        antes = self.contagens()
        pagina = self.enviar(nfe()).get_data(as_text=True)
        self.assertIn("nota registrada (planilha Fiscal-io)", pagina)
        self.confirmar(pagina, incluir_0="1", insumo_0="i-farinha", conteudo_0="25", unc_0="kg", vig_0="2026-12-12")
        novo = [p for p in self.insumo("i-farinha")["dados"]["precos"] if p["id"] != "antigo"][0]
        self.assertEqual((novo["documento"]["na_apuracao"], novo["documento"]["registro"]), (True, "planilha Fiscal-io"))
        self.assertEqual(self.contagens(), antes)

    def test_erros_voltam_para_a_revisao_sem_gravar(self):
        pagina = self.enviar(nfe()).get_data(as_text=True)
        r = self.confirmar(pagina, incluir_0="1", insumo_0="", conteudo_0="25", unc_0="kg", vig_0="2026-12-02",
                           incluir_1="1", insumo_1="i-oleo", conteudo_1="1", unc_1="kg", vig_1="2026-12-02")
        corpo = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 400)
        self.assertIn("informe insumo", corpo)
        self.assertIn("kg não converte para l", corpo)  # sem densidade, quilo não vira litro
        self.assertIn('value="25"', corpo)  # o que foi digitado continua na tela
        self.assertEqual((self.insumo("i-farinha")["versao"], self.insumo("i-oleo")["versao"]), (1, 1))
        r = self.confirmar(pagina)
        self.assertIn("Marque ao menos uma linha", r.get_data(as_text=True))

    def test_pdf_digitado_fica_com_tributos_a_informar(self):
        pagina = self.enviar(pdf([]), "orcamento.pdf", "orcamento").get_data(as_text=True)
        self.assertIn("não tem OCR", pagina)
        r = self.confirmar(pagina, doc_emitente="Fornecedor ficticio", incluir_0="1", desc_0="Farinha ficticia", qtd_0="2",
                           un_0="SC", valor_0="1.234,50", conteudo_0="25", unc_0="kg", insumo_0="i-farinha", vig_0="2026-12-20")
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True)[:800])
        novo = [p for p in self.insumo("i-farinha")["dados"]["precos"] if p["id"] != "antigo"][0]
        self.assertEqual((novo["fonte"], novo["valor"], novo["tributos"], novo["tributos_pendentes"]), ("orcamento", 1234.5, {}, True))
        self.assertEqual(novo["documento"]["emitente"], "Fornecedor ficticio")

    def test_envios_invalidos(self):
        self.assertEqual(self.enviar(b"x", "nota.txt").status_code, 400)
        self.assertEqual(self.enviar(nfe(fin="4")).status_code, 400)
        r = self.client.post("/precos/documento", data={"csrf": csrf_token()}, headers=AUTH)
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/precos/confirmar", data={"csrf": csrf_token(), "token": "0" * 32}, headers=AUTH)
        self.assertEqual(r.status_code, 410)
        r = self.client.post("/precos/documento", data={"arquivo": (BytesIO(nfe()), "nota.xml")}, headers=AUTH,
                             content_type="multipart/form-data")
        self.assertEqual(r.status_code, 403)  # sem CSRF

    def test_formulario_na_aba_insumos(self):
        pagina = self.client.get("/", headers=AUTH).get_data(as_text=True)
        self.assertIn('action="/precos/documento"', pagina)
        self.assertIn('data-aba="ins"', pagina)


if __name__ == "__main__":
    unittest.main()
