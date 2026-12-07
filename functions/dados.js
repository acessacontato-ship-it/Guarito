// Junta os dados de dois aparelhos, item por item. Usado pela função sincronizar (e testado à parte).
const DIA = 864e5;
const txt = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const num = v => (typeof v === "number" && isFinite(v) ? v : 0);
const data = v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
// cada pessoa cadastra as próprias áreas; aqui só se confere o formato da chave (o app corrige uma chave que não exista mais)
const area = v => (typeof v === "string" && /^[a-z][a-z0-9]{0,20}$/.test(v) ? v : "");
const palavra = (v, padrao) => (typeof v === "string" && /^[a-z]{1,12}$/.test(v) ? v : padrao);

// Só passam os campos conhecidos, com tipo e tamanho conferidos.
const FORMAS = {
  tasks: t => ({ id: t.id, a: area(t.a), t: txt(t.t, 200), date: data(t.date), d: t.d ? 1 : 0, ...(t.d && data(t.f) ? { f: t.f } : {}), note: t.note ? 1 : 0, u: num(t.u) }),
  events: e => ({ id: e.id, a: area(e.a), date: data(e.date), t: /^\d{2}:\d{2}$/.test(e.t) ? e.t : "00:00", title: txt(e.title, 120), where: txt(e.where, 120), u: num(e.u) }),
  bills: b => ({ id: b.id, kind: ["boleto", "fatura", "assinatura"].includes(b.kind) ? b.kind : "boleto", name: txt(b.name, 120), src: txt(b.src, 60), val: num(b.val), date: data(b.date), code: txt(b.code, 120), paid: b.paid ? 1 : 0, ...(b.paid && data(b.pg) ? { pg: b.pg } : {}), u: num(b.u) }),
  mem: m => ({ id: m.id, t: txt(m.t, 300), u: num(m.u) }),
  areas: a => ({ id: a.id, name: txt(a.name, 40).trim() || "Área", ic: palavra(a.ic, "estrela"), cor: palavra(a.cor, "pessoal"), o: num(a.o), u: num(a.u) }),
};
const COLS = Object.keys(FORMAS);
// Aparência (personagem, cores, fundo, decoração): um texto só, que o app monta e confere ao ler. Aqui só se limita o tamanho.
const prefs = v => (v && typeof v === "object" && typeof v.j === "string" && v.j.length <= 12000 ? { u: Math.min(num(v.u), Date.now() + 60000), j: v.j } : null);
const idOk = id => Number.isSafeInteger(id) && id > 0;

function limpar(p) {
  const o = { real: p && p.real ? 1 : 0 };
  for (const c of COLS) {
    const lista = p && Array.isArray(p[c]) ? p[c].slice(0, 3000) : [];
    o[c] = [];
    for (const it of lista) {
      if (!it || typeof it !== "object" || !idOk(it.id)) continue;
      if (it.x) o[c].push({ id: it.id, u: num(it.u), x: 1 });
      else {
        const f = FORMAS[c](it);
        if ((c === "events" || c === "bills") && !f.date) continue;
        o[c].push(f);
      }
    }
  }
  const log = p && Array.isArray(p.log) ? p.log.slice(0, 300) : [];
  o.log = log.filter(l => l && typeof l === "object" && idOk(l.id)).map(l => ({ id: l.id, t: txt(l.t, 200), ts: num(l.ts) }));
  const pf = prefs(p && p.prefs); if (pf) o.prefs = pf;
  return o;
}

// Vale o item com a alteração mais recente; no empate, uma regra fixa para todos os aparelhos chegarem ao mesmo resultado.
function juntar(a, b, agora = Date.now()) {
  const o = { real: a.real || b.real ? 1 : 0 };
  for (const c of COLS) {
    const m = new Map();
    for (const it of [...(a[c] || []), ...(b[c] || [])]) {
      const p = m.get(it.id);
      if (!p || it.u > p.u || (it.u === p.u && JSON.stringify(it) > JSON.stringify(p))) m.set(it.id, it);
    }
    // itens apagados ficam marcados por 60 dias, para a exclusão chegar a todos os aparelhos
    o[c] = [...m.values()].filter(it => !(it.x && it.u < agora - 60 * DIA)).sort((x, y) => x.id - y.id);
  }
  const lm = new Map();
  for (const l of [...(a.log || []), ...(b.log || [])]) lm.set(l.id, l);
  o.log = [...lm.values()].sort((x, y) => y.ts - x.ts || y.id - x.id).slice(0, 100);
  // aparência: vale a alteração mais recente; quem não mandou nada (app antigo) não apaga o que já existe
  const pa = a.prefs, pb = b.prefs;
  const pf = !pa ? pb : !pb ? pa : pb.u > pa.u || (pb.u === pa.u && pb.j > pa.j) ? pb : pa;
  if (pf) o.prefs = pf;
  return o;
}

module.exports = { juntar, limpar };
