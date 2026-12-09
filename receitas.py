"""Importação das receitas de produção (planilha "Receitas e Pesagem").

Fluxo: enviar o arquivo → interpretar → prévia com pendências → confirmar. Só as abas "REC ..." são
receitas; as abas "LAB ..." e "PAD ..." são pesagens calculadas da receita e não são importadas, e os
modelos ("... MODELO") são ignorados. O Sumário vincula as abas e a Conferência traz as divergências
registradas na revisão da planilha.

Os percentuais são de panificação (sobre o total de farinha): a soma de todos os ingredientes passa de
100% e só as farinhas devem somar 100%. Os valores derivados (peso de cada ingrediente, massa total e
rendimento teórico) são recalculados aqui e comparados com os valores gravados na planilha. Erro de
fórmula ou campo vazio nunca vira zero: vira pendência.
"""
import copy
import hashlib
import json
import re
import secrets
import shutil
import tempfile
import time
import unicodedata
from datetime import date, datetime, timezone
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import psycopg
from flask import Blueprint, abort, redirect, render_template, request
from openpyxl import load_workbook

import cadastros
from db import connect

ERROS = ("#REF!", "#N/A", "#VALUE!", "#DIV/0!", "#NAME?", "#NUM!", "#NULL!")
TOLERANCIA = 1e-6
PASTA = Path(tempfile.gettempdir()) / "caseirinho-receitas"
VALIDADE = 2 * 3600

bp = Blueprint("receitas", __name__)


def chave(texto):
    """Nome normalizado para comparar: minúsculas, sem acento e com espaços simples."""
    texto = unicodedata.normalize("NFKD", str(texto or "")).encode("ascii", "ignore").decode()
    return " ".join(texto.lower().split())


def slug(texto):
    return re.sub(r"[^a-z0-9]+", "-", chave(texto)).strip("-")[:70] or "sem-nome"


def numero(valor):
    """Número da célula, ou None para vazio, texto ou erro (nunca zero por omissão)."""
    if isinstance(valor, bool) or valor is None:
        return None
    if isinstance(valor, (int, float)):
        return int(valor) if float(valor).is_integer() else float(valor)
    return None


def data_iso(valor):
    if isinstance(valor, datetime):
        return valor.date().isoformat()
    if isinstance(valor, date):
        return valor.isoformat()
    return None


def erro_celula(valor):
    return isinstance(valor, str) and valor.strip() in ERROS


def perto(a, b):
    return a is not None and b is not None and abs(a - b) <= TOLERANCIA * max(1.0, abs(a), abs(b))


class Aba:
    """Uma aba lida duas vezes: com as fórmulas e com os valores gravados pelo Excel."""

    def __init__(self, formulas, valores):
        self.f, self.v = formulas, valores
        self.titulo = formulas.title

    def valor(self, linha, coluna):
        return self.v.cell(linha, coluna).value

    def formula(self, linha, coluna):
        valor = self.f.cell(linha, coluna).value
        return valor if isinstance(valor, str) and valor.startswith("=") else None

    def achar(self, *rotulos, colunas=range(1, 9), linhas=None):
        """Primeira célula cujo texto começa com um dos rótulos (comparação normalizada)."""
        alvos = [chave(r) for r in rotulos]
        for linha in linhas or range(1, self.v.max_row + 1):
            for coluna in colunas:
                texto = self.valor(linha, coluna)
                if isinstance(texto, str) and any(chave(texto).startswith(a) for a in alvos):
                    return linha, coluna
        return None


