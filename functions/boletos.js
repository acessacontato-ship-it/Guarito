// Contas que chegam por e-mail: o servidor lê vencimento, valor e código (no texto ou no PDF) e guarda em Contas.
// Tudo por regras, sem IA e sem custo. Olha os últimos 35 dias, lidos ou não, na entrada ou arquivados (spam e lixeira ficam de fora).
//
// guarito_boletos/{uid} { em: última busca, vistos: [id do e-mail], chaves: [conta já guardada] }
const crypto = require("crypto");
const G = require("./gmail"), R = require("./resumo");
const { juntar, limpar } = require("./dados");
const BUSCA = 'newer_than:35d -in:sent -in:drafts {boleto fatura aluguel vencimento condomínio mensalidade cobrança iptu ipva darf "conta de luz" "conta de água" "conta de energia" filename:boleto filename:fatura}';
const INTERVALO = 20 * 60000, POR_VEZ = 40, PDFS = 6, PDF_MAX = 1500000;

// o mesmo e-mail dá sempre o mesmo número: apagar ou marcar como paga no app vale mais que uma nova leitura
const idDe = t => parseInt(crypto.createHash("sha256").update("boleto:" + t).digest("hex").slice(0, 12), 16) + 1;
function pdfs(parte, nivel = 0, o = []) {
  if (!parte || nivel > 8) return o;
  const b = parte.body || {};
  if ((parte.mimeType === "application/pdf" || /\.pdf$/i.test(parte.filename || "")) && b.attachmentId && b.size <= PDF_MAX) o.push({ id: b.attachmentId, nome: parte.filename || "" });
  for (const p of parte.parts || []) pdfs(p, nivel + 1, o);
  return o;
}
async function textoPdf(b64) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(Buffer.from(b64, "base64url")));
  if (doc.numPages > 6) return ""; // livro, contrato ou catálogo: não é boleto
  const { text } = await extractText(doc, { mergePages: true });
  return String(text).slice(0, 12000);
}

// contas: [{ doc (guarito_gmail), at (token de acesso) }]; get(at, caminho) lê o Gmail
async function varrer({ db, uid, contas, get, agora = Date.now(), hoje }) {
  const refV = db.collection("guarito_boletos").doc(uid), sv = await refV.get(), v = sv.exists ? sv.data() : {};
  if (agora - (v.em || 0) < INTERVALO) return 0;
  await refV.set({ em: agora }, { merge: true }); // já marca, para dois aparelhos não lerem a mesma coisa ao mesmo tempo
  const vistos = new Set(v.vistos || []), chaves = new Set(v.chaves || []), novas = [], lidos = [];
  let faltam = POR_VEZ, pdfsLidos = 0;
  for (const { id: conta, at } of contas) {
    let ids = [];
    try { ids = ((await get(at, "messages?maxResults=60&q=" + encodeURIComponent(BUSCA))).messages || []).map(m => String(m.id)); }
    catch (e) { console.error("Erro ao procurar contas", e.message); continue; }
    for (const gid of ids) {
      if (faltam <= 0) break;
      if (vistos.has(gid)) continue;
      faltam--;
      try {
        const msg = await get(at, "messages/" + gid + "?format=full"), m = { ...G.resumir(msg), corpo: G.textoDe(msg.payload, 8000) };
        const anexos = pdfs(msg.payload);
        let c = R.lerConta(m);
        const pista = R.contaAPagar(m) || anexos.some(a => /boleto|fatura|aluguel|cobran|venc|2via|segunda.?via/i.test(a.nome));
        if ((!c || !c.code) && pista) for (const a of anexos.slice(0, 2)) {
          if (pdfsLidos >= PDFS) break;
          pdfsLidos++;
          try {
            const p = R.lerConta({ ...m, anexo: await textoPdf((await get(at, "messages/" + gid + "/attachments/" + a.id)).data) });
            if (p && (p.code || !c)) { c = p; break; }
          } catch (e) { console.error("PDF que não deu para ler", e && e.name); } // com senha ou só imagem
        }
        lidos.push(gid);
        // vencida há mais de 5 dias: provavelmente já paga, não entra
        if (!c || (!c.code && R.propaganda(m)) || c.date < R.somaDias(hoje, -5)) continue;
        // lembrete repetido da mesma conta
        const ks = [c.code && "c" + c.code, m.end + "|" + c.date + "|" + (c.val || "")].filter(Boolean).map(k => crypto.createHash("sha256").update(k).digest("hex").slice(0, 16));
        const rep = ks.some(k => chaves.has(k)); ks.forEach(k => chaves.add(k));
        if (!rep) novas.push({ id: idDe(conta + ":" + gid), kind: c.kind, name: c.name, src: "E-mail de " + m.de.slice(0, 48), val: c.val, date: c.date, code: c.code, paid: 0, u: Math.min(m.ts || agora, agora) });
      } catch (e) { console.error("Erro ao ler conta por e-mail", e.message); }
    }
  }
  let n = 0;
  if (novas.length) {
    const ref = db.collection("guarito_dados").doc(uid);
    n = await db.runTransaction(async tx => {
      const s = await tx.get(ref); if (!s.exists) return 0; // ainda não usou o app
      const atual = limpar(JSON.parse(s.data().json)), vivas = atual.bills.filter(b => !b.x);
      // a mesma conta já posta à mão (foto do boleto): não repete
      const entra = novas.filter(b => !vivas.some(a => (b.code && String(a.code || "").replace(/\D/g, "") === b.code) || (a.date === b.date && a.val === b.val && b.val > 0)));
      if (!entra.length) return 0;
      const texto = JSON.stringify(juntar(atual, limpar({ bills: entra }), agora));
      if (texto.length > 900000) return 0;
      tx.set(ref, { json: texto, atualizado: agora }); return entra.length;
    });
  }
  if (lidos.length) await refV.set({ em: agora, vistos: [...lidos, ...(v.vistos || [])].slice(0, 800), chaves: [...chaves].slice(-400) });
  return n;
}
module.exports = { varrer, BUSCA, idDe, textoPdf };
