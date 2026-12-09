import os
from decimal import Decimal, ROUND_HALF_UP
import psycopg
from psycopg.rows import dict_row

CENT = Decimal("0.01")
RATE = Decimal("0.1124")
GROUPS = {"padrao": RATE, "reduzida": RATE * Decimal("0.4"), "zero": Decimal(0)}
# Itens lançados pela tela que geram crédito (produtos adquiridos e serviços tomados); os demais geram débito.
CREDITO = ("adquirido", "tomado")


def money(value):
    return Decimal(str(value)).quantize(CENT, rounding=ROUND_HALF_UP)


def connect():
    return psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row)


def migrate():
    with connect() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(6722118)")
        conn.execute("CREATE SCHEMA IF NOT EXISTS caseirinho_cbs")
        conn.execute("""CREATE TABLE IF NOT EXISTS caseirinho_cbs.documentos (
            chave text PRIMARY KEY, mes date NOT NULL, arquivo text NOT NULL,
            linha integer NOT NULL, situacao text NOT NULL, credito numeric(18,2),
            origem jsonb NOT NULL
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS caseirinho_cbs.vendas (
            mes date PRIMARY KEY, padrao numeric(18,2) NOT NULL CHECK (padrao >= 0),
            reduzida numeric(18,2) NOT NULL CHECK (reduzida >= 0),
            zero numeric(18,2) NOT NULL CHECK (zero >= 0)
        )""")


        conn.execute("""CREATE TABLE IF NOT EXISTS caseirinho_cbs.itens (
            documento text NOT NULL, item text NOT NULL, tipo text NOT NULL,
            mes date NOT NULL, descricao text NOT NULL, arquivo text NOT NULL,
            base numeric(18,2) NOT NULL CHECK(base >= 0),
            redutor integer NOT NULL CHECK(redutor IN (0,30,60,100)),
            cbs numeric(18,2) NOT NULL, PRIMARY KEY(documento,item,tipo)
        )""")
        conn.execute(CADASTROS)


# Cadastros de custos: uma linha por versão de cada entidade (nunca atualizada nem apagada).
# A mesma definição está em migrations/2026-12-09_cadastros-de-custos.sql.
CADASTROS = """CREATE TABLE IF NOT EXISTS caseirinho_cbs.cadastros (
    tipo text NOT NULL CHECK (tipo ~ '^[a-z]{1,20}$'),
    id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
    versao integer NOT NULL CHECK (versao >= 1),
    dados jsonb CHECK (dados IS NULL OR jsonb_typeof(dados) = 'object'),
    origem text NOT NULL,
    criado_em timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tipo, id, versao)
)"""


def simulate(rows):
    carry = Decimal(0)
    for row in rows:
        row["credito"] = (row["credito"] or 0) + row.get("cred_itens", 0)
        row["anterior"] = carry
        row["debito"] = row["recolher"] = None
        if row["padrao"] is None:
            carry = None
        else:
            debit = sum(money(row[key] * rate) for key, rate in GROUPS.items())
            debit += row.get("deb_documentos", 0)
            row["debito"] = debit
            if carry is not None:
                net = debit - row["credito"] - carry
                row["recolher"] = max(0, net)
                carry = max(0, -net)
        row["saldo"] = carry
    return rows


def report(conn):
    rows = conn.execute("""WITH documentos AS (
        SELECT mes, count(*) AS total, coalesce(sum(credito),0) AS credito,
            count(*) FILTER (WHERE situacao='Pendente') AS pendentes
        FROM caseirinho_cbs.documentos GROUP BY mes
    ) , movimentos AS (
        SELECT mes,sum(CASE WHEN tipo = ANY(%(credito)s) THEN cbs ELSE 0 END) AS cred_itens,
        sum(CASE WHEN tipo != ALL(%(credito)s) THEN cbs ELSE 0 END) AS deb_documentos,
        count(distinct (documento,tipo)) AS quantidade FROM caseirinho_cbs.itens GROUP BY mes
    ), periodos AS (SELECT mes FROM movimentos UNION SELECT mes FROM documentos), meses AS (
        SELECT generate_series(min(mes), max(mes), interval '1 month')::date AS mes FROM periodos
    )
    SELECT m.mes, coalesce(d.total,0)+coalesce(i.quantidade,0) AS total, d.credito, coalesce(d.pendentes,0) AS pendentes, coalesce(i.cred_itens,0) AS cred_itens, coalesce(i.deb_documentos,0) AS deb_documentos, v.padrao, v.reduzida, v.zero
    FROM meses m LEFT JOIN documentos d USING(mes)
    LEFT JOIN movimentos i USING(mes) LEFT JOIN caseirinho_cbs.vendas v USING(mes) ORDER BY m.mes""", {"credito": list(CREDITO)}).fetchall()
    return simulate(rows)
