// Equipe: quem está por aqui (personagem, cores, frase, o que está ouvindo) e os recadinhos entre colegas.
// Tudo dentro da cota grátis do Firestore: o app pergunta mais ou menos uma vez por minuto só com a tela acesa,
// a presença só é gravada quando muda ou a cada 2 minutos, e a lista da equipe fica 15 s em memória.
//
// Coleções:
//   guarito_presenca/{uid}  { nome, av, cores, frase, visto, ativo, u } + `ouvindo` (gravado pela função do Spotify, com merge)
//   guarito_recados/{id}    { de, deNome, para, txt, papel, selo, av, cores, em, lido }
const RECADO_MAX = 500, FRASE_MAX = 60, GUARDA_DIAS = 120;
const PAPEIS = ["rosa", "lilas", "menta", "creme", "ceu"], SELOS = ["coracao", "estrela", "cafe", "flor", "raio", "sol"];
const ONLINE_MS = 150000, OUVINDO_MS = 10 * 60000;

const textoLimpo = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max);
const avOk = v => typeof v === "string" && /^[a-z]{2,16}$/.test(v) ? v : "guarito";
const coresOk = v => Array.isArray(v) && v.length === 4 && v.every(c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) ? v.map(c => c.toLowerCase()) : null;
const urlOk = (v, re) => typeof v === "string" && v.length < 400 && re.test(v) ? v : "";
function ouvindoPublico(o, agora) {
  if (!o || typeof o !== "object" || !o.tocando || !(o.em > agora - OUVINDO_MS)) return null;
  const titulo = textoLimpo(o.titulo, 120); if (!titulo) return null;
  return { titulo, artista: textoLimpo(o.artista, 120), em: o.em,
    capa: urlOk(o.capa, /^https:\/\/i\.scdn\.co\/image\/[A-Za-z0-9]+$/), link: urlOk(o.link, /^https:\/\/open\.spotify\.com\/[a-z]+\/[A-Za-z0-9]+(\?[^\s"'<>]*)?$/) };
}
function recadoPublico(d) {
  const r = d.data();
  return { id: d.id, de: r.de, deNome: r.deNome, para: r.para, txt: r.txt, papel: r.papel, selo: r.selo, av: r.av, cores: r.cores || null, em: r.em, lido: r.lido || 0 };
}
const idRecado = () => Date.now().toString(36).padStart(9, "0") + require("crypto").randomBytes(5).toString("hex");

exports.funcao = ({ onRequest, ORIGENS, db, quemE, semBanco }) => {
  let cacheUsu = null, cacheUsuAte = 0, cachePres = null, cachePresAte = 0;
  const minhas = new Map(); // uid -> o que foi gravado por último (para não gravar o que não mudou)
  const envios = new Map(); let janela = 0;
  async function usuarios() {
    if (cacheUsu && cacheUsuAte > Date.now()) return cacheUsu;
    const s = await db().collection("guarito_usuarios").select("nome").get();
    cacheUsu = new Map(s.docs.map(d => [d.id, d.data().nome || d.id])); cacheUsuAte = Date.now() + 10 * 60000;
    return cacheUsu;
  }
  async function presencas() {
    if (cachePres && cachePresAte > Date.now()) return cachePres;
    const s = await db().collection("guarito_presenca").get();
    cachePres = new Map(s.docs.map(d => [d.id, d.data()])); cachePresAte = Date.now() + 15000;
    return cachePres;
  }
  async function equipe(quem) {
    const [us, pr] = await Promise.all([usuarios(), presencas()]), agora = Date.now();
    return [...us.keys()].map(uid => {
      const p = pr.get(uid) || {};
      return { usuario: uid, nome: us.get(uid), eu: uid === quem.uid, av: avOk(p.av), cores: coresOk(p.cores), frase: textoLimpo(p.frase, FRASE_MAX),
        visto: p.visto || 0, online: !!(p.ativo && p.visto > agora - ONLINE_MS), ouvindo: ouvindoPublico(p.ouvindo, agora) };
    }).sort((a, b) => (b.eu - a.eu) || (b.online - a.online) || a.nome.localeCompare(b.nome, "pt-BR"));
  }
  async function novas(uid) {
    const s = await db().collection("guarito_recados").where("para", "==", uid).where("lido", "==", 0).get();
    return s.docs.map(recadoPublico).sort((a, b) => a.em - b.em).slice(0, 20);
  }

  return onRequest(
    { region: "us-central1", cors: ORIGENS, timeoutSeconds: 20, memory: "256MiB", maxInstances: 2, concurrency: 30 },
    async (req, res) => {
      if (req.method !== "POST") return res.status(405).json({ erro: "metodo" });
      const quem = await quemE(req, res); if (!quem) return;
      const b = req.body || {}, op = b.op, agora = Date.now();
      if (JSON.stringify(b).length > 8000) return res.status(400).json({ erro: "tamanho" });
      try {
        if (op === "pulso") {
          // o aparelho conta como está a pessoa; grava só se mudou algo ou se faz 2 min
          const eu = b.eu || {}, ativo = b.ativo !== false;
          // a frase só vem quando a pessoa mudou nela (assim um aparelho antigo não apaga a frase escrita no outro)
          const meu = { nome: quem.nome, av: avOk(eu.av), cores: coresOk(eu.cores), ativo, ...(typeof eu.frase === "string" ? { frase: textoLimpo(eu.frase, FRASE_MAX) } : {}) };
          const sig = JSON.stringify(meu), ult = minhas.get(quem.uid);
          if (!ult || ult.sig !== sig || ult.em < agora - 120000) {
            await db().collection("guarito_presenca").doc(quem.uid).set({ ...meu, visto: agora, u: agora }, { merge: true });
            minhas.set(quem.uid, { sig, em: agora });
            if (cachePres) cachePres.set(quem.uid, { ...(cachePres.get(quem.uid) || {}), ...meu, visto: agora });
          }
          return res.json({ equipe: await equipe(quem), novas: await novas(quem.uid), agora });
        }
        if (op === "enviar") {
          const para = String(b.para || "").toLowerCase(), txt = textoLimpo(String(b.txt || "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n"), RECADO_MAX);
          if (!txt) return res.status(400).json({ erro: "vazio" });
          if (para === quem.uid) return res.status(400).json({ erro: "para" });
          const us = await usuarios(); if (!us.has(para)) { cacheUsuAte = 0; if (!(await usuarios()).has(para)) return res.status(404).json({ erro: "para" }); }
          // freio: 40 recados por hora por pessoa (por instância)
          const hora = Math.floor(agora / 3600000); if (hora !== janela) { janela = hora; envios.clear(); }
          const n = (envios.get(quem.uid) || 0) + 1; envios.set(quem.uid, n); if (n > 40) return res.status(429).json({ erro: "limite" });
          const pres = (await presencas()).get(quem.uid) || {};
          const r = { de: quem.uid, deNome: quem.nome, para, txt, papel: PAPEIS.includes(b.papel) ? b.papel : PAPEIS[0], selo: SELOS.includes(b.selo) ? b.selo : SELOS[0],
            av: avOk(b.av || pres.av), cores: coresOk(b.cores) || coresOk(pres.cores), em: agora, lido: 0 };
          const id = idRecado();
          await db().collection("guarito_recados").doc(id).set(r);
          return res.json({ ok: true, recado: { id, ...r } });
        }
        if (op === "lido") {
          const ids = Array.isArray(b.ids) ? b.ids.slice(0, 30).map(String).filter(x => /^[a-z0-9]{10,40}$/.test(x)) : [];
          let n = 0;
          for (const id of ids) {
            const ref = db().collection("guarito_recados").doc(id), s = await ref.get();
            if (s.exists && s.data().para === quem.uid && !s.data().lido) { await ref.update({ lido: agora }); n++; }
          }
          return res.json({ ok: true, n });
        }
        if (op === "cartas") {
          // recebidas e enviadas, as mais recentes; as muito antigas são apagadas aqui mesmo
          const [rec, env] = await Promise.all([
            db().collection("guarito_recados").where("para", "==", quem.uid).get(),
            db().collection("guarito_recados").where("de", "==", quem.uid).get()]);
          const velho = agora - GUARDA_DIAS * 864e5, todas = [...rec.docs, ...env.docs].map(d => ({ d, em: d.data().em || 0, pub: recadoPublico(d) }));
          await Promise.all(todas.filter(x => x.em < velho).map(x => x.d.ref.delete()));
          const lista = todas.filter(x => x.em >= velho).map(x => x.pub).sort((a, b) => b.em - a.em).slice(0, 80);
          return res.json({ cartas: lista });
        }
        return res.status(400).json({ erro: "op" });
      } catch (e) {
        if (semBanco(e)) { console.error("Firestore indisponível", e.code, e.message); return res.status(503).json({ erro: "banco" }); }
        console.error("Erro em equipe", e && e.code, e && e.message);
        res.status(500).json({ erro: "interno" });
      }
    });
};
exports._teste = { textoLimpo, ouvindoPublico, coresOk, avOk };
