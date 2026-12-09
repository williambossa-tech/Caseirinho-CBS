"""Configuração comum dos testes: banco local descartável e senha fictícia.

Importe este módulo antes do app. Os testes com banco só rodam com TEST_DATABASE_URL apontando para
um PostgreSQL local e descartável: eles apagam as tabelas do esquema caseirinho_cbs.
"""
import base64
import os
import sys
from pathlib import Path

TEST_DB = os.environ.get("TEST_DATABASE_URL", "")
if any(host in TEST_DB for host in ("supabase", "railway", "rlwy.net", "amazonaws")):
    raise RuntimeError("TEST_DATABASE_URL deve apontar para um banco local descartável, nunca para produção.")
# Nunca herda o DATABASE_URL do ambiente: sem banco de teste, qualquer conexão falha.
os.environ["DATABASE_URL"] = TEST_DB or "postgresql://nao-usar.invalid/sem-banco-de-teste"
os.environ["APP_PASSWORD"] = "senha-de-teste"
RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

AUTH = {"Authorization": "Basic " + base64.b64encode(b"caseirinho:senha-de-teste").decode()}
JSON = {**AUTH, "X-CBS-Form": "1"}
