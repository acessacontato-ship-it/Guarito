// Ponte entre o app Guarito e o Claude.
// A chave da API fica só aqui no servidor (variável ANTHROPIC_API_KEY, gravada na publicação a partir do segredo do GitHub).
// O app manda a conversa e a lista de ferramentas; as ferramentas rodam no próprio app, que devolve os resultados.
const { onRequest } = require("firebase-functions/v2/https");
const Anthropic = require("@anthropic-ai/sdk");
const crypto = require("crypto");
const { juntar, limpar } = require("./dados");
const C = require("./contas");
const MAX_USUARIOS = 8; // app interno da equipe

const MODELO = "claude-opus-5-5";
const ORIGENS = ["https://acessacontato-ship-it.github.io"];
const client = new Anthropic(); // lê ANTHROPIC_API_KEY do ambiente

// Freio simples contra uso excessivo (por instância): no máximo 20 pedidos por minuto.
let janela = 0, pedidos = 0;
function liberado() {
  const agora = Math.floor(Date.now() / 60000);
  if (agora !== janela) { janela = agora; pedidos = 0; }
  return ++pedidos <= 20;
}

// Freio contra tentativa e erro (código da equipe, senha e sessão): depois de 8 erros no mesmo minuto por endereço,
// ou 100 no total, a instância recusa novas tentativas até o minuto virar.
let janelaErros = 0, errosTotal = 0; const errosPorIp = new Map();
function enderecoDe(req) {
  // o último endereço do X-Forwarded-For é o que a infraestrutura do Google viu; os anteriores podem ser inventados por quem chama
  const xff = (req.get("x-forwarded-for") || "").split(",").map(x => x.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : req.ip || "?";
}
function bloqueado(req) {
  const agora = Math.floor(Date.now() / 60000);
  if (agora !== janelaErros) { janelaErros = agora; errosTotal = 0; errosPorIp.clear(); }
  return errosTotal >= 100 || (errosPorIp.get(enderecoDe(req)) || 0) >= 8;
}
function contarErro(req) { const ip = enderecoDe(req); errosTotal++; errosPorIp.set(ip, (errosPorIp.get(ip) || 0) + 1); }
function codigoConfere(veio) {
  const certo = process.env.GUARITO_CODIGO;
  if (!certo) return false;
  const a = crypto.createHash("sha256").update(certo).digest(), b = crypto.createHash("sha256").update(String(veio || "")).digest();
  return crypto.timingSafeEqual(a, b);
}

let banco = null;
function db() {
  if (!banco) {
    const { initializeApp, getApps } = require("firebase-admin/app");
    const { getFirestore } = require("firebase-admin/firestore");
    if (!getApps().length) initializeApp();
    banco = getFirestore();
  }
  return banco;
}
const semBanco = e => e && (e.code === 5 || e.code === 7 || /NOT_FOUND|does not exist|has not been used|is disabled/i.test(String(e.message)));

// Quem está chamando: o app manda o token da sessão; aqui ele vira a pessoa (ou a resposta 401 já sai daqui).
const sessoes = new Map(); // pequena memória para não ler o banco a cada pedido
async function quemE(req, res) {
  if (bloqueado(req)) { res.status(429).json({ erro: "limite" }); return null; }
  const token = req.get("x-guarito-sessao") || "";
  if (token.length < 20) { contarErro(req); res.status(401).json({ erro: "sessao" }); return null; }
  const id = C.idSessao(token), guardada = sessoes.get(id);
  if (guardada && guardada.ate > Date.now()) return guardada.quem;
  try {
    const snap = await db().collection("guarito_sessoes").doc(id).get();
    if (!snap.exists) { contarErro(req); res.status(401).json({ erro: "sessao" }); return null; }
    const quem = { uid: snap.data().uid, nome: snap.data().nome, sessao: id };
    if (sessoes.size > 500) sessoes.clear();
    sessoes.set(id, { quem, ate: Date.now() + 5 * 60000 });
    return quem;
  } catch (e) {
    console.error("Erro ao ler sessão", e && e.code, e && e.message);
    res.status(semBanco(e) ? 503 : 500).json({ erro: semBanco(e) ? "banco" : "interno" }); return null;
  }
}

function limparFerramentas(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.slice(0, 20).map(t => ({
    name: String(t.name).slice(0, 64),
    description: String(t.description || "").slice(0, 1000),
    input_schema: t.input_schema && typeof t.input_schema === "object" ? t.input_schema : { type: "object", properties: {} },
  }));
}

exports.conversar = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 120, memory: "256MiB", maxInstances: 2, concurrency: 20 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    const quem = await quemE(req, res); if (!quem) return;
    if (!liberado()) return res.status(429).json({ erro: "limite" });

    const { messages, tools } = req.body || {};
    if (!Array.isArray(messages) || !messages.length || messages.length > 60 || JSON.stringify(messages).length > 4000000) // cabe uma foto reduzida ou um PDF pequeno
      return res.status(400).json({ erro: "mensagens" });

    const ferramentas = limparFerramentas(tools);
    try {
      const r = await client.beta.messages.create({
        model: MODELO,
        max_tokens: 8000,
        output_config: { effort: "low" }, // conversa curta: rápido e econômico
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        messages,
        ...(ferramentas.length ? { tools: ferramentas } : {}),
      });
      res.json({ content: r.content, stop_reason: r.stop_reason });
    } catch (e) {
      // limite mensal de gastos ou crédito esgotado na conta da API: o app avisa e segue funcionando sem a conversa
      if (e instanceof Anthropic.APIError && /credit balance|usage limit|spend limit|billing/i.test(String(e.message))) { console.error("Limite de gastos da API atingido"); return res.status(402).json({ erro: "sem_credito" }); }
      if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ erro: "limite" });
      if (e instanceof Anthropic.AuthenticationError) { console.error("Chave da API inválida"); return res.status(500).json({ erro: "chave" }); }
      if (e instanceof Anthropic.BadRequestError) { console.error("Pedido recusado:", e.message); return res.status(400).json({ erro: "pedido" }); }
      if (e instanceof Anthropic.APIError) { console.error("Erro da API", e.status, e.message); return res.status(502).json({ erro: "api" }); }
      console.error(e);
      res.status(500).json({ erro: "interno" });
    }
  }
);

