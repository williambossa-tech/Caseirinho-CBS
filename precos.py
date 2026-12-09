"""Preço de insumo a partir de documento: XML de NF-e ou PDF (nota, orçamento ou tabela de preços).

Fluxo: enviar → interpretar → revisar (insumo, conteúdo da embalagem, créditos, vigência) → confirmar.
Só grava preços no cadastro de insumos (tabela cadastros, nova versão de cada insumo alterado).
Não registra compra nem crédito na Apuração mensal: quando a nota já está lá (planilha Fiscal-io ou
lançamento na tela), o preço guarda só o vínculo com ela.

- Imposto destacado não vira crédito sozinho: o crédito apropriável de cada tributo começa "não informado".
- Do XML vêm os valores do documento; do PDF, só o que o texto permite ler, marcado para conferir. PDF sem
  texto (digitalizado) não é lido: o servidor não tem OCR, e os campos ficam em branco para digitar.
- Um documento mais antigo que o preço vigente entra no histórico sem substituí-lo (vale a maior vigência).
- Reenviar o mesmo documento não duplica: cada item vira um preço com identificador próprio.
"""
import copy
import hashlib
import io
import json
import re
import secrets
import shutil
import tempfile
import time
import unicodedata
from datetime import date, datetime, timezone
from pathlib import Path

import psycopg
from defusedxml import ElementTree
from flask import Blueprint, abort, render_template, request
from pypdf import PdfReader

import cadastros
from db import connect

bp = Blueprint("precos", __name__)
PASTA = Path(tempfile.gettempdir()) / "caseirinho-precos"
VALIDADE = 2 * 3600
TRIBUTOS = ("icms", "ipi", "st", "pis", "cofins", "cbs", "ibs")
NOMES = dict(icms="ICMS", ipi="IPI", st="ICMS-ST", pis="PIS", cofins="COFINS", cbs="CBS", ibs="IBS")
INCLUIDO = dict(icms=True, pis=True, cofins=True, ipi=False, st=False, cbs=False, ibs=False)
FONTES = dict(nfe="Nota fiscal (XML)", pdf="Nota fiscal (PDF)", orcamento="Orçamento", tabela="Tabela do fornecedor")
UNIDADES = ("kg", "g", "l", "ml", "un")
MASSA, VOLUME = dict(kg=1, g=0.001), dict(l=1, ml=0.001)
UN_COMPRA = dict(kg="kg", kgs="kg", quilo="kg", g="g", gr="g", grs="g", l="l", lt="l", lts="l", litro="l", ml="ml")
NUM = r"\d{1,3}(?:\.\d{3})*(?:,\d+)?|\d+(?:,\d+)?"
LINHA_PDF = re.compile(rf"^(?P<desc>.*?[A-Za-zÀ-ú].*?)\s+(?P<qtd>{NUM})\s+(?P<un>KG|KGS|G|GR|UN|UND|UNID|CX|SC|SACO|PCT|PC|FD|L|LT|ML|DZ|BD|GL)\s+"
                       rf"(?P<unit>{NUM})\s+(?P<total>{NUM})\s*$", re.I)
EMBALAGEM = re.compile(r"(?:(\d+)\s*[xX]\s*)?(\d+(?:[.,]\d+)?)\s*(KG|G|GR|L|LT|ML)\b", re.I)


class Erro(ValueError):
    pass


def chave(texto):
    t = unicodedata.normalize("NFKD", str(texto or "")).encode("ascii", "ignore").decode().lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", t).split())


def numero_xml(texto):
    try:
        return float(texto) if texto not in (None, "") else None
    except ValueError:
        return None


def numero_br(texto):
    """Número digitado ou lido em formato brasileiro (1.234,56) ou com ponto decimal. Vazio = None."""
    t = re.sub(r"\s|R\$|%", "", str(texto or ""))
    if not t:
        return None
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    try:
        return float(t)
    except ValueError:
        raise Erro(f"Número inválido: {texto}") from None


