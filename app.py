import os
import secrets
import hmac
from pathlib import Path
from entradas import preview, TIPOS, REDUTORES
from db import RATE
from datetime import date
from decimal import Decimal, InvalidOperation

from flask import Flask, abort, redirect, render_template, request, Response
from db import connect, GROUPS, money, report

app = Flask(__name__)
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
