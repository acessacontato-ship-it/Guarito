// Leitura do Gmail (somente leitura) para as contas que cada pessoa conectar.
// Aqui ficam as partes sem rede nem banco, para poderem ser testadas à parte; os pedidos em si estão em index.js.
const crypto = require("crypto");

const ESCOPO = "https://www.googleapis.com/auth/gmail.readonly";
const MAX_CONTAS = 6; // contas de e-mail por pessoa
const sha = t => crypto.createHash("sha256").update(String(t)).digest("hex");
const idConta = email => "c" + sha(String(email).trim().toLowerCase()).slice(0, 16);
const idEstado = estado => sha("estado:" + estado);
const novoEstado = () => crypto.randomBytes(32).toString("base64url");

// O token de acesso prolongado fica cifrado no banco; a chave sai do segredo do cliente Google, que só o servidor tem.
const chave = segredo => Buffer.from(crypto.hkdfSync("sha256", Buffer.from(String(segredo)), Buffer.from("guarito-gmail"), Buffer.from("token"), 32));
function cifrar(texto, segredo) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", chave(segredo), iv);
  const ct = Buffer.concat([c.update(String(texto), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}
function decifrar(pacote, segredo) {
  const b = Buffer.from(String(pacote), "base64url"), d = crypto.createDecipheriv("aes-256-gcm", chave(segredo), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

function urlAutorizacao({ clientId, retorno, estado }) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: retorno, response_type: "code", scope: ESCOPO, access_type: "offline", prompt: "consent select_account", include_granted_scopes: "false", state: estado });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + q;
}

// ----- mensagens -----
const de64 = s => Buffer.from(String(s || ""), "base64url").toString("utf8");
// Entidades de HTML (&zwnj; &nbsp; &aacute; &#8204; &#x200c;) viram o caractere de verdade, também no texto puro: muita loja manda assim.
const NOMES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", zwnj: "", zwj: "", shy: "", lrm: "", rlm: "", ensp: " ", emsp: " ", thinsp: " ", ndash: "–", mdash: "—",
  hellip: "…", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", deg: "°", ordm: "º", ordf: "ª", euro: "€", iexcl: "¡", iquest: "¿", times: "×", rarr: "→", larr: "←" };
const ACENTO = { acute: "́", grave: "̀", circ: "̂", tilde: "̃", uml: "̈", cedil: "̧" };
const ponto = n => { try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " "; } catch (e) { return " "; } };
const entidades = t => String(t)
  .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => ponto(parseInt(h, 16))).replace(/&#(\d{1,7});/g, (_, n) => ponto(+n))
  .replace(/&([a-zA-Z])(acute|grave|circ|tilde|uml|cedil);/g, (_, l, a) => (l + ACENTO[a]).normalize("NFC"))
  .replace(/&([a-zA-Z]{2,8});/g, (m, n) => (n in NOMES ? NOMES[n] : n.toLowerCase() in NOMES ? NOMES[n.toLowerCase()] : m));
const semTags = h => String(h).replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ");
// Tira o que não se vê (caracteres de largura zero que as lojas usam para encher a prévia), encurta endereços enormes e junta espaços.
const arrumar = t => entidades(t).replace(/\r/g, "")
  .replace(/[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁤︀-️﻿]/g, "")
  .replace(/[\t  -   　]/g, " ")
  .replace(/(https?:\/\/[^\s/<>()\[\]"']+)\/[^\s<>()\[\]"']{48,}/gi, "$1/…")
  .replace(/ {2,}/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
function achar(parte, tipo, nivel = 0) {
  if (!parte || nivel > 8) return "";
  if (parte.mimeType === tipo && parte.body && parte.body.data && !(parte.filename || "")) return de64(parte.body.data);
  for (const p of parte.parts || []) { const t = achar(p, tipo, nivel + 1); if (t) return t; }
  return "";
}
function textoDe(payload, max = 2500) {
  const puro = achar(payload, "text/plain"), t = puro.trim() ? puro : semTags(achar(payload, "text/html"));
  return arrumar(t).slice(0, max);
}
function nomeDe(de) {
  const s = String(de || "").trim(), m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return ((m ? m[1].trim() || m[2] : s) || "Remetente desconhecido").slice(0, 80);
}
function resumir(msg) {
  const h = {}; for (const x of (msg.payload && msg.payload.headers) || []) h[String(x.name).toLowerCase()] = x.value;
  return {
    gid: String(msg.id), tid: String(msg.threadId || ""), de: nomeDe(h.from), assunto: String(h.subject || "(sem assunto)").slice(0, 200),
    corpo: textoDe(msg.payload) || arrumar(msg.snippet || "").slice(0, 300), ts: +msg.internalDate || 0,
    naoLido: (msg.labelIds || []).includes("UNREAD") ? 1 : 0,
    // para o app saber o que é importante: endereço de quem mandou, rótulos do Gmail e se veio de lista ou propaganda
    end: enderecoDe(h.from), lbl: rotulos(msg.labelIds), lista: deLista(h),
  };
}
function enderecoDe(de) { const s = String(de || ""), m = s.match(/<([^>]+)>/); return (m ? m[1] : s).trim().toLowerCase().slice(0, 120); }
const ROTULOS = ["IMPORTANT", "CATEGORY_PERSONAL", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];
const rotulos = l => (Array.isArray(l) ? l.filter(x => ROTULOS.includes(x)) : []);
const deLista = h => (h["list-unsubscribe"] || h["list-id"] || /bulk|list/i.test(h.precedence || "") ? 1 : 0);
// Só os cabeçalhos (sem o corpo), para contar o dia e achar o que é importante gastando pouco
function cabecalho(msg) {
  const h = {}; for (const x of (msg.payload && msg.payload.headers) || []) h[String(x.name).toLowerCase()] = x.value;
  return {
    gid: String(msg.id), tid: String(msg.threadId || ""), de: nomeDe(h.from), end: enderecoDe(h.from), para: nomeDe(h.to),
    assunto: String(h.subject || "(sem assunto)").slice(0, 200), corpo: arrumar(msg.snippet || "").slice(0, 300), ts: +msg.internalDate || 0,
    resposta: h["in-reply-to"] ? 1 : 0, naoLido: (msg.labelIds || []).includes("UNREAD") ? 1 : 0, lbl: rotulos(msg.labelIds), lista: deLista(h),
  };
}
const CAMPOS_CAB = ["From", "To", "Subject", "In-Reply-To", "List-Unsubscribe", "List-Id", "Precedence"].map(c => "metadataHeaders=" + c).join("&");

// ----- página que o navegador mostra na volta do Google -----
const esc = s => String(s).replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));
function pagina(titulo, texto, extra = "") {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Guarito</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:linear-gradient(170deg,#fff3ea,#ffe9f5 45%,#f9a8d4);color:#1c1838}
main{max-width:420px;margin:24px;padding:28px 24px;border-radius:28px;background:#fffafd;box-shadow:0 20px 50px -24px #7a2b5f66;text-align:center}
h1{font-size:24px;margin:0 0 10px}p{margin:0 0 8px;font-size:16px;line-height:1.45;color:#55506e}b{color:#1c1838}
button{margin-top:14px;height:50px;padding:0 26px;border:0;border-radius:25px;font:inherit;font-size:16px;font-weight:600;color:#fff;background:#1c1838;cursor:pointer}small{display:block;margin-top:14px;color:#8a85a0;font-size:13px}</style></head>
<body><main><h1>${esc(titulo)}</h1>${texto}${extra}</main></body></html>`;
}

module.exports = { ESCOPO, MAX_CONTAS, idConta, idEstado, novoEstado, cifrar, decifrar, urlAutorizacao, textoDe, nomeDe, resumir, cabecalho, CAMPOS_CAB, pagina, esc };
