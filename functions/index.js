// Ponte entre o app Guarito e o Claude.
// A chave da API fica só aqui no servidor (variável ANTHROPIC_API_KEY, gravada na publicação a partir do segredo do GitHub).
// O app manda a conversa e a lista de ferramentas; as ferramentas rodam no próprio app, que devolve os resultados.
const { onRequest } = require("firebase-functions/v2/https");
const Anthropic = require("@anthropic-ai/sdk");
const crypto = require("crypto");
const { juntar, limpar } = require("./dados");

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

// Código de acesso: comparação em tempo constante e freio contra tentativa e erro.
// Depois de 8 códigos errados no mesmo minuto (por endereço) ou 100 no total, a instância recusa novas tentativas até o minuto virar.
let janelaErros = 0, errosTotal = 0; const errosPorIp = new Map();
function codigoConfere(req) {
  const certo = process.env.GUARITO_CODIGO, veio = req.get("x-guarito-codigo") || "";
  if (!certo) return false;
  const a = crypto.createHash("sha256").update(certo).digest(), b = crypto.createHash("sha256").update(veio).digest();
  return crypto.timingSafeEqual(a, b);
}
// Devolve true se o pedido pode seguir; senão já respondeu (401 ou 429).
function autorizado(req, res) {
  const agora = Math.floor(Date.now() / 60000);
  if (agora !== janelaErros) { janelaErros = agora; errosTotal = 0; errosPorIp.clear(); }
  // o último endereço do X-Forwarded-For é o que a infraestrutura do Google viu; os anteriores podem ser inventados por quem chama
  const xff = (req.get("x-forwarded-for") || "").split(",").map(x => x.trim()).filter(Boolean);
  const ip = xff.length ? xff[xff.length - 1] : req.ip || "?";
  if (errosTotal >= 100 || (errosPorIp.get(ip) || 0) >= 8) { res.status(429).json({ erro: "limite" }); return false; }
  if (!codigoConfere(req)) {
    errosTotal++; errosPorIp.set(ip, (errosPorIp.get(ip) || 0) + 1);
    res.status(401).json({ erro: "codigo" }); return false;
  }
  return true;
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
    if (!autorizado(req, res)) return;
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
      if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ erro: "limite" });
      if (e instanceof Anthropic.AuthenticationError) { console.error("Chave da API inválida"); return res.status(500).json({ erro: "chave" }); }
      if (e instanceof Anthropic.BadRequestError) { console.error("Pedido recusado:", e.message); return res.status(400).json({ erro: "pedido" }); }
      if (e instanceof Anthropic.APIError) { console.error("Erro da API", e.status, e.message); return res.status(502).json({ erro: "api" }); }
      console.error(e);
      res.status(500).json({ erro: "interno" });
    }
  }
);

// Dados do Tulio (tarefas, agenda, contas, memória do Guarito) guardados no Firestore, para o tablet, o computador e o celular verem a mesma coisa.
// Cada aparelho manda o que tem; o servidor junta item por item (vale a alteração mais recente) e devolve o resultado.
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
let janelaSinc = 0, pedidosSinc = 0;
exports.sincronizar = onRequest(
  { region: "us-central1", cors: ORIGENS, timeoutSeconds: 30, memory: "256MiB", maxInstances: 2, concurrency: 20 },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
    if (!autorizado(req, res)) return;
    const agora = Math.floor(Date.now() / 60000);
    if (agora !== janelaSinc) { janelaSinc = agora; pedidosSinc = 0; }
    if (++pedidosSinc > 120) return res.status(429).json({ erro: "limite" });
    const corpo = req.body || {};
    if (JSON.stringify(corpo).length > 400000) return res.status(400).json({ erro: "tamanho" });
    const veio = limpar(corpo.dados);
    try {
      const ref = db().collection("guarito").doc("tulio");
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
      // banco ainda não criado no projeto (ou API desligada): o app avisa e segue guardando só no aparelho
      if (e && (e.code === 5 || e.code === 7 || /NOT_FOUND|does not exist|has not been used|is disabled/i.test(String(e.message)))) {
        console.error("Firestore indisponível", e.code, e.message);
        return res.status(503).json({ erro: "banco" });
      }
      console.error("Erro ao sincronizar", e && e.code, e && e.message);
      res.status(500).json({ erro: "interno" });
    }
  }
);
