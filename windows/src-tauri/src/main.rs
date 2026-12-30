// Guarito para Windows: uma casca leve (WebView2 do próprio Windows) que abre o app publicado
// no GitHub Pages. Tudo o que é do app (telas, conversa, sincronização) vem do site, então o
// programa se atualiza sozinho. Aqui ficam só as coisas do computador: a janela principal, a
// bolinha flutuante no canto, o ícone perto do relógio, abrir com o Windows, atalhos e o ditado.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod atualiza;
mod fala;

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const CASCA: &str = env!("CARGO_PKG_VERSION");
const SITE: &str = "https://acessacontato-ship-it.github.io/Guarito/";
/// Lado da janela da bolinha fechada (px lógicos). Era 84 até a 0.4 (o Guarito ficava pequeno demais);
/// a página lê este valor em window.__gWin.bola e desenha o Guarito do mesmo tamanho.
const BOLA: f64 = 112.0;
const PAINEL_W: f64 = 380.0;
const PAINEL_H: f64 = 600.0;
/// Tamanho inicial da janela principal no modo compacto (px lógicos).
const COMPACTA_W: f64 = 440.0;
const COMPACTA_H: f64 = 720.0;

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Config {
    bolinha: bool,
    /// a bolinha fica por cima das outras janelas (sobreposta) ou junto com elas
    cima: bool,
    x: Option<i32>,
    y: Option<i32>,
    iniciado: bool,
    /// última versão que o Guarito tentou instalar sozinho (não insiste se a instalação falhar)
    tentou: Option<String>,
    /// modo da janela escolhido na barra: "cheia", "compacta" ou nenhum (tamanho livre)
    modo: Option<String>,
    /// onde ficou a janela compacta: posição em px da tela, largura e altura em px lógicos
    compacta: Option<(i32, i32, f64, f64)>,
}
impl Default for Config {
    fn default() -> Self {
        Config { bolinha: true, cima: true, x: None, y: None, iniciado: false, tentou: None, modo: None, compacta: None }
    }
}

struct Estado {
    cfg: Mutex<Config>,
    /// a bolinha está aberta (painel) ou fechada (só a bolinha)
    aberta: AtomicBool,
    /// onde a bolinha fechada estava quando o painel abriu (para voltar ao mesmo lugar)
    volta: Mutex<Option<PhysicalPosition<i32>>>,
    mexeu: AtomicU64,
    /// a página já desenhou a barra da janela (sem isso, volta a moldura do Windows)
    barra: AtomicBool,
    /// conta os carregamentos da janela principal
    carga: AtomicU64,
}

fn arquivo_config(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("config.json"))
}
fn ler_config(app: &AppHandle) -> Config {
    arquivo_config(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}
fn gravar_config(app: &AppHandle) {
    let est = app.state::<Estado>();
    let cfg = est.cfg.lock().unwrap().clone();
    if let Some(p) = arquivo_config(app) {
        if let Some(d) = p.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(p, serde_json::to_string_pretty(&cfg).unwrap_or_default());
    }
}

fn script_inicial(janela: &str) -> String {
    format!(
        "window.__gWin={{casca:{},janela:{},bola:{},barra:true,modos:true}};",
        serde_json::to_string(CASCA).unwrap(),
        serde_json::to_string(janela).unwrap(),
        BOLA
    )
}

/* ---------------- janela principal ---------------- */

fn criar_principal(app: &AppHandle, visivel: bool) -> tauri::Result<WebviewWindow> {
    let w = WebviewWindowBuilder::new(app, "principal", WebviewUrl::External(SITE.parse().unwrap()))
        .title("Guarito")
        .inner_size(1180.0, 800.0)
        .min_inner_size(380.0, 560.0)
        .center()
        // sem a moldura do Windows: a barra de vidro (arrastar, minimizar, maximizar, fechar) é desenhada pela página
        .decorations(false)
        .visible(false)
        .on_page_load(|w, p| {
            if p.event() == PageLoadEvent::Started {
                esperar_barra(&w);
            }
        })
        .initialization_script(script_inicial("principal"))
        .build()?;
    // volta no modo em que a pessoa deixou
    let modo = app.state::<Estado>().cfg.lock().unwrap().modo.clone();
    match modo.as_deref() {
        Some("compacta") => compactar(app, &w),
        Some("cheia") if visivel => {
            let _ = w.maximize();
        }
        _ => {}
    }
    if visivel {
        let _ = w.show();
    }
    let w2 = w.clone();
    w.on_window_event(move |e| {
        // fechar só esconde: o Guarito continua ligado perto do relógio, recebendo as novidades
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = w2.hide();
        }
    });
    Ok(w)
}

