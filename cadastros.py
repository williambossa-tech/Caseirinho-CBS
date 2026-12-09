"""Cadastros de custos (insumos, produtos, receitas, regras, módulos, cenários) gravados no banco.

Cada alteração grava uma nova versão da entidade. Nada é atualizado nem apagado: a exclusão é uma
versão com dados nulos. Assim o histórico de custos, receitas e parâmetros fica preservado, e o
serviço precisa só de SELECT e INSERT na tabela.
"""
import json
import re
from datetime import datetime, timezone

import psycopg
from flask import Blueprint, Response, jsonify, request
from psycopg.types.json import Jsonb

from db import connect

TIPOS = ("insumo", "produto", "receita", "regra", "modulo", "cenario", "simulacao", "parametros", "importacao")
IMUTAVEIS = ("simulacao", "importacao")  # simulações salvas e registros de importação não mudam
ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,79}")
LIMITE_ENTIDADE = 512 * 1024
LIMITE_LOTE = 1000
SEM_TABELA = ("O banco ainda não tem os cadastros de custos liberados (migração pendente). "
              "Nada foi gravado. Veja o README, seção Cadastros no banco.")

bp = Blueprint("cadastros", __name__)


class Conflito(Exception):
    def __init__(self, itens):
        super().__init__("conflito de versão")
        self.itens = itens


def atuais(conn, chaves=None):
    """Última versão de cada entidade, inclusive as excluídas (dados nulos)."""
    sql = "SELECT DISTINCT ON (tipo, id) tipo, id, versao, dados, origem, criado_em FROM caseirinho_cbs.cadastros"
    params = ()
    if chaves is not None:
        if not chaves:
            return {}
        sql += " WHERE (tipo, id) IN (SELECT * FROM unnest(%s::text[], %s::text[]))"
        params = ([t for t, _ in chaves], [i for _, i in chaves])
    sql += " ORDER BY tipo, id, versao DESC"
    return {(r["tipo"], r["id"]): r for r in conn.execute(sql, params).fetchall()}


def validar(alteracoes):
    if not isinstance(alteracoes, list) or not 1 <= len(alteracoes) <= LIMITE_LOTE:
        raise ValueError("Envie de 1 a 1.000 alterações por vez.")
    vistos, itens = set(), []
    for a in alteracoes:
        if not isinstance(a, dict):
            raise ValueError("Alteração inválida.")
        tipo, ident, base, dados = a.get("tipo"), a.get("id"), a.get("base"), a.get("dados")
        if tipo not in TIPOS or not isinstance(ident, str) or not ID.fullmatch(ident):
            raise ValueError(f"Identificador inválido: {tipo}/{ident}.")
        if base is not None and (isinstance(base, bool) or not isinstance(base, int) or base < 1):
            raise ValueError(f"Versão de base inválida em {tipo}/{ident}.")
        if dados is not None and not isinstance(dados, dict):
            raise ValueError(f"Dados inválidos em {tipo}/{ident}.")
        if dados is None and base is None:
            raise ValueError(f"Não há o que excluir em {tipo}/{ident}.")
        if dados is not None and len(json.dumps(dados)) > LIMITE_ENTIDADE:
            raise ValueError(f"Cadastro grande demais: {tipo}/{ident}.")
        if (tipo, ident) in vistos:
            raise ValueError(f"{tipo}/{ident} aparece duas vezes no mesmo lote.")
        vistos.add((tipo, ident))
        itens.append((tipo, ident, base, dados))
    return itens


def gravar(conn, alteracoes, origem):
    """Grava o lote inteiro ou nada.

    base é a versão que o cliente leu (None para entidade nova). Se outra pessoa gravou antes,
    a versão atual difere e o lote é recusado com Conflito, sem sobrescrever nada.
    """
    itens = validar(alteracoes)
    origem = (str(origem or "").strip() or "tela")[:120]
    correntes = atuais(conn, [(t, i) for t, i, _, _ in itens])
    conflitos = []
    for tipo, ident, base, _dados in itens:
        atual = correntes.get((tipo, ident))
        versao = atual["versao"] if atual else None
        if versao != base or (tipo in IMUTAVEIS and atual):
            conflitos.append(dict(tipo=tipo, id=ident, versao=versao))
    if conflitos:
        raise Conflito(conflitos)
    gravadas = []
    try:
        with conn.cursor() as cur:
            for tipo, ident, base, dados in itens:
                versao = (base or 0) + 1
                cur.execute("""INSERT INTO caseirinho_cbs.cadastros (tipo, id, versao, dados, origem)
                    VALUES (%s,%s,%s,%s,%s)""", (tipo, ident, versao, None if dados is None else Jsonb(dados), origem))
                gravadas.append(dict(tipo=tipo, id=ident, versao=versao))
    except psycopg.errors.UniqueViolation as exc:  # gravação simultânea da mesma versão
        raise Conflito([dict(tipo=t, id=i, versao=None) for t, i, _, _ in itens]) from exc
    return gravadas


def serializar(row):
    return dict(tipo=row["tipo"], id=row["id"], versao=row["versao"], dados=row["dados"],
                origem=row["origem"], criado_em=row["criado_em"].isoformat())


def indisponivel():
    return jsonify(erro=SEM_TABELA), 503


@bp.get("/api/cadastros")
def listar():
    try:
        with connect() as conn:
            rows = atuais(conn).values()
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return indisponivel()
    vivos = [serializar(r) for r in rows if r["dados"] is not None]
    excluidos = [dict(tipo=r["tipo"], id=r["id"], versao=r["versao"]) for r in rows if r["dados"] is None]
    return jsonify(entidades=vivos, excluidos=excluidos)


@bp.post("/api/cadastros")
def salvar():
    corpo = request.get_json(silent=True)
    if not isinstance(corpo, dict):
        return jsonify(erro="Envie os cadastros em JSON."), 400
    try:
        with connect() as conn:
            gravadas = gravar(conn, corpo.get("alteracoes"), corpo.get("origem"))
    except Conflito as exc:
        return jsonify(erro="Outra pessoa ou aba alterou estes cadastros. Recarregue antes de salvar.",
                       conflitos=exc.itens), 409
    except ValueError as exc:
        return jsonify(erro=str(exc)), 400
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return indisponivel()
    return jsonify(gravadas=gravadas)


@bp.get("/api/cadastros/<tipo>/<ident>/historico")
def historico(tipo, ident):
    if tipo not in TIPOS or not ID.fullmatch(ident):
        return jsonify(erro="Identificador inválido."), 400
    try:
        with connect() as conn:
            rows = conn.execute("""SELECT tipo, id, versao, dados, origem, criado_em FROM caseirinho_cbs.cadastros
                WHERE tipo=%s AND id=%s ORDER BY versao DESC LIMIT 200""", (tipo, ident)).fetchall()
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return indisponivel()
    return jsonify(versoes=[serializar(r) for r in rows])


@bp.get("/api/cadastros/exportar")
def exportar():
    try:
        with connect() as conn:
            rows = [serializar(r) for r in atuais(conn).values() if r["dados"] is not None]
    except (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege):
        return indisponivel()
    agora = datetime.now(timezone.utc)
    corpo = json.dumps(dict(formato="caseirinho-cadastros", versao=1, exportado_em=agora.isoformat(),
                            entidades=rows), ensure_ascii=False, indent=1)
    nome = f"caseirinho-cadastros-{agora:%Y-%m-%d}.json"
    return Response(corpo, mimetype="application/json",
                    headers={"Content-Disposition": f'attachment; filename="{nome}"'})
