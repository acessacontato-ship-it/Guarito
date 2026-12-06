// Ponte entre o app Guarito e o Claude.
// A chave da API fica só aqui no servidor (variável ANTHROPIC_API_KEY, gravada na publicação a partir do segredo do GitHub).
// O app manda a conversa e a lista de ferramentas; as ferramentas rodam no próprio app, que devolve os resultados.
const { onRequest } = require("firebase-functions/v2/https");
const Anthropic = require("@anthropic-ai/sdk");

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
    const codigo = process.env.GUARITO_CODIGO;
    if (!codigo || req.get("x-guarito-codigo") !== codigo) return res.status(401).json({ erro: "codigo" });
    if (!liberado()) return res.status(429).json({ erro: "limite" });

    const { messages, tools } = req.body || {};
    if (!Array.isArray(messages) || !messages.length || messages.length > 60 || JSON.stringify(messages).length > 300000)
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