/// Janela compacta: pequena, onde a pessoa deixou da última vez ou no lado direito da tela.
fn compactar(app: &AppHandle, w: &WebviewWindow) {
    let salva = app.state::<Estado>().cfg.lock().unwrap().compacta;
    if w.is_maximized().unwrap_or(false) {
        let _ = w.unmaximize();
    }
    // a posição guardada só vale se o meio da barra ainda cair em algum monitor
    let monitores = w.available_monitors().unwrap_or_default();
    let achado = salva.and_then(|(x, y, l, _)| {
        monitores.iter().find(|m| {
            let (a, cx) = (m.work_area(), x + (l * m.scale_factor() / 2.0) as i32);
            cx >= a.position.x && cx < a.position.x + a.size.width as i32
                && y >= a.position.y - 8 && y < a.position.y + a.size.height as i32 - 60
        })
    });
    let (l, h) = salva.map(|s| (s.2, s.3)).unwrap_or((COMPACTA_W, COMPACTA_H));
    let atual = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten());
    let Some(m) = achado.or(atual.as_ref()) else {
        let _ = w.set_size(LogicalSize::new(l, h));
        return;
    };
    let (a, sf) = (*m.work_area(), m.scale_factor());
    let (aw, ah) = (a.size.width as i32, a.size.height as i32);
    let (pw, ph) = (((l * sf) as i32).min(aw), ((h * sf) as i32).min(ah - (24.0 * sf) as i32));
    let pos = match (achado, salva) {
        (Some(_), Some((x, y, _, _))) => PhysicalPosition::new(x, y),
        _ => PhysicalPosition::new(a.position.x + aw - pw - (24.0 * sf) as i32, a.position.y + (ah - ph) / 2),
    };
    // primeiro o lugar (pode ser outro monitor, com outra escala), depois o tamanho
    let _ = w.set_position(pos);
    let _ = w.set_size(PhysicalSize::new(pw as u32, ph as u32));
}

/// Guarda o lugar e o tamanho da janela compacta (só enquanto ela for mesmo pequena).
fn lembrar_compacta(app: &AppHandle, w: &WebviewWindow) {
    if app.state::<Estado>().cfg.lock().unwrap().modo.as_deref() != Some("compacta")
        || w.is_maximized().unwrap_or(true)
        || w.is_minimized().unwrap_or(true)
        || !w.is_visible().unwrap_or(false)
    {
        return;
    }
    let (Ok(p), Ok(t), Ok(sf)) = (w.outer_position(), w.inner_size(), w.scale_factor()) else { return };
    let (l, h) = (t.width as f64 / sf, t.height as f64 / sf);
    if l < 880.0 {
        app.state::<Estado>().cfg.lock().unwrap().compacta = Some((p.x, p.y, l, h));
        gravar_config(app);
    }
}

/// Se a página não desenhar a barra em alguns segundos (sem internet, versão antiga guardada, erro),
/// devolve a moldura do Windows: a janela nunca fica sem como mover ou fechar.
fn esperar_barra(w: &WebviewWindow) {
    let app = w.app_handle().clone();
    let est = app.state::<Estado>();
    est.barra.store(false, Ordering::SeqCst);
    let n = est.carga.fetch_add(1, Ordering::SeqCst) + 1;
    let (w, app2) = (w.clone(), app.clone());
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        let est = app2.state::<Estado>();
        if est.carga.load(Ordering::SeqCst) == n && !est.barra.load(Ordering::SeqCst) {
            let _ = w.set_decorations(true);
        }
    });
}

