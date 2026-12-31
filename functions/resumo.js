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
  const PADRAO = { on: 1, hora: "18:00", uteis: 0, notif: 1, imp: 1, alertas: 1, contas: 1, cartas: 1, tarefas: 1, gmail: 1, vip: [], mudos: [], palavras: ["urgente", "prazo", "importante", "intimação", "vence hoje"] };
  function config(c) {
    c = c && typeof c === "object" ? c : {};
    const lista = (v, max) => (Array.isArray(v) ? v.filter(x => typeof x === "string").map(x => x.trim().slice(0, 60)).filter(Boolean).slice(0, max) : null);
    return {
      on: c.on === 0 ? 0 : 1,
      hora: typeof c.hora === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.hora) ? c.hora : PADRAO.hora,
      uteis: c.uteis ? 1 : 0,
      notif: c.notif === 0 ? 0 : 1, imp: c.imp === 0 ? 0 : 1, alertas: c.alertas === 0 ? 0 : 1,
      contas: c.contas === 0 ? 0 : 1, cartas: c.cartas === 0 ? 0 : 1, gmail: c.gmail === 0 ? 0 : 1, tarefas: c.tarefas === 0 ? 0 : 1,
      vip: lista(c.vip, 30) || [], mudos: lista(c.mudos, 60) || [], palavras: lista(c.palavras, 30) || PADRAO.palavras.slice(),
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
  const CONTA = /(^|[^a-z0-9])(faturas?|boletos?|vencimentos?|vence(m)?( hoje| amanha| em)?|vencid[ao]s?|cobrancas?|2a via|segunda via|pagamento (pendente|em aberto|em atraso|agendado para)|alugue(l|is)|condominio|conta (de (luz|agua|energia|telefone|celular|internet|gas|condominio)|disponivel|chegou)|mensalidades?|darf|das mei|das do simples|iptu|ipva|guia de (recolhimento|pagamento)|aviso de debito|debito (em aberto|pendente))($|[^a-z0-9])/;
  const PAGO = /(^|[^a-z0-9])(pagamento (confirmado|recebido|aprovado|realizado|efetuado)|recebemos (o )?(seu )?pagamento|comprovante|foi pag[ao]|quitad[ao]|nota fiscal emitida)($|[^a-z0-9])/;
  // "Seu cupom vence hoje", "parcele a sua fatura", "limite pré-aprovado": têm palavra de conta, mas são propaganda
  const OFERTA = /(^|[^a-z0-9])(ofertas?|cupom|cupons|aproveite|promocao|promocoes|black friday|liquidacao|frete gratis|cashback|pre-aprovad[oa]|parcele|simule|sorteio|ganhe|ate \d+ ?% ?(off|de desconto)|\d+ ?% ?off|novidades|newsletter)($|[^a-z0-9])/;
  const oferta = m => OFERTA.test(semAcento(m.assunto));
  // termo que sozinho já quer dizer conta de verdade (serve para o e-mail que o Gmail jogou em Promoções)
  const FIRME = /(^|[^a-z0-9])(boletos?|faturas?|alugue(l|is)|condominio|2a via|segunda via|darf|iptu|ipva|conta de (luz|agua|energia|telefone|celular|internet|gas))($|[^a-z0-9])/;
  const textoConta = m => semAcento(String(m.assunto || "") + " " + String(m.corpo || "").slice(0, 300)).replace(/2ª/g, "2a");
  function contaAPagar(m) {
    const t = textoConta(m);
    if (linhaDe(String(m.assunto || "") + "\n" + String(m.corpo || "")) && !PAGO.test(semAcento(m.assunto))) return true;
    return CONTA.test(t) && !PAGO.test(t) && !oferta(m);
  }

  // ----- ler a conta: vencimento, valor e código de barras -----
  // Linha digitável de boleto bancário: 47 números, com ou sem pontos e espaços; os 3 primeiros blocos têm dígito verificador
  function linhaDe(texto) {
    const re = /(?:^|[^\d])(\d{5}[. ]?\d{5}\s{0,3}\d{5}[. ]?\d{6}\s{0,3}\d{5}[. ]?\d{6}\s{0,3}\d\s{0,3}\d{14})(?!\d)/g;
    let r; while ((r = re.exec(texto))) { const d = r[1].replace(/\D/g, ""); if (linhaOk(d)) return d; }
    return "";
  }
  const mod10 = s => { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { const n = s[i] * p; t += n > 9 ? n - 9 : n; p = 3 - p; } return (10 - (t % 10)) % 10; };
  const linhaOk = d => d.length === 47 && mod10(d.slice(0, 9)) === +d[9] && mod10(d.slice(10, 20)) === +d[20] && mod10(d.slice(21, 31)) === +d[31];
  const isoUTC = ms => new Date(ms).toISOString().slice(0, 10);
  // o fator de vencimento voltou a 1000 em 22/02/2025; das duas leituras possíveis vale a mais perto do dia do e-mail
  function daLinha(d, ts) {
    const f = +d.slice(33, 37), val = +d.slice(37) / 100;
    if (f < 1000) return { date: null, val };
    const a = Date.UTC(1997, 9, 7) + f * DIA, b = Date.UTC(2025, 1, 22) + (f - 1000) * DIA;
    return { date: isoUTC(Math.abs(a - ts) < Math.abs(b - ts) ? a : b), val };
  }
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  function dataDe(texto, ts) {
    const t = semAcento(texto).replace(/\s+/g, " "), cand = [];
    const chave = "(?:vencimento|vence(?:ra|u)?|vencendo|vcto|venc|pagar ate|pague ate|pagamento ate|valido ate)[^0-9]{0,40}?";
    const poe = (d, m, a) => {
      const base = new Date(ts); let y = a ? +a : base.getUTCFullYear(); if (y < 100) y += 2000;
      let x = Date.UTC(y, m - 1, d);
      if (!a) { if (x < ts - 180 * DIA) x = Date.UTC(y + 1, m - 1, d); else if (x > ts + 180 * DIA) x = Date.UTC(y - 1, m - 1, d); }
      const v = new Date(x); if (m >= 1 && m <= 12 && v.getUTCDate() === +d && x > ts - 45 * DIA && x < ts + 120 * DIA) cand.push(x);
    };
    let r;
    const n = new RegExp(chave + "(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{4}|\\d{2}))?(?!\\d)", "g"); while ((r = n.exec(t))) poe(+r[1], +r[2], r[3]);
    const e = new RegExp(chave + "(\\d{1,2})[oº]? de (" + MESES.join("|") + ")[a-z]*(?: de (\\d{4}))?", "g"); while ((r = e.exec(t))) poe(+r[1], MESES.indexOf(r[2]) + 1, r[3]);
    if (!cand.length && (r = new RegExp(chave + "(\\d{4})-(\\d{2})-(\\d{2})").exec(t))) poe(+r[3], +r[2], r[1]);
    return cand.length ? isoUTC(cand[0]) : null;
  }
  function valorDe(texto) {
    const t = semAcento(texto).replace(/\s+/g, " "), n = "r\\$ ?(\\d{1,3}(?:\\.\\d{3})+,\\d{2}|\\d+,\\d{2})";
    const r = new RegExp("(?:valor|total)[^0-9]{0,40}?" + n).exec(t) || new RegExp(n).exec(t);
    return r ? parseFloat(r[1].replace(/\./g, "").replace(",", ".")) : 0;
  }
  const TIPOS = [[/alugue(l|is)/, "Aluguel"], [/condominio/, "Condomínio"], [/conta de (luz|energia)/, "Conta de luz"], [/conta de agua/, "Conta de água"], [/internet|banda larga/, "Internet"],
    [/conta de (telefone|celular)/, "Telefone"], [/iptu/, "IPTU"], [/ipva/, "IPVA"], [/das mei|das do simples/, "DAS"], [/darf/, "DARF"], [/fatura/, "Fatura"], [/mensalidade/, "Mensalidade"]];
  // m: {de, assunto, corpo, ts, anexo: texto do PDF}. Volta {name, kind, date, val, code} ou null quando não dá para ter certeza de que é conta com vencimento
  function lerConta(m) {
    const corpo = String(m.assunto || "") + "\n" + String(m.corpo || ""), tudo = corpo + "\n" + String(m.anexo || ""), ts = m.ts || Date.now();
    const cab = semAcento(m.assunto), code = linhaDe(tudo);
    if (PAGO.test(cab) || (!code && (oferta(m) || PAGO.test(semAcento(corpo.slice(0, 400)))))) return null;
    if (!code && !CONTA.test(textoConta(m)) && !FIRME.test(semAcento(m.anexo).slice(0, 3000))) return null;
    const l = code ? daLinha(code, ts) : { date: null, val: 0 }, date = l.date || dataDe(tudo, ts);
    if (!date) return null;
    const val = l.val || valorDe(tudo); if (!code && !val) return null;
    const onde = cab + " " + semAcento(String(m.corpo || "").slice(0, 600)), tp = (TIPOS.find(x => x[0].test(cab)) || TIPOS.find(x => x[0].test(onde)) || [0, ""])[1], de = String(m.de || "").slice(0, 60);
    return { name: tp ? tp + " · " + de : de || "Boleto", kind: tp === "Fatura" ? "fatura" : "boleto", date, val, code };
  }

  // ----- propaganda: o que não merece aparecer junto do que importa -----
  const bate = (m, lista) => { const de = semAcento(m.de) + " " + semAcento(m.end); return lista.find(v => { const x = semAcento(v); return x.length >= 3 && de.includes(x); }); };
  function propaganda(m, cfg) {
    cfg = config(cfg); if (!m) return false;
    if (bate(m, cfg.vip)) return false;
    if (bate(m, cfg.mudos)) return true;
    const cab = String(m.assunto || "") + " " + String(m.de || "");
    if (ALERTAS.some(([re]) => re.test(cab))) return false;
    const l = Array.isArray(m.lbl) ? m.lbl : [], promo = l.includes("CATEGORY_PROMOTIONS") || l.includes("CATEGORY_SOCIAL");
    if (contaAPagar(m) && (!promo || FIRME.test(semAcento(m.assunto)))) return false;
    if (promo) return true;
    if (l.includes("CATEGORY_FORUMS")) return !l.includes("IMPORTANT");
    if (l.includes("CATEGORY_UPDATES")) return oferta(m);
    return !!m.lista && (oferta(m) || !l.includes("IMPORTANT"));
  }
  // m: {de, end (endereço), assunto, corpo, lbl: [rótulos do Gmail], lista: 1 se veio de lista ou propaganda}
  function importante(m, cfg) {
    cfg = config(cfg);
    if (!m) return "";
    const ass = String(m.assunto || ""), cab = ass + " " + String(m.de || "");
    const lbl = Array.isArray(m.lbl) ? m.lbl : [];
    const v = bate(m, cfg.vip); if (v) return "De " + (m.de || v) + ", que você marcou como importante";
    if (bate(m, cfg.mudos)) return "";
    if (cfg.alertas) for (const [re, nome] of ALERTAS) if (re.test(cab) || re.test(String(m.corpo || "").slice(0, 300))) return nome;
    if (propaganda(m, cfg)) return "";
    if (cfg.contas && contaAPagar(m)) return "Conta a pagar";
    const a = semAcento(ass);
    for (const p of cfg.palavras) {
      const x = semAcento(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (x.length >= 3 && new RegExp("(^|[^a-z0-9])" + x + "($|[^a-z0-9])").test(a)) return "O assunto fala em “" + p + "”";
    }
    if (cfg.gmail && lbl.includes("IMPORTANT") && !m.lista && !lbl.includes("CATEGORY_UPDATES")) return "Escrito por uma pessoa e marcado como importante pelo Gmail";
    return "";
  }

  // ----- lembretes: um aviso por dia para as contas e um para as tarefas, para o celular não virar uma fila de notificações -----
  function lembretes(dados, hoje, cfg) {
    cfg = config(cfg); dados = dados || {};
    const vivo = a => (Array.isArray(a) ? a.filter(x => x && !x.x) : []), out = [], reais = v => "R$ " + (+v).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const nomes = a => a.slice(0, 3).join("; ") + (a.length > 3 ? "; e mais " + (a.length - 3) : "");
    if (cfg.contas) {
      // vencida há mais de 5 dias deixa de avisar (continua na lista de Contas): quase sempre já foi paga e não marcada
      const c = vivo(dados.bills).filter(b => !b.paid && b.kind !== "assinatura" && b.date).map(b => ({ b, d: diasEntre(hoje, b.date) })).filter(x => x.d >= -5 && x.d <= 1).sort((x, y) => x.d - y.d);
      const q = d => (d < -1 ? "venceu há " + -d + " dias" : d === -1 ? "venceu ontem" : d ? "vence amanhã" : "vence hoje");
      if (c.length) out.push({ gid: "contas-" + hoje, tipo: "conta", de: "Contas", assunto: c[0].b.name, motivo: q(c[0].d), abrir: "fimdia",
        titulo: c.length === 1 ? c[0].b.name + " " + q(c[0].d) : c.length + " contas pedem atenção",
        texto: (c.length === 1 ? (c[0].b.val ? reais(c[0].b.val) + ". " : "") : nomes(c.map(x => x.b.name + (x.b.val ? " (" + reais(x.b.val) + ")" : "") + " " + q(x.d))) + ". ") + "Se já pagou, marque como paga no Guarito." });
    }
    if (cfg.tarefas) {
      const t = vivo(dados.tasks).filter(x => !x.d && x.date && x.date <= hoje).sort((x, y) => x.date.localeCompare(y.date)), at = t.filter(x => x.date < hoje).length, h = t.length - at;
      if (t.length) out.push({ gid: "tarefas-" + hoje, tipo: "tarefa", de: "Tarefas", assunto: t[0].t, motivo: "tarefas pendentes", abrir: "fimdia",
        titulo: juntaE([at ? plural(at, "tarefa atrasada", "tarefas atrasadas") : "", h ? (at ? h + " para hoje" : plural(h, "tarefa", "tarefas") + " para hoje") : ""].filter(Boolean)), texto: nomes(t.map(x => x.t)) + "." });
    }
    return out;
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

  return { PADRAO, config, temResumo, importante, propaganda, contaAPagar, lerConta, lembretes, dia, somaDias };
});
