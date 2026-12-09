import io
import re
import unicodedata
from datetime import date, datetime
from pathlib import Path
from zipfile import ZipFile

from defusedxml import ElementTree
from openpyxl import load_workbook
from pypdf import PdfReader
import xlrd

TIPOS = {"venda": "Venda de mercadoria", "prestado": "Serviço prestado",
         "adquirido": "Produto adquirido", "tomado": "Serviço tomado"}
MERCADORIA = ("venda", "adquirido")  # tipos que aceitam NF-e; os de serviço aceitam NFS-e
REDUTORES = {"0": "Padrão", "60": "Redução de 60%", "30": "Redução de 30%", "100": "Alíquota zero"}


def clean(value):
    return unicodedata.normalize("NFKD", str(value)).encode("ascii", "ignore").decode().strip().lower()


def competence(value):
    if isinstance(value, (date, datetime)):
        return value.strftime("%Y-%m")
    s = str(value or "").strip()
    if re.fullmatch(r"\d{2}/\d{4}", s):
        return s[3:] + "-" + s[:2]
    return s[:7].replace(".", "-")


def sheet_rows(rows, kind):
    headers = [clean(v) for v in next(rows, ())]
    if not {"competencia", "documento", "base"} <= set(headers):
        raise ValueError("A primeira linha deve conter Competência, Documento e Base.")
    for row in rows:
        if not any(v is not None and v != "" for v in row):
            continue
        item = {k: v for k, v in zip(headers, row) if v is not None}
        reducer = str(item.get("redutor", "")).removesuffix(".0").rstrip("%")
        yield dict(documento=str(item["documento"]).removesuffix(".0"), mes=competence(item["competencia"]),
                   item=str(item.get("item", "1")).removesuffix(".0"), base=str(item["base"]).replace(",", "."),
                   descricao=item.get("descricao", ""), tipo=kind, redutor=reducer)


def xml_rows(data, kind):
    root = ElementTree.fromstring(data)
    for node in root.iter():
        node.tag = node.tag.split("}")[-1]
    def field(node, *paths):
        return next((node.findtext(p) for p in paths if node.findtext(p)), "")
    if root.tag in {"procEventoNFe", "evento", "procEventoNFSe"} or root.find(".//infEvento") is not None:
        raise ValueError("Evento fiscal exige ajuste da operação original.")
    nfe = next(root.iter("infNFe"), None)
    if nfe is not None:
        if kind not in MERCADORIA:
            raise ValueError("NF-e é de mercadoria: selecione Venda de mercadoria ou Produto adquirido.")
        if field(nfe, "ide/finNFe") not in {"1", "2"}:
            raise ValueError("Envie uma NF-e normal ou complementar. Devoluções exigem ajuste da operação original.")
        # Venda: NF-e de saída emitida pela empresa. Compra: NF-e do fornecedor (saída dele) ou nota de entrada própria.
        if kind == "venda" and field(nfe, "ide/tpNF") != "1":
            raise ValueError("Selecione uma NF-e de saída normal ou complementar para vendas.")
        key = nfe.get("Id", "").removeprefix("NFe")
        month = competence(field(nfe, "ide/dhEmi", "ide/dEmi"))
        for det in nfe.findall("det"):
            yield dict(tipo=kind, documento=key, mes=month, item=det.get("nItem", ""),
                       descricao=field(det, "prod/xProd") + " · NCM " + field(det, "prod/NCM"),
                       base=field(det, "imposto/IBSCBS/gIBSCBS/vBC"), redutor="")
        return
    if kind in MERCADORIA:
        raise ValueError("Para NFS-e selecione serviço prestado ou tomado.")
    notes = [n for n in root.iter() if n.tag in {"InfNfse", "infNFSe"}]
    if not notes:
        raise ValueError("Modelo XML de serviço não reconhecido. Use o lançamento manual.")
    for note in notes:
        key = note.get("Id", "").removeprefix("NFS")
        number = field(note, "Numero", "nNFSe")
        issuer = field(note, ".//PrestadorServico/IdentificacaoPrestador/CpfCnpj/Cnpj", ".//prest/CNPJ", "emit/CNPJ")
        if len(key) < 30:
            key = f"{issuer}-{number}" if issuer and number else ""
        yield dict(tipo=kind, documento=key, item="1",
                   mes=competence(field(note, ".//dCompet", ".//Competencia", "dhProc", "DataEmissao")),
                   descricao=field(note, ".//xDescServ", ".//Discriminacao"),
                   base=field(note, ".//gIBSCBS/vBC"), redutor="")


def preview(file, kind):
    ext = Path(file.filename).suffix.lower()
    data = file.read()
    note = ""
    if ext == ".xml":
        rows = list(xml_rows(data, kind))
    elif ext == ".xlsx":
        with ZipFile(io.BytesIO(data)) as archive:
            if sum(p.file_size for p in archive.infolist()) > 80_000_000:
                raise ValueError("Planilha excede o limite descompactado.")
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        try:
            rows = list(sheet_rows(iter(book.active.values), kind))
        finally:
            book.close()
    elif ext == ".xls":
        book = xlrd.open_workbook(file_contents=data)
        sheet = book.sheet_by_index(0)
        values = ([xlrd.xldate_as_datetime(cell.value, book.datemode)
                   if cell.ctype == xlrd.XL_CELL_DATE else cell.value for cell in sheet.row(i)]
                  for i in range(sheet.nrows))
        rows = list(sheet_rows(values, kind))
    elif ext == ".pdf":
        pdf = PdfReader(io.BytesIO(data))
        note = "\n".join((p.extract_text() or "") for p in list(pdf.pages)[:20])[:16000]
        keys = re.findall(r"(?<!\d)\d{44}(?!\d)", note)
        rows = [dict(tipo=kind, documento=keys[0] if len(set(keys)) == 1 else "", item="1")]
        note = note or "PDF sem texto extraível. Transcreva os campos do documento."
    else:
        raise ValueError("Formato aceito: XML, PDF, XLS ou XLSX.")
    if not 1 <= len(rows) <= 1000:
        raise ValueError("Envie de 1 a 1.000 itens por lote.")
    return rows, note