fn mostrar_principal(app: &AppHandle, area: Option<String>) {
    let w = match app.get_webview_window("principal") {
        Some(w) => w,
        None => match criar_principal(app, true) {
            Ok(w) => w,
            Err(_) => return,
        },
    };
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    if let Some(a) = area {
        let _ = w.eval(&format!(
            "window.__gAbrir&&window.__gAbrir({})",
            serde_json::to_string(&a).unwrap()
        ));
    }
}

/* ---------------- bolinha flutuante ---------------- */

fn canto_padrao(w: &WebviewWindow) -> PhysicalPosition<i32> {
    let sf = w.scale_factor().unwrap_or(1.0);
    let lado = (BOLA * sf) as i32;
    if let Ok(Some(m)) = w.primary_monitor() {
        let a = m.work_area();
        let mg = (20.0 * sf) as i32;
        return PhysicalPosition::new(
            a.position.x + a.size.width as i32 - lado - mg,
            a.position.y + a.size.height as i32 - lado - mg,
        );
    }
    PhysicalPosition::new(100, 100)
}

/// Mantém a bolinha dentro da área visível de algum monitor (o monitor pode ter mudado).
fn dentro_da_tela(w: &WebviewWindow, p: PhysicalPosition<i32>) -> PhysicalPosition<i32> {
    let sf = w.scale_factor().unwrap_or(1.0);
    let lado = (BOLA * sf) as i32;
    if let Ok(ms) = w.available_monitors() {
        for m in ms {
            let a = m.work_area();
            let (x0, y0) = (a.position.x, a.position.y);
            let (x1, y1) = (x0 + a.size.width as i32, y0 + a.size.height as i32);
            if p.x + lado / 2 >= x0 && p.x + lado / 2 < x1 && p.y + lado / 2 >= y0 && p.y + lado / 2 < y1 {
                return PhysicalPosition::new(p.x.clamp(x0, x1 - lado), p.y.clamp(y0, y1 - lado));
            }
        }
    }
    canto_padrao(w)
}

fn criar_bolinha(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let url = format!("{SITE}?bolinha=1");
    let cima = app.state::<Estado>().cfg.lock().unwrap().cima;
    let w = WebviewWindowBuilder::new(app, "bolinha", WebviewUrl::External(url.parse().unwrap()))
        .title("Guarito")
        .inner_size(BOLA, BOLA)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(cima)
        .skip_taskbar(true)
        .visible(false)
        .initialization_script(script_inicial("bolinha"))
        .build()?;
    let est = app.state::<Estado>();
    let salvo = {
        let c = est.cfg.lock().unwrap();
        c.x.zip(c.y).map(|(x, y)| PhysicalPosition::new(x, y))
    };
    let pos = match salvo {
        Some(p) => dentro_da_tela(&w, p),
        None => canto_padrao(&w),
    };
    let _ = w.set_position(pos);
    let _ = w.show();
    let app2 = app.clone();
    let w2 = w.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::CloseRequested { api, .. } => {
            // Alt+F4 na bolinha: esconde (pode voltar pelo ícone perto do relógio)
            api.prevent_close();
            esconder_bolinha(&app2);
        }
        WindowEvent::Moved(p) => {
            let est = app2.state::<Estado>();
            if est.aberta.load(Ordering::SeqCst) {
                return;
            }
            {
                let mut c = est.cfg.lock().unwrap();
                c.x = Some(p.x);
                c.y = Some(p.y);
            }
            // grava no disco só quando parar de mexer
            let n = est.mexeu.fetch_add(1, Ordering::SeqCst) + 1;
            let app3 = app2.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(700));
                if app3.state::<Estado>().mexeu.load(Ordering::SeqCst) == n {
                    gravar_config(&app3);
                }
            });
        }
        WindowEvent::Focused(false) => {
            let _ = w2.eval("window.__gBola&&window.__gBola.desfocou()");
        }
        _ => {}
    });
    Ok(w)
}

