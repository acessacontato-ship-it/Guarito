// Contas da equipe: senha guardada só como resumo (scrypt), sessão por token aleatório guardado só como resumo.
const crypto = require("crypto");
const OPC = { N: 16384, r: 8, p: 1 };
function resumirSenha(senha, sal = crypto.randomBytes(16)) {
  return { sal: sal.toString("hex"), hash: crypto.scryptSync(String(senha), sal, 32, OPC).toString("hex") };
}
function senhaConfere(senha, reg) {
  if (!reg || !reg.sal || !reg.hash) return false;
  const h = crypto.scryptSync(String(senha), Buffer.from(reg.sal, "hex"), 32, OPC), certo = Buffer.from(reg.hash, "hex");
  return h.length === certo.length && crypto.timingSafeEqual(h, certo);
}
const novoToken = () => crypto.randomBytes(32).toString("base64url");
const idSessao = t => crypto.createHash("sha256").update(String(t)).digest("hex");
const usuarioOk = u => typeof u === "string" && /^[a-z0-9._-]{3,24}$/.test(u);
const nomeOk = n => typeof n === "string" && n.trim().length >= 2 && n.trim().length <= 40;
const senhaOk = s => typeof s === "string" && s.length >= 8 && s.length <= 100;
module.exports = { resumirSenha, senhaConfere, novoToken, idSessao, usuarioOk, nomeOk, senhaOk };