def ler_receita(aba, pendencias):
    """Lê uma aba REC. pendencias recebe dicionários {codigo, texto, gravidade, fonte}."""
    def pend(codigo, texto, gravidade="aviso", fonte=None):
        pendencias.append(dict(codigo=codigo, texto=texto, gravidade=gravidade, fonte=fonte or aba.titulo))

    def ao_lado(*rotulos, salto=2, colunas=range(1, 6)):
        pos = aba.achar(*rotulos, colunas=colunas)
        if not pos:
            return None, None
        return aba.valor(pos[0], pos[1] + salto), (pos[0], pos[1] + salto)

    titulo = aba.achar("RECEITA DE PRODUÇÃO")
    nome = aba.valor(titulo[0] + 2, titulo[1]) if titulo else None
    if not isinstance(nome, str) or not nome.strip():
        pend("sem-nome", "Nome do produto não encontrado abaixo de RECEITA DE PRODUÇÃO.", "bloqueia")
        nome = aba.titulo.removeprefix("REC ").strip()
    nome = " ".join(nome.split())

    emissao, _ = ao_lado("Data de emissão", salto=1)
    revisao_data, _ = ao_lado("Data de revisão", salto=1)
    revisao_num, _ = ao_lado("Nº revisão", salto=1)
    elaborador, _ = ao_lado("Elaborador", salto=1, colunas=range(1, 3))
    aprovador, _ = ao_lado("Aprovada por", salto=1, colunas=range(3, 5))
    farinha, cel_farinha = ao_lado("Total de farinha do lote")
    corte, cel_corte = ao_lado("Peso de corte")
    massa_planilha, cel_massa = ao_lado("Total da massa")
    teorico_planilha, cel_teorico = ao_lado("Rendimento teórico")

    revisao = dict(numero=numero(revisao_num) if numero(revisao_num) is not None else (str(revisao_num).strip() or None
                                                                                     if revisao_num is not None else None),
                   data=data_iso(revisao_data), emissao=data_iso(emissao),
                   elaborador=(elaborador or "").strip() or None, aprovador=(aprovador or "").strip() or None)
    if not revisao["data"]:
        pend("sem-data-revisao", "Receita sem data de revisão.")
    if revisao["numero"] is None:
        pend("sem-numero-revisao", "Receita sem número de revisão.")
    if not revisao["elaborador"]:
        pend("sem-elaborador", "Receita sem elaborador.", "info")

    farinha_kg, corte_g = numero(farinha), numero(corte)
    if farinha_kg is None or farinha_kg <= 0:
        pend("sem-farinha", "Total de farinha do lote ausente ou inválido.", "bloqueia")
        farinha_kg = None
    if corte_g is None or corte_g <= 0:
        pend("sem-corte", "Peso de corte ausente ou inválido: não há rendimento teórico.", "bloqueia")
        corte_g = None

    # Tabela de ingredientes: do cabeçalho "Ingrediente" até a seção de observações.
    cab = aba.achar("Ingrediente", colunas=(2,))
    obs = aba.achar("OBSERVAÇÕES DA RECEITA", colunas=(1,))
    itens = []
    calculo = set()  # células que entram no cálculo (para classificar erros de fórmula)
    for cel in (cel_farinha, cel_corte, cel_massa, cel_teorico):
        if cel:
            calculo.add(cel)
    if not cab:
        pend("sem-tabela", "Tabela de ingredientes não encontrada.", "bloqueia")
    else:
        fim = obs[0] if obs else aba.v.max_row + 1
        for linha in range(cab[0] + 1, fim):
            calculo.update((linha, c) for c in range(2, 6))
            nome_item = aba.valor(linha, 2)
            if nome_item is None or (isinstance(nome_item, str) and not nome_item.strip()):
                continue
            pct_bruto = aba.valor(linha, 3)
            pct = numero(pct_bruto)
            lab = numero(aba.valor(linha, 5))
            peso_planilha = numero(aba.valor(linha, 4))
            item = dict(id=str(len(itens) + 1), ordem=len(itens) + 1, nome=" ".join(str(nome_item).split()),
                        pct=pct, qtd=None, un="kg", lab=int(lab) if lab is not None and lab == int(lab) else lab,
                        linha=linha, peso_planilha=peso_planilha)
            if pct is None:
                pend(f"sem-pct-{linha}", f"{item['nome']} (linha {linha}) sem % sobre a farinha: fica fora do custo.",
                     "bloqueia")
            elif pct < 0:
                pend(f"pct-negativo-{linha}", f"{item['nome']} (linha {linha}) com % negativo.", "bloqueia")
                item["pct"] = None
            itens.append(item)
        if not itens:
            pend("sem-itens", "Receita sem ingredientes.", "bloqueia")

    # Recalcula pesos, massa e rendimento teórico; compara com o que a planilha gravou.
    massa = None
    if farinha_kg is not None and itens and all(i["pct"] is not None for i in itens):
        massa = sum(i["pct"] * farinha_kg for i in itens)
        for i in itens:
            calculado = i["pct"] * farinha_kg
            if i["peso_planilha"] is not None and not perto(calculado, i["peso_planilha"]):
                pend(f"peso-divergente-{i['linha']}",
                     f"{i['nome']}: peso na planilha {i['peso_planilha']:g} kg × recalculado {calculado:g} kg "
                     f"(% × farinha).")
        if numero(massa_planilha) is not None and not perto(massa, numero(massa_planilha)):
            pend("massa-divergente", f"Total da massa na planilha {numero(massa_planilha):g} kg × recalculado {massa:g} kg.")
    teorico = massa / (corte_g / 1000) if massa is not None and corte_g else None
    if teorico is not None and numero(teorico_planilha) is not None and not perto(teorico, numero(teorico_planilha)):
        pend("teorico-divergente",
             f"Rendimento teórico na planilha {numero(teorico_planilha):g} × recalculado {teorico:g} unidades.")

    farinhas = [i for i in itens if chave(i["nome"]).startswith("farinha")]
    if not farinhas:
        pend("sem-farinhas", "Nenhum ingrediente começa com 'Farinha': não dá para conferir a base de 100%.")
    elif any(i["pct"] is None for i in farinhas) or not perto(sum(i["pct"] for i in farinhas), 1.0):
        soma = sum(i["pct"] or 0 for i in farinhas)
        pend("farinhas-100", f"As farinhas somam {soma * 100:.4g}% (deveriam somar 100%).")
    ordens = [i["lab"] for i in itens if i["lab"] is not None]
    if not ordens:
        pend("sem-pesagem-lab", "Sem ordem de pré-pesagem no laboratório.", "info")
    elif sorted(ordens) != list(range(1, len(ordens) + 1)):
        pend("ordem-lab", "Ordem de pré-pesagem do laboratório com números repetidos ou pulados.")

    # Observações e parâmetros (rótulo na coluna A, valor na coluna C).
    reais, informados, adicionais, parametros = [], [], [], []
    conversao, peso_final_texto, sobra = None, None, None
    if obs:
        for linha in range(obs[0] + 1, aba.v.max_row + 1):
            rotulo, valor = aba.valor(linha, 1), aba.valor(linha, 3)
            if not isinstance(rotulo, str) or not rotulo.strip():
                continue
            rotulo = " ".join(rotulo.split())
            calculo.add((linha, 3))
            k = chave(rotulo)
            if erro_celula(valor):
                pend(f"erro-obs-{linha}", f"{rotulo}: erro de fórmula ({valor}).", "bloqueia")
                continue
            if k.startswith("rendimento real"):
                if numero(valor) is None:
                    pend(f"real-invalido-{linha}", f"{rotulo} sem número.")
                else:
                    reais.append(dict(rotulo=rotulo, valor=numero(valor), linha=linha))
            elif k.startswith("rendimento em pacotes"):
                fator = re.search(r"[÷/]\s*(\d+)", rotulo) or re.search(r"/\s*(\d+)", aba.formula(linha, 3) or "")
                conversao = dict(unidade="pacote", un_por_embalagem=int(fator.group(1)) if fator else None,
                                 origem=f"{rotulo} (linha {linha})", confirmada=False)
                pend("conversao-pacote",
                     f"{rotulo}: conversão comercial de {conversao['un_por_embalagem'] or '?'} unidades por pacote. "
                     "Confirme antes de usar no custo.")
            elif k.startswith("rendimento"):
                if numero(valor) is not None:
                    informados.append(dict(rotulo=rotulo, valor=numero(valor), linha=linha))
                    pend(f"rendimento-informado-{linha}",
                         f"{rotulo} = {numero(valor):g}, sem unidade (unidades ou pacotes?). Não é usado no custo "
                         "até ser confirmado.")
            elif k.startswith("peso do produto final"):
                peso_final_texto = str(valor)
                achado = re.search(r"(\d+(?:[.,]\d+)?)\s*g\s*\((\d+)\s*unidades?\)", peso_final_texto)
                sugestao = (f" Leitura sugerida: embalagem com {achado.group(2)} unidades e {achado.group(1)} g."
                            if achado else "")
                pend("peso-final", f"Peso do produto final informado como texto: '{peso_final_texto}'.{sugestao} "
                     "Confirme o peso final e a unidade comercial.")
            elif k.startswith("sobra de massa"):
                sobra = dict(rotulo=rotulo, valor=numero(valor), un=None, linha=linha)
                pend("sobra-massa", f"Sobra de massa = {valor} sem unidade. Não é descontada do rendimento.")
            elif "cobertura" in k:
                medida = re.fullmatch(r"\s*(\d+(?:[.,]\d+)?)\s*(kg|g)\b(.*)", str(valor)) if isinstance(valor, str) else None
                adicionais.append(dict(
                    nome=rotulo, qtd=float(medida.group(1).replace(",", ".")) if medida else numero(valor),
                    un=medida.group(2) if medida else None, base=(medida.group(3).strip() if medida else "") or None,
                    texto=None if numero(valor) is not None else str(valor), incluir=False, insumo=None, linha=linha))
                pend(f"cobertura-{linha}", f"{rotulo} = {valor}: insumo fora da tabela de %. "
                     "Confirme a unidade e se entra no custo.")
            else:
                parametros.append(dict(rotulo=rotulo, valor=valor if not isinstance(valor, datetime) else data_iso(valor),
                                       linha=linha))
                if k.startswith("farinha do farinhador"):
                    pend("farinhador", f"{rotulo} = {valor} sem unidade.", "info")

    if len(reais) > 1:
        valores = " e ".join(f"{r['valor']:g}" for r in reais)
        pend("rendimento-duplo", f"Há {len(reais)} rendimentos reais ({valores}). Escolha qual vale; "
             "nenhum é usado automaticamente.", "bloqueia")
        usar = None
    elif len(reais) == 1 and teorico is not None and reais[0]["valor"] > teorico * 1.0001:
        pend("real-maior", f"Rendimento real {reais[0]['valor']:g} maior que o teórico {teorico:.2f}. "
             "Confira o corte ou o rendimento antes de usar.", "bloqueia")
        usar = None
    elif len(reais) == 1:
        usar = "real"
    else:
        usar = "teorico"
        pend("sem-real", "Sem rendimento real: o custo usa o rendimento teórico e fica provisório.")

    # Erros de fórmula: os que estão em células de cálculo bloqueiam; os de rótulo só avisam.
    for linha in range(1, aba.f.max_row + 1):
        for coluna in range(1, aba.f.max_column + 1):
            formula = aba.formula(linha, coluna) or ""
            valor = aba.valor(linha, coluna)
            if not (any(e in formula for e in ERROS) or erro_celula(valor)):
                continue
            ref = aba.f.cell(linha, coluna).coordinate
            if (linha, coluna) in calculo:
                pend(f"erro-formula-{ref}", f"Erro de fórmula em {ref} ({formula or valor}), célula usada no cálculo.",
                     "bloqueia")
            else:
                pend(f"erro-formula-{ref}", f"Erro de fórmula em {ref} ({formula or valor}). A célula é só um rótulo "
                     f"(valor exibido: {valor!r}) e não entra no cálculo; corrija na planilha.")

    return dict(nome=nome, revisao=revisao, farinha_kg=farinha_kg, corte_g=corte_g, massa=massa,
                rendimento=dict(teorico=teorico, reais=reais, informados=informados, usar=usar,
                                escolhido=None, perda_pct=None, confirmado=False),
                conversao=conversao, peso_final_g=None, peso_final_texto=peso_final_texto, sobra=sobra,
                itens=itens, adicionais=adicionais, parametros=parametros)


