/* ===== CALC-START ===== */
function num(v){var x=parseFloat(v);return isFinite(x)?x:0}
function calcLinha(l,ins,P){
  var cost=num(l.qtd)*num(ins.preco);
  var icmsI=num(ins.icms)/100;
  var baseP=cost*(1-icmsI);
  var baseC=P.icmsBase?cost:cost*(1-icmsI);
  var aviso=[];
  var credPC=0;
  if(l.credPC){ if(ins.pcHoje==='trib'){credPC=baseP*P.pc/100}else{aviso.push('Alíquota zero hoje: crédito de PIS/COFINS vedado (Leis 10.637/2002 e 10.833/2003, art. 3º, § 2º, II). Valor ignorado.')}}
  var rc=ins.cbs==='padrao'?P.cbs/100:(ins.cbs==='red'?P.cbs/100*(1-P.redAnexo/100):0);
  var credCBS=0;
  if(l.credCBS){ if(rc>0){credCBS=baseC*rc}else{aviso.push('Alíquota zero na CBS: sem crédito (LC 214/2025, art. 47). Valor ignorado.')}}
  return {cost:cost,credPC:credPC,credCBS:credCBS,aviso:aviso};
}
function calcProduto(p,S){
  var P=S.params,pv=num(p.preco),ic=num(p.icms)/100,vol=num(p.vol);
  var cost=0,cPC=0,cCBS=0,avisos=[],linhas=[];
  p.receita.forEach(function(l){
    var ins=S.insumos.find(function(i){return i.id===l.insumoId});
    if(!ins){linhas.push(null);return}
    var r=calcLinha(l,ins,P);linhas.push(r);
    cost+=r.cost;cPC+=r.credPC;cCBS+=r.credCBS;r.aviso.forEach(function(a){if(avisos.indexOf(a)<0)avisos.push(a)});
  });
  var icmsS=pv*ic;
  var basePC=pv-icmsS;
  var debPC=basePC*P.pc/100;
  var cargaPC=debPC-cPC;
  var rs=P.cbs/100*(p.cat==='forma'?(1-P.redAnexo/100):1);
  var RL0=pv*(1-ic)-cargaPC;
  var semPC=pv-debPC;
  var den=P.icmsBase?(1-ic-rs):((1-ic)*(1-rs));
  var pNovo=den>0?(RL0-cCBS)/den:NaN;
  var baseCBSn=P.icmsBase?pNovo:pNovo*(1-ic);
  var debCBSn=rs*baseCBSn;
  var cargaCBSn=debCBSn-cCBS;
  var baseCBSk=P.icmsBase?pv:pv*(1-ic);
  var cargaCBSk=rs*baseCBSk-cCBS;
  var RL1=pv*(1-ic)-cargaCBSk;
  return {cost:cost,credPC:cPC,credCBS:cCBS,icmsS:icmsS,debPC:debPC,cargaPC:cargaPC,rs:rs,RL0:RL0,semPC:semPC,pNovo:pNovo,debCBSn:debCBSn,cargaCBSn:cargaCBSn,cargaCBSk:cargaCBSk,dMargemKeep:RL1-RL0,avisos:avisos,linhas:linhas,vol:vol,pv:pv};
}
/* ===== CALC-END ===== */

