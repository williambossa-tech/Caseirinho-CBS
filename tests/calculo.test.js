// Testes do motor de cálculo (static/calculo.js). Rode com: node --test tests/
// Dados fictícios. Os valores esperados foram calculados à mão nos comentários.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../static/calculo.js');

function perto(real, esperado, eps = 1e-9) {
  assert.ok(real != null && Math.abs(real - esperado) <= eps * Math.max(1, Math.abs(esperado)), `${real} ≠ ${esperado}`);
}
const PADROES = C.padroes('2026-12-09');
const ATUAL = C.contexto('2026-12', null);

function preco(campos) {
  return Object.assign({id: 'pr', vigencia: '2026-11-01', quantidade: 1, conteudo: 1, desconto: 0, frete: 0, seguro: 0,
    outras: 0, tributos: {}}, campos);
}
// Farinha: 10 sacos de 25 kg por R$ 1.000 (R$ 4/kg), alíquota zero, sem crédito.
// Fermento: 10 kg por R$ 240, ICMS 12% (28,80), PIS 1,65% e COFINS 7,6% sobre 211,20, todos com crédito.
// Embalagem: 1.000 un por R$ 380, ICMS 45,60, PIS 5,5176, COFINS 25,4144, IPI 19 por fora sem crédito informado.
function estadoBase(extra = {}) {
  const insumos = [
    {id: 'farinha', nome: 'Farinha', un: 'kg', categoria: 'ingrediente', classe_cbs: 'zero', credito_cbs: 'inexistente',
      precos: [preco({quantidade: 10, conteudo: 25, un_conteudo: 'kg', valor: 1000,
        tributos: {pis: {valor: 0, credito: 0}, cofins: {valor: 0, credito: 0}}})]},
    {id: 'fermento', nome: 'Fermento', un: 'kg', categoria: 'ingrediente', classe_cbs: 'padrao', credito_cbs: 'integral',
      precos: [preco({conteudo: 10, un_conteudo: 'kg', valor: 240, tributos: {
        icms: {aliq: 12, valor: 28.8, credito: 28.8}, pis: {base: 211.2, aliq: 1.65, valor: 3.4848, credito: 3.4848},
        cofins: {base: 211.2, aliq: 7.6, valor: 16.0512, credito: 16.0512}}})]},
    {id: 'embalagem', nome: 'Embalagem', un: 'un', categoria: 'embalagem', classe_cbs: 'padrao', credito_cbs: 'integral',
      precos: [preco({quantidade: 1000, un_conteudo: 'un', valor: 380, tributos: {
        icms: {aliq: 12, valor: 45.6, credito: 45.6}, pis: {valor: 5.5176, credito: 5.5176},
        cofins: {valor: 25.4144, credito: 25.4144}, ipi: {valor: 19, credito: null}}})]}
  ];
  const receita = {id: 'r1', produto: 'p1', estrutura: 'farinha', farinha_kg: 10, corte_g: 500,
    rendimento: {reais: [{valor: 20}], usar: 'real', confirmado: true},
    itens: [{nome: 'Farinha', pct: 1, insumo: 'farinha'}, {nome: 'Fermento', pct: 0.02, insumo: 'fermento'}],
    adicionais: [{nome: 'Embalagem', qtd: 20, un: 'un', incluir: true, insumo: 'embalagem'}]};
  const produto = Object.assign({id: 'p1', nome: 'Pão fictício', receita: 'r1', unidade: 'un', classe_cbs: 'red60', icms: 12,
    volume: 1000, desconto: 0, preco: {modo: 'manual', valor: 5}, preco_cenario: {modo: 'mesmo_total'}}, extra.produto || {});
  const lista = insumos.map(i => ({tipo: 'insumo', id: i.id, dados: i}))
    .concat([{tipo: 'receita', id: 'r1', dados: receita}, {tipo: 'produto', id: 'p1', dados: produto}])
    .concat(PADROES.regras.map(r => ({tipo: 'regra', id: r.id, dados: r})))
    .concat((extra.modulos || []).map(m => ({tipo: 'modulo', id: m.id, dados: m})))
    .concat((extra.produtos || []).map(p => ({tipo: 'produto', id: p.id, dados: p})));
  return C.estado(lista);
}
function cenario(campos = {}) { return Object.assign({id: 'cen', competencia: '2027-01', fornecedor: {modo: 'mantido'}, regras: {}, modulos: {}}, campos); }

