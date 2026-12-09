import argparse
from datetime import datetime
from decimal import Decimal
from pathlib import Path
import re

from openpyxl import load_workbook
from psycopg.types.json import Jsonb
from db import connect, migrate, money, RATE


def read_file(path, name=None):
    """Lê uma planilha Fiscal-io. name é o nome de origem gravado (padrão: o nome do arquivo)."""
    name = name or Path(path).name
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        params = book["CBS"]
        if Decimal(str(params["C7"].value)) != RATE:
            raise ValueError("Alíquota diferente da premissa do cenário.")
        rows = iter(book["Fiscal-io"].values)
        headers = next(rows)
        result = []
        for line, row in enumerate(rows, 2):
            if not any(row):
                continue
            fields = dict(zip(headers, row))
            try:
                key = str(fields["Chave"])
                if not re.fullmatch(r"\d{44}", key):
                    raise ValueError("Chave fiscal inválida")
                month = datetime.strptime(fields["Ano-Mês"], "%Y.%m").date()
                status = fields["Situação do cálculo"]
                credit = None
                if status == "Simulado":
                    base = Decimal(str(fields["Base provisória CBS (R$)"]))
                    reduction = Decimal(str(fields["Redutor aplicado"]))
                    credit = money(base * RATE * (1 - reduction))
                    if credit != money(fields["Crédito CBS simulado (R$)"]):
                        raise ValueError("Divergência no crédito calculado")
                elif status in ("Cancelada", "Fora das aquisições"):
                    credit = Decimal(0)
                elif status != "Pendente":
                    raise ValueError("Situação desconhecida")
                # Pares preservam inclusive as duas colunas chamadas Status.
                raw = [[h, v.isoformat() if hasattr(v, "isoformat") else v]
                       for h, v in zip(headers, row)]
                result.append((key, month, name, line, status, credit, Jsonb(raw)))
            except Exception as exc:
                raise ValueError(f"{name}, linha {line}: {exc}") from exc
        return result
    finally:
        book.close()


def check_unique(records):
    if len({r[0] for r in records}) != len(records):
        raise ValueError("O lote contém chaves repetidas. Confira a origem.")


def save(conn, records):
    """Grava ou atualiza os documentos. Não cria esquema: serve também ao usuário restrito do app."""
    with conn.cursor() as cur:
        cur.executemany("""INSERT INTO caseirinho_cbs.documentos
            (chave, mes, arquivo, linha, situacao, credito, origem)
            VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (chave) DO UPDATE
            SET mes=excluded.mes, arquivo=excluded.arquivo, linha=excluded.linha,
            situacao=excluded.situacao, credito=excluded.credito, origem=excluded.origem""", records)


def load(paths):
    records = [record for path in paths for record in read_file(path)]
    check_unique(records)
    migrate()
    with connect() as conn:
        save(conn, records)
    return len(records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Importar as planilhas Fiscal-io com simulação CBS")
    parser.add_argument("arquivos", nargs="+", type=Path)
    print(f"{load(parser.parse_args().arquivos)} documentos processados.")
