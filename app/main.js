// Browsia — janela do navegador (Electron). Cada aba é um WebContentsView com o
// perfil persistente "persist:browsia". A porta de depuração local (127.0.0.1) é o
// que o servidor MCP (server/index.js) usa para controlar as abas.
//
// Modos:
//   Browsia.exe                 abre a janela
//   Browsia.exe --mcp           servidor MCP por stdio (abre a janela se precisar)
//   Browsia.exe --instalar-claude   grava a entrada no claude_desktop_config.json

import { app, BrowserWindow, WebContentsView, ipcMain, session, shell, Menu, dialog, Tray, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as R from './recursos.js';
import atualizadorPkg from 'electron-updater';

const { autoUpdater } = atualizadorPkg;

const aqui = path.dirname(fileURLToPath(import.meta.url));
const PORTA = Number(process.env.BROWSIA_PORTA || 9333);
const PARTICAO = 'persist:browsia';
const BARRA = 84; // altura da barra (abas + endereço), em px
const INICIO = 'https://www.google.com/';

if (process.env.BROWSIA_PERFIL) app.setPath('userData', process.env.BROWSIA_PERFIL);

// User agent de Chrome comum, sem "Electron" e sem o nome do app.
const versaoChrome = process.versions.chrome;
const plataformaUA = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
const UA = `Mozilla/5.0 (${plataformaUA}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${versaoChrome.split('.')[0]}.0.0.0 Safari/537.36`;
app.userAgentFallback = UA;

const modoMcp = process.argv.includes('--mcp');
const modoInstalar = process.argv.includes('--instalar-claude');

// ------------------------------------------------------------------ instalar no Claude Desktop
// O Claude Desktop instalado pela Microsoft Store (MSIX) não lê %APPDATA%\Claude: o Windows
// redireciona para %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude. Grava nos dois.
function configsClaude() {
  const home = app.getPath('home');
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  if (process.platform !== 'win32') return [path.join(home, '.config', 'Claude', 'claude_desktop_config.json')];
  const lista = [path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')];
  const pacotes = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Packages');
  try {
    for (const nome of fs.readdirSync(pacotes)) {
      if (/^Claude_/i.test(nome)) lista.push(path.join(pacotes, nome, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'));
    }
  } catch {}
  return lista;
}

function entradaBrowsia() {
  // Empacotado: o próprio Browsia.exe roda o servidor como Node (ELECTRON_RUN_AS_NODE),
  // que tem stdio confiável no Windows. Em desenvolvimento: electron . --mcp
  return app.isPackaged
    ? {
        command: process.execPath,
        args: [path.join(process.resourcesPath, 'app.asar', 'server', 'index.js')],
        env: { ELECTRON_RUN_AS_NODE: '1', BROWSIA_APP: '1' },
      }
    : { command: process.execPath, args: [app.getAppPath(), '--mcp'] };
}

function registrarEm(arq) {
  let cfg = {};
  if (fs.existsSync(arq)) {
    const txt = fs.readFileSync(arq, 'utf8').replace(/^\uFEFF/, '');
    cfg = txt.trim() ? JSON.parse(txt) : {}; // JSON inválido: erro, o arquivo não é tocado
    fs.copyFileSync(arq, arq + '.antes-do-browsia.bak');
  }
  cfg.mcpServers = cfg.mcpServers || {};
  cfg.mcpServers.browsia = entradaBrowsia();
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, JSON.stringify(cfg, null, 2));
}

// Devolve os arquivos gravados (um por linha). Falha só se nenhum der certo.
function instalarNoClaude() {
  const ok = [];
  const erros = [];
  for (const arq of configsClaude()) {
    try { registrarEm(arq); ok.push(arq); } catch (e) { erros.push(`${arq}: ${e.message || e}`); }
  }
  if (!ok.length) throw new Error(erros.join('\n'));
  return [...ok, ...erros.map((e) => `ERRO ${e}`)].join('\n');
}

if (modoInstalar) {
  try {
    const arq = instalarNoClaude();
    console.log(`Browsia registrado em ${arq}. Reinicie o Claude Desktop.`);
    app.exit(0);
  } catch (e) {
    console.error(String(e));
    app.exit(1);
  }
} else if (modoMcp) {
  // Servidor MCP neste processo, sem janela. A janela é outra instância do app.
  process.env.BROWSIA_APP = '1';
  process.env.BROWSIA_EXE = process.execPath;
  const semSandbox = process.env.BROWSIA_SEM_SANDBOX === '1' ? ['--no-sandbox'] : []; // só para testes em container (root)
  process.env.BROWSIA_EXE_ARGS = JSON.stringify([...semSandbox, ...(app.isPackaged ? [] : [app.getAppPath()])]);
  process.env.PORTA = process.env.PORTA || String(PORTA);
  app.on('window-all-closed', () => {}); // nada a fechar
  app.whenReady().then(() => import(pathToFileURL(path.join(aqui, '..', 'server', 'index.js')).href));
  process.stdin.on('end', () => app.exit(0));
} else {
  iniciarJanela();
}

// ------------------------------------------------------------------ janela
function iniciarJanela() {
  app.commandLine.appendSwitch('remote-debugging-port', String(PORTA));
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');

  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  let win = null;
  let bandeja = null;
  let saindo = false; // true só em Sair/atualizar: fechar a janela apenas esconde na bandeja
  app.on('before-quit', () => {
    saindo = true;
  });
  const semBandeja = process.env.BROWSIA_SEM_BANDEJA === '1'; // testes
  const iniciarOculto = process.argv.includes('--oculto') || process.env.BROWSIA_OCULTO === '1';
  let op = null; // opções (lidas depois que o userData está definido)
  let senhaPendente = null;
  const abas = []; // { id, view }
  let ativa = null;
  let proximoId = 1;
  const pastaDownloads = process.env.BROWSIA_DOWNLOADS || path.join(app.getPath('downloads'), 'Browsia');
  const logDownloads = () => path.join(app.getPath('userData'), 'downloads.json');

  const estado = () =>
    abas.map((a) => ({
      id: a.id,
      alvo: a.alvo,
      titulo: a.view.webContents.getTitle(),
      url: a.view.webContents.getURL(),
      carregando: a.view.webContents.isLoading(),
      ativa: a === ativa,
      podeVoltar: a.view.webContents.navigationHistory.canGoBack(),
      podeAvancar: a.view.webContents.navigationHistory.canGoForward(),
    }));

  const avisarUi = () => {
    if (win && !win.isDestroyed()) win.webContents.send('abas', estado());
    if (win && ativa) win.setTitle(`${ativa.view.webContents.getTitle() || 'Browsia'} — Browsia`);
  };

  const layout = () => {
    if (!win || !ativa) return;
    const [w, h] = win.getContentSize();
    ativa.view.setBounds({ x: 0, y: BARRA, width: w, height: Math.max(0, h - BARRA) });
  };

  const normalizarUrl = (t) => {
    t = (t || '').trim();
    if (!t) return INICIO;
    if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return t;
    if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(t) || /^localhost(:\d+)?(\/.*)?$/.test(t)) return 'https://' + t;
    return 'https://www.google.com/search?q=' + encodeURIComponent(t);
  };

  function novaAba(url, ativar = true) {
    const view = new WebContentsView({
      webPreferences: { partition: PARTICAO, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    view.setBackgroundColor('#ffffff');
    const aba = { id: proximoId++, view, alvo: null };
    abas.push(aba);
    const wc = view.webContents;
    // CDP do próprio webContents: id do alvo (é como o servidor MCP acha a aba) e
    // opções de JS/CSS/imagens aplicadas antes da primeira navegação.
    const pronto = R.prepararDebugger(wc, (alvo) => {
      aba.alvo = alvo;
      avisarUi();
    }).then(async () => {
      // antes da 1ª navegação o renderer ainda não existe e o CDP não responde a
      // Emulation/Fetch: com alguma opção desligada, abre about:blank e aplica antes.
      if (R.opcoesPadrao(op)) return;
      await wc.loadURL('about:blank').catch(() => {});
      await R.aplicarNaAba(wc, op);
    });
    wc.setUserAgent(UA);
    wc.setWindowOpenHandler(({ url: u }) => {
      if (!op.popups) {
        win?.webContents.send('aviso', `Pop-up bloqueado: ${u.slice(0, 60)}`);
        return { action: 'deny' };
      }
      novaAba(u);
      return { action: 'deny' };
    });
    for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) wc.on(ev, avisarUi);
    wc.on('before-input-event', (e, input) => atalhos(e, input));
    if (ativar) trocarAba(aba.id);
    pronto.finally(() => wc.loadURL(normalizarUrl(url)).catch(() => {}));
    avisarUi();
    return aba.id;
  }

  function trocarAba(id) {
    const aba = abas.find((a) => a.id === id);
    if (!aba) return false;
    if (ativa && ativa !== aba) win.contentView.removeChildView(ativa.view);
    ativa = aba;
    win.contentView.addChildView(aba.view);
    layout();
    aba.view.webContents.focus();
    avisarUi();
    return true;
  }

  function fecharAba(id) {
    const i = abas.findIndex((a) => a.id === id);
    if (i < 0) return false;
    const [aba] = abas.splice(i, 1);
    if (ativa === aba) {
      win.contentView.removeChildView(aba.view);
      ativa = null;
    }
    aba.view.webContents.close();
    if (!abas.length) novaAba(INICIO);
    else if (!ativa) trocarAba(abas[Math.min(i, abas.length - 1)].id);
    avisarUi();
    return true;
  }

  function atalhos(e, input) {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const k = input.key.toLowerCase();
    let feito = true;
    if (ctrl && k === 't') novaAba(INICIO);
    else if (ctrl && k === 'w') ativa && fecharAba(ativa.id);
    else if (ctrl && k === 'l') win.webContents.focus(), win.webContents.send('focar-endereco');
    else if ((ctrl && k === 'r') || k === 'f5') ativa?.view.webContents.reload();
    else if (input.alt && k === 'arrowleft') ativa?.view.webContents.navigationHistory.goBack();
    else if (input.alt && k === 'arrowright') ativa?.view.webContents.navigationHistory.goForward();
    else if (k === 'f12') ativa?.view.webContents.toggleDevTools();
    else if (ctrl && k === 'tab') {
      const i = abas.indexOf(ativa);
      trocarAba(abas[(i + (input.shift ? abas.length - 1 : 1)) % abas.length].id);
    } else feito = false;
    if (feito) e.preventDefault();
  }

  // ------------------------------------------------------------ IPC da barra
  ipcMain.handle('nova', (_e, url) => novaAba(url));
  ipcMain.handle('fechar', (_e, id) => fecharAba(id));
  ipcMain.handle('trocar', (_e, id) => trocarAba(id));
  ipcMain.handle('estado', () => estado());
  ipcMain.handle('navegar', (_e, url) => ativa?.view.webContents.loadURL(normalizarUrl(url)).catch(() => {}));
  ipcMain.handle('voltar', () => ativa?.view.webContents.navigationHistory.goBack());
  ipcMain.handle('avancar', () => ativa?.view.webContents.navigationHistory.goForward());
  ipcMain.handle('recarregar', () => (ativa?.view.webContents.isLoading() ? ativa.view.webContents.stop() : ativa?.view.webContents.reload()));
  // ------------------------------------------------------------ opções
  ipcMain.handle('opcoes', () => ({ ...op, erroAdblock: R.erroAdblock() }));
  ipcMain.handle('opcao', async (_e, nome, valor) => {
    if (!(nome in op)) throw new Error(`Opção desconhecida: ${nome}`);
    op[nome] = !!valor;
    R.gravarOpcoes(op);
    let erro = '';
    if (nome === 'adblock') {
      const r = await R.aplicarAdblock(session.fromPartition(PARTICAO), op.adblock);
      if (!r.ok) erro = r.erro;
    } else if (nome !== 'popups') {
      await Promise.all(abas.map((a) => R.aplicarNaAba(a.view.webContents, op)));
    }
    if (nome !== 'popups') ativa?.view.webContents.reload();
    win?.webContents.send('opcoes', { ...op, erroAdblock: erro });
    return { ...op, erroAdblock: erro };
  });

  // ------------------------------------------------------------ senhas
  ipcMain.on('senha-candidata', (e, d) => {
    if (!d?.senha || !d.origem || e.senderFrame?.origin !== d.origem) return;
    if (R.senhaJaSalva(d.origem, d.usuario, d.senha)) return;
    senhaPendente = d;
    win?.webContents.send('pedir-salvar-senha', { origem: d.origem, usuario: d.usuario });
  });
  ipcMain.handle('senha-salvar', (_e, sim) => {
    if (sim && senhaPendente) R.salvarSenha(senhaPendente.origem, senhaPendente.usuario, senhaPendente.senha);
    senhaPendente = null;
    return true;
  });
  // só entrega a senha para uma página da mesma origem
  ipcMain.handle('senha-para', (e, origem) => (e.senderFrame?.origin === origem ? R.senhaPara(origem) : null));
  ipcMain.handle('senhas', () => R.listarSenhas());
  ipcMain.handle('senha-apagar', (_e, origem) => R.apagarSenha(origem));

  ipcMain.handle('verificacao', (_e, ativo, texto) => {
    if (!win || win.isDestroyed()) return false;
    win.flashFrame(!!ativo);
    if (ativo) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    win.webContents.send('verificacao', { ativo: !!ativo, texto: texto || '' });
    return true;
  });
  ipcMain.handle('sair', () => {
    setTimeout(() => app.quit(), 100);
    return true;
  });
  ipcMain.handle('pasta-downloads', () => pastaDownloads);
  ipcMain.handle('downloads', () => {
    try {
      return JSON.parse(fs.readFileSync(logDownloads(), 'utf8'));
    } catch {
      return [];
    }
  });
  ipcMain.handle('abrir-pasta-downloads', () => {
    fs.mkdirSync(pastaDownloads, { recursive: true });
    shell.openPath(pastaDownloads);
  });
  ipcMain.handle('instalar-claude', async () => {
    try {
      const arq = instalarNoClaude();
      await dialog.showMessageBox(win, { type: 'info', message: 'Browsia registrado no Claude Desktop.', detail: `${arq}\n\nFeche e abra o Claude Desktop para ele aparecer.` });
    } catch (e) {
      await dialog.showMessageBox(win, { type: 'error', message: 'Não consegui registrar no Claude Desktop.', detail: String(e) });
    }
  });

  // ------------------------------------------------------------ downloads
  function prepararSessao() {
    const s = session.fromPartition(PARTICAO);
    s.setUserAgent(UA);
    s.registerPreloadScript({ type: 'frame', filePath: path.join(aqui, 'preload-aba.cjs') });
    if (op.adblock)
      R.aplicarAdblock(s, true).then((r) => {
        if (!r.ok) win?.webContents.send('aviso', 'Bloqueador de anúncios sem listas (sem internet?)');
      });
    let cookiesSalvos = false;
    app.on('before-quit', (ev) => {
      if (cookiesSalvos) return;
      ev.preventDefault();
      cookiesSalvos = true;
      R.manterCookiesDeSessao(s)
        .catch(() => {})
        .finally(() => app.quit());
    });
    s.on('will-download', (_e, item) => {
      fs.mkdirSync(pastaDownloads, { recursive: true });
      const nome = item.getFilename();
      const ext = path.extname(nome);
      let destino = path.join(pastaDownloads, nome);
      for (let i = 1; fs.existsSync(destino); i++) destino = path.join(pastaDownloads, `${path.basename(nome, ext)} (${i})${ext}`);
      item.setSavePath(destino);
      item.once('done', (_ev, st) => {
        let lista = [];
        try {
          lista = JSON.parse(fs.readFileSync(logDownloads(), 'utf8'));
        } catch {}
        lista.unshift({ arquivo: st === 'completed' ? destino : null, estado: st, url: item.getURL(), quando: new Date().toISOString() });
        fs.writeFileSync(logDownloads(), JSON.stringify(lista.slice(0, 50), null, 2));
        if (win && !win.isDestroyed()) win.webContents.send('download', { nome: path.basename(destino), estado: st });
      });
    });
  }

  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (!win.isVisible()) win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
    const url = argv.find((a) => /^https?:\/\//i.test(a));
    if (url) novaAba(url);
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    op = R.lerOpcoes();
    prepararSessao();
    win = new BrowserWindow({
      width: Number(process.env.BROWSIA_LARGURA || 1366),
      height: Number(process.env.BROWSIA_ALTURA || 900),
      title: 'Browsia',
      backgroundColor: '#141513',
      icon: path.join(aqui, 'icone.png'),
      show: !iniciarOculto,
      webPreferences: { preload: path.join(aqui, 'preload.cjs'), contextIsolation: true, sandbox: false },
    });
    win.loadFile(path.join(aqui, 'ui.html'));
    win.on('resize', layout);
    win.webContents.on('before-input-event', (e, input) => atalhos(e, input));
    win.on('close', (e) => {
      if (saindo || semBandeja || !bandeja) return;
      e.preventDefault(); // continua em segundo plano, com as abas e o MCP prontos
      win.hide();
      avisarBandeja();
    });
    win.on('closed', () => {
      win = null;
    });
    criarBandeja();
    iniciarAtualizador();
    const urlInicial = process.argv.slice(1).find((a) => /^https?:\/\//i.test(a));
    novaAba(urlInicial || INICIO);
  });

  // ------------------------------------------------------------ bandeja (segundo plano)
  const arqBandeja = () => path.join(app.getPath('userData'), 'bandeja.json');
  const lerBandeja = () => {
    try {
      return JSON.parse(fs.readFileSync(arqBandeja(), 'utf8'));
    } catch {
      return {};
    }
  };
  const gravarBandeja = (b) => fs.writeFileSync(arqBandeja(), JSON.stringify(b, null, 2));
  const podeIniciarComSistema = () => app.isPackaged && process.platform === 'win32';

  function iniciarComSistema(ligar) {
    if (!podeIniciarComSistema()) return;
    app.setLoginItemSettings({ openAtLogin: ligar, path: process.execPath, args: ['--oculto'] });
  }
  const iniciaComSistema = () => podeIniciarComSistema() && app.getLoginItemSettings({ path: process.execPath, args: ['--oculto'] }).openAtLogin;

  function mostrarJanela() {
    if (!win) return;
    win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
  }

  function menuBandeja() {
    return Menu.buildFromTemplate([
      { label: 'Abrir o Browsia', click: mostrarJanela },
      { label: 'Nova aba', click: () => { mostrarJanela(); novaAba(INICIO); } },
      { type: 'separator' },
      {
        label: 'Iniciar com o Windows (na bandeja)',
        type: 'checkbox',
        enabled: podeIniciarComSistema(),
        checked: !!iniciaComSistema(),
        click: (item) => {
          iniciarComSistema(item.checked);
          gravarBandeja({ ...lerBandeja(), iniciarComSistema: item.checked });
        },
      },
      { type: 'separator' },
      { label: 'Sair do Browsia', click: () => app.quit() },
    ]);
  }

  function criarBandeja() {
    if (semBandeja) return;
    try {
      const img = nativeImage.createFromPath(path.join(aqui, 'icone.png')).resize({ width: 16, height: 16 });
      bandeja = new Tray(img);
      bandeja.setToolTip('Browsia');
      bandeja.setContextMenu(menuBandeja());
      bandeja.on('click', mostrarJanela);
      bandeja.on('double-click', mostrarJanela);
      // Primeira vez: liga o início com o Windows (fica disponível para o Claude sem abrir à mão)
      const b = lerBandeja();
      if (b.iniciarComSistema === undefined && podeIniciarComSistema()) {
        iniciarComSistema(true);
        gravarBandeja({ ...b, iniciarComSistema: true });
        bandeja.setContextMenu(menuBandeja());
      }
    } catch (e) {
      console.error('[bandeja]', e?.message || e);
      bandeja = null;
    }
  }

  let avisou = false;
  function avisarBandeja() {
    if (avisou || !bandeja || process.platform !== 'win32') return;
    avisou = true;
    try {
      bandeja.displayBalloon({ iconType: 'info', title: 'Browsia continua aberto', content: 'Está na bandeja, perto do relógio. Para fechar de vez: botão direito no ícone › Sair do Browsia.' });
    } catch {}
  }

  // ------------------------------------------------------------ atualização automática
  // Lê as releases públicas de senembi-labs/Browsia-releases (latest.yml), baixa em
  // segundo plano e instala ao fechar o Browsia.
  function iniciarAtualizador() {
    if (!app.isPackaged || process.env.BROWSIA_SEM_ATUALIZAR === '1') return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (info) => {
      win?.webContents.send('atualizacao', info.version);
    });
    autoUpdater.on('error', (e) => console.error('[atualizador]', e?.message || e));
    const verificar = () => autoUpdater.checkForUpdates().catch(() => {});
    setTimeout(verificar, 5000);
    setInterval(verificar, 6 * 3600 * 1000);
  }
  ipcMain.handle('versao', () => app.getVersion());
  ipcMain.handle('instalar-agora', () => {
    saindo = true;
    autoUpdater.quitAndInstall(true, true);
    return true;
  });

  app.on('window-all-closed', () => {
    if (saindo || semBandeja || !bandeja) app.quit();
  });
}