test('conversões de unidade: litro ↔ kg só com densidade; unidade não vira kg', () => {
  perto(C.converter(250, 'g', 'kg'), 0.25);
  perto(C.converter(1.5, 'l', 'ml'), 1500);
  assert.equal(C.converter(2, 'l', 'kg', null), null);
  perto(C.converter(2, 'l', 'kg', 1.03), 2.06);
  perto(C.converter(500, 'g', 'l', 0.92), 0.5 / 0.92);
  assert.equal(C.converter(3, 'un', 'kg'), null);
});

test('custo atual: créditos integrais, inexistentes e não informados, sem dupla contagem', () => {
  const e = estadoBase();
  const c = C.custoReceita(e, e.produtos.p1, ATUAL);
  // Farinha 10 kg × 4 = 40; fermento 0,2 kg × (24 − 4,8336) = 3,83328; embalagem 20 × (0,399 − 0,076532) = 6,44936.
  perto(c.lote.liquido, 40 + 3.83328 + 6.44936);
  perto(c.lote.bruto, 40 + 4.8 + 7.98);
  perto(c.lote.cred.pis, 0.2 * 0.34848 + 20 * 0.0055176);
  perto(c.lote.embalagens, 6.44936);
  perto(c.unidade.liquido, (40 + 3.83328 + 6.44936) / 20);
  const ipi = c.provisorio.find(p => p.includes('IPI'));
  assert.ok(ipi, 'crédito de IPI não informado deve deixar o custo provisório');
  assert.deepEqual(c.pendencias, []);
});

test('cenário 2027: preço do fornecedor mantido, CBS por fora e crédito; PIS/COFINS deixam de existir', () => {
  const e = estadoBase();
  const ctx = C.contexto('2027-01', cenario());
  const c = C.custoReceita(e, e.produtos.p1, ctx);
  const fermento = c.linhas[1].custo;
  // Base da CBS = 240 − ICMS 28,80 = 211,20; CBS 11,2% = 23,6544; IBS 0,1% = 0,2112.
  perto(fermento.calc.cbs.valor * 10, 23.6544);
  perto(fermento.bruto * 10, 240 + 23.6544 + 0.2112);
  perto(fermento.cred.cbs * 10, 23.6544);
  assert.equal(fermento.cred.pis, 0);
  perto(fermento.liquido, 21.12);  // 240 − ICMS: o crédito de CBS devolve a CBS paga
  const farinha = c.linhas[0].custo;
  assert.equal(farinha.calc.cbs.valor, 0);  // alíquota zero
  perto(c.lote.liquido, 40 + 4.224 + 7.068);
});

test('hipóteses do fornecedor: informado, ajustado por repasse e total mantido', () => {
  const e = estadoBase();
  e.insumos.fermento.precos[0].preco_futuro = {valor: 225};
  const linha = modo => C.custoReceita(e, e.produtos.p1, C.contexto('2027-01', cenario({fornecedor: modo}))).linhas[1].custo;
  perto(linha({modo: 'informado'}).considerado * 10, 225);
  // Repasse de 50% do PIS/COFINS embutido (3,4848 + 16,0512): 240 − 9,768 = 230,232.
  perto(linha({modo: 'ajustado', repasse: 50}).considerado * 10, 230.232);
  // Total mantido: c + (c − 28,8) × 11,3% = 240 → c = (240 + 28,8 × 0,113) ÷ 1,113.
  const total = linha({modo: 'total_mantido'});
  perto(total.considerado * 10, (240 + 28.8 * 0.113) / 1.113);
  perto(total.bruto * 10, 240);
  const semFuturo = C.custoReceita(e, e.produtos.p1, C.contexto('2027-01', cenario({fornecedor: {modo: 'informado'}})));
  assert.ok(semFuturo.provisorio.some(p => p.includes('Embalagem: sem preço informado')));
});