def converter(qtd, de, para, densidade=None):
    if qtd is None or not de or not para:
        return None
    if de == para:
        return qtd
    if de in MASSA and para in MASSA:
        return qtd * MASSA[de] / MASSA[para]
    if de in VOLUME and para in VOLUME:
        return qtd * VOLUME[de] / VOLUME[para]
    if densidade and densidade > 0 and de in VOLUME and para in MASSA:
        return qtd * VOLUME[de] * densidade / MASSA[para]
    if densidade and densidade > 0 and de in MASSA and para in VOLUME:
        return qtd * MASSA[de] / densidade / VOLUME[para]
    return None


def conteudo_sugerido(un_compra, descricao):
    """Conteúdo de cada unidade comprada. Unidade de massa ou volume na nota é certa; o tamanho da embalagem
    lido da descrição ("25KG", "12X500G") é só sugestão a conferir."""
    u = UN_COMPRA.get(chave(un_compra))
    if u:
        return dict(conteudo=1.0, un=u, incerto=False, origem=f"unidade da nota ({un_compra})")
    achados = EMBALAGEM.findall(descricao or "")
    if len(achados) == 1:
        mult, valor, un = achados[0]
        qtd = float(valor.replace(",", ".")) * (int(mult) if mult else 1)
        return dict(conteudo=qtd, un=UN_COMPRA[chave(un)], incerto=True,
                    origem=f"lido da descrição ({''.join(x for x in achados[0] if x)}): conferir")
    return dict(conteudo=None, un=None, incerto=True, origem="informe o conteúdo de cada unidade comprada")


