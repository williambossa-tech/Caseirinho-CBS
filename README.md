# Simulação mensal da CBS

Aplicação interna em Flask e PostgreSQL. As planilhas Fiscal-io fornecem créditos de aquisições. A tela de entrada aceita vendas e serviços em XML (NF-e e NFS-e nacional ou ABRASF), PDF, XLS, XLSX ou digitação. O usuário confere bases e tratamentos antes de registrar o lote. O fechamento mensal recebe somente as bases adicionais ainda não lançadas. Competências sem fechamento deixam o valor a recolher em aberto.

## Banco e carga

Com Python 3.12, instale as dependências com `pip install -r requirements.txt`. Configure `DATABASE_URL` com uma conexão PostgreSQL que possa criar o esquema privado `caseirinho_cbs`. Execute `python importar.py Fiscal-io-*-CBS.xlsx` para criar as tabelas e importar as notas. O importador usa as chaves fiscais e confere os cálculos com os valores da planilha. Para inicializar sem planilhas, execute `python -c 'from db import migrate; migrate()'`.

## Execução

Configure `DATABASE_URL` e `APP_PASSWORD` como segredos no Railway. O usuário do aplicativo é `caseirinho`. A conta do banco usada pelo serviço precisa de USAGE no esquema, SELECT nas tabelas, INSERT em itens e INSERT/UPDATE em vendas. O Dockerfile inicia o Gunicorn na porta indicada por PORT. A rota de saúde é `/health`.

## Critérios de simulação

A premissa das planilhas é uma CBS padrão de 11,24% para um cenário de 2027–2028 aplicado aos meses da amostra histórica. Itens importados como pendentes ficam fora do crédito parcial. Serviços tomados elegíveis somam crédito, vendas e serviços prestados somam débito. O saldo credor passa para o mês seguinte. O saldo inicial é zero e o cenário exclui IBS. Os registros confirmados guardam os campos revisados e o nome do arquivo de origem. O texto do PDF serve para conferência e PDFs digitalizados admitem transcrição manual.