test('crédito de CBS parcial, inexistente e a validar', () => {
  const e = estadoBase();
  const ctx = C.contexto('2027-01', cenario());
  e.insumos.fermento.credito_cbs = 'parcial';
  e.insumos.fermento.credito_cbs_pct = 50;
  perto(C.custoInsumo(e, e.insumos.fermento, ctx).cred.cbs * 10, 23.6544 / 2);
  e.insumos.fermento.credito_cbs = 'inexistente';
  assert.equal(C.custoInsumo(e, e.insumos.fermento, ctx).cred.cbs, 0);
  e.insumos.fermento.credito_cbs = 'pendente';
  const c = C.custoInsumo(e, e.insumos.fermento, ctx);
  assert.equal(c.cred.cbs, 0);
  assert.ok(c.provisorio.some(p => p.includes('crédito de CBS a validar')));
  e.insumos.fermento.classe_cbs = 'pendente';
  assert.ok(C.custoInsumo(e, e.insumos.fermento, ctx).pendencias.some(p => p.includes('classificação de CBS')));
});

test('preço vigente: documento mais antigo não substitui o preço mais recente', () => {
  const ins = {nome: 'X', un: 'kg', precos: [
    {id: 'novo', vigencia: '2026-11-01', registrado_em: '2026-11-02'},
    {id: 'antigo', vigencia: '2026-06-01', registrado_em: '2026-12-01'},
    {id: 'futuro', vigencia: '2027-02-01', registrado_em: '2026-12-05'}]};
  assert.equal(C.precoVigente(ins, '2026-12').id, 'novo');
  assert.equal(C.precoVigente(ins, '2026-08').id, 'antigo');
  assert.equal(C.precoVigente(ins, '2027-01').id, 'novo');
  assert.equal(C.precoVigente(ins, '2027-02').id, 'futuro');
  assert.equal(C.precoVigente(ins, '2026-05'), null);
});

test('venda atual: tributos por dentro, receita líquida, MB e mark-up; CBS de 2026 só informada', () => {
  const e = estadoBase();
  const custo = C.custoReceita(e, e.produtos.p1, ATUAL);
  const r = C.resultado(e, e.produtos.p1, ATUAL, custo, null, {});
  perto(r.T, 5);
  const t = Object.fromEntries(r.tributos.map(x => [x.tributo, x]));
  perto(t.icms.valor, 0.6);
  perto(t.pis.valor, 4.4 * 0.0165);
  perto(t.cofins.valor, 4.4 * 0.076);
  assert.equal(t.cbs.efeito, 'informativo');
  perto(t.cbs.valor, 4.4 * 0.0036);  // 0,9% com redução de 60%
  perto(r.RL, 5 - 0.6 - 0.0726 - 0.3344);
  perto(r.lb, 3.993 - custo.unidade.liquido);
  perto(r.mb, (3.993 - custo.unidade.liquido) / 3.993);
  assert.equal(r.cbs.debito, 0);
  perto(r.markup, 5 / (custo.unidade.ingredientes + custo.unidade.embalagens) - 1);
  assert.equal(r.parcial, true);  // sem custos de produção: margem sobre insumos, não MB completa
});

test('preço por mark-up e cálculo inverso com a mesma convenção', () => {
  const e = estadoBase({produto: {preco: {modo: 'markup', markup: 50, base_custo: 'insumos'}}});
  const custo = C.custoReceita(e, e.produtos.p1, ATUAL);
  const r = C.resultado(e, e.produtos.p1, ATUAL, custo, null, {});
  const base = custo.unidade.ingredientes + custo.unidade.embalagens;
  perto(r.B, base * 1.5);
  perto(r.markup, 0.5);
  // Custo 100 e preço 150: mark-up de 50% e margem de 33,33% sobre o preço.
  perto(150 / 100 - 1, 0.5);
  perto((150 - 100) / 150, 1 / 3);
});

test('cenário: preço ao cliente mantido, preço-base mantido e preço neutro', () => {
  const e = estadoBase();
  const ctx = C.contexto('2027-01', cenario());
  const cart = C.carteira(e, ATUAL, ctx);
  const a = cart.analises[0];
  // Por fora: CBS 4,48% e IBS 0,04% sobre (B − ICMS 12%) → T = B × (1 + 0,88 × 0,0452).
  const k = 1 + 0.88 * 0.0452;
  perto(a.cenario.T, 5);
  perto(a.cenario.B, 5 / k);
  perto(a.cenario.RL, 0.88 * 5 / k);
  perto(a.cenario.cbs.debito, 0.88 * 5 / k * 0.0448);
  perto(a.cenario.cbs.credito, (0.2 * 2.36544 + 20 * 0.0374528) / 20);
  perto(a.cenario.cbs.saldo, a.cenario.cbs.debito - a.cenario.cbs.credito);
  // O crédito já reduziu o custo: resultado = RL − custo líquido, sem somar o crédito de novo.
  perto(a.cenario.lb, a.cenario.RL - a.custoC.unidade.liquido);
  // Neutro: mesmo resultado bruto do regime atual.
  perto(a.neutro.B, (a.atual.lb + a.custoC.unidade.liquido) / 0.88);
  const mesmoBase = C.resultado(e, Object.assign({}, e.produtos.p1, {preco_cenario: {modo: 'mesmo_base'}}), ctx, a.custoC, a.atual, {});
  perto(mesmoBase.B, 5);
  perto(mesmoBase.T, 5 * k);
});

