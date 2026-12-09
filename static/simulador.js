/* Simulador de transição tributária da Caseirinho: telas.
 *
 * Os cálculos ficam em calculo.js (window.Calculo). Aqui ficam as tabelas, a edição e a gravação nos
 * cadastros do banco (/api/cadastros): cada alteração vira uma nova versão, nada é sobrescrito.
 * Simular não cria documento nem crédito na Apuração mensal.
 */
(function () {
  'use strict';
  var C = window.Calculo, F = C.fmt;
  var KEY_ANTIGO = 'sim-cbs-paes-v1', KEY_UI = 'cbs-telas-v1';
  var HOJE = new Date().toISOString().slice(0, 10);
  var TABS = [['sim', 'Simulação'], ['prod', 'Produtos e receitas'], ['ins', 'Insumos'],
    ['custos', 'Custos, tributos e margens'], ['comp', 'Comparação PIS/COFINS × CBS'], ['par', 'Parâmetros'], ['apuracao', 'Apuração mensal']];

  // ---------- utilidades ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
    });
  }
  /* Número digitado em formato brasileiro (1.234,56) ou com ponto decimal. null = vazio; NaN = inválido. */
  function lerNum(t) {
    t = String(t == null ? '' : t).trim().replace(/\s|R\$|%/g, '');
    if (!t) return null;
    if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
    var x = Number(t);
    return isFinite(x) ? x : NaN;
  }
  function fmtIn(v, d) {
    return v == null || !isFinite(v) ? '' : v.toLocaleString('pt-BR', {useGrouping: false, maximumFractionDigits: d == null ? 6 : d});
  }
  function dataBr(d) { return d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '—'; }
  function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function slug(t) {
    return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'item';
  }
  function soma(lista) { return lista.reduce(function (s, x) { return s == null || x == null ? null : s + x; }, 0); }
  function mul(a, b) { return a == null || b == null ? null : a * b; }
  function definir(obj, caminho, valor) {
    var ps = caminho.split('.'), o = obj;
    for (var i = 0; i < ps.length - 1; i++) {
      if (o[ps[i]] == null || typeof o[ps[i]] !== 'object') o[ps[i]] = /^\d+$/.test(ps[i + 1]) ? [] : {};
      o = o[ps[i]];
    }
    o[ps[ps.length - 1]] = valor;
  }
  function ler(obj, caminho) {
    return caminho.split('.').reduce(function (o, p) { return o == null ? undefined : o[p]; }, obj);
  }

  // ---------- estado da tela ----------
  var UI = Object.assign({comp: HOJE.slice(0, 7), cenario: null, aberto: null, insAberto: null, custosAberto: null,
    busca: '', buscaIns: '', sit: '', uso: '', escala: 'unidade', escalaFicha: 'unidade', lado: 'cenario',
    memoria: {}, rascunho: {}, hist: {}, importacao: null, migracao: null}, lerUI());
  function lerUI() { try { return JSON.parse(localStorage.getItem(KEY_UI)) || {}; } catch (e) { return {}; } }
  function guardarUI() {
    try {
      localStorage.setItem(KEY_UI, JSON.stringify({comp: UI.comp, cenario: UI.cenario, escala: UI.escala,
        escalaFicha: UI.escalaFicha, lado: UI.lado}));
    } catch (e) { /* navegador sem armazenamento: as escolhas valem só nesta visita */ }
  }
  function tabDoEndereco() {
    var h = location.hash.slice(1);
    return TABS.some(function (t) { return t[0] === h; }) ? h : null;
  }
  var TAB = tabDoEndereco() || 'sim';

  // ---------- cadastros (banco) ----------
  var ST = {ent: new Map(), excl: new Map(), apagar: new Map(), sujos: new Set(), modo: 'carregando', erro: '',
    salvando: false, conflito: false, ultimo: null};
  function k2(t, i) { return t + '/' + i; }
  function ent(t, i) { return ST.ent.get(k2(t, i)); }
  function por(t, i) { var e = ent(t, i); return e ? e.dados : null; }
  function todos(t) { var o = []; ST.ent.forEach(function (e) { if (e.tipo === t) o.push(e); }); return o; }
  function incluir(t, i, dados, virtual) { ST.ent.set(k2(t, i), {tipo: t, id: i, versao: null, dados: dados, virtual: !!virtual}); }

  function carregar() {
    return fetch('/api/cadastros', {headers: {Accept: 'application/json'}}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 503) { ST.modo = 'sem-banco'; ST.erro = j.erro || 'Banco indisponível.'; return; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        j.entidades.forEach(function (e) { ST.ent.set(k2(e.tipo, e.id), e); });
        j.excluidos.forEach(function (e) { ST.excl.set(k2(e.tipo, e.id), e.versao); });
        ST.modo = 'banco';
      });
    }).catch(function (e) {
      ST.modo = 'sem-banco'; ST.erro = 'Não foi possível ler os cadastros (' + e.message + '). Nada é gravado.';
    }).then(function () { completarPadroes(); status(); });
  }
  /* Regras, módulos e cenário de referência entram como "virtuais" até a primeira edição (aí são gravados).
     Os dados de exemplo só aparecem enquanto não houver produto ou insumo real. */
  function completarPadroes() {
    var P = C.padroes(HOJE);
    function falta(t, i) { return !ST.ent.has(k2(t, i)) && !ST.excl.has(k2(t, i)); }
    P.regras.forEach(function (r) { if (falta('regra', r.id)) incluir('regra', r.id, JSON.parse(JSON.stringify(r)), true); });
    P.modulos.forEach(function (m) { if (falta('modulo', m.id)) incluir('modulo', m.id, JSON.parse(JSON.stringify(m)), true); });
    if (!todos('cenario').length && falta('cenario', P.cenario.id)) incluir('cenario', P.cenario.id, P.cenario, true);
    // Comparação PIS/COFINS × CBS: alíquota da CBS e PIS/COFINS pagos, gravados na primeira edição.
    if (falta('parametros', 'comparacao')) incluir('parametros', 'comparacao', {cbs: CBS_COMPARACAO}, true);
    if (falta('parametros', 'pis-cofins-pagos')) incluir('parametros', 'pis-cofins-pagos', {meses: []}, true);
    var gerais = por('parametros', 'gerais') || {};
    var reais = todos('produto').concat(todos('insumo')).some(function (e) { return !e.dados.demo; });
    if (!reais && !gerais.sem_exemplo) {
      C.exemplo(HOJE).forEach(function (e) { if (falta(e.tipo, e.id)) incluir(e.tipo, e.id, e.dados, true); });
    }
    if (!UI.cenario || !por('cenario', UI.cenario)) UI.cenario = (todos('cenario')[0] || {}).id || null;
  }
  var tGravar = null;
  function marcar(t, i) { if (ent(t, i)) { ST.sujos.add(k2(t, i)); agendar(); } }
  function agendar() { clearTimeout(tGravar); status(); tGravar = setTimeout(gravar, 600); }
  function apagar(t, i) {
    var k = k2(t, i), e = ST.ent.get(k);
    if (!e) return;
    ST.ent.delete(k); ST.sujos.delete(k);
    if (e.versao != null) { ST.apagar.set(k, e.versao); ST.excl.set(k, e.versao); agendar(); }
  }
  function gravar() {
    if (ST.modo !== 'banco' || ST.conflito || (!ST.sujos.size && !ST.apagar.size)) { status(); return Promise.resolve(); }
    if (ST.salvando) { agendar(); return Promise.resolve(); }
    var alteracoes = [], enviados = new Set(ST.sujos), apagados = new Map(ST.apagar);
    enviados.forEach(function (k) { var e = ST.ent.get(k); if (e) alteracoes.push({tipo: e.tipo, id: e.id, base: e.versao, dados: e.dados}); });
    apagados.forEach(function (v, k) { var p = k.split('/'); alteracoes.push({tipo: p[0], id: p[1], base: v, dados: null}); });
    ST.sujos.clear(); ST.apagar.clear(); ST.salvando = true; status();
    function devolver() { enviados.forEach(function (k) { ST.sujos.add(k); }); apagados.forEach(function (v, k) { ST.apagar.set(k, v); }); }
    return enviar(alteracoes, 'tela').then(function (res) {
      if (res.ok) {
        res.corpo.gravadas.forEach(function (g) {
          var e = ST.ent.get(k2(g.tipo, g.id));
          if (e) { e.versao = g.versao; e.virtual = false; } else ST.excl.set(k2(g.tipo, g.id), g.versao);
        });
        ST.erro = ''; ST.ultimo = new Date();
      } else {
        devolver();
        ST.erro = res.corpo.erro || ('Erro ' + res.status);
        if (res.status === 409) { ST.conflito = true; redesenhar(); }
      }
    }).then(function () {
      ST.salvando = false; status();
      if ((ST.sujos.size || ST.apagar.size) && !ST.erro) agendar();
    });
  }
  function enviar(alteracoes, origem) {
    return fetch('/api/cadastros', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-CBS-Form': '1'},
      body: JSON.stringify({origem: origem, alteracoes: alteracoes})}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return {ok: r.ok, status: r.status, corpo: j}; });
    }, function (e) { return {ok: false, status: 0, corpo: {erro: 'Sem conexão com o servidor (' + e.message + ').'}}; });
  }
  function status() {
    var el = document.getElementById('cloud');
    if (!el) return;
    var t, s = 'ok';
    if (ST.modo === 'carregando') { t = 'Carregando cadastros…'; s = ''; }
    else if (ST.modo === 'sem-banco') { t = 'Banco indisponível: nada é gravado'; s = 'err'; }
    else if (ST.conflito) { t = 'Conflito: recarregue a página antes de continuar'; s = 'err'; }
    else if (ST.erro) { t = 'Erro ao salvar: ' + ST.erro; s = 'err'; }
    else if (ST.salvando) t = 'Salvando no banco…';
    else if (ST.sujos.size || ST.apagar.size) t = 'Alterações a salvar…';
    else t = 'Cadastros no banco' + (ST.ultimo ? ' · salvo às ' + ST.ultimo.toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'}) : '');
    el.textContent = t; el.dataset.s = s; el.title = ST.erro || '';
  }
  window.addEventListener('beforeunload', function (e) {
    if (ST.sujos.size || ST.apagar.size || ST.salvando) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- cálculo ----------
  function estadoCalc() {
    var lista = [];
    ST.ent.forEach(function (e) { lista.push({tipo: e.tipo, id: e.id, dados: e.dados}); });
    return C.estado(lista);
  }
  function contextos(E) {
    var cen = E.cenarios[UI.cenario] || Object.keys(E.cenarios).map(function (k) { return E.cenarios[k]; })[0] || null;
    return {atual: C.contexto(UI.comp, null, 'Atual (' + F.comp(UI.comp) + ')'),
      cenario: C.contexto(cen ? cen.competencia : UI.comp, cen, cen ? cen.nome + ' (' + F.comp(cen.competencia) + ')' : 'Cenário')};
  }

  // ---------- campos editáveis ----------
  function kk(t, i, c) { return t + '|' + i + '|' + c; }
  function inp(k, v, o) {
    o = o || {};
    var t = o.t || 'txt';
    var val = t === 'num' ? fmtIn(v, o.d) : t === 'frac' ? fmtIn(v == null ? null : v * 100, o.d == null ? 4 : o.d) : (v == null ? '' : v);
    var tipo = t === 'data' ? 'date' : t === 'comp' ? 'month' : 'text';
    return '<input class="ed' + (t === 'num' || t === 'frac' ? ' n' : '') + '" type="' + tipo + '" data-k="' + esc(k) + '" data-t="' + t +
      '" value="' + esc(val) + '"' + (t === 'num' || t === 'frac' ? ' inputmode="decimal"' : '') +
      (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + ' aria-label="' + esc(o.rot || '') + '"' +
      (o.w ? ' style="width:' + o.w + '"' : '') + '>';
  }
  function sel(k, v, ops, o) {
    o = o || {};
    return '<select class="ed" data-k="' + esc(k) + '" data-t="' + (o.t || 'sel') + '" aria-label="' + esc(o.rot || '') + '"' +
      (o.w ? ' style="width:' + o.w + '"' : '') + '>' + ops.map(function (x) {
        return '<option value="' + esc(x[0]) + '"' + (String(x[0]) === String(v == null ? '' : v) ? ' selected' : '') + '>' + esc(x[1]) + '</option>';
      }).join('') + '</select>';
  }
  function chk(k, v, rot) {
    return '<input type="checkbox" class="ed" data-k="' + esc(k) + '" data-t="bool"' + (v ? ' checked' : '') + ' aria-label="' + esc(rot || '') + '">';
  }
  function uiSel(campo, v, ops, rot) {
    return '<select data-ui="' + campo + '" aria-label="' + esc(rot) + '">' + ops.map(function (x) {
      return '<option value="' + esc(x[0]) + '"' + (String(x[0]) === String(v) ? ' selected' : '') + '>' + esc(x[1]) + '</option>';
    }).join('') + '</select>';
  }
  function btn(acao, rot, o) {
    o = o || {};
    return '<button class="btn' + (o.cls ? ' ' + o.cls : '') + '" data-acao="' + acao + '"' + (o.id != null ? ' data-id="' + esc(o.id) + '"' : '') +
      (o.i != null ? ' data-i="' + esc(o.i) + '"' : '') + (o.titulo ? ' title="' + esc(o.titulo) + '"' : '') + '>' + rot + '</button>';
  }
  function valorDe(el) {
    var t = el.dataset.t;
    if (t === 'bool') return el.checked;
    if (t === 'num' || t === 'frac') {
      var x = lerNum(el.value);
      if (x !== x) return undefined;  // NaN: valor inválido, não grava
      return x == null ? null : t === 'frac' ? x / 100 : x;
    }
    if (t === 'sel') return el.value === '' ? null : el.value;
    if (t === 'multi') return Array.prototype.map.call(el.selectedOptions, function (o) { return o.value; });
    if (t === 'lista') return el.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (t === 'data' || t === 'comp') return el.value || null;
    return el.value.trim();
  }

  // ---------- formatação das células ----------
  function td(v, d, o) {
    o = o || {};
    if (v != null && isFinite(v) && Math.abs(v) < 0.5 * Math.pow(10, -(d == null ? 2 : d))) v = 0;
    var txt = v == null || !isFinite(v) ? '—' : F.n(v, d == null ? 2 : d);
    return '<td class="n' + (o.cls ? ' ' + o.cls : '') + (v != null && v < 0 && o.sinal ? ' neg' : '') + '">' + txt + '</td>';
  }
  function tdPct(v, d) { return '<td class="n">' + (v == null ? '<span title="Receita líquida zero ou valor pendente">—</span>' : F.pct(v, d == null ? 1 : d)) + '</td>'; }
  function situacao(s, motivos) {
    var r = {completo: 'Completo', provisorio: 'Provisório', pendente: 'Pendente'}[s] || s;
    return '<span class="sit ' + s + '" title="' + esc((motivos || []).join('\n')) + '">' + r + '</span>';
  }
  function unidadeTxt(p) {
    var u = p.unidade || 'un';
    return u === 'un' ? 'unidade' : u === 'kg' ? 'kg' : u + (p.un_por_embalagem ? ' c/ ' + p.un_por_embalagem + ' un' : '');
  }
  function chipsProduto(p) {
    var h = '';
    if (p.demo) h += ' <span class="chip demo">exemplo</span>';
    if (p.uso === 'teste') h += ' <span class="chip aviso">teste' + (p.uso_confirmado ? '' : ' · a confirmar') + '</span>';
    else if (p.uso === 'antiga') h += ' <span class="chip aviso">versão antiga' + (p.uso_confirmado ? '' : ' · a confirmar') + '</span>';
    else if (p.uso === 'pendente') h += ' <span class="chip aviso">uso a confirmar</span>';
    return h;
  }

  // ---------- abas ----------
  function renderTabs() {
    var el = document.getElementById('tabs');
    el.innerHTML = TABS.map(function (t) {
      return '<button role="tab" data-tab="' + t[0] + '" aria-selected="' + (TAB === t[0]) + '">' + t[1] + '</button>';
    }).join('');
    el.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () {
        TAB = b.dataset.tab;
        try { history.replaceState(null, '', '#' + TAB); } catch (e) { /* endereço só informativo */ }
        renderTabs(); render();
      };
    });
  }
  function showPanels() {
    document.querySelectorAll('[data-aba]').forEach(function (el) { el.hidden = el.dataset.aba.split(' ').indexOf(TAB) < 0; });
  }
  window.addEventListener('hashchange', function () { var t = tabDoEndereco(); if (t && t !== TAB) { TAB = t; renderTabs(); render(); } });

  function render() {
    var v = document.getElementById('view');
    showPanels();
    if (TAB === 'apuracao') { v.innerHTML = ''; return; }
    if (ST.modo === 'carregando') { v.innerHTML = '<p class="sub">Carregando cadastros…</p>'; return; }
    var E = estadoCalc(), X = contextos(E), cbs = null, cart;
    if (TAB === 'comp') {
      cbs = C.comAliquotaCbs(E, X.cenario, aliquotaComparacao());
      cbs.aliquota = aliquotaComparacao();
      E = cbs.estado;
      cart = C.comparacao(E, X.atual, X.cenario);
    } else cart = C.carteira(E, X.atual, X.cenario);
    var h = barra(E, X, cart);
    if (TAB === 'prod') h += viewProd(E, cart, X);
    else if (TAB === 'ins') h += viewIns(E, X);
    else if (TAB === 'custos') h += viewCustos(E, cart, X);
    else if (TAB === 'comp') h += viewComp(E, cart, X, cbs);
    else if (TAB === 'par') h += viewPar(E, X);
    else h += viewSim(E, cart, X);
    v.innerHTML = h;
  }
  var tRender = null, pressionado = false, adiado = false;
  document.addEventListener('pointerdown', function () { pressionado = true; }, true);
  document.addEventListener('pointerup', function () {
    pressionado = false;
    if (adiado) { adiado = false; setTimeout(redesenhar, 0); }  // depois do clique, que vem logo após o pointerup
  }, true);
  document.addEventListener('pointercancel', function () { pressionado = false; if (adiado) { adiado = false; redesenhar(); } }, true);
  function redesenhar() {
    clearTimeout(tRender);
    if (pressionado) { adiado = true; return; }
    tRender = setTimeout(function () {
      if (pressionado) { adiado = true; return; }
      var a = document.activeElement, chave = a && a.dataset ? (a.dataset.k || a.dataset.ui || a.id) : null;
      var x = window.scrollX, y = window.scrollY;
      var rolagens = {};
      document.querySelectorAll('[data-rola]').forEach(function (el) { rolagens[el.dataset.rola] = [el.scrollLeft, el.scrollTop]; });
      render();
      document.querySelectorAll('[data-rola]').forEach(function (el) {
        var r = rolagens[el.dataset.rola];
        if (r) { el.scrollLeft = r[0]; el.scrollTop = r[1]; }
      });
      window.scrollTo(x, y);
      if (chave) {
        var alvo = document.querySelector('[data-k="' + CSS.escape(chave) + '"],[data-ui="' + CSS.escape(chave) + '"],#' + CSS.escape(chave));
        if (alvo) {
          alvo.focus({preventScroll: true});
          if (alvo.type === 'search' || alvo.type === 'text') { try { alvo.setSelectionRange(alvo.value.length, alvo.value.length); } catch (e) { /* sem cursor */ } }
        }
      }
    }, 0);
  }

  // ---------- barra de contexto (competência, cenário, hipóteses, avisos) ----------
  function barra(E, X, cart) {
    var cens = Object.keys(E.cenarios).map(function (k) { return [k, E.cenarios[k].nome + ' · ' + F.comp(E.cenarios[k].competencia)]; });
    var demo = E.produtoLista.some(function (p) { return p.demo; }) || Object.keys(E.insumos).some(function (k) { return E.insumos[k].demo; });
    var h = '';
    if (ST.modo === 'sem-banco') h += '<div class="aviso err" role="alert"><b>Cadastros indisponíveis.</b> ' + esc(ST.erro) + ' As telas mostram os valores de referência e de exemplo, sem gravar nada.</div>';
    if (ST.conflito) h += '<div class="aviso err" role="alert"><b>Outra pessoa ou aba alterou estes cadastros.</b> Suas últimas alterações não foram gravadas. ' + btn('recarregar', 'Recarregar') + '</div>';
    if (demo && TAB !== 'par') h += '<div class="notice"><b>Valores de exemplo fictícios.</b> Aparecem até haver cadastros reais (importe as receitas em Produtos e receitas). Ferramenta de uso interno: preços e margens daqui não devem ser compartilhados com concorrentes.</div>';
    if (TAB === 'par') return h;
    h += '<div class="ctx"><label>Regime atual de comparação <input type="month" data-ui="comp" value="' + esc(UI.comp) + '" aria-label="Competência do regime atual"></label>' +
      '<label>Cenário ' + uiSel('cenario', UI.cenario, cens, 'Cenário') + '</label>' +
      '<span class="hip" title="' + esc(cart.hipoteses.join('\n')) + '"><b>Hipóteses:</b> ' + esc(cart.hipoteses.join(' · ') || 'nenhuma') + '</span></div>';
    return h;
  }

  // ---------- Simulação ----------
  function viewSim(E, cart, X) {
    var tot = {pcA: 0, cbsC: 0, recA: 0, recN: 0, dm: 0, lbA: 0, lbC: 0}, pend = 0, n = 0;
    var linhas = cart.analises.slice().sort(ordemNome).map(function (a) {
      var p = a.produto, A = a.atual, vol = C.num(p.volume) || 0;
      var mantido = C.resultado(E, Object.assign({}, p, {preco_cenario: {modo: 'mesmo_total'}}), X.cenario, a.custoC, A, cart.rateioC);
      var pc = A.tributos.filter(function (t) { return (t.tributo === 'pis' || t.tributo === 'cofins') && t.efeito === 'dentro'; })
        .reduce(function (s, t) { return s == null || t.valor == null ? null : s + t.valor; }, 0);
      var credPc = a.custoA.unidade ? a.custoA.unidade.cred.pis + a.custoA.unidade.cred.cofins : null;
      var cargaA = pc == null || credPc == null ? null : pc - credPc;
      var cargaC = mantido.cbs.saldo == null || mantido.ibs.saldo == null ? null : mantido.cbs.saldo + mantido.ibs.saldo;
      var semPc = A.T == null || pc == null ? null : A.T - pc;
      var dm = mantido.lb == null || A.lb == null ? null : mantido.lb - A.lb;
      var varN = a.neutro.T == null || !A.T ? null : a.neutro.T / A.T - 1;
      if (a.situacao === 'pendente') pend++;
      if ([A.T, a.neutro.T, cargaA, cargaC, dm].every(function (x) { return x != null; }) && vol > 0) {
        n++;
        tot.recA += A.T * vol; tot.recN += a.neutro.T * vol; tot.pcA += cargaA * vol; tot.cbsC += cargaC * vol; tot.dm += dm * vol;
      }
      return '<tr><td class="fix1"><b>' + esc(p.nome) + '</b>' + chipsProduto(p) + '<div class="hint">' + esc(unidadeTxt(p)) + ' · ' + esc(C.CLASSES[p.classe_cbs || 'pendente']) + '</div></td>' +
        td(A.T) + td(semPc) + '<td class="n"><b>' + (a.neutro.T == null ? '—' : F.n(a.neutro.T, 2)) + '</b></td>' +
        '<td class="n">' + (varN == null ? '—' : (varN > 0 ? '+' : '') + F.pct(varN, 1)) + '</td>' +
        td(cargaA, 4) + td(cargaC, 4) + td(dm, 4, {sinal: true}) + td(vol, 0) +
        '<td>' + situacao(a.situacao, a.pendencias.concat(a.provisorio)) + '</td></tr>';
    }).join('');
    var barras = cart.analises.filter(function (a) { return a.atual.T != null && a.neutro.T != null; }).slice(0, 30);
    var max = Math.max.apply(null, barras.map(function (a) { return Math.max(a.atual.T, a.neutro.T); }).concat([0.01]));
    var sims = todos('simulacao').map(function (e) { return e.dados; }).sort(function (a, b) { return String(b.criado_em).localeCompare(String(a.criado_em)); });
    return '<h2 class="sec">Simulação: regime atual × ' + esc(X.cenario.rotulo) + '</h2>' +
      '<p class="sub">Preço neutro é o total ao cliente que mantém o lucro bruto por unidade do regime atual, já com os créditos dos insumos. A coluna da direita mostra o efeito de manter o total cobrado do cliente. Valores por unidade comercial; totais ponderados pelo volume mensal.</p>' +
      '<div class="kpis">' +
      kpi('Variação do preço neutro', n && tot.recA ? (tot.recN / tot.recA - 1 > 0 ? '+' : '') + F.pct(tot.recN / tot.recA - 1, 1) : '—', n ? 'Média ponderada pela receita de ' + n + ' produto(s)' : 'Nenhum produto completo com volume mensal') +
      kpi('Carga federal líquida mensal', n ? F.brl(tot.pcA, 0) + ' → ' + F.brl(tot.cbsC, 0) : '—', 'PIS/COFINS hoje → CBS e IBS, preço ao cliente mantido') +
      kpi('Se o preço ao cliente for mantido', n ? (tot.dm >= 0 ? '+' : '') + F.brl(tot.dm, 0) : '—', 'Efeito mensal no lucro bruto') +
      kpi('Produtos com pendência', String(pend), pend ? 'Ficam fora dos totais. Veja Produtos e receitas.' : 'Nenhum') + '</div>' +
      '<div class="tw" data-rola="sim"><table class="grade"><thead><tr><th class="fix1">Produto</th><th class="n">Total ao cliente hoje</th><th class="n">Sem PIS/COFINS</th><th class="n">Preço neutro</th><th class="n">Variação</th><th class="n">Carga líquida hoje (PIS/COFINS)</th><th class="n">Carga líquida no cenário (CBS+IBS)</th><th class="n">Δ lucro bruto mantendo o preço</th><th class="n">Volume/mês</th><th>Situação</th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="10">Nenhum produto cadastrado.</td></tr>') +
      (n ? '<tr class="tot"><td class="fix1">Total mensal (' + n + ' produtos)</td>' + td(tot.recA) + '<td></td>' + td(tot.recN) + '<td></td>' + td(tot.pcA) + td(tot.cbsC) + td(tot.dm, 2, {sinal: true}) + '<td></td><td></td></tr>' : '') + '</tbody></table></div>' +
      (barras.length ? '<div class="card"><b>Total ao cliente hoje × preço neutro</b>' + barras.map(function (a) {
        return '<div class="bar"><span class="bn">' + esc(a.produto.nome) + '</span><span class="t a" style="width:' + (a.atual.T / max * 40) + '%"></span><span>' + F.n(a.atual.T, 2) +
          '</span><span class="t c" style="width:' + (a.neutro.T / max * 40) + '%"></span><span>' + F.n(a.neutro.T, 2) + '</span></div>';
      }).join('') + '</div>' : '') +
      '<div class="card"><div class="row"><b>Simulações salvas</b>' + btn('salvar-simulacao', 'Salvar esta simulação', {cls: 'pri'}) + '</div>' +
      '<p class="hint">Guarda os resultados de agora (preços, custos, regras e hipóteses). Uma mudança posterior de custo ou alíquota não altera uma simulação salva.</p>' +
      (sims.length ? '<div class="tw"><table class="grade"><thead><tr><th>Salva em</th><th>Nome</th><th>Regime atual</th><th>Cenário</th><th class="n">Produtos</th><th class="n">Lucro bruto mensal atual</th><th class="n">No cenário</th><th></th></tr></thead><tbody>' +
        sims.map(function (s) {
          return '<tr><td>' + esc(new Date(s.criado_em).toLocaleString('pt-BR')) + '</td><td>' + esc(s.nome) + '</td><td>' + esc(F.comp(s.competencia_atual)) + '</td><td>' + esc(s.cenario.nome) + ' · ' + esc(F.comp(s.cenario.competencia)) + '</td>' +
            td(s.produtos.length, 0) + td(s.consolidado.atual.lb) + td(s.consolidado.cenario.lb) + '<td>' + btn('ver-simulacao', UI.simAberta === s.id ? 'Fechar' : 'Ver', {id: s.id}) + '</td></tr>' +
            (UI.simAberta === s.id ? '<tr><td colspan="8">' + verSimulacao(s) + '</td></tr>' : '');
        }).join('') + '</tbody></table></div>' : '<p class="hint">Nenhuma simulação salva.</p>') + '</div>';
  }
  function kpi(l, v, s) { return '<div class="kpi"><div class="l">' + esc(l) + '</div><div class="v">' + esc(v) + '</div><div class="s">' + esc(s) + '</div></div>'; }
  function verSimulacao(s) {
    return '<p class="hint">Hipóteses: ' + esc((s.hipoteses || []).join(' · ')) + '</p><div class="tw"><table class="grade"><thead><tr><th>Produto</th><th>Situação</th><th class="n">Custo atual</th><th class="n">Custo cenário</th><th class="n">Preço-base</th><th class="n">Total cenário</th><th class="n">Lucro bruto atual</th><th class="n">Lucro bruto cenário</th><th class="n">Preço neutro</th></tr></thead><tbody>' +
      s.produtos.map(function (p) {
        return '<tr><td>' + esc(p.nome) + '</td><td>' + esc(p.situacao) + '</td>' + td(p.custo_atual, 4) + td(p.custo_cenario, 4) + td(p.preco_base) + td(p.total_cenario) + td(p.lb_atual, 4) + td(p.lb_cenario, 4) + td(p.neutro) + '</tr>';
      }).join('') + '</tbody></table></div>';
  }
  function ordemNome(a, b) { return a.produto.nome.localeCompare(b.produto.nome, 'pt-BR'); }

  // ---------- Produtos e receitas ----------
  function filtroProd(a) {
    var p = a.produto, b = UI.busca.trim().toLowerCase();
    if (b && (p.nome + ' ' + (p.codigo || '') + ' ' + (p.categoria || '')).toLowerCase().indexOf(b) < 0) return false;
    if (UI.sit && a.situacao !== UI.sit) return false;
    if (UI.uso && (p.uso || 'em_uso') !== UI.uso) return false;
    return true;
  }
  function viewProd(E, cart, X) {
    var lista = cart.analises.filter(filtroProd).sort(ordemNome);
    var cont = {completo: 0, provisorio: 0, pendente: 0};
    cart.analises.forEach(function (a) { cont[a.situacao]++; });
    var linhas = lista.map(function (a) {
      var p = a.produto, rec = E.receitas[p.receita] || {}, A = a.atual, Cn = a.cenario, aberto = UI.aberto === p.id;
      var versao = p.receita && E.receitas[p.receita] ? 'v' + (rec.versao || 1) + (rec.revisao && rec.revisao.numero != null ? ' · rev. ' + rec.revisao.numero : '') +
        (rec.revisao && rec.revisao.data ? ' · ' + dataBr(rec.revisao.data) : '') : '—';
      return '<tr class="lin' + (aberto ? ' aberta' : '') + '" data-acao="abrir-produto" data-id="' + esc(p.id) + '" tabindex="0">' +
        '<td class="fix1"><span class="seta">' + (aberto ? '▾' : '▸') + '</span> <b>' + esc(p.nome) + '</b>' + chipsProduto(p) +
        '<div class="hint">' + esc([p.apresentacao, unidadeTxt(p), p.categoria].filter(Boolean).join(' · ')) + '</div></td>' +
        '<td>' + esc(versao) + '</td>' + td(a.custoA.unidade && a.custoA.unidade.liquido, 4) + td(a.custoC.unidade && a.custoC.unidade.liquido, 4) +
        td(A.B) + tdPct(A.markup) + td(A.lb, 4) + '<td class="n">' + (A.mb == null ? '—' : F.pct(A.mb, 1) + (A.parcial ? '¹' : '')) + '</td>' +
        td(Cn.lb, 4, {sinal: true}) + tdPct(Cn.mb) + '<td>' + situacao(a.situacao, a.pendencias.concat(a.provisorio)) + '</td></tr>' +
        (aberto ? '<tr class="ficha-lin"><td colspan="11">' + ficha(E, a, X, cart) + '</td></tr>' : '');
    }).join('');
    return '<h2 class="sec">Produtos e receitas</h2>' +
      '<p class="sub">Custo de cada produto pela composição real da receita, no regime atual e no cenário. Valores em R$ por unidade comercial. Clique num produto para abrir a ficha.</p>' +
      '<div class="ferr"><input id="busca" type="search" placeholder="Buscar produto" value="' + esc(UI.busca) + '" aria-label="Buscar produto">' +
      uiSel('sit', UI.sit, [['', 'Todas as situações'], ['completo', 'Completo (' + cont.completo + ')'], ['provisorio', 'Provisório (' + cont.provisorio + ')'], ['pendente', 'Pendente (' + cont.pendente + ')']], 'Situação') +
      uiSel('uso', UI.uso, [['', 'Todos os usos'], ['em_uso', 'Em uso'], ['teste', 'Teste'], ['antiga', 'Versão antiga'], ['pendente', 'Uso a confirmar']], 'Uso') +
      '<span class="hint">' + lista.length + ' de ' + cart.analises.length + ' produtos</span>' + btn('novo-produto', 'Novo produto') + '</div>' +
      '<div class="tw' + (UI.aberto ? '' : ' alta') + '" data-rola="prod"><table class="grade sel"><thead><tr><th class="fix1">Produto</th><th>Versão da receita</th><th class="n">Custo atual</th><th class="n">Custo no cenário</th><th class="n">Preço de venda</th><th class="n">Mark-up</th><th class="n">MB (R$)</th><th class="n">MB (%)</th><th class="n">Resultado após CBS</th><th class="n">Resultado (%)</th><th>Situação</th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="11">Nenhum produto. Importe a planilha de receitas abaixo ou crie um produto.</td></tr>') + '</tbody></table></div>' +
      '<p class="hint">Custo = insumos e embalagens da receita, líquidos dos créditos considerados. Preço de venda = preço-base (sem tributos por fora). MB = lucro bruto ÷ receita líquida; ¹ margem sobre insumos — parcial: não há custos de produção cadastrados. Resultado após CBS = lucro bruto no cenário. Situação: pendente (falta dado para calcular), provisório (há premissa a confirmar) ou completo.</p>';
  }

  function ficha(E, a, X, cart) {
    var p = a.produto, pid = p.id, rec = E.receitas[p.receita];
    if (!rec) return '<div class="ficha"><p>Produto sem receita. ' + btn('nova-receita', 'Criar receita', {id: pid}) + ' ' + btn('excluir-produto', 'Excluir produto', {id: pid, cls: 'del'}) + '</p></div>';
    var rid = p.receita, rend = a.custoA.rend || {}, farinha = rec.estrutura !== 'unidade';
    var kp = function (c) { return kk('produto', pid, c); }, kr = function (c) { return kk('receita', rid, c); };
    var opRend = [['', 'A definir']];
    var r = rec.rendimento || {};
    (r.reais || []).forEach(function (x) { opRend.push(['real:' + x.valor, 'Real: ' + F.n(x.valor, 0) + ' un (' + x.rotulo + ')']); });
    if (farinha) opRend.push(['teorico', 'Teórico: ' + (rend.teorico == null ? '—' : F.n(rend.teorico, 1)) + ' un (provisório)']);
    (r.informados || []).forEach(function (x) { opRend.push(['informado:' + x.valor, 'Informado: ' + F.n(x.valor, 0) + ' (' + x.rotulo + ')']); });
    var rendAtual = r.usar === 'real' ? 'real:' + (r.escolhido != null ? r.escolhido : (r.reais || []).length === 1 ? r.reais[0].valor : '') :
      r.usar === 'informado' ? 'informado:' + (r.escolhido != null ? r.escolhido : ((r.informados || [])[0] || {}).valor) : (r.usar || '');
    var origem = rec.origem && rec.origem.aba ? esc(rec.origem.arquivo) + ' · aba ' + esc(rec.origem.aba) + (rec.origem.derivadas && rec.origem.derivadas.length ? ' (pesagens ' + esc(rec.origem.derivadas.join(', ')) + ' não importadas)' : '') + ' · importado em ' + dataBr((rec.origem.importado_em || '').slice(0, 10)) : (p.demo ? 'Exemplo fictício' : rec.origem && rec.origem.tipo === 'navegador' ? 'Simulador anterior (navegador)' : 'Cadastro na tela');
    var cab = '<div class="kv">' +
      kv('Código', inp(kp('codigo'), p.codigo, {rot: 'Código'})) + kv('Nome', inp(kp('nome'), p.nome, {rot: 'Nome'}), 2) +
      kv('Apresentação', inp(kp('apresentacao'), p.apresentacao, {rot: 'Apresentação', ph: 'ex.: pacote 450 g'})) +
      kv('Categoria', inp(kp('categoria'), p.categoria, {rot: 'Categoria'})) + kv('NCM', inp(kp('ncm'), p.ncm, {rot: 'NCM', ph: 'a informar'})) +
      kv('Classe CBS/IBS da venda', sel(kp('classe_cbs'), p.classe_cbs || 'pendente', Object.keys(C.CLASSES).map(function (k) { return [k, C.CLASSES[k]]; }), {rot: 'Classe CBS'})) +
      kv('Uso', sel(kp('uso'), p.uso || 'em_uso', [['em_uso', 'Em uso'], ['teste', 'Teste'], ['antiga', 'Versão antiga'], ['pendente', 'A confirmar']], {rot: 'Uso'}) + ' <label class="inl">' + chk(kp('uso_confirmado'), p.uso_confirmado, 'Uso confirmado') + ' confirmado</label>') +
      kv('Unidade comercial', sel(kp('unidade'), p.unidade || 'un', [['un', 'Unidade'], ['pacote', 'Pacote'], ['caixa', 'Caixa'], ['kg', 'Quilo']], {rot: 'Unidade comercial'})) +
      kv('Unidades por pacote/caixa', inp(kp('un_por_embalagem'), p.un_por_embalagem, {t: 'num', d: 0, rot: 'Unidades por embalagem'})) +
      kv('Peso comercial (g)', inp(kp('peso_comercial_g'), p.peso_comercial_g, {t: 'num', rot: 'Peso comercial'})) +
      kv('Volume mensal (' + esc(p.unidade || 'un') + ')', inp(kp('volume'), p.volume, {t: 'num', d: 0, rot: 'Volume mensal'})) +
      kv('ICMS de saída (%)', inp(kp('icms'), p.icms, {t: 'num', rot: 'ICMS de saída', ph: 'a informar'})) +
      kv('Desconto (%)', inp(kp('desconto'), p.desconto, {t: 'num', rot: 'Desconto'})) +
      '</div><div class="kv">' +
      kv('Revisão nº', inp(kr('revisao.numero'), rec.revisao && rec.revisao.numero, {rot: 'Número da revisão'})) +
      kv('Data da revisão', inp(kr('revisao.data'), rec.revisao && rec.revisao.data, {t: 'data', rot: 'Data da revisão'})) +
      kv('Versão no app', 'v' + (rec.versao || 1) + ' ' + btn('nova-versao', 'Registrar nova versão', {id: rid, titulo: 'Use depois de mudar a composição'})) +
      (farinha ? kv('Total de farinha do lote (kg)', inp(kr('farinha_kg'), rec.farinha_kg, {t: 'num', rot: 'Farinha do lote'})) +
        kv('Peso de corte (g)', inp(kr('corte_g'), rec.corte_g, {t: 'num', rot: 'Peso de corte'})) +
        kv('Peso final (g)', inp(kr('peso_final_g'), rec.peso_final_g, {t: 'num', rot: 'Peso final', ph: rec.peso_final_texto || 'a informar'})) +
        kv('Peso total da massa (kg)', '<span class="calc">' + F.n(rend.massa, 3) + '</span>') +
        kv('Rendimento teórico (un)', '<span class="calc">' + F.n(rend.teorico, 1) + '</span>') +
        kv('Rendimento usado no custo', '<select class="ed" data-rend="' + esc(rid) + '" aria-label="Rendimento usado">' + opRend.map(function (o) {
          return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(rendAtual) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
        }).join('') + '</select>', 2) +
        (r.usar === 'teorico' ? kv('Perda sobre o teórico (%)', inp(kr('rendimento.perda_pct'), r.perda_pct, {t: 'num', rot: 'Perda'})) : '') +
        kv('Rendimento confirmado', '<label class="inl">' + chk(kr('rendimento.confirmado'), r.confirmado, 'Rendimento confirmado') + ' sim</label>') : '') +
      kv('Rendimento aproveitável (' + esc(p.unidade || 'un') + ' por lote)', '<span class="calc">' + F.n(rend.comercial, 2) + '</span>' + (rend.tipo === 'teorico' ? ' <span class="chip aviso">provisório</span>' : '')) +
      (rec.conversao ? kv('Conversão comercial', esc(rec.conversao.origem) + ' <label class="inl">' + chk(kr('conversao.confirmada'), rec.conversao.confirmada, 'Conversão confirmada') + ' confirmada</label>', 2) : '') +
      (rec.sobra ? kv('Sobra de massa', esc(rec.sobra.valor) + ' (unidade não informada; não descontada)') : '') +
      kv('Competências', 'Atual ' + esc(F.comp(X.atual.competencia)) + ' · ' + esc(X.cenario.rotulo)) +
      kv('Origem', '<span class="hint">' + origem + '</span>', 3) + '</div>';
    return '<div class="ficha">' + cab + composicao(E, a, rec, rid, farinha) + precoResultado(E, a, X, pid) + pendencias(rec, rid, a) + memoria(a, X) +
      '<div class="row">' + btn('excluir-produto', 'Excluir produto', {id: pid, cls: 'del'}) + '</div></div>';
  }
  function kv(rot, campo, larg) { return '<div class="kvi' + (larg ? ' l' + larg : '') + '"><span>' + esc(rot) + '</span>' + campo + '</div>'; }

  function composicao(E, a, rec, rid, farinha) {
    var lote = UI.escalaFicha === 'lote', rendC = a.custoA.rend && a.custoA.rend.comercial;
    var fator = lote ? 1 : (rendC ? 1 / rendC : null), d = lote ? 2 : 4;
    var insOps = [['', '— sem vínculo —']].concat(Object.keys(E.insumos).map(function (k) { return E.insumos[k]; })
      .filter(function (i) { return !!i.demo === !!a.produto.demo || !i.demo; })
      .sort(function (x, y) { return x.nome.localeCompare(y.nome, 'pt-BR'); })
      .map(function (i) { return [i.id, i.nome + ' (' + i.un + ')' + (i.demo ? ' · exemplo' : '')]; }));
    var cols = {bA: [], pisB: [], pisC: [], cofB: [], cofC: [], lA: [], base: [], cbs: [], cred: [], bC: [], lC: [], dif: []};
    var linhas = a.custoA.linhas.map(function (la, ix) {
      var lc = a.custoC.linhas[ix] || {}, it = la.item, cA = la.custo, cC = lc.custo, q = la.qtdInsumo;
      var f = function (v) { return mul(v, fator); }, fq = function (v) { return mul(mul(v, q), fator); };
      var dA = function (k) { return (cA && cA.doc && cA.doc[k]) || {}; }, kC = function (k) { return (cC && cC.calc && cC.calc[k]) || {}; };
      var ok = la.liquido != null, okC = lc.liquido != null;
      var v = {bA: f(la.bruto), pisB: ok ? fq(dA('pis').base) : null, pisC: ok ? fq(cA.cred.pis) : null,
        cofB: ok ? fq(dA('cofins').base) : null, cofC: ok ? fq(cA.cred.cofins) : null, lA: f(la.liquido),
        base: f(lc.considerado), cbs: okC ? fq(kC('cbs').valor) : null, cred: okC ? fq(cC.cred.cbs) : null, bC: f(lc.bruto), lC: f(lc.liquido)};
      v.dif = v.lC == null || v.lA == null ? null : v.lC - v.lA;
      Object.keys(cols).forEach(function (k) { cols[k].push(v[k]); });
      var caminho = (la.adicional ? 'adicionais.' + rec.adicionais.indexOf(it) : 'itens.' + ix) + '.';
      var ki = function (c) { return kk('receita', rid, caminho + c); };
      var mem = UI.memoria[rid + ':' + ix];
      var pend = la.pendencias.length ? ' <span class="chip err" title="' + esc(la.pendencias.join('\n')) + '">!</span>' : '';
      return '<tr' + (la.adicional ? ' class="adic"' : '') + '><td class="fix1">' + (la.adicional ? '<span class="hint">+ </span>' : '') + esc(it.nome) + pend +
        '<div>' + sel(ki('insumo'), it.insumo || '', insOps, {rot: 'Insumo de ' + it.nome}) + '</div></td>' +
        '<td class="fix2 n">' + (farinha && !la.adicional ? inp(ki('pct'), it.pct, {t: 'frac', d: 4, rot: '% sobre a farinha', w: '70px'}) : '<span class="hint">—</span>') + '</td>' +
        '<td class="n">' + (farinha && !la.adicional ? F.n(la.qtdLote, 3) : inp(ki('qtd'), it.qtd, {t: 'num', rot: 'Quantidade por lote', w: '80px'})) + '</td>' +
        '<td>' + (farinha && !la.adicional ? esc(la.un) : sel(ki('un'), it.un || '', [['', '?']].concat(C.UNIDADES.map(function (u) { return [u, u]; })), {rot: 'Unidade', w: '58px'})) + '</td>' +
        td(rendC ? mul(la.qtdLote, 1 / rendC) : null, 6) +
        td(cA ? cA.bruto : null, 4, {cls: 'g1'}) + td(v.bA, d) + td(v.pisB, d) + '<td class="n">' + F.aliq(dA('pis').aliq) + '</td>' + td(v.pisC, d) +
        td(v.cofB, d) + '<td class="n">' + F.aliq(dA('cofins').aliq) + '</td>' + td(v.cofC, d) + td(v.lA, d, {cls: 'forte'}) +
        td(v.base, d, {cls: 'g1'}) + '<td class="n">' + F.aliq(kC('cbs').aliq) + '</td>' + td(v.cbs, d) + td(v.cred, d) + td(v.bC, d) + td(v.lC, d, {cls: 'forte'}) + td(v.dif, d, {sinal: true}) +
        '<td class="acoes">' + btn('memoria-linha', 'ⓘ', {id: rid, i: ix, titulo: 'Detalhes da linha'}) + (la.adicional ? '' : btn('remover-item', '×', {id: rid, i: ix, cls: 'del', titulo: 'Remover ingrediente'})) + '</td></tr>' +
        (mem ? '<tr class="mem"><td colspan="21">' + detalheLinha(la, lc) + '</td></tr>' : '');
    }).join('');
    function totais(rot, fat, dd) {
      var t = function (k) { var s = soma(cols[k]); return s == null || fator == null ? null : s / fator * fat; };
      return '<tr class="tot"><td class="fix1">' + rot + '</td><td class="fix2"></td><td class="n">' + (farinha ? F.n(fat === 1 ? a.custoA.rend.massa : mul(a.custoA.rend.massa, fat), 3) : '') + '</td><td>' + (farinha ? 'kg' : '') + '</td><td></td><td></td>' +
        td(t('bA'), dd) + td(t('pisB'), dd) + '<td></td>' + td(t('pisC'), dd) + td(t('cofB'), dd) + '<td></td>' + td(t('cofC'), dd) + td(t('lA'), dd, {cls: 'forte'}) +
        td(t('base'), dd) + '<td></td>' + td(t('cbs'), dd) + td(t('cred'), dd) + td(t('bC'), dd) + td(t('lC'), dd, {cls: 'forte'}) + td(t('dif'), dd, {sinal: true}) + '<td></td></tr>';
    }
    var adics = (rec.adicionais || []).map(function (ad, j) {
      var ka = function (c) { return kk('receita', rid, 'adicionais.' + j + '.' + c); };
      return '<li><label class="inl">' + chk(ka('incluir'), ad.incluir, 'Incluir no custo') + ' incluir no custo</label> <b>' + esc(ad.nome) + '</b>: ' +
        inp(ka('qtd'), ad.qtd, {t: 'num', rot: 'Quantidade', w: '80px'}) + ' ' + sel(ka('un'), ad.un || '', [['', 'unidade?']].concat(C.UNIDADES.map(function (u) { return [u, u]; })), {rot: 'Unidade', w: '90px'}) +
        ' por lote ' + (ad.texto ? '<span class="hint">(planilha: ' + esc(ad.texto) + ')</span>' : '') + '</li>';
    }).join('');
    return '<h3>Composição <span class="hint">· valores em R$ por ' + (lote ? 'lote' : 'unidade comercial') + '</span> ' +
      uiSel('escalaFicha', UI.escalaFicha, [['unidade', 'Por unidade comercial'], ['lote', 'Por lote']], 'Escala da composição') + '</h3>' +
      '<div class="tw" data-rola="comp-' + esc(rid) + '"><table class="grade comp"><thead>' +
      '<tr class="grupos"><th class="fix1" colspan="1">Receita</th><th class="fix2"></th><th colspan="4"></th><th colspan="9" class="g1">Custo atual (' + esc(F.comp(UI.comp)) + ')</th><th colspan="7" class="g1">Cenário CBS</th><th></th></tr>' +
      '<tr><th class="fix1">Ingrediente / insumo</th><th class="fix2 n">% farinha</th><th class="n">Qtd. lote</th><th>Un.</th><th class="n">Qtd. por un. comercial</th>' +
      '<th class="n g1">Preço por un. de consumo</th><th class="n">Custo bruto</th><th class="n">Base PIS</th><th class="n">Alíq. PIS</th><th class="n">Crédito PIS</th><th class="n">Base COFINS</th><th class="n">Alíq. COFINS</th><th class="n">Crédito COFINS</th><th class="n">Custo líquido</th>' +
      '<th class="n g1">Base de aquisição</th><th class="n">Alíq. CBS</th><th class="n">CBS da aquisição</th><th class="n">Crédito CBS</th><th class="n">Bruto com CBS</th><th class="n">Líquido após crédito</th><th class="n">Diferença</th><th></th></tr></thead><tbody>' +
      linhas + totais('Total por lote', 1, 2) + totais('Total por unidade comercial', rendC ? 1 / rendC : null, 4) + '</tbody></table></div>' +
      '<div class="row">' + btn('novo-item', 'Adicionar ingrediente', {id: rid}) + '<span class="hint">O custo líquido desconta também os créditos de ICMS e IPI informados no preço do insumo. Base de aquisição = preço do fornecedor considerado na hipótese do cenário, sem CBS/IBS.</span></div>' +
      (adics ? '<p><b>Itens fora da tabela de %</b> (coberturas e afins da planilha):</p><ul class="adics">' + adics + '</ul>' : '');
  }
  function detalheLinha(la, lc) {
    function bloco(rot, l) {
      var c = l.custo;
      if (!c || !c.preco) return '<div><b>' + rot + ':</b> ' + esc((l.pendencias || []).join('; ') || 'sem preço') + '</div>';
      var p = c.preco, t = p.tributos || {};
      var trib = ['icms', 'pis', 'cofins', 'ipi', 'st', 'cbs', 'ibs'].filter(function (k) { return t[k] && (t[k].valor || t[k].credito); }).map(function (k) {
        return C.NOMES[k] + ' ' + F.aliq(t[k].aliq) + ' = ' + F.brl(t[k].valor) + (t[k].incluido === false ? ' (por fora)' : '') + ', crédito ' + (t[k].credito == null ? 'não informado' : F.brl(t[k].credito));
      }).join('; ');
      return '<div><b>' + rot + ':</b> preço de ' + dataBr(p.vigencia) + ' (' + esc(fonte(p.fonte || 'manual')) + (p.documento && (p.documento.numero || p.documento.chave) ? ', doc. ' + esc(p.documento.numero || p.documento.chave) : '') + '): ' +
        F.n(p.quantidade, 3) + ' × ' + F.n(p.conteudo, 3) + ' ' + esc(p.un_conteudo || '') + ' por ' + F.brl(p.valor) + (p.desconto ? ', desconto ' + F.brl(p.desconto) : '') +
        ((p.frete || p.seguro || p.outras) ? ', frete/seguro/outras ' + F.brl((p.frete || 0) + (p.seguro || 0) + (p.outras || 0)) + (p.rateio ? ' (rateio: ' + esc(p.rateio) + ')' : '') : '') +
        ' → ' + F.n(c.qtd, 3) + ' ' + esc(l.insumo.un) + '. Bruto ' + F.brl(c.bruto, 4) + '/' + esc(l.insumo.un) + ', créditos ' + F.brl(c.creditos, 4) + ', líquido ' + F.brl(c.liquido, 4) + '. ' +
        (c.hipotese ? 'Hipótese do fornecedor: ' + esc(c.hipotese) + '. ' : '') + (trib ? 'Tributos do documento: ' + esc(trib) + '.' : 'Sem tributos informados no preço.') +
        (c.provisorio.length ? ' <span class="chip aviso">' + esc(c.provisorio.join('; ')) + '</span>' : '') + '</div>';
    }
    return '<div class="memlin">' + (la.qtdInsumo != null ? 'Consumo no lote: ' + F.n(la.qtdLote, 4) + ' ' + esc(la.un) + ' = ' + F.n(la.qtdInsumo, 4) + ' ' + esc(la.insumo.un) + '. ' : '') +
      bloco('Atual', la) + bloco('Cenário', lc) + '</div>';
  }

  function precoResultado(E, a, X, pid) {
    var p = a.produto, A = a.atual, Cn = a.cenario, kp = function (c) { return kk('produto', pid, c); };
    var pa = p.preco || {}, pc = p.preco_cenario || {};
    function linha(rot, va, vc, o) {
      o = o || {};
      var d = o.d == null ? 4 : o.d, f = o.pct ? function (v) { return '<td class="n">' + (v == null ? '—' : F.pct(v, 2)) + '</td>'; } : function (v) { return td(v, d, {sinal: o.sinal}); };
      var dif = va == null || vc == null ? null : vc - va;
      return '<tr' + (o.cls ? ' class="' + o.cls + '"' : '') + '><td class="fix1">' + rot + '</td>' + f(va) + f(vc) + (o.pct ? '<td class="n">' + (dif == null ? '—' : F.n(dif * 100, 2) + ' p.p.') + '</td>' : td(dif, d, {sinal: true})) + '</tr>';
    }
    var tribs = [];
    [A, Cn].forEach(function (r) { (r.tributos || []).forEach(function (t) { var k = t.tributo + ':' + (t.nome || ''); if (tribs.indexOf(k) < 0) tribs.push(k); }); });
    function tval(r, k) {
      var t = (r.tributos || []).filter(function (x) { return x.tributo + ':' + (x.nome || '') === k; })[0];
      return t || null;
    }
    var linhasTrib = tribs.map(function (k) {
      var ta = tval(A, k), tc = tval(Cn, k), t = ta || tc;
      var ef = function (x) { return x ? {dentro: 'por dentro', fora: 'por fora', informativo: 'só informado', desativado: 'desativado no cenário'}[x.efeito] : 'não incide'; };
      var cel = function (x) { return '<td class="n">' + (x ? (x.valor == null ? '—' : F.n(x.valor, 4)) + ' <span class="hint">' + F.aliq(x.aliq) + ' · ' + ef(x) + '</span>' : '<span class="hint">não incide</span>') + '</td>'; };
      return '<tr><td class="fix1">' + esc(t.nome) + '</td>' + cel(ta) + cel(tc) + '<td></td></tr>';
    }).join('');
    var markupCampo = function (k, cfg, r) {
      return cfg.modo === 'markup' ? inp(k('markup'), cfg.markup, {t: 'num', rot: 'Mark-up (%)', w: '70px'}) + '% sobre ' + sel(k('base_custo'), cfg.base_custo || 'insumos', [['insumos', 'insumos'], ['cpv', 'CPV']], {rot: 'Base do mark-up'}) :
        '<span class="calc">' + (r.markup == null ? '—' : F.pct(r.markup, 2)) + '</span> <span class="hint">realizado sobre ' + (r.baseCusto === 'cpv' ? 'CPV' : 'insumos') + '</span>';
    };
    var kpa = function (c) { return kp('preco.' + c); }, kpc = function (c) { return kp('preco_cenario.' + c); };
    var parcial = A.parcial ? 'Margem sobre insumos — parcial' : 'Lucro bruto (MB)';
    return '<h3>Preço e resultado <span class="hint">· R$ por ' + esc(unidadeTxt(p)) + '</span></h3>' +
      '<div class="tw"><table class="grade res"><thead><tr><th class="fix1"></th><th class="n">' + esc(X.atual.rotulo) + '</th><th class="n">' + esc(X.cenario.rotulo) + '</th><th class="n">Diferença</th></tr></thead><tbody>' +
      '<tr><td class="fix1">Formação do preço</td><td class="n">' + sel(kpa('modo'), pa.modo || 'manual', [['manual', 'Preço informado'], ['markup', 'Mark-up']], {rot: 'Modo do preço atual'}) + '</td><td class="n">' +
      sel(kpc('modo'), pc.modo || 'mesmo_total', [['mesmo_total', 'Total ao cliente mantido'], ['mesmo_base', 'Preço-base mantido'], ['neutro', 'Preço neutro'], ['manual', 'Preço informado'], ['markup', 'Mark-up']], {rot: 'Modo do preço no cenário'}) + '</td><td></td></tr>' +
      '<tr><td class="fix1">Preço-base (sem tributos por fora)</td><td class="n">' + ((pa.modo || 'manual') === 'manual' ? inp(kpa('valor'), pa.valor, {t: 'num', d: 4, rot: 'Preço-base atual', w: '90px', ph: 'informar'}) : F.n(A.B, 4)) +
      '</td><td class="n">' + (pc.modo === 'manual' ? inp(kpc('valor'), pc.valor, {t: 'num', d: 4, rot: 'Preço-base no cenário', w: '90px'}) : F.n(Cn.B, 4)) + '</td>' + td(Cn.B == null || A.B == null ? null : Cn.B - A.B, 4, {sinal: true}) + '</tr>' +
      '<tr><td class="fix1">Mark-up</td><td class="n">' + markupCampo(kpa, pa, A) + '</td><td class="n">' + markupCampo(kpc, pc, Cn) + '</td><td></td></tr>' +
      linha('(−) Desconto', A.D, Cn.D) + linhasTrib +
      linha('Total cobrado do cliente', A.T, Cn.T, {cls: 'sub'}) + linha('Receita líquida', A.RL, Cn.RL, {cls: 'sub'}) +
      linha('(−) Insumos líquidos de crédito', A.insumos, Cn.insumos) + linha('(−) Embalagens', A.embalagens, Cn.embalagens) +
      linha('(−) Demais custos de produção', soma([A.producaoVar, A.producaoFixa]), soma([Cn.producaoVar, Cn.producaoFixa])) +
      linha(parcial + ' — R$', A.lb, Cn.lb, {cls: 'sub', sinal: true}) + linha(parcial + ' — % da receita líquida', A.mb, Cn.mb, {pct: true}) +
      linha('CBS da saída (débito)', A.cbs.debito, Cn.cbs.debito) + linha('Crédito de CBS dos insumos consumidos', A.cbs.credito, Cn.cbs.credito) +
      linha('Saldo estimado de CBS por unidade', A.cbs.saldo, Cn.cbs.saldo) + linha('Saldo estimado de IBS por unidade', A.ibs.saldo, Cn.ibs.saldo) +
      linha('Resultado após CBS (lucro bruto)', A.lb, Cn.lb, {cls: 'sub', sinal: true}) + '</tbody></table></div>' +
      '<p class="hint">Preço neutro: total que mantém o lucro bruto do regime atual (' + (a.neutro.T == null ? '—' : F.brl(a.neutro.T, 4)) + ' ao cliente). O crédito de CBS já reduz o custo dos insumos e não é somado de novo. O saldo por unidade é uma estimativa por produto: a apuração efetiva do mês está na aba Apuração mensal e só considera documentos registrados; simular não cria crédito lá.</p>';
  }
  function pendencias(rec, rid, a) {
    var armazenadas = (rec.pendencias || []).map(function (p, i) {
      return '<li class="' + p.gravidade + '"><label class="inl">' + chk(kk('receita', rid, 'pendencias.' + i + '.conferida'), p.conferida, 'Conferida') + '</label> <span class="tag ' + p.gravidade + '">' + esc(p.gravidade) + '</span> ' + esc(p.texto) + ' <span class="hint">· ' + esc(p.fonte || '') + '</span></li>';
    }).join('');
    var calc = a.pendencias.map(function (t) { return '<li class="bloqueia"><span class="tag bloqueia">pendente</span> ' + esc(t) + '</li>'; }).join('') +
      a.provisorio.map(function (t) { return '<li class="aviso"><span class="tag aviso">provisório</span> ' + esc(t) + '</li>'; }).join('');
    var abertas = (rec.pendencias || []).filter(function (p) { return !p.conferida && p.gravidade !== 'info'; }).length;
    return '<details class="pend"' + (a.pendencias.length ? ' open' : '') + '><summary>Pendências e premissas (' + (a.pendencias.length + a.provisorio.length) + ' do cálculo, ' + abertas + ' da importação a conferir)</summary>' +
      (calc ? '<ul class="pl">' + calc + '</ul>' : '') + (armazenadas ? '<p class="hint">Da importação (marque quando conferir):</p><ul class="pl">' + armazenadas + '</ul>' : '') + '</details>';
  }
  function memoria(a, X) {
    function bloco(rot, r, custo) {
      if (r.B == null) return '<h4>' + esc(rot) + '</h4><p class="hint">' + esc(r.pendencias.join('; ')) + '</p>';
      var it = ['Preço-base (' + esc(r.modo) + '): ' + F.brl(r.B, 4)];
      if (r.markup != null) it.push('Mark-up realizado = preço-base ÷ custo (' + (r.baseCusto === 'cpv' ? 'CPV' : 'insumos') + ' ' + F.brl(r.custoBase, 4) + ') − 1 = ' + F.pct(r.markup, 2));
      it.push('Desconto: ' + F.brl(r.D, 4));
      r.tributos.forEach(function (t) {
        it.push(esc(t.nome) + ': base ' + F.brl(t.base, 4) + ' × ' + F.aliq(t.aliq) + ' = ' + F.brl(t.valor, 4) + ' — ' + ({dentro: 'por dentro, reduz a receita', fora: 'por fora, somado ao total', informativo: 'só informado, sem efeito', desativado: 'desativado no cenário (hipótese)'}[t.efeito]) + (t.fonte ? ' <span class="hint">(' + esc(t.fonte) + ')</span>' : ''));
      });
      it.push('Total ao cliente = preço-base − desconto + por fora (' + F.brl(r.fora, 4) + ') = ' + F.brl(r.T, 4));
      it.push('Receita líquida = preço-base − desconto − por dentro (' + F.brl(r.dentro, 4) + ') = ' + F.brl(r.RL, 4));
      if (custo.rend) it.push('Rendimento: massa ' + F.n(custo.rend.massa, 3) + ' kg; teórico ' + F.n(custo.rend.teorico, 2) + ' un; usado ' + F.n(custo.rend.unidades, 2) + ' un (' + esc(custo.rend.tipo || 'a definir') + '); comercial ' + F.n(custo.rend.comercial, 3) + ' por lote');
      it.push('CPV = insumos ' + F.brl(r.insumos, 4) + ' + embalagens ' + F.brl(r.embalagens, 4) + ' + produção ' + F.brl(soma([r.producaoVar, r.producaoFixa]), 4) + ' = ' + F.brl(r.cpv, 4));
      it.push('Lucro bruto = receita líquida − CPV = ' + F.brl(r.lb, 4) + '; MB = lucro bruto ÷ receita líquida = ' + (r.mb == null ? 'indefinida' : F.pct(r.mb, 2)));
      it.push('Margem de contribuição = lucro bruto + fixos no CPV (' + F.brl(r.fixosNoCpv, 4) + ') − despesas variáveis (' + F.brl(r.despesasVar, 4) + ') = ' + F.brl(r.mc, 4) + ' (' + (r.mcPct == null ? 'indefinida' : F.pct(r.mcPct, 2)) + ' da receita líquida)');
      it.push('CBS: débito ' + F.brl(r.cbs.debito, 4) + ' − crédito dos insumos ' + F.brl(r.cbs.credito, 4) + ' = saldo estimado ' + F.brl(r.cbs.saldo, 4));
      return '<h4>' + esc(rot) + '</h4><ol>' + it.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>';
    }
    return '<details class="prem"><summary>Memória de cálculo</summary>' + bloco(X.atual.rotulo, a.atual, a.custoA) + bloco(X.cenario.rotulo, a.cenario, a.custoC) + '</details>';
  }

  // ---------- Insumos ----------
  function viewIns(E, X) {
    var usos = usosInsumos(E);
    var b = UI.buscaIns.trim().toLowerCase();
    var lista = Object.keys(E.insumos).map(function (k) { return E.insumos[k]; })
      .filter(function (i) { return !b || (i.nome + ' ' + (i.codigo || '') + ' ' + (i.fornecedor || '')).toLowerCase().indexOf(b) >= 0; })
      .sort(function (x, y) { return x.nome.localeCompare(y.nome, 'pt-BR'); });
    var semPreco = 0;
    var linhas = lista.map(function (i) {
      var cA = C.custoInsumo(E, i, X.atual), cC = C.custoInsumo(E, i, X.cenario), aberto = UI.insAberto === i.id;
      if (!cA.preco) semPreco++;
      var s = cA.pendencias.length || cC.pendencias.length ? 'pendente' : (cA.provisorio.length || cC.provisorio.length || i.classe_cbs === 'pendente' || i.credito_cbs === 'pendente') ? 'provisorio' : 'completo';
      var motivos = cA.pendencias.concat(cC.pendencias, cA.provisorio, cC.provisorio, i.classe_cbs === 'pendente' ? ['Classe de CBS a definir'] : [], i.credito_cbs === 'pendente' ? ['Crédito de CBS a validar'] : []);
      return '<tr class="lin' + (aberto ? ' aberta' : '') + '" data-acao="abrir-insumo" data-id="' + esc(i.id) + '" tabindex="0"><td class="fix1"><span class="seta">' + (aberto ? '▾' : '▸') + '</span> <b>' + esc(i.nome) + '</b>' + (i.demo ? ' <span class="chip demo">exemplo</span>' : '') +
        '</td><td>' + esc(i.codigo || '') + '</td><td>' + esc(i.fornecedor || '') + '</td><td>' + esc(i.categoria || '') + '</td><td>' + esc(i.un) + '</td><td>' + esc(C.PIS_COFINS[i.pis_cofins || 'pendente']) + '</td><td>' + esc(C.CLASSES[i.classe_cbs || 'pendente']) + '</td><td>' + esc({integral: 'Integral', parcial: 'Parcial ' + F.n(i.credito_cbs_pct, 0) + '%', inexistente: 'Sem crédito', pendente: 'A validar'}[i.credito_cbs || 'pendente']) + '</td>' +
        '<td>' + (cA.preco ? dataBr(cA.preco.vigencia) + ' · ' + esc(fonte(cA.preco.fonte)) : '<span class="chip err">sem preço</span>') + '</td>' +
        td(cA.bruto, 4) + td(cA.creditos, 4) + td(cA.liquido, 4, {cls: 'forte'}) + td(cC.liquido, 4, {cls: 'forte'}) + td(cA.liquido == null || cC.liquido == null ? null : cC.liquido - cA.liquido, 4, {sinal: true}) +
        td((usos[i.id] || []).length, 0) + '<td>' + situacao(s, motivos) + '</td></tr>' +
        (aberto ? '<tr class="ficha-lin"><td colspan="16">' + fichaInsumo(E, i, X, usos[i.id] || []) + '</td></tr>' : '');
    }).join('');
    return '<h2 class="sec">Insumos e matérias-primas</h2>' +
      '<p class="sub">Cadastro central: o preço vigente de cada insumo alimenta todas as receitas que o usam. Valores em R$ por unidade de consumo. O imposto destacado na compra só vira crédito quando informado como apropriável.</p>' +
      '<div class="ferr"><input id="buscaIns" type="search" placeholder="Buscar insumo, código ou fornecedor" value="' + esc(UI.buscaIns) + '" aria-label="Buscar insumo">' +
      '<span class="hint">' + lista.length + ' insumos · ' + semPreco + ' sem preço vigente em ' + esc(F.comp(UI.comp)) + '</span>' + btn('novo-insumo', 'Novo insumo') + '</div>' +
      '<div class="tw' + (UI.insAberto ? '' : ' alta') + '" data-rola="ins"><table class="grade sel"><thead><tr><th class="fix1">Insumo</th><th>Código</th><th>Fornecedor</th><th>Categoria</th><th>Un.</th><th>PIS/COFINS na compra</th><th>Classe CBS</th><th>Crédito CBS</th><th>Preço vigente</th><th class="n">Bruto atual</th><th class="n">Créditos atuais</th><th class="n">Líquido atual</th><th class="n">Líquido no cenário</th><th class="n">Diferença</th><th class="n">Produtos</th><th>Situação</th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="16">Nenhum insumo.</td></tr>') + '</tbody></table></div>';
  }
  var TRIBS_COMPRA = ['icms', 'pis', 'cofins', 'ipi', 'st', 'cbs', 'ibs'];
  var FONTES = {manual: 'Lançamento manual', nfe: 'Nota fiscal', orcamento: 'Orçamento', tabela: 'Tabela do fornecedor', pdf: 'PDF', migracao: 'Simulador anterior'};
  function fonte(f) { return FONTES[f] || f || ''; }
  function novoRascunho(i) {
    var t = {};
    TRIBS_COMPRA.forEach(function (k) { t[k] = {base: null, aliq: null, valor: null, incluido: ['icms', 'pis', 'cofins'].indexOf(k) >= 0, credito: null}; });
    return {id: uid('pr-'), vigencia: HOJE, data: HOJE, fonte: 'manual', documento: {numero: '', chave: '', emitente: ''}, quantidade: 1,
      un_compra: i.un, conteudo: 1, un_conteudo: i.un, valor: null, desconto: 0, frete: 0, seguro: 0, outras: 0, rateio: '',
      tributos: t, preco_futuro: {valor: null, fonte: ''}, obs: ''};
  }
  function fichaInsumo(E, i, X, usos) {
    var ki = function (c) { return kk('insumo', i.id, c); };
    var cab = '<div class="kv">' + kv('Nome', inp(ki('nome'), i.nome, {rot: 'Nome'}), 2) + kv('Código', inp(ki('codigo'), i.codigo, {rot: 'Código'})) +
      kv('Fornecedor', inp(ki('fornecedor'), i.fornecedor, {rot: 'Fornecedor'})) +
      kv('Categoria', sel(ki('categoria'), i.categoria || 'ingrediente', [['ingrediente', 'Ingrediente'], ['embalagem', 'Embalagem'], ['outro', 'Outro']], {rot: 'Categoria'})) +
      kv('Unidade de consumo', sel(ki('un'), i.un, C.UNIDADES.map(function (u) { return [u, u]; }), {rot: 'Unidade de consumo'})) +
      kv('Densidade (kg por litro)', inp(ki('densidade'), i.densidade, {t: 'num', rot: 'Densidade', ph: 'só se houver'})) +
      kv('PIS/COFINS na compra', sel(ki('pis_cofins'), i.pis_cofins || 'pendente', Object.keys(C.PIS_COFINS).map(function (k) { return [k, C.PIS_COFINS[k]]; }), {rot: 'PIS/COFINS na compra'})) +
      kv('Classe de CBS/IBS na compra', sel(ki('classe_cbs'), i.classe_cbs || 'pendente', Object.keys(C.CLASSES).map(function (k) { return [k, C.CLASSES[k]]; }), {rot: 'Classe CBS'})) +
      kv('Crédito de CBS apropriável', sel(ki('credito_cbs'), i.credito_cbs || 'pendente', [['pendente', 'A validar'], ['integral', 'Integral'], ['parcial', 'Parcial'], ['inexistente', 'Sem crédito']], {rot: 'Crédito CBS'}) +
        (i.credito_cbs === 'parcial' ? ' ' + inp(ki('credito_cbs_pct'), i.credito_cbs_pct, {t: 'num', rot: 'Percentual', w: '60px'}) + '%' : '')) +
      kv('Nomes nas receitas', inp(ki('apelidos'), (i.apelidos || []).join(', '), {t: 'lista', rot: 'Apelidos'}), 2) +
      kv('Usado em', esc(usos.map(function (pid) { return (E.produtos[pid] || {}).nome || pid; }).join(', ') || 'nenhuma receita'), 3) +
      kv('Observação', inp(ki('obs'), i.obs, {rot: 'Observação'}), 3) + '</div>';
    var vig = C.precoVigente(i, UI.comp);
    var hist = (i.precos || []).slice().sort(function (x, y) { return y.vigencia.localeCompare(x.vigencia); }).map(function (p) {
      var c = C.custoInsumo(E, Object.assign({}, i, {precos: [p]}), C.contexto(C.competencia(p.vigencia), null));
      var t = p.tributos || {};
      var tr = TRIBS_COMPRA.filter(function (k) { return t[k] && (t[k].valor || t[k].credito); }).map(function (k) {
        return C.NOMES[k] + ' ' + F.n(t[k].valor, 2) + (t[k].incluido === false ? ' (fora)' : '') + ' / créd. ' + (t[k].credito == null ? '?' : F.n(t[k].credito, 2));
      }).join('; ');
      return '<tr' + (vig && vig.id === p.id ? ' class="vig"' : '') + '><td>' + dataBr(p.vigencia) + (vig && vig.id === p.id ? ' <span class="chip ok">vigente</span>' : '') + '</td><td>' + esc(fonte(p.fonte)) +
        '</td><td>' + esc((p.documento && (p.documento.numero || p.documento.chave)) || '') + (p.documento && p.documento.na_apuracao ? ' <span class="chip">na apuração</span>' : '') + (p.tributos_pendentes ? ' <span class="chip aviso">tributos a informar</span>' : '') + '</td><td class="n">' + F.n(p.quantidade, 3) + ' × ' + F.n(p.conteudo, 3) + ' ' + esc(p.un_conteudo || '') + '</td>' +
        td(p.valor) + td(p.desconto) + td((p.frete || 0) + (p.seguro || 0) + (p.outras || 0)) + '<td class="hint">' + esc(tr) + '</td>' + td(c.bruto, 4) + td(c.creditos, 4) + td(c.liquido, 4) +
        td(p.preco_futuro && p.preco_futuro.valor) + '<td class="acoes">' + btn('editar-preco', 'Editar', {id: i.id, i: p.id}) + btn('remover-preco', '×', {id: i.id, i: p.id, cls: 'del', titulo: 'Remover do cadastro (fica no histórico de versões)'}) + '</td></tr>';
    }).join('');
    var r = UI.rascunho[i.id];
    var form = r ? formPreco(i, r, vig) : '<div class="row">' + btn('novo-preco', 'Lançar preço', {id: i.id, cls: 'pri'}) + '</div>';
    var h = UI.hist[i.id];
    return '<div class="ficha">' + cab + '<h3>Preços</h3><div class="tw"><table class="grade"><thead><tr><th>Vigência</th><th>Fonte</th><th>Documento</th><th class="n">Quantidade</th><th class="n">Valor</th><th class="n">Desconto</th><th class="n">Frete e outras</th><th>Tributos (R$) / crédito apropriável</th><th class="n">Bruto/un</th><th class="n">Créditos/un</th><th class="n">Líquido/un</th><th class="n">Preço informado p/ cenário</th><th></th></tr></thead><tbody>' +
      (hist || '<tr><td colspan="13">Sem preço: o custo dos produtos que usam este insumo fica pendente.</td></tr>') + '</tbody></table></div>' + form +
      '<div class="row">' + btn('historico-insumo', h ? 'Ocultar histórico de alterações' : 'Histórico de alterações', {id: i.id}) + (i.demo ? '' : btn('excluir-insumo', 'Excluir insumo', {id: i.id, cls: 'del'})) + '</div>' +
      (h ? '<ul class="pl">' + (h.carregando ? '<li>Carregando…</li>' : h.map(function (v) { return '<li>v' + v.versao + ' · ' + esc(new Date(v.criado_em).toLocaleString('pt-BR')) + ' · ' + esc(v.origem) + ' · ' + (v.dados ? ((v.dados.precos || []).length + ' preço(s)') : 'excluído') + '</li>'; }).join('')) + '</ul>' : '') + '</div>';
  }
  function formPreco(i, r, vig) {
    var kr = function (c) { return kk('rasc', i.id, c); };
    var antigo = vig && r.vigencia && r.vigencia < vig.vigencia && vig.id !== r.id;
    return '<div class="card form-preco"><b>' + ((i.precos || []).some(function (p) { return p.id === r.id; }) ? 'Editar preço' : 'Novo preço') + '</b>' +
      '<div class="kv">' + kv('Início da vigência', inp(kr('vigencia'), r.vigencia, {t: 'data', rot: 'Vigência'})) + kv('Data do preço ou documento', inp(kr('data'), r.data, {t: 'data', rot: 'Data'})) +
      kv('Fonte', sel(kr('fonte'), r.fonte, [['manual', 'Lançamento manual'], ['nfe', 'Nota fiscal'], ['orcamento', 'Orçamento'], ['tabela', 'Tabela do fornecedor'], ['pdf', 'PDF']], {rot: 'Fonte'})) +
      kv('Documento (número ou chave)', inp(kr('documento.numero'), r.documento && r.documento.numero, {rot: 'Documento'})) +
      kv('Quantidade comprada', inp(kr('quantidade'), r.quantidade, {t: 'num', rot: 'Quantidade'}) + ' ' + inp(kr('un_compra'), r.un_compra, {rot: 'Unidade de compra', w: '80px', ph: 'saco, caixa…'})) +
      kv('Conteúdo de cada unidade de compra', inp(kr('conteudo'), r.conteudo, {t: 'num', rot: 'Conteúdo'}) + ' ' + sel(kr('un_conteudo'), r.un_conteudo, C.UNIDADES.map(function (u) { return [u, u]; }), {rot: 'Unidade do conteúdo', w: '60px'})) +
      kv('Valor dos produtos (R$)', inp(kr('valor'), r.valor, {t: 'num', rot: 'Valor'})) + kv('Desconto (R$)', inp(kr('desconto'), r.desconto, {t: 'num', rot: 'Desconto'})) +
      kv('Frete (R$)', inp(kr('frete'), r.frete, {t: 'num', rot: 'Frete'})) + kv('Seguro e outras (R$)', inp(kr('outras'), r.outras, {t: 'num', rot: 'Outras'})) +
      kv('Critério de rateio do frete/outras', inp(kr('rateio'), r.rateio, {rot: 'Rateio', ph: 'ex.: pelo valor dos itens da nota'}), 2) +
      kv('Preço-base informado pelo fornecedor para o cenário (R$)', inp(kr('preco_futuro.valor'), r.preco_futuro && r.preco_futuro.valor, {t: 'num', rot: 'Preço futuro'}), 2) + '</div>' +
      '<table class="grade trib"><thead><tr><th>Tributo</th><th class="n">Base (R$)</th><th class="n">Alíquota (%)</th><th class="n">Valor (R$)</th><th>Incluído no valor</th><th class="n">Crédito apropriável (R$)</th></tr></thead><tbody>' +
      TRIBS_COMPRA.map(function (k) {
        var x = (r.tributos || {})[k] || {}, p = 'tributos.' + k + '.';
        return '<tr><td>' + C.NOMES[k] + '</td><td class="n">' + inp(kr(p + 'base'), x.base, {t: 'num', rot: 'Base ' + k, w: '90px'}) + '</td><td class="n">' + inp(kr(p + 'aliq'), x.aliq, {t: 'num', rot: 'Alíquota ' + k, w: '70px'}) +
          '</td><td class="n">' + inp(kr(p + 'valor'), x.valor, {t: 'num', rot: 'Valor ' + k, w: '90px'}) + '</td><td>' + chk(kr(p + 'incluido'), x.incluido, 'Incluído ' + k) + '</td><td class="n">' +
          inp(kr(p + 'credito'), x.credito, {t: 'num', rot: 'Crédito ' + k, w: '90px', ph: 'não informado'}) + ' ' + btn('credito-destacado', 'usar o destacado', {id: i.id, i: k, titulo: 'Confirmo que o valor destacado é crédito apropriável'}) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      (antigo ? '<p class="aviso">Este preço começa antes do preço vigente (' + dataBr(vig.vigencia) + '): entra no histórico sem substituir o atual.</p>' : '') +
      '<div class="row">' + btn('salvar-preco', 'Salvar preço', {id: i.id, cls: 'pri'}) + btn('cancelar-preco', 'Cancelar', {id: i.id}) +
      '<span class="hint">Crédito em branco = não informado (conta zero e deixa o custo provisório se houver imposto destacado). Lançar preço não registra compra na Apuração mensal.</span></div></div>';
  }

  // ---------- Custos, tributos e margens ----------
  function viewCustos(E, cart, X) {
    var lado = UI.lado === 'atual' ? 'atual' : 'cenario', ctx = lado === 'atual' ? X.atual : X.cenario, esc_ = UI.escala;
    var tribs = [];
    cart.analises.forEach(function (a) { a[lado].tributos.forEach(function (t) { var k = t.tributo + '|' + t.efeito + '|' + t.nome; if (tribs.indexOf(k) < 0) tribs.push(k); }); });
    var desp = [];
    cart.analises.forEach(function (a) { (a[lado].despesas || []).forEach(function (d) { if (desp.indexOf(d.nome) < 0) desp.push(d.nome); }); });
    function fator(a) { return esc_ === 'unidade' ? 1 : esc_ === 'lote' ? (a.custoA.rend && a.custoA.rend.comercial) : C.num(a.produto.volume); }
    var tot = null;
    var linhas = cart.analises.slice().sort(ordemNome).map(function (a) {
      var r = a[lado], f = fator(a), x = function (v) { return mul(v, f); }, aberto = UI.custosAberto === a.produto.id;
      var vals = [x(r.B), x(r.T), x(r.D)].concat(tribs.map(function (k) {
        var t = r.tributos.filter(function (t) { return t.tributo + '|' + t.efeito + '|' + t.nome === k; })[0];
        return t ? x(t.valor) : 0;
      })).concat([x(r.RL), x(r.insumos), x(r.embalagens), x(soma([r.producaoVar, r.producaoFixa])), x(r.cpv), x(r.lb)]);
      var dv = desp.map(function (n) { var d = (r.despesas || []).filter(function (d) { return d.nome === n; })[0]; return d ? x(d.valor) : 0; });
      var fim = [x(r.mc)];
      if (esc_ === 'mes') {
        var todasNum = vals.concat(dv, fim).every(function (v) { return v != null; });
        if (todasNum) {
          tot = tot || {v: vals.map(function () { return 0; }), d: dv.map(function () { return 0; }), f: [0], rl: 0, lb: 0, mc: 0, n: 0};
          vals.forEach(function (v, i) { tot.v[i] += v; }); dv.forEach(function (v, i) { tot.d[i] += v; }); tot.f[0] += fim[0];
          tot.rl += x(r.RL); tot.lb += x(r.lb); tot.mc += x(r.mc); tot.n++;
        }
      }
      var nVals = vals.length;
      return '<tr class="lin' + (aberto ? ' aberta' : '') + '" data-acao="abrir-custos" data-id="' + esc(a.produto.id) + '" tabindex="0"><td class="fix1"><span class="seta">' + (aberto ? '▾' : '▸') + '</span> ' + esc(a.produto.nome) + chipsProduto(a.produto) + '</td>' +
        vals.slice(0, nVals - 1).map(function (v) { return td(v, esc_ === 'unidade' ? 4 : 2); }).join('') + td(vals[nVals - 1], esc_ === 'unidade' ? 4 : 2, {sinal: true, cls: 'forte'}) +
        '<td class="n">' + (r.mb == null ? '—' : F.pct(r.mb, 1) + (r.parcial ? '¹' : '')) + '</td>' + dv.map(function (v) { return td(v, esc_ === 'unidade' ? 4 : 2); }).join('') +
        td(fim[0], esc_ === 'unidade' ? 4 : 2, {sinal: true, cls: 'forte'}) + tdPct(r.mcPct) + '<td>' + situacao(a.situacao, a.pendencias.concat(a.provisorio)) + '</td></tr>' +
        (aberto ? '<tr class="ficha-lin"><td colspan="' + (tribs.length + desp.length + 14) + '">' + demonstrativo(a, X) + '</td></tr>' : '');
    }).join('');
    var nomeTrib = function (k) { var p = k.split('|'); return p[2] + ' <span class="hint">(' + ({dentro: 'por dentro', fora: 'por fora', informativo: 'informado', desativado: 'desativado'}[p[1]]) + ')</span>'; };
    var totLinha = esc_ === 'mes' && tot ? '<tr class="tot"><td class="fix1">Consolidado (' + tot.n + ' produtos, ponderado pelo volume)</td>' + tot.v.map(function (v) { return td(v, 2); }).join('') +
      '<td class="n">' + (Math.abs(tot.rl) < 1e-9 ? '—' : F.pct(tot.lb / tot.rl, 1)) + '</td>' + tot.d.map(function (v) { return td(v, 2); }).join('') + td(tot.mc, 2) + '<td class="n">' + (Math.abs(tot.rl) < 1e-9 ? '—' : F.pct(tot.mc / tot.rl, 1)) + '</td><td></td></tr>' : '';
    var fora = cart[lado].excluidos;
    return '<h2 class="sec">Custos, tributos e margens</h2>' +
      '<p class="sub">Demonstrativo por produto com os mesmos insumos, receitas e regras das outras abas. Tributos por fora são cobrados do cliente e não entram na receita. IRPJ e CSLL não estão incluídos (não incidem sobre cada venda nem compõem a MB).</p>' +
      '<div class="ferr">' + uiSel('lado', lado, [['atual', X.atual.rotulo], ['cenario', X.cenario.rotulo]], 'Regime') +
      uiSel('escala', esc_, [['unidade', 'Por unidade comercial'], ['lote', 'Por lote'], ['mes', 'Por mês (volume)']], 'Escala') +
      '<span class="hint">Competência ' + esc(F.comp(ctx.competencia)) + (lado === 'cenario' ? ' · hipóteses: ' + esc(cart.hipoteses.join('; ')) : '') + '</span></div>' +
      '<div class="tw' + (UI.custosAberto ? '' : ' alta') + '" data-rola="custos"><table class="grade sel"><thead><tr><th class="fix1">Produto</th><th class="n">Preço-base</th><th class="n">Total ao cliente</th><th class="n">Descontos</th>' +
      tribs.map(function (k) { return '<th class="n">' + nomeTrib(k) + '</th>'; }).join('') +
      '<th class="n">Receita líquida</th><th class="n">Matérias-primas líquidas</th><th class="n">Embalagens</th><th class="n">Demais custos de produção</th><th class="n">CPV</th><th class="n">Lucro bruto</th><th class="n">MB % <span class="hint">(÷ receita líquida)</span></th>' +
      desp.map(function (n) { return '<th class="n">' + esc(n) + '</th>'; }).join('') +
      '<th class="n">Margem de contribuição</th><th class="n">MC % <span class="hint">(÷ receita líquida)</span></th><th>Situação</th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="20">Nenhum produto.</td></tr>') + totLinha + '</tbody></table></div>' +
      '<p class="hint">¹ Margem sobre insumos — parcial: sem custos de produção cadastrados (ative os módulos em Parâmetros). Margem de contribuição = lucro bruto + custos fixos rateados no CPV − despesas variáveis de venda. ' +
      (esc_ === 'mes' ? 'O consolidado soma os valores mensais; as margens vêm dos totais, não da média dos percentuais.' + (fora.length ? ' Fora do consolidado por pendência ou falta de volume: ' + esc(fora.join(', ')) + '.' : '') : 'O consolidado aparece na escala por mês.') + '</p>';
  }
  function demonstrativo(a, X) {
    function col(r) {
      return [['Preço-base', r.B], ['(−) Descontos', r.D]].concat(r.tributos.filter(function (t) { return t.efeito === 'dentro'; }).map(function (t) { return ['(−) ' + t.nome + ' (por dentro)', t.valor, 't']; }))
        .concat([['= Receita líquida', r.RL, 's'], ['(−) Matérias-primas líquidas de créditos', r.insumos], ['(−) Embalagens', r.embalagens], ['(−) Custos de produção variáveis', r.producaoVar], ['(−) Custos fixos rateados', r.producaoFixa],
          ['= CPV', r.cpv, 's'], ['= Lucro bruto', r.lb, 's'], ['MB = lucro bruto ÷ receita líquida', r.mb, 'p']])
        .concat((r.despesas || []).map(function (d) { return ['(−) ' + d.nome + (d.natureza === 'variavel' ? '' : ' (fixa)'), d.valor]; }))
        .concat([['= Margem de contribuição (lucro bruto + fixos no CPV − despesas variáveis)', r.mc, 's'], ['MC = margem de contribuição ÷ receita líquida', r.mcPct, 'p'], ['Resultado após despesas', r.resultado, 's']])
        .concat(r.tributos.filter(function (t) { return t.efeito !== 'dentro'; }).map(function (t) { return [t.nome + ' — ' + ({fora: 'por fora, cobrado do cliente', informativo: 'só informado', desativado: 'desativado (hipótese)'}[t.efeito]), t.valor, 'ti']; }))
        .concat([['Saldo estimado de CBS (débito − crédito dos insumos)', r.cbs.saldo, 'i'], ['Total cobrado do cliente', r.T, 'i']]);
    }
    var ca = col(a.atual), cc = col(a.cenario);
    var rotulos = [];
    ca.concat(cc).forEach(function (x) { if (rotulos.indexOf(x[0]) < 0) rotulos.push(x[0]); });
    function achar(c, r) { return c.filter(function (x) { return x[0] === r; })[0]; }
    return '<div class="tw"><table class="grade res"><thead><tr><th class="fix1">R$ por unidade comercial</th><th class="n">' + esc(X.atual.rotulo) + '</th><th class="n">' + esc(X.cenario.rotulo) + '</th><th class="n">Diferença</th></tr></thead><tbody>' +
      rotulos.map(function (r) {
        var x = achar(ca, r), y = achar(cc, r), tipo = (x || y)[2], va = x ? x[1] : null, vc = y ? y[1] : null;
        var cel = function (v, existe) {
          if (!existe && (tipo === 't' || tipo === 'ti')) return '<td class="n hint">não incide</td>';
          return tipo === 'p' ? '<td class="n">' + (v == null ? 'indefinida' : F.pct(v, 2)) + '</td>' : td(v, 4);
        };
        var dif = va == null || vc == null ? null : vc - va;
        return '<tr' + (tipo === 's' ? ' class="sub"' : tipo === 'i' || tipo === 'ti' ? ' class="info"' : '') + '><td class="fix1">' + esc(r) + '</td>' + cel(va, !!x) + cel(vc, !!y) + (tipo === 'p' ? '<td class="n">' + (dif == null ? '—' : F.n(dif * 100, 2) + ' p.p.') + '</td>' : td(dif, 4, {sinal: true})) + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  // ---------- Comparação PIS/COFINS × CBS ----------
  var CBS_COMPARACAO = 10.5;
  function aliquotaComparacao() {
    var v = C.num((por('parametros', 'comparacao') || {}).cbs);
    return v == null ? CBS_COMPARACAO : v;
  }
  function usosInsumos(E) {
    var usos = {};
    Object.keys(E.receitas).forEach(function (rid) {
      var r = E.receitas[rid];
      (r.itens || []).concat((r.adicionais || []).filter(function (x) { return x.incluir; })).forEach(function (i) {
        if (i.insumo) { usos[i.insumo] = usos[i.insumo] || []; if (usos[i.insumo].indexOf(r.produto) < 0) usos[i.insumo].push(r.produto); }
      });
    });
    return usos;
  }
  /* Valor parcial (falta custo de algum insumo): em itálico, com a lista do que falta no título. */
  function tdMp(v, mp, d, o) {
    if (mp && !mp.completo && v != null && isFinite(v)) {
      return '<td class="n parc" title="' + esc('Parcial: sem custo de ' + mp.semCusto.join(', ')) + '">' + F.n(v, d == null ? 4 : d) + '²</td>';
    }
    return td(v, d == null ? 4 : d, o);
  }
  function viewComp(E, cart, X, cbs) {
    var kp = function (c) { return kk('parametros', 'comparacao', c); };
    var kg = function (c) { return kk('parametros', 'pis-cofins-pagos', c); };
    var analises = cart.analises.slice().sort(ordemNome);
    var ibsR = C.regras(E, 'ibs', X.cenario, null)[0];
    var usos = usosInsumos(E);

    // Insumos: classificação de PIS/COFINS na compra
    var insumos = Object.keys(E.insumos).map(function (k) { return E.insumos[k]; })
      .filter(function (i) { return !i.demo || usos[i.id]; })
      .sort(function (a, b) { return a.nome.localeCompare(b.nome, 'pt-BR'); });
    var cont = {tributado: 0, sem_credito: 0, pendente: 0};
    insumos.forEach(function (i) { var t = i.pis_cofins || 'pendente'; cont[t === 'tributado' ? 'tributado' : t === 'pendente' ? 'pendente' : 'sem_credito']++; });

    // Totais mensais do modelo (só produtos com preço, volume e custo completos)
    var mod = {n: 0, pc: 0, cbs: 0}, completos = 0;
    analises.forEach(function (a) {
      if (a.mpA.completo && a.mpC.completo && a.mpA.liquido != null && a.mpC.liquido != null) completos++;
      var vol = C.num(a.produto.volume);
      if (vol > 0 && a.pc.saldo != null && a.cbsIbs.saldo != null) { mod.n++; mod.pc += vol * a.pc.saldo; mod.cbs += vol * a.cbsIbs.saldo; }
    });
    var meses = (pagos().meses || []);
    var mInf = meses.filter(function (m) { return C.num(m.pis) != null || C.num(m.cofins) != null; });
    var totPago = mInf.reduce(function (s, m) { return s + (C.num(m.pis) || 0) + (C.num(m.cofins) || 0); }, 0);
    var recInf = mInf.filter(function (m) { return C.num(m.receita) > 0; });
    var media = mInf.length ? totPago / mInf.length : null;
    var efetiva = recInf.length ? recInf.reduce(function (s, m) { return s + (C.num(m.pis) || 0) + (C.num(m.cofins) || 0); }, 0) /
      recInf.reduce(function (s, m) { return s + m.receita; }, 0) : null;

    var aviso = cbs.aplicada ? '' : '<div class="aviso err" role="alert"><b>O cenário escolhido não tem CBS exigível.</b> ' +
      (cbs.regra && cbs.regra.desligada ? 'A CBS está desligada neste cenário (Parâmetros).' : 'Escolha um cenário a partir de 2027 no seletor acima; em 2026 a CBS é só de teste.') + '</div>';
    var h = '<h2 class="sec">Comparação PIS/COFINS × CBS</h2>' +
      '<p class="sub">Mesma composição de custo das receitas nos dois regimes. Hoje, só os insumos tributados geram crédito de PIS/COFINS; isentos, com alíquota zero ou suspensos entram pelo valor cheio. Na reforma, a CBS usa a alíquota abaixo, com as reduções por classe do produto e do insumo e a hipótese de preço dos fornecedores do cenário. Valores em R$ por unidade comercial.</p>' + aviso +
      '<div class="ferr"><label>Alíquota de CBS (%) ' + inp(kp('cbs'), aliquotaComparacao(), {t: 'num', rot: 'Alíquota de CBS da comparação', w: '70px'}) + '</label>' +
      '<span class="hint">Regra de base: ' + esc(cbs.base ? cbs.base.nome + ' (' + F.aliq(cbs.base.aliquota) + ')' : cbs.regra ? cbs.regra.nome : 'nenhuma') +
      ' · IBS no cenário: ' + esc(ibsR ? F.aliq(ibsR.aliquota) + (ibsR.desligada ? ' (desligado)' : '') : 'não incide') +
      ' · reduções da CBS: 60%, 30% e zero conforme a classe · referência da comparação: ' + F.aliq(CBS_COMPARACAO) + '</span></div>' +
      '<div class="kpis">' +
      kpi('Insumos por PIS/COFINS na compra', cont.tributado + ' com crédito · ' + cont.sem_credito + ' sem', cont.pendente + ' a classificar (crédito considerado zero, custo provisório)') +
      kpi('Produtos com custo completo', completos + ' de ' + analises.length, 'Os demais mostram totais parciais (²): falta preço de algum insumo') +
      kpi('PIS/COFINS pago pela Caseirinho', media == null ? '—' : F.brl(media, 0) + '/mês', mInf.length ? 'Média de ' + mInf.length + ' mês(es) informados' + (efetiva == null ? '' : ' · ' + F.pct(efetiva, 2) + ' da receita') : 'Informe os valores pagos no fim desta aba') +
      kpi('Modelo: PIS/COFINS → CBS+IBS', mod.n ? F.brl(mod.pc, 0) + ' → ' + F.brl(mod.cbs, 0) : '—', mod.n ? 'Saldo mensal de ' + mod.n + ' produto(s) com preço e volume' : 'Exige preço de venda e volume mensal dos produtos') + '</div>';

    // 1. Preço de custo: matéria-prima
    var l1 = analises.map(function (a) {
      var A = a.mpA, Cc = a.mpC, p = a.produto;
      var dif = A.liquido == null || Cc.liquido == null ? null : Cc.liquido - A.liquido;
      var difPct = dif == null || !A.liquido ? null : dif / A.liquido;
      var massa = A.massa.total ? A.massa.comCusto / A.massa.total : null;
      var parcial = !A.completo || !Cc.completo;
      return '<tr><td class="fix1"><b>' + esc(p.nome) + '</b>' + chipsProduto(p) + '<div class="hint">' + esc(unidadeTxt(p)) + '</div></td>' +
        tdMp(A.bruto, A) + tdMp(A.grupos.tributado, A) + tdMp(A.grupos.sem_credito, A) + tdMp(A.grupos.pendente, A) +
        tdMp(A.credPc, A) + tdMp(A.credIcms, A) + tdMp(A.liquido, A, 4, {cls: 'forte'}) +
        tdMp(Cc.bruto, Cc) + tdMp(Cc.credCbs, Cc) + tdMp(Cc.credIbs, Cc) + tdMp(Cc.credIcms, Cc) + tdMp(Cc.liquido, Cc, 4, {cls: 'forte'}) +
        (parcial ? '<td class="n hint">—</td><td class="n hint">—</td>' : td(dif, 4, {sinal: true}) + '<td class="n">' + (difPct == null ? '—' : (difPct > 0 ? '+' : '') + F.pct(difPct, 1)) + '</td>') +
        '<td class="n">' + (massa == null ? '—' : F.pct(massa, 0)) + '</td>' +
        '<td>' + situacao(a.situacao, a.pendencias.concat(a.provisorio)) + '</td></tr>';
    }).join('');
    h += '<h3>Preço de custo: matéria-prima por unidade</h3>' +
      '<p class="hint">Com crédito integral, a CBS paga na compra volta como crédito: o custo líquido na reforma muda pela hipótese de preço dos fornecedores (' +
      esc(cart.hipoteses.filter(function (x) { return x.indexOf('fornecedores') >= 0; }).join('; ') || 'ver Parâmetros') +
      ') e pelos insumos sem crédito ou com crédito parcial, não pela alíquota. A alíquota pesa no débito sobre a venda (tabela seguinte).</p>' +
      '<div class="tw" data-rola="comp1"><table class="grade comp"><thead>' +
      '<tr class="grupos"><th class="fix1"></th><th colspan="7" class="g1">Hoje: ' + esc(X.atual.rotulo) + ' · PIS/COFINS</th><th colspan="5" class="g1">Reforma: ' + esc(X.cenario.rotulo) + ' · CBS ' + F.aliq(cbs.aliquota) + '</th><th colspan="2">Diferença</th><th colspan="2"></th></tr>' +
      '<tr><th class="fix1">Produto</th><th class="n">Matéria-prima bruta</th><th class="n">Insumos com crédito PIS/COFINS</th><th class="n">Insumos sem crédito (isentos, zero)</th><th class="n">Insumos a classificar</th><th class="n">(−) Crédito PIS/COFINS</th><th class="n">(−) Crédito ICMS</th><th class="n">= Custo líquido hoje</th>' +
      '<th class="n">Matéria-prima bruta</th><th class="n">(−) Crédito CBS</th><th class="n">(−) Crédito IBS</th><th class="n">(−) Crédito ICMS</th><th class="n">= Custo líquido na reforma</th>' +
      '<th class="n">R$</th><th class="n">%</th><th class="n">Massa com custo</th><th>Situação</th></tr></thead><tbody>' +
      (l1 || '<tr><td colspan="17">Nenhum produto.</td></tr>') + '</tbody></table></div>';

    // 2. Carga federal por unidade: PIS/COFINS hoje × CBS+IBS
    var tot2 = {n: 0, dif: 0};
    var l2 = analises.map(function (a) {
      var A = a.atual, Cn = a.cenario, vol = C.num(a.produto.volume);
      var dif = a.pc.saldo == null || a.cbsIbs.saldo == null ? null : a.cbsIbs.saldo - a.pc.saldo;
      var mes = dif == null || !(vol > 0) ? null : dif * vol;
      if (mes != null) { tot2.n++; tot2.dif += mes; }
      return '<tr><td class="fix1"><b>' + esc(a.produto.nome) + '</b>' + chipsProduto(a.produto) + '<div class="hint">' + esc(C.CLASSES[a.produto.classe_cbs || 'pendente']) + '</div></td>' +
        td(A.B, 4) + td(a.pc.debito, 4) + td(a.pc.credito, 4) + td(a.pc.saldo, 4, {cls: 'forte'}) + tdPct(A.B ? div0(a.pc.saldo, A.B) : null, 2) +
        td(Cn.B, 4) + td(a.cbsIbs.debito, 4) + td(a.cbsIbs.credito, 4) + td(a.cbsIbs.saldo, 4, {cls: 'forte'}) + tdPct(Cn.B ? div0(a.cbsIbs.saldo, Cn.B) : null, 2) +
        td(dif, 4, {sinal: true}) + td(vol, 0) + td(mes, 2, {sinal: true}) +
        '<td>' + situacao(a.situacao, a.pendencias.concat(a.provisorio)) + '</td></tr>';
    }).join('');
    h += '<h3>Carga federal por unidade: PIS/COFINS hoje × CBS e IBS na reforma</h3>' +
      '<p class="hint">Débito sobre o preço de venda sem ICMS menos os créditos dos insumos. Exige preço de venda (Produtos e receitas). No cenário, o preço segue o modo escolhido em cada produto (padrão: mesmo total cobrado do cliente).</p>' +
      '<div class="tw" data-rola="comp2"><table class="grade comp"><thead>' +
      '<tr class="grupos"><th class="fix1"></th><th colspan="5" class="g1">Hoje · PIS/COFINS</th><th colspan="5" class="g1">Reforma · CBS ' + F.aliq(cbs.aliquota) + ' + IBS</th><th colspan="3">Diferença</th><th></th></tr>' +
      '<tr><th class="fix1">Produto</th><th class="n">Preço-base</th><th class="n">Débito</th><th class="n">(−) Crédito</th><th class="n">= Líquido</th><th class="n">% do preço</th>' +
      '<th class="n">Preço-base</th><th class="n">Débito</th><th class="n">(−) Crédito</th><th class="n">= Líquido</th><th class="n">% do preço</th>' +
      '<th class="n">Por unidade</th><th class="n">Volume/mês</th><th class="n">No mês</th><th>Situação</th></tr></thead><tbody>' + l2 +
      (tot2.n ? '<tr class="tot"><td class="fix1">Total mensal (' + tot2.n + ' produtos)</td><td colspan="12"></td>' + td(tot2.dif, 2, {sinal: true}) + '<td></td></tr>' : '') +
      '</tbody></table></div>';

    // 3. Insumos: classificação na compra
    var l3 = insumos.map(function (i) {
      var cA = C.custoInsumo(E, i, X.atual), cC = C.custoInsumo(E, i, X.cenario), ki = function (c) { return kk('insumo', i.id, c); };
      var doc = cA.preco && cA.preco.documento;
      var credPc = cA.preco ? (cA.cred.pis || 0) + (cA.cred.cofins || 0) : null;
      var credCbs = cC.preco ? soma([cC.cred.cbs, cC.cred.ibs]) : null;
      var pend = (i.pis_cofins || 'pendente') === 'pendente';
      return '<tr' + (pend ? ' class="pend"' : '') + '><td class="fix1"><b>' + esc(i.nome) + '</b>' + (i.demo ? ' <span class="chip demo">exemplo</span>' : '') + '</td>' +
        '<td>' + esc((doc && doc.ncm) || '') + '</td>' +
        '<td>' + (cA.preco ? dataBr(cA.preco.vigencia) + ' · ' + esc(fonte(cA.preco.fonte)) : '<span class="chip err">sem preço</span>') + '</td>' + td(cA.bruto, 4) +
        '<td>' + sel(ki('pis_cofins'), i.pis_cofins || 'pendente', Object.keys(C.PIS_COFINS).map(function (k) { return [k, C.PIS_COFINS[k]]; }), {rot: 'PIS/COFINS na compra de ' + i.nome}) + '</td>' +
        td(credPc, 4) + (cA.pisCofins && cA.pisCofins.fonte === 'documento' ? '<td class="hint">do documento</td>' : '<td></td>') +
        '<td>' + sel(ki('classe_cbs'), i.classe_cbs || 'pendente', Object.keys(C.CLASSES).map(function (k) { return [k, C.CLASSES[k]]; }), {rot: 'Classe CBS de ' + i.nome}) + '</td>' +
        '<td>' + sel(ki('credito_cbs'), i.credito_cbs || 'pendente', [['pendente', 'A validar'], ['integral', 'Integral'], ['parcial', 'Parcial'], ['inexistente', 'Sem crédito']], {rot: 'Crédito CBS de ' + i.nome}) + '</td>' +
        td(credCbs, 4) + td(cA.liquido, 4, {cls: 'forte'}) + td(cC.liquido, 4, {cls: 'forte'}) + td((usos[i.id] || []).length, 0) + '</tr>';
    }).join('');
    h += '<h3>Insumos: PIS/COFINS e CBS na compra</h3>' +
      '<p class="hint">Classifique cada insumo (vale para todas as abas). Tributado: crédito de 1,65% + 7,6% sobre o custo de aquisição sem o ICMS destacado (Lei 14.592/2023), salvo quando o crédito foi informado no documento. Isento, alíquota zero, suspenso ou sem direito: sem crédito (Leis 10.637/2002 e 10.833/2003, art. 3º, § 2º, II). Linhas em destaque ainda estão a classificar. Confirme com a contabilidade: o NCM ajuda, mas o enquadramento depende do produto e do fornecedor.</p>' +
      '<div class="tw" data-rola="comp3"><table class="grade comp"><thead><tr><th class="fix1">Insumo</th><th>NCM (nota vigente)</th><th>Preço vigente</th><th class="n">Bruto hoje</th><th>PIS/COFINS na compra</th><th class="n">Crédito PIS/COFINS</th><th></th><th>Classe CBS/IBS</th><th>Crédito de CBS</th><th class="n">Crédito CBS+IBS (reforma)</th><th class="n">Líquido hoje</th><th class="n">Líquido na reforma</th><th class="n">Produtos</th></tr></thead><tbody>' +
      (l3 || '<tr><td colspan="13">Nenhum insumo.</td></tr>') + '</tbody></table></div>';

    // 4. PIS/COFINS pagos pela Caseirinho
    var l4 = meses.map(function (m, n) {
      var tot = (C.num(m.pis) || 0) + (C.num(m.cofins) || 0), temValor = C.num(m.pis) != null || C.num(m.cofins) != null;
      return '<tr><td>' + inp(kg('meses.' + n + '.mes'), m.mes, {t: 'comp', rot: 'Competência'}) + '</td>' +
        '<td class="n">' + inp(kg('meses.' + n + '.receita'), m.receita, {t: 'num', rot: 'Receita bruta', w: '110px', ph: 'opcional'}) + '</td>' +
        '<td class="n">' + inp(kg('meses.' + n + '.pis'), m.pis, {t: 'num', rot: 'PIS pago', w: '100px'}) + '</td>' +
        '<td class="n">' + inp(kg('meses.' + n + '.cofins'), m.cofins, {t: 'num', rot: 'COFINS paga', w: '100px'}) + '</td>' +
        td(temValor ? tot : null) + tdPct(C.num(m.receita) > 0 && temValor ? tot / m.receita : null, 2) +
        '<td>' + inp(kg('meses.' + n + '.fonte'), m.fonte, {rot: 'Fonte', w: '220px', ph: 'EFD-Contribuições, DARF…'}) + '</td>' +
        '<td class="acoes">' + btn('remover-mes-pc', '×', {i: n, cls: 'del', titulo: 'Remover este mês'}) + '</td></tr>';
    }).join('');
    h += '<div class="card"><h3>PIS/COFINS pagos pela Caseirinho</h3>' +
      '<p class="hint">Valores efetivamente apurados e recolhidos por competência (EFD-Contribuições ou DARF), já líquidos dos créditos. Servem para conferir o modelo: a estimativa por produto só cobre o que tem preço de venda e volume, sem outras receitas e créditos da empresa.</p>' +
      '<div class="tw"><table class="grade"><thead><tr><th>Competência</th><th class="n">Receita bruta (R$)</th><th class="n">PIS pago (R$)</th><th class="n">COFINS paga (R$)</th><th class="n">Total</th><th class="n">% da receita</th><th>Fonte</th><th></th></tr></thead><tbody>' +
      (l4 || '<tr><td colspan="8">Nenhum mês informado.</td></tr>') + '</tbody></table></div>' +
      '<div class="row">' + btn('novo-mes-pc', 'Adicionar mês') + '</div>' +
      '<table class="grade res"><tbody>' +
      '<tr><td>PIS/COFINS pago, média mensal</td>' + td(media, 2) + '</tr>' +
      '<tr><td>Carga efetiva paga (÷ receita bruta informada)</td>' + tdPct(efetiva, 2) + '</tr>' +
      '<tr><td>Modelo: PIS/COFINS líquido dos produtos com preço e volume (' + mod.n + ')</td>' + td(mod.n ? mod.pc : null, 2) + '</tr>' +
      '<tr><td>Modelo: CBS + IBS líquidos no cenário, mesmos produtos</td>' + td(mod.n ? mod.cbs : null, 2) + '</tr>' +
      '<tr class="sub"><td>Diferença: pago − modelo (PIS/COFINS)</td>' + td(media == null || !mod.n ? null : media - mod.pc, 2, {sinal: true}) + '</tr>' +
      '</tbody></table></div>' +
      '<p class="hint">² Total parcial: falta custo de algum insumo (passe o mouse para ver quais). Crédito de ICMS: só o informado como apropriável no documento. A comparação não grava nada na Apuração mensal; a alíquota e as classificações ficam salvas nos cadastros, com histórico.</p>';
    return h;
  }
  function div0(a, b) { return a == null || b == null || !b ? null : a / b; }
  function pagos() { return por('parametros', 'pis-cofins-pagos') || {meses: []}; }

  // ---------- Parâmetros ----------
  function viewPar(E, X) {
    var cen = E.cenarios[UI.cenario], cid = cen ? cen.id : null;
    var kc = function (c) { return kk('cenario', cid, c); };
    var prods = E.produtoLista.slice().sort(function (a, b) { return a.nome.localeCompare(b.nome, 'pt-BR'); });
    var cens = Object.keys(E.cenarios).map(function (k) { return [k, E.cenarios[k].nome]; });
    var regras = todos('regra').map(function (e) { return e.dados.id ? e.dados : Object.assign({id: e.id}, e.dados); })
      .sort(function (a, b) { return (a.tributo + a.inicio).localeCompare(b.tributo + b.inicio); });
    var mods = todos('modulo').map(function (e) { return Object.assign({id: e.id}, e.dados); });
    var cenTab = cen ? '<div class="kv">' + kv('Nome', inp(kc('nome'), cen.nome, {rot: 'Nome do cenário'}), 2) + kv('Competência do cenário', inp(kc('competencia'), cen.competencia, {t: 'comp', rot: 'Competência do cenário'})) +
      kv('Preço dos fornecedores', sel(kc('fornecedor.modo'), (cen.fornecedor || {}).modo || 'mantido', [['mantido', 'Preço-base mantido (CBS/IBS por fora)'], ['total_mantido', 'Total pago mantido (CBS/IBS dentro)'], ['informado', 'Preço informado pelo fornecedor'], ['ajustado', 'Ajustado por repasse do PIS/COFINS']], {rot: 'Hipótese dos fornecedores'}) +
        ((cen.fornecedor || {}).modo === 'ajustado' ? ' ' + inp(kc('fornecedor.repasse'), (cen.fornecedor || {}).repasse, {t: 'num', rot: 'Repasse', w: '60px'}) + '% do PIS/COFINS embutido' : ''), 2) +
      kv('Descrição', inp(kc('descricao'), cen.descricao, {rot: 'Descrição'}), 3) + '</div>' +
      '<p class="hint">Regras e módulos vigentes em ' + esc(F.comp(cen.competencia)) + ' (desmarque para simular sem eles; a escrituração não muda):</p><div class="chips">' +
      regras.filter(function (r) { return r.ativo !== false && (!r.inicio || r.inicio <= cen.competencia) && (!r.fim || cen.competencia <= r.fim) && (!r.cenario || r.cenario === cid); }).map(function (r) {
        var on = !(cen.regras && cen.regras[r.id] && cen.regras[r.id].ativo === false);
        return '<label class="inl chipc">' + chk(kc('regras.' + r.id + '.ativo'), on, r.nome) + ' ' + esc(r.nome) + '</label>';
      }).join('') + mods.filter(function (m) { return m.ativo !== false; }).map(function (m) {
        var on = !(cen.modulos && cen.modulos[m.id] && cen.modulos[m.id].ativo === false);
        return '<label class="inl chipc">' + chk(kc('modulos.' + m.id + '.ativo'), on, m.nome) + ' ' + esc(m.nome) + '</label>';
      }).join('') + '</div>' : '';
    var opTrib = ['pis', 'cofins', 'icms', 'ipi', 'cbs', 'ibs', 'outro'].map(function (t) { return [t, C.NOMES[t]]; });
    var linhasRegras = regras.map(function (r) {
      var k = function (c) { return kk('regra', r.id, c); };
      var red = r.reducoes ? ['red60', 'red30', 'zero'].map(function (c) { return inp(k('reducoes.' + c), r.reducoes[c], {t: 'num', rot: 'Redução ' + c, w: '42px'}); }).join(' ') : '<span class="hint">—</span>';
      return '<tr' + (r.ativo === false ? ' class="off"' : '') + '><td>' + chk(k('ativo'), r.ativo !== false, 'Regra ativa') + '</td><td>' + sel(k('tributo'), r.tributo, opTrib, {rot: 'Tributo'}) + '</td><td>' + inp(k('nome'), r.nome, {rot: 'Nome', w: '170px'}) + '</td>' +
        '<td>' + inp(k('inicio'), r.inicio, {t: 'comp', rot: 'Início'}) + '</td><td>' + inp(k('fim'), r.fim, {t: 'comp', rot: 'Fim'}) + '</td>' +
        '<td class="n">' + (r.aliquota_do_produto ? '<span class="hint">do produto</span>' : r.modo === 'fixo' ? 'R$ ' + inp(k('valor'), r.valor, {t: 'num', rot: 'Valor fixo', w: '70px'}) : inp(k('aliquota'), r.aliquota, {t: 'num', rot: 'Alíquota', w: '70px'})) + '</td>' +
        '<td>' + sel(k('modo'), r.modo || 'percentual', [['percentual', '%'], ['fixo', 'R$ por un.']], {rot: 'Modo'}) + '</td><td class="n">' + red + '</td>' +
        '<td>' + sel(k('base'), r.base || 'preco', [['preco', 'Preço'], ['preco_sem_icms', 'Preço sem ICMS']], {rot: 'Base'}) + '</td>' +
        '<td>' + sel(k('calculo'), r.calculo || 'dentro', [['dentro', 'Por dentro'], ['fora', 'Por fora']], {rot: 'Cálculo'}) + '</td><td>' + chk(k('exigivel'), r.exigivel !== false, 'Exigível') + '</td>' +
        '<td>' + sel(k('credito'), r.credito || 'recuperavel', [['recuperavel', 'Recuperável'], ['nao_recuperavel', 'Não recuperável']], {rot: 'Crédito'}) + '</td>' +
        '<td>' + sel(k('aplicacao'), r.aplicacao || 'geral', [['geral', 'Geral'], ['produtos', 'Produtos']], {rot: 'Aplicação'}) +
        (r.aplicacao === 'produtos' ? '<select multiple class="ed" data-k="' + esc(k('produtos')) + '" data-t="multi" aria-label="Produtos">' + prods.map(function (p) { return '<option value="' + esc(p.id) + '"' + ((r.produtos || []).indexOf(p.id) >= 0 ? ' selected' : '') + '>' + esc(p.nome) + '</option>'; }).join('') + '</select>' : '') + '</td>' +
        '<td>' + sel(k('cenario'), r.cenario || '', [['', 'Todos']].concat(cens), {rot: 'Cenário'}) + '</td>' +
        '<td>' + sel(k('status'), r.status || 'pendente', [['referencia', 'Referência'], ['validado', 'Validado'], ['pendente', 'Pendente de validação fiscal']], {rot: 'Status'}) + '</td>' +
        '<td>' + inp(k('fonte'), r.fonte, {rot: 'Fonte', w: '220px'}) + '</td><td>' + inp(k('justificativa'), r.justificativa, {rot: 'Justificativa', w: '220px'}) + '</td>' +
        '<td>' + (ent('regra', r.id).virtual ? '<span class="hint" title="Regra de referência ainda não gravada">ref.</span>' : btn('excluir-regra', '×', {id: r.id, cls: 'del'})) + '</td></tr>';
    }).join('');
    var linhasMods = mods.map(function (m) {
      var k = function (c) { return kk('modulo', m.id, c); };
      return '<tr' + (m.ativo === false ? ' class="off"' : '') + '><td>' + chk(k('ativo'), m.ativo !== false, 'Módulo ativo') + '</td><td>' + inp(k('nome'), m.nome, {rot: 'Nome', w: '190px'}) + '</td>' +
        '<td>' + sel(k('tipo'), m.tipo, [['producao', 'Custo de produção'], ['embalagem', 'Embalagem'], ['despesa', 'Despesa de venda']], {rot: 'Tipo'}) + '</td>' +
        '<td>' + sel(k('natureza'), m.natureza || 'variavel', [['variavel', 'Variável'], ['fixo', 'Fixo']], {rot: 'Natureza'}) + '</td>' +
        '<td>' + sel(k('modo'), m.modo, (m.tipo === 'despesa' ? [['percentual', '% do preço/total/RL']] : []).concat([['unidade', 'R$ por unidade'], ['lote', 'R$ por lote'], ['mes', 'R$ por mês (rateio)']]), {rot: 'Modo'}) + '</td>' +
        '<td class="n">' + inp(k('valor'), m.valor, {t: 'num', rot: 'Valor', w: '80px', ph: 'informar'}) + '</td>' +
        '<td>' + (m.modo === 'percentual' ? sel(k('base'), m.base || 'preco', [['preco', 'Preço-base'], ['total', 'Total ao cliente'], ['receita_liquida', 'Receita líquida']], {rot: 'Base'}) : m.modo === 'mes' ? sel(k('rateio'), m.rateio || 'volume', [['volume', 'Rateio por volume'], ['massa', 'Rateio por massa']], {rot: 'Rateio'}) : '') + '</td>' +
        '<td>' + sel(k('aplicacao'), m.aplicacao || 'geral', [['geral', 'Geral'], ['produtos', 'Produtos']], {rot: 'Aplicação'}) +
        (m.aplicacao === 'produtos' ? '<select multiple class="ed" data-k="' + esc(k('produtos')) + '" data-t="multi" aria-label="Produtos">' + prods.map(function (p) { return '<option value="' + esc(p.id) + '"' + ((m.produtos || []).indexOf(p.id) >= 0 ? ' selected' : '') + '>' + esc(p.nome) + '</option>'; }).join('') + '</select>' : '') + '</td>' +
        '<td>' + inp(k('inicio'), m.inicio, {t: 'comp', rot: 'Início'}) + '</td><td>' + inp(k('fim'), m.fim, {t: 'comp', rot: 'Fim'}) + '</td>' +
        '<td>' + inp(k('fonte'), m.fonte, {rot: 'Fonte', w: '160px'}) + '</td><td>' + inp(k('justificativa'), m.justificativa, {rot: 'Justificativa', w: '200px'}) + '</td>' +
        '<td>' + (ent('modulo', m.id).virtual ? '<span class="hint">modelo</span>' : btn('excluir-modulo', '×', {id: m.id, cls: 'del'})) + '</td></tr>';
    }).join('');
    return '<h2 class="sec">Parâmetros</h2>' +
      '<div class="card"><h3>Competências e cenário</h3><div class="ferr"><label>Regime atual de comparação <input type="month" data-ui="comp" value="' + esc(UI.comp) + '" aria-label="Competência atual"></label>' +
      '<label>Cenário ' + uiSel('cenario', UI.cenario, cens, 'Cenário') + '</label>' + btn('novo-cenario', 'Novo cenário (cópia)') + (cen && !ent('cenario', cid).virtual && cens.length > 1 ? btn('excluir-cenario', 'Excluir cenário', {id: cid, cls: 'del'}) : '') + '</div>' + cenTab + '</div>' +
      '<div class="card"><h3>Regras tributárias por competência</h3><p class="hint">Cada tributo é calculado sobre a própria base. A regra mais específica vence (do cenário, depois do produto, depois geral). Reduções por classe: 60%, 30% e alíquota zero (100%). Status "pendente de validação fiscal" indica que a regra precisa ser conferida com a legislação e com o enquadramento da empresa.</p>' +
      '<div class="tw" data-rola="regras"><table class="grade"><thead><tr><th>Ativa</th><th>Tributo</th><th>Nome</th><th>Início</th><th>Fim</th><th class="n">Alíquota (%)</th><th>Modo</th><th class="n">Reduções 60/30/zero (%)</th><th>Base</th><th>Cálculo</th><th>Exigível</th><th>Crédito</th><th>Aplicação</th><th>Cenário</th><th>Status</th><th>Fonte</th><th>Justificativa</th><th></th></tr></thead><tbody>' +
      linhasRegras + '</tbody></table></div><div class="row">' + btn('nova-regra', 'Nova regra') + '</div></div>' +
      '<div class="card"><h3>Módulos de custo e despesa</h3><p class="hint">Custos de produção e embalagens entram no CPV; despesas de venda entram na margem de contribuição. Fixos mensais são rateados pelo volume (unidades comerciais) ou pela massa produzida. Ative um modelo informando o valor.</p>' +
      '<div class="tw" data-rola="mods"><table class="grade"><thead><tr><th>Ativo</th><th>Nome</th><th>Tipo</th><th>Natureza</th><th>Modo</th><th class="n">Valor (R$ ou %)</th><th>Base / rateio</th><th>Aplicação</th><th>Início</th><th>Fim</th><th>Fonte</th><th>Justificativa</th><th></th></tr></thead><tbody>' +
      linhasMods + '</tbody></table></div><div class="row">' + btn('novo-modulo', 'Novo módulo') + '</div></div>' +
      viewDados(E) + comoCalcula();
  }
  function viewDados(E) {
    var antigo = lerAntigo(), migrado = null;
    try { migrado = localStorage.getItem(KEY_ANTIGO + ':migrado'); } catch (e) { /* sem armazenamento */ }
    var mig = '';
    if (antigo && !C.eSemente(antigo)) {
      var M = UI.migracao;
      mig = '<div class="card"><h3>Cadastros do simulador anterior neste navegador</h3>' +
        '<p>Este navegador tem ' + (antigo.insumos || []).length + ' insumo(s) e ' + (antigo.produtos || []).length + ' produto(s) do simulador anterior' + (migrado ? ', já migrados em ' + esc(migrado) : '') + '. Eles continuam guardados aqui (nada é apagado).</p>' +
        (M ? '<p><b>Prévia:</b> serão gravados ' + M.entidades.length + ' cadastros novos (' + M.entidades.map(function (e) { return e.dados.nome || e.id; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).slice(0, 12).join(', ') + '…). ' +
          (M.conflitos.length ? '<b>' + M.conflitos.length + ' já existem no banco e serão pulados.</b> ' : '') + '</p>' + (M.avisos.length ? '<ul class="pl">' + M.avisos.map(function (a) { return '<li class="aviso">' + esc(a) + '</li>'; }).join('') + '</ul>' : '') +
          '<p class="hint">A receita antiga era por unidade vendida e vira uma receita "por unidade". O novo motor calcula a CBS por fora do preço do insumo; o simulador anterior aplicava a alíquota sobre o preço com a própria CBS, então o crédito do cenário muda um pouco.</p>' +
          '<div class="row">' + btn('confirmar-migracao', 'Confirmar migração', {cls: 'pri'}) + btn('cancelar-migracao', 'Cancelar') + '</div>' :
          '<div class="row">' + btn('previa-migracao', 'Conferir e migrar para o banco') + btn('baixar-antigo', 'Baixar cópia (JSON)') + '</div>') + '</div>';
    }
    var I = UI.importacao;
    return mig + '<div class="card"><h3>Exportar e importar cadastros</h3><p class="hint">A exportação baixa a versão atual de todos os cadastros. A importação mostra o que vai mudar antes de gravar; cada cadastro importado vira uma nova versão (as anteriores ficam no histórico).</p>' +
      '<div class="row"><a class="btn" href="/api/cadastros/exportar">Exportar cadastros (JSON)</a><label class="btn">Importar JSON<input type="file" id="arquivo-json" accept=".json,application/json" hidden></label>' +
      (todos('produto').some(function (e) { return e.dados.demo; }) || todos('insumo').some(function (e) { return e.dados.demo; }) ? btn('ocultar-exemplo', 'Ocultar dados de exemplo') : '') + '</div>' +
      (I ? '<p><b>' + esc(I.nome) + ':</b> ' + I.novos + ' novos, ' + I.alterados + ' alterados, ' + I.iguais + ' sem mudança' + (I.invalidos ? ', ' + I.invalidos + ' inválidos (ignorados)' : '') + (I.imutaveis ? ', ' + I.imutaveis + ' simulações ou importações já registradas com outro conteúdo (mantidas como estão)' : '') + '.</p><div class="row">' +
        (I.novos + I.alterados ? btn('confirmar-json', 'Confirmar importação', {cls: 'pri'}) : '') + btn('cancelar-json', 'Cancelar') + '</div>' : '') +
      '<p class="hint">Onde ficam os dados: insumos, produtos, receitas, regras, módulos, cenários e simulações salvas ficam no banco do aplicativo, com histórico de versões, e aparecem em qualquer navegador com acesso. Os documentos fiscais enviados na aba Simulação ficam na apuração mensal, separados: custos e créditos simulados aqui não entram na apuração.</p></div>';
  }
  function comoCalcula() {
    return '<details class="prem"><summary>Como o simulador calcula</summary><ul>' +
      '<li><b>Preço-base</b>: valor por unidade comercial antes dos tributos por fora; inclui os tributos por dentro (ICMS, PIS e COFINS). Total ao cliente = preço-base − desconto + tributos por fora (CBS e IBS a partir de 2027).</li>' +
      '<li><b>Mark-up</b> sobre uma base de custo identificada: preço-base = custo × (1 + mark-up); mark-up realizado = preço-base ÷ custo − 1. Custo de 100 e preço de 150: mark-up de 50% e margem de 33,33% sobre o preço.</li>' +
      '<li><b>Receita líquida</b> = preço-base − desconto − tributos por dentro. <b>Lucro bruto</b> = receita líquida − CPV; <b>MB</b> = lucro bruto ÷ receita líquida (indefinida com receita líquida zero). <b>Margem de contribuição</b> = lucro bruto + fixos rateados no CPV − despesas variáveis de venda.</li>' +
      '<li><b>Custo dos insumos</b>: quantidade do lote = farinha × % sobre a farinha; consumo por unidade = consumo do lote ÷ rendimento aproveitável; custo bruto = quantidade × preço por unidade de consumo (com frete e tributos não incluídos); custo líquido = bruto − créditos apropriáveis informados. O crédito não volta a ser somado ao resultado.</li>' +
      '<li><b>Competências</b>: PIS 1,65% e COFINS 7,6% até 12/2026; CBS 0,9% e IBS 0,1% em 2026 só informados (dispensa condicionada de recolhimento); CBS e IBS por fora a partir de 2027. As regras são editáveis acima, com fonte e status. Desativar um tributo é hipótese de simulação.</li>' +
      '<li><b>Fornecedores</b>: um preço de antes da reforma usado no cenário segue a hipótese escolhida (preço-base mantido, total mantido, preço informado ou repasse parcial do PIS/COFINS). Não se presume repasse integral.</li>' +
      '<li><b>Situação</b>: pendente quando falta dado para calcular (nunca vira zero); provisório quando há premissa a confirmar (rendimento teórico, conversão de pacote, crédito não informado).</li>' +
      '<li>O saldo de CBS por produto é estimado; a apuração efetiva do mês fica na aba Apuração mensal, só com documentos registrados.</li></ul></details>';
  }

  // ---------- migração do navegador e importação de JSON ----------
  function lerAntigo() {
    try { var s = JSON.parse(localStorage.getItem(KEY_ANTIGO)); return s && s.insumos && s.produtos ? s : null; } catch (e) { return null; }
  }
  function previaMigracao() {
    var antigo = lerAntigo();
    if (!antigo) return;
    var conv = C.doNavegador(antigo, {hoje: HOJE});
    var conflitos = conv.entidades.filter(function (e) { return ent(e.tipo, e.id) && !ent(e.tipo, e.id).virtual; });
    UI.migracao = {entidades: conv.entidades.filter(function (e) { return conflitos.indexOf(e) < 0; }), conflitos: conflitos, avisos: conv.avisos};
  }
  function confirmarMigracao() {
    var M = UI.migracao;
    if (!M || !M.entidades.length) { UI.migracao = null; redesenhar(); return; }
    var alts = M.entidades.map(function (e) { return {tipo: e.tipo, id: e.id, base: ST.excl.get(k2(e.tipo, e.id)) || null, dados: e.dados}; });
    enviar(alts, 'migração do simulador anterior (navegador)').then(function (r) {
      if (!r.ok) { alert(r.corpo.erro || 'Não foi possível migrar.'); return; }
      r.corpo.gravadas.forEach(function (g) {
        var e = M.entidades.filter(function (x) { return x.tipo === g.tipo && x.id === g.id; })[0];
        ST.ent.set(k2(g.tipo, g.id), {tipo: g.tipo, id: g.id, versao: g.versao, dados: e.dados});
      });
      try { localStorage.setItem(KEY_ANTIGO + ':migrado', new Date().toLocaleString('pt-BR')); } catch (e) { /* ok */ }
      UI.migracao = null; ST.ultimo = new Date(); status(); redesenhar();
    });
  }
  /* Texto canônico (chaves em ordem) para comparar cadastros vindos de fontes diferentes. */
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  function lerJson(file) {
    var leitor = new FileReader();
    leitor.onload = function () {
      var j;
      try { j = JSON.parse(leitor.result); } catch (e) { alert('Arquivo JSON inválido.'); return; }
      var lista = j && j.formato === 'caseirinho-cadastros' ? j.entidades : null;
      if (!Array.isArray(lista)) { alert('Use um arquivo exportado por "Exportar cadastros".'); return; }
      var I = {nome: file.name, alts: [], novos: 0, alterados: 0, iguais: 0, invalidos: 0, imutaveis: 0};
      lista.forEach(function (x) {
        if (!x || typeof x.tipo !== 'string' || typeof x.id !== 'string' || !x.dados || typeof x.dados !== 'object') { I.invalidos++; return; }
        var atual = ent(x.tipo, x.id);
        if (atual && canon(atual.dados) === canon(x.dados)) { I.iguais++; return; }
        if (atual && !atual.virtual && (x.tipo === 'simulacao' || x.tipo === 'importacao')) { I.imutaveis++; return; }  // registros fechados não mudam
        if (atual && !atual.virtual) I.alterados++; else I.novos++;
        I.alts.push({tipo: x.tipo, id: x.id, base: atual && !atual.virtual ? atual.versao : (ST.excl.get(k2(x.tipo, x.id)) || null), dados: x.dados});
      });
      UI.importacao = I; redesenhar();
    };
    leitor.readAsText(file);
  }
  function confirmarJson() {
    var I = UI.importacao;
    if (!I) return;
    enviar(I.alts, 'importação de JSON: ' + I.nome).then(function (r) {
      if (!r.ok) { alert(r.corpo.erro || 'Não foi possível importar.'); return; }
      r.corpo.gravadas.forEach(function (g) {
        var a = I.alts.filter(function (x) { return x.tipo === g.tipo && x.id === g.id; })[0];
        ST.ent.set(k2(g.tipo, g.id), {tipo: g.tipo, id: g.id, versao: g.versao, dados: a.dados});
      });
      UI.importacao = null; ST.ultimo = new Date(); status(); redesenhar();
    });
  }

  // ---------- ações ----------
  var ACOES = {
    'recarregar': function () { location.reload(); },
    'abrir-produto': function (b) { UI.aberto = UI.aberto === b.dataset.id ? null : b.dataset.id; redesenhar(); },
    'abrir-insumo': function (b) { UI.insAberto = UI.insAberto === b.dataset.id ? null : b.dataset.id; redesenhar(); },
    'abrir-custos': function (b) { UI.custosAberto = UI.custosAberto === b.dataset.id ? null : b.dataset.id; redesenhar(); },
    'memoria-linha': function (b) { var k = b.dataset.id + ':' + b.dataset.i; UI.memoria[k] = !UI.memoria[k]; redesenhar(); },
    'novo-produto': function () {
      var pid = uid('p-'), rid = 'r-' + pid.slice(2);
      incluir('receita', rid, {produto: pid, estrutura: 'unidade', versao: 1, revisao: {}, rendimento: {usar: 'unidade', confirmado: true},
        itens: [], adicionais: [], parametros: [], pendencias: [], origem: {tipo: 'tela', criado_em: HOJE}});
      incluir('produto', pid, {codigo: '', nome: 'Novo produto', apresentacao: '', categoria: '', ncm: '', classe_cbs: 'pendente', unidade: 'un',
        un_por_embalagem: null, peso_comercial_g: null, volume: null, uso: 'em_uso', uso_confirmado: true, receita: rid,
        preco: {modo: 'manual', valor: null, markup: null, base_custo: 'insumos'}, preco_cenario: {modo: 'mesmo_total'}, icms: null, desconto: 0,
        origem: {tipo: 'tela'}, demo: false});
      marcar('receita', rid); marcar('produto', pid); UI.aberto = pid; UI.busca = ''; redesenhar();
    },
    'nova-receita': function (b) {
      var pid = b.dataset.id, rid = 'r-' + pid.replace(/^p-/, '');
      incluir('receita', rid, {produto: pid, estrutura: 'unidade', versao: 1, revisao: {}, rendimento: {usar: 'unidade', confirmado: true},
        itens: [], adicionais: [], parametros: [], pendencias: [], origem: {tipo: 'tela'}});
      por('produto', pid).receita = rid; marcar('receita', rid); marcar('produto', pid); redesenhar();
    },
    'excluir-produto': function (b) {
      var p = por('produto', b.dataset.id);
      if (!p || !confirm('Excluir o produto "' + p.nome + '" e sua receita? As versões anteriores ficam no histórico do banco.')) return;
      if (p.receita && ent('receita', p.receita)) apagar('receita', p.receita);
      apagar('produto', b.dataset.id); UI.aberto = null; redesenhar();
    },
    'novo-item': function (b) {
      var rec = por('receita', b.dataset.id);
      rec.itens = rec.itens || [];
      rec.itens.push({id: uid('it'), ordem: rec.itens.length + 1, nome: 'Novo ingrediente', insumo: null, pct: null, qtd: null,
        un: rec.estrutura === 'unidade' ? 'kg' : 'kg', lab: null, linha: null});
      marcar('receita', b.dataset.id); redesenhar();
    },
    'remover-item': function (b) {
      var rec = por('receita', b.dataset.id), it = rec.itens[+b.dataset.i];
      if (!it || !confirm('Remover "' + it.nome + '" da receita?')) return;
      rec.itens.splice(+b.dataset.i, 1); marcar('receita', b.dataset.id); redesenhar();
    },
    'nova-versao': function (b) {
      var rec = por('receita', b.dataset.id);
      rec.versao = (rec.versao || 1) + 1; rec.revisao = rec.revisao || {}; rec.revisao.data = HOJE;
      marcar('receita', b.dataset.id); redesenhar();
    },
    'novo-insumo': function () {
      var id = uid('i-');
      incluir('insumo', id, {codigo: '', nome: 'Novo insumo', apelidos: [], fornecedor: '', categoria: 'ingrediente', un: 'kg', densidade: null,
        pis_cofins: 'pendente', classe_cbs: 'pendente', credito_cbs: 'pendente', credito_cbs_pct: null, precos: [], origem: {tipo: 'tela'}, demo: false, obs: ''});
      marcar('insumo', id); UI.insAberto = id; UI.buscaIns = ''; redesenhar();
    },
    'excluir-insumo': function (b) {
      var i = por('insumo', b.dataset.id);
      if (!i || !confirm('Excluir o insumo "' + i.nome + '"? Receitas que o usam ficam com o ingrediente sem vínculo.')) return;
      apagar('insumo', b.dataset.id); UI.insAberto = null; redesenhar();
    },
    'novo-preco': function (b) { UI.rascunho[b.dataset.id] = novoRascunho(por('insumo', b.dataset.id)); redesenhar(); },
    'editar-preco': function (b) {
      var p = (por('insumo', b.dataset.id).precos || []).filter(function (x) { return x.id === b.dataset.i; })[0];
      if (p) { UI.rascunho[b.dataset.id] = JSON.parse(JSON.stringify(Object.assign(novoRascunho(por('insumo', b.dataset.id)), p))); redesenhar(); }
    },
    'cancelar-preco': function (b) { delete UI.rascunho[b.dataset.id]; redesenhar(); },
    'credito-destacado': function (b) {
      var r = UI.rascunho[b.dataset.id], t = r && r.tributos[b.dataset.i];
      if (t && t.valor != null) { t.credito = t.valor; redesenhar(); }
    },
    'salvar-preco': function (b) {
      var i = por('insumo', b.dataset.id), r = UI.rascunho[b.dataset.id];
      var erros = [];
      if (!r.vigencia) erros.push('início da vigência');
      if (!(r.quantidade > 0)) erros.push('quantidade');
      if (!(r.conteudo > 0)) erros.push('conteúdo');
      if (r.valor == null) erros.push('valor');
      if (C.converter(1, r.un_conteudo, i.un, i.densidade) == null) erros.push('conversão de ' + r.un_conteudo + ' para ' + i.un + ' (informe a densidade do insumo)');
      if (erros.length) { alert('Confira: ' + erros.join(', ') + '.'); return; }
      r.registrado_em = new Date().toISOString();
      delete r.tributos_pendentes;  // revisado na tela
      i.precos = (i.precos || []).filter(function (p) { return p.id !== r.id; }).concat([r]);
      delete UI.rascunho[b.dataset.id]; marcar('insumo', b.dataset.id); redesenhar();
    },
    'remover-preco': function (b) {
      var i = por('insumo', b.dataset.id);
      if (!confirm('Remover este preço do cadastro? A versão anterior do insumo fica no histórico do banco.')) return;
      i.precos = (i.precos || []).filter(function (p) { return p.id !== b.dataset.i; }); marcar('insumo', b.dataset.id); redesenhar();
    },
    'historico-insumo': function (b) {
      var id = b.dataset.id;
      if (UI.hist[id]) { delete UI.hist[id]; redesenhar(); return; }
      UI.hist[id] = {carregando: true}; redesenhar();
      fetch('/api/cadastros/insumo/' + encodeURIComponent(id) + '/historico').then(function (r) { return r.json(); })
        .then(function (j) { UI.hist[id] = j.versoes || []; redesenhar(); }, function () { UI.hist[id] = []; redesenhar(); });
    },
    'novo-cenario': function () {
      var base = por('cenario', UI.cenario) || C.padroes(HOJE).cenario, id = uid('c-');
      var novo = JSON.parse(JSON.stringify(base)); novo.id = id; novo.nome = base.nome + ' (cópia)';
      incluir('cenario', id, novo); marcar('cenario', id); UI.cenario = id; guardarUI(); redesenhar();
    },
    'excluir-cenario': function (b) {
      if (!confirm('Excluir este cenário?')) return;
      apagar('cenario', b.dataset.id); UI.cenario = (todos('cenario')[0] || {}).id; guardarUI(); redesenhar();
    },
    'nova-regra': function () {
      var id = uid('regra-');
      incluir('regra', id, {id: id, tributo: 'outro', nome: 'Nova regra', inicio: UI.comp, fim: null, modo: 'percentual', aliquota: null, base: 'preco',
        calculo: 'dentro', exigivel: true, credito: 'nao_recuperavel', aplicacao: 'geral', produtos: [], cenario: null, status: 'pendente', fonte: '', justificativa: '', ativo: true});
      marcar('regra', id); redesenhar();
    },
    'excluir-regra': function (b) { if (confirm('Excluir esta regra?')) { apagar('regra', b.dataset.id); redesenhar(); } },
    'novo-modulo': function () {
      var id = uid('mod-');
      incluir('modulo', id, {nome: 'Novo módulo', tipo: 'despesa', natureza: 'variavel', modo: 'percentual', base: 'preco', valor: null, rateio: 'volume',
        aplicacao: 'geral', produtos: [], ativo: true, inicio: null, fim: null, fonte: '', justificativa: ''});
      marcar('modulo', id); redesenhar();
    },
    'excluir-modulo': function (b) { if (confirm('Excluir este módulo?')) { apagar('modulo', b.dataset.id); redesenhar(); } },
    'salvar-simulacao': function () {
      var E = estadoCalc(), X = contextos(E), cart = C.carteira(E, X.atual, X.cenario);
      var nome = prompt('Nome da simulação', X.cenario.rotulo + ' em ' + new Date().toLocaleDateString('pt-BR'));
      if (nome == null) return;
      var id = uid('sim-');
      var copia = function (t) { var o = {}; ['B', 'T', 'RL', 'cpv', 'lb', 'mb', 'mc', 'insumos', 'embalagens', 'fora', 'dentro', 'resultado', 'volume'].forEach(function (k) { o[k] = t[k]; }); o.produtos = t.produtos; o.excluidos = t.excluidos; return o; };
      var cenSalvo = X.cenario.cenario ? JSON.parse(JSON.stringify(X.cenario.cenario)) : {nome: X.cenario.rotulo, competencia: X.cenario.competencia};
      incluir('simulacao', id, {nome: nome, criado_em: new Date().toISOString(), competencia_atual: UI.comp, cenario: cenSalvo,
        hipoteses: cart.hipoteses, regras: E.regras.map(function (r) { return {id: r.id, nome: r.nome, aliquota: r.aliquota, inicio: r.inicio, fim: r.fim, status: r.status}; }),
        consolidado: {atual: copia(cart.atual), cenario: copia(cart.cenario)},
        produtos: cart.analises.map(function (a) {
          return {id: a.produto.id, nome: a.produto.nome, situacao: a.situacao, volume: a.produto.volume, custo_atual: a.custoA.unidade && a.custoA.unidade.liquido,
            custo_cenario: a.custoC.unidade && a.custoC.unidade.liquido, preco_base: a.atual.B, total_atual: a.atual.T, total_cenario: a.cenario.T,
            lb_atual: a.atual.lb, lb_cenario: a.cenario.lb, mb_atual: a.atual.mb, mb_cenario: a.cenario.mb, neutro: a.neutro.T};
        })});
      marcar('simulacao', id); redesenhar();
    },
    'novo-mes-pc': function () {
      var d = pagos(), usados = (d.meses || []).map(function (m) { return m.mes; });
      var mes = UI.comp;
      while (usados.indexOf(mes) >= 0) { var a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7)) - 1; if (!m) { a--; m = 12; } mes = a + '-' + ('0' + m).slice(-2); }
      d.meses = (d.meses || []).concat([{mes: mes, receita: null, pis: null, cofins: null, fonte: ''}]);
      d.meses.sort(function (x, y) { return String(y.mes).localeCompare(String(x.mes)); });
      marcar('parametros', 'pis-cofins-pagos'); redesenhar();
    },
    'remover-mes-pc': function (b) {
      var d = pagos(), n = Number(b.dataset.i);
      if (!confirm('Remover este mês? A versão anterior fica no histórico do banco.')) return;
      d.meses = (d.meses || []).filter(function (m, i) { return i !== n; });
      marcar('parametros', 'pis-cofins-pagos'); redesenhar();
    },
    'ver-simulacao': function (b) { UI.simAberta = UI.simAberta === b.dataset.id ? null : b.dataset.id; redesenhar(); },
    'previa-migracao': function () { previaMigracao(); redesenhar(); },
    'cancelar-migracao': function () { UI.migracao = null; redesenhar(); },
    'confirmar-migracao': confirmarMigracao,
    'baixar-antigo': function () {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(lerAntigo(), null, 1)], {type: 'application/json'}));
      a.download = 'simulador-anterior-' + HOJE + '.json'; a.click();
    },
    'confirmar-json': confirmarJson,
    'cancelar-json': function () { UI.importacao = null; redesenhar(); },
    'ocultar-exemplo': function () {
      var g = por('parametros', 'gerais');
      if (!g) { incluir('parametros', 'gerais', {sem_exemplo: true}); } else g.sem_exemplo = true;
      var gravados = [];
      ST.ent.forEach(function (e, k) { if ((e.dados && e.dados.demo) || e.id.indexOf('exemplo-') === 0) { if (e.virtual) ST.ent.delete(k); else gravados.push(e); } });
      gravados.forEach(function (e) { apagar(e.tipo, e.id); });
      marcar('parametros', 'gerais'); redesenhar();
    }
  };
  function posEdicao(t, i, caminho) {
    var d = por(t, i);
    if (t === 'produto' && caminho === 'preco.modo' && d.preco.modo === 'markup' && d.preco.markup == null) d.preco.base_custo = d.preco.base_custo || 'insumos';
    if (t === 'regra' && caminho === 'tributo' && (d.tributo === 'cbs' || d.tributo === 'ibs') && !d.reducoes) d.reducoes = {padrao: 0, red60: 60, red30: 30, zero: 100};
    if (t === 'modulo' && caminho === 'tipo' && d.tipo !== 'despesa' && d.modo === 'percentual') d.modo = 'unidade';
    if (t === 'insumo' && caminho === 'apelidos') d.apelidos = d.apelidos.map(function (x) { return x.toLowerCase(); });
  }

  // ---------- eventos ----------
  function iniciar() {
    var v = document.getElementById('view');
    v.addEventListener('change', function (ev) {
      var el = ev.target;
      if (el.id === 'arquivo-json' && el.files[0]) { lerJson(el.files[0]); return; }
      if (el.dataset.ui) { UI[el.dataset.ui] = el.value; guardarUI(); redesenhar(); return; }
      if (el.dataset.rend) {
        var rec = por('receita', el.dataset.rend), r = rec.rendimento = rec.rendimento || {}, val = el.value;
        if (!val) { r.usar = null; r.escolhido = null; }
        else if (val === 'teorico') { r.usar = 'teorico'; r.escolhido = null; }
        else { var p = val.split(':'); r.usar = p[0]; r.escolhido = Number(p[1]); }
        r.confirmado = false;
        marcar('receita', el.dataset.rend); redesenhar(); return;
      }
      if (!el.dataset.k) return;
      var valor = valorDe(el);
      if (valor === undefined) { el.classList.add('inval'); el.title = 'Número inválido: use 1234,56'; return; }
      var partes = el.dataset.k.split('|'), t = partes[0], i = partes[1], c = partes[2];
      if (t === 'rasc') { definir(UI.rascunho[i], c, valor); redesenhar(); return; }
      var e = ent(t, i);
      if (!e) return;
      definir(e.dados, c, valor);
      posEdicao(t, i, c);
      marcar(t, i); redesenhar();
    });
    v.addEventListener('input', function (ev) {
      if (ev.target.id === 'busca') { UI.busca = ev.target.value; redesenhar(); }
      if (ev.target.id === 'buscaIns') { UI.buscaIns = ev.target.value; redesenhar(); }
    });
    v.addEventListener('click', function (ev) {
      if (ev.target.closest('input,select,label,a')) return;
      var b = ev.target.closest('[data-acao]');
      if (b && ACOES[b.dataset.acao]) { ev.preventDefault(); ACOES[b.dataset.acao](b, ev); }
    });
    v.addEventListener('keydown', function (ev) {
      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('tr[data-acao]')) { ev.preventDefault(); ACOES[ev.target.dataset.acao](ev.target); }
      if (ev.key === 'Enter' && ev.target.matches('input.ed')) ev.target.blur();
    });
    renderTabs(); render();
    carregar().then(render);
  }
  iniciar();
})();