var KEY='sim-cbs-paes-v1';
function seed(){
  return {
    params:{pc:9.25,cbs:11.2,redAnexo:60,icmsBase:false},
    insumos:[
      {id:'i1',nome:'Farinha de trigo',un:'kg',preco:4.2,icms:0,pcHoje:'zero',cbs:'zero'},
      {id:'i2',nome:'Açúcar',un:'kg',preco:4.0,icms:0,pcHoje:'zero',cbs:'zero'},
      {id:'i3',nome:'Óleo de soja',un:'kg',preco:7.8,icms:12,pcHoje:'zero',cbs:'red'},
      {id:'i4',nome:'Fermento',un:'kg',preco:24,icms:12,pcHoje:'trib',cbs:'padrao'},
      {id:'i5',nome:'Sal',un:'kg',preco:1.4,icms:12,pcHoje:'trib',cbs:'zero'},
      {id:'i6',nome:'Melhorador e aditivos',un:'kg',preco:20,icms:12,pcHoje:'trib',cbs:'padrao'},
      {id:'i7',nome:'Embalagem',un:'un',preco:0.38,icms:12,pcHoje:'trib',cbs:'padrao'}
    ],
    produtos:[
      {id:'p1',nome:'Pão de forma tradicional 500 g',cat:'forma',preco:8.5,icms:12,vol:100000,receita:[
        {insumoId:'i1',qtd:0.30,credPC:false,credCBS:false},{insumoId:'i2',qtd:0.02,credPC:false,credCBS:false},
        {insumoId:'i3',qtd:0.015,credPC:false,credCBS:true},{insumoId:'i4',qtd:0.008,credPC:true,credCBS:true},
        {insumoId:'i5',qtd:0.005,credPC:true,credCBS:false},{insumoId:'i6',qtd:0.012,credPC:true,credCBS:true},
        {insumoId:'i7',qtd:1,credPC:true,credCBS:true}]},
      {id:'p2',nome:'Pão hot dog 10 un',cat:'lanche',preco:6.9,icms:12,vol:50000,receita:[
        {insumoId:'i1',qtd:0.26,credPC:false,credCBS:false},{insumoId:'i2',qtd:0.025,credPC:false,credCBS:false},
        {insumoId:'i3',qtd:0.012,credPC:false,credCBS:true},{insumoId:'i4',qtd:0.007,credPC:true,credCBS:true},
        {insumoId:'i5',qtd:0.004,credPC:true,credCBS:false},{insumoId:'i6',qtd:0.010,credPC:true,credCBS:true},
        {insumoId:'i7',qtd:1,credPC:true,credCBS:true}]}
    ]
  };
}
var S;
try{var raw=localStorage.getItem(KEY);S=raw?JSON.parse(raw):seed()}catch(e){S=seed()}
if(!S||!S.params||!S.insumos||!S.produtos)S=seed();
/* Os cadastros ficam só neste navegador (localStorage), separados por endereço do site. */
function setStatus(t,c){var e=document.getElementById('cloud');if(e){e.textContent=t;e.dataset.s=c||''}}
var STORE_MSG_ERR='Este navegador não permitiu salvar. Use Copiar dados (JSON) na aba Parâmetros.';
function save(){
  try{localStorage.setItem(KEY,JSON.stringify(S));setStatus('Cadastros salvos neste navegador','ok')}
  catch(e){setStatus(STORE_MSG_ERR,'err')}
}
function initStorage(){
  try{localStorage.setItem(KEY+':teste','1');localStorage.removeItem(KEY+':teste');setStatus('Cadastros salvos neste navegador','ok')}
  catch(e){setStatus(STORE_MSG_ERR,'err')}
}
var uid=function(p){return p+Math.random().toString(36).slice(2,8)};
var TABS=[['sim','Simulação'],['prod','Produtos e receitas'],['ins','Insumos'],['par','Parâmetros'],['apuracao','Apuração mensal']];
/* A aba ativa fica no endereço (#sim, #apuracao…) para que redirecionamentos e recarregamentos voltem a ela. */
function tabFromHash(){var h=location.hash.slice(1);return TABS.some(function(t){return t[0]===h})?h:null}
var TAB=tabFromHash()||'sim';

function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function brl(v){return isFinite(v)?v.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'–'}
function n2(v,d){d=d==null?2:d;return isFinite(v)?v.toLocaleString('pt-BR',{minimumFractionDigits:d,maximumFractionDigits:d}):'–'}
function pct(v,d){return isFinite(v)?n2(v,d==null?1:d)+'%':'–'}
function sgn(v,d){if(!isFinite(v))return '–';return (v>0?'+':v<0?'−':'')+n2(Math.abs(v),d==null?1:d)+'%'}

