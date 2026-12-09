import json
import os
import re
import secrets
import shutil
import tempfile
import time
import hmac
from collections import defaultdict
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import psycopg
import cadastros
import importar
import precos
import receitas
from entradas import preview, TIPOS, REDUTORES
from db import RATE
from datetime import date
from decimal import Decimal, InvalidOperation

from flask import Flask, abort, redirect, render_template, request, Response
from db import connect, GROUPS, money, report

app = Flask(__name__)
app.register_blueprint(cadastros.bp)
app.register_blueprint(receitas.bp)
app.register_blueprint(precos.bp)
app.config["MAX_CONTENT_LENGTH"] = 12 * 1024 * 1024
app.config["MAX_FORM_PARTS"] = 10000


@app.before_request
def authorize():
    if request.endpoint == "health":
        return
    password = os.environ.get("APP_PASSWORD")
    if not password:
        abort(503)
    auth = request.authorization
    if not auth or auth.type != "basic" or auth.username != "caseirinho" or not secrets.compare_digest(
        (auth.password or "").encode(), password.encode()
    ):
        return Response(status=401, headers={"WWW-Authenticate": 'Basic realm="Caseirinho"'})
    if request.method == "POST" and request.headers.get("X-CBS-Form") != "1" and not hmac.compare_digest(request.form.get("csrf", "").encode(), csrf_token().encode()):
        abort(403)