# ---------- XML de NF-e ----------
def ler_xml(dados):
    try:
        raiz = ElementTree.fromstring(dados)
    except Exception:
        raise Erro("XML inválido ou ilegível.") from None
    for no in raiz.iter():
        no.tag = no.tag.split("}")[-1]
    nfe = next(raiz.iter("infNFe"), None)
    if nfe is None:
        raise Erro("O XML não é de NF-e. Para NFS-e, orçamento ou tabela, envie o PDF ou lance na aba Insumos.")

    def txt(no, caminho):
        return (no.findtext(caminho) or "").strip() if no is not None else ""

    if txt(nfe, "ide/finNFe") != "1":
        raise Erro("Envie a NF-e normal da compra. Complementar, ajuste ou devolução não formam preço de insumo.")
    total = nfe.find("total/ICMSTot")
    emissao = (txt(nfe, "ide/dhEmi") or txt(nfe, "ide/dEmi"))[:10]
    doc = dict(chave=nfe.get("Id", "").removeprefix("NFe"), numero=txt(nfe, "ide/nNF"), serie=txt(nfe, "ide/serie"),
               emissao=emissao or None, emitente=txt(nfe, "emit/xNome"),
               cnpj=txt(nfe, "emit/CNPJ") or txt(nfe, "emit/CPF"))
    linhas = []
    for det in nfe.findall("det"):
        prod, imp = det.find("prod"), det.find("imposto")
        trib = {}

        def grupo(pai):
            g = imp.find(pai) if imp is not None else None
            return next(iter(g), None) if g is not None and len(g) else None

        icms = grupo("ICMS")
        if icms is not None:
            trib["icms"] = dict(base=numero_xml(txt(icms, "vBC")), aliq=numero_xml(txt(icms, "pICMS")),
                                valor=numero_xml(txt(icms, "vICMS")))
            st = numero_xml(txt(icms, "vICMSST"))
            if st:
                trib["st"] = dict(base=numero_xml(txt(icms, "vBCST")), aliq=numero_xml(txt(icms, "pICMSST")), valor=st)
        ipi = imp.find("IPI/IPITrib") if imp is not None else None
        if ipi is not None:
            trib["ipi"] = dict(base=numero_xml(txt(ipi, "vBC")), aliq=numero_xml(txt(ipi, "pIPI")), valor=numero_xml(txt(ipi, "vIPI")))
        for k, tag in (("pis", "PIS"), ("cofins", "COFINS")):
            g = grupo(tag)
            if g is not None:
                trib[k] = dict(base=numero_xml(txt(g, "vBC")), aliq=numero_xml(txt(g, f"p{tag}")), valor=numero_xml(txt(g, f"v{tag}")))
        ibscbs = imp.find("IBSCBS") if imp is not None else None
        g = ibscbs.find("gIBSCBS") if ibscbs is not None else None
        if g is not None:
            base = numero_xml(txt(g, "vBC"))
            trib["cbs"] = dict(base=base, aliq=numero_xml(txt(g, "gCBS/pCBS")), valor=numero_xml(txt(g, "gCBS/vCBS")))
            uf, mun = numero_xml(txt(g, "gIBSUF/pIBSUF")), numero_xml(txt(g, "gIBSMun/pIBSMun"))
            vibs = numero_xml(txt(g, "vIBS"))
            if vibs is None:
                partes = [numero_xml(txt(g, "gIBSUF/vIBSUF")), numero_xml(txt(g, "gIBSMun/vIBSMun"))]
                vibs = sum(p for p in partes if p is not None) if any(p is not None for p in partes) else None
            trib["ibs"] = dict(base=base, aliq=(uf or 0) + (mun or 0) if uf is not None or mun is not None else None, valor=vibs)
        un, desc = txt(prod, "uCom"), txt(prod, "xProd")
        linhas.append(dict(
            item=det.get("nItem", ""), codigo=txt(prod, "cProd"), descricao=desc, ncm=txt(prod, "NCM"), cfop=txt(prod, "CFOP"),
            quantidade=numero_xml(txt(prod, "qCom")), un_compra=un, valor=numero_xml(txt(prod, "vProd")),
            desconto=numero_xml(txt(prod, "vDesc")), frete=numero_xml(txt(prod, "vFrete")),
            seguro=numero_xml(txt(prod, "vSeg")), outras=numero_xml(txt(prod, "vOutro")),
            cclass=txt(ibscbs, "cClassTrib") if ibscbs is not None else "", tributos=trib, editavel=False,
            sugestao=conteudo_sugerido(un, desc), incertos=[]))
    if not linhas:
        raise Erro("A NF-e não tem itens.")
    # Frete, seguro, outras despesas e desconto: por item quando a nota informa; senão, rateados pelo valor dos produtos.
    soma = sum(l["valor"] or 0 for l in linhas)
    rateios = []
    for campo, tag, nome in (("frete", "vFrete", "frete"), ("seguro", "vSeg", "seguro"), ("outras", "vOutro", "outras despesas"),
                             ("desconto", "vDesc", "desconto")):
        valor_total = numero_xml(txt(total, tag)) or 0
        if any(l[campo] for l in linhas):
            rateios.append(f"{nome} informado por item na nota")
        elif valor_total and soma:
            for l in linhas:
                l[campo] = round(valor_total * (l["valor"] or 0) / soma, 2)
            rateios.append(f"{nome} da nota (R$ {valor_total:.2f}) rateado pelo valor dos produtos".replace(".", ","))
    for l in linhas:
        for campo in ("frete", "seguro", "outras", "desconto"):
            l[campo] = l[campo] or 0
    return dict(fonte="nfe", documento=doc, linhas=linhas, rateio="; ".join(rateios), texto=None, sem_texto=False)


