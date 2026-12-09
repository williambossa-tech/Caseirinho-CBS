FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY db.py app.py entradas.py importar.py cadastros.py receitas.py precos.py ./
COPY templates templates
COPY static static
CMD ["sh","-c","exec gunicorn --bind 0.0.0.0:${PORT:-8000} app:app"]
