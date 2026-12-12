# FGP Music Engine

Engine musical da Free Game Plant, construída com HTML, CSS e JavaScript puro.

## Estrutura do projeto

- `index.html` — estrutura e interface.
- `style.css` — estilos e layout responsivo.
- `app.js` — validação JSON, instrumentos, timeline, gravação e reprodução.
- `README.md` — documentação inicial.

## Como executar

Abra `index.html` em um navegador moderno. Para usar o microfone, execute a página em HTTPS (como GitHub Pages) ou em um servidor local, pois o navegador exige um contexto seguro para liberar a gravação.

## Formato temporário do projeto

O JSON usa `format: "FGPME"` e `version: 1`.

Cada instrumento contém:
- `name`: nome exclusivo;
- `type`: `8bit`, `bass`, `mp3` ou `recording`;
- `settings`: parâmetros de som;
- `sourceData`: áudio incorporado, quando aplicável.

Cada nota contém:
- `position`: início em segundos;
- `instrument`: nome exato da ferramenta;
- `note`: nota musical (ex.: `C4`);
- `duration`: duração em segundos.

## Estado desta versão

- Editor JSON com validação e formatação.
- Importação e exportação do JSON preservando o texto do editor na exportação.
- Instrumentos procedurais 8BIT e BASS.
- Importação de MP3 e gravação pelo microfone.
- Timeline com adição de notas por clique.
- Reprodução, pausa e parada ao editar o projeto.
- Distorção e eco/reverb na cadeia de áudio.
- Exportação final em MP3 ainda será implementada.

Áudios importados e gravados são incorporados ao JSON como Data URL e podem aumentar bastante o tamanho do arquivo.