fn mostrar_bolinha(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("bolinha") {
        let _ = w.show();
    } else {
        let _ = criar_bolinha(app);
    }
    app.state::<Estado>().cfg.lock().unwrap().bolinha = true;
    gravar_config(app);
    atualizar_menu(app);
}

fn esconder_bolinha(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("bolinha") {
        if app.state::<Estado>().aberta.load(Ordering::SeqCst) {
            let _ = redimensionar_bolinha(app, false);
            let _ = w.eval("window.__gBola&&window.__gBola.fechou()");
        }
        let _ = w.hide();
    }
    app.state::<Estado>().cfg.lock().unwrap().bolinha = false;
    gravar_config(app);
    atualizar_menu(app);
}

/// Abre o painel (a janela cresce para o lado em que há espaço) ou volta a ser só a bolinha.
/// Devolve o canto onde a bolinha fica dentro do painel: "baixo-dir", "cima-esq" etc.
fn redimensionar_bolinha(app: &AppHandle, abrir: bool) -> Result<String, String> {
    let w = app.get_webview_window("bolinha").ok_or("sem bolinha")?;
    let est = app.state::<Estado>();
    let sf = w.scale_factor().map_err(|e| e.to_string())?;
    let lado = (BOLA * sf) as i32;
    if !abrir {
        if !est.aberta.swap(false, Ordering::SeqCst) {
            return Ok("fechada".into());
        }
        let volta = est.volta.lock().unwrap().take();
        let _ = w.set_size(LogicalSize::new(BOLA, BOLA));
        if let Some(p) = volta {
            let _ = w.set_position(p);
        }
        return Ok("fechada".into());
    }
    let pos = w.outer_position().map_err(|e| e.to_string())?;
    if !est.aberta.load(Ordering::SeqCst) {
        *est.volta.lock().unwrap() = Some(pos);
    }
    let bola = est.volta.lock().unwrap().unwrap_or(pos);
    let (pw, ph) = ((PAINEL_W * sf) as i32, (PAINEL_H * sf) as i32);
    let (cx, cy) = (bola.x + lado / 2, bola.y + lado / 2);
    let area = w
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten())
        .map(|m| *m.work_area());
    let (ax, ay, aw, ah) = area
        .map(|a| (a.position.x, a.position.y, a.size.width as i32, a.size.height as i32))
        .unwrap_or((0, 0, 1920, 1080));
    let dir = cx > ax + aw / 2; // bolinha na metade direita: o painel cresce para a esquerda
    let baixo = cy > ay + ah / 2; // bolinha na metade de baixo: o painel cresce para cima
    let mut x = if dir { bola.x + lado - pw } else { bola.x };
    let mut y = if baixo { bola.y + lado - ph } else { bola.y };
    x = x.clamp(ax, (ax + aw - pw).max(ax));
    y = y.clamp(ay, (ay + ah - ph).max(ay));
    est.aberta.store(true, Ordering::SeqCst);
    let _ = w.set_size(PhysicalSize::new(pw as u32, ph as u32));
    let _ = w.set_position(PhysicalPosition::new(x, y));
    let _ = w.set_focus();
    // posição da bolinha dentro do painel (px lógicos), para o desenho ficar no mesmo lugar da tela
    let bx = ((bola.x - x) as f64 / sf).round();
    let by = ((bola.y - y) as f64 / sf).round();
    Ok(format!(
        "{}-{}|{}|{}",
        if baixo { "baixo" } else { "cima" },
        if dir { "dir" } else { "esq" },
        bx,
        by
    ))
}

/* ---------------- ícone perto do relógio ---------------- */

fn atualizar_menu(app: &AppHandle) {
    let (on, cima) = {
        let c = app.state::<Estado>().cfg.lock().unwrap().clone();
        (c.bolinha, c.cima)
    };
    let auto = app.autolaunch().is_enabled().unwrap_or(false);
    if let Some(t) = app.tray_by_id("guarito") {
        if let Ok(m) = montar_menu(app, on, cima, auto) {
            let _ = t.set_menu(Some(m));
        }
    }
}