def ler_conferencia(aba):
    """Linhas da aba Conferência: Nº, Produto, Item, O que encontrei, Como ficou, Ação sugerida."""
    cab = aba.achar("Nº", colunas=(1,))
    linhas = []
    if not cab:
        return linhas
    for linha in range(cab[0] + 1, aba.v.max_row + 1):
        produto = aba.valor(linha, 2)
        if not produto:
            continue
        campos = [aba.valor(linha, c) for c in range(1, 7)]
        linhas.append(dict(linha=linha, numero=campos[0], produto=str(campos[1]), item=campos[2] or "",
                           encontrado=campos[3] or "", ficou=campos[4] or "", acao=campos[5] or ""))
    return linhas


def vincular(conferencia, nomes):
    """Liga cada linha da Conferência às receitas pelo nome do produto; o que for ambíguo fica geral."""
    alvos = {chave(n): n for n in nomes}
    sem_parenteses = {re.sub(r"\s*\(.*?\)", "", k).strip(): n for k, n in alvos.items()}
    por_receita, gerais = {}, []
    for c in conferencia:
        destinos, soltas = set(), []
        for parte in c["produto"].split(" / ") if chave(c["produto"]) not in alvos else [c["produto"]]:
            k = chave(parte)
            k_limpo = re.sub(r"\s*\(.*?\)", "", k).strip()
            if k in alvos:
                destinos.add(alvos[k])
            elif k_limpo in sem_parenteses:
                destinos.add(sem_parenteses[k_limpo])
            else:
                candidatos = [n for a, n in alvos.items() if k_limpo and k_limpo in a]
                if len(candidatos) == 1:
                    destinos.add(candidatos[0])
                else:
                    soltas.append(parte)
        for nome in destinos:
            por_receita.setdefault(nome, []).append(c)
        if soltas or not destinos:
            gerais.append(dict(c, sem_vinculo=soltas or [c["produto"]]))
    return por_receita, gerais


