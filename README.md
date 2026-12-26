# Guarito

Assistente virtual do Tulio (Guará, Acessa, UFJ e Pessoal).

O app fica publicado pelo GitHub Pages em https://acessacontato-ship-it.github.io/Guarito/
e o APK do Android é só uma "casca" que abre esse endereço. Toda mudança publicada aqui chega
ao celular na próxima vez que o app for aberto, sem instalar APK novo. Sem internet, o app abre
a última versão guardada.

- `index.html`: o app inteiro (interface, mascote e lógica).
- `vidro.css`, `vidro.js`: o vidro Cristal (receita, letra que acompanha o fundo e a escolha em Ajustes > Aparência).
- `sw.js`: guarda a última versão para abrir sem internet.
- `fonts/`, `fonts.css`: fonte Outfit.
- `icones/`, `manifest.webmanifest`: ícone e dados para instalar como app.

A versão publicada está na tag `<meta name="guarito-versao">` do `index.html`.
