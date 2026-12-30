fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "bolinha_abrir",
            "bolinha_arrastar",
            "bolinha_mostrar",
            "abrir_app",
            "ditar_iniciar",
            "ditar_parar",
            "ditado_windows",
            "config_ler",
            "config_definir",
            "atualizar_agora",
            "janela",
        ])),
    )
    .expect("falha no build do Tauri");
}
