# Simulação mensal da CBS

Aplicação interna em Flask e PostgreSQL. As planilhas Fiscal-io fornecem créditos de aquisições. A tela de entrada aceita vendas, produtos adquiridos e serviços em XML (NF-e e NFS-e nacional ou ABRASF), PDF, XLS, XLSX ou digitação. O usuário confere bases e tratamentos antes de registrar o lote. O fechamento mensal recebe somente as bases adicionais ainda não lançadas. Competências sem fechamento deixam o valor a recolher em aberto.

## Interface

A página inicial tem cinco abas. Simulação, Produtos e receitas, Insumos e Parâmetros são o simulador de preço por produto (PIS/COFINS hoje × CBS em 2027), com os cadastros salvos no navegador (`localStorage`); para levá-los a outro computador, use Copiar dados e Importar dados em Parâmetros. A aba Simulação também recebe o envio de documentos fiscais de vendas, produtos adquiridos e serviços, conferidos antes do registro. Apuração mensal mostra o resultado por competência e o fechamento das vendas. A aba ativa fica no endereço (`/#sim`, `/#apuracao`). O código do simulador está em `static/`.

## Banco e carga

Com Python 3.12, instale as dependências com `pip install -r requirements.txt`. Configure `DATABASE_URL` com uma conexão PostgreSQL que possa criar o esquema privado `caseirinho_cbs`. Execute `python importar.py Fiscal-io-*-CBS.xlsx` para criar as tabelas e importar as notas. O importador usa as chaves fiscais e confere os cálculos com os valores da planilha. Para inicializar sem planilhas, execute `python -c 'from db import migrate; migrate()'`.

## Execução

Configure `DATABASE_URL` e `APP_PASSWORD` como segredos no Railway. O usuário do aplicativo é `caseirinho`. A conta do banco usada pelo serviço precisa de USAGE no esquema, SELECT nas tabelas, INSERT em itens e INSERT/UPDATE em vendas.

### Planilhas Fiscal-io pela tela

A aba Simulação também recebe as planilhas Fiscal-io: o app valida cada planilha como o `importar.py` (alíquota, chave e crédito recalculado), mostra o resumo por arquivo e competência (notas novas, alteradas e sem mudança) e só grava após a confirmação. Para isso, a conta do serviço precisa de INSERT/UPDATE em `documentos`, liberado por `migrations/2026-12-09_fiscal-io-pela-tela.sql` (reversão no arquivo `_reverter.sql`). Sem essa permissão, a tela avisa e não grava nada. Antes da primeira importação em produção, faça um backup da tabela `documentos`: a importação atualiza notas já existentes, e reverter o app não reverte o banco. O Dockerfile inicia o Gunicorn na porta indicada por PORT. A rota de saúde é `/health`.

### Cadastros no banco

Insumos, produtos, receitas, regras tributárias, módulos de custo e cenários ficam na tabela `caseirinho_cbs.cadastros`, criada por `migrations/2026-12-09_cadastros-de-custos.sql` (reversão no arquivo `_reverter.sql`, que tira o acesso do serviço sem apagar dados). Cada alteração grava uma nova versão da entidade (tipo, id, versão, dados em JSON, origem e data); nada é atualizado nem apagado, e a exclusão é uma versão com dados nulos. Por isso o serviço precisa só de SELECT e INSERT nessa tabela. A API usada pela tela:

- `GET /api/cadastros`: última versão de cada entidade e a lista das excluídas.
- `POST /api/cadastros` com `{"origem": "...", "alteracoes": [{"tipo", "id", "base", "dados"}]}`: grava o lote inteiro ou nada. `base` é a versão lida (nula para entidade nova); se alguém gravou antes, a resposta é 409 e nada muda. Simulações salvas (`simulacao`) não aceitam nova versão.
- `GET /api/cadastros/<tipo>/<id>/historico`: versões anteriores.
- `GET /api/cadastros/exportar`: arquivo JSON com a versão atual de tudo.

Sem a migração, a API responde 503 e não grava nada.

### Receitas de produção

A aba Produtos e receitas recebe a planilha Receitas e Pesagem (.xlsx) em três passos: enviar, conferir a prévia e confirmar (`receitas.py`).

- Só as abas `REC ...` são receitas. As abas `LAB ...` e `PAD ...` são pesagens calculadas da receita e não são importadas nem somadas de novo; `REC/LAB/PAD MODELO` são ignoradas. O Sumário liga cada receita às suas pesagens, e a aba Conferência vira pendência da receita correspondente (pelo nome do produto). Linhas que citam vários produtos ou um nome ambíguo ficam como conferência geral.
- As células são achadas pelos rótulos (Total de farinha do lote, Peso de corte, Ingrediente, Observações da receita). Os percentuais são sobre o total de farinha: só as farinhas devem somar 100%. Peso de cada ingrediente = % × farinha do lote; massa = soma dos pesos; rendimento teórico = massa ÷ peso de corte. Esses valores são recalculados e comparados com os gravados na planilha.
- Campo vazio ou erro de fórmula não vira zero. Erro em célula de cálculo bloqueia o custo; erro só em rótulo (como `#REF!` no título da seção de parâmetros) gera aviso.
- Rendimento: com um rendimento real, ele é usado; com mais de um (ou real maior que o teórico), nada é escolhido e a receita fica pendente; sem rendimento real, o custo usa o teórico e fica provisório. Rendimentos "informados" sem unidade, conversões em pacotes (unidades ÷ 12), peso final em texto, sobras e coberturas ficam registrados como pendências a confirmar, sem entrar no custo automaticamente.
- Receitas com "Teste" no nome e versões antigas apontadas na Conferência ficam com uso a confirmar.
- Cada produto, receita e insumo guarda a origem (arquivo, aba e linha). Os identificadores vêm do nome da aba, e cada receita guarda um hash do conteúdo importado: reimportar o mesmo arquivo não grava nada, e uma planilha alterada grava nova versão da receita, preservando as decisões tomadas na tela (rendimento escolhido, insumo vinculado, conversões confirmadas).
- Ingredientes sem insumo correspondente (pelo nome ou apelido, sem acento e sem diferença de maiúsculas) são cadastrados sem preço; o custo dos produtos que os usam fica pendente até o preço ser informado. Insumos de exemplo nunca são usados por receitas importadas.

## Testes

Execute `python -m unittest discover -s tests -v`. Os testes com banco só rodam com `TEST_DATABASE_URL` apontando para um PostgreSQL local e descartável, porque apagam as tabelas do esquema `caseirinho_cbs`; endereços do Supabase ou do Railway são recusados. Sem essa variável, eles são pulados.

## Critérios de simulação

A premissa das planilhas é uma CBS padrão de 11,24% para um cenário de 2027–2028 aplicado aos meses da amostra histórica. Itens importados como pendentes ficam fora do crédito parcial. Produtos adquiridos e serviços tomados elegíveis, lançados na tela de documentos, somam crédito; vendas e serviços prestados somam débito. Notas já importadas pelo Fiscal-io não podem ser lançadas de novo na tela, e vice-versa, para o crédito não contar duas vezes. O saldo credor passa para o mês seguinte. O saldo inicial é zero e o cenário exclui IBS. Os registros confirmados guardam os campos revisados e o nome do arquivo de origem. O texto do PDF serve para conferência e PDFs digitalizados admitem transcrição manual.
