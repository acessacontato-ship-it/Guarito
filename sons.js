// Sons do Guarito: todos feitos na hora pelo próprio aparelho (Web Audio), sem arquivos para baixar e sem custo.
// Uma paleta só, afinada na escala pentatônica de dó: madeirinha de kalimba, sininho de vidro, bolhinha e sopro de papel.
// Regras: curtos, baixinhos, só nos momentos que importam, nunca com o app escondido nem com o microfone aberto,
// e a pessoa desliga ou muda o volume em Ajustes > Sons.
(function () {
  "use strict";
  const KEY = "guarito-sons";
  const VOLS = { baixo: 0.32, medio: 0.58, alto: 0.9 };
  let cfg = { on: true, vol: "medio" };
  try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && typeof s === "object") cfg = { on: s.on !== false, vol: VOLS[s.vol] ? s.vol : "medio" }; } catch (e) {}

  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null, master = null, bus = null, wet = null, ruido = null;
  const ultimo = {};
  let bloqueio = null;   // função que diz se é hora de ficar quieto (o app liga: microfone aberto)

  // notas (Hz)
  const N = { C4: 261.63, E4: 329.63, G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.26, G5: 783.99, A5: 880,
    C6: 1046.5, D6: 1174.66, E6: 1318.51, G6: 1567.98, A6: 1760, C7: 2093 };

  function montar() {
    if (ctx || !AC) return ctx;
    try { ctx = new AC({ latencyHint: "interactive" }); } catch (e) { try { ctx = new AC(); } catch (x) { return null; } }
    master = ctx.createGain(); master.gain.value = VOLS[cfg.vol];
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.2;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 9500; lp.Q.value = 0.5;
    bus = ctx.createGain(); bus.gain.value = 1;
    // salinha: um eco curtinho e macio, para o som não ficar "seco" de celular
    const conv = ctx.createConvolver(); conv.buffer = sala(1.3, 2.6);
    wet = ctx.createGain(); wet.gain.value = 0.2;
    bus.connect(lp); bus.connect(conv); conv.connect(wet); wet.connect(lp);
    lp.connect(comp); comp.connect(master); master.connect(ctx.destination);
    ruido = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = ruido.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return ctx;
  }
  function sala(seg, queda) {
    const sr = ctx.sampleRate, n = Math.floor(sr * seg), b = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) { const t = i / n; d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, queda) * (t < 0.01 ? t / 0.01 : 1); } }
    return b;
  }
  function destrava() { const c = montar(); if (c && c.state === "suspended") c.resume().catch(() => {}); }
  ["pointerdown", "keydown", "touchstart"].forEach(ev => addEventListener(ev, destrava, { capture: true, passive: true }));

  // cada som sai de leve para um lado, como numa sala de verdade
  function saida(pan) {
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan || 0; p.connect(bus); return p; }
    return bus;
  }
  function env(g, t, pico, ataque, queda) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(pico, t + ataque);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ataque + queda);
  }
  function osc(tipo, f, t, fim, destino, g) {
    const o = ctx.createOscillator(); o.type = tipo; o.frequency.setValueAtTime(f, t);
    o.connect(g); g.connect(destino); o.start(t); o.stop(fim + 0.05); return o;
  }
  // madeirinha de kalimba: fundamental redonda, um brilho que some rápido e um "tic" de dedo
  function pluck(f, t, v, o) {
    o = o || {}; const out = saida(o.pan), dur = o.dur || 0.9;
    const g1 = ctx.createGain(); env(g1, t, v, 0.004, dur); osc("sine", f, t, t + dur, out, g1);
    const g2 = ctx.createGain(); env(g2, t, v * 0.22, 0.002, dur * 0.18); osc("sine", f * 5.4, t, t + dur * 0.2, out, g2);
    const g3 = ctx.createGain(); env(g3, t, v * 0.12, 0.003, dur * 0.35); osc("triangle", f * 2, t, t + dur * 0.4, out, g3);
    tic(t, v * 0.25, f * 4, out);
  }
  // sininho de vidro: parciais inarmônicas, cauda mais longa
  function sino(f, t, v, o) {
    o = o || {}; const out = saida(o.pan), dur = o.dur || 1.6;
    [[1, 1, 1], [2.01, 0.35, 0.6], [2.76, 0.22, 0.45], [5.4, 0.08, 0.2]].forEach(([m, a, d]) => {
      const g = ctx.createGain(); env(g, t, v * a, 0.003, dur * d); osc("sine", f * m, t, t + dur * d, out, g);
    });
  }
  // bolhinha: um tom que escorrega para cima ou para baixo bem rápido (gota d'água, "plop")
  function bolha(f0, f1, t, dur, v, o) {
    o = o || {}; const out = saida(o.pan);
    const g = ctx.createGain(); env(g, t, v, 0.006, dur);
    const x = osc("sine", f0, t, t + dur, out, g); x.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
  }
  // sopro de papel: ruído passando por um filtro que se move
  function sopro(f0, f1, t, dur, v, o) {
    o = o || {}; const out = saida(o.pan);
    const s = ctx.createBufferSource(); s.buffer = ruido; s.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = o.q || 1.2;
    bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(bp); bp.connect(g); g.connect(out); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
  }
  function tic(t, v, f, out) {
    const s = ctx.createBufferSource(); s.buffer = ruido;
    const hp = ctx.createBiquadFilter(); hp.type = "bandpass"; hp.frequency.value = Math.min(9000, f); hp.Q.value = 2;
    const g = ctx.createGain(); env(g, t, v, 0.001, 0.012);
    s.connect(hp); hp.connect(g); g.connect(out || bus); s.start(t, Math.random() * 0.5); s.stop(t + 0.03);
  }
  // o Guarito é uma gota mole: o toque nele faz "boing" macio
  function boing(t, v, k) {
    const out = saida((Math.random() - 0.5) * 0.3), f = 300 * k, dur = 0.42;
    const g = ctx.createGain(); env(g, t, v, 0.008, dur);
    const o = osc("sine", f * 0.7, t, t + dur, out, g);
    o.frequency.exponentialRampToValueAtTime(f * 1.35, t + 0.07); o.frequency.exponentialRampToValueAtTime(f, t + dur);
    const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 14; lg.gain.setValueAtTime(f * 0.09, t); lg.gain.exponentialRampToValueAtTime(1, t + dur);
    lfo.connect(lg); lg.connect(o.frequency); lfo.start(t); lfo.stop(t + dur + 0.05);
    bolha(f * 2.2, f * 3.1, t + 0.01, 0.06, v * 0.3, { pan: 0 });
  }
  const pent = [N.C5, N.D5, N.E5, N.G5, N.A5, N.C6, N.D6, N.E6, N.G6, N.A6, N.C7];

  const SONS = {
    // navegação: quase um sussurro
    toque: t => bolha(1250, 1650, t, 0.05, 0.09),
    abrir: t => { bolha(480, 900, t, 0.09, 0.2); pluck(N.G5, t + 0.035, 0.08, { dur: 0.45, pan: 0.15 }); },
    fechar: t => { bolha(820, 430, t, 0.1, 0.17); pluck(N.C5, t + 0.03, 0.06, { dur: 0.4, pan: -0.15 }); },
    passa: t => sopro(2600, 900, t, 0.2, 0.07, { pan: -0.2 }),
    // tarefas
    feito: t => { pluck(N.G5, t, 0.24, { pan: -0.1 }); pluck(N.C6, t + 0.075, 0.26, { pan: 0.1, dur: 1.1 }); sino(N.G6, t + 0.08, 0.025, { dur: 0.8 }); },
    desfeito: t => { bolha(700, 420, t, 0.09, 0.12); pluck(N.A4, t + 0.02, 0.1, { dur: 0.4 }); },
    tudo: t => { [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => pluck(f, t + i * 0.072, 0.2 + i * 0.02, { pan: -0.3 + i * 0.2, dur: 1 + i * 0.15 })); sino(N.E6, t + 0.3, 0.12, { dur: 2 }); sino(N.C7, t + 0.36, 0.035, { dur: 1.4 }); },
    sucesso: t => { pluck(N.E5, t, 0.18); pluck(N.G5, t + 0.055, 0.18); pluck(N.C6, t + 0.11, 0.22, { dur: 1.2 }); },
    // momentos especiais
    ola: t => { pluck(N.G5, t, 0.2, { pan: -0.2 }); pluck(N.C6, t + 0.13, 0.22); sino(N.E6, t + 0.26, 0.13, { pan: 0.2, dur: 1.9 }); sino(N.G6, t + 0.3, 0.03, { dur: 1.2 }); },
    aviso: t => { sino(N.A5, t, 0.16, { pan: -0.1, dur: 1.3 }); sino(N.E6, t + 0.15, 0.15, { pan: 0.1, dur: 1.8 }); },
    cartinha: t => { sino(N.G5, t, 0.11, { pan: -0.15, dur: 1.4 }); sino(N.C6, t + 0.11, 0.12, { dur: 1.5 }); sino(N.G6, t + 0.22, 0.05, { pan: 0.15, dur: 1.4 }); },
    pulo: t => { bolha(240, 150, t, 0.09, 0.16, { pan: -0.3 }); tic(t, 0.03, 1800); },
    abreCarta: t => { sopro(1200, 5200, t, 0.32, 0.09, { q: 0.8 }); [N.C6, N.E6, N.G6, N.A6, N.C7].forEach((f, i) => sino(f, t + 0.16 + i * 0.045, 0.05, { pan: -0.4 + i * 0.2, dur: 1 })); },
    voa: t => { sopro(500, 3600, t, 0.5, 0.1, { pan: 0.3 }); pluck(N.E6, t + 0.38, 0.12, { pan: 0.5, dur: 0.8 }); sino(N.C7, t + 0.42, 0.03, { pan: 0.5 }); },
    magia: t => { [0, 2, 3, 5, 7, 8, 10].forEach((n, i) => pluck(pent[n], t + i * 0.038, 0.09, { pan: -0.5 + i * 0.16, dur: 0.7 })); sino(N.E6, t + 0.3, 0.08, { dur: 1.8 }); },
    // conversa e voz
    ouvir: t => { pluck(N.C5, t, 0.16, { dur: 0.35 }); pluck(N.G5, t + 0.07, 0.18, { dur: 0.5 }); },
    ouvirFim: t => { pluck(N.G5, t, 0.14, { dur: 0.35 }); pluck(N.C5, t + 0.07, 0.13, { dur: 0.5 }); },
    enviar: t => { bolha(560, 1180, t, 0.08, 0.16, { pan: 0.25 }); sopro(1800, 3200, t, 0.12, 0.03, { pan: 0.25 }); },
    resposta: t => { bolha(640, 980, t, 0.07, 0.14, { pan: -0.2 }); bolha(860, 1320, t + 0.085, 0.07, 0.12, { pan: -0.1 }); },
    // o Guarito em si
    boing: t => boing(t, 0.26, [0.9, 1, 1.12, 1.25][Math.floor(Math.random() * 4)]),
    acorda: t => { bolha(260, 620, t, 0.5, 0.14); sino(N.G5, t + 0.42, 0.07, { dur: 1.2 }); },
    erro: t => { pluck(N.E4, t, 0.16, { dur: 0.5 }); pluck(N.C4, t + 0.12, 0.15, { dur: 0.7 }); }
  };

  function tocar(nome, atraso) {
    const fn = SONS[nome]; if (!fn || !cfg.on || document.hidden) return;
    if (bloqueio && nome !== "ouvir" && nome !== "ouvirFim") { try { if (bloqueio()) return; } catch (e) {} }
    const agora = performance.now(); if (ultimo[nome] && agora - ultimo[nome] < 90) return; ultimo[nome] = agora;
    const c = montar(); if (!c) return;
    // sem toque ainda o navegador não deixa tocar: tenta, mas não guarda o som para tocar atrasado depois
    if (c.state === "suspended") { c.resume().then(() => { if (c.state === "running" && performance.now() - agora < 350) fn(c.currentTime + 0.02 + (atraso || 0) / 1000); }).catch(() => {}); return; }
    try { fn(c.currentTime + 0.01 + (atraso || 0) / 1000); } catch (e) {}
  }
  function guardar() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} if (master) master.gain.setTargetAtTime(VOLS[cfg.vol], ctx.currentTime, 0.03); }

  window.som = tocar;
  window.Sons = {
    tocar,
    lista: Object.keys(SONS),
    get on() { return cfg.on; },
    get vol() { return cfg.vol; },
    ligar(v) { cfg.on = !!v; guardar(); },
    volume(v) { if (VOLS[v]) { cfg.vol = v; guardar(); } },
    quieto(fn) { bloqueio = fn; }
  };
})();
