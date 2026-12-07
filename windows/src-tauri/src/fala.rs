// Ditado no Windows. O WebView2 não tem o reconhecimento de voz do Chrome, então o Guarito usa o
// reconhecimento do próprio Windows (Windows.Media.SpeechRecognition, em português do Brasil) e
// entrega o texto à página pelos mesmos avisos do app Android: __gDict.emit("partial"|"final"|"state").
// Se o Windows não tiver a fala em português instalada, a página cai no ditado do Windows (Win+H).

#[cfg(windows)]
mod imp {
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Arc, Mutex, OnceLock};
    use tauri::{AppHandle, Manager};
    use windows::core::{Ref, HSTRING};
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Globalization::Language;
    use windows::Media::SpeechRecognition::*;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    use windows::Win32::UI::Input::KeyboardAndMouse::*;

    enum Cmd {
        Iniciar { alvo: String, silencio: u32, resp: Sender<Result<(), String>> },
        Parar,
    }

    static FILA: OnceLock<Mutex<Sender<Cmd>>> = OnceLock::new();

    fn emitir(app: &AppHandle, alvo: &str, js: String) {
        if let Some(w) = app.get_webview_window(alvo) {
            let _ = w.eval(&js);
        }
    }
    fn texto(app: &AppHandle, alvo: &str, tipo: &str, t: &str) {
        emitir(
            app,
            alvo,
            format!(
                "window.__gDict&&window.__gDict.emit({},{{text:{}}})",
                serde_json::to_string(tipo).unwrap(),
                serde_json::to_string(t).unwrap()
            ),
        );
    }
    fn estado(app: &AppHandle, alvo: &str, s: &str) {
        emitir(
            app,
            alvo,
            format!("window.__gDict&&window.__gDict.emit('state',{{state:{}}})", serde_json::to_string(s).unwrap()),
        );
    }

    fn codigo(e: windows::core::Error) -> String {
        match e.code().0 as u32 {
            0x80045509 => "privacidade".into(), // "reconhecimento de fala online" desligado nas configurações
            0x80070005 => "not_granted".into(), // microfone bloqueado para apps
            0x8004503A | 0x800455BC => "sem_idioma".into(),
            _ => format!("falhou:{:#x}", e.code().0 as u32),
        }
    }

    fn tem_portugues() -> bool {
        SpeechRecognizer::SupportedTopicLanguages()
            .ok()
            .map(|l| {
                l.into_iter().any(|x| {
                    x.LanguageTag().map(|t| t.to_string().to_lowercase().starts_with("pt-br")).unwrap_or(false)
                })
            })
            .unwrap_or(false)
    }

    fn criar(app: &AppHandle, alvo: Arc<Mutex<String>>) -> Result<SpeechRecognizer, String> {
        if !tem_portugues() {
            return Err("sem_idioma".into());
        }
        let lang = Language::CreateLanguage(&HSTRING::from("pt-BR")).map_err(codigo)?;
        let rec = SpeechRecognizer::Create(&lang).map_err(|_| "sem_idioma".to_string())?;
        let c = SpeechRecognitionTopicConstraint::Create(SpeechRecognitionScenario::Dictation, &HSTRING::from("ditado"))
            .map_err(codigo)?;
        rec.Constraints().map_err(codigo)?.Append(&c).map_err(codigo)?;
        let r = rec.CompileConstraintsAsync().map_err(codigo)?.join().map_err(codigo)?;
        let st = r.Status().map_err(codigo)?;
        if st != SpeechRecognitionResultStatus::Success {
            return Err(if st == SpeechRecognitionResultStatus::TopicLanguageNotSupported {
                "sem_idioma".into()
            } else if st == SpeechRecognitionResultStatus::NetworkFailure {
                "rede".into()
            } else {
                format!("falhou:compilar:{}", st.0)
            });
        }

        let (a1, t1) = (app.clone(), alvo.clone());
        rec.HypothesisGenerated(&TypedEventHandler::new(
            move |_: Ref<SpeechRecognizer>, a: Ref<SpeechRecognitionHypothesisGeneratedEventArgs>| {
                if let Ok(a) = a.ok() {
                    let t = a.Hypothesis()?.Text()?.to_string();
                    texto(&a1, &t1.lock().unwrap(), "partial", &t);
                }
                Ok(())
            },
        ))
        .map_err(codigo)?;

        let s = rec.ContinuousRecognitionSession().map_err(codigo)?;
        let (a2, t2) = (app.clone(), alvo.clone());
        s.ResultGenerated(&TypedEventHandler::new(
            move |_: Ref<SpeechContinuousRecognitionSession>,
                  a: Ref<SpeechContinuousRecognitionResultGeneratedEventArgs>| {
                if let Ok(a) = a.ok() {
                    let r = a.Result()?;
                    let ok = r.Status()? == SpeechRecognitionResultStatus::Success
                        && r.Confidence()? != SpeechRecognitionConfidence::Rejected;
                    let t = if ok { r.Text()?.to_string() } else { String::new() };
                    texto(&a2, &t2.lock().unwrap(), "final", &t);
                }
                Ok(())
            },
        ))
        .map_err(codigo)?;
        let (a3, t3) = (app.clone(), alvo);
        s.Completed(&TypedEventHandler::new(
            move |_: Ref<SpeechContinuousRecognitionSession>,
                  _: Ref<SpeechContinuousRecognitionCompletedEventArgs>| {
                estado(&a3, &t3.lock().unwrap(), "idle");
                Ok(())
            },
        ))
        .map_err(codigo)?;
        Ok(rec)
    }

    fn trabalhador(app: AppHandle, rx: std::sync::mpsc::Receiver<Cmd>) {
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        let alvo = Arc::new(Mutex::new(String::new()));
        let mut rec: Option<SpeechRecognizer> = None;
        for cmd in rx {
            match cmd {
                Cmd::Iniciar { alvo: a, silencio, resp } => {
                    *alvo.lock().unwrap() = a.clone();
                    let r = (|| -> Result<(), String> {
                        if rec.is_none() {
                            rec = Some(criar(&app, alvo.clone())?);
                        }
                        let r = rec.as_ref().unwrap();
                        let s = r.ContinuousRecognitionSession().map_err(codigo)?;
                        // já estava ouvindo (ficou presa): para antes de começar de novo
                        if r.State().map(|x| x != SpeechRecognizerState::Idle).unwrap_or(false) {
                            let _ = s.StopAsync().and_then(|x| x.join());
                        }
                        s.SetAutoStopSilenceTimeout(TimeSpan { Duration: silencio as i64 * 10_000 }).map_err(codigo)?;
                        s.StartAsync().map_err(codigo)?.join().map_err(codigo)?;
                        Ok(())
                    })();
                    if r.is_ok() {
                        estado(&app, &a, "listening");
                    } else if r.as_ref().err().map(|e| e != "sem_idioma").unwrap_or(false) {
                        rec = None; // tenta montar de novo na próxima vez
                    }
                    let _ = resp.send(r);
                }
                Cmd::Parar => {
                    if let Some(r) = &rec {
                        if let Ok(s) = r.ContinuousRecognitionSession() {
                            if s.StopAsync().and_then(|x| x.join()).is_err() {
                                estado(&app, &alvo.lock().unwrap(), "idle");
                            }
                        }
                    }
                }
            }
        }
    }

    pub fn iniciar(app: AppHandle, alvo: String, silencio: u32) -> Result<(), String> {
        let fila = FILA.get_or_init(|| {
            let (tx, rx) = channel();
            let a = app.clone();
            std::thread::spawn(move || trabalhador(a, rx));
            Mutex::new(tx)
        });
        let (tx, rx) = channel();
        fila.lock()
            .unwrap()
            .send(Cmd::Iniciar { alvo, silencio, resp: tx })
            .map_err(|_| "falhou".to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(15)).map_err(|_| "falhou:tempo".to_string())?
    }

    pub fn parar() {
        if let Some(f) = FILA.get() {
            let _ = f.lock().unwrap().send(Cmd::Parar);
        }
    }

    fn tecla(vk: VIRTUAL_KEY, solta: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if solta { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// Aperta Win+H: abre o ditado do próprio Windows, que escreve no campo que está com o cursor.
    pub fn ditado_do_windows() -> Result<(), String> {
        let h = VIRTUAL_KEY(0x48);
        let t = [tecla(VK_LWIN, false), tecla(h, false), tecla(h, true), tecla(VK_LWIN, true)];
        let n = unsafe { SendInput(&t, std::mem::size_of::<INPUT>() as i32) };
        if n as usize == t.len() {
            Ok(())
        } else {
            Err("falhou".into())
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn iniciar(_app: tauri::AppHandle, _alvo: String, _silencio: u32) -> Result<(), String> {
        Err("sem_idioma".into())
    }
    pub fn parar() {}
    pub fn ditado_do_windows() -> Result<(), String> {
        Err("falhou".into())
    }
}

pub use imp::*;
