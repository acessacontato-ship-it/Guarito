// Spotify: cada pessoa conecta a própria conta. Aqui ficam as partes sem rede nem banco (testáveis à parte);
// os pedidos em si estão em index.js (funções `spotify` e `retornospotify`).
// Ler o que está tocando funciona em qualquer conta; tocar, pausar e pular exigem Spotify Premium de quem pede.
// Chaves do app de desenvolvedor: segredos SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET no GitHub (app "Guarito" criado em 08/12/2026; chaves coladas de novo às 19h12).
const crypto = require("crypto");

const ESCOPOS = ["user-read-currently-playing", "user-read-playback-state", "user-modify-playback-state", "playlist-read-private"];
const API = "https://api.spotify.com/v1/";
const novoEstado = () => crypto.randomBytes(32).toString("base64url");
const idEstado = estado => crypto.createHash("sha256").update("spotify:" + estado).digest("hex");

function urlAutorizacao({ clientId, retorno, estado }) {
  const q = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: retorno, scope: ESCOPOS.join(" "), state: estado, show_dialog: "true" });
  return "https://accounts.spotify.com/authorize?" + q;
}
const basic = (id, segredo) => "Basic " + Buffer.from(id + ":" + segredo).toString("base64");

// imagem mais próxima do tamanho pedido (o Spotify manda 640, 300 e 64)
function imagem(imgs, alvo) {
  const l = (Array.isArray(imgs) ? imgs : []).filter(i => i && /^https:\/\//.test(String(i.url)));
  if (!l.length) return "";
  return l.slice().sort((a, b) => Math.abs((a.width || 300) - alvo) - Math.abs((b.width || 300) - alvo))[0].url;
}
const linkOk = u => (/^https:\/\/open\.spotify\.com\//.test(String(u || "")) ? String(u) : "");
const curto = (t, n) => String(t || "").slice(0, n);

// GET /me/player (ou nada, quando a resposta é 204) -> o que o app e a faixa da equipe precisam
function tocandoDe(p) {
  if (!p || !p.item) return { tocando: false, nada: true, aparelho: p && p.device ? curto(p.device.name, 60) : "" };
  const it = p.item, ep = it.type === "episode";
  const artista = ep ? (it.show && it.show.name) || "" : (it.artists || []).map(a => a && a.name).filter(Boolean).join(", ");
  const imgs = ep ? it.images || (it.show && it.show.images) : it.album && it.album.images;
  return {
    id: curto(it.id, 40), uri: curto(it.uri, 80), tipo: ep ? "episodio" : "musica",
    titulo: curto(it.name, 140), artista: curto(artista, 140), album: ep ? "" : curto(it.album && it.album.name, 140),
    capa: imagem(imgs, 64), capaG: imagem(imgs, 300), link: linkOk(it.external_urls && it.external_urls.spotify),
    tocando: !!p.is_playing, progresso: Math.max(0, +p.progress_ms || 0), duracao: Math.max(0, +it.duration_ms || 0),
    aparelho: p.device ? curto(p.device.name, 60) : "", aleatorio: !!p.shuffle_state,
  };
}
// o pedaço que vai para a faixa da equipe (guarito_presenca/{uid}.ouvindo)
const paraEquipe = t => (t && !t.nada ? { titulo: t.titulo, artista: t.artista, capa: t.capa, link: t.link, tocando: t.tocando, em: Date.now() } : null);
const mudou = (a, b) => !a || !b || a.titulo !== b.titulo || a.artista !== b.artista || a.tocando !== b.tocando;

// ----- pedir música -----
const TIPOS = { musica: "track", artista: "artist", album: "album", playlist: "playlist" };
const semAcento = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
function resultados(j, tipo) {
  const t = TIPOS[tipo] || "track", lista = ((j && j[t + "s"] && j[t + "s"].items) || []).filter(Boolean);
  return lista.slice(0, 8).map(x => ({
    uri: curto(x.uri, 80), tipo: tipo in TIPOS ? tipo : "musica", titulo: curto(x.name, 140),
    artista: t === "track" || t === "album" ? (x.artists || []).map(a => a && a.name).filter(Boolean).join(", ").slice(0, 140) : t === "playlist" ? curto(x.owner && x.owner.display_name, 80) : "",
    capa: imagem(t === "track" ? x.album && x.album.images : x.images, 64), link: linkOk(x.external_urls && x.external_urls.spotify),
  })).filter(x => /^spotify:(track|artist|album|playlist):[A-Za-z0-9]+$/.test(x.uri));
}
// playlists da própria pessoa: procura pelo nome antes de buscar no Spotify inteiro
function playlistMinha(j, nome) {
  const alvo = semAcento(nome); if (!alvo) return null;
  const l = ((j && j.items) || []).filter(x => x && x.uri && x.name);
  const p = l.find(x => semAcento(x.name) === alvo) || l.find(x => semAcento(x.name).includes(alvo)) || l.find(x => alvo.includes(semAcento(x.name)) && semAcento(x.name).length > 3);
  return p ? { uri: p.uri, tipo: "playlist", titulo: curto(p.name, 140), artista: "sua playlist", capa: imagem(p.images, 64), link: linkOk(p.external_urls && p.external_urls.spotify) } : null;
}
// corpo do PUT /me/player/play para um resultado
const corpoTocar = r => (r.tipo === "musica" ? { uris: [r.uri] } : { context_uri: r.uri });

// erro do Spotify -> palavra que o app entende
function motivo(status, corpo) {
  const r = String((corpo && corpo.error && corpo.error.reason) || ""), m = String((corpo && corpo.error && corpo.error.message) || "");
  if (status === 401) return "reconectar";
  if (status === 403 && (r === "PREMIUM_REQUIRED" || /premium/i.test(m))) return "premium";
  if (status === 403 && /user may not be registered|not registered/i.test(m)) return "nao_cadastrado";
  if (status === 403) return "recusado";
  if (status === 404 || r === "NO_ACTIVE_DEVICE") return "sem_aparelho";
  if (status === 429) return "calma";
  return "agora";
}
const ACOES = ["tocar", "pausar", "continuar", "pular", "voltar"];

module.exports = { ESCOPOS, API, novoEstado, idEstado, urlAutorizacao, basic, tocandoDe, paraEquipe, mudou, TIPOS, resultados, playlistMinha, corpoTocar, motivo, ACOES, semAcento };