# ---------- PDF ----------
def linhas_do_texto(texto):
    """Itens no formato "descrição quantidade unidade valor-unitário valor-total". Tudo fica para conferir."""
    linhas = []
    for bruta in texto.splitlines():
        m = LINHA_PDF.match(" ".join(bruta.split()))
        if not m:
            continue
        qtd, unit, total = (numero_br(m[k]) for k in ("qtd", "unit", "total"))
        incertos = ["descricao", "quantidade", "un_compra", "valor"]
        aviso = "" if qtd and unit and total and abs(qtd * unit - total) <= max(0.02, total * 0.01) else \
            "quantidade × valor unitário não bate com o total: confira"
        desc = m["desc"].strip()
        linhas.append(dict(item=str(len(linhas) + 1), codigo="", descricao=desc, ncm="", cfop="", quantidade=qtd,
                           un_compra=m["un"].upper(), valor=total, desconto=0, frete=0, seguro=0, outras=0, cclass="",
                           tributos={}, editavel=True, sugestao=conteudo_sugerido(m["un"], desc), incertos=incertos,
                           aviso=aviso, origem=" ".join(bruta.split())))
        if len(linhas) >= 200:
            break
    return linhas


def ler_pdf(dados, fonte):
    try:
        leitor = PdfReader(io.BytesIO(dados))
        texto = "\n".join((p.extract_text() or "") for p in list(leitor.pages)[:20])[:60000]
    except Exception:
        raise Erro("PDF inválido ou ilegível.") from None
    vazio = lambda n: dict(item=str(n), codigo="", descricao="", ncm="", cfop="", quantidade=None, un_compra="", valor=None,
                           desconto=0, frete=0, seguro=0, outras=0, cclass="", tributos={}, editavel=True,
                           sugestao=dict(conteudo=None, un=None, incerto=True, origem="informe"), incertos=[], manual=True)
    if not texto.strip():
        return dict(fonte=fonte, documento=dict(chave="", numero="", serie="", emissao=None, emitente="", cnpj=""),
                    linhas=[vazio(i) for i in range(1, 4)], rateio="", texto="", sem_texto=True)
    chaves = {re.sub(r"\s", "", c) for c in re.findall(r"(?<!\d)(?:\d{4}\s?){10}\d{4}(?!\d)", texto)}
    datas = re.findall(r"(?<!\d)(\d{2})/(\d{2})/(\d{4})(?!\d)", texto)
    emissao = None
    if datas:
        d, m, a = datas[0]
        try:
            emissao = date(int(a), int(m), int(d)).isoformat()
        except ValueError:
            emissao = None
    linhas = linhas_do_texto(texto)
    linhas += [vazio(len(linhas) + i) for i in range(1, 3)]
    doc = dict(chave=next(iter(chaves)) if len(chaves) == 1 else "", numero="", serie="", emissao=emissao, emitente="", cnpj="")
    return dict(fonte=fonte, documento=doc, linhas=linhas, rateio="", texto=texto[:20000], sem_texto=False,
                incertos_doc=["emissao"] if emissao else [])


# ---------- Insumos, vínculos e prévia ----------
def insumos_atuais(conn):
    vivos = cadastros.atuais(conn)
    return {i: r for (t, i), r in vivos.items() if t == "insumo" and r["dados"] is not None}


def sugerir_insumo(insumos, linha, cnpj):
    for iid, r in insumos.items():
        for c in r["dados"].get("codigos_fornecedor") or []:
            if cnpj and c.get("cnpj") == cnpj and c.get("codigo") and c.get("codigo") == linha["codigo"]:
                return iid, "vínculo anterior deste fornecedor"
    alvo = f" {chave(linha['descricao'])} "
    melhores, maior = set(), 0
    for iid, r in insumos.items():
        if r["dados"].get("demo"):
            continue
        for nome in [r["dados"].get("nome")] + list(r["dados"].get("apelidos") or []):
            n = chave(nome)
            if len(n) >= 3 and f" {n} " in alvo:
                if len(n) > maior:
                    melhores, maior = {iid}, len(n)
                elif len(n) == maior:
                    melhores.add(iid)
    if len(melhores) == 1:
        return next(iter(melhores)), "sugerido pelo nome: conferir"
    return None, "ambíguo: escolha o insumo" if melhores else "escolha o insumo"


