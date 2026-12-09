/* Motor de custos, tributos e margens do simulador (sem DOM).
 *
 * Um só motor para as abas Simulação, Produtos e receitas e Custos, tributos e margens.
 * Testes: node --test tests/
 *
 * Convenções
 * - Preço-base (B): valor por unidade comercial antes dos tributos calculados "por fora". Já inclui os tributos
 *   "por dentro" (ICMS, PIS e COFINS no regime atual). Total cobrado do cliente (T) = B − desconto + tributos por fora.
 * - Mark-up sobre uma base de custo identificada: B = custo × (1 + mark-up); mark-up realizado = B ÷ custo − 1.
 * - Receita líquida (RL) = B − desconto − tributos por dentro. Tributo por fora não é receita.
 * - Custo líquido = custo bruto − créditos recuperáveis efetivamente considerados. Como o crédito já reduz o custo,
 *   ele não volta a ser somado ao resultado.
 * - Tributo não exigível (CBS e IBS de teste em 2026): aparece como informado, sem alterar preço, receita, custo
 *   ou crédito.
 * - Nada ausente vira zero: o que falta gera pendência e o valor fica null.
 */
(function (raiz) {
  'use strict';
  var C = {};
  var TRIBUTOS = ['icms', 'ipi', 'pis', 'cofins', 'cbs', 'ibs'];
  C.NOMES = {icms: 'ICMS', ipi: 'IPI', pis: 'PIS', cofins: 'COFINS', cbs: 'CBS', ibs: 'IBS', st: 'ICMS-ST', outro: 'Outro'};
  C.CLASSES = {padrao: 'Padrão', red60: 'Redução de 60%', red30: 'Redução de 30%', zero: 'Alíquota zero', pendente: 'A classificar'};
  /* PIS/COFINS na compra do insumo (regime não cumulativo). Só "tributado" gera crédito; os demais não geram
     (Leis 10.637/2002 e 10.833/2003, art. 3º, § 2º, II). O crédito informado no documento sempre prevalece. */
  C.PIS_COFINS = {pendente: 'A classificar', tributado: 'Tributado (gera crédito)', aliquota_zero: 'Alíquota zero',
    isento: 'Isento', suspenso: 'Suspenso', sem_credito: 'Sem direito a crédito'};
  // Tributos que, numa nota de compra, costumam estar dentro do valor dos produtos (os demais são somados por fora).
  var INCLUIDO = {icms: true, pis: true, cofins: true, ipi: false, st: false, cbs: false, ibs: false};
  var AUTO = /^(rendimento-duplo|real-maior|sem-real|sem-pct|pct-negativo|sem-farinha|sem-corte|farinhas-100|conversao-pacote|peso-final|sem-itens)/;

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function soma() {
    var t = 0;
    for (var i = 0; i < arguments.length; i++) { if (arguments[i] == null) return null; t += arguments[i]; }
    return t;
  }
  function div(a, b) { return a == null || b == null || Math.abs(b) < 1e-12 ? null : a / b; }
  function mul(a, b) { return a == null || b == null ? null : a * b; }
  function unico(lista) { return lista.filter(function (x, i) { return lista.indexOf(x) === i; }); }
  C.num = num;

  // ---------- Formatação brasileira ----------
  function n(v, d) {
    if (v == null || !isFinite(v)) return '—';
    return v.toLocaleString('pt-BR', {minimumFractionDigits: d, maximumFractionDigits: d});
  }
  C.fmt = {
    n: n,
    brl: function (v, d) { return v == null || !isFinite(v) ? '—' : 'R$ ' + n(v, d == null ? 2 : d); },
    pct: function (v, d) { return v == null || !isFinite(v) ? '—' : n(v * 100, d == null ? 2 : d) + '%'; },
    aliq: function (v) { return v == null || !isFinite(v) ? '—' : v.toLocaleString('pt-BR', {maximumFractionDigits: 4}) + '%'; },
    comp: function (c) { return c ? c.slice(5, 7) + '/' + c.slice(0, 4) : '—'; }
  };

  // ---------- Unidades ----------
  var MASSA = {kg: 1, g: 0.001}, VOLUME = {l: 1, ml: 0.001};
  C.UNIDADES = ['kg', 'g', 'l', 'ml', 'un'];
  /* Converte quantidades. Litro ↔ quilo só com densidade (kg por litro) informada; unidade só para unidade. */
  C.converter = function (qtd, de, para, densidade) {
    if (qtd == null) return null;
    if (de === para) return qtd;
    if (de in MASSA && para in MASSA) return qtd * MASSA[de] / MASSA[para];
    if (de in VOLUME && para in VOLUME) return qtd * VOLUME[de] / VOLUME[para];
    var d = num(densidade);
    if (d > 0 && de in VOLUME && para in MASSA) return qtd * VOLUME[de] * d / MASSA[para];
    if (d > 0 && de in MASSA && para in VOLUME) return qtd * MASSA[de] / d / VOLUME[para];
    return null;
  };

  // ---------- Competências e regras ----------
  C.competencia = function (data) { return data ? String(data).slice(0, 7) : null; };
  function vigente(x, comp) { return (!x.inicio || x.inicio <= comp) && (!x.fim || comp <= x.fim); }
  function desligado(ctx, grupo, id) {
    var c = ctx.cenario;
    return !!(c && c[grupo] && c[grupo][id] && c[grupo][id].ativo === false);
  }
  C.contexto = function (competencia, cenario, rotulo) {
    return {competencia: competencia, cenario: cenario || null, rotulo: rotulo || C.fmt.comp(competencia)};
  };
  /* Regras de um tributo valendo no contexto. A mais específica vence: do cenário > do produto > geral;
     empate: a de início mais recente. "outro" admite várias. Regras desligadas no cenário voltam marcadas. */
  C.regras = function (estado, tributo, ctx, produtoId) {
    var cands = (estado.regras || []).filter(function (r) {
      return r.tributo === tributo && r.ativo !== false && vigente(r, ctx.competencia) &&
        (!r.cenario || (ctx.cenario && r.cenario === ctx.cenario.id)) &&
        (r.aplicacao !== 'produtos' || (produtoId && (r.produtos || []).indexOf(produtoId) >= 0));
    });
    function peso(r) { return (r.cenario ? 4 : 0) + (r.aplicacao === 'produtos' ? 2 : 0); }
    cands.sort(function (a, b) { return peso(b) - peso(a) || String(b.inicio || '').localeCompare(String(a.inicio || '')); });
    var escolhidas = tributo === 'outro' ? cands : cands.slice(0, 1);
    return escolhidas.map(function (r) { return desligado(ctx, 'regras', r.id) ? Object.assign({}, r, {desligada: true}) : r; });
  };
  function regra(estado, tributo, ctx, produtoId) { return C.regras(estado, tributo, ctx, produtoId)[0] || null; }
  /* Regime de PIS/COFINS na competência (pelas regras gerais, sem hipóteses de cenário). */
  C.regimePisCofins = function (estado, comp) {
    return !!(comp && regra(estado, 'pis', {competencia: comp, cenario: null}, null));
  };
  function efetiva(r) { return r && !r.desligada && r.exigivel !== false; }
  /* Alíquota da regra para uma classe (CBS/IBS reduzidas por classe) ou do produto (ICMS de saída). */
  function aliquota(r, classe, aliquotaPropria) {
    if (r.modo === 'fixo') return null;
    if (r.aliquota_do_produto) return num(aliquotaPropria);
    var base = num(r.aliquota);
    if (base == null) return null;
    if (!r.reducoes) return base;
    if (!classe || classe === 'pendente' || num(r.reducoes[classe]) == null) return null;
    return base * (1 - r.reducoes[classe] / 100);
  }
  C.aliquota = aliquota;
  C.hipoteses = function (estado, ctx) {
    var h = [], c = ctx.cenario;
    if (!c) return h;
    (estado.regras || []).forEach(function (r) {
      if (desligado(ctx, 'regras', r.id) && vigente(r, ctx.competencia)) h.push((C.NOMES[r.tributo] || r.nome) + ' desativado(a) no cenário: ' + (r.nome || r.id));
      if (r.cenario === c.id && vigente(r, ctx.competencia)) h.push('Regra própria do cenário: ' + (r.nome || r.id));
    });
    (estado.modulos || []).forEach(function (m) { if (desligado(ctx, 'modulos', m.id)) h.push('Módulo desativado no cenário: ' + m.nome); });
    var f = c.fornecedor || {};
    if (f.modo === 'informado') h.push('Preço dos fornecedores: o informado por eles para o cenário');
    else if (f.modo === 'ajustado') h.push('Preço dos fornecedores: reduzido em ' + n(num(f.repasse) || 0, 0) + '% do PIS/COFINS embutido');
    else if (f.modo === 'total_mantido') h.push('Preço dos fornecedores: total pago mantido, com CBS/IBS dentro dele');
    else h.push('Preço dos fornecedores: mantido (sem repasse da retirada do PIS/COFINS)');
    return h;
  };

  // ---------- Preço e custo dos insumos ----------
  /* Preço vigente na competência: o de maior início de vigência até o fim do mês. Um documento mais antigo
     nunca substitui um preço mais recente, porque a escolha é pela vigência e não pela ordem de cadastro. */
  C.precoVigente = function (insumo, comp) {
    var fim = comp + '-31';
    var validos = (insumo.precos || []).filter(function (p) { return p.vigencia && p.vigencia <= fim; });
    validos.sort(function (a, b) {
      return b.vigencia.localeCompare(a.vigencia) || String(b.registrado_em || '').localeCompare(String(a.registrado_em || ''));
    });
    return validos[0] || null;
  };
  C.quantidadeDoPreco = function (insumo, p) {
    return C.converter(mul(num(p.quantidade), num(p.conteudo)), p.un_conteudo || insumo.un, insumo.un, insumo.densidade);
  };
  function pctCreditoCbs(insumo, out) {
    var c = insumo.credito_cbs;
    if (c === 'integral') return 100;
    if (c === 'inexistente') return 0;
    if (c === 'parcial') {
      if (num(insumo.credito_cbs_pct) != null) return insumo.credito_cbs_pct;
      out.pendencias.push(insumo.nome + ': crédito parcial de CBS sem percentual');
      return null;
    }
    out.provisorio.push(insumo.nome + ': crédito de CBS a validar (considerado zero)');
    return 0;
  }
  /* Custo de uma unidade de consumo (insumo.un) no contexto. Valores por unidade de consumo.
     opcoes.semCreditoAtual / semCreditoCbs zeram os créditos daquela linha da receita. */
  C.custoInsumo = function (estado, insumo, ctx, opcoes) {
    opcoes = opcoes || {};
    var out = {pendencias: [], provisorio: [], preco: null, hipotese: null, doc: {}, calc: {},
      cred: {pis: 0, cofins: 0, icms: 0, ipi: 0, cbs: 0, ibs: 0}};
    var p = C.precoVigente(insumo, ctx.competencia);
    if (!p) { out.pendencias.push(insumo.nome + ': sem preço vigente em ' + C.fmt.comp(ctx.competencia)); return out; }
    out.preco = p;
    var q = C.quantidadeDoPreco(insumo, p);
    var valor = num(p.valor);
    if (!(q > 0)) { out.pendencias.push(insumo.nome + ': quantidade do preço sem conversão para ' + insumo.un); return out; }
    if (valor == null) { out.pendencias.push(insumo.nome + ': preço sem valor'); return out; }
    out.qtd = q;
    if (p.tributos_pendentes) out.provisorio.push(insumo.nome + ': tributos e créditos do documento ainda não informados');
    var t = p.tributos || {};
    function tv(k) { return num((t[k] || {}).valor) || 0; }
    function incl(k) { return t[k] && typeof t[k].incluido === 'boolean' ? t[k].incluido : INCLUIDO[k]; }
    function creditoDoc(k) {
      var c = num((t[k] || {}).credito);
      if (c != null) return c;
      if (tv(k) > 0) out.provisorio.push(insumo.nome + ': crédito de ' + C.NOMES[k] + ' não informado (considerado zero)');
      return 0;
    }
    ['pis', 'cofins', 'icms', 'ipi', 'cbs', 'ibs'].forEach(function (k) {
      var x = t[k] || {};
      out.doc[k] = {base: div(num(x.base), q), aliq: num(x.aliq), valor: tv(k) / q, incluido: incl(k)};
    });
    var desconto = num(p.desconto) || 0;
    var parcelas = (num(p.frete) || 0) + (num(p.seguro) || 0) + (num(p.outras) || 0) - desconto;
    var porFora = (incl('ipi') ? 0 : tv('ipi')) + (incl('st') ? 0 : tv('st'));
    var reforma = !C.regimePisCofins(estado, ctx.competencia);
    var cruzado = C.regimePisCofins(estado, C.competencia(p.vigencia)) && reforma;
    var considerado = valor, bruto, cbsIbs = 0;
    var pisR = regra(estado, 'pis', ctx, null), cofinsR = regra(estado, 'cofins', ctx, null);
    /* Base do crédito de PIS/COFINS pela classificação: custo de aquisição sem o ICMS destacado
       (Lei 14.592/2023). Premissa a validar com a contabilidade. */
    var basePc = valor + parcelas + porFora - (incl('icms') ? tv('icms') : 0);
    var tipoPc = insumo.pis_cofins || 'pendente';
    out.pisCofins = {tipo: tipoPc, base: basePc / q, fonte: null};
    function creditoPc(k, r) {
      var c = num((t[k] || {}).credito);
      if (c != null) { out.pisCofins.fonte = 'documento'; return c; }
      out.pisCofins.fonte = 'classificacao';
      if (tipoPc === 'tributado') return num(r.aliquota) == null ? 0 : basePc * r.aliquota / 100;
      if (tipoPc === 'pendente') {
        var aviso = insumo.nome + ': PIS/COFINS na compra a classificar (crédito considerado zero)';
        if (out.provisorio.indexOf(aviso) < 0) out.provisorio.push(aviso);
        return 0;
      }
      return 0;  // alíquota zero, isento, suspenso ou sem direito a crédito
    }
    out.cred.icms = creditoDoc('icms');
    out.cred.ipi = creditoDoc('ipi');
    if (!cruzado) {
      // Mesmo regime do documento: valem os tributos e créditos informados nele.
      ['cbs', 'ibs'].forEach(function (k) {
        var r = regra(estado, k, ctx, null);
        if (efetiva(r) && !incl(k)) cbsIbs += tv(k);
        if (efetiva(r) && r.credito !== 'nao_recuperavel' && !opcoes.semCreditoCbs) {
          var c = num((t[k] || {}).credito);
          if (c == null && tv(k) > 0) {
            var pct = pctCreditoCbs(insumo, out);
            c = pct == null ? null : tv(k) * pct / 100;
          }
          out.cred[k] = c == null ? null : c;
        }
        out.calc[k] = {base: out.doc[k].base, aliq: out.doc[k].aliq, valor: tv(k) / q};
      });
      out.cred.pis = efetiva(pisR) && !opcoes.semCreditoAtual ? creditoPc('pis', pisR) : 0;
      out.cred.cofins = efetiva(cofinsR) && !opcoes.semCreditoAtual ? creditoPc('cofins', cofinsR) : 0;
      bruto = valor + parcelas + porFora + cbsIbs;
    } else {
      // Preço de antes da reforma usado numa competência da reforma: hipótese explícita sobre o fornecedor.
      //   mantido: o preço-base do fornecedor continua igual e CBS/IBS são cobrados por fora;
      //   total_mantido: o total pago continua igual, com CBS/IBS dentro dele;
      //   informado: preço-base informado pelo fornecedor para o cenário;
      //   ajustado: preço reduzido por um percentual (repasse) do PIS/COFINS embutido.
      var f = (ctx.cenario && ctx.cenario.fornecedor) || {modo: 'mantido'};
      out.hipotese = f.modo || 'mantido';
      var novos = function (cons) {
        var r = {total: 0, linhas: {}};
        ['cbs', 'ibs'].forEach(function (k) {
          var rg = regra(estado, k, ctx, null);
          if (!rg || rg.desligada) { r.linhas[k] = {base: null, aliq: null, valor: 0}; return; }
          var a = aliquota(rg, insumo.classe_cbs);
          var base = cons - desconto - (rg.base === 'preco_sem_icms' && incl('icms') ? tv('icms') : 0);
          var v = a == null ? null : base * a / 100;
          r.linhas[k] = {base: base, aliq: a, valor: v, regra: rg};
          if (efetiva(rg) && rg.calculo !== 'dentro' && v != null) r.total += v;
        });
        return r;
      };
      if (f.modo === 'informado') {
        var futuro = num((p.preco_futuro || {}).valor);
        if (futuro == null) {
          out.provisorio.push(insumo.nome + ': sem preço informado pelo fornecedor; usado o preço mantido');
          out.hipotese = 'mantido (sem preço informado)';
        } else considerado = futuro;
      } else if (f.modo === 'ajustado') {
        var embutido = (incl('pis') ? tv('pis') : 0) + (incl('cofins') ? tv('cofins') : 0);
        if (!embutido && tipoPc === 'tributado' && num(f.repasse)) {
          // Documento sem PIS/COFINS destacado: estimado pelas alíquotas da época do preço sobre a base sem ICMS.
          var ctxDoc = {competencia: C.competencia(p.vigencia), cenario: null};
          var aPc = ['pis', 'cofins'].reduce(function (s, k) { var r = regra(estado, k, ctxDoc, null); return s + (r && num(r.aliquota) || 0); }, 0);
          embutido = basePc * aPc / 100;
          out.provisorio.push(insumo.nome + ': PIS/COFINS embutido no preço do fornecedor estimado pela classificação');
        }
        considerado = valor - (num(f.repasse) || 0) / 100 * embutido;
      } else if (f.modo === 'total_mantido') {
        var f0 = novos(0).total, f1 = 1 + novos(1).total;
        considerado = (valor - f0) / (f1 - f0);
      }
      var tn = novos(considerado);
      ['cbs', 'ibs'].forEach(function (k) {
        var l = tn.linhas[k];
        out.calc[k] = {base: div(l.base, q), aliq: l.aliq, valor: l.valor == null ? null : l.valor / q};
        if (!l.regra || !efetiva(l.regra)) return;
        if (l.aliq == null) { out.pendencias.push(insumo.nome + ': classificação de ' + C.NOMES[k] + ' do insumo a definir'); return; }
        if (l.regra.credito !== 'nao_recuperavel' && !opcoes.semCreditoCbs) {
          var pct = pctCreditoCbs(insumo, out);
          out.cred[k] = pct == null ? null : l.valor * pct / 100;
        }
      });
      cbsIbs = tn.total;
      bruto = considerado + parcelas + porFora + cbsIbs;
    }
    out.considerado = (considerado - desconto) / q;
    out.bruto = bruto / q;
    var cred = out.cred;
    var totalCred = soma(cred.pis, cred.cofins, cred.icms, cred.ipi, cred.cbs, cred.ibs);
    Object.keys(cred).forEach(function (k) { if (cred[k] != null) cred[k] = cred[k] / q; });
    out.creditos = totalCred == null ? null : totalCred / q;
    out.liquido = totalCred == null ? null : out.bruto - out.creditos;
    return out;
  };

  // ---------- Receita: quantidades, rendimento e custo ----------
  C.rendimento = function (rec, produto) {
    var out = {pendencias: [], provisorio: [], unidades: null, comercial: null, tipo: null, teorico: null, massa: null};
    if (rec.estrutura === 'unidade') {
      out.unidades = out.comercial = 1; out.tipo = 'unidade'; out.massa = null;
      return out;
    }
    var far = num(rec.farinha_kg), corte = num(rec.corte_g);
    var itens = rec.itens || [];
    if (far == null || far <= 0) out.pendencias.push('Total de farinha do lote não informado');
    var semPct = itens.filter(function (i) { return num(i.pct) == null; });
    if (semPct.length) out.pendencias.push('Ingredientes sem %: ' + semPct.map(function (i) { return i.nome; }).join(', '));
    if (!itens.length) out.pendencias.push('Receita sem ingredientes');
    if (far > 0 && !semPct.length && itens.length) out.massa = itens.reduce(function (s, i) { return s + i.pct * far; }, 0);
    if (out.massa != null && corte > 0) out.teorico = out.massa / (corte / 1000);
    else if (!(corte > 0)) out.pendencias.push('Peso de corte não informado');
    var r = rec.rendimento || {};
    var reais = r.reais || [];
    if (r.usar === 'real') {
      out.unidades = num(r.escolhido) != null ? r.escolhido : (reais.length === 1 ? reais[0].valor : null);
      out.tipo = 'real';
      if (out.unidades == null) out.pendencias.push('Escolha qual rendimento real vale');
    } else if (r.usar === 'teorico') {
      out.tipo = 'teorico';
      var perda = num(r.perda_pct);
      out.unidades = out.teorico == null ? null : out.teorico * (1 - (perda || 0) / 100);
      if (!r.confirmado) out.provisorio.push('Rendimento teórico' + (perda ? ' com ' + n(perda, 1) + '% de perda' : '') + ' (custo provisório)');
    } else if (r.usar === 'informado') {
      out.tipo = 'informado';
      out.unidades = num(r.escolhido) != null ? r.escolhido : ((r.informados || [])[0] || {}).valor;
      if (!r.confirmado) out.provisorio.push('Rendimento informado sem unidade confirmada');
    } else {
      out.pendencias.push(reais.length > 1 ? 'Há ' + reais.length + ' rendimentos reais: escolha qual vale' : 'Rendimento a definir');
    }
    var f = farinhasSomam(itens);
    if (f != null && Math.abs(f - 1) > 1e-6) out.provisorio.push('Farinhas somam ' + n(f * 100, 2) + '% (deveriam somar 100%)');
    var u = produto.unidade || 'un';
    if (out.unidades != null) {
      if (u === 'un') out.comercial = out.unidades;
      else if (u === 'kg') {
        var pf = num(rec.peso_final_g) || num(produto.peso_comercial_g);
        out.comercial = pf > 0 ? out.unidades * pf / 1000 : null;
        if (out.comercial == null) out.pendencias.push('Peso final por unidade necessário para vender por kg');
      } else {
        var emb = num(produto.un_por_embalagem);
        out.comercial = emb > 0 ? out.unidades / emb : null;
        if (out.comercial == null) out.pendencias.push('Informe quantas unidades vão em cada ' + u);
        else if (rec.conversao && !rec.conversao.confirmada) out.provisorio.push('Conversão de ' + emb + ' unidades por ' + u + ' a confirmar');
      }
    }
    return out;
  };
  function farinhasSomam(itens) {
    var f = itens.filter(function (i) { return /^farinha/i.test((i.nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '')); });
    if (!f.length || f.some(function (i) { return num(i.pct) == null; })) return null;
    return f.reduce(function (s, i) { return s + i.pct; }, 0);
  }
  function vazio() { return {bruto: 0, creditos: 0, liquido: 0, considerado: 0, cbs: 0, ibs: 0,
    cred: {pis: 0, cofins: 0, icms: 0, ipi: 0, cbs: 0, ibs: 0}, ingredientes: 0, embalagens: 0, pis: 0, cofins: 0}; }
  function acumular(tot, c, qtd, categoria) {
    if (tot == null) return null;
    if (c.liquido == null || c.bruto == null) return null;
    tot.bruto += qtd * c.bruto; tot.creditos += qtd * c.creditos; tot.liquido += qtd * c.liquido;
    tot.considerado += qtd * c.considerado;
    tot.cbs += qtd * ((c.calc.cbs || {}).valor || 0); tot.ibs += qtd * ((c.calc.ibs || {}).valor || 0);
    tot.pis += qtd * ((c.doc.pis || {}).valor || 0); tot.cofins += qtd * ((c.doc.cofins || {}).valor || 0);
    Object.keys(tot.cred).forEach(function (k) { tot.cred[k] += qtd * (c.cred[k] || 0); });
    if (categoria === 'embalagem') tot.embalagens += qtd * c.liquido; else tot.ingredientes += qtd * c.liquido;
    return tot;
  }
  function escalar(tot, fator) {
    if (tot == null || fator == null) return null;
    var o = {cred: {}};
    Object.keys(tot).forEach(function (k) { if (k !== 'cred') o[k] = tot[k] * fator; });
    Object.keys(tot.cred).forEach(function (k) { o.cred[k] = tot.cred[k] * fator; });
    return o;
  }
  /* Custo da receita no contexto: linhas com quantidade por lote e por unidade comercial, totais e pendências. */
  C.custoReceita = function (estado, produto, ctx) {
    var out = {linhas: [], pendencias: [], provisorio: [], lote: null, unidade: null, rend: null};
    var rec = estado.receitas[produto.receita];
    if (!rec) { out.pendencias.push('Produto sem receita'); return out; }
    out.receita = rec;
    var rend = C.rendimento(rec, produto);
    out.rend = rend;
    out.pendencias = out.pendencias.concat(rend.pendencias);
    out.provisorio = out.provisorio.concat(rend.provisorio);
    (rec.pendencias || []).forEach(function (p) {
      if (p.gravidade === 'bloqueia' && !p.conferida && !AUTO.test(p.codigo)) out.pendencias.push(p.texto);
    });
    var lote = vazio();
    var far = num(rec.farinha_kg);
    var itens = (rec.itens || []).map(function (i) { return {item: i, adicional: false}; })
      .concat((rec.adicionais || []).filter(function (a) { return a.incluir; }).map(function (a) { return {item: a, adicional: true}; }));
    itens.forEach(function (x) {
      var i = x.item, l = {item: i, adicional: x.adicional, pendencias: []};
      if (rec.estrutura === 'unidade' || x.adicional) { l.qtdLote = num(i.qtd); l.un = i.un || null; }
      else { l.qtdLote = far != null && num(i.pct) != null ? i.pct * far : null; l.un = i.un || 'kg'; }
      var ins = estado.insumos[i.insumo];
      l.insumo = ins || null;
      if (!ins) l.pendencias.push((i.nome || 'Item') + ': sem insumo vinculado');
      else if (l.qtdLote == null || !l.un) l.pendencias.push(i.nome + ': quantidade ou unidade ausente');
      else {
        l.qtdInsumo = C.converter(l.qtdLote, l.un, ins.un, ins.densidade);
        if (l.qtdInsumo == null) l.pendencias.push(i.nome + ': sem conversão de ' + l.un + ' para ' + ins.un);
        else {
          l.custo = C.custoInsumo(estado, ins, ctx, {semCreditoAtual: i.sem_credito_atual, semCreditoCbs: i.sem_credito_cbs});
          l.pendencias = l.pendencias.concat(l.custo.pendencias);
          out.provisorio = out.provisorio.concat(l.custo.provisorio);
          if (l.custo.liquido != null) {
            ['bruto', 'liquido', 'considerado', 'creditos'].forEach(function (k) { l[k] = l.qtdInsumo * l.custo[k]; });
          }
        }
      }
      out.pendencias = out.pendencias.concat(l.pendencias);
      lote = l.custo && l.custo.liquido != null ? acumular(lote, l.custo, l.qtdInsumo, ins.categoria) : null;
      l.porUnidade = div(1, rend.comercial);
      out.linhas.push(l);
    });
    out.lote = lote;
    out.unidade = escalar(lote, div(1, rend.comercial));
    out.massaPorUnidade = div(rend.massa, rend.comercial);
    out.pendencias = unico(out.pendencias);
    out.provisorio = unico(out.provisorio);
    return out;
  };

  // ---------- Módulos de custo e despesa ----------
  C.modulos = function (estado, ctx, produtoId, tipo) {
    return (estado.modulos || []).filter(function (m) {
      return m.tipo === tipo && m.ativo !== false && !desligado(ctx, 'modulos', m.id) && vigente(m, ctx.competencia) &&
        (m.aplicacao !== 'produtos' || (m.produtos || []).indexOf(produtoId) >= 0);
    });
  };
  /* Rateio dos valores mensais: por volume (unidades comerciais) ou por massa produzida. */
  C.rateio = function (estado, ctx, custos) {
    var r = {};
    (estado.modulos || []).forEach(function (m) {
      if (m.modo !== 'mes') return;
      var den = 0;
      (estado.produtoLista || []).forEach(function (p) {
        if (m.aplicacao === 'produtos' && (m.produtos || []).indexOf(p.id) < 0) return;
        var vol = num(p.volume), peso = m.rateio === 'massa' ? (custos[p.id] || {}).massaPorUnidade : 1;
        if (vol > 0 && peso > 0) den += vol * peso;
      });
      r[m.id] = den;
    });
    return r;
  };
  function valorModulo(m, v, custo, rateio, out) {
    var x = num(m.valor);
    if (x == null) { out.pendencias.push(m.nome + ': valor não informado'); return null; }
    if (m.modo === 'percentual') {
      var base = m.base === 'total' ? v.T : m.base === 'receita_liquida' ? v.RL : v.Bl;
      return base == null ? null : base * x / 100;
    }
    if (m.modo === 'unidade') return x;
    if (m.modo === 'lote') return div(x, custo.rend && custo.rend.comercial);
    if (m.modo === 'mes') {
      var den = rateio ? rateio[m.id] : null;
      var peso = m.rateio === 'massa' ? custo.massaPorUnidade : 1;
      if (!(den > 0) || !(peso > 0)) { out.pendencias.push(m.nome + ': sem volume para ratear o valor mensal'); return null; }
      return x * peso / den;
    }
    return null;
  }

  // ---------- Resultado por unidade comercial ----------
  function tributosSaida(estado, produto, ctx, Bl) {
    var linhas = [], icms = 0, pend = [];
    TRIBUTOS.concat(['outro']).forEach(function (t) {
      C.regras(estado, t, ctx, produto.id).forEach(function (r) {
        var nome = r.nome || C.NOMES[t];
        if (r.desligada) { linhas.push({tributo: t, nome: nome, regra: r.id, desligada: true, valor: 0, efeito: 'desativado'}); return; }
        var a = aliquota(r, produto.classe_cbs, produto.icms);
        var base = r.base === 'preco_sem_icms' ? Bl - icms : Bl;
        var valor = r.modo === 'fixo' ? num(r.valor) : (a == null ? null : base * a / 100);
        var efeito = r.exigivel === false ? 'informativo' : (r.calculo === 'fora' ? 'fora' : 'dentro');
        if (valor == null && efeito !== 'informativo') {
          pend.push(t === 'icms' ? 'ICMS de saída do produto não informado' :
            (r.reducoes ? 'Classificação de ' + C.NOMES[t] + ' do produto a definir' : nome + ' sem alíquota'));
        }
        if (t === 'icms' && efeito === 'dentro') icms = valor || 0;
        linhas.push({tributo: t, nome: nome, regra: r.id, base: base, aliq: a, valor: valor, efeito: efeito, fonte: r.fonte});
      });
    });
    return {linhas: linhas, pendencias: pend};
  }
  function calcular(estado, produto, ctx, custo, rateio, B) {
    var out = {B: B, pendencias: [], provisorio: []};
    var dPct = num(produto.desconto) || 0;
    out.D = B * dPct / 100;
    out.Bl = B - out.D;
    var ts = tributosSaida(estado, produto, ctx, out.Bl);
    out.tributos = ts.linhas;
    out.pendencias = out.pendencias.concat(ts.pendencias);
    function total(efeito) {
      return ts.linhas.reduce(function (s, t) { return t.efeito === efeito ? soma(s, t.valor) : s; }, 0);
    }
    out.dentro = total('dentro');
    out.fora = total('fora');
    out.T = soma(out.Bl, out.fora);
    out.RL = out.dentro == null ? null : out.Bl - out.dentro;
    var u = custo.unidade;
    out.insumos = u ? u.ingredientes : null;
    var emb = C.modulos(estado, ctx, produto.id, 'embalagem'), prod = C.modulos(estado, ctx, produto.id, 'producao');
    var v = {Bl: out.Bl, T: out.T, RL: out.RL};
    function somaMods(lista, natureza) {
      return lista.reduce(function (s, m) {
        if (natureza && (m.natureza || 'variavel') !== natureza) return s;
        return soma(s, valorModulo(m, v, custo, rateio, out));
      }, 0);
    }
    var embVar = somaMods(emb, 'variavel'), embFixa = somaMods(emb, 'fixo');
    out.embalagens = soma(u ? u.embalagens : null, embVar, embFixa);
    out.producaoVar = somaMods(prod, 'variavel');
    out.producaoFixa = somaMods(prod, 'fixo');
    out.fixosNoCpv = soma(out.producaoFixa, embFixa);  // custos fixos rateados que entraram no CPV
    out.cpv = soma(out.insumos, out.embalagens, out.producaoVar, out.producaoFixa);
    out.lb = out.RL == null || out.cpv == null ? null : out.RL - out.cpv;
    out.mb = div(out.lb, out.RL);
    out.parcial = !prod.length;
    out.despesas = C.modulos(estado, ctx, produto.id, 'despesa').map(function (m) {
      return {nome: m.nome, natureza: m.natureza || 'variavel', valor: valorModulo(m, v, custo, rateio, out), modulo: m.id};
    });
    out.despesasVar = out.despesas.reduce(function (s, d) { return d.natureza === 'variavel' ? soma(s, d.valor) : s; }, 0);
    out.despesasFixas = out.despesas.reduce(function (s, d) { return d.natureza !== 'variavel' ? soma(s, d.valor) : s; }, 0);
    // Margem de contribuição: só custos e despesas variáveis. Os fixos rateados no CPV voltam a ser somados.
    out.mc = out.lb == null || out.despesasVar == null || out.fixosNoCpv == null ? null : out.lb + out.fixosNoCpv - out.despesasVar;
    out.mcPct = div(out.mc, out.RL);
    out.resultado = out.lb == null || out.despesasVar == null || out.despesasFixas == null ? null : out.lb - out.despesasVar - out.despesasFixas;
    ['cbs', 'ibs'].forEach(function (k) {
      var deb = ts.linhas.filter(function (t) { return t.tributo === k && (t.efeito === 'fora' || t.efeito === 'dentro'); })
        .reduce(function (s, t) { return soma(s, t.valor); }, 0);
      var cred = u ? u.cred[k] : null;
      out[k] = {debito: deb, credito: cred, saldo: deb == null || cred == null ? null : deb - cred,
        informado: ts.linhas.filter(function (t) { return t.tributo === k; }).reduce(function (s, t) { return soma(s, t.valor); }, 0)};
    });
    out.margemInsumos = out.RL == null || u == null ? null : out.RL - u.ingredientes - u.embalagens;
    return out;
  }
  /* Resultado do produto no contexto. ref = resultado do regime atual (para os modos que dependem dele). */
  C.resultado = function (estado, produto, ctx, custo, ref, rateio) {
    var cfg = (ctx.cenario ? produto.preco_cenario : produto.preco) || {};
    var modo = cfg.modo || (ctx.cenario ? 'mesmo_total' : 'manual');
    var B = null, notas = [];
    var custoBase = (cfg.base_custo === 'cpv') ? null : (custo.unidade ? custo.unidade.ingredientes + custo.unidade.embalagens : null);
    function em(b) { return calcular(estado, produto, ctx, custo, rateio, b); }
    if (cfg.base_custo === 'cpv') { var c0 = em(0); custoBase = c0.cpv; }
    function resolver(alvo, campo) {
      var r0 = em(0), r1 = em(1);
      if (alvo == null || r0[campo] == null || r1[campo] == null) return null;
      return div(alvo - r0[campo], r1[campo] - r0[campo]);
    }
    if (modo === 'manual') B = num(cfg.valor);
    else if (modo === 'markup') {
      B = num(cfg.markup) == null || custoBase == null ? null : custoBase * (1 + cfg.markup / 100);
      if (num(cfg.markup) == null) notas.push('Mark-up não informado');
    } else if (modo === 'mesmo_base') B = ref ? ref.B : null;
    else if (modo === 'mesmo_total') B = ref ? resolver(ref.T, 'T') : null;
    else if (modo === 'neutro') B = ref ? resolver(ref.lb, 'lb') : null;
    var out;
    if (B == null) {
      out = em(0);
      Object.keys(out).forEach(function (k) { if (typeof out[k] === 'number') out[k] = null; });
      out.B = null;
      out.pendencias = notas.concat(out.pendencias, [ctx.cenario && ref && ref.B == null ? 'Preço de venda atual não informado' : 'Preço de venda não informado']);
      out.tributos = out.tributos.map(function (t) { return Object.assign({}, t, {base: null, valor: null}); });
      out.despesas = out.despesas.map(function (d) { return Object.assign({}, d, {valor: null}); });
      ['cbs', 'ibs'].forEach(function (k) { out[k] = {debito: null, credito: out[k].credito, saldo: null, informado: null}; });
    } else out = em(B);
    out.modo = modo;
    out.custoBase = custoBase;
    out.baseCusto = cfg.base_custo === 'cpv' ? 'cpv' : 'insumos';
    out.markup = B == null ? null : div(B, custoBase) == null ? null : B / custoBase - 1;
    out.pendencias = unico(out.pendencias);
    return out;
  };

  // ---------- Produto completo e carteira ----------
  C.estado = function (lista) {
    /* Monta o estado de cálculo a partir das entidades {tipo, id, dados}. */
    var e = {insumos: {}, produtos: {}, receitas: {}, regras: [], modulos: [], cenarios: {}, produtoLista: []};
    lista.forEach(function (x) {
      var d = Object.assign({id: x.id}, x.dados);
      if (x.tipo === 'insumo') e.insumos[x.id] = d;
      else if (x.tipo === 'produto') { e.produtos[x.id] = d; e.produtoLista.push(d); }
      else if (x.tipo === 'receita') e.receitas[x.id] = d;
      else if (x.tipo === 'regra') e.regras.push(d);
      else if (x.tipo === 'modulo') e.modulos.push(d);
      else if (x.tipo === 'cenario') e.cenarios[x.id] = d;
    });
    return e;
  };
  C.situacao = function (a) {
    var pend = unico([].concat(a.custoA.pendencias, a.custoC.pendencias, a.atual.pendencias, a.cenario.pendencias));
    var prov = unico([].concat(a.custoA.provisorio, a.custoC.provisorio, a.atual.provisorio, a.cenario.provisorio));
    return {situacao: pend.length ? 'pendente' : prov.length ? 'provisorio' : 'completo', pendencias: pend, provisorio: prov};
  };
  /* Carteira: custos, rateios e resultados de todos os produtos nos dois contextos, mais o consolidado
     ponderado pelo volume mensal (margens pelos totais, não pela média dos percentuais). */
  C.carteira = function (estado, ctxA, ctxC) {
    var custosA = {}, custosC = {};
    estado.produtoLista.forEach(function (p) {
      custosA[p.id] = C.custoReceita(estado, p, ctxA);
      custosC[p.id] = C.custoReceita(estado, p, ctxC);
    });
    var rA = C.rateio(estado, ctxA, custosA), rC = C.rateio(estado, ctxC, custosC);
    var analises = estado.produtoLista.map(function (p) {
      var a = {produto: p, custoA: custosA[p.id], custoC: custosC[p.id]};
      a.atual = C.resultado(estado, p, ctxA, a.custoA, null, rA);
      a.cenario = C.resultado(estado, p, ctxC, a.custoC, a.atual, rC);
      var neutro = C.resultado(estado, Object.assign({}, p, {preco_cenario: {modo: 'neutro'}}), ctxC, a.custoC, a.atual, rC);
      a.neutro = {B: neutro.B, T: neutro.T};
      var s = C.situacao(a);
      a.situacao = s.situacao; a.pendencias = s.pendencias; a.provisorio = s.provisorio;
      return a;
    });
    return {analises: analises, atual: consolidar(analises, 'atual'), cenario: consolidar(analises, 'cenario'),
      hipoteses: C.hipoteses(estado, ctxC), rateioA: rA, rateioC: rC};
  };
  // ---------- Comparação PIS/COFINS × CBS ----------
  /* Estado com a alíquota de CBS escolhida para o cenário: regra própria do cenário, que vence as gerais e mantém
     base, reduções por classe, crédito e exigibilidade da regra que valia. Sem cenário ou sem CBS vigente, nada muda. */
  C.comAliquotaCbs = function (estado, ctx, aliquota) {
    var base = ctx && ctx.cenario ? regra(estado, 'cbs', ctx, null) : null;
    if (!base || base.desligada || !efetiva(base) || num(aliquota) == null) return {estado: estado, regra: base, aplicada: false};
    var r = Object.assign({}, base, {id: 'cbs-comparacao', nome: 'CBS da comparação', aliquota: aliquota, modo: 'percentual',
      cenario: ctx.cenario.id, inicio: ctx.competencia, fim: ctx.competencia, aplicacao: 'geral', produtos: [], status: 'simulacao',
      fonte: 'Alíquota informada na aba Comparação PIS/COFINS × CBS (base: ' + (base.nome || base.id) + ').'});
    return {estado: Object.assign({}, estado, {regras: (estado.regras || []).concat([r])}), regra: r, base: base, aplicada: true};
  };
  C.GRUPOS_PC = {tributado: 'Com crédito de PIS/COFINS', sem_credito: 'Sem crédito (isento, alíquota zero, suspenso)', pendente: 'A classificar'};
  function grupoPc(insumo) {
    var t = insumo.pis_cofins || 'pendente';
    return t === 'tributado' ? 'tributado' : t === 'pendente' ? 'pendente' : 'sem_credito';
  }
  /* Matéria-prima por unidade comercial, separada pela classificação de PIS/COFINS dos insumos.
     Soma só as linhas com custo; completo = todas as linhas têm custo (senão os totais são parciais). */
  C.materiaPrima = function (custo) {
    var f = custo.rend ? div(1, custo.rend.comercial) : null;
    var g = {porUnidade: f, completo: true, semCusto: [], bruto: 0, liquido: 0, credPc: 0, credIcms: 0, credCbs: 0, credIbs: 0,
      grupos: {tributado: 0, sem_credito: 0, pendente: 0}, massa: {total: 0, comCusto: 0}};
    (custo.linhas || []).forEach(function (l) {
      var q = num(l.qtdInsumo);
      if (q != null && l.insumo && C.MASSA_UN.indexOf(l.insumo.un) >= 0) g.massa.total += C.converter(q, l.insumo.un, 'kg');
      if (!l.insumo || q == null || !l.custo || l.custo.liquido == null || l.custo.bruto == null) {
        g.completo = false; g.semCusto.push(l.insumo ? l.insumo.nome : (l.item && l.item.nome) || 'Item'); return;
      }
      if (C.MASSA_UN.indexOf(l.insumo.un) >= 0) g.massa.comCusto += C.converter(q, l.insumo.un, 'kg');
      var c = l.custo;
      g.bruto += q * c.bruto; g.liquido += q * c.liquido;
      g.credPc += q * ((c.cred.pis || 0) + (c.cred.cofins || 0)); g.credIcms += q * (c.cred.icms || 0);
      g.credCbs += q * (c.cred.cbs || 0); g.credIbs += q * (c.cred.ibs || 0);
      g.grupos[grupoPc(l.insumo)] += q * c.bruto;
    });
    if (f == null) return Object.assign(g, {bruto: null, liquido: null, credPc: null, credIcms: null, credCbs: null, credIbs: null,
      grupos: {tributado: null, sem_credito: null, pendente: null}});
    ['bruto', 'liquido', 'credPc', 'credIcms', 'credCbs', 'credIbs'].forEach(function (k) { g[k] *= f; });
    Object.keys(g.grupos).forEach(function (k) { g.grupos[k] *= f; });
    g.semCusto = unico(g.semCusto);
    return g;
  };
  C.MASSA_UN = ['kg', 'g'];
  /* Carteira da comparação: matéria-prima nos dois regimes e a carga federal por unidade (PIS/COFINS hoje,
     CBS e IBS no cenário), com débito, crédito e saldo. Débitos dependem do preço de venda. */
  C.comparacao = function (estado, ctxA, ctxC) {
    var cart = C.carteira(estado, ctxA, ctxC);
    cart.analises.forEach(function (a) {
      a.mpA = C.materiaPrima(a.custoA);
      a.mpC = C.materiaPrima(a.custoC);
      var deb = a.atual.tributos.filter(function (t) { return (t.tributo === 'pis' || t.tributo === 'cofins') && t.efeito === 'dentro'; })
        .reduce(function (s, t) { return soma(s, t.valor); }, 0);
      var u = a.custoA.unidade;
      var cred = u ? u.cred.pis + u.cred.cofins : null;
      a.pc = {debito: a.atual.B == null ? null : deb, credito: cred, saldo: a.atual.B == null || deb == null || cred == null ? null : deb - cred};
      a.cbsIbs = {debito: soma(a.cenario.cbs.debito, a.cenario.ibs.debito), credito: soma(a.cenario.cbs.credito, a.cenario.ibs.credito),
        saldo: soma(a.cenario.cbs.saldo, a.cenario.ibs.saldo)};
    });
    return cart;
  };

  var CAMPOS = ['B', 'D', 'Bl', 'T', 'dentro', 'fora', 'RL', 'insumos', 'embalagens', 'producaoVar', 'producaoFixa', 'fixosNoCpv',
    'cpv', 'lb', 'despesasVar', 'despesasFixas', 'mc', 'resultado', 'margemInsumos'];
  function consolidar(analises, lado) {
    var t = {produtos: 0, excluidos: [], volume: 0, tributos: {}};
    CAMPOS.forEach(function (k) { t[k] = 0; });
    analises.forEach(function (a) {
      var r = a[lado], vol = num(a.produto.volume);
      var ok = vol > 0 && CAMPOS.every(function (k) { return r[k] != null; });
      if (!ok) { t.excluidos.push(a.produto.nome); return; }
      t.produtos++; t.volume += vol;
      CAMPOS.forEach(function (k) { t[k] += r[k] * vol; });
      r.tributos.forEach(function (x) {
        if (x.valor == null) return;
        var k = x.tributo + ':' + x.efeito;
        t.tributos[k] = (t.tributos[k] || 0) + x.valor * vol;
      });
    });
    t.mb = div(t.lb, t.RL); t.mcPct = div(t.mc, t.RL);
    return t;
  }

  // ---------- Padrões: regras de referência, módulos e cenário ----------
  var RED = {padrao: 0, red60: 60, red30: 30, zero: 100};
  C.padroes = function (hoje) {
    var comp = C.competencia(hoje || new Date().toISOString());
    var regras = [
      {id: 'pis-nao-cumulativo', tributo: 'pis', nome: 'PIS não cumulativo', inicio: '2015-01', fim: '2026-12', aliquota: 1.65,
        base: 'preco_sem_icms', calculo: 'dentro', exigivel: true, credito: 'recuperavel', aplicacao: 'geral', status: 'referencia',
        fonte: 'Lei 10.637/2002; ICMS fora da base (STF, Tema 69). Extinto em 2027 (EC 132/2023 e LC 214/2025).',
        justificativa: 'Regime atual de comparação. Confirme o regime da empresa.'},
      {id: 'cofins-nao-cumulativa', tributo: 'cofins', nome: 'COFINS não cumulativa', inicio: '2015-01', fim: '2026-12', aliquota: 7.6,
        base: 'preco_sem_icms', calculo: 'dentro', exigivel: true, credito: 'recuperavel', aplicacao: 'geral', status: 'referencia',
        fonte: 'Lei 10.833/2003; ICMS fora da base (STF, Tema 69). Extinta em 2027 (EC 132/2023 e LC 214/2025).',
        justificativa: 'Regime atual de comparação. Confirme o regime da empresa.'},
      {id: 'icms-saida', tributo: 'icms', nome: 'ICMS de saída', inicio: '2015-01', fim: null, aliquota_do_produto: true,
        base: 'preco', calculo: 'dentro', exigivel: true, credito: 'recuperavel', aplicacao: 'geral', status: 'pendente',
        fonte: 'Alíquota informada em cada produto.',
        justificativa: 'Benefícios, UF e substituição tributária não modelados. A redução gradual do ICMS a partir de 2029 não está cadastrada.'},
      {id: 'cbs-teste-2026', tributo: 'cbs', nome: 'CBS de teste (2026)', inicio: '2026-01', fim: '2026-12', aliquota: 0.9,
        reducoes: RED, base: 'preco_sem_icms', calculo: 'fora', exigivel: false, credito: 'nao_recuperavel', aplicacao: 'geral', status: 'referencia',
        fonte: 'LC 214/2025 (ano de teste). Comunicado Conjunto RFB/CGIBS de 02/12/2025, item 6: dispensa de recolhimento para quem emitir os documentos fiscais conforme as normas.',
        justificativa: 'Valor destacado no documento, sem débito exigível nem crédito utilizável se as obrigações acessórias forem cumpridas.'},
      {id: 'ibs-teste-2026', tributo: 'ibs', nome: 'IBS de teste (2026)', inicio: '2026-01', fim: '2026-12', aliquota: 0.1,
        reducoes: RED, base: 'preco_sem_icms', calculo: 'fora', exigivel: false, credito: 'nao_recuperavel', aplicacao: 'geral', status: 'referencia',
        fonte: 'LC 214/2025 (ano de teste). Comunicado Conjunto RFB/CGIBS de 02/12/2025, item 6.',
        justificativa: 'Valor destacado no documento, sem débito exigível nem crédito utilizável se as obrigações acessórias forem cumpridas.'},
      {id: 'cbs-2027-2028', tributo: 'cbs', nome: 'CBS 2027–2028 (referência)', inicio: '2027-01', fim: '2028-12', aliquota: 11.2,
        reducoes: RED, base: 'preco_sem_icms', calculo: 'fora', exigivel: true, credito: 'recuperavel', aplicacao: 'geral', status: 'pendente',
        fonte: 'TCU calculou 11,3% de referência para 2027 (out/2026), sujeito à resolução do Senado; menos 0,1 p.p. em 2027–2028 (EC 132/2023, ADCT art. 127).',
        justificativa: 'Premissa do simulador anterior (11,3% − 0,1 p.p.). As planilhas Fiscal-io usam 11,24%. ICMS fora da base: premissa a confirmar.'},
      {id: 'ibs-2027-2028', tributo: 'ibs', nome: 'IBS 2027–2028', inicio: '2027-01', fim: '2028-12', aliquota: 0.1,
        reducoes: RED, base: 'preco_sem_icms', calculo: 'fora', exigivel: true, credito: 'recuperavel', aplicacao: 'geral', status: 'pendente',
        fonte: 'EC 132/2023, ADCT art. 127: 0,05% estadual e 0,05% municipal em 2027 e 2028.',
        justificativa: 'Confirme a regulamentação e a compensação aplicáveis.'}
    ];
    function mod(id, nome, tipo, natureza, modo, base) {
      return {id: id, nome: nome, tipo: tipo, natureza: natureza, modo: modo, base: base || null, valor: null, rateio: 'volume',
        aplicacao: 'geral', ativo: false, inicio: null, fim: null, fonte: '', justificativa: 'Modelo: informe o valor e ative.'};
    }
    var modulos = [
      mod('mao-de-obra', 'Mão de obra direta', 'producao', 'variavel', 'unidade'),
      mod('energia-gas', 'Energia e gás', 'producao', 'variavel', 'lote'),
      mod('custos-fixos-fabrica', 'Custos fixos da fábrica (rateio)', 'producao', 'fixo', 'mes'),
      mod('embalagem-secundaria', 'Embalagem secundária', 'embalagem', 'variavel', 'unidade'),
      mod('comissao', 'Comissões de venda', 'despesa', 'variavel', 'percentual', 'preco'),
      mod('frete-venda', 'Frete de venda', 'despesa', 'variavel', 'percentual', 'preco'),
      mod('cartao', 'Taxas de cartão e marketplace', 'despesa', 'variavel', 'percentual', 'total'),
      mod('outras-variaveis', 'Outras despesas variáveis', 'despesa', 'variavel', 'percentual', 'preco')
    ];
    var cenario = {id: 'reforma-2027', nome: 'Reforma em 2027 (referência)', competencia: '2027-01',
      fornecedor: {modo: 'mantido', repasse: 0}, regras: {}, modulos: {},
      descricao: 'Regras de 2027 com preço dos fornecedores mantido.'};
    return {regras: regras, modulos: modulos, cenario: cenario,
      parametros: {competencia_atual: comp, cenario: cenario.id}};
  };

  // ---------- Simulador anterior (navegador) → cadastros ----------
  var CAT = {forma: {classe: 'red60', categoria: 'Pão de forma', ncm: '1905.90.10'},
    lanche: {classe: 'padrao', categoria: 'Lanche', ncm: '1905.90.90'}};
  var CLASSE_ANTIGA = {padrao: 'padrao', red: 'red60', zero: 'zero'};
  /* Converte os cadastros do simulador anterior (localStorage sim-cbs-paes-v1) em entidades novas.
     demo marca os dados de exemplo. A receita antiga era por unidade vendida (estrutura "unidade"). */
  C.doNavegador = function (S, opcoes) {
    opcoes = opcoes || {};
    var hoje = opcoes.hoje || new Date().toISOString().slice(0, 10);
    var demo = !!opcoes.demo, P = S.params || {}, pc = num(P.pc) != null ? P.pc : 9.25;
    var pre = opcoes.prefixo || 'nav-';
    var ents = [], avisos = [];
    (S.insumos || []).forEach(function (i) {
      var preco = num(i.preco), icms = num(i.icms) || 0, trib = i.pcHoje === 'trib';
      var base = preco == null ? null : preco * (1 - icms / 100);
      var t = {icms: {aliq: icms, base: preco, valor: preco == null ? null : preco * icms / 100, incluido: true, credito: 0}};
      ['pis', 'cofins'].forEach(function (k) {
        var a = k === 'pis' ? pc * 1.65 / 9.25 : pc * 7.6 / 9.25;
        var v = trib && base != null ? base * a / 100 : 0;
        t[k] = {aliq: trib ? a : 0, base: base, valor: v, incluido: true, credito: v};
      });
      ents.push({tipo: 'insumo', id: pre + i.id, dados: {codigo: '', nome: i.nome, apelidos: [], fornecedor: '',
        categoria: /embalag/i.test(i.nome) ? 'embalagem' : 'ingrediente', un: C.UNIDADES.indexOf(i.un) >= 0 ? i.un : 'un',
        densidade: null, classe_cbs: CLASSE_ANTIGA[i.cbs] || 'pendente', credito_cbs: i.cbs === 'zero' ? 'inexistente' : 'integral',
        credito_cbs_pct: null, demo: demo, obs: 'Migrado do simulador anterior. Crédito de ICMS não era considerado (zero).',
        origem: {tipo: 'navegador', id: i.id},
        precos: preco == null ? [] : [{id: 'pr-' + i.id, vigencia: opcoes.vigencia || '2026-01-01', data: hoje, fonte: 'migracao',
          documento: null, quantidade: 1, un_compra: i.un, conteudo: 1, un_conteudo: C.UNIDADES.indexOf(i.un) >= 0 ? i.un : 'un',
          valor: preco, desconto: 0, frete: 0, seguro: 0, outras: 0, rateio: '', tributos: t, preco_futuro: null,
          obs: 'Preço de nota do simulador anterior.', registrado_em: hoje}]}});
    });
    (S.produtos || []).forEach(function (p) {
      var cat = CAT[p.cat] || {classe: 'pendente', categoria: p.cat || '', ncm: ''};
      ents.push({tipo: 'produto', id: pre + p.id, dados: {codigo: '', nome: p.nome, apresentacao: '', categoria: cat.categoria,
        ncm: cat.ncm, classe_cbs: cat.classe, unidade: 'un', un_por_embalagem: null, peso_comercial_g: null,
        volume: num(p.vol), uso: 'em_uso', uso_confirmado: true, receita: pre + 'r-' + p.id,
        preco: {modo: 'manual', valor: num(p.preco), markup: null, base_custo: 'insumos'},
        preco_cenario: {modo: 'mesmo_total', valor: null, markup: null, base_custo: 'insumos'},
        icms: num(p.icms), desconto: 0, demo: demo, origem: {tipo: 'navegador', id: p.id}}});
      ents.push({tipo: 'receita', id: pre + 'r-' + p.id, dados: {produto: pre + p.id, estrutura: 'unidade', versao: 1,
        revisao: {}, rendimento: {usar: 'unidade', confirmado: true}, conversao: null, adicionais: [], parametros: [], pendencias: [],
        origem: {tipo: 'navegador'},
        itens: (p.receita || []).map(function (l, ix) {
          return {id: String(ix + 1), ordem: ix + 1, nome: ((S.insumos || []).filter(function (i) { return i.id === l.insumoId; })[0] || {}).nome || '',
            insumo: pre + l.insumoId, pct: null, qtd: num(l.qtd), un: ((S.insumos || []).filter(function (i) { return i.id === l.insumoId; })[0] || {}).un || 'un',
            sem_credito_atual: !l.credPC, sem_credito_cbs: !l.credCBS};
        })}});
    });
    if (num(P.cbs) != null && P.cbs !== 11.2) avisos.push('CBS do simulador anterior: ' + n(P.cbs, 2) + '% (referência atual: 11,2%).');
    if (num(P.redAnexo) != null && P.redAnexo !== 60) avisos.push('Redução do Anexo VII no simulador anterior: ' + n(P.redAnexo, 0) + '% (padrão: 60%).');
    if (P.icmsBase) avisos.push('O simulador anterior estava com ICMS dentro da base da CBS.');
    if (pc !== 9.25) avisos.push('PIS/COFINS do simulador anterior: ' + n(pc, 2) + '%.');
    return {entidades: ents, avisos: avisos};
  };
  /* Dados de exemplo (fictícios): os mesmos do simulador anterior. */
  C.SEMENTE = {
    params: {pc: 9.25, cbs: 11.2, redAnexo: 60, icmsBase: false},
    insumos: [
      {id: 'i1', nome: 'Farinha de trigo', un: 'kg', preco: 4.2, icms: 0, pcHoje: 'zero', cbs: 'zero'},
      {id: 'i2', nome: 'Açúcar', un: 'kg', preco: 4.0, icms: 0, pcHoje: 'zero', cbs: 'zero'},
      {id: 'i3', nome: 'Óleo de soja', un: 'kg', preco: 7.8, icms: 12, pcHoje: 'zero', cbs: 'red'},
      {id: 'i4', nome: 'Fermento', un: 'kg', preco: 24, icms: 12, pcHoje: 'trib', cbs: 'padrao'},
      {id: 'i5', nome: 'Sal', un: 'kg', preco: 1.4, icms: 12, pcHoje: 'trib', cbs: 'zero'},
      {id: 'i6', nome: 'Melhorador e aditivos', un: 'kg', preco: 20, icms: 12, pcHoje: 'trib', cbs: 'padrao'},
      {id: 'i7', nome: 'Embalagem', un: 'un', preco: 0.38, icms: 12, pcHoje: 'trib', cbs: 'padrao'}
    ],
    produtos: [
      {id: 'p1', nome: 'Pão de forma tradicional 500 g', cat: 'forma', preco: 8.5, icms: 12, vol: 100000, receita: [
        {insumoId: 'i1', qtd: 0.30, credPC: false, credCBS: false}, {insumoId: 'i2', qtd: 0.02, credPC: false, credCBS: false},
        {insumoId: 'i3', qtd: 0.015, credPC: false, credCBS: true}, {insumoId: 'i4', qtd: 0.008, credPC: true, credCBS: true},
        {insumoId: 'i5', qtd: 0.005, credPC: true, credCBS: false}, {insumoId: 'i6', qtd: 0.012, credPC: true, credCBS: true},
        {insumoId: 'i7', qtd: 1, credPC: true, credCBS: true}]},
      {id: 'p2', nome: 'Pão hot dog 10 un', cat: 'lanche', preco: 6.9, icms: 12, vol: 50000, receita: [
        {insumoId: 'i1', qtd: 0.26, credPC: false, credCBS: false}, {insumoId: 'i2', qtd: 0.025, credPC: false, credCBS: false},
        {insumoId: 'i3', qtd: 0.012, credPC: false, credCBS: true}, {insumoId: 'i4', qtd: 0.007, credPC: true, credCBS: true},
        {insumoId: 'i5', qtd: 0.004, credPC: true, credCBS: false}, {insumoId: 'i6', qtd: 0.010, credPC: true, credCBS: true},
        {insumoId: 'i7', qtd: 1, credPC: true, credCBS: true}]}
    ]
  };
  C.exemplo = function (hoje) {
    return C.doNavegador(C.SEMENTE, {demo: true, prefixo: 'exemplo-', hoje: hoje}).entidades;
  };
  C.eSemente = function (S) {
    try { return JSON.stringify({p: S.params, i: S.insumos, r: S.produtos}) === JSON.stringify({p: C.SEMENTE.params, i: C.SEMENTE.insumos, r: C.SEMENTE.produtos}); }
    catch (e) { return false; }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = C;
  else raiz.Calculo = C;
})(this);