fn montar_menu(app: &AppHandle, bolinha: bool, cima: bool, auto: bool) -> tauri::Result<Menu<tauri::Wry>> {
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "abrir", "Abrir o Guarito", true, None::<&str>)?,
            &CheckMenuItem::with_id(app, "bolinha", "Bolinha no canto da tela", true, bolinha, None::<&str>)?,
            &CheckMenuItem::with_id(app, "cima", "Bolinha sempre por cima das janelas", true, cima, None::<&str>)?,
            &CheckMenuItem::with_id(app, "auto", "Abrir junto com o Windows", true, auto, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "recarregar", "Recarregar", true, None::<&str>)?,
            &MenuItem::with_id(app, "sair", "Sair do Guarito", true, None::<&str>)?,
        ],
    )
}

fn definir_cima(app: &AppHandle, ligar: bool) {
    app.state::<Estado>().cfg.lock().unwrap().cima = ligar;
    if let Some(w) = app.get_webview_window("bolinha") {
        let _ = w.set_always_on_top(ligar);
    }
    gravar_config(app);
    atualizar_menu(app);
}

fn alternar_auto(app: &AppHandle, ligar: bool) {
    let a = app.autolaunch();
    let _ = if ligar { a.enable() } else { a.disable() };
}

/* ---------------- comandos chamados pela página ---------------- */

#[tauri::command]
fn bolinha_abrir(app: AppHandle, aberto: bool) -> Result<String, String> {
    redimensionar_bolinha(&app, aberto)
}

#[tauri::command]
fn bolinha_arrastar(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

/// Botões da barra de vidro da janela principal. Devolve se a janela está maximizada.
#[tauri::command]
fn janela(app: AppHandle, window: WebviewWindow, acao: String) -> Result<bool, String> {
    if window.label() != "principal" {
        return Err("só na janela principal".into());
    }
    let cheia = window.is_maximized().unwrap_or(false);
    match acao.as_str() {
        "pronta" => {
            app.state::<Estado>().barra.store(true, Ordering::SeqCst);
            if window.is_decorated().unwrap_or(false) {
                window.set_decorations(false).map_err(|e| e.to_string())?;
            }
        }
        "arrastar" => window.start_dragging().map_err(|e| e.to_string())?,
        "minimizar" => window.minimize().map_err(|e| e.to_string())?,
        "maximizar" => {
            lembrar_compacta(&app, &window);
            if cheia { window.unmaximize() } else { window.maximize() }.map_err(|e| e.to_string())?;
            // daqui em diante o tamanho é livre
            app.state::<Estado>().cfg.lock().unwrap().modo = None;
            gravar_config(&app);
            return Ok(!cheia);
        }
        "cheia" => {
            lembrar_compacta(&app, &window);
            app.state::<Estado>().cfg.lock().unwrap().modo = Some("cheia".into());
            gravar_config(&app);
            window.maximize().map_err(|e| e.to_string())?;
            return Ok(true);
        }
        "compacta" => {
            app.state::<Estado>().cfg.lock().unwrap().modo = Some("compacta".into());
            compactar(&app, &window);
            gravar_config(&app);
            return Ok(false);
        }
        // a página avisa depois de cada mudança de tamanho
        "estado" => lembrar_compacta(&app, &window),
        // fechar só esconde: o Guarito continua ligado perto do relógio
        "fechar" => {
            lembrar_compacta(&app, &window);
            window.hide().map_err(|e| e.to_string())?
        }
        _ => {}
    }
    Ok(cheia)
}

#[tauri::command]
fn bolinha_mostrar(app: AppHandle, ligar: bool) {
    if ligar {
        mostrar_bolinha(&app)
    } else {
        esconder_bolinha(&app)
    }
}

#[tauri::command]
fn abrir_app(app: AppHandle, area: Option<String>) {
    if let Some(b) = app.get_webview_window("bolinha") {
        if app.state::<Estado>().aberta.load(Ordering::SeqCst) {
            let _ = redimensionar_bolinha(&app, false);
            let _ = b.eval("window.__gBola&&window.__gBola.fechou()");
        }
    }
    mostrar_principal(&app, area);
}

#[tauri::command]
async fn ditar_iniciar(app: AppHandle, window: WebviewWindow, silencio: Option<u32>) -> Result<(), String> {
    fala::iniciar(app, window.label().to_string(), silencio.unwrap_or(3000).clamp(1000, 8000))
}

#[tauri::command]
async fn ditar_parar() {
    fala::parar()
}

#[tauri::command]
fn ditado_windows() -> Result<(), String> {
    fala::ditado_do_windows()
}

/* ---------------- atualização do programa ---------------- */

/// Alguém está usando o Guarito agora (janela aberta na frente ou a bolinha aberta)?
fn em_uso(app: &AppHandle) -> bool {
    let aberta = app.state::<Estado>().aberta.load(Ordering::SeqCst);
    let janela = app
        .get_webview_window("principal")
        .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false);
    aberta || janela
}