def ler(dados, arquivo):
    """Interpreta a planilha inteira. Retorna o plano de importação sem acessar o banco."""
    with ZipFile(BytesIO(dados)) as zipado:
        if sum(p.file_size for p in zipado.infolist()) > 80_000_000:
            raise ValueError("Planilha excede o limite descompactado.")
    formulas = load_workbook(BytesIO(dados), data_only=False)
    valores = load_workbook(BytesIO(dados), data_only=True)
    abas = {ws.title: Aba(ws, valores[ws.title]) for ws in formulas.worksheets}
    por_chave = {chave(t): t for t in abas}

    def tipo(titulo):
        prefixo = titulo.split(" ", 1)[0].upper()
        return prefixo if prefixo in ("REC", "LAB", "PAD") else None

    modelos = [t for t in abas if tipo(t) and chave(t).endswith(" modelo")]
    rec = [t for t in abas if tipo(t) == "REC" and t not in modelos]
    if not rec:
        raise ValueError("Nenhuma aba de receita (REC ...) encontrada. Envie a planilha Receitas e Pesagem.")

    sumario = {}
    if "sumario" in por_chave:
        aba = abas[por_chave["sumario"]]
        cab = aba.achar("Aba da receita", colunas=range(1, 15))
        if cab:
            for linha in range(cab[0] + 1, aba.v.max_row + 1):
                nome_rec = aba.valor(linha, cab[1])
                if isinstance(nome_rec, str) and nome_rec.strip():
                    sumario[nome_rec.strip()] = dict(
                        linha=linha, lab=aba.valor(linha, cab[1] + 1), pad=aba.valor(linha, cab[1] + 2),
                        conferencia=aba.valor(linha, 7), numero=aba.valor(linha, 1))
    conferencia = ler_conferencia(abas[por_chave["conferencia"]]) if "conferencia" in por_chave else []

    receitas = []
    for titulo in rec:
        pendencias = []
        r = ler_receita(abas[titulo], pendencias)
        s = sumario.get(titulo)
        derivadas = []
        if s:
            for k in ("lab", "pad"):
                if s[k] in abas:
                    derivadas.append(s[k])
                elif s[k]:
                    pendencias.append(dict(codigo=f"sem-{k}", texto=f"Aba {s[k]} indicada no Sumário não existe.",
                                           gravidade="aviso", fonte="Sumário"))
            if s["conferencia"] and s["conferencia"] != "OK":
                pendencias.append(dict(codigo="sumario-verificar",
                                       texto=f"O Sumário marca a conferência como {s['conferencia']}.",
                                       gravidade="aviso", fonte=f"Sumário, linha {s['linha']}"))
        else:
            pendencias.append(dict(codigo="fora-do-sumario", texto="Aba não listada no Sumário.", gravidade="aviso",
                                   fonte="Sumário"))
            sufixo = titulo[4:]
            derivadas = [t for t in (f"LAB {sufixo}", f"PAD {sufixo}") if t in abas]
        r.update(aba=titulo, derivadas=derivadas, sumario_linha=s["linha"] if s else None, pendencias=pendencias)
        receitas.append(r)

    por_receita, gerais = vincular(conferencia, [r["nome"] for r in receitas])
    for r in receitas:
        for c in por_receita.get(r["nome"], []):
            acao = str(c["acao"]).strip()
            texto = f"{c['item']}: {c['encontrado']} Na planilha nova: {c['ficou']}"
            if acao and acao != "—":
                texto += f" Ação: {acao}"
            r["pendencias"].append(dict(codigo=f"conferencia-{c['linha']}", texto=texto,
                                        gravidade="aviso" if acao and acao != "—" else "info",
                                        fonte=f"Conferência, linha {c['linha']}"))
        texto_conf = " ".join(chave(f"{c['item']} {c['encontrado']}") for c in por_receita.get(r["nome"], []))
        k = chave(r["nome"])
        r["uso"] = "teste" if k.startswith("teste") else "antiga" if "antiga" in texto_conf else "em_uso"
        if r["uso"] != "em_uso":
            r["pendencias"].append(dict(codigo="uso", gravidade="aviso", fonte=r["aba"],
                                        texto=f"Receita marcada como {'teste' if r['uso'] == 'teste' else 'versão antiga'}: "
                                              "confirme se está em uso."))

    ignoradas = [dict(aba=t, motivo="modelo") for t in modelos]
    vinculadas = {d for r in receitas for d in r["derivadas"]}
    ignoradas += [dict(aba=t, motivo="pesagem derivada da receita") for t in abas if tipo(t) in ("LAB", "PAD")
                  and t not in modelos]
    soltas = [t for t in abas if tipo(t) in ("LAB", "PAD") and t not in modelos and t not in vinculadas]
    return dict(arquivo=arquivo, receitas=receitas, conferencia_geral=gerais, ignoradas=ignoradas,
                derivadas_sem_receita=soltas, sumario=len(sumario))