test('MB, margem de contribuição e custos fixos rateados ficam separados', () => {
  const modulos = [
    {id: 'fixos', nome: 'Fixos da fábrica', tipo: 'producao', natureza: 'fixo', modo: 'mes', valor: 1000, rateio: 'volume', aplicacao: 'geral'},
    {id: 'comissao', nome: 'Comissão', tipo: 'despesa', natureza: 'variavel', modo: 'percentual', base: 'preco', valor: 5, aplicacao: 'geral'}];
  const e = estadoBase({modulos});
  const r = C.carteira(e, ATUAL, C.contexto('2027-01', cenario())).analises[0].atual;
  const insumos = r.insumos + r.embalagens;
  perto(r.producaoFixa, 1);  // 1.000 por mês ÷ 1.000 unidades
  perto(r.cpv, insumos + 1);
  perto(r.lb, 3.993 - insumos - 1);
  perto(r.despesasVar, 0.25);
  perto(r.mc, 3.993 - insumos - 0.25);  // só variáveis
  perto(r.resultado, r.lb - 0.25);
  assert.equal(r.parcial, false);
});

test('receita líquida zero: margem percentual indefinida, não 0%', () => {
  const e = estadoBase({produto: {preco: {modo: 'manual', valor: 0}}});
  const r = C.resultado(e, e.produtos.p1, ATUAL, C.custoReceita(e, e.produtos.p1, ATUAL), null, {});
  perto(r.RL, 0);
  assert.equal(r.mb, null);
  assert.equal(r.mcPct, null);
});

test('regras por competência: desativar CBS no cenário é hipótese visível', () => {
  const e = estadoBase();
  const ctx = C.contexto('2027-01', cenario({regras: {'cbs-2027-2028': {ativo: false}}}));
  const a = C.carteira(e, ATUAL, ctx);
  const r = a.analises[0].cenario;
  assert.equal(r.tributos.find(t => t.tributo === 'cbs').efeito, 'desativado');
  perto(r.T, r.Bl * (1 + 0.88 * 0.0004));
  assert.ok(a.hipoteses.some(h => h.startsWith('CBS desativado')));
  assert.equal(C.regras(e, 'pis', C.contexto('2027-01', null), 'p1').length, 0);  // PIS extinto em 2027
  assert.equal(C.regras(e, 'cbs', C.contexto('2026-12', null), 'p1')[0].exigivel, false);
  assert.equal(C.regras(e, 'cbs', C.contexto('2029-01', null), 'p1').length, 0);  // 2029 em diante: não cadastrado
});

test('regra por produto vence a geral; regra do cenário vence as duas', () => {
  const e = estadoBase();
  e.regras.push({id: 'pis-zero-p1', tributo: 'pis', aliquota: 0, inicio: '2020-01', fim: '2026-12', aplicacao: 'produtos', produtos: ['p1'], base: 'preco'});
  assert.equal(C.regras(e, 'pis', ATUAL, 'p1')[0].id, 'pis-zero-p1');
  assert.equal(C.regras(e, 'pis', ATUAL, 'outro')[0].id, 'pis-nao-cumulativo');
  e.regras.push({id: 'cbs-alt', tributo: 'cbs', aliquota: 12, inicio: '2027-01', fim: '2027-12', cenario: 'cen', reducoes: {red60: 60}});
  assert.equal(C.regras(e, 'cbs', C.contexto('2027-01', cenario()), 'p1')[0].id, 'cbs-alt');
  assert.equal(C.regras(e, 'cbs', C.contexto('2027-01', null), 'p1')[0].id, 'cbs-2027-2028');
});