def na_apuracao(conn, chave_doc):
    if not chave_doc:
        return None
    if conn.execute("SELECT 1 FROM caseirinho_cbs.documentos WHERE chave = %s", (chave_doc,)).fetchone():
        return "planilha Fiscal-io"
    if conn.execute("SELECT 1 FROM caseirinho_cbs.itens WHERE documento = %s LIMIT 1", (chave_doc,)).fetchone():
        return "lançamento na tela"
    return None


def id_preco(plano, linha):
    d = plano["documento"]
    base = f"{d.get('chave') or d.get('numero') or plano['arquivo']}|{linha['item']}|{linha['descricao']}"
    return "doc-" + hashlib.sha1(base.encode()).hexdigest()[:16]


def preparar(conn, plano):
    """Completa o plano com insumos sugeridos, vínculo com a apuração e situação de cada linha."""
    insumos = insumos_atuais(conn)
    plano["documento"]["apuracao"] = na_apuracao(conn, plano["documento"].get("chave"))
    for l in plano["linhas"]:
        l["insumo"], l["motivo"] = sugerir_insumo(insumos, l, plano["documento"].get("cnpj")) if l["descricao"] else (None, "")
        l["id"] = id_preco(plano, l)
        l["ja_lancado"] = [iid for iid, r in insumos.items() if any(p.get("id") == l["id"] for p in r["dados"].get("precos") or [])]
    opcoes = sorted(((iid, r["dados"].get("nome", iid), r["dados"].get("un"), bool(r["dados"].get("demo"))) for iid, r in insumos.items()),
                    key=lambda x: chave(x[1]))
    return opcoes


def vigente(insumo):
    precos = [p for p in insumo.get("precos") or [] if p.get("vigencia")]
    return max(precos, key=lambda p: (p["vigencia"], p.get("registrado_em") or ""), default=None)


def credito(escolha, outro, destacado):
    """Crédito apropriável informado pelo usuário. Em branco = não informado (o motor deixa o custo provisório)."""
    if outro not in (None, ""):
        return numero_br(outro)
    if escolha == "destacado":
        return destacado
    if escolha == "zero":
        return 0.0
    return None