# ---------- Comparação com os cadastros e gravação ----------

def assinatura(r):
    """Hash do que veio da planilha (para reimportar sem duplicar)."""
    campos = {k: r[k] for k in ("nome", "revisao", "farinha_kg", "corte_g", "rendimento", "conversao",
                                "peso_final_texto", "sobra", "itens", "adicionais", "parametros", "uso")}
    campos["pendencias"] = sorted((p["codigo"], p["texto"]) for p in r["pendencias"])
    return hashlib.sha256(json.dumps(campos, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def planejar(conn, plano):
    """Compara o plano com o banco: produtos novos ou existentes, receitas novas, alteradas ou iguais."""
    atuais = cadastros.atuais(conn)
    vivos = {k: v for k, v in atuais.items() if v["dados"] is not None}
    insumos = {}
    for (tipo, ident), row in vivos.items():
        if tipo == "insumo" and not row["dados"].get("demo"):
            for nome in [row["dados"].get("nome", "")] + list(row["dados"].get("apelidos", [])):
                insumos.setdefault(chave(nome), ident)
    agora = datetime.now(timezone.utc).isoformat()
    novos_insumos, linhas, alteracoes = {}, [], []  # novos_insumos: id → {id, nome, apelidos, receitas}

    def versao(tipo, ident):
        row = atuais.get((tipo, ident))
        return row["versao"] if row else None

    for r in plano["receitas"]:
        sufixo = slug(r["aba"].removeprefix("REC "))
        pid, rid = f"p-{sufixo}", f"r-{sufixo}"
        hash_ = assinatura(r)
        produto_atual = vivos.get(("produto", pid))
        receita_atual = vivos.get(("receita", rid))
        anterior = receita_atual["dados"] if receita_atual else None
        mapa_anterior = {chave(i["nome"]): i.get("insumo") for i in (anterior or {}).get("itens", [])}
        sem_correspondencia = []
        itens = []
        for item in r["itens"]:
            k = chave(item["nome"])
            insumo = mapa_anterior.get(k) or insumos.get(k)
            if not insumo:
                # Nomes diferentes que geram o mesmo identificador viram um só insumo, com os dois apelidos.
                insumo = f"i-{slug(item['nome'])}"
                novo = novos_insumos.setdefault(insumo, dict(id=insumo, nome=item["nome"], apelidos=[], receitas=[]))
                if k not in novo["apelidos"]:
                    novo["apelidos"].append(k)
                if r["nome"] not in novo["receitas"]:
                    novo["receitas"].append(r["nome"])
                sem_correspondencia.append(item["nome"])
            itens.append(dict(item, insumo=insumo))
        if anterior and anterior.get("origem", {}).get("hash") == hash_:
            situacao = "sem mudança"
        else:
            situacao = "alterada" if anterior else "nova"
        mudancas = []
        if anterior and situacao == "alterada":
            antes = {chave(i["nome"]): i.get("pct") for i in anterior.get("itens", [])}
            depois = {chave(i["nome"]): i.get("pct") for i in itens}
            mudancas += [f"+ {n}" for n in depois if n not in antes]
            mudancas += [f"− {n}" for n in antes if n not in depois]
            mudancas += [f"{n}: % alterado" for n in depois if n in antes and antes[n] != depois[n]]
            for campo, rotulo in (("farinha_kg", "farinha do lote"), ("corte_g", "peso de corte")):
                if anterior.get(campo) != r[campo]:
                    mudancas.append(f"{rotulo}: {anterior.get(campo)} → {r[campo]}")
            if anterior.get("revisao") != r["revisao"]:
                mudancas.append("cabeçalho da revisão")
            mudancas = mudancas or ["observações, parâmetros ou pendências"]
        bloqueios = sum(p["gravidade"] == "bloqueia" for p in r["pendencias"])
        linhas.append(dict(aba=r["aba"], nome=r["nome"], produto="existente" if produto_atual else "novo",
                           receita=situacao, itens=len(itens), sem_correspondencia=sem_correspondencia,
                           teorico=r["rendimento"]["teorico"], reais=[x["valor"] for x in r["rendimento"]["reais"]],
                           usar=r["rendimento"]["usar"], uso=r["uso"], bloqueios=bloqueios,
                           avisos=len(r["pendencias"]) - bloqueios, pendencias=r["pendencias"],
                           derivadas=r["derivadas"], mudancas=mudancas,
                           ausentes=ausentes(r, produto_atual)))
        if situacao == "sem mudança":
            continue
        origem = dict(tipo="planilha de receitas", arquivo=plano["arquivo"], aba=r["aba"], derivadas=r["derivadas"],
                      sumario_linha=r["sumario_linha"], importado_em=agora, hash=hash_)
        # Cópia: preservar() altera estes dados, e o plano da planilha tem de continuar igual ao arquivo.
        dados = copy.deepcopy(dict(
            produto=pid, estrutura="farinha", versao=1, revisao=r["revisao"], farinha_kg=r["farinha_kg"],
            corte_g=r["corte_g"], peso_final_g=None, peso_final_texto=r["peso_final_texto"],
            rendimento=r["rendimento"], conversao=r["conversao"], sobra=r["sobra"], itens=itens,
            adicionais=r["adicionais"], parametros=r["parametros"],
            pendencias=[dict(p, conferida=False) for p in r["pendencias"]], origem=origem))
        if anterior:
            preservar(anterior, dados)
        alteracoes.append(dict(tipo="receita", id=rid, base=versao("receita", rid), dados=dados))
        if not produto_atual:
            alteracoes.append(dict(tipo="produto", id=pid, base=versao("produto", pid), dados=dict(
                codigo="", nome=r["nome"], apresentacao="", categoria="", ncm="", classe_cbs="pendente",
                unidade=(r["conversao"] or {}).get("unidade") or "un",  # conversão a confirmar (pendência)
                un_por_embalagem=(r["conversao"] or {}).get("un_por_embalagem"),
                peso_comercial_g=None, volume=None, uso=r["uso"], uso_confirmado=False, receita=rid,
                preco=dict(modo="manual", valor=None, markup=None, base_custo="insumos"),
                preco_cenario=dict(modo="mesmo_total", valor=None, markup=None),
                icms=None, desconto=0, origem=dict(origem, nome_planilha=r["nome"]), demo=False)))
    for novo in novos_insumos.values():
        if ("insumo", novo["id"]) in vivos:  # mesmo identificador com outro nome: já existe, só vincula
            continue
        alteracoes.append(dict(tipo="insumo", id=novo["id"], base=versao("insumo", novo["id"]), dados=dict(
            codigo="", nome=novo["nome"], apelidos=novo["apelidos"], fornecedor="", categoria="ingrediente", un="kg",
            densidade=None, classe_cbs="pendente", credito_cbs="pendente", credito_cbs_pct=None, precos=[],
            origem=dict(tipo="planilha de receitas", arquivo=plano["arquivo"], receitas=novo["receitas"]),
            demo=False, obs="Cadastrado pela importação de receitas, sem preço.")))
    if alteracoes:
        alteracoes.append(dict(tipo="importacao", id=f"receitas-{datetime.now(timezone.utc):%Y%m%d%H%M%S}-{secrets.token_hex(3)}",
                               base=None, dados=dict(arquivo=plano["arquivo"], importado_em=agora,
                                                     conferencia_geral=plano["conferencia_geral"],
                                                     ignoradas=plano["ignoradas"],
                                                     resumo=[{k: v for k, v in x.items() if k != "pendencias"}
                                                             for x in linhas])))
    return dict(linhas=linhas, novos_insumos=list(novos_insumos.values()), alteracoes=alteracoes)


def ausentes(r, produto):
    faltam = []
    if not r["revisao"]["data"]:
        faltam.append("data de revisão")
    if r["rendimento"]["usar"] != "real":
        faltam.append("rendimento real")
    if not r["peso_final_texto"]:
        faltam.append("peso final")
    if not produto or not produto["dados"].get("ncm"):
        faltam.append("NCM e classificação fiscal")
    if not produto or produto["dados"].get("preco", {}).get("valor") is None:
        faltam.append("preço de venda")
    return faltam


def preservar(anterior, dados):
    """Mantém as decisões tomadas na tela quando a planilha muda (rendimento escolhido, conversões, conferências)."""
    rend_a, rend = anterior.get("rendimento") or {}, dados["rendimento"]
    if rend_a.get("reais") == rend["reais"] and rend_a.get("informados") == rend["informados"]:
        for k in ("usar", "escolhido", "perda_pct", "confirmado"):
            if k in rend_a:
                rend[k] = rend_a[k]
    conv_a = anterior.get("conversao")
    if conv_a and dados["conversao"] and conv_a.get("un_por_embalagem") == dados["conversao"]["un_por_embalagem"]:
        dados["conversao"]["confirmada"] = conv_a.get("confirmada", False)
    if anterior.get("peso_final_texto") == dados["peso_final_texto"]:
        dados["peso_final_g"] = anterior.get("peso_final_g")
    conferidas = {(p["codigo"], p["texto"]) for p in anterior.get("pendencias", []) if p.get("conferida")}
    for p in dados["pendencias"]:
        p["conferida"] = (p["codigo"], p["texto"]) in conferidas
    adic_a = {chave(a["nome"]): a for a in anterior.get("adicionais", [])}
    for a in dados["adicionais"]:
        velho = adic_a.get(chave(a["nome"]))
        if velho and velho.get("qtd") == a["qtd"]:
            a.update(incluir=velho.get("incluir", False), insumo=velho.get("insumo"), un=velho.get("un") or a["un"])
    composicao = lambda d: [(chave(i["nome"]), i.get("pct")) for i in d.get("itens", [])]  # noqa: E731
    mesma = composicao(anterior) == composicao(dados) and anterior.get("farinha_kg") == dados["farinha_kg"]
    dados["versao"] = anterior.get("versao", 1) + (0 if mesma else 1)


# ---------- Rotas: enviar → conferir → confirmar ----------

def limpar():
    if PASTA.exists():
        for pasta in PASTA.iterdir():
            try:
                vencida = time.time() - pasta.stat().st_mtime > VALIDADE
            except FileNotFoundError:
                continue
            if vencida:
                shutil.rmtree(pasta, ignore_errors=True)


@bp.post("/receitas/importar")
def importar():
    arquivo = request.files.get("arquivo")
    if not arquivo or not arquivo.filename:
        return render_template("receitas.html", erro="Selecione a planilha de receitas (.xlsx)."), 400
    nome = Path(arquivo.filename).name
    if Path(nome).suffix.lower() != ".xlsx":
        return render_template("receitas.html", erro=f"{nome}: envie a planilha em .xlsx."), 400
    try:
        plano = ler(arquivo.read(), nome)
        texto = json.dumps(plano, ensure_ascii=False, default=str)
        plano = json.loads(texto)  # a prévia e a confirmação partem exatamente do mesmo plano
    except ValueError as exc:
        return render_template("receitas.html", erro=str(exc)), 400
    except Exception:
        return render_template("receitas.html", erro="Planilha inválida ou ilegível."), 400
    try:
        with connect() as conn:
            previa = planejar(conn, plano)
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return render_template("receitas.html", erro=cadastros.SEM_TABELA), 503
    limpar()
    token = secrets.token_hex(16)
    pasta = PASTA / token
    pasta.mkdir(parents=True)
    (pasta / "plano.json").write_text(texto)
    return render_template("receitas.html", plano=plano, previa=previa, token=token)


@bp.post("/receitas/confirmar")
def confirmar():
    token = request.form.get("token", "")
    if not re.fullmatch(r"[0-9a-f]{32}", token):
        abort(400)
    arquivo = PASTA / token / "plano.json"
    if not arquivo.exists():
        return render_template("receitas.html", erro="Este envio expirou ou já foi importado. Envie a planilha de novo."), 410
    plano = json.loads(arquivo.read_text())
    try:
        with connect() as conn:
            previa = planejar(conn, plano)  # refeito agora: o banco pode ter mudado desde a prévia
            if previa["alteracoes"]:
                cadastros.gravar(conn, previa["alteracoes"], f"importação de receitas: {plano['arquivo']}")
    except cadastros.Conflito:
        return render_template("receitas.html", erro="Os cadastros mudaram durante a importação. Nada foi gravado; "
                                                     "envie a planilha de novo."), 409
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return render_template("receitas.html", erro=cadastros.SEM_TABELA), 503
    shutil.rmtree(PASTA / token, ignore_errors=True)
    if not previa["alteracoes"]:
        return render_template("receitas.html", mensagem="Nenhuma alteração: as receitas desta planilha já estão "
                                                          "iguais nos cadastros.")
    return redirect("/#prod", 303)