function renderTabs(){
  var el=document.getElementById('tabs');
  el.innerHTML=TABS.map(function(t){return '<button role="tab" data-tab="'+t[0]+'" aria-selected="'+(TAB===t[0])+'">'+t[1]+'</button>'}).join('');
  el.querySelectorAll('button').forEach(function(b){b.onclick=function(){
    TAB=b.dataset.tab;try{history.replaceState(null,'','#'+TAB)}catch(e){}renderTabs();render()}});
}
/* Painéis vindos do servidor (envio de documentos, apuração mensal): data-aba lista as abas em que aparecem. */
function showPanels(){
  document.querySelectorAll('[data-aba]').forEach(function(el){el.hidden=el.dataset.aba.split(' ').indexOf(TAB)<0});
}
window.addEventListener('hashchange',function(){var t=tabFromHash();if(t&&t!==TAB){TAB=t;renderTabs();render()}});
function render(){
  var v=document.getElementById('view');
  showPanels();
  if(TAB==='apuracao'){v.innerHTML='';return}
  if(TAB==='par')v.innerHTML=viewPar();
  else if(TAB==='ins')v.innerHTML=viewIns();
  else if(TAB==='prod')v.innerHTML=viewProd();
  else v.innerHTML=viewSim();
  bind();
}
/* ===== Views ===== */
function viewPar(){
  var P=S.params;
  return '<h2 class="sec">Parâmetros gerais</h2><p class="sub">Alíquotas do cenário. A CBS de referência considerada para 2027 é 11,2% (11,3% do TCU menos 0,1 p.p. de redução transitória). O Senado ainda pode alterar o valor.</p>'+
  '<div class="card"><div class="grid g4">'+
  field('PIS + COFINS atual (%)','par','pc',P.pc,'1,65% + 7,6% no regime não cumulativo')+
  field('CBS padrão 2027 (%)','par','cbs',P.cbs,'Alíquota da CBS sem redução')+
  field('Redução do Anexo VII (%)','par','redAnexo',P.redAnexo,'Pão de forma e óleos vegetais: 60%')+
  '<label class="f">ICMS na base da CBS<select data-k="par.icmsBase"><option value="0"'+(P.icmsBase?'':' selected')+'>Fora da base (padrão)</option><option value="1"'+(P.icmsBase?' selected':'')+'>Dentro da base</option></select><span class="hint">Confirme a regra de transição aplicável.</span></label>'+
  '</div></div>'+
  '<div class="card"><div class="row"><button class="btn" id="exp">Copiar dados (JSON)</button><button class="btn" id="imp">Importar dados</button><button class="btn del" id="rst">Restaurar exemplo</button></div>'+
  '<textarea id="jsonbox" style="display:none;width:100%;height:160px;margin-top:10px;font:12px monospace;border:1px solid var(--rule);border-radius:8px;padding:8px;background:var(--bg);color:var(--ink)"></textarea>'+
  '<div class="row" style="margin-top:8px"><button class="btn pri" id="impgo" style="display:none">Aplicar JSON</button><span id="jmsg" class="hint"></span></div></div>'+
  '<div class="card"><b>Onde ficam os dados</b><p class="sub" style="margin:6px 0 0">Os cadastros de insumos, produtos e parâmetros ficam gravados só neste navegador, neste endereço. Eles não aparecem em outro computador nem para outras pessoas. Para levar um cadastro a outro computador ou a um colega, use Copiar dados e Importar dados. Os documentos fiscais enviados na aba Simulação ficam no banco da apuração mensal.</p></div><details class="prem" open><summary>Como o simulador calcula</summary><ul>'+
  '<li><b>Débito de PIS/COFINS hoje:</b> (preço de venda − ICMS destacado) × alíquota. O ICMS fica fora da base, conforme a decisão do STF sobre a exclusão do ICMS.</li>'+
  '<li><b>Crédito hoje:</b> só em compra de insumo com PIS/COFINS cobrado, sobre o preço da nota sem o ICMS (Lei 14.592/2023). Insumo com alíquota zero não gera crédito, mesmo se marcado, e a tela avisa.</li>'+
  '<li><b>Crédito de CBS:</b> alíquota padrão ou reduzida em 60% (por exemplo, óleos). Insumo com alíquota zero não gera crédito.</li>'+
  '<li><b>Alíquota de saída da CBS:</b> padrão para lanche (NCM 1905.90.90) e reduzida em 60% para pão de forma (NCM 1905.90.10).</li>'+
  '<li><b>Preço sem PIS/COFINS:</b> preço atual menos o débito de PIS/COFINS.</li>'+
  '<li><b>Novo preço com CBS (neutro):</b> o preço que preserva a mesma receita líquida de tributos federais por unidade, já considerando créditos de CBS. A CBS fica por dentro do valor final.</li>'+
  '<li><b>Preço mantido:</b> mostra o ganho ou a perda de margem por unidade se o preço atual for mantido.</li>'+
  '<li>Preços de insumos, volumes e alíquotas de ICMS ficam constantes. O IBS de teste (0,1%) e o crédito presumido de estoque não entram.</li></ul></details>';
}
function field(lbl,grp,k,val,hint){return '<label class="f">'+lbl+'<input type="number" step="any" data-k="'+grp+'.'+k+'" value="'+esc(val)+'"><span class="hint">'+(hint||'')+'</span></label>'}