@app.after_request
def private(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Frame-Options"] = "DENY"
    return response


@app.get("/health")
def health():
    with connect() as conn:
        conn.execute("SELECT 1 FROM caseirinho_cbs.documentos LIMIT 0")
    return {"ok": True}


@app.template_filter("brl")
def brl(value):
    if value is None:
        return "—"
    return f"{value:,.2f}".translate(str.maketrans(",.", ".,"))


@app.get("/")
def dashboard():
    with connect() as conn:
        return render_template("index.html", rows=report(conn))


@app.post("/vendas")
def vendas():
    try:
        month = date.fromisoformat(request.form["mes"])
        values = [Decimal(request.form[key].replace(",", ".")) for key in GROUPS]
        if any(not x.is_finite() or x < 0 or x >= 10**16 or x != money(x) for x in values):
            raise ValueError
    except (ValueError, InvalidOperation, KeyError):
        abort(400, "Confira a competência e as bases em reais, com até duas casas decimais.")
    with connect() as conn:
        if not conn.execute("SELECT mes FROM caseirinho_cbs.documentos WHERE mes=%s UNION SELECT mes FROM caseirinho_cbs.itens WHERE mes=%s LIMIT 1", (month, month)).fetchone():
            abort(400)
        conn.execute("""INSERT INTO caseirinho_cbs.vendas (mes,padrao,reduzida,zero)
            VALUES (%s,%s,%s,%s) ON CONFLICT (mes) DO UPDATE SET
            padrao=excluded.padrao,reduzida=excluded.reduzida,zero=excluded.zero""", (month, *values))
    return redirect("/#apuracao", 303)


def csrf_token():
    return hmac.new(os.environ["APP_PASSWORD"].encode(), b"cbs-form", "sha256").hexdigest()


@app.context_processor
def form_context():
    return dict(csrf=csrf_token(), tipos=TIPOS, redutores=REDUTORES)


@app.route("/entrada", methods=["GET", "POST"])
def entrada():
    if request.method == "GET":
        return render_template("entrada.html")
    kind = request.form.get("tipo")
    if kind not in TIPOS:
        abort(400)
    file = request.files.get("arquivo")
    if not file or not file.filename:
        return render_template("revisar.html", rows=[dict(tipo=kind, item="1")], arquivo="Manual")
    try:
        rows, note = preview(file, kind)
    except Exception as exc:
        message = str(exc) if isinstance(exc, ValueError) else "Arquivo inválido ou ilegível."
        return render_template("entrada.html", erro=message), 400
    return render_template("revisar.html", rows=rows, note=note, arquivo=Path(file.filename).name)


@app.post("/registrar")
def registrar():
    names = ("documento", "item", "tipo", "mes", "descricao", "base", "redutor")
    columns = [request.form.getlist(name) for name in names]
    if not columns[0] or len(columns[0]) > 1000 or any(len(col) != len(columns[0]) for col in columns):
        abort(400)
    records = []
    keys = set()
    try:
        for doc, item, kind, mes, descr, amount, reduction in zip(*columns):
            doc, item = doc.strip(), item.strip()
            base = Decimal(amount.replace(",", "."))
            if not (doc and item and kind in TIPOS and reduction in REDUTORES and base.is_finite()
                    and 0 <= base < 10**16 and money(base) == base):
                raise ValueError
            key = (doc, item, kind)
            if key in keys:
                raise ValueError
            keys.add(key)
            month = date.fromisoformat(mes + "-01")
            tax = money(base * RATE * (1 - Decimal(reduction) / 100))
            records.append((*key, month, descr, request.form["arquivo"], base, int(reduction), tax))
    except (ValueError, InvalidOperation, KeyError):
        abort(400, "Confira os campos e os identificadores de cada item.")
    with connect() as conn:
        for record in records:
            if conn.execute("SELECT 1 FROM caseirinho_cbs.documentos WHERE chave=%s", (record[0],)).fetchone():
                abort(409, "Documento já importado pelo Fiscal-io.")
            inserted = conn.execute("""INSERT INTO caseirinho_cbs.itens
                (documento,item,tipo,mes,descricao,arquivo,base,redutor,cbs)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT DO NOTHING RETURNING documento""", record).fetchone()
            if not inserted:
                abort(409, "Documento e item já cadastrados. Nenhum item deste lote foi gravado.")
    return redirect("/#apuracao", 303)


# Planilhas Fiscal-io pela tela: envio → conferência do resumo → confirmação.
# Entre os dois passos, os arquivos ficam numa pasta temporária identificada por um token.
FISCAL_DIR = Path(tempfile.gettempdir()) / "caseirinho-fiscal-io"
FISCAL_TTL = 2 * 3600
SEM_PERMISSAO = ("O banco ainda não permite gravar as planilhas Fiscal-io por esta tela. "
                 "Nada foi gravado. Peça a liberação descrita no README (Planilhas Fiscal-io pela tela) "
                 "ou importe pelo terminal com importar.py.")


def fiscal_records(folder):
    names = json.loads((folder / "nomes.json").read_text())
    records = [r for i, name in enumerate(names) for r in importar.read_file(folder / f"{i}.xlsx", name)]
    importar.check_unique(records)
    return records


def fiscal_conflicts(conn, records):
    keys = [r[0] for r in records]
    return conn.execute("SELECT count(DISTINCT documento) AS n FROM caseirinho_cbs.itens WHERE documento = ANY(%s)",
                        (keys,)).fetchone()["n"]


def fiscal_summary(conn, records):
    existing = {r["chave"]: r for r in conn.execute(
        "SELECT chave, mes, situacao, credito FROM caseirinho_cbs.documentos WHERE chave = ANY(%s)",
        ([r[0] for r in records],)).fetchall()}
    groups = defaultdict(lambda: dict(linhas=0, simulados=0, pendentes=0, outros=0, credito=0,
                                      novos=0, alterados=0, iguais=0))
    for key, month, name, _line, status, credit, _raw in records:
        g = groups[(name, month)]
        g["linhas"] += 1
        g["simulados" if status == "Simulado" else "pendentes" if status == "Pendente" else "outros"] += 1
        g["credito"] += credit or 0
        old = existing.get(key)
        if old is None:
            g["novos"] += 1
        elif (old["mes"], old["situacao"], old["credito"]) != (month, status, credit):
            g["alterados"] += 1
        else:
            g["iguais"] += 1
    return [dict(arquivo=name, mes=month, **g) for (name, month), g in sorted(groups.items(), key=lambda x: (x[0][1], x[0][0]))]


def fiscal_cleanup():
    if FISCAL_DIR.exists():
        for folder in FISCAL_DIR.iterdir():
            try:
                expired = time.time() - folder.stat().st_mtime > FISCAL_TTL
            except FileNotFoundError:  # outro worker já apagou
                continue
            if expired:
                shutil.rmtree(folder, ignore_errors=True)


@app.post("/fiscal-io")
def fiscal_io():
    files = [f for f in request.files.getlist("planilhas") if f and f.filename]
    if not 1 <= len(files) <= 12:
        return render_template("fiscal.html", erro="Selecione de 1 a 12 planilhas Fiscal-io (.xlsx)."), 400
    fiscal_cleanup()
    token = secrets.token_hex(16)
    folder = FISCAL_DIR / token
    folder.mkdir(parents=True)
    try:
        names = []
        for i, file in enumerate(files):
            name = Path(file.filename).name
            if Path(name).suffix.lower() != ".xlsx":
                raise ValueError(f"{name}: envie a planilha exportada do Fiscal-io em .xlsx.")
            data = file.read()
            with ZipFile(BytesIO(data)) as archive:
                if sum(p.file_size for p in archive.infolist()) > 80_000_000:
                    raise ValueError(f"{name}: planilha excede o limite descompactado.")
            (folder / f"{i}.xlsx").write_bytes(data)
            names.append(name)
        (folder / "nomes.json").write_text(json.dumps(names))
        records = fiscal_records(folder)
        with connect() as conn:
            if fiscal_conflicts(conn, records):
                raise ValueError("Há chaves já lançadas na tela de documentos (vendas, produtos adquiridos ou serviços). Confira antes de importar.")
            summary = fiscal_summary(conn, records)
    except Exception as exc:
        shutil.rmtree(folder, ignore_errors=True)
        if isinstance(exc, psycopg.Error):
            raise
        message = str(exc) if isinstance(exc, ValueError) else (
            "Planilha inválida ou ilegível. Use a exportação do Fiscal-io com as abas Fiscal-io e CBS.")
        return render_template("fiscal.html", erro=message), 400
    return render_template("fiscal.html", resumo=summary, token=token, arquivos=names)


@app.post("/fiscal-io/confirmar")
def fiscal_confirmar():
    token = request.form.get("token", "")
    if not re.fullmatch(r"[0-9a-f]{32}", token):
        abort(400)
    folder = FISCAL_DIR / token
    if not (folder / "nomes.json").exists():
        return render_template("fiscal.html", erro="Este envio expirou ou já foi importado. Envie as planilhas novamente."), 410
    try:
        records = fiscal_records(folder)
        with connect() as conn:
            if fiscal_conflicts(conn, records):
                raise ValueError("Há chaves já lançadas na tela de documentos (vendas, produtos adquiridos ou serviços). Nada foi gravado.")
            importar.save(conn, records)
    except psycopg.errors.InsufficientPrivilege:
        return render_template("fiscal.html", erro=SEM_PERMISSAO), 503
    except ValueError as exc:
        return render_template("fiscal.html", erro=str(exc)), 400
    shutil.rmtree(folder, ignore_errors=True)
    return redirect("/#apuracao", 303)