fn avisar_nova(app: &AppHandle, v: &str) {
    let js = format!("window.__gWinNova&&window.__gWinNova({})", serde_json::to_string(v).unwrap());
    for w in app.webview_windows().values() {
        let _ = w.eval(&js);
    }
}

/// Instala a versão já baixada e fecha o Guarito (o instalador abre de novo ao terminar).
fn instalar_e_sair(app: &AppHandle, so_bolinha: bool) -> Result<(), String> {
    let pronta = app.state::<atualiza::Atualiza>().pronta.lock().unwrap().clone();
    let (v, exe) = pronta.ok_or("nada para instalar")?;
    {
        let est = app.state::<Estado>();
        est.cfg.lock().unwrap().tentou = Some(v);
    }
    gravar_config(app);
    atualiza::instalar(&exe, so_bolinha)?;
    app.exit(0);
    Ok(())
}

/// Confere de tempos em tempos. Achou versão nova: baixa e, se ninguém estiver usando, instala sozinho.
fn vigiar_atualizacoes(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(25));
        loop {
            let achou = app.state::<atualiza::Atualiza>().conferir(CASCA);
            let espera = match achou {
                Ok(Some(v)) => {
                    let ja_tentou = app.state::<Estado>().cfg.lock().unwrap().tentou.as_deref() == Some(v.as_str());
                    if !ja_tentou && !em_uso(&app) && instalar_e_sair(&app, true).is_ok() {
                        return;
                    }
                    avisar_nova(&app, &v);
                    20 * 60
                }
                Ok(None) => 6 * 3600,
                Err(_) => 3600,
            };
            std::thread::sleep(Duration::from_secs(espera));
        }
    });
}

#[tauri::command]
async fn atualizar_agora(app: AppHandle) -> Result<String, String> {
    let a2 = app.clone();
    let v = tauri::async_runtime::spawn_blocking(move || a2.state::<atualiza::Atualiza>().conferir(CASCA))
        .await
        .map_err(|e| e.to_string())??;
    match v {
        None => Ok("em_dia".into()),
        Some(_) => instalar_e_sair(&app, false).map(|_| "instalando".into()),
    }
}

#[derive(Serialize)]
struct Info {
    casca: &'static str,
    /// versão nova do programa que já existe (None: está em dia ou ainda não conferiu)
    nova: Option<String>,
    bolinha: bool,
    cima: bool,
    auto: bool,
}

#[tauri::command]
fn config_ler(app: AppHandle) -> Info {
    let c = app.state::<Estado>().cfg.lock().unwrap().clone();
    Info {
        casca: CASCA,
        nova: app.state::<atualiza::Atualiza>().nova.lock().unwrap().clone(),
        bolinha: c.bolinha,
        cima: c.cima,
        auto: app.autolaunch().is_enabled().unwrap_or(false),
    }
}

#[tauri::command]
fn config_definir(app: AppHandle, chave: String, valor: bool) -> Info {
    match chave.as_str() {
        "bolinha" => {
            if valor {
                mostrar_bolinha(&app)
            } else {
                esconder_bolinha(&app)
            }
        }
        "auto" => {
            alternar_auto(&app, valor);
            atualizar_menu(&app);
        }
        "cima" => definir_cima(&app, valor),
        _ => {}
    }
    config_ler(app)
}