function viewIns(){
  var rows=S.insumos.map(function(i,ix){return '<tr data-id="'+i.id+'">'+
  '<td><input data-i="nome" value="'+esc(i.nome)+'" aria-label="Nome do insumo"></td>'+
  '<td style="width:70px"><input data-i="un" value="'+esc(i.un)+'" aria-label="Unidade"></td>'+
  '<td class="n" style="width:110px"><input type="number" step="any" data-i="preco" value="'+esc(i.preco)+'" aria-label="Preço de nota"></td>'+
  '<td class="n" style="width:90px"><input type="number" step="any" data-i="icms" value="'+esc(i.icms)+'" aria-label="ICMS da nota"></td>'+
  '<td><select data-i="pcHoje" aria-label="PIS/COFINS hoje"><option value="trib"'+(i.pcHoje==='trib'?' selected':'')+'>Tributado</option><option value="zero"'+(i.pcHoje==='zero'?' selected':'')+'>Alíquota zero</option></select></td>'+
  '<td><select data-i="cbs" aria-label="CBS 2027"><option value="padrao"'+(i.cbs==='padrao'?' selected':'')+'>Padrão</option><option value="red"'+(i.cbs==='red'?' selected':'')+'>Reduzida (Anexo VII)</option><option value="zero"'+(i.cbs==='zero'?' selected':'')+'>Alíquota zero</option></select></td>'+
  '<td><button class="btn del" data-deli="'+i.id+'" aria-label="Excluir insumo">Excluir</button></td></tr>'}).join('');
  return '<h2 class="sec">Cadastro de insumos</h2><p class="sub">Informe o preço de nota por unidade (com ICMS), o ICMS da nota e o tratamento tributário hoje e em 2027. Farinha de trigo e açúcar são alíquota zero nos dois regimes. O óleo de soja passa a ter 60% de redução na CBS.</p>'+
  '<div class="card tw"><table><thead><tr><th>Insumo</th><th>Un.</th><th class="n">Preço de nota (R$)</th><th class="n">ICMS da nota (%)</th><th>PIS/COFINS hoje</th><th>CBS em 2027</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>'+
  '<div class="row" style="margin-top:12px"><button class="btn pri" id="addi">Adicionar insumo</button></div></div>';
}

