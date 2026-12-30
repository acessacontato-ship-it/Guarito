/* Barra da janela no app do Windows: minimizar, maximizar, fechar e arrastar.
   O programa (0.7 em diante) abre a janela sem a moldura do sistema e avisa com __gWin.barra. Quando a barra está
   desenhada, a página responde "pronta"; sem essa resposta o programa devolve a moldura do Windows. */
(function(){
"use strict";
var w=window.__gWin, inv=window.__gInv, raiz=document.documentElement, app=document.getElementById("app");
if(!w||!w.barra||w.janela!=="principal"||!inv||!app)return;
raiz.classList.add("comBarra");
var pede=function(a){return inv("janela",{acao:a}).then(function(max){raiz.classList.toggle("maximizada",!!max)}).catch(function(){})};
var svg=function(d,c){return '<svg viewBox="0 0 24 24" aria-hidden="true"'+(c?' class="'+c+'"':"")+">"+d+"</svg>"};
var b=document.createElement("div");b.className="barra glass";
b.innerHTML='<img src="icones/icone-192.png" alt=""><b>Guarito</b>'+
  '<button type="button" data-j="minimizar" aria-label="Minimizar" title="Minimizar">'+svg('<path d="M6 12h12"/>')+"</button>"+
  '<button type="button" data-j="maximizar" aria-label="Maximizar ou restaurar" title="Maximizar ou restaurar">'+
    svg('<rect x="6" y="6" width="12" height="12" rx="3.6"/>',"cresce")+svg('<rect x="5" y="8.6" width="10.4" height="10.4" rx="3.2"/><path d="M9 5.2h6.4a3.6 3.6 0 0 1 3.6 3.6V15"/>',"volta")+"</button>"+
  '<button type="button" class="bfecha" data-j="fechar" aria-label="Fechar" title="Fechar">'+svg('<path d="M7 7l10 10M17 7L7 17"/>')+"</button>";
app.appendChild(b);
b.addEventListener("click",function(e){var k=e.target.closest("[data-j]");if(k){k.blur();pede(k.dataset.j)}});
// segurar a barra arrasta; dois cliques aumentam ou devolvem o tamanho (igual às janelas do Windows)
b.addEventListener("mousedown",function(e){if(e.button||e.target.closest("[data-j]"))return;e.preventDefault();
  if(document.activeElement&&document.activeElement!==document.body)document.activeElement.blur();
  pede(e.detail===2?"maximizar":"arrastar")});
var t=0;addEventListener("resize",function(){clearTimeout(t);t=setTimeout(function(){pede("estado")},120)});
addEventListener("focus",function(){raiz.classList.remove("semFoco")});
addEventListener("blur",function(){raiz.classList.add("semFoco")});
pede("pronta");
})();