test('rendimento: real já líquido de perdas, teórico provisório, pacote de 12 e dois reais pendentes', () => {
  const rec = {estrutura: 'farinha', farinha_kg: 10, corte_g: 500, itens: [{nome: 'Farinha', pct: 1}, {nome: 'Água', pct: 0.6}],
    rendimento: {reais: [{valor: 30}], usar: 'real', perda_pct: 10}};
  const un = {unidade: 'un'};
  assert.equal(C.rendimento(rec, un).unidades, 30);  // a perda não é descontada de novo do rendimento real
  rec.rendimento.usar = 'teorico';
  const t = C.rendimento(rec, un);
  perto(t.teorico, 32);
  perto(t.unidades, 32 * 0.9);
  assert.ok(t.provisorio.length);
  rec.rendimento = {reais: [{valor: 240}], usar: 'real', confirmado: true};
  rec.conversao = {unidade: 'pacote', un_por_embalagem: 12, confirmada: false};
  const pac = C.rendimento(rec, {unidade: 'pacote', un_por_embalagem: 12});
  assert.equal(pac.comercial, 20);
  assert.ok(pac.provisorio.some(p => p.includes('12 unidades por pacote')));
  rec.rendimento = {reais: [{valor: 200}, {valor: 840}], usar: null};
  const duplo = C.rendimento(rec, un);
  assert.equal(duplo.unidades, null);
  assert.ok(duplo.pendencias.some(p => p.includes('2 rendimentos reais')));
  rec.rendimento.usar = 'real'; rec.rendimento.escolhido = 840;
  assert.equal(C.rendimento(rec, un).unidades, 840);
});

test('produto sem preço de insumo fica pendente, não com custo zero', () => {
  const e = estadoBase();
  e.insumos.fermento.precos = [];
  const a = C.carteira(e, ATUAL, C.contexto('2027-01', cenario())).analises[0];
  assert.equal(a.custoA.unidade, null);
  assert.equal(a.atual.lb, null);
  assert.equal(a.situacao, 'pendente');
});

test('alterar o preço de um insumo muda todos os produtos que o usam', () => {
  const segundo = {id: 'p2', nome: 'Outro pão', receita: 'r1', unidade: 'un', classe_cbs: 'padrao', icms: 12, volume: 500,
    preco: {modo: 'manual', valor: 6}, preco_cenario: {modo: 'mesmo_total'}};
  const e = estadoBase({produtos: [segundo]});
  const antes = C.carteira(e, ATUAL, C.contexto('2027-01', cenario())).analises.map(a => a.custoA.unidade.liquido);
  e.insumos.farinha.precos.push(preco({id: 'novo', vigencia: '2026-12-01', quantidade: 10, conteudo: 25, un_conteudo: 'kg', valor: 1250,
    tributos: {pis: {valor: 0, credito: 0}, cofins: {valor: 0, credito: 0}}}));
  const depois = C.carteira(e, ATUAL, C.contexto('2027-01', cenario())).analises.map(a => a.custoA.unidade.liquido);
  depois.forEach((v, i) => perto(v - antes[i], 10 * 1 / 20));  // 10 kg × R$ 1 a mais ÷ 20 unidades
});

test('consolidado pondera pelo volume (margem pelos totais, não média dos percentuais)', () => {
  const segundo = {id: 'p2', nome: 'Outro pão', receita: 'r1', unidade: 'un', classe_cbs: 'padrao', icms: 12, volume: 3000,
    preco: {modo: 'manual', valor: 8}, preco_cenario: {modo: 'mesmo_total'}};
  const e = estadoBase({produtos: [segundo]});
  const cart = C.carteira(e, ATUAL, C.contexto('2027-01', cenario()));
  const [a, b] = cart.analises.map(x => x.atual);
  perto(cart.atual.lb, a.lb * 1000 + b.lb * 3000);
  perto(cart.atual.mb, (a.lb * 1000 + b.lb * 3000) / (a.RL * 1000 + b.RL * 3000));
  assert.notEqual(Math.round(cart.atual.mb * 1e6), Math.round((a.mb + b.mb) / 2 * 1e6));
});