/* ---------------- atalhos ---------------- */

fn atalho(app: &AppHandle, modo: &str) {
    if app.get_webview_window("bolinha").map(|w| w.is_visible().unwrap_or(false)) != Some(true) {
        mostrar_bolinha(app);
    }
    if let Some(w) = app.get_webview_window("bolinha") {
        let _ = w.set_focus();
        let _ = w.eval(&format!("window.__gBola&&window.__gBola.atalho({})", serde_json::to_string(modo).unwrap()));
    }
}

fn main() {
    let escondido = std::env::args().any(|a| a == "--bolinha");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // abriram o Guarito de novo pelo atalho: mostra a janela que já está ligada
            mostrar_principal(app, None);
        }))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--bolinha"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, sc, ev| {
                    if ev.state() != ShortcutState::Pressed {
                        return;
                    }
                    let s = sc.into_string().to_lowercase();
                    atalho(app, if s.ends_with("keyv") || s.ends_with('v') { "falar" } else { "digitar" });
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            bolinha_abrir,
            bolinha_arrastar,
            bolinha_mostrar,
            abrir_app,
            ditar_iniciar,
            ditar_parar,
            ditado_windows,
            config_ler,
            config_definir,
            atualizar_agora,
            janela
        ])
        .setup(move |app| {
            let h = app.handle().clone();
            let mut cfg = ler_config(&h);
            let primeira = !cfg.iniciado;
            if primeira {
                cfg.iniciado = true;
                cfg.bolinha = true;
            }
            app.manage(Estado {
                cfg: Mutex::new(cfg.clone()),
                aberta: AtomicBool::new(false),
                volta: Mutex::new(None),
                mexeu: AtomicU64::new(0),
                barra: AtomicBool::new(false),
                carga: AtomicU64::new(0),
            });
            app.manage(atualiza::Atualiza::default());
            if primeira {
                // primeira vez: já fica para abrir junto com o Windows (dá para desligar no menu)
                alternar_auto(&h, true);
                gravar_config(&h);
            }

            criar_principal(&h, !escondido)?;
            if cfg.bolinha {
                criar_bolinha(&h)?;
            }

            let auto = h.autolaunch().is_enabled().unwrap_or(false);
            let menu = montar_menu(&h, cfg.bolinha, cfg.cima, auto)?;
            TrayIconBuilder::with_id("guarito")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Guarito")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "abrir" => mostrar_principal(app, None),
                    "bolinha" => {
                        let on = app.state::<Estado>().cfg.lock().unwrap().bolinha;
                        if on {
                            esconder_bolinha(app)
                        } else {
                            mostrar_bolinha(app)
                        }
                    }
                    "cima" => {
                        let on = app.state::<Estado>().cfg.lock().unwrap().cima;
                        definir_cima(app, !on);
                    }
                    "auto" => {
                        let on = app.autolaunch().is_enabled().unwrap_or(false);
                        alternar_auto(app, !on);
                        atualizar_menu(app);
                    }
                    "recarregar" => {
                        for w in app.webview_windows().values() {
                            let _ = w.eval("location.reload()");
                        }
                    }
                    "sair" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|t, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        let app = t.app_handle();
                        match app.get_webview_window("principal") {
                            Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => {
                                let _ = w.hide();
                            }
                            _ => mostrar_principal(app, None),
                        }
                    }
                })
                .build(app)?;

            // Ctrl+Alt+G: escrever para o Guarito · Ctrl+Alt+V: falar com ele
            let gs = h.global_shortcut();
            let _ = gs.register("ctrl+alt+KeyG");
            let _ = gs.register("ctrl+alt+KeyV");
            vigiar_atualizacoes(h.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("não consegui abrir o Guarito")
        .run(|_app, ev| {
            // fechar as janelas não encerra: só "Sair do Guarito" no menu
            if let tauri::RunEvent::ExitRequested { api, code, .. } = ev {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}
