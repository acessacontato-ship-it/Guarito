// Atualização do próprio programa do Windows, sem a pessoa ter que baixar e instalar por cima.
// O instalador novo sai na página de versões do GitHub (Actions "App do Windows"). Aqui o Guarito
// confere de tempos em tempos, baixa em segundo plano e instala sozinho quando ninguém está usando
// (ou na hora, se a pessoa tocar em "Atualizar"). A instalação é só do usuário: não pede administrador.
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const VERSOES: &str = "https://github.com/acessacontato-ship-it/Guarito/releases";

#[derive(Default)]
pub struct Atualiza {
    /// versão nova já baixada e o caminho do instalador
    pub pronta: Mutex<Option<(String, PathBuf)>>,
    /// versão nova que existe no GitHub (baixada ou não)
    pub nova: Mutex<Option<String>>,
    pub ocupado: AtomicBool,
}

/// Conexão segura pelo próprio Windows (schannel): não precisa de biblioteca de criptografia extra.
fn agente(seguir: bool, segundos: u64) -> Result<ureq::Agent, String> {
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    Ok(ureq::AgentBuilder::new()
        .tls_connector(std::sync::Arc::new(tls))
        .redirects(if seguir { 5 } else { 0 })
        .timeout(Duration::from_secs(segundos))
        .user_agent("Guarito-Windows")
        .build())
}

fn partes(v: &str) -> Vec<u64> {
    v.trim().trim_start_matches('v').split('.').map(|x| x.parse().unwrap_or(0)).collect()
}

/// a é mais nova que b
pub fn mais_nova(a: &str, b: &str) -> bool {
    partes(a) > partes(b)
}

/// Versão do último instalador publicado. Usa o endereço "latest", que redireciona para a versão
/// (não gasta o limite da API do GitHub).
pub fn publicada() -> Result<String, String> {
    let ag = agente(false, 20)?;
    let r = match ag.get(&format!("{VERSOES}/latest")).call() {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(e.to_string()),
    };
    let loc = r.header("location").ok_or("sem versão publicada")?.to_string();
    let tag = loc.rsplit('/').next().unwrap_or("");
    let v = tag.strip_prefix("windows-v").ok_or("versão desconhecida")?;
    if partes(v).len() != 3 {
        return Err("versão desconhecida".into());
    }
    Ok(v.to_string())
}

/// Baixa o instalador da versão v para a pasta temporária. Confere que é um programa do Windows.
pub fn baixar(v: &str) -> Result<PathBuf, String> {
    let url = format!("{VERSOES}/download/windows-v{v}/Guarito-Windows.exe");
    let r = agente(true, 300)?.get(&url).call().map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    r.into_reader().take(150 * 1024 * 1024).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() < 300 * 1024 || !buf.starts_with(b"MZ") {
        return Err("o arquivo baixado não é o instalador".into());
    }
    let dir = std::env::temp_dir().join("guarito-atualiza");
    let _ = std::fs::create_dir_all(&dir);
    let fim = dir.join(format!("Guarito-Windows-{v}.exe"));
    let tmp = dir.join(format!("Guarito-Windows-{v}.parcial"));
    std::fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&fim);
    std::fs::rename(&tmp, &fim).map_err(|e| e.to_string())?;
    Ok(fim)
}

fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                s.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
}

/// Roda o instalador em silêncio depois que o Guarito fechar e abre o Guarito de novo.
/// Usa o PowerShell com o comando em UTF-16 (aceita acentos e espaços no nome da pasta do usuário).
pub fn instalar(exe: &Path, so_bolinha: bool) -> Result<(), String> {
    let eu = std::env::current_exe().map_err(|e| e.to_string())?;
    let q = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let args = if so_bolinha { "'--bolinha'" } else { "'--atualizado'" };
    let ps = format!(
        "Start-Sleep -Seconds 2; Start-Process -FilePath '{}' -ArgumentList '/S' -Wait; Start-Sleep -Seconds 1; Start-Process -FilePath '{}' -ArgumentList {}",
        q(exe),
        q(&eu),
        args
    );
    let utf16: Vec<u8> = ps.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut c = std::process::Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", &base64(&utf16)]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // sem janela preta
    }
    c.spawn().map_err(|e| e.to_string())?;
    Ok(())
}

impl Atualiza {
    /// Confere e, se houver versão nova, baixa. Devolve a versão nova pronta para instalar.
    pub fn conferir(&self, atual: &str) -> Result<Option<String>, String> {
        if self.ocupado.swap(true, Ordering::SeqCst) {
            return Ok(None);
        }
        let r = (|| {
            let v = publicada()?;
            if !mais_nova(&v, atual) {
                *self.nova.lock().unwrap() = None;
                return Ok(None);
            }
            *self.nova.lock().unwrap() = Some(v.clone());
            let ja = self.pronta.lock().unwrap().as_ref().map(|(x, p)| x == &v && p.exists()).unwrap_or(false);
            if !ja {
                let p = baixar(&v)?;
                *self.pronta.lock().unwrap() = Some((v.clone(), p));
            }
            Ok(Some(v))
        })();
        self.ocupado.store(false, Ordering::SeqCst);
        r
    }
}

#[cfg(test)]
mod testes {
    use super::*;
    #[test]
    fn compara_versoes() {
        assert!(mais_nova("0.6.0", "0.5.0"));
        assert!(mais_nova("0.10.0", "0.9.3"));
        assert!(!mais_nova("0.5.0", "0.5.0"));
        assert!(!mais_nova("0.4.9", "0.5.0"));
    }
    #[test]
    fn base64_igual_ao_padrao() {
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
