// Resumo do fim do dia e o que conta como e-mail importante.
// O mesmo arquivo roda no servidor (require) e no app (index.html carrega functions/resumo.js), para os dois contarem igual.
(function (raiz, fazer) {
  if (typeof module === "object" && module.exports) module.exports = fazer();
  else raiz.GResumo = fazer();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const DIA = 864e5;
  const plural = (n, s, p) => n + " " + (n === 1 ? s : p || s + "s");
  const juntaE = a => (a.length > 1 ? a.slice(0, -1).join(", ") + " e " + a[a.length - 1] : a[0] || "");
  const semAcento = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // "2026-12-07" mais n dias, sem depender do fuso de quem roda
  function somaDias(iso, n) {
    const [y, m, d] = String(iso).split("-").map(Number), t = new Date(Date.UTC(y, m - 1, d) + n * DIA);
    return t.getUTCFullYear() + "-" + String(t.getUTCMonth() + 1).padStart(2, "0") + "-" + String(t.getUTCDate()).padStart(2, "0");
  }
  const diasEntre = (a, b) => { const p = s => { const [y, m, d] = String(s).split("-").map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((p(b) - p(a)) / DIA); };

  // Preferências do fim do dia (ficam junto da aparência, sincronizadas entre os aparelhos da conta)
  const PADRAO = { on: 1, hora: "18:00", uteis: 0, notif: 1, imp: 1, alertas: 1, contas: 1, cartas: 1, gmail: 1, vip: [], palavras: ["urgente", "prazo", "importante", "intimação", "vence hoje"] };
  function config(c) {
    c = c && typeof c === "object" ? c : {};
    const lista = (v, max) => (Array.isArray(v) ? v.filter(x => typeof x === "string").map(x => x.trim().slice(0, 60)).filter(Boolean).slice(0, max) : null);
    return {
      on: c.on === 0 ? 0 : 1,
      hora: typeof c.hora === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.hora) ? c.hora : PADRAO.hora,
      uteis: c.uteis ? 1 : 0,
      notif: c.notif === 0 ? 0 : 1, imp: c.imp === 0 ? 0 : 1, alertas: c.alertas === 0 ? 0 : 1,
      contas: c.contas === 0 ? 0 : 1, cartas: c.cartas === 0 ? 0 : 1, gmail: c.gmail === 0 ? 0 : 1,
      vip: lista(c.vip, 30) || [], palavras: lista(c.palavras, 30) || PADRAO.palavras.slice(),
    };
  }
  // Fim de semana não tem resumo para quem escolheu só dias úteis. dia = "AAAA-MM-DD"
  function temResumo(cfg, dia) {
    cfg = config(cfg); if (!cfg.on) return false;
    if (!cfg.uteis) return true;
    const [y, m, d] = dia.split("-").map(Number), s = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return s !== 0 && s !== 6;
  }

  // ----- e-mail importante -----
  const ALERTAS = [
    [/alerta de seguran[cç]a|novo (login|acesso)|nova conex[aã]o|atividade suspeita|tentativa de (login|acesso)|senha (foi )?(alterada|redefinida)|proteja (a )?sua conta|security alert|new sign-in/i, "Alerta de segurança"],
    [/pagamento (foi )?(recusado|negado)|n[aã]o conseguimos (cobrar|processar)|atualize (a|sua) forma de pagamento|cart[aã]o (foi )?recusado/i, "Pagamento recusado"],
  ];
  // Conta a pagar: fatura, boleto, vencimento, cobrança, segunda via, guias e impostos. Vale também para e-mail automático
  // (que o Gmail põe em "Atualizações"), mas nunca para propaganda nem para aviso de que já foi pago.
  const CONTA = /(^|[^a-z0-9])(faturas?|boletos?|vencimentos?|vence(m)?( hoje| amanha| em)?|vencid[ao]s?|cobrancas?|2a via|segunda via|pagamento (pendente|em aberto|em atraso|agendado para)|conta (de (luz|agua|energia|telefone|celular|internet|gas|condominio)|digital|disponivel|chegou)|mensalidades?|darf|das mei|das do simples|iptu|ipva|guia de (recolhimento|pagamento)|aviso de debito|debito (em aberto|pendente))($|[^a-z0-9])/;
  const PAGO = /(^|[^a-z0-9])(pagamento (confirmado|recebido|aprovado|realizado|efetuado)|recebemos (o )?(seu )?pagamento|comprovante|foi pag[ao]|quitad[ao]|nota fiscal emitida)($|[^a-z0-9])/;
  function contaAPagar(m) {
    const t = semAcento(String(m.assunto || "") + " " + String(m.corpo || "").slice(0, 160)).replace(/2ª/g, "2a");
    return CONTA.test(t) && !PAGO.test(t);
  }
  // m: {de, end (endereço), assunto, corpo, lbl: [rótulos do Gmail], lista: 1 se veio de lista ou propaganda}
  function importante(m, cfg) {
    cfg = config(cfg);
    if (!m) return "";
    const de = semAcento(m.de) + " " + semAcento(m.end), ass = String(m.assunto || ""), cab = ass + " " + String(m.de || "");
    const lbl = Array.isArray(m.lbl) ? m.lbl : [];
    for (const v of cfg.vip) { const x = semAcento(v); if (x.length >= 3 && de.includes(x)) return "De " + (m.de || v) + ", que você marcou como importante"; }
    if (cfg.alertas) for (const [re, nome] of ALERTAS) if (re.test(cab) || re.test(String(m.corpo || "").slice(0, 300))) return nome;
    const propaganda = lbl.includes("CATEGORY_PROMOTIONS") || lbl.includes("CATEGORY_SOCIAL") || lbl.includes("CATEGORY_FORUMS");
    if (propaganda) return "";
    if (cfg.contas && contaAPagar(m)) return "Conta a pagar";
    const a = semAcento(ass);
    for (const p of cfg.palavras) {
      const x = semAcento(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (x.length >= 3 && new RegExp("(^|[^a-z0-9])" + x + "($|[^a-z0-9])").test(a)) return "O assunto fala em “" + p + "”";
    }
    if (cfg.gmail && lbl.includes("IMPORTANT") && !m.lista && !lbl.includes("CATEGORY_UPDATES")) return "Escrito por uma pessoa e marcado como importante pelo Gmail";
    return "";
  }

  // ----- o dia -----
  // dados: como o app guarda e sincroniza (datas "AAAA-MM-DD"); hoje: "AAAA-MM-DD"; mail: {novos, respondidos, enviados, importantes:[...]} ou null
  function dia(dados, hoje, mail) {
    dados = dados || {};
    const vivo = a => (Array.isArray(a) ? a.filter(x => x && !x.x) : []);
    const tarefas = vivo(dados.tasks), eventos = vivo(dados.events), contas = vivo(dados.bills);
    const amanha = somaDias(hoje, 1);
    const nomes = {}; for (const a of vivo(dados.areas)) nomes["z" + a.id] = a.name;
    const T = t => ({ id: t.id, t: t.t, a: t.a, area: nomes[t.a] || "", date: t.date || null, atraso: t.date ? Math.max(0, diasEntre(t.date, hoje)) : 0 });
    const feitas = tarefas.filter(t => t.d && t.f === hoje).map(T);
    const pendentes = tarefas.filter(t => !t.d && t.date && t.date <= hoje).map(T).sort((x, y) => y.atraso - x.atraso);
    const evHoje = eventos.filter(e => e.date === hoje).sort((x, y) => String(x.t).localeCompare(String(y.t))).map(e => ({ id: e.id, title: e.title, t: e.t, a: e.a }));
    const aPagar = contas.filter(b => !b.paid && b.kind !== "assinatura");
    const B = b => ({ id: b.id, name: b.name, val: +b.val || 0, date: b.date, kind: b.kind });
    const c = {
      pagas: contas.filter(b => b.paid && b.pg === hoje).map(B),
      hoje: aPagar.filter(b => b.date === hoje).map(B),
      atrasadas: aPagar.filter(b => b.date < hoje).map(B).sort((x, y) => x.date.localeCompare(y.date)),
      amanha: aPagar.filter(b => b.date === amanha).map(B),
    };
    const prox = { tarefas: tarefas.filter(t => !t.d && t.date === amanha).length, eventos: eventos.filter(e => e.date === amanha).length };
    const r = { hoje, feitas, pendentes, eventos: evHoje, contas: c, amanha: prox, email: mail || null };

    // frases: uma curta para a notificação e outra para o Guarito falar
    const partes = [], curtas = [];
    const nf = feitas.length, np = pendentes.length;
    if (nf || np) {
      partes.push(nf ? "Você concluiu " + plural(nf, "tarefa") + (np ? " e " + plural(np, "ficou", "ficaram") + " para depois" : "") : plural(np, "tarefa ficou", "tarefas ficaram") + " para depois");
      curtas.push((nf ? plural(nf, "feita") : "") + (nf && np ? ", " : "") + (np ? plural(np, "pendente") : ""));
    } else partes.push("Não havia tarefas com prazo para hoje");
    if (mail) {
      const ni = (mail.importantes || []).length;
      partes.push(mail.novos ? "Chegaram " + plural(mail.novos, "e-mail novo", "e-mails novos") + (mail.respondidos ? " e você respondeu " + mail.respondidos : "") : mail.respondidos ? "Você respondeu " + plural(mail.respondidos, "e-mail") : "Nenhum e-mail novo hoje");
      curtas.push(plural(mail.novos || 0, "e-mail", "e-mails") + (mail.respondidos ? " (" + mail.respondidos + " respondido" + (mail.respondidos > 1 ? "s" : "") + ")" : ""));
      if (ni) { partes.push(plural(ni, "e-mail importante ainda espera", "e-mails importantes ainda esperam") + " por você"); curtas.push(plural(ni, "importante")); }
    }
    const cs = [];
    if (c.pagas.length) cs.push("pagou " + plural(c.pagas.length, "conta"));
    if (c.atrasadas.length) cs.push(plural(c.atrasadas.length, "conta está atrasada", "contas estão atrasadas"));
    if (c.hoje.length) cs.push(c.hoje.length === 1 ? "“" + c.hoje[0].name + "” vence hoje" : plural(c.hoje.length, "conta vence", "contas vencem") + " hoje");
    if (c.amanha.length) cs.push(c.amanha.length === 1 ? "“" + c.amanha[0].name + "” vence amanhã" : plural(c.amanha.length, "conta vence", "contas vencem") + " amanhã");
    if (cs.length) { const f = juntaE(cs); partes.push(f.charAt(0).toUpperCase() + f.slice(1)); }
    const contasCurta = c.atrasadas.length + c.hoje.length;
    if (contasCurta) curtas.push(plural(contasCurta, "conta a pagar", "contas a pagar"));
    else if (c.pagas.length) curtas.push(plural(c.pagas.length, "conta paga", "contas pagas"));
    r.frase = partes.join(". ") + ".";
    r.curta = curtas.join(" · ") || "Tudo tranquilo por aqui.";
    r.titulo = np === 0 && nf > 0 ? "Dia fechado, tudo feito!" : "Como foi o seu dia";
    return r;
  }

  return { PADRAO, config, temResumo, importante, contaAPagar, dia, somaDias };
});