test('simulador anterior: os dados de exemplo migram com os mesmos custos e créditos de PIS/COFINS', () => {
  const ents = C.exemplo('2026-12-09').concat(PADROES.regras.map(r => ({tipo: 'regra', id: r.id, dados: r})));
  const e = C.estado(ents);
  const p = e.produtos['exemplo-p1'];
  assert.equal(p.demo, true);
  const c = C.custoReceita(e, p, ATUAL);
  perto(c.unidade.bruto, 2.276);  // mesmo total da tela antiga
  perto(c.unidade.cred.pis + c.unidade.cred.cofins, (0.192 + 0.007 + 0.24 + 0.38) * 0.88 * 0.0925);
  assert.deepEqual(c.pendencias, []);
  assert.equal(C.eSemente(JSON.parse(JSON.stringify(C.SEMENTE))), true);
  const alterado = JSON.parse(JSON.stringify(C.SEMENTE));
  alterado.params.cbs = 12;
  assert.equal(C.eSemente(alterado), false);
  assert.ok(C.doNavegador(alterado).avisos.some(a => a.includes('12,00%')));
});

test('preço lido de PDF sem tributos fica provisório até a revisão, sem inventar crédito', () => {
  const ins = {id: 'x', nome: 'Açúcar', un: 'kg', precos: [preco({conteudo: 50, un_conteudo: 'kg', valor: 210, tributos_pendentes: true})]};
  const c = C.custoInsumo({regras: PADROES.regras}, ins, ATUAL);
  perto(c.bruto, 4.2); perto(c.liquido, 4.2);
  assert.ok(c.provisorio.some(t => t.includes('tributos e créditos do documento ainda não informados')));
  delete ins.precos[0].tributos_pendentes;  // revisado na aba Insumos
  const revisado = C.custoInsumo({regras: PADROES.regras}, ins, ATUAL);
  assert.deepEqual(revisado.provisorio, ['Açúcar: PIS/COFINS na compra a classificar (crédito considerado zero)']);
  ins.pis_cofins = 'aliquota_zero';  // classificado: sem crédito e sem pendência
  assert.equal(C.custoInsumo({regras: PADROES.regras}, ins, ATUAL).provisorio.length, 0);
});

// Sal fictício: 25 kg por R$ 100, ICMS destacado 12 (crédito 12), sem PIS/COFINS no documento.
function sal(campos) {
  return Object.assign({id: 'sal', nome: 'Sal', un: 'kg', classe_cbs: 'padrao', credito_cbs: 'integral',
    precos: [preco({conteudo: 25, un_conteudo: 'kg', valor: 100, tributos: {icms: {valor: 12, credito: 12}}})]}, campos);
}

test('PIS/COFINS pela classificação do insumo: tributado gera crédito sobre a base sem ICMS; os demais não', () => {
  const e = {regras: PADROES.regras};
  // Base 100 − 12 = 88; PIS 1,65% = 1,452; COFINS 7,6% = 6,688. Líquido = (100 − 12 − 1,452 − 6,688) ÷ 25 = 3,1944.
  const t = C.custoInsumo(e, sal({pis_cofins: 'tributado'}), ATUAL);
  perto(t.cred.pis * 25, 1.452); perto(t.cred.cofins * 25, 6.688); perto(t.liquido, 3.1944);
  assert.equal(t.pisCofins.fonte, 'classificacao'); assert.deepEqual(t.provisorio, []);
  for (const tipo of ['aliquota_zero', 'isento', 'suspenso', 'sem_credito']) {
    const z = C.custoInsumo(e, sal({pis_cofins: tipo}), ATUAL);
    perto(z.liquido, 3.52); assert.equal(z.cred.pis, 0); assert.deepEqual(z.provisorio, []);
  }
  const p = C.custoInsumo(e, sal(), ATUAL);
  perto(p.liquido, 3.52); assert.ok(p.provisorio[0].includes('a classificar'));
  // Crédito informado no documento prevalece sobre a classificação (aqui só o de PIS).
  const doc = sal({pis_cofins: 'tributado'});
  doc.precos[0].tributos.pis = {valor: 1.65, credito: 1};
  const d = C.custoInsumo(e, doc, ATUAL);
  perto(d.cred.pis * 25, 1); perto(d.cred.cofins * 25, 6.688);
  // No cenário da reforma não há crédito de PIS/COFINS, qualquer que seja a classificação.
  const r = C.custoInsumo(e, sal({pis_cofins: 'tributado'}), C.contexto('2027-01', cenario()));
  assert.equal(r.cred.pis, 0); assert.equal(r.cred.cofins, 0);
});

