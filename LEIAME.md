# Browsia

Navegador controlado pelo Claude via MCP, com **envio de arquivos** para sites.

Não é um navegador escrito do zero: o Browsia abre o **Chrome** (ou o **Edge**, se não houver Chrome) que já está no PC, com um **perfil separado**, e um servidor MCP pequeno (Node + playwright-core) controla essa janela pela porta de depuração local.

Por que assim:

- O navegador é aberto como um processo normal, **sem a marca de automação**. O login do Google costuma funcionar, e você pode usar a mesma janela à mão (logar, conferir, arrastar algo).
- Os logins ficam salvos no perfil do Browsia (`%LOCALAPPDATA%\Browsia\perfil`), separado do seu Chrome do dia a dia.
- A porta de depuração fica presa a `127.0.0.1` (só o próprio PC acessa).
- Menos funções: sem sincronização, sem tradutor, sem Cast. Menos limitações: não há lista de sites aprovados nem bloqueio de upload.

## Ferramentas MCP

| Ferramenta | O que faz |
|---|---|
| `navegar` | Abre URL na aba atual (`voltar`, `avancar`, `recarregar` também) |
| `ler_pagina` | Título, URL, texto visível e lista de elementos com refs (`e12`; `f1e3` em iframe). Campos de upload aparecem como `ARQUIVO`, mesmo ocultos |
| `clicar`, `clicar_xy`, `passar_mouse` | Clique por ref, seletor, texto ou coordenada |
| `digitar`, `tecla`, `selecionar`, `rolar` | Formulários e teclado |
| `print` | PNG da vista, da página inteira ou de um elemento; pode salvar no PC |
| `enviar_arquivo` | Põe arquivos num campo de upload: direto no `<input type=file>` (mesmo oculto) ou clicando no botão e **interceptando a janela de escolher arquivo** (a janela não aparece) |
| `soltar_arquivo` | Simula arrastar e soltar arquivos numa área "arraste aqui" |
| `abas` | Listar, abrir, trocar, fechar |
| `esperar` | Espera um texto aparecer ou N segundos |
| `executar_js` | Roda JavaScript na aba |
| `downloads` | Lista o que foi baixado (vai para `Downloads\Browsia`) |
| `status`, `fechar_navegador` | Diagnóstico e fechar a janela |

Os arquivos de `enviar_arquivo`/`soltar_arquivo` podem vir de:

- `arquivos`: caminhos no PC (`C:\Users\...\icone.png`);
- `urls`: o servidor baixa antes de enviar (ex.: asset de release do GitHub);
- `conteudos`: base64 com nome (arquivos pequenos).

## Instalar no Claude Desktop (Windows)

1. Baixe `browsia-X.Y.Z.mcpb` (artefato do Actions ou release).
2. Dê dois cliques no arquivo, ou no Claude Desktop: **Configurações › Extensões › Instalar extensão…** e escolha o `.mcpb`.
3. Nas opções da extensão: Navegador `auto` (Chrome, senão Edge), porta `9333`, pasta de downloads.
4. Peça ao Claude: "abra o Browsia em play.google.com/console". Na primeira vez, faça o login na janela que abrir.

O Claude Desktop roda o servidor com o Node que vem dentro dele; não precisa instalar Node.

Alternativa sem extensão (`claude_desktop_config.json`, exige Node instalado):

```json
{
  "mcpServers": {
    "browsia": {
      "command": "node",
      "args": ["C:\\Users\\SEU_USUARIO\\Dev\\Browsia\\server\\index.js"],
      "env": { "NAVEGADOR": "auto", "PORTA": "9333" }
    }
  }
}
```

(rode `npm ci --omit=dev` na pasta antes)

## Variáveis

| Variável | Padrão |
|---|---|
| `NAVEGADOR` | `auto` · `chrome` · `edge` · caminho do executável |
| `PERFIL` | `%LOCALAPPDATA%\Browsia\perfil` |
| `PORTA` | `9333` |
| `DOWNLOADS` | `%USERPROFILE%\Downloads\Browsia` |
| `HEADLESS` | `0` (`1` = sem janela, para testes) |
| `LARGURA`, `ALTURA` | `1366`, `900` |

## Limitações conhecidas

- Diálogos `alert/confirm` da página são fechados automaticamente enquanto o servidor está conectado.
- Downloads da janela passam pelo servidor e vão para a pasta configurada (não para a pasta padrão do Chrome).
- Se outra janela já estiver usando o mesmo perfil sem a porta de depuração, feche-a antes.

## Desenvolvimento

```
npm ci
npm test          # teste de ponta a ponta (página local com upload, drop, select, download)
npm run pacote    # gera dist/browsia.mcpb
```

No Linux, rode o teste com `NAVEGADOR=<caminho do chrome> HEADLESS=1 npm test`.