// Dados de cada pessoa (tarefas, agenda, contas, memória do Guarito) guardados no Firestore, um documento por usuário,
// para o tablet, o computador e o celular dela verem a mesma coisa.
// Cada aparelho manda o que tem; o servidor junta item por item (vale a alteração mais recente) e devolve o resultado.
let janelaSinc = 0, pedidosSinc = 0;
exports.sincronizar = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 20 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    const quem = await quemE(req, res); if (!quem) return;
    const agora = Math.floor(Date.now() / 60000);
    if (agora !== janelaSinc) { janelaSinc = agora; pedidosSinc = 0; }
    if (++pedidosSinc > 120) return res.status(429).json({ erro: "limite" });
    const corpo = req.body || {};
    if (JSON.stringify(corpo).length > 400000) return res.status(400).json({ erro: "tamanho" });
    const veio = limpar(corpo.dados);
    try {
      const ref = db().collection("guarito_dados").doc(quem.uid);
      const dados = await db().runTransaction(async tx => {
        const snap = await tx.get(ref);
        let atual = {};
        if (snap.exists) { try { atual = limpar(JSON.parse(snap.data().json)); } catch (e) { atual = {}; } }
        const novo = juntar(atual, veio, Date.now());
        const texto = JSON.stringify(novo);
        if (texto.length > 900000) throw Object.assign(new Error("grande"), { grande: true });
        const vazio = !novo.real && !novo.log.length && !novo.tasks.length && !novo.events.length && !novo.bills.length && !novo.mem.length;
        if (snap.exists ? snap.data().json !== texto : !vazio) tx.set(ref, { json: texto, atualizado: Date.now() });
        return novo;
      });
      res.json({ dados });
    } catch (e) {
      if (e && e.grande) return res.status(413).json({ erro: "tamanho" });
      if (semBanco(e)) { console.error("Firestore indisponível", e.code, e.message); return res.status(503).json({ erro: "banco" }); }
      console.error("Erro ao sincronizar", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);

// Contas da equipe. Para criar a conta a pessoa precisa do código da equipe (segredo GUARITO_CODIGO); depois entra com usuário e senha.
async function abrirSessao(uid, nome) {
  const token = C.novoToken();
  await db().collection("guarito_sessoes").doc(C.idSessao(token)).set({ uid, nome, criado: Date.now() });
  return token;
}
exports.conta = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 10 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    const b = req.body || {}, op = b.op;
    try {
      if (op === "criar" || op === "entrar") {
        if (bloqueado(req)) return res.status(429).json({ erro: "limite" });
        const usuario = String(b.usuario || "").trim().toLowerCase();
        if (op === "criar") {
          if (!codigoConfere(b.codigo)) { contarErro(req); return res.status(401).json({ erro: "codigo" }); }
          if (!C.usuarioOk(usuario)) return res.status(400).json({ erro: "usuario" });
          if (!C.nomeOk(b.nome)) return res.status(400).json({ erro: "nome" });
          if (!C.senhaOk(b.senha)) return res.status(400).json({ erro: "senha" });
          const nome = b.nome.trim(), ref = db().collection("guarito_usuarios").doc(usuario);
          const r = await db().runTransaction(async tx => {
            if ((await tx.get(ref)).exists) return "existe";
            const todos = await tx.get(db().collection("guarito_usuarios").select());
            if (todos.size >= MAX_USUARIOS) return "cheio";
            tx.set(ref, { nome, ...C.resumirSenha(b.senha), criado: Date.now() });
            return "";
          });
          if (r) return res.status(409).json({ erro: r });
          return res.json({ token: await abrirSessao(usuario, nome), usuario, nome });
        }
        const snap = C.usuarioOk(usuario) ? await db().collection("guarito_usuarios").doc(usuario).get() : null;
        if (!snap || !snap.exists || !C.senhaConfere(b.senha, snap.data())) { contarErro(req); return res.status(401).json({ erro: "login" }); }
        return res.json({ token: await abrirSessao(usuario, snap.data().nome), usuario, nome: snap.data().nome });
      }
      const quem = await quemE(req, res); if (!quem) return;
      if (op === "eu") return res.json({ usuario: quem.uid, nome: quem.nome });
      if (op === "equipe") {
        const todos = await db().collection("guarito_usuarios").select("nome").get();
        return res.json({ equipe: todos.docs.map(d => ({ usuario: d.id, nome: d.data().nome || d.id })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")) });
      }
      if (op === "senha") {
        // Trocar a senha de alguém da equipe (ou a própria): precisa estar dentro de uma conta e saber o código da equipe.
        if (!codigoConfere(b.codigo)) { contarErro(req); return res.status(401).json({ erro: "codigo" }); }
        const alvo = String(b.alvo || "").trim().toLowerCase();
        if (!C.usuarioOk(alvo)) return res.status(400).json({ erro: "usuario" });
        if (!C.senhaOk(b.senha)) return res.status(400).json({ erro: "senha" });
        const ref = db().collection("guarito_usuarios").doc(alvo);
        if (!(await ref.get()).exists) return res.status(404).json({ erro: "naoexiste" });
        await ref.update({ ...C.resumirSenha(b.senha), trocada: Date.now(), trocadaPor: quem.uid });
        // as sessões abertas com a senha antiga deixam de valer (menos a de quem está trocando a própria senha agora)
        const abertas = await db().collection("guarito_sessoes").where("uid", "==", alvo).get();
        await Promise.all(abertas.docs.filter(d => d.id !== quem.sessao).map(d => d.ref.delete()));
        for (const [id, v] of sessoes) if (v.quem.uid === alvo && id !== quem.sessao) sessoes.delete(id);
        return res.json({ ok: true, usuario: alvo });
      }
      if (op === "sair") { sessoes.delete(quem.sessao); await db().collection("guarito_sessoes").doc(quem.sessao).delete(); return res.json({ ok: true }); }
      return res.status(400).json({ erro: "op" });
    } catch (e) {
      if (semBanco(e)) { console.error("Firestore indisponível", e.code, e.message); return res.status(503).json({ erro: "banco" }); }
      console.error("Erro em conta", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);

/* ---------- Gmail: cada pessoa conecta as contas que quiser (somente leitura) ---------- */
const G = require("./gmail");
const RETORNO = "https://us-central1-escala--velha-joana.cloudfunctions.net/retornogmail";
const temGoogle = () => !!(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET);
const gmailDocs = async uid => (await db().collection("guarito_gmail").where("uid", "==", uid).get()).docs;
const contaPublica = d => ({ id: d.id.split("__").pop(), email: d.data().email, area: d.data().area || "", erro: d.data().erro || "" });

async function pedirToken(campos) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GMAIL_CLIENT_ID, client_secret: process.env.GMAIL_CLIENT_SECRET, ...campos }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error("token " + r.status); e.revogado = j.error === "invalid_grant"; throw e; }
  return j;
}
async function gmailGet(at, caminho) {
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + caminho, { headers: { authorization: "Bearer " + at } });
  if (!r.ok) { const e = new Error("gmail " + r.status); e.status = r.status; throw e; }
  return r.json();
}
const B = require("./boletos");
// dia de hoje e hora no fuso da equipe (o servidor roda em outro)
const emSP = (ms, o) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", ...o }).format(ms);
const hojeSP = ms => emSP(ms, { year: "numeric", month: "2-digit", day: "2-digit" }), horaSP = ms => +emSP(ms, { hour: "2-digit", hourCycle: "h23" });
const tokenDe = async doc => (await pedirToken({ grant_type: "refresh_token", refresh_token: G.decifrar(doc.data().rt, process.env.GMAIL_CLIENT_SECRET) })).access_token;
// põe em Contas os boletos que chegaram por e-mail; se algo der errado aqui, a leitura dos e-mails segue normalmente
async function contasDoEmail(uid, docs) {
  try {
    const contas = (await Promise.all(docs.map(async d => { try { return { id: contaPublica(d).id, at: await tokenDe(d) }; } catch (e) { return null; } }))).filter(Boolean);
    if (contas.length) await B.varrer({ db: db(), uid, contas, get: gmailGet, hoje: hojeSP(Date.now()) });
  } catch (e) { console.error("Erro nas contas por e-mail", e && e.message); }
}
// Caixa de entrada dos últimos 14 dias: a lista de ids, quais estão sem ler e o conteúdo só das que o app ainda não tem.
async function lerCaixa(doc, conhecidos) {
  const at = (await pedirToken({ grant_type: "refresh_token", refresh_token: G.decifrar(doc.data().rt, process.env.GMAIL_CLIENT_SECRET) })).access_token;
  const lista = q => gmailGet(at, "messages?maxResults=" + q[1] + "&q=" + encodeURIComponent(q[0]));
  // propaganda vem em lista separada e curta, para não empurrar para fora os e-mails de verdade
  const [boas, promo, semLer] = await Promise.all([lista(["in:inbox newer_than:14d -category:promotions -category:social", 30]), lista(["in:inbox newer_than:14d {category:promotions category:social}", 10]), lista(["in:inbox is:unread newer_than:14d", 100])]);
  const ids = [...new Set([...(boas.messages || []), ...(promo.messages || [])].map(m => String(m.id)))], abertas = new Set((semLer.messages || []).map(m => String(m.id)));
  const buscar = ids.filter(id => !conhecidos.has(id)), mensagens = [];
  for (let i = 0; i < buscar.length; i += 6)
    mensagens.push(...(await Promise.all(buscar.slice(i, i + 6).map(id => gmailGet(at, "messages/" + id + "?format=full").then(G.resumir).catch(() => null)))));
  return { ids, naoLidas: ids.filter(id => abertas.has(id)), mensagens: mensagens.filter(Boolean) };
}

// O dia de uma conta: e-mails que chegaram desde a meia-noite, quantos foram respondidos e quais são importantes.
// Só cabeçalhos (sem o corpo). desde = meia-noite do aparelho em milissegundos; so = "importantes" lê só o que está sem ler.
async function diaDaConta(doc, desde, cfg, so) {
  const at = (await pedirToken({ grant_type: "refresh_token", refresh_token: G.decifrar(doc.data().rt, process.env.GMAIL_CLIENT_SECRET) })).access_token;
  const seg = Math.floor(desde / 1000);
  const lista = (q, n) => gmailGet(at, "messages?maxResults=" + n + "&q=" + encodeURIComponent(q)).then(j => (j.messages || []).map(m => String(m.id)));
  const cab = id => gmailGet(at, "messages/" + id + "?format=metadata&" + G.CAMPOS_CAB).then(G.cabecalho).catch(() => null);
  const varios = async ids => { const o = []; for (let i = 0; i < ids.length; i += 8) o.push(...(await Promise.all(ids.slice(i, i + 8).map(cab)))); return o.filter(Boolean); };
  const [chegaram, semLer, enviados] = await Promise.all([
    so ? Promise.resolve([]) : lista("in:inbox after:" + seg, 100),
    lista("in:inbox is:unread after:" + seg, 40),
    so ? Promise.resolve([]) : lista("in:sent after:" + seg, 40),
  ]);
  const abertos = await varios(semLer), meus = await varios(enviados);
  const importantes = abertos.map(m => ({ m, motivo: R.importante(m, cfg) })).filter(x => x.motivo)
    .map(({ m, motivo }) => ({ gid: m.gid, tid: m.tid, de: m.de, assunto: m.assunto, motivo, ts: m.ts }));
  // respondido = enviado hoje em resposta a outro e-mail; a lista de conversas serve para o app marcar o que já teve resposta
  const respostas = meus.filter(m => m.resposta);
  return { novos: chegaram.length, naoLidos: semLer.length, enviados: meus.length, respondidos: respostas.length,
    conversas: [...new Set(respostas.map(m => m.tid))], importantes };
}
const R = require("./resumo");
async function cfgDe(uid, veio) {
  if (veio && typeof veio === "object") return R.config(veio);
  try {
    const snap = await db().collection("guarito_dados").doc(uid).get();
    const p = snap.exists ? JSON.parse(snap.data().json).prefs : null;
    return R.config(p && p.j ? JSON.parse(p.j).fim : null);
  } catch (e) { return R.config(null); }
}
const hojeOk = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const desdeOk = v => typeof v === "number" && isFinite(v) && v > Date.now() - 3 * 864e5 && v < Date.now() + 864e5;

// Versão do app do celular publicada em baixar/Guarito.apk (versionCode e nome). Suba junto com o APK novo.
const APK_ATUAL = 7, APK_NOME = "0.10";
// Cartinhas da equipe ainda não lidas, para o celular avisar com o app fechado (mesmo formato dos e-mails importantes)
async function cartasNovas(uid, desde) {
  try {
    const s = await db().collection("guarito_recados").where("para", "==", uid).where("lido", "==", 0).get();
    return s.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => r.em >= desde - 6e5).sort((a, b) => b.em - a.em).slice(0, 5).map(r => {
      const nome = String(r.deNome || r.de || "Alguém").split(" ")[0], txt = String(r.txt || "").replace(/\s+/g, " ");
      return { gid: "carta-" + r.id, tipo: "carta", de: nome, assunto: txt.length > 110 ? txt.slice(0, 107) + "…" : txt, motivo: "Cartinha da equipe",
        ts: r.em, titulo: "Cartinha de " + nome, texto: txt.length > 300 ? txt.slice(0, 297) + "…" : txt, abrir: "equipe" };
    });
  } catch (e) { console.error("Erro nas cartinhas para o aviso", e.message); return []; }
}
const ultimaLeitura = new Map(); // uma leitura a cada 10 s por pessoa, por instância
const ultimoDia = new Map();
exports.gmail = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 60, memory: "256MiB", maxInstances: 2, concurrency: 10 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    const quem = await quemE(req, res); if (!quem) return;
    const b = req.body || {}, op = b.op;
    try {
      if (op === "avisos") {
        const snap = await db().collection("guarito_avisos").doc(quem.uid).get();
        return res.json({ ultima: snap.exists ? snap.data().ultima || 0 : 0 });
      }
      if (op === "contas") return res.json({ ligado: temGoogle(), contas: (await gmailDocs(quem.uid)).map(contaPublica) });
      if (op === "area" || op === "remover") {
        if (!/^c[0-9a-f]{16}$/.test(String(b.conta))) return res.status(400).json({ erro: "conta" });
        const ref = db().collection("guarito_gmail").doc(quem.uid + "__" + b.conta), snap = await ref.get();
        if (!snap.exists || snap.data().uid !== quem.uid) return res.status(404).json({ erro: "conta" });
        if (op === "area") {
          const area = typeof b.area === "string" && /^[a-z][a-z0-9]{0,20}$/.test(b.area) ? b.area : "";
          await ref.update({ area });
        } else {
          // tira também a autorização lá no Google (se não der, a conta sai do Guarito do mesmo jeito)
          if (temGoogle()) try { await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: G.decifrar(snap.data().rt, process.env.GMAIL_CLIENT_SECRET) }) }); } catch (e) {}
          await ref.delete();
        }
        return res.json({ contas: (await gmailDocs(quem.uid)).map(contaPublica) });
      }
      // dia: números do dia por conta (para a folha "Como foi o seu dia"); importantes: o que está sem ler e merece aviso;
      // resumo: o dia inteiro já em frases, para a notificação do celular (com os dados guardados da pessoa)
      if (op === "dia" || op === "importantes" || op === "resumo") {
        if (!desdeOk(b.desde)) return res.status(400).json({ erro: "desde" });
        if (op === "resumo" && !hojeOk(b.hoje)) return res.status(400).json({ erro: "hoje" });
        const agora = Date.now(), chave = quem.uid + ":" + op;
        if (agora - (ultimoDia.get(chave) || 0) < 10000) return res.status(429).json({ erro: "calma" });
        if (ultimoDia.size > 500) ultimoDia.clear();
        ultimoDia.set(chave, agora);
        const cfg = await cfgDe(quem.uid, op === "resumo" ? null : b.cfg);
        // a primeira conferência do dia também cobre o que chegou depois das 22h de ontem, quando o celular para de conferir
        const desde = op === "importantes" && horaSP(b.desde) === 0 ? b.desde - 2.5 * 36e5 : b.desde;
        // com os avisos de e-mail desligados, o celular ainda confere as cartinhas: aí nem se lê o Gmail
        const todosDocs = temGoogle() ? await gmailDocs(quem.uid) : [], docs = op !== "importantes" || cfg.imp ? todosDocs : [], contas = {}, revogadas = [];
        await Promise.all(docs.map(async d => {
          const c = contaPublica(d);
          try { contas[c.id] = { email: c.email, area: c.area, ...(await diaDaConta(d, desde, cfg, op === "importantes")) }; }
          catch (e) { contas[c.id] = { email: c.email, area: c.area, erro: e.revogado || e.status === 401 || e.status === 403 ? "reconectar" : "agora" }; if (e.revogado) revogadas.push(c); console.error("Erro no dia da conta", e.message); }
        }));
        const todas = Object.values(contas).filter(c => !c.erro);
        const mail = docs.length ? { novos: todas.reduce((s, c) => s + c.novos, 0), respondidos: todas.reduce((s, c) => s + c.respondidos, 0),
          enviados: todas.reduce((s, c) => s + c.enviados, 0), importantes: todas.flatMap(c => c.importantes.map(i => ({ ...i, conta: c.email }))).sort((x, y) => y.ts - x.ts) } : null;
        if (op === "importantes") {
          // quem pergunta é o celular, com o app fechado: cada item já vem com o título do aviso e onde o toque abre
          for (const i of mail ? mail.importantes : []) {
            i.titulo = i.motivo === "Conta a pagar" ? "Conta a pagar: " + i.de : "Importante: " + i.de;
            i.abrir = "email";
          }
          const cartas = cfg.cartas ? await cartasNovas(quem.uid, desde) : [];
          if (cfg.contas && todosDocs.length) await contasDoEmail(quem.uid, todosDocs);
          let lembra = [];
          if (horaSP(agora) >= 8 && (cfg.contas || cfg.tarefas)) try {
            const s = await db().collection("guarito_dados").doc(quem.uid).get();
            if (s.exists) lembra = R.lembretes(JSON.parse(s.data().json), hojeSP(agora), cfg);
          } catch (e) { console.error("Erro nos lembretes", e.message); }
          // vários e-mails de uma vez viram um aviso só (o celular mostra no máximo 3 por vez e esquece o resto)
          let emails = mail ? mail.importantes : [];
          if (emails.length > 1) emails = [{ ...emails[0], titulo: emails.length + " e-mails importantes", texto: emails.slice(0, 4).map(i => i.de + ": " + i.assunto).join("; ") + (emails.length > 4 ? "; e mais " + (emails.length - 4) : ""), abrir: "email" }];
          // conta do Gmail que perdeu a autorização: sem isto os avisos de e-mail paravam em silêncio (um aviso por semana)
          const semana = Math.floor(agora / (7 * 864e5));
          const religar = revogadas.map(c => ({ gid: "reconectar-" + c.id + "-" + semana, tipo: "conta", de: c.email, assunto: "Conecte a conta de novo", motivo: "o Gmail pediu autorização",
            ts: agora, titulo: "Preciso que você reconecte o Gmail", texto: "A conta " + c.email + " perdeu a autorização e eu parei de ver os e-mails dela. Toque para conectar de novo.", abrir: "email" }));
          // também as cartinhas: uma sozinha ou um aviso só
          const recados = cartas.length > 1 ? [{ ...cartas[0], titulo: cartas.length + " cartinhas da equipe", texto: cartas.map(c => c.de + ": " + c.assunto).join("; ").slice(0, 300) }] : cartas;
          // no máximo 3 por vez; os lembretes do dia valem o dia inteiro, então o que não couber agora vai na próxima conferência
          let lista = recados.concat(emails, lembra, religar);
          // app do celular mais velho que o publicado em baixar/: um aviso (uma vez por aparelho) para atualizar.
          // O app 0.10 em diante baixa sozinho em segundo plano; os mais velhos mostram o aviso e abrem o Guarito, que oferece o botão.
          const apk = parseInt(req.get("x-guarito-apk"), 10) || 0;
          if (apk < APK_ATUAL) lista.push({ gid: "atualizar-" + APK_ATUAL, tipo: "atualizar", de: "app novo do Guarito", assunto: "Toque para abrir e atualizar",
            motivo: "versão " + APK_NOME, titulo: "Tem app novo do Guarito", texto: "Toque para atualizar para a versão " + APK_NOME + ".", abrir: "baixar", ts: agora });
          lista = lista.slice(0, 3);
          // a hora da última conferência, para o cartão de Notificações mostrar se o celular está deixando o Guarito trabalhar
          try { await db().collection("guarito_avisos").doc(quem.uid).set({ ultima: agora, achou: lista.length }, { merge: true }); } catch (e) {}
          return res.json({ contas, mail: { ...(mail || { novos: 0, respondidos: 0, enviados: 0 }), importantes: lista } });
        }
        if (op !== "resumo") return res.json({ contas, mail });
        let dados = {};
        try { const snap = await db().collection("guarito_dados").doc(quem.uid).get(); if (snap.exists) dados = JSON.parse(snap.data().json); } catch (e) { dados = {}; }
        const r = R.dia(dados, b.hoje, mail);
        return res.json({ titulo: r.titulo, curta: r.curta, frase: r.frase, nome: String(quem.nome || "").split(" ")[0] });
      }
      if (!temGoogle()) return res.status(503).json({ erro: "sem_google" });
      if (op === "iniciar") {
        const docs = await gmailDocs(quem.uid);
        if (docs.length >= G.MAX_CONTAS) return res.status(409).json({ erro: "cheio" });
        const estados = db().collection("guarito_gmail_estados"), velhos = await estados.where("uid", "==", quem.uid).get();
        await Promise.all(velhos.docs.filter(d => d.data().ate < Date.now()).map(d => d.ref.delete()));
        const estado = G.novoEstado();
        await estados.doc(G.idEstado(estado)).set({ uid: quem.uid, nome: quem.nome, fase: "inicio", ate: Date.now() + 10 * 60000 });
        return res.json({ url: G.urlAutorizacao({ clientId: process.env.GMAIL_CLIENT_ID, retorno: RETORNO, estado }) });
      }
      if (op === "ler") {
        const agora = Date.now();
        if (agora - (ultimaLeitura.get(quem.uid) || 0) < 10000) return res.status(429).json({ erro: "calma" });
        if (ultimaLeitura.size > 500) ultimaLeitura.clear();
        ultimaLeitura.set(quem.uid, agora);
        const conhecidos = new Set((Array.isArray(b.conhecidos) ? b.conhecidos : []).slice(0, 600).map(String));
        const docs = await gmailDocs(quem.uid), caixas = {}, mensagens = [], contas = [], boletos = contasDoEmail(quem.uid, docs);
        await Promise.all(docs.map(async d => {
          const c = contaPublica(d);
          try {
            const r = await lerCaixa(d, conhecidos);
            caixas[c.id] = { ids: r.ids, naoLidas: r.naoLidas };
            for (const m of r.mensagens) mensagens.push({ ...m, conta: c.id });
            if (c.erro) { c.erro = ""; await d.ref.update({ erro: "" }); }
          } catch (e) {
            // autorização retirada ou vencida: a pessoa conecta de novo; outros erros são passageiros
            c.erro = e.revogado || e.status === 401 || e.status === 403 ? "reconectar" : "agora";
            console.error("Erro ao ler caixa", e.message);
            if (c.erro === "reconectar") await d.ref.update({ erro: "reconectar" });
          }
          contas.push(c);
        }));
        await boletos;
        return res.json({ contas: contas.sort((x, y) => x.email.localeCompare(y.email)), caixas, mensagens });
      }
      return res.status(400).json({ erro: "op" });
    } catch (e) {
      if (semBanco(e)) return res.status(503).json({ erro: "banco" });
      console.error("Erro em gmail", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);

// Volta do Google depois que a pessoa autoriza. Primeiro mostra o que vai ser conectado e a quem; só grava depois do "Conectar".
exports.retornogmail = onRequest(
  { region: "us-central1", timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 10 },
  async (req, res) => {
    res.set({ "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
    const pagina = (status, titulo, texto, extra) => res.status(status).type("html").send(G.pagina(titulo, texto, extra));
    const falha = (status, texto) => pagina(status, "Não deu certo", `<p>${texto}</p><p>Volte ao Guarito e toque de novo em conectar.</p>`);
    try {
      if (!temGoogle()) return falha(503, "A conexão com o Gmail ainda não foi ligada no servidor.");
      const estados = db().collection("guarito_gmail_estados");
      if (req.method === "GET") {
        if (req.query.error) return pagina(200, "Conexão cancelada", "<p>Nada foi conectado. Pode fechar esta página.</p>");
        const estado = String(req.query.state || ""), code = String(req.query.code || "");
        if (estado.length < 20 || !code) return falha(400, "O pedido chegou incompleto.");
        const ref = estados.doc(G.idEstado(estado)), snap = await ref.get(), e = snap.exists && snap.data();
        if (!e || e.fase !== "inicio" || e.ate < Date.now()) return falha(400, "Este pedido de conexão venceu ou já foi usado.");
        let tok;
        try { tok = await pedirToken({ grant_type: "authorization_code", code, redirect_uri: RETORNO }); } catch (err) { await ref.delete(); return falha(400, "O Google não confirmou a autorização."); }
        if (!tok.refresh_token || !String(tok.scope || "").includes(G.ESCOPO)) { await ref.delete(); return falha(400, "Faltou marcar a permissão de leitura dos e-mails na tela do Google."); }
        const email = String((await gmailGet(tok.access_token, "profile")).emailAddress || "").toLowerCase();
        if (!email) { await ref.delete(); return falha(400, "Não consegui identificar a conta de e-mail."); }
        await ref.update({ fase: "confirmar", email, rt: G.cifrar(tok.refresh_token, process.env.GMAIL_CLIENT_SECRET), ate: Date.now() + 10 * 60000 });
        return pagina(200, "Conectar esta conta?", `<p>O Guarito de <b>${G.esc(e.nome)}</b> (usuário ${G.esc(e.uid)}) vai poder <b>ler</b> os e-mails de <b>${G.esc(email)}</b>.</p><p>Ele não envia, não apaga e não muda nada na conta.</p>`,
          `<form method="post" action="${RETORNO}"><input type="hidden" name="estado" value="${G.esc(estado)}"><button>Conectar</button></form><small>Se não foi você que pediu isso no seu Guarito, é só fechar esta página.</small>`);
      }
      if (req.method === "POST") {
        const estado = String((req.body && req.body.estado) || "");
        if (estado.length < 20) return falha(400, "O pedido chegou incompleto.");
        const ref = estados.doc(G.idEstado(estado));
        const r = await db().runTransaction(async tx => {
          const snap = await tx.get(ref), e = snap.exists && snap.data();
          if (!e || e.fase !== "confirmar" || e.ate < Date.now()) return "vencido";
          const conta = db().collection("guarito_gmail").doc(e.uid + "__" + G.idConta(e.email)), atual = await tx.get(conta);
          const todas = await tx.get(db().collection("guarito_gmail").where("uid", "==", e.uid));
          tx.delete(ref);
          if (!atual.exists && todas.size >= G.MAX_CONTAS) return "cheio";
          tx.set(conta, { uid: e.uid, email: e.email, rt: e.rt, area: atual.exists ? atual.data().area || "" : "", erro: "", criado: atual.exists ? atual.data().criado || Date.now() : Date.now() });
          return "";
        });
        if (r === "vencido") return falha(400, "Este pedido de conexão venceu ou já foi usado.");
        if (r === "cheio") return falha(409, `Já existem ${G.MAX_CONTAS} contas conectadas. Tire uma em E-mails para conectar outra.`);
        return pagina(200, "Conta conectada!", "<p>Pode fechar esta página e voltar para o Guarito. Os e-mails aparecem lá em instantes.</p>");
      }
      return falha(405, "Pedido inválido.");
    } catch (e) {
      console.error("Erro em retornogmail", e && e.code, e && e.message);
      return falha(semBanco(e) ? 503 : 500, "Tive um problema do meu lado.");
    }
  }
);

/* ---------- Spotify: cada pessoa conecta a própria conta; o Guarito lê o que toca e (com Premium) toca, pausa e pula ---------- */
const S = require("./spotify");
const RETORNO_SP = "https://us-central1-escala--velha-joana.cloudfunctions.net/retornospotify";
// tira espaços e quebras de linha que vêm junto quando a chave é colada
const SP_ID = () => String(process.env.SPOTIFY_CLIENT_ID || "").trim();
const SP_SEGREDO = () => String(process.env.SPOTIFY_CLIENT_SECRET || "").trim();
const temSpotify = () => !!(SP_ID() && SP_SEGREDO());
const spDoc = uid => db().collection("guarito_spotify").doc(uid);

async function spToken(campos) {
  const r = await fetch("https://accounts.spotify.com/api/token", { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: S.basic(SP_ID(), SP_SEGREDO()) },
    body: new URLSearchParams(campos) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("Spotify recusou o token", r.status, j.error, j.error_description);
    const e = new Error("token spotify " + r.status); e.motivo = j.error === "invalid_grant" ? "reconectar" : "agora"; e.codigo = String(j.error || r.status).slice(0, 40); throw e;
  }
  return j;
}
async function sp(at, metodo, caminho, corpo) {
  const r = await fetch(S.API + caminho, { method: metodo, headers: { authorization: "Bearer " + at, ...(corpo ? { "content-type": "application/json" } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
  if (r.status === 204) return null;
  const texto = await r.text().catch(() => ""); let j = null; try { j = texto ? JSON.parse(texto) : null; } catch (e) { j = null; }
  if (!r.ok) { const e = new Error("spotify " + r.status); e.motivo = S.motivo(r.status, j); throw e; }
  return j;
}
// o token de acesso dura 1 hora: fica na memória da instância; o de renovação fica cifrado no banco
const spAcessos = new Map();
async function spAcesso(uid, renovar) {
  const c = spAcessos.get(uid);
  if (!renovar && c && c.ate > Date.now() + 30000) return c.at;
  const ref = spDoc(uid), snap = await ref.get();
  if (!snap.exists) { const e = new Error("sem spotify"); e.motivo = "desconectado"; throw e; }
  let j;
  try { j = await spToken({ grant_type: "refresh_token", refresh_token: G.decifrar(snap.data().rt, SP_SEGREDO()) }); }
  catch (e) { if (e.motivo === "reconectar") await ref.update({ erro: "reconectar" }).catch(() => {}); throw e; }
  const muda = {}; if (j.refresh_token) muda.rt = G.cifrar(j.refresh_token, SP_SEGREDO()); if (snap.data().erro) muda.erro = "";
  if (Object.keys(muda).length) await ref.update(muda);
  if (spAcessos.size > 200) spAcessos.clear();
  spAcessos.set(uid, { at: j.access_token, ate: Date.now() + (+j.expires_in || 3600) * 1000 });
  return j.access_token;
}
// faz o pedido; se o token guardado venceu antes da hora, renova uma vez e tenta de novo
async function comSpotify(uid, fn) {
  try { return await fn(await spAcesso(uid)); }
  catch (e) { if (e.motivo !== "reconectar" || !spAcessos.has(uid)) throw e; spAcessos.delete(uid); return fn(await spAcesso(uid, true)); }
}
// o que a pessoa está ouvindo vai para a faixa da equipe (documento da thread da equipe, sempre com merge);
// só grava quando muda ou a cada 5 minutos, para caber folgado na cota grátis
const spOuvindo = new Map();
async function contarOuvindo(uid, t, mostrar) {
  const novo = mostrar === false ? null : S.paraEquipe(t), velho = spOuvindo.get(uid);
  const igual = velho && ((!velho.o && !novo) || (velho.o && novo && !S.mudou(velho.o, novo)));
  if (igual && Date.now() - velho.em < 5 * 60000) return;
  if (spOuvindo.size > 200) spOuvindo.clear();
  spOuvindo.set(uid, { o: novo, em: Date.now() });
  try { await db().collection("guarito_presenca").doc(uid).set({ ouvindo: novo }, { merge: true }); } catch (e) { console.error("Erro ao gravar ouvindo", e.message); }
}
async function tocarResultado(at, r) {
  try { await sp(at, "PUT", "me/player/play", S.corpoTocar(r)); }
  catch (e) {
    if (e.motivo !== "sem_aparelho") throw e;
    // nenhum aparelho ativo: usa o primeiro Spotify aberto que a conta tiver (celular, computador, caixinha)
    const d = await sp(at, "GET", "me/player/devices"), lista = ((d && d.devices) || []).filter(x => x && x.id && !x.is_restricted);
    const ap = lista.find(x => x.is_active) || lista.find(x => x.type === "Smartphone") || lista[0];
    if (!ap) throw e;
    await sp(at, "PUT", "me/player/play?device_id=" + encodeURIComponent(ap.id), S.corpoTocar(r));
  }
}
const spUltimo = new Map(); // freio: um pedido a cada 2 s por pessoa (por instância)
exports.spotify = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 20 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    const quem = await quemE(req, res); if (!quem) return;
    const b = req.body || {}, op = b.op;
    try {
      if (op === "estado") {
        const snap = temSpotify() ? await spDoc(quem.uid).get() : null, d = snap && snap.exists ? snap.data() : null;
        return res.json({ ligado: temSpotify(), conectado: !!d, nome: d ? d.nome || "" : "", erro: d ? d.erro || "" : "", mostrar: d ? d.mostrar !== false : true });
      }
      if (!temSpotify()) return res.status(503).json({ erro: "sem_spotify" });
      if (op === "iniciar") {
        const estados = db().collection("guarito_spotify_estados"), velhos = await estados.where("uid", "==", quem.uid).get();
        await Promise.all(velhos.docs.filter(d => d.data().ate < Date.now()).map(d => d.ref.delete()));
        const estado = S.novoEstado();
        await estados.doc(S.idEstado(estado)).set({ uid: quem.uid, nome: quem.nome, fase: "inicio", ate: Date.now() + 10 * 60000 });
        return res.json({ url: S.urlAutorizacao({ clientId: SP_ID(), retorno: RETORNO_SP, estado }) });
      }
      if (op === "remover") {
        const ref = spDoc(quem.uid), snap = await ref.get();
        if (snap.exists) await ref.delete();
        spAcessos.delete(quem.uid); spOuvindo.delete(quem.uid);
        await db().collection("guarito_presenca").doc(quem.uid).set({ ouvindo: null }, { merge: true }).catch(() => {});
        return res.json({ ok: true });
      }
      if (op === "mostrar") {
        const ref = spDoc(quem.uid), snap = await ref.get();
        if (!snap.exists) return res.status(409).json({ erro: "desconectado" });
        const mostrar = b.mostrar !== false;
        await ref.update({ mostrar }); spOuvindo.delete(quem.uid);
        if (!mostrar) await contarOuvindo(quem.uid, null, false);
        return res.json({ ok: true, mostrar });
      }
      const agora = Date.now();
      if (agora - (spUltimo.get(quem.uid) || 0) < (op === "agora" ? 2000 : 700)) return res.status(429).json({ erro: "calma" });
      if (spUltimo.size > 500) spUltimo.clear();
      spUltimo.set(quem.uid, agora);
      const snap = await spDoc(quem.uid).get();
      if (!snap.exists) return res.status(409).json({ erro: "desconectado" });
      const mostrar = snap.data().mostrar !== false;
      if (op === "agora") {
        const t = S.tocandoDe(await comSpotify(quem.uid, at => sp(at, "GET", "me/player?additional_types=episode")));
        await contarOuvindo(quem.uid, t, mostrar);
        return res.json({ agora: t });
      }
      if (op === "buscar") {
        const q = String(b.q || "").trim().slice(0, 120), tipo = b.tipo in S.TIPOS ? b.tipo : "musica";
        if (!q) return res.status(400).json({ erro: "q" });
        const j = await comSpotify(quem.uid, at => sp(at, "GET", "search?type=" + S.TIPOS[tipo] + "&limit=8&q=" + encodeURIComponent(q)));
        return res.json({ resultados: S.resultados(j, tipo) });
      }
      if (op === "comando") {
        const acao = S.ACOES.includes(b.acao) ? b.acao : null;
        if (!acao) return res.status(400).json({ erro: "acao" });
        let alvo = null;
        if (acao === "tocar" && (b.uri || b.q)) {
          if (b.uri) {
            if (!/^spotify:(track|artist|album|playlist):[A-Za-z0-9]{10,40}$/.test(String(b.uri))) return res.status(400).json({ erro: "uri" });
            const tipo = String(b.uri).split(":")[1];
            alvo = { uri: String(b.uri), tipo: tipo === "track" ? "musica" : tipo === "artist" ? "artista" : tipo, titulo: String(b.titulo || "").slice(0, 140), artista: String(b.artista || "").slice(0, 140), link: "https://open.spotify.com/" + tipo + "/" + String(b.uri).split(":")[2] };
          } else {
            const q = String(b.q).trim().slice(0, 120), tipo = b.tipo in S.TIPOS ? b.tipo : "musica";
            if (tipo === "playlist") alvo = S.playlistMinha(await comSpotify(quem.uid, at => sp(at, "GET", "me/playlists?limit=50")).catch(() => null), q);
            if (!alvo) alvo = S.resultados(await comSpotify(quem.uid, at => sp(at, "GET", "search?type=" + S.TIPOS[tipo] + "&limit=5&q=" + encodeURIComponent(q))), tipo)[0] || null;
            if (!alvo) return res.status(404).json({ erro: "nao_achei" });
          }
        }
        try {
          await comSpotify(quem.uid, async at => {
            if (acao === "tocar") return alvo ? tocarResultado(at, alvo) : sp(at, "PUT", "me/player/play");
            if (acao === "continuar") return sp(at, "PUT", "me/player/play");
            if (acao === "pausar") return sp(at, "PUT", "me/player/pause");
            if (acao === "pular") return sp(at, "POST", "me/player/next");
            return sp(at, "POST", "me/player/previous");
          });
        } catch (e) {
          // sem Premium ou sem Spotify aberto: o app oferece abrir a música no Spotify
          if (e.motivo) return res.status(409).json({ erro: e.motivo, alvo });
          throw e;
        }
        return res.json({ ok: true, alvo });
      }
      return res.status(400).json({ erro: "op" });
    } catch (e) {
      if (e && e.motivo) return res.status(409).json({ erro: e.motivo });
      if (semBanco(e)) return res.status(503).json({ erro: "banco" });
      console.error("Erro em spotify", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);

// Volta do Spotify depois que a pessoa autoriza. Mostra a conta e a quem ela vai ser ligada; só grava depois do "Conectar".
exports.retornospotify = onRequest(
  { region: "us-central1", timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 10 },
  async (req, res) => {
    res.set({ "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
    const pagina = (status, titulo, texto, extra) => res.status(status).type("html").send(G.pagina(titulo, texto, extra));
    const falha = (status, texto) => pagina(status, "Não deu certo", `<p>${texto}</p><p>Volte ao Guarito e toque de novo em conectar.</p>`);
    try {
      if (!temSpotify()) return falha(503, "A conexão com o Spotify ainda não foi ligada no servidor.");
      const estados = db().collection("guarito_spotify_estados");
      if (req.method === "GET") {
        if (req.query.error) return pagina(200, "Conexão cancelada", "<p>Nada foi conectado. Pode fechar esta página.</p>");
        const estado = String(req.query.state || ""), code = String(req.query.code || "");
        if (estado.length < 20 || !code) return falha(400, "O pedido chegou incompleto.");
        const ref = estados.doc(S.idEstado(estado)), snap = await ref.get(), e = snap.exists && snap.data();
        if (!e || e.fase !== "inicio" || e.ate < Date.now()) return falha(400, "Este pedido de conexão venceu ou já foi usado.");
        let tok;
        try { tok = await spToken({ grant_type: "authorization_code", code, redirect_uri: RETORNO_SP }); }
        catch (err) {
          await ref.delete();
          if (err.codigo === "invalid_client") return falha(400, "O Spotify não reconheceu as chaves do Guarito (código invalid_client). Confira se o SPOTIFY_CLIENT_SECRET no GitHub é o mesmo do painel do Spotify.");
          return falha(400, `O Spotify não confirmou a autorização (código ${G.esc(err.codigo || "?")}).`);
        }
        if (!tok.refresh_token) { await ref.delete(); return falha(400, "O Spotify não mandou a autorização completa."); }
        let eu;
        try { eu = await sp(tok.access_token, "GET", "me"); }
        catch (err) {
          await ref.delete();
          if (err.motivo === "nao_cadastrado" || err.motivo === "recusado")
            return falha(403, "Esta conta do Spotify ainda não foi liberada no Guarito. Peça para quem cuida do app incluir o seu e-mail do Spotify na lista de usuários (User Management) do painel de desenvolvedor.");
          return falha(400, "Não consegui identificar a conta do Spotify.");
        }
        const nome = String((eu && (eu.display_name || eu.id)) || "").slice(0, 80);
        await ref.update({ fase: "confirmar", nomeSp: nome, sid: String((eu && eu.id) || "").slice(0, 80), rt: G.cifrar(tok.refresh_token, SP_SEGREDO()), ate: Date.now() + 10 * 60000 });
        return pagina(200, "Conectar este Spotify?", `<p>O Guarito de <b>${G.esc(e.nome)}</b> (usuário ${G.esc(e.uid)}) vai se ligar à conta <b>${G.esc(nome)}</b> do Spotify.</p><p>Ele vê o que está tocando e, quando você pedir, toca, pausa e pula. Não muda suas playlists.</p>`,
          `<form method="post" action="${RETORNO_SP}"><input type="hidden" name="estado" value="${G.esc(estado)}"><button>Conectar</button></form><small>Se não foi você que pediu isso no seu Guarito, é só fechar esta página.</small>`);
      }
      if (req.method === "POST") {
        const estado = String((req.body && req.body.estado) || "");
        if (estado.length < 20) return falha(400, "O pedido chegou incompleto.");
        const ref = estados.doc(S.idEstado(estado));
        const r = await db().runTransaction(async tx => {
          const snap = await tx.get(ref), e = snap.exists && snap.data();
          if (!e || e.fase !== "confirmar" || e.ate < Date.now()) return null;
          const conta = spDoc(e.uid), atual = await tx.get(conta);
          tx.delete(ref);
          tx.set(conta, { uid: e.uid, nome: e.nomeSp, sid: e.sid, rt: e.rt, erro: "", mostrar: atual.exists ? atual.data().mostrar !== false : true,
            criado: atual.exists ? atual.data().criado || Date.now() : Date.now() });
          return e.uid;
        });
        if (!r) return falha(400, "Este pedido de conexão venceu ou já foi usado.");
        spAcessos.delete(r); spOuvindo.delete(r);
        return pagina(200, "Spotify conectado!", "<p>Pode fechar esta página e voltar para o Guarito. Toque em “Já autorizei” e é só pedir uma música.</p>");
      }
      return falha(405, "Pedido inválido.");
    } catch (e) {
      console.error("Erro em retornospotify", e && e.code, e && e.message);
      return falha(semBanco(e) ? 503 : 500, "Tive um problema do meu lado.");
    }
  }
);

/* ---------- Equipe: presença, "ouvindo agora" e recadinhos entre colegas (functions/equipe.js) ---------- */
exports.equipe = require("./equipe").funcao({ onRequest, ORIGENS, db, quemE, semBanco });