function viewProd(){
  var cards=S.produtos.map(function(p){
    var insOpts=S.insumos.map(function(i){return '<option value="'+i.id+'">'+esc(i.nome)+' ('+esc(i.un)+')</option>'}).join('');
    var rows=p.receita.map(function(l,ix){
      var ins=S.insumos.find(function(i){return i.id===l.insumoId});
      return '<tr data-l="'+ix+'"><td><select data-l="insumoId" aria-label="Insumo">'+S.insumos.map(function(i){return '<option value="'+i.id+'"'+(i.id===l.insumoId?' selected':'')+'>'+esc(i.nome)+'</option>'}).join('')+'</select></td>'+
      '<td class="n" style="width:110px"><input type="number" step="any" data-l="qtd" value="'+esc(l.qtd)+'" aria-label="Quantidade por unidade"></td>'+
      '<td style="width:50px">'+(ins?esc(ins.un):'')+'</td>'+
      '<td class="n" data-c="cost"></td>'+
      '<td style="text-align:center"><input type="checkbox" data-l="credPC"'+(l.credPC?' checked':'')+' aria-label="Tinha crédito de PIS/COFINS"></td>'+
      '<td style="text-align:center"><input type="checkbox" data-l="credCBS"'+(l.credCBS?' checked':'')+' aria-label="Gera crédito de CBS"></td>'+
      '<td class="n" data-c="cPC"></td><td class="n" data-c="cCBS"></td>'+
      '<td><button class="btn del" data-dell="'+ix+'" aria-label="Remover linha">×</button></td></tr>'}).join('');
    return '<div class="pcard" data-p="'+p.id+'"><div class="phead">'+
    '<label class="f">Produto<input data-p="nome" value="'+esc(p.nome)+'"></label>'+
    '<label class="f">Categoria<select data-p="cat"><option value="forma"'+(p.cat==='forma'?' selected':'')+'>Pão de forma</option><option value="lanche"'+(p.cat==='lanche'?' selected':'')+'>Lanche</option></select></label>'+
    '<label class="f">Preço de venda (R$/un)<input type="number" step="any" data-p="preco" value="'+esc(p.preco)+'"></label>'+
    '<label class="f">ICMS da saída (%)<input type="number" step="any" data-p="icms" value="'+esc(p.icms)+'"></label>'+
    '<label class="f">Volume mensal (un)<input type="number" step="any" data-p="vol" value="'+esc(p.vol)+'"></label>'+
    '<button class="btn del" data-delp="'+p.id+'">Excluir produto</button></div>'+
    '<div class="pbody"><div class="row" style="margin-bottom:8px"><span class="chip '+p.cat+'" data-c="catchip"></span><span class="hint" data-c="catinfo"></span></div>'+
    '<div class="tw"><table><thead><tr><th>Insumo da receita</th><th class="n">Qtd por un.</th><th>Un.</th><th class="n">Custo (R$)</th><th>Tinha crédito PIS/COFINS</th><th>Crédito CBS</th><th class="n">Créd. PIS/COFINS</th><th class="n">Créd. CBS</th><th></th></tr></thead><tbody>'+rows+
    '<tr class="tot"><td>Total por unidade</td><td></td><td></td><td class="n" data-c="tcost"></td><td></td><td></td><td class="n" data-c="tcPC"></td><td class="n" data-c="tcCBS"></td><td></td></tr></tbody></table></div>'+
    '<div data-c="avisos"></div>'+
    '<div class="row" style="margin-top:10px"><button class="btn" data-addl="'+p.id+'">Adicionar insumo à receita</button></div></div></div>'}).join('');
  return '<h2 class="sec">Produtos finais e receitas</h2><p class="sub">Escolha a categoria, informe preço de venda e ICMS, e monte a receita por unidade vendida. Marque se cada insumo tinha crédito de PIS/COFINS hoje e se gera crédito de CBS em 2027.</p>'+cards+
  '<div class="row"><button class="btn pri" id="addp">Adicionar produto</button></div>';
}

