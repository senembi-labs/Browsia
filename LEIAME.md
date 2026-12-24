# Browsia

Navegador para Windows com **Chromium próprio** (Electron), janela com abas, e **servidor MCP embutido**: o Claude navega, lê a página, clica, digita, tira print e **envia arquivos** para sites.

- `Browsia.exe` é um programa fechado: instalador `Browsia-Setup-X.Y.Z.exe`, sem depender do Chrome nem do Node do PC.
- Perfil próprio e persistente (logins ficam salvos), separado do seu Chrome.
- Menos funções: sem sincronização, extensões, tradutor ou loja. Menos limitações: sem lista de sites aprovados e sem bloqueio de upload.
- Você e o Claude usam a **mesma janela**. O Claude sempre age na aba que está ativa.

## Instalar

1. Rode `Browsia-Setup-X.Y.Z.exe` (instala só para o seu usuário, sem pedir administrador, em `%LOCALAPPDATA%\Programs\Browsia`).
2. O instalador já registra o Browsia no Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`, com backup `.antes-do-browsia.bak`). Se precisar refazer, clique no botão **✦** da barra do Browsia.
3. Feche e abra o Claude Desktop. As ferramentas do Browsia aparecem para o Claude, inclusive nas conversas em nuvem ligadas ao PC.
4. Na primeira vez, faça login nos sites (ex.: Play Console) na janela do Browsia.

A entrada gravada no config é:

```json
"browsia": {
  "command": "C:\\Users\\VOCE\\AppData\\Local\\Programs\\Browsia\\Browsia.exe",
  "args": ["C:\\Users\\VOCE\\AppData\\Local\\Programs\\Browsia\\resources\\app.asar\\server\\index.js"],
  "env": { "ELECTRON_RUN_AS_NODE": "1", "BROWSIA_APP": "1" }
}
```

(O próprio `Browsia.exe` roda o servidor MCP em modo Node; quando o Claude chama uma ferramenta, ele abre a janela do Browsia se ela estiver fechada.)

## A janela

- Abas (`Ctrl+T` nova, `Ctrl+W` fecha, `Ctrl+Tab` troca, botão do meio fecha), barra de endereço (`Ctrl+L`; texto sem ponto vira pesquisa no Google), voltar/avançar (`Alt+←/→`), recarregar (`F5`), DevTools (`F12`).
- **⬇** abre a pasta de downloads (`Downloads\Browsia`). **✦** registra no Claude Desktop.
- Botões de opção (verde = ligado/permitido, riscado = desligado/bloqueado; ficam salvos):
  - **AdBlock**: bloqueador de anúncios e rastreadores ([@ghostery/adblocker-electron](https://github.com/ghostery/adblocker), MPL-2.0, listas EasyList/EasyPrivacy e afins, com cache no perfil). Precisa de internet na primeira vez para baixar as listas.
  - **JS**, **CSS**, **Img**: permitem ou bloqueiam JavaScript, folhas de estilo externas e imagens em todas as abas (a aba atual recarrega). O HTML em si não dá para desligar, porque ele é a própria página.
  - **Pop-up**: ligado, janelas novas abrem em aba nova; desligado, são bloqueadas (aparece um aviso).
- Senhas: depois de um login, a barra pergunta "Salvar a senha?". Na próxima visita ao mesmo site (mesma origem), usuário e senha são preenchidos. Ficam em `senhas.json` no perfil, cada senha criptografada pelo Windows (DPAPI, via `safeStorage`). O `ler_pagina` nunca mostra o conteúdo de campos de senha.
- Sessões: cookies e armazenamento ficam no perfil; cookies "de sessão" (que o navegador apagaria ao fechar) são mantidos por 30 dias, para os logins continuarem ativos.

## Segundo plano (bandeja)

Fechar a janela no X não encerra o Browsia: ele fica na bandeja, perto do relógio, com as abas, sessões e o MCP prontos para o Claude. Clique no ícone para reabrir. Botão direito no ícone: Abrir, Nova aba, **Iniciar com o Windows (na bandeja)** e **Sair do Browsia** (o único jeito de fechar de vez, além da ferramenta `fechar_navegador`).

Na primeira execução o início com o Windows é ligado (abre oculto, com `--oculto`); desmarque no menu da bandeja se não quiser.

## Ferramentas MCP

| Ferramenta | O que faz |
|---|---|
| `navegar` | Abre URL na aba atual (`voltar`, `avancar`, `recarregar` também) |
| `ler_pagina` | Título, URL, texto visível e elementos com refs (`e12`; `f1e3` em iframe). Campos de upload aparecem como `ARQUIVO`, mesmo ocultos |
| `clicar`, `clicar_xy`, `passar_mouse` | Clique por ref, seletor, texto ou coordenada |
| `digitar`, `tecla`, `selecionar`, `rolar` | Formulários e teclado |
| `print` | PNG da vista, da página inteira ou de um elemento; pode salvar no PC |
| `enviar_arquivo` | Arquivos num campo de upload: direto no `<input type=file>` (mesmo oculto) ou clicando no botão com a **janela de escolher arquivo interceptada** |
| `soltar_arquivo` | Arrastar e soltar arquivos numa área "arraste aqui" |
| `abas` | Listar, abrir, trocar, fechar |
| `esperar` | Espera um texto aparecer ou N segundos |
| `executar_js` | JavaScript na aba |
| `downloads` | Últimos downloads |
| `opcoes` | Lê ou muda AdBlock, JS, CSS, imagens e pop-ups |
| `aguardar_verificacao` | Espera você resolver uma verificação anti-robô na janela |
| `status`, `fechar_navegador` | Diagnóstico e fechar a janela |

Arquivos de `enviar_arquivo`/`soltar_arquivo`: `arquivos` (caminhos do PC), `urls` (o servidor baixa antes) ou `conteudos` (base64 com nome).

## Verificação anti-robô (pausa)

O Browsia **não resolve nem contorna** reCAPTCHA, hCaptcha, Cloudflare e afins. Quando uma delas aparece na aba:

- a barra mostra um aviso amarelo piscando ("resolva com o mouse; o Claude está esperando"), e a janela vem para a frente e pisca na barra de tarefas;
- as respostas das ferramentas avisam o Claude, que chama `aguardar_verificacao` e espera até a verificação sumir (padrão 180 s, máx. 600 s);
- os elementos da verificação não entram na lista de refs, e cliques do Claude dentro dela são recusados.

Detecta: iframes visíveis de reCAPTCHA (ignora o invisível), hCaptcha, Cloudflare Turnstile, Arkose/FunCaptcha, DataDome; a página "tráfego incomum" do Google (`/sorry/`); e a página "Just a moment..." da Cloudflare.

## Atualização automática

O Browsia instalado confere as releases públicas de [senembi-labs/Browsia-releases](https://github.com/senembi-labs/Browsia-releases) 5 s depois de abrir e a cada 6 h (electron-updater, `latest.yml`). A versão nova baixa em segundo plano; aparece o botão **⟳ Atualizar** na barra (instala e reabre na hora), e se você não clicar ela instala quando fechar o Browsia.

Publicação: o workflow cria a release no próprio Browsia e, se o secret `RELEASES_TOKEN` existir (token com escrita só no Browsia-releases), também no Browsia-releases. Sem o secret, a cópia para o Browsia-releases é feita à mão (o Claude faz pela API).

## Como funciona por dentro

- `app/main.js`: Electron. Cada aba é um `WebContentsView` com a partição `persist:browsia`; a janela liga a porta de depuração em `127.0.0.1:9333`. User agent de Chrome comum (sem "Electron").
- `app/ui.html`, `ui.js`, `preload.cjs`: a barra. Ela expõe `window.browsia` (abas, estado, downloads), que o servidor também usa.
- `server/index.js`: servidor MCP (`@modelcontextprotocol/sdk` + `playwright-core`), conecta por CDP na porta local e acha a aba ativa pelo id de alvo que a barra informa.
- Modos do executável: `Browsia.exe` (janela), `Browsia.exe --mcp` (servidor MCP por stdio, alternativa), `Browsia.exe --instalar-claude` (grava o config; no Windows grava também no config do Claude Desktop da Microsoft Store, em `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude`).
- O servidor também funciona sem o app, controlando um Chrome/Edge instalado (`node server/index.js`, variáveis `NAVEGADOR`, `PERFIL`, `PORTA`).

## Limitações conhecidas

- O Google às vezes recusa login em navegadores embutidos ("este navegador pode não ser seguro"). O Browsia usa user agent de Chrome para evitar isso, mas não dá para garantir. Se acontecer, o servidor ainda pode controlar o Chrome do PC (modo sem app).
- Diálogos `alert/confirm` são fechados automaticamente enquanto o Claude está conectado.

## Desenvolvimento

```
npm ci
npm run app              # abre a janela
npm run test:app         # teste de ponta a ponta do app (no Linux: xvfb-run -a)
npm run exe              # instalador Windows (rodar no Windows; o CI faz isso)
```

O workflow **Browsia.exe** testa no Linux, gera o instalador no Windows (artefato `Browsia-Setup`) e, em `main`, cria a release `v<versão>` se ela ainda não existir.
