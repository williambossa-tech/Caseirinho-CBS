# Simulação mensal da CBS

Aplicação interna em Flask e PostgreSQL. As planilhas Fiscal-io fornecem créditos de aquisições. A tela de entrada aceita vendas, produtos adquiridos e serviços em XML (NF-e e NFS-e nacional ou ABRASF), PDF, XLS, XLSX ou digitação. O usuário confere bases e tratamentos antes de registrar o lote. O fechamento mensal recebe somente as bases adicionais ainda não lançadas. Competências sem fechamento deixam o valor a recolher em aberto.

## Interface

A página inicial tem seis abas. Simulação compara o regime atual com um cenário da reforma (preço neutro, carga líquida, efeito de manter o preço ao cliente) e guarda simulações salvas, que não mudam depois. Produtos e receitas é a tela principal de composição e custo: tabela com busca e filtros e, ao abrir um produto, a ficha (cabeçalho, composição com colunas do custo atual e do cenário CBS, preço e resultado, pendências e memória de cálculo). Insumos é o cadastro central de matérias-primas e embalagens, com histórico de preços, tributos do documento e crédito apropriável informado. Custos, tributos e margens mostra o demonstrativo por produto (por unidade, lote ou mês, com consolidado ponderado pelo volume). Parâmetros tem as competências, os cenários, as regras tributárias por competência, os módulos de custo e despesa, a exportação e importação dos cadastros e a migração dos dados do simulador anterior que estiverem no navegador. Os cadastros ficam no banco (seção Cadastros no banco); o navegador guarda só as escolhas de tela (`cbs-telas-v1`). A aba Simulação também recebe o envio de documentos fiscais de vendas, produtos adquiridos e serviços, conferidos antes do registro. Apuração mensal mostra o resultado por competência e o fechamento das vendas; nada do simulador entra nela. A aba ativa fica no endereço (`/#sim`, `/#prod`, `/#apuracao`). O código das telas está em `static/simulador.js` e o motor em `static/calculo.js`.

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

### Preços de insumos por documento

Na aba Insumos, além do lançamento manual, um preço pode vir de documento (`precos.py`): enviar, revisar e gravar.

- XML de NF-e: quantidade, unidade, valor dos produtos, desconto, frete, seguro, outras despesas e os tributos destacados (ICMS, ICMS-ST, IPI, PIS, COFINS e, quando houver, CBS e IBS do grupo IBSCBS). Frete e despesas informados só no total da nota são rateados pelo valor dos produtos, e o critério fica gravado no preço.
- PDF de nota, orçamento ou tabela: só o texto. Linhas no formato "descrição quantidade unidade valor-unitário valor-total" viram itens marcados para conferir; o que não for reconhecido é digitado nas linhas em branco. Tributos não são lidos do PDF e o custo fica provisório até serem informados. PDF digitalizado (sem texto) não é lido: o servidor não tem OCR.
- Você escolhe o insumo (sugerido pelo nome ou pelo código do fornecedor já vinculado), confirma o conteúdo de cada unidade comprada (litro e quilo só convertem com densidade) e indica o crédito apropriável de cada tributo: não informado (padrão), igual ao destacado, sem crédito ou outro valor. O imposto destacado nunca vira crédito sozinho.
- A vigência começa na emissão. Um preço com vigência anterior ao vigente entra no histórico sem substituí-lo. Reenviar o mesmo documento não duplica.
- Nada é gravado na Apuração mensal. Se a nota já estiver lá (planilha Fiscal-io ou lançamento na tela), o preço guarda o vínculo; se não estiver, a tela avisa que gravar o preço não registra a compra nem crédito.

## Motor de cálculo

`static/calculo.js` é o único motor de custos, tributos e margens; as abas Simulação, Produtos e receitas e Custos, tributos e margens usam o mesmo resultado (`Calculo.carteira`). Convenções:

- **Competências e regras.** Cada tributo (PIS, COFINS, ICMS, IPI, CBS, IBS e outros) é uma regra com vigência (início e fim em AAAA-MM), alíquota ou valor fixo, base (preço ou preço sem ICMS), cálculo por dentro ou por fora, exigibilidade, crédito recuperável ou não, aplicação geral ou por produto, fonte e justificativa. Vence a regra mais específica: a do cenário, depois a do produto, depois a geral. O regime atual de comparação usa as regras da competência atual; o cenário usa as regras da competência do cenário mais as hipóteses dele (tributos ou módulos desativados, regras próprias, preço dos fornecedores), sempre listadas na tela. Desativar um tributo é só hipótese de simulação: não altera a escrituração nem a apuração mensal.
- **Regras de referência** (status "pendente" ou "referência", a validar): PIS 1,65% e COFINS 7,6% não cumulativos até 12/2026, sobre o preço sem ICMS; ICMS de saída pela alíquota de cada produto; CBS 0,9% e IBS 0,1% em 2026 só informados (dispensa de recolhimento do Comunicado Conjunto RFB/CGIBS de 02/12/2025, item 6); CBS 11,2% (11,3% calculado pelo TCU, sujeito à resolução do Senado, menos 0,1 p.p.) e IBS 0,1% em 2027–2028, por fora, com redução por classe (padrão, 60%, 30% ou alíquota zero). De 2029 em diante não há regra cadastrada, e o cálculo fica pendente.
- **Custo do insumo.** Preço vigente = o de maior início de vigência até o fim da competência (um documento antigo nunca substitui um preço mais recente). Custo bruto por unidade de consumo = (valor − desconto + frete + seguro + outras parcelas + tributos não incluídos no valor) ÷ quantidade convertida (g, kg, ml, l, un; litro ↔ kg só com densidade). Custo líquido = bruto − créditos informados como apropriáveis (o imposto destacado não vira crédito automaticamente; crédito não informado de um tributo destacado conta zero e deixa o custo provisório). Para um preço anterior à reforma usado numa competência da reforma, o cenário define o preço do fornecedor: preço-base mantido (CBS/IBS por fora), total pago mantido, preço informado pelo fornecedor ou ajuste por percentual de repasse do PIS/COFINS embutido. O crédito de CBS segue o cadastro do insumo (integral, parcial com percentual, inexistente ou a validar).
- **Receita.** Quantidade no lote = farinha do lote × % sobre a farinha (ou quantidade direta em receitas por unidade). Consumo por unidade comercial = consumo do lote ÷ rendimento comercial. Rendimento real já é líquido de perdas; o teórico (massa ÷ peso de corte), opcionalmente com perda, deixa o custo provisório. Pacote e caixa dividem pelas unidades por embalagem; kg usa o peso final.
- **Preço e resultado** por unidade comercial. Preço-base (B) já inclui os tributos por dentro; total ao cliente = B − desconto + tributos por fora. Modos: preço manual ou mark-up sobre uma base de custo identificada (insumos ou CPV): B = custo × (1 + mark-up), mark-up realizado = B ÷ custo − 1. No cenário, também: total ao cliente mantido, preço-base mantido ou preço neutro (mesmo lucro bruto do regime atual). Receita líquida = B − desconto − tributos por dentro. CPV = insumos líquidos + embalagens + custos de produção. Lucro bruto = receita líquida − CPV; MB% = lucro bruto ÷ receita líquida (indefinida com receita líquida zero). Sem custos de produção cadastrados, a margem é marcada como parcial (sobre insumos). Margem de contribuição = lucro bruto + custos fixos rateados no CPV − despesas variáveis de venda. Saldo estimado de CBS por unidade = débito da venda − crédito dos insumos consumidos; não é a apuração do mês. O crédito já reduz o custo e não é somado de novo.
- **Módulos de custo e despesa**: produção, embalagem ou despesa de venda; variável ou fixo; por unidade, por lote, por mês (rateado pelo volume ou pela massa produzida) ou percentual (despesas, sobre preço, total ou receita líquida); aplicação geral ou por produto; vigência; fonte e justificativa.
- **Consolidado**: totais ponderados pelo volume mensal; as margens vêm dos totais, não da média dos percentuais. Produtos com pendência ficam fora e são listados.
- Dado ausente nunca vira zero: o resultado fica pendente (falta dado) ou provisório (há premissa a confirmar).

## Testes

Execute `python -m unittest discover -s tests -v` e, para o motor de cálculo, `node --test tests/` (Node 18 ou mais novo). Os testes com banco só rodam com `TEST_DATABASE_URL` apontando para um PostgreSQL local e descartável, porque apagam as tabelas do esquema `caseirinho_cbs`; endereços do Supabase ou do Railway são recusados. Sem essa variável, eles são pulados.

## Critérios de simulação

A premissa das planilhas é uma CBS padrão de 11,24% para um cenário de 2027–2028 aplicado aos meses da amostra histórica. Itens importados como pendentes ficam fora do crédito parcial. Produtos adquiridos e serviços tomados elegíveis, lançados na tela de documentos, somam crédito; vendas e serviços prestados somam débito. Notas já importadas pelo Fiscal-io não podem ser lançadas de novo na tela, e vice-versa, para o crédito não contar duas vezes. O saldo credor passa para o mês seguinte. O saldo inicial é zero e o cenário exclui IBS. Os registros confirmados guardam os campos revisados e o nome do arquivo de origem. O texto do PDF serve para conferência e PDFs digitalizados admitem transcrição manual.