function viewSim(){
  var tot={rec0:0,cargaPC:0,cargaCBS:0,rec1:0,dm:0};
  var rows=S.produtos.map(function(p){
    var c=calcProduto(p,S);
    var varP=(c.pNovo/c.pv-1)*100;
    var v=c.vol;
    tot.rec0+=c.pv*v;tot.cargaPC+=c.cargaPC*v;tot.cargaCBS+=c.cargaCBSn*v;tot.rec1+=c.pNovo*v;tot.dm+=c.dMargemKeep*v;
    return '<tr><td style="min-width:170px"><b>'+esc(p.nome)+'</b></td><td><span class="chip '+p.cat+'">'+(p.cat==='forma'?'Pão de forma':'Lanche')+'</span></td>'+
    '<td class="n">'+brl(c.pv)+'</td><td class="n">'+brl(c.semPC)+'</td><td class="n"><b>'+brl(c.pNovo)+'</b></td>'+
    '<td class="n '+(varP>0?'pos':'neg')+'">'+sgn(varP)+'</td>'+
    '<td class="n">'+brl(c.cargaPC)+'</td><td class="n">'+brl(c.cargaCBSn)+'</td>'+
    '<td class="n '+(c.dMargemKeep<0?'pos':'neg')+'">'+(c.dMargemKeep>=0?'+':'−')+brl(Math.abs(c.dMargemKeep))+'</td></tr>'}).join('');
  var first=S.produtos.map(function(p){return {p:p,c:calcProduto(p,S)}});
  var maxP=Math.max.apply(null,first.map(function(x){return Math.max(x.c.pv,isFinite(x.c.pNovo)?x.c.pNovo:0)}).concat([0.01]));
  var bars=first.map(function(x){
    var col=x.p.cat==='forma'?'var(--teal)':'var(--indigo)';
    return '<div style="margin:12px 0"><div style="font-weight:700;font-size:13.5px">'+esc(x.p.nome)+'</div>'+
    '<div class="bar"><span style="width:110px;color:var(--muted)">Preço atual</span><span class="t" style="width:'+(x.c.pv/maxP*60)+'%;background:var(--amber)"></span><b>'+brl(x.c.pv)+'</b></div>'+
    '<div class="bar"><span style="width:110px;color:var(--muted)">Novo (CBS)</span><span class="t" style="width:'+((isFinite(x.c.pNovo)?x.c.pNovo:0)/maxP*60)+'%;background:'+col+'"></span><b>'+brl(x.c.pNovo)+'</b></div></div>'}).join('');
  var dRec=tot.rec1-tot.rec0;
  var pFormaAll=first.filter(function(x){return x.p.cat==='forma'}),pLan=first.filter(function(x){return x.p.cat==='lanche'});
  function avg(a){if(!a.length)return NaN;var s=0,w=0;a.forEach(function(x){s+=(x.c.pNovo/x.c.pv-1)*100*x.c.pv*x.c.vol;w+=x.c.pv*x.c.vol});return w?s/w:NaN}
  return '<h2 class="sec">Simulação: preço sem PIS/COFINS e novo preço com CBS</h2><p class="sub">O novo preço mantém a mesma receita líquida de tributos federais por unidade que o produto tem hoje, já descontando os créditos de CBS dos insumos marcados na receita.</p>'+
  '<div class="kpis">'+
  '<div class="kpi"><div class="l">Pão de forma: variação do preço</div><div class="v" style="color:var(--teal)">'+sgn(avg(pFormaAll))+'</div><div class="s">Média ponderada pela receita</div></div>'+
  '<div class="kpi i"><div class="l">Lanche: variação do preço</div><div class="v" style="color:var(--indigo)">'+sgn(avg(pLan))+'</div><div class="s">Média ponderada pela receita</div></div>'+
  '<div class="kpi a"><div class="l">Carga federal líquida mensal</div><div class="v" style="font-size:19px">'+brl(tot.cargaPC)+' → '+brl(tot.cargaCBS)+'</div><div class="s">PIS/COFINS hoje → CBS ao novo preço</div></div>'+
  '<div class="kpi a"><div class="l">Se o preço atual for mantido</div><div class="v '+(tot.dm<0?'pos':'neg')+'">'+(tot.dm>=0?'+':'−')+brl(Math.abs(tot.dm))+'</div><div class="s">Efeito mensal na margem</div></div></div>'+
  '<div class="card tw"><table><thead><tr><th>Produto</th><th>Categoria</th><th class="n">Preço atual</th><th class="n">Sem PIS/COFINS</th><th class="n">Novo preço c/ CBS</th><th class="n">Variação</th><th class="n">Carga líq. hoje (un)</th><th class="n">Carga líq. CBS (un)</th><th class="n">Δ margem se mantiver o preço (un)</th></tr></thead><tbody>'+rows+
  '<tr class="tot"><td>Total mensal</td><td></td><td class="n">'+brl(tot.rec0)+'</td><td></td><td class="n">'+brl(tot.rec1)+'</td><td class="n">'+sgn(tot.rec0?dRec/tot.rec0*100:NaN)+'</td><td class="n">'+brl(tot.cargaPC)+'</td><td class="n">'+brl(tot.cargaCBS)+'</td><td class="n">'+(tot.dm>=0?'+':'−')+brl(Math.abs(tot.dm))+'</td></tr></tbody></table></div>'+
  '<div class="card"><b>Preço atual × novo preço</b>'+bars+'</div>'+
  '<div class="foot">Os valores por unidade são calculados com os preços de insumos, ICMS e volumes cadastrados. A coluna "Preço mantido" usa o preço atual como se ele fosse mantido em 2027. Veja a aba Parâmetros para as regras de cálculo.</div>';
}

