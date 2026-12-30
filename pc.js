/* Guarito no computador (mouse): dois desenhos, escolhidos pelo tamanho da janela.
   - Tela cheia (.pcg): menu fixo à esquerda, Guarito no palco, folha com largura de leitura e a coluna "Hoje" à direita.
   - Compacto (.pcc): Guarito pequeno no alto, o dia logo abaixo e as áreas em abas, tudo à mão numa janela pequena.
   No celular, no tablet e na bolinha nada disto entra: PC.layout devolve false e vale o desenho de sempre (layout, no index.html).
   Usa o que o index.html já tem (G, openArea, tasks, IC...). */
(function(){
"use strict";
var raiz=document.documentElement, w=window.__gWin;
var ligado=!window.__gBolinha&&!window.GuaritoNative&&((w&&w.janela==="principal")||matchMedia("(hover:hover) and (pointer:fine)").matches);
var PC=window.PC={on:ligado,modo:"",layout:function(){return false},pinta:function(){}};
if(!ligado)return;
raiz.classList.add("pc");

var LARGURA=880, FOLGA=12, rail, tabs, dia, sig={};
var NOMES={dia:"Checklist do dia",resumo:"Resumo do dia",agenda:"Agenda",email:"E-mails",contas:"Contas",musica:"Música",equipe:"Equipe",decor:"Decorar",ajustes:"Ajustes"};
var CASA='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.200 12 4.500l8 6.700V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M9.500 20v-5.500h5V20"/></svg>';
// largura de leitura de cada folha: linha comprida demais cansa e deixa buraco no meio
var LARG={agenda:700,email:680,decor:440,chat:640,resumo:460,musica:560,equipe:560};

function cria(){
  if(rail)return;
  rail=document.createElement("nav");rail.id="pcRail";rail.className="glass";rail.setAttribute("aria-label","Telas do Guarito");
  tabs=document.createElement("nav");tabs.id="pcTabs";tabs.className="glass";tabs.setAttribute("aria-label","Telas do Guarito");
  dia=document.createElement("aside");dia.id="pcDia";dia.className="glass";dia.setAttribute("aria-label","Seu dia");
  app.append(rail,tabs,dia)}
function por(el,html){if(sig[el.id]===html)return;sig[el.id]=html;var s=el.scrollTop;el.innerHTML=html;el.scrollTop=s}
var nome=function(k){return NOMES[k]||esc(AREAS[k].name)};
var cor=function(k){return "--c:var(--"+k+")"};

PC.layout=function(dur){
  var W=app.clientWidth,H=app.clientHeight,k=openArea,grande=W>=LARGURA;
  // antes de entrar, no primeiro acesso, decorando na janela pequena e em janela muito baixa vale o desenho de sempre
  var modo=!real||!areas.length||k==="inicio"||H<(grande?500:470)||(k==="decor"&&!grande)?"":grande?"g":"c";
  app.classList.toggle("pcg",modo==="g");app.classList.toggle("pcc",modo==="c");
  var trocou=PC.modo!==modo;PC.modo=modo;
  if(!modo)return false;
  cria();
  var topo=BARRA||8,v=function(n,x){app.style.setProperty(n,typeof x==="number"?x+"px":x)},S,feet,cx,cy,g;
  if(modo==="g"){
    var largo=W>=1180,rw=largo?204:60,esq=FOLGA+rw+FOLGA,dw=W>=1700?352:W>=1180?312:280;
    var comDia=k!=="dia"&&k!=="decor"&&(!k||W>=1640),ladoDia=comDia?dw+FOLGA:0,livre=W-esq-FOLGA-ladoDia;
    var lista=k in AREAS||["dia","agenda","contas"].includes(k)||(k==="email"&&openMail==null&&openNovo==null);
    // monitor bem largo: as listas já abrem em duas colunas, sem precisar ampliar
    var duas=lista&&livre>=1400,amplo=!!k&&k!=="decor"&&k!=="resumo"&&(amploOn||duas);
    var pw=amplo?(amploOn?Math.min(livre-190,1240):960):Math.min(LARG[k]||600,livre-300);
    pw=Math.max(380,pw);
    var panel=(k?pw+FOLGA:0)+ladoDia,palco=W-esq-panel-FOLGA,apertado=!!k&&palco<430;
    cx=esq+palco/2;
    S=Math.max(140,Math.min(palco*.86,H*.42,350));feet=apertado?H-64:Math.min(H-(k?96:190),H*.72);cy=feet-S*.445;
    g={W:W,H:H,S:S,cx:cx,cy:cy,desk:true,panel:panel,mini:false,sheetTop:topo+8,amplo:amplo,esq:esq,meia:palco/2};
    app.classList.toggle("railfino",!largo);app.classList.toggle("apertado",apertado);app.classList.toggle("comdia",comDia);
    v("--rw",rw);v("--esq",esq);v("--dw",dw);v("--sr",FOLGA+ladoDia);v("--pw",pw);v("--panel",panel);
    v("--dkx",k?W-FOLGA-ladoDia-pw/2:cx);v("--dkw",k?pw:Math.min(560,palco-32));
    app.classList.toggle("amplo",amplo);
    $("#sheetIn").classList.toggle("c2",amplo&&pw>=720&&lista)
  }else{
    var alto=H<640?74:92;
    S=H<640?124:150;cx=60;feet=topo+alto-6;cy=feet-S*.445;
    g={W:W,H:H,S:S,cx:cx,cy:cy,desk:true,panel:0,mini:false,sheetTop:topo+alto+6,amplo:false,esq:0,meia:0,fixo:true};
    app.classList.remove("amplo","apertado","comdia");$("#sheetIn").classList.remove("c2");
    v("--topo",topo);v("--alto",alto);v("--panel",0);v("--dkx",W/2);v("--dkw",W-20)}
  G=g;
  if(Z!==1){Z=1;app.style.zoom=""}
  v("--st",g.sheetTop);v("--S",S);v("--cx",cx);v("--cy",cy);
  // no compacto o chão sai da janela: a linha do horizonte passaria no meio da saudação
  v("--hz",modo==="c"?H+H*.05+40:cy+S*.27);
  v("--hy",Math.max(topo+140,cy+S*.445-S*.75*.557-70));
  app.classList.toggle("desk",modo==="g");
  app.classList.toggle("mini",false);app.classList.toggle("tiny",false);app.classList.toggle("peek",false);
  app.classList.toggle("short",modo==="c"&&H<620);app.classList.toggle("narrow",modo==="c"&&W<430);
  if(flags.has("peek"))flag("peek",false);
  placeMascot(dur);
  if(trocou)PC.pinta();
  return true};

/* ---------- menu fixo e abas ---------- */
function pintaMenu(){
  var A=Object.keys(AREAS),b=function(k){
    var n=k==="dia"?tasks.filter(function(t){return !t.d&&noDia(t,0)}).length:k==="resumo"?cards().filter(function(x){return !x.end&&!seenCards.has(x.id)}).length:badgeN(k);
    return '<button class="pcr" data-open="'+k+'" style="'+cor(k)+'" title="'+nome(k)+'"'+(openArea===k?' aria-current="page"':"")+'><span class="ri">'+IC[k]+'</span><span class="rn">'+nome(k)+"</span>"+(n?"<em>"+(n>99?"99+":n)+"</em>":"")+"</button>"};
  por(rail,'<button class="pcr" data-pcinicio style="--c:var(--ink)" title="Início"'+(openArea?"":' aria-current="page"')+'><span class="ri">'+CASA+'</span><span class="rn">Início</span></button>'+
    b("dia")+b("resumo")+"<hr>"+A.map(b).join("")+"<hr>"+["agenda","email","contas"].map(b).join("")+"<hr>"+["musica","equipe"].map(b).join("")+'<span class="rf"></span>'+["decor","ajustes"].map(b).join(""));
  // no compacto: hoje, as áreas, agenda e e-mails; o resto está no botão do menu
  var t=function(k){var n=badgeN(k),a=openArea===k;
    return '<button class="pct" data-open="'+k+'" style="'+cor(k)+'" title="'+nome(k)+'" aria-label="'+nome(k)+(n?", "+n:"")+'"'+(a?' aria-current="page"':"")+'><span class="ri">'+IC[k]+(n?"<i></i>":"")+"</span>"+(a?"<b>"+nome(k)+"</b>":"")+"</button>"};
  por(tabs,'<button class="pct" data-pcinicio style="--c:var(--ink)" title="Hoje" aria-label="Hoje"'+(openArea?"":' aria-current="page"')+'><span class="ri">'+CASA+"</span>"+(openArea?"":"<b>Hoje</b>")+"</button>"+A.map(t).join("")+t("agenda")+t("email"))}

/* ---------- a coluna "Hoje" ---------- */
function pintaDia(){
  var bloco=function(k,tit,n,corpo){return corpo?'<section class="ds"><button class="dh" data-open="'+k+'"><b>'+tit+"</b>"+(n?"<small>"+n+"</small>":"")+"</button>"+corpo+"</section>":""};
  var doDia=tasks.filter(function(t){return noDia(t,0)}),abertas=doDia.filter(function(t){return !t.d}).sort(function(a,b){return (a.due==null?99:a.due)-(b.due==null?99:b.due)}),feitas=doDia.length-abertas.length,MAX=9;
  var linha=function(t){var a=t.due<0?'<span class="atr">atrasada</span>':"";
    return '<button class="dt" role="checkbox" aria-checked="false" data-t="'+t.id+'" style="'+cor(t.a)+'"><span class="bx">'+IC.check+'</span><span class="tx">'+esc(t.t)+"</span>"+a+'<span class="da">'+esc(AREAS[t.a].name)+"</span></button>"};
  var tar=abertas.slice(0,MAX).map(linha).join("")+(abertas.length>MAX?'<button class="dmais" data-open="dia">Ver mais '+(abertas.length-MAX)+"</button>":"");
  if(!abertas.length)tar='<p class="dv">'+(feitas?"Tudo feito por hoje.":"Nenhuma tarefa para hoje.")+"</p>";
  var evs=events.filter(function(e){return e.d>=0&&e.d<=6}).sort(function(a,b){return a.d-b.d||String(a.t).localeCompare(String(b.t))}).slice(0,4);
  var ag=evs.map(function(e){return '<button class="de" data-open="agenda" style="'+cor(e.a)+'"><span class="dq">'+(e.d===0?"hoje":e.d===1?"amanhã":wd(at(e.d)))+" <b>"+esc(e.t||"")+'</b></span><span class="tx">'+esc(e.title)+"</span></button>"}).join("");
  var nl=mails.filter(function(m){return m.unread}),em=nl.slice(0,3).map(function(m){return '<button class="dm" data-gomail="'+m.id+'"><b>'+esc(m.from)+"</b><span>"+esc(m.subj)+"</span></button>"}).join("");
  var ct=billsDue().filter(function(x){return x.due<=7}).sort(function(a,b){return a.due-b.due}).slice(0,3).map(function(x){return '<button class="dc" data-open="contas"><span class="tx">'+esc(x.name)+"</span><small>"+dueTxt(x.due)+"</small><b>"+brl(x.val)+"</b></button>"}).join("");
  por(dia,'<div class="din">'+bloco("dia","Hoje",doDia.length?feitas+" de "+doDia.length+" feitas":"",tar)+bloco("agenda","Próximos compromissos","",ag)+bloco("contas","Contas da semana","",ct)+bloco("email","E-mails",nl.length?nl.length+" sem ler":"",em)+"</div>")}

PC.pinta=function(){if(!PC.modo||!rail)return;pintaMenu();pintaDia()};
document.addEventListener("click",function(e){if(e.target.closest&&e.target.closest("[data-pcinicio]")&&openArea)closeSheet()});
})();
