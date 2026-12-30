/* Vidro Cristal: escolha da pessoa, letra que acompanha o fundo e beiradas que curvam a imagem.
   A receita das cores está em vidro.css. Nada daqui sai do aparelho. */
(function(){
"use strict";
var raiz=document.documentElement, CH="guarito-vidro", PADRAO=10, cfg={estilo:"cristal",branco:PADRAO};
try{var g=JSON.parse(localStorage.getItem(CH)||"null");if(g){if(g.estilo==="antes")cfg.estilo="antes";if(g.branco>=0&&g.branco<=100)cfg.branco=+g.branco}}catch(e){}
var bolinha=raiz.classList.contains("bolinha"), solido=matchMedia("(prefers-reduced-transparency: reduce)");
var ligado=function(){return cfg.estilo==="cristal"&&!bolinha&&!solido.matches};
function veste(){raiz.classList.toggle("cristal",ligado());raiz.style.setProperty("--vb",cfg.branco/100)}
veste();

/* ---------- cor atrás do vidro ---------- */
// claridade percebida, de 0 (preto) a 1 (branco)
function claridade(c){return .2126*Math.pow(c[0]/255,2.2)+.7152*Math.pow(c[1]/255,2.2)+.0722*Math.pow(c[2]/255,2.2)}
function cobre(b,c,a){return [0,1,2].map(function(i){return b[i]*(1-a)+c[i]*a})}
// a folga entre os dois limites evita que a letra fique trocando sem parar
function pedeClara(luz,jaClara){return luz<(jaClara?.23:.19)}
function cor(t){var n=String(t).match(/[\d.]+/g);return n&&n.length>2?{c:n.slice(0,3).map(Number),a:n[3]==null?1:+n[3]}:null}
function degrade(txt){var r=[],m,re=/(rgba?\([^)]*\))\s*([\d.]+)?%?/g;while((m=re.exec(txt)))r.push({c:cor(m[1]).c,a:cor(m[1]).a,p:m[2]==null?null:m[2]/100});
  r.forEach(function(x,i){if(x.p==null)x.p=r.length>1?i/(r.length-1):0});return r}
function noPonto(d,p){if(p<=d[0].p)return d[0].c;for(var i=1;i<d.length;i++)if(p<=d[i].p)return cobre(d[i-1].c,d[i].c,(p-d[i-1].p)/((d[i].p-d[i-1].p)||1));return d[d.length-1].c}
var PISO={madeira:[240,214,186],marmore:[247,241,250],veludo:[224,95,159]};
var app, sky, folha, dentro;
function caixaCena(){
  var H=app.clientHeight||1,W=app.clientWidth||1,s=getComputedStyle(app),est=getComputedStyle(sky),d=degrade(est.backgroundImage==="none"?"":est.backgroundImage);
  if(!d.length)d=[{c:(cor(est.backgroundColor)||{c:[128,128,128]}).c,p:0}];
  var b=["--b1","--b2","--b3"].map(function(n){var h=s.getPropertyValue(n).trim();return /^#[0-9a-f]{6}$/i.test(h)?[1,3,5].map(function(i){return parseInt(h.substr(i,2),16)}):null});
  var hz=parseFloat(s.getPropertyValue("--hz"))||H*.6, cx=parseFloat(s.getPropertyValue("--cx"))||W/2, chaos=[];
  document.querySelectorAll(".cena .chao").forEach(function(c){if(!c.offsetHeight)return;var e=getComputedStyle(c),g=/linear-gradient/.test(e.backgroundImage)?degrade(e.backgroundImage):[],k=/brightness\(([\d.]+)/.exec(e.filter);
    if(!g.length){var f=cor(e.backgroundColor);if(!f||!f.a)return;g=[{c:f.c,p:0}]}
    chaos.push({g:g,h:c.offsetHeight,k:k?+k[1]:1})});
  var fl=document.getElementById("floor"),tipo=fl&&fl.offsetHeight?fl.dataset.f:"nenhum";
  // manchas de luz do céu: centro, tamanho e força aproximados do CSS (.glow)
  var M=[[.18,.27,.3,.22,.38],[.83,.58,.33,.24,.42],[.44,.9,.34,.2,.34]];
  return function(x,y){var c=noPonto(d,y/H);
    M.forEach(function(m,i){if(!b[i])return;var q=Math.hypot((x/W-m[0])/m[2],(y/H-m[1])/m[3]);if(q<1.3)c=cobre(c,b[i],m[4]*(1-q/1.3))});
    chaos.forEach(function(o){var t=hz-H*.03;if(y>t)c=noPonto(o.g,(y-t)/o.h).map(function(v){return v*o.k})});
    if(y>hz&&tipo!=="nenhum"){var q=(y-hz)/(H-hz);
      c=PISO[tipo]||(tipo==="vidro"?cobre(c,[255,255,255],q<.34?.4-.26*q/.34:.14-.11*(q-.34)/.66):c);
      // clarão no começo do piso, embaixo do bicho
      c=cobre(c,[255,255,255],.4*Math.max(0,1-(y-hz)/84)*Math.max(0,1-Math.abs(x-cx)/(W*.42)))}
    return c}}

/* ---------- letra branca ou escura ---------- */
// as mesmas transparências de vidro.css, somadas ao branco escolhido (--vb)
var VEU={barra:function(v){return v*.6},folha:function(v){return .02+v*.88},cartao:function(v){return .08+v*.86}}, REFORCO=1.1;
var SOLTOS="#today,.calbtn,.eqfaixa,.hchip.glass,.upd,.decobar,.menubtn,.ask,.barra,.pcr,.pct", marcados=new Set(), parado=true, quadro=0, espera=0, ultima=0;
// desce até blocos baixos, porque uma folha alta passa por mais de uma cor do cenário
function blocos(el,fora){
  for(var i=0;i<el.children.length;i++){var k=el.children[i];
    if(k.hidden||k.namespaceURI!==raiz.namespaceURI||k.classList.contains("ajpill")||k.classList.contains("glyph"))continue;
    var r=k.getBoundingClientRect(),temTexto=false;
    if(getComputedStyle(k).display!=="contents"){
      if(!r.width||!r.height)continue;
      for(var n=k.firstChild;n;n=n.nextSibling)if(n.nodeType===3&&n.nodeValue.trim()){temTexto=true;break}
      if(r.height<=130||temTexto||!k.children.length){fora.push([k,r]);continue}}
    blocos(k,fora)}
  return fora}
function confere(){
  quadro=0;ultima=performance.now();if(parado||!app)return;
  var ve=caixaCena(),H=app.clientHeight,W=app.clientWidth,vb=cfg.branco/100,noite=/^(noite|luar|telhadon)$/.test(app.dataset.atmo||""),tinta=noite?[26,23,62]:[255,255,255];
  // em telas grandes e tablets o app inteiro é ampliado (zoom): as medidas voltam para a escala dele
  var quadroApp=app.getBoundingClientRect(),z=quadroApp.height/H||1,lista=[],ab=app.classList.contains("open"),dy=0;
  document.querySelectorAll(SOLTOS).forEach(function(e){var r=e.getBoundingClientRect();if(r.width)lista.push([e,r,e.id==="today"?0:VEU.barra(vb),0])});
  var hoje=document.getElementById("pcDia");if(hoje&&hoje.offsetWidth&&getComputedStyle(hoje).visibility!=="hidden")blocos(hoje,[]).forEach(function(p){lista.push([p[0],p[1],VEU.folha(vb),0])});
  if(ab){
    // a folha entra deslizando: vale o lugar onde ela vai parar
    dy=(folha.getBoundingClientRect().top-quadroApp.top)/z-folha.offsetTop;
    var resumo=app.classList.contains("resumo"),base=resumo?VEU.cartao(vb):VEU.folha(vb);
    blocos(dentro,[]).forEach(function(p){lista.push([p[0],p[1],base,dy])})}
  var novo=new Map();
  lista.forEach(function(p){var r=p[1],t=(r.top-quadroApp.top)/z-p[3],h=r.height/z,m=[0,0,0],n=0;
    if(t>H+80||t+h<-80)return;
    for(var i=0;i<3;i++)for(var j=0;j<2;j++){var c=ve(Math.min(W,Math.max(0,(r.left+r.width*(.15+.35*i))/z)),t+h*(.3+.4*j));m=[m[0]+c[0],m[1]+c[1],m[2]+c[2]];n++}
    m=m.map(function(v){return v/n});
    // o vidro também reforça as cores (saturate do CSS), o que clareia roxos e azuis
    if(p[2]){var g=.213*m[0]+.715*m[1]+.072*m[2];m=m.map(function(v){return Math.max(0,Math.min(255,g+(v-g)*REFORCO))})}
    m=cobre(m,tinta,Math.min(1,p[2]));
    if(p[0].closest(".cardy,.task,.bill,.fdrow,.eqcl,.evadd,.ev,.mail,.add,.composer,.acct,.preset"))m=cobre(m,[255,255,255],p[0].closest(".evadd,.add,.composer")?.2:.1);
    novo.set(p[0],pedeClara(claridade(m),p[0].dataset.letra==="clara")?"clara":"escura")});
  marcados.forEach(function(e){if(!novo.has(e)){delete e.dataset.letra;marcados.delete(e)}});
  novo.forEach(function(v,e){if(e.dataset.letra!==v)e.dataset.letra=v;marcados.add(e)})}
// no máximo umas 8 vezes por segundo, sempre com uma última conferida no fim
function pede(){if(parado||quadro||espera)return;var f=120-(performance.now()-ultima);
  if(f<=0)quadro=requestAnimationFrame(confere);else espera=setTimeout(function(){espera=0;quadro=requestAnimationFrame(confere)},f)}

/* ---------- beiradas que curvam a imagem (só Chromium no computador; no celular pesaria na rolagem) ---------- */
var NS="http://www.w3.org/2000/svg", olhos=[], num=0;
var curva=function(){var u=navigator.userAgentData;return !!u&&u.brands.some(function(b){return b.brand==="Chromium"})&&!matchMedia("(hover: none) and (pointer: coarse)").matches};
function no(n,a){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);return e}
// cinza neutro no meio (não mexe) e cor só na beirada (puxa a imagem para dentro)
function mapa(w,h,raio){
  var t=document.createElement("canvas"),x=t.getContext("2d"),be=Math.min(20,h/3);t.width=w;t.height=h;var im=x.createImageData(w,h),d=im.data;
  for(var j=0;j<h;j++)for(var i=0;i<w;i++){
    var px=i+.5-w/2,py=j+.5-h/2,qx=Math.abs(px)-(w/2-raio),qy=Math.abs(py)-(h/2-raio),ox=Math.max(qx,0),oy=Math.max(qy,0),s=Math.hypot(ox,oy);
    var de=raio-s-Math.min(Math.max(qx,qy),0),nx=s?ox/s:qx>qy?1:0,ny=s?oy/s:qx>qy?0:1,q=Math.max(0,1-Math.max(0,de)/be),o=(j*w+i)*4;
    d[o]=128-Math.sign(px)*nx*q*q*127;d[o+1]=128-Math.sign(py)*ny*q*q*127;d[o+2]=128;d[o+3]=255}
  x.putImageData(im,0,0);return t.toDataURL()}
function refrata(p,forca){
  if(!p)return;var id="gvidro"+(++num),svg=no("svg",{width:0,height:0,"aria-hidden":"true"}),med="",t=0;svg.style.position="absolute";document.body.append(svg);
  var tira=function(){med="";p.removeAttribute("data-refrata");p.style.removeProperty("--refracao")};
  var monta=function(){var w=Math.round(p.offsetWidth),h=Math.round(p.offsetHeight);if(!w||!h)return;
    var f=no("filter",{id:id,x:0,y:0,width:w,height:h,filterUnits:"userSpaceOnUse","color-interpolation-filters":"sRGB"});
    f.append(no("feImage",{href:mapa(w,h,Math.min(w/2,h/2,parseFloat(getComputedStyle(p).borderTopLeftRadius)||0)),x:0,y:0,width:w,height:h,result:"m"}),
      no("feDisplacementMap",{"in":"SourceGraphic",in2:"m",scale:forca,xChannelSelector:"R",yChannelSelector:"G"}));
    svg.replaceChildren(f);med=w+"x"+h;p.style.setProperty("--refracao","url(#"+id+")");p.setAttribute("data-refrata","")};
  // mudando de tamanho fica só o desfoque; o mapa antigo não cobriria a parte nova
  var o=new ResizeObserver(function(){if(med===Math.round(p.offsetWidth)+"x"+Math.round(p.offsetHeight))return;tira();clearTimeout(t);t=setTimeout(monta,180)});
  o.observe(p);olhos.push(function(){o.disconnect();clearTimeout(t);svg.remove();tira()})}

/* ---------- liga e desliga ---------- */
var olho=null, EV=["scroll","resize","transitionend","animationend"];
function liga(){
  app=document.getElementById("app");if(!app)return;sky=app.querySelector(".sky");folha=document.getElementById("sheet");dentro=document.getElementById("sheetIn");
  if(ligado()&&parado){parado=false;
    olho=new MutationObserver(pede);
    // só o que muda o fundo ou o conteúdo da folha; o bicho se mexe o tempo todo e não entra
    olho.observe(app,{attributes:true,attributeFilter:["class","data-atmo"]});
    [dentro,document.getElementById("hello"),document.getElementById("floor")].forEach(function(e){if(e)olho.observe(e,{childList:true,subtree:true,attributes:true,attributeFilter:["hidden","aria-pressed","aria-selected","data-f"]})});
    EV.forEach(function(n){addEventListener(n,pede,{capture:true,passive:true})});
    if(curva()){refrata(folha,44);refrata(document.getElementById("chatForm"),30);refrata(app.querySelector(".calbtn"),22);refrata(document.getElementById("menuBtn"),24)}
    pede()}
  else if(!ligado()&&!parado){parado=true;olho.disconnect();cancelAnimationFrame(quadro);clearTimeout(espera);quadro=espera=0;
    EV.forEach(function(n){removeEventListener(n,pede,{capture:true})});olhos.splice(0).forEach(function(f){f()});
    marcados.forEach(function(e){delete e.dataset.letra});marcados.clear()}}
function muda(){veste();liga();pede();try{localStorage.setItem(CH,JSON.stringify(cfg))}catch(e){}}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",liga);else liga();
solido.addEventListener("change",function(){veste();liga()});

window.vidroCartao=function(){
  if(bolinha||solido.matches)return "";
  var b=function(k,n){return '<button data-vidro="'+k+'" aria-pressed="'+(cfg.estilo===k)+'">'+n+"</button>"};
  return '<div class="aj cardy"><span class="label">Vidro</span><div class="seg" role="group" aria-label="Vidro">'+b("cristal","Cristal")+b("antes","Clássico")+"</div>"+
    (cfg.estilo==="cristal"?'<label class="vdreg"><span>Branco no vidro <output id="vdN">'+cfg.branco+'%</output></span><input class="rg" type="range" min="0" max="100" step="5" value="'+cfg.branco+'" data-vidrobranco></label>':"")+"</div>"};
document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("[data-vidro]");if(!b||cfg.estilo===b.dataset.vidro)return;
  cfg.estilo=b.dataset.vidro;muda();var c=b.closest(".aj");if(c)c.outerHTML=window.vidroCartao()});
document.addEventListener("input",function(e){if(!e.target.matches||!e.target.matches("[data-vidrobranco]"))return;
  cfg.branco=+e.target.value;muda();var n=document.getElementById("vdN");if(n)n.textContent=cfg.branco+"%"});
})();