/* ===== Eventos ===== */
function bind(){
  var v=document.getElementById('view');
  v.querySelectorAll('[data-k]').forEach(function(el){
    el.oninput=el.onchange=function(){
      var k=el.dataset.k.split('.')[1];
      if(k==='icmsBase')S.params.icmsBase=el.value==='1';else S.params[k]=num(el.value);
      save();
    }});
  v.querySelectorAll('tr[data-id] [data-i]').forEach(function(el){
    el.oninput=el.onchange=function(){
      var id=el.closest('tr').dataset.id,i=S.insumos.find(function(x){return x.id===id});
      var k=el.dataset.i;i[k]=(k==='preco'||k==='icms')?num(el.value):el.value;save();
    }});
  v.querySelectorAll('[data-deli]').forEach(function(b){b.onclick=function(){
    var id=b.dataset.deli;S.insumos=S.insumos.filter(function(i){return i.id!==id});
    S.produtos.forEach(function(p){p.receita=p.receita.filter(function(l){return l.insumoId!==id})});save();render()}});
  var ai=document.getElementById('addi');
  if(ai)ai.onclick=function(){S.insumos.push({id:uid('i'),nome:'Novo insumo',un:'kg',preco:0,icms:0,pcHoje:'trib',cbs:'padrao'});save();render()};
  v.querySelectorAll('.pcard').forEach(function(card){
    var p=S.produtos.find(function(x){return x.id===card.dataset.p});
    card.querySelectorAll('[data-p]').forEach(function(el){
      el.oninput=el.onchange=function(){
        var k=el.dataset.p;p[k]=(k==='nome'||k==='cat')?el.value:num(el.value);save();
        if(k==='cat'){var ch=card.querySelector('[data-c=catchip]');ch.className='chip '+p.cat}
        refreshCard(card,p)}});
    card.querySelectorAll('tr[data-l]').forEach(function(tr){
      var l=p.receita[+tr.dataset.l];
      tr.querySelectorAll('[data-l]').forEach(function(el){
        el.oninput=el.onchange=function(){
          var k=el.dataset.l;
          if(k==='credPC'||k==='credCBS')l[k]=el.checked;else if(k==='qtd')l[k]=num(el.value);else l[k]=el.value;
          save();if(k==='insumoId'){render()}else refreshCard(card,p)}});
    });
    card.querySelectorAll('[data-dell]').forEach(function(b){b.onclick=function(){p.receita.splice(+b.dataset.dell,1);save();render()}});
    var al=card.querySelector('[data-addl]');
    if(al)al.onclick=function(){var i=S.insumos[0];if(!i)return;p.receita.push({insumoId:i.id,qtd:0,credPC:i.pcHoje==='trib',credCBS:i.cbs!=='zero'});save();render()};
    var dp=card.querySelector('[data-delp]');
    if(dp)dp.onclick=function(){S.produtos=S.produtos.filter(function(x){return x.id!==p.id});save();render()};
    refreshCard(card,p);
  });
  var ap=document.getElementById('addp');
  if(ap)ap.onclick=function(){S.produtos.push({id:uid('p'),nome:'Novo produto',cat:'forma',preco:0,icms:12,vol:0,receita:[]});save();render()};
  var ex=document.getElementById('exp');
  if(ex){
    var box=document.getElementById('jsonbox'),go=document.getElementById('impgo'),msg=document.getElementById('jmsg');
    ex.onclick=function(){box.style.display='block';go.style.display='none';box.value=JSON.stringify(S,null,1);box.select();
      try{navigator.clipboard.writeText(box.value).then(function(){msg.textContent='Copiado.'},function(){msg.textContent='Selecione o texto e copie.'})}catch(e){msg.textContent='Selecione o texto e copie.'}};
    document.getElementById('imp').onclick=function(){box.style.display='block';go.style.display='inline-block';box.value='';msg.textContent='Cole o JSON e clique em Aplicar.'};
    go.onclick=function(){try{var o=JSON.parse(box.value);if(!o.params||!o.insumos||!o.produtos)throw 0;S=o;save();msg.textContent='Dados aplicados.';}catch(e){msg.textContent='JSON inválido.'}};
    document.getElementById('rst').onclick=function(){S=seed();save();render()};
  }
}
function refreshCard(card,p){
  var c=calcProduto(p,S);
  card.querySelectorAll('tr[data-l]').forEach(function(tr,ix){
    var r=c.linhas[ix];if(!r)return;
    tr.querySelector('[data-c=cost]').textContent=n2(r.cost,3);
    tr.querySelector('[data-c=cPC]').textContent=n2(r.credPC,3);
    tr.querySelector('[data-c=cCBS]').textContent=n2(r.credCBS,3);
  });
  card.querySelector('[data-c=tcost]').textContent=n2(c.cost,3);
  card.querySelector('[data-c=tcPC]').textContent=n2(c.credPC,3);
  card.querySelector('[data-c=tcCBS]').textContent=n2(c.credCBS,3);
  card.querySelector('[data-c=catchip]').textContent=p.cat==='forma'?'Pão de forma (NCM 1905.90.10)':'Lanche (NCM 1905.90.90)';
  card.querySelector('[data-c=catinfo]').textContent='CBS de saída: '+pct(c.rs*100,2)+'. Hoje: PIS/COFINS de '+pct(S.params.pc,2)+'. Margem de insumos: '+brl(c.pv-c.cost)+' por unidade (antes de impostos de saída).';
  card.querySelector('[data-c=avisos]').innerHTML=c.avisos.map(function(a){return '<div class="warnbox">'+esc(a)+'</div>'}).join('');
}
renderTabs();render();initStorage();