def montar(conn, plano, form):
    """Lê as decisões da revisão e monta as novas versões dos insumos. Devolve (alterações, resultado, erros)."""
    insumos = insumos_atuais(conn)
    doc = dict(plano["documento"])
    editavel = plano["fonte"] != "nfe"
    if editavel:
        doc["numero"] = form.get("doc_numero", "").strip()[:60]
        doc["emitente"] = form.get("doc_emitente", "").strip()[:120]
    novos, resultado, erros = {}, [], []
    agora = datetime.now(timezone.utc).isoformat()
    for i, l in enumerate(plano["linhas"]):
        if not form.get(f"incluir_{i}"):
            continue
        rot = f"Linha {l['item']}"
        try:
            if editavel:
                desc = form.get(f"desc_{i}", "").strip()[:200]
                qtd, valor = numero_br(form.get(f"qtd_{i}")), numero_br(form.get(f"valor_{i}"))
                un_compra = form.get(f"un_{i}", "").strip()[:20]
                desconto = numero_br(form.get(f"desconto_{i}")) or 0
                frete = numero_br(form.get(f"frete_{i}")) or 0
            else:
                desc, qtd, valor, un_compra = l["descricao"], l["quantidade"], l["valor"], l["un_compra"]
                desconto, frete = l["desconto"], l["frete"]
            conteudo, un_conteudo = numero_br(form.get(f"conteudo_{i}")), form.get(f"unc_{i}", "")
            vig = form.get(f"vig_{i}", "")
            iid = form.get(f"insumo_{i}", "")
            creditos = {t: credito(form.get(f"cred_{t}_{i}"), form.get(f"credv_{t}_{i}"), (l["tributos"].get(t) or {}).get("valor"))
                        for t in TRIBUTOS}
        except Erro as exc:
            erros.append(f"{rot}: {exc}")
            continue
        falta = []
        if iid not in insumos:
            falta.append("insumo")
        if not desc:
            falta.append("descrição")
        if not qtd or qtd <= 0:
            falta.append("quantidade")
        if valor is None or valor < 0:
            falta.append("valor")
        if not conteudo or conteudo <= 0 or un_conteudo not in UNIDADES:
            falta.append("conteúdo de cada unidade comprada")
        try:
            vig = date.fromisoformat(vig).isoformat()
        except ValueError:
            falta.append("início da vigência")
        if falta:
            erros.append(f"{rot} ({desc or 'sem descrição'}): informe {', '.join(falta)}.")
            continue
        insumo = (novos.get(iid) or insumos[iid]["dados"])
        if converter(1, un_conteudo, insumo.get("un"), insumo.get("densidade")) is None:
            erros.append(f"{rot}: {un_conteudo} não converte para {insumo.get('un')} ({insumo.get('nome')}). "
                         "Litro e quilo só convertem com a densidade cadastrada no insumo.")
            continue
        if iid not in novos:
            novos[iid] = copy.deepcopy(insumos[iid]["dados"])
        dados = novos[iid]
        if any(p.get("id") == l["id"] for p in dados.get("precos") or []):
            resultado.append(dict(insumo=dados.get("nome"), descricao=desc, situacao="já lançado: ignorado", vigencia=vig))
            continue
        tributos = {}
        for t in TRIBUTOS:
            x = l["tributos"].get(t)
            if x or creditos[t] is not None:
                x = x or {}
                tributos[t] = dict(base=x.get("base"), aliq=x.get("aliq"), valor=x.get("valor"), incluido=INCLUIDO[t], credito=creditos[t])
        anterior = vigente(dados)
        preco = dict(id=l["id"], vigencia=vig, data=doc.get("emissao") or vig, fonte=plano["fonte"],
                     documento=dict(chave=doc.get("chave") or "", numero=doc.get("numero") or "", serie=doc.get("serie") or "",
                                    emitente=doc.get("emitente") or "", cnpj=doc.get("cnpj") or "", item=l["item"],
                                    codigo=l["codigo"], descricao=desc, ncm=l["ncm"], cclass=l.get("cclass") or "",
                                    arquivo=plano["arquivo"], na_apuracao=bool(doc.get("apuracao")),
                                    registro=doc.get("apuracao")),
                     quantidade=qtd, un_compra=un_compra, conteudo=conteudo, un_conteudo=un_conteudo, valor=valor,
                     desconto=desconto, frete=frete, seguro=l.get("seguro") or 0, outras=l.get("outras") or 0,
                     rateio=plano.get("rateio") or "", tributos=tributos, preco_futuro=None, tributos_pendentes=editavel,
                     obs=f"Importado de {FONTES[plano['fonte']]}." + (" Valores lidos do PDF e conferidos na revisão." if editavel else ""),
                     registrado_em=agora)
        dados.setdefault("precos", []).append(preco)
        if l["codigo"] and doc.get("cnpj"):
            codigos = dados.setdefault("codigos_fornecedor", [])
            if not any(c.get("cnpj") == doc["cnpj"] and c.get("codigo") == l["codigo"] for c in codigos):
                codigos.append(dict(cnpj=doc["cnpj"], codigo=l["codigo"], descricao=desc))
        qtd_consumo = converter(qtd * conteudo, un_conteudo, dados.get("un"), dados.get("densidade"))
        por_fora = sum((tributos.get(t) or {}).get("valor") or 0 for t in ("ipi", "st"))
        bruto = (valor - desconto + frete + preco["seguro"] + preco["outras"] + por_fora) / qtd_consumo
        aviso = ""
        if anterior and vig < anterior["vigencia"]:
            v = anterior["vigencia"]
            aviso = f"Vigência anterior ao preço vigente ({v[8:10]}/{v[5:7]}/{v[:4]}): entra no histórico sem substituí-lo."
        sem_credito = [NOMES[t] for t in TRIBUTOS if (tributos.get(t) or {}).get("valor") and tributos[t]["credito"] is None]
        resultado.append(dict(insumo=dados.get("nome"), descricao=desc, situacao="novo preço", vigencia=vig,
                              bruto=bruto, un=dados.get("un"), aviso=aviso,
                              sem_credito=", ".join(sem_credito)))
    alteracoes = [dict(tipo="insumo", id=iid, base=insumos[iid]["versao"], dados=d) for iid, d in novos.items()
                  if d != insumos[iid]["dados"]]
    return alteracoes, resultado, erros


