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
      if (op === "sair") { sessoes.delete(quem.sessao); await db().collection("guarito_sessoes").doc(quem.sessao).delete(); return res.json({ ok: true }); }
      return res.status(400).json({ erro: "op" });
    } catch (e) {
      if (semBanco(e)) { console.error("Firestore indisponível", e.code, e.message); return res.status(503).json({ erro: "banco" }); }
      console.error("Erro em conta", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);