test('repasse do PIS/COFINS sem destaque no documento: estimado pela classificação e marcado provisório', () => {
  const e = {regras: PADROES.regras};
  const ctx = C.contexto('2027-01', cenario({fornecedor: {modo: 'ajustado', repasse: 100}}));
  // Embutido estimado = 88 × 9,25% = 8,14; preço considerado = (100 − 8,14) ÷ 25 = 3,6744.
  const c = C.custoInsumo(e, sal({pis_cofins: 'tributado'}), ctx);
  perto(c.considerado, 3.6744);
  assert.ok(c.provisorio.some(t => t.includes('estimado pela classificação')));
  perto(C.custoInsumo(e, sal({pis_cofins: 'aliquota_zero'}), ctx).considerado, 4);  // sem PIS/COFINS, nada a repassar
});

test('alíquota de CBS da comparação: regra própria do cenário com a alíquota escolhida', () => {
  const e = estadoBase();
  const ctx = C.contexto('2027-01', cenario());
  const x = C.comAliquotaCbs(e, ctx, 10.5);
  assert.equal(x.aplicada, true);
  assert.equal(C.regras(x.estado, 'cbs', ctx, null)[0].id, 'cbs-comparacao');
  assert.equal(C.regras(e, 'cbs', ctx, null)[0].id, 'cbs-2027-2028');  // o estado original não muda
  // Fermento: base 211,20 × 10,5% = 22,176 (era 23,6544 com 11,2%).
  const f = C.custoReceita(x.estado, x.estado.produtos.p1, ctx).linhas[1].custo;
  perto(f.calc.cbs.valor * 10, 22.176);
  assert.equal(C.comAliquotaCbs(e, ATUAL, 10.5).aplicada, false);  // sem cenário
  assert.equal(C.comAliquotaCbs(e, C.contexto('2026-06', cenario({competencia: '2026-06'})), 10.5).aplicada, false);  // CBS de teste não exigível
  const desl = cenario({regras: {'cbs-2027-2028': {ativo: false}}});
  assert.equal(C.comAliquotaCbs(e, C.contexto('2027-01', desl), 10.5).aplicada, false);  // CBS desligada no cenário
});

test('comparação: matéria-prima separada pela classificação de PIS/COFINS e carga federal por unidade', () => {
  const e = estadoBase();
  e.insumos.farinha.pis_cofins = 'aliquota_zero'; e.insumos.fermento.pis_cofins = 'tributado';
  const ctxC = C.contexto('2027-01', cenario());
  const x = C.comAliquotaCbs(e, ctxC, 10.5);
  const cart = C.comparacao(x.estado, ATUAL, ctxC);
  const a = cart.analises[0];
  // Por unidade (lote de 20): farinha 40 ÷ 20 = 2; fermento 4,8 ÷ 20 = 0,24; embalagem 7,98 ÷ 20 = 0,399.
  perto(a.mpA.grupos.sem_credito, 2); perto(a.mpA.grupos.tributado, 0.24); perto(a.mpA.grupos.pendente, 0.399);
  perto(a.mpA.bruto, 2.639); assert.equal(a.mpA.completo, true);
  // Créditos de PIS/COFINS dos documentos: (0,2 × 1,9536 + 20 × 0,030932) ÷ 20 = 0,050468.
  perto(a.mpA.credPc, 0.050468); perto(a.pc.credito, 0.050468);
  perto(a.mpA.liquido, a.custoA.unidade.liquido);
  // Débito: preço 5, ICMS 12% (0,60) fora da base; PIS/COFINS 9,25% × 4,40 = 0,407.
  perto(a.pc.debito, 0.407); perto(a.pc.saldo, 0.407 - 0.050468);
  assert.ok(a.cbsIbs.saldo != null);
  perto(a.cbsIbs.saldo, a.cenario.cbs.saldo + a.cenario.ibs.saldo);
  // Sem preço de um insumo: total parcial e a lista do que falta.
  e.insumos.fermento.precos = [];
  const p = C.comparacao(e, ATUAL, ctxC).analises[0];
  assert.equal(p.mpA.completo, false); assert.deepEqual(p.mpA.semCusto, ['Fermento']);
  perto(p.mpA.bruto, 2 + 0.399); perto(p.mpA.massa.total, 10.2); perto(p.mpA.massa.comCusto, 10);
});