# ---------- Rotas ----------
def limpar():
    if PASTA.exists():
        for pasta in PASTA.iterdir():
            try:
                if time.time() - pasta.stat().st_mtime > VALIDADE:
                    shutil.rmtree(pasta, ignore_errors=True)
            except FileNotFoundError:
                continue


def revisar(conn, plano, token, form=None, erros=None, status=200):
    opcoes = preparar(conn, plano)
    return render_template("precos.html", plano=plano, token=token, opcoes=opcoes, form=form, erros=erros or [],
                           tributos=TRIBUTOS, nomes=NOMES, unidades=UNIDADES, fontes=FONTES), status


@bp.post("/precos/documento")
def documento():
    arquivo = request.files.get("arquivo")
    fonte = request.form.get("fonte", "nfe")
    if fonte not in FONTES:
        abort(400)
    if not arquivo or not arquivo.filename:
        return render_template("precos.html", erro="Selecione o documento (XML de NF-e ou PDF)."), 400
    nome = Path(arquivo.filename).name
    ext = Path(nome).suffix.lower()
    try:
        if ext == ".xml":
            plano = ler_xml(arquivo.read())
        elif ext == ".pdf":
            plano = ler_pdf(arquivo.read(), "pdf" if fonte == "nfe" else fonte)
        else:
            raise Erro(f"{nome}: envie o XML da NF-e ou um PDF.")
    except Erro as exc:
        return render_template("precos.html", erro=str(exc)), 400
    plano["arquivo"] = nome
    plano = json.loads(json.dumps(plano, ensure_ascii=False))
    limpar()
    token = secrets.token_hex(16)
    (PASTA / token).mkdir(parents=True)
    (PASTA / token / "plano.json").write_text(json.dumps(plano, ensure_ascii=False))
    try:
        with connect() as conn:
            return revisar(conn, plano, token)
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return render_template("precos.html", erro=cadastros.SEM_TABELA), 503


@bp.post("/precos/confirmar")
def confirmar():
    token = request.form.get("token", "")
    if not re.fullmatch(r"[0-9a-f]{32}", token):
        abort(400)
    caminho = PASTA / token / "plano.json"
    if not caminho.exists():
        return render_template("precos.html", erro="Este envio expirou ou já foi gravado. Envie o documento de novo."), 410
    plano = json.loads(caminho.read_text())
    try:
        with connect() as conn:
            preparar(conn, plano)  # refeito agora: o banco pode ter mudado desde a revisão
            alteracoes, resultado, erros = montar(conn, plano, request.form)
            if erros:
                return revisar(conn, plano, token, form=request.form, erros=erros, status=400)
            if not resultado:
                return revisar(conn, plano, token, form=request.form, erros=["Marque ao menos uma linha para gravar."], status=400)
            if alteracoes:
                cadastros.gravar(conn, alteracoes, f"preço por documento: {plano['arquivo']}")
    except cadastros.Conflito:
        return render_template("precos.html", erro="Os insumos mudaram durante a revisão. Nada foi gravado; envie o documento de novo."), 409
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return render_template("precos.html", erro=cadastros.SEM_TABELA), 503
    shutil.rmtree(PASTA / token, ignore_errors=True)
    return render_template("precos.html", resultado=resultado, plano=plano, gravados=len(alteracoes))
