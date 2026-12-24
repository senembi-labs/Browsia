#!/usr/bin/env node
// Browsia — servidor MCP que controla um Chrome/Edge com perfil próprio.
// O navegador é aberto como um processo normal (sem a flag de automação), com a porta
// de depuração presa ao 127.0.0.1, e o servidor se conecta a ele por CDP via playwright-core.
// Assim o login do Google funciona e o Felipe pode usar a mesma janela à mão.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { chromium } from 'playwright-core';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSAO = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '?';
  }
})();
const isWin = process.platform === 'win32';

// ---------------------------------------------------------------- configuração
const env = (k, d) => {
  const v = process.env[k];
  return v === undefined || v === '' || v.startsWith('${') ? d : v;
};
const BASE = isWin
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Browsia')
  : path.join(os.homedir(), '.browsia');
const CFG = {
  navegador: env('NAVEGADOR', 'auto'), // auto | chrome | edge | caminho do executável
  perfil: env('PERFIL', path.join(BASE, 'perfil')),
  porta: Number(env('PORTA', '9333')),
  downloads: env('DOWNLOADS', path.join(os.homedir(), 'Downloads', 'Browsia')),
  // Fora do AppData: o Claude da Microsoft Store isola o AppData dos processos que ele abre,
  // e o Browsia (aberto fora dessa área) não acharia os arquivos temporários de upload.
  temp: path.join(os.homedir(), '.browsia', 'temp'),
  headless: env('HEADLESS', '0') === '1',
  // modo app: o próprio Browsia.exe (Electron) é a janela; definido por app/main.js
  app: env('BROWSIA_APP', '0') === '1',
  largura: Number(env('LARGURA', '1366')),
  altura: Number(env('ALTURA', '900')),
};

function candidatos() {
  if (isWin) {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const la = process.env.LOCALAPPDATA || '';
    const chrome = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(la, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    const edge = [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    return { chrome, edge };
  }
  if (process.platform === 'darwin') {
    return {
      chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    };
  }
  return {
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    edge: ['/usr/bin/microsoft-edge'],
  };
}

function acharExecutavel() {
  const n = CFG.navegador.toLowerCase();
  const c = candidatos();
  let lista;
  if (n === 'chrome') lista = c.chrome;
  else if (n === 'edge') lista = c.edge;
  else if (n === 'auto') lista = [...c.chrome, ...c.edge];
  else lista = [CFG.navegador];
  const achado = lista.find((p) => p && fs.existsSync(p));
  if (!achado) throw new Error(`Navegador não encontrado (NAVEGADOR=${CFG.navegador}). Procurei: ${lista.join(' | ')}`);
  return achado;
}

// ---------------------------------------------------------------- conexão
let browser = null;
let context = null;
let pagina = null; // aba atual
let processo = null;
const downloads = []; // { arquivo, url, quando }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpVivo() {
  try {
    const r = await fetch(`http://127.0.0.1:${CFG.porta}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

function abrirProcesso() {
  if (CFG.app) {
    const amb = { ...process.env };
    delete amb.BROWSIA_APP;
    delete amb.ELECTRON_RUN_AS_NODE;
    amb.BROWSIA_PORTA = String(CFG.porta);
    const exe = process.env.BROWSIA_EXE || process.execPath;
    const extras = JSON.parse(process.env.BROWSIA_EXE_ARGS || '[]');
    if (isWin && !extras.length && process.env.BROWSIA_ABRIR_DIRETO !== '1') {
      // Abre pelo Explorer: o Browsia sai fora da área isolada do Claude da Microsoft Store
      // (senão perfil, logins, atualização e "iniciar com o Windows" ficam numa pasta privada
      // do pacote). Sem argumentos: a porta padrão do Browsia é a mesma (9333).
      processo = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [exe], { detached: true, stdio: 'ignore' });
      processo.unref();
      return `${exe} (pelo Explorer)`;
    }
    processo = spawn(exe, extras, { detached: true, stdio: 'ignore', env: amb });
    processo.unref();
    return exe;
  }
  const exe = acharExecutavel();
  fs.mkdirSync(CFG.perfil, { recursive: true });
  const args = [
    `--remote-debugging-port=${CFG.porta}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${CFG.perfil}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--disable-background-networking',
    `--window-size=${CFG.largura},${CFG.altura}`,
  ];
  if (CFG.headless) args.push('--headless=new', '--no-sandbox');
  args.push('about:blank');
  processo = spawn(exe, args, { detached: true, stdio: 'ignore' });
  processo.unref();
  return exe;
}

function vigiarPagina(p) {
  p.on('download', async (d) => {
    try {
      fs.mkdirSync(CFG.downloads, { recursive: true });
      let nome = d.suggestedFilename() || 'download';
      let destino = path.join(CFG.downloads, nome);
      const ext = path.extname(nome);
      for (let i = 1; fs.existsSync(destino); i++) destino = path.join(CFG.downloads, `${path.basename(nome, ext)} (${i})${ext}`);
      await d.saveAs(destino);
      downloads.unshift({ arquivo: destino, url: d.url(), quando: new Date().toISOString() });
      downloads.length = Math.min(downloads.length, 50);
    } catch (e) {
      downloads.unshift({ arquivo: null, erro: String(e.message || e), url: d.url(), quando: new Date().toISOString() });
    }
  });
}

async function conectar() {
  if (browser && browser.isConnected()) return;
  if (!(await cdpVivo())) {
    abrirProcesso();
    const limite = Date.now() + 20000;
    while (!(await cdpVivo())) {
      if (Date.now() > limite) throw new Error(`O navegador não abriu a porta ${CFG.porta} em 20 s. Se já houver outra janela usando o mesmo perfil, feche-a.`);
      await sleep(300);
    }
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${CFG.porta}`);
  browser.on('disconnected', () => {
    browser = null;
    context = null;
    pagina = null;
  });
  context = browser.contexts()[0] || (await browser.newContext());
  if (CFG.app) return; // no modo app a aba atual vem da barra do Browsia (pag)
  context.pages().forEach(vigiarPagina);
  context.on('page', (p) => {
    vigiarPagina(p);
  });
  const abertas = context.pages();
  pagina = abertas[abertas.length - 1] || (await context.newPage());
}

// ---- modo app: a barra do Browsia (ui.html) expõe window.browsia
const ehUi = (p) => p.url().startsWith('file:') && p.url().endsWith('/ui.html');
const alvos = new WeakMap();
async function alvoDe(p) {
  if (!alvos.has(p)) {
    const s = await context.newCDPSession(p);
    alvos.set(p, (await s.send('Target.getTargetInfo')).targetInfo.targetId);
    await s.detach().catch(() => {});
  }
  return alvos.get(p);
}
async function barra() {
  await conectar();
  const ui = context.pages().find(ehUi);
  if (!ui) throw new Error('Barra do Browsia não encontrada. A janela está aberta?');
  return ui;
}
async function estadoApp() {
  return (await barra()).evaluate(() => window.browsia.estado());
}
async function paginaDoAlvo(alvo, ms = 5000) {
  const limite = Date.now() + ms;
  for (;;) {
    for (const p of context.pages()) {
      if (ehUi(p) || p.isClosed()) continue;
      if ((await alvoDe(p).catch(() => null)) === alvo) return p;
    }
    if (Date.now() > limite) throw new Error('Aba não encontrada pela depuração.');
    await sleep(200);
  }
}
async function pagApp() {
  let est = await estadoApp();
  const limite = Date.now() + 5000;
  while (!est.find((a) => a.ativa)?.alvo && Date.now() < limite) {
    await sleep(200);
    est = await estadoApp();
  }
  const a = est.find((x) => x.ativa);
  if (!a?.alvo) throw new Error('Nenhuma aba ativa no Browsia.');
  pagina = await paginaDoAlvo(a.alvo);
  return pagina;
}

async function pag() {
  if (CFG.app) return pagApp();
  await conectar();
  if (!pagina || pagina.isClosed()) {
    const abertas = context.pages();
    pagina = abertas[abertas.length - 1] || (await context.newPage());
  }
  return pagina;
}

// ---------------------------------------------------------------- utilidades
const ok = (texto) => ({ content: [{ type: 'text', text: texto }] });
const falha = (e) => ({ content: [{ type: 'text', text: `Erro: ${e?.message || e}` }], isError: true });
const ferramenta = (fn) => async (args) => {
  try {
    return await fn(args || {});
  } catch (e) {
    return falha(e);
  }
};

async function estado(p) {
  let titulo = '';
  try {
    titulo = await p.title();
  } catch {}
  let txt = `Aba: ${titulo || '(sem título)'}\nURL: ${p.url()}`;
  const v = await detectarVerificacao(p).catch(() => []);
  if (v.length) {
    const tipos = [...new Set(v.map((x) => x.tipo))].join(', ');
    await sinalizarVerificacao(true, tipos);
    txt +=
      `\n\n⚠ VERIFICAÇÃO ANTI-ROBÔ na página (${tipos}). Não tente resolver nem clicar nela. ` +
      'Peça ao Felipe para resolver com o mouse na janela do Browsia (ela já mostra o aviso) e chame aguardar_verificacao.';
  } else if (verificacaoAtiva) await sinalizarVerificacao(false);
  return txt;
}

// ---- verificação anti-robô: detectar, avisar e esperar o Felipe resolver.
// O Browsia não resolve nem contorna a verificação: os elementos dela ficam fora da
// lista de refs e cliques do Claude dentro dela são recusados.
const RE_VERIF = /(google\.com|recaptcha\.net)\/recaptcha\/|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|captcha-delivery\.com/i;
const RE_VERIF_TESTE = process.env.BROWSIA_VERIF_TESTE ? new RegExp(process.env.BROWSIA_VERIF_TESTE) : null; // só para testes
const ehFrameVerif = (f) => RE_VERIF.test(f.url()) || !!RE_VERIF_TESTE?.test(f.url());
function tipoVerif(u) {
  if (/recaptcha/i.test(u)) return 'reCAPTCHA';
  if (/hcaptcha/i.test(u)) return 'hCaptcha';
  if (/cloudflare/i.test(u)) return 'Cloudflare';
  if (/arkose|funcaptcha/i.test(u)) return 'Arkose';
  return 'captcha';
}
let verificacaoAtiva = false;
async function detectarVerificacao(p) {
  const achados = [];
  for (const f of p.frames()) {
    if (f === p.mainFrame() || !ehFrameVerif(f) || /[?&]size=invisible/.test(f.url())) continue;
    try {
      const el = await f.frameElement();
      const caixa = await el.boundingBox();
      if (caixa && caixa.width > 40 && caixa.height > 40 && (await el.isVisible())) achados.push({ tipo: tipoVerif(f.url()), caixa });
    } catch {}
  }
  const u = p.url();
  if (/^https?:\/\/(www\.)?google\.[a-z.]+\/sorry\//i.test(u)) achados.push({ tipo: 'Google (tráfego incomum)' });
  let titulo = '';
  try {
    titulo = await p.title();
  } catch {}
  if (/^(just a moment|um momento|attention required|verifying you are human)/i.test(titulo.trim())) achados.push({ tipo: 'Cloudflare' });
  return achados;
}
async function sinalizarVerificacao(ativo, texto = '') {
  if (verificacaoAtiva === ativo) return;
  verificacaoAtiva = ativo;
  if (!CFG.app) return;
  try {
    const ui = context.pages().find(ehUi);
    await ui?.evaluate(([a, t]) => window.browsia.verificacao(a, t), [ativo, texto]);
  } catch {}
}

async function esperarAssentar(p) {
  try {
    await p.waitForLoadState('domcontentloaded', { timeout: 5000 });
  } catch {}
  await sleep(250);
}

// Marca os elementos interativos com data-mcp-ref e devolve a lista.
// Entra em shadow roots abertos. Inputs de arquivo entram mesmo ocultos.
function scriptMarcar({ prefixo, max }) {
  const SEL = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary', 'label[for]',
    '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=menuitemcheckbox]', '[role=menuitemradio]',
    '[role=checkbox]', '[role=radio]', '[role=option]', '[role=switch]', '[role=combobox]', '[role=textbox]',
    '[role=listbox]', '[role=treeitem]', '[contenteditable=""]', '[contenteditable=true]', '[onclick]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  const raizes = [document];
  const vistos = new Set();
  const lista = [];
  const limpar = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const visivel = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
  };
  const nomeDe = (el) => {
    const a = el.getAttribute('aria-label');
    if (a) return a;
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map((id) => el.getRootNode().getElementById?.(id)?.innerText || '').join(' ');
      if (limpar(t)) return t;
    }
    if (el.labels && el.labels.length) return Array.from(el.labels).map((l) => l.innerText).join(' ');
    const txt = el.innerText;
    if (limpar(txt)) return txt;
    return (el.type === 'password' ? '' : el.value) || el.placeholder || el.title || el.alt || el.getAttribute('name') || '';
  };
  // limpa marcas antigas
  const antigos = [];
  for (let i = 0; i < raizes.length; i++) {
    const r = raizes[i];
    r.querySelectorAll('*').forEach((el) => {
      if (el.shadowRoot) raizes.push(el.shadowRoot);
      if (el.hasAttribute('data-mcp-ref')) antigos.push(el);
    });
  }
  antigos.forEach((el) => el.removeAttribute('data-mcp-ref'));
  let n = 0;
  for (const r of raizes) {
    for (const el of r.querySelectorAll(SEL)) {
      if (vistos.has(el)) continue;
      vistos.add(el);
      const tag = el.tagName.toLowerCase();
      const tipo = (el.getAttribute('type') || '').toLowerCase();
      const arquivo = tag === 'input' && tipo === 'file';
      if (tag === 'input' && tipo === 'hidden') continue;
      if (!arquivo && !visivel(el)) continue;
      if (el.disabled && !arquivo) continue;
      n++;
      if (n > max) break;
      const ref = `${prefixo}${n}`;
      el.setAttribute('data-mcp-ref', ref);
      let papel = el.getAttribute('role') || (tag === 'input' ? `input:${tipo || 'text'}` : tag);
      if (arquivo) papel = `ARQUIVO${el.multiple ? ' (vários)' : ''}${el.accept ? ' accept=' + el.accept : ''}${visivel(el) ? '' : ' (oculto)'}`;
      let extra = '';
      if (tag === 'input' || tag === 'textarea') {
        if (['checkbox', 'radio'].includes(tipo)) extra = el.checked ? ' [marcado]' : '';
        else if (tipo === 'password') extra = el.value ? ' [preenchido]' : '';
        else if (!arquivo && el.value) extra = ` = "${limpar(el.value).slice(0, 60)}"`;
      }
      if (tag === 'select') extra = ` = "${limpar(el.options[el.selectedIndex]?.text || '')}"`;
      if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true') extra += ' [selecionado]';
      if (el.getAttribute('aria-expanded') === 'true') extra += ' [aberto]';
      const href = tag === 'a' ? ` -> ${el.getAttribute('href').slice(0, 80)}` : '';
      lista.push(`[${ref}] ${papel} "${limpar(nomeDe(el)).slice(0, 100)}"${extra}${href}`);
    }
  }
  return { lista, total: n };
}

async function marcarTudo(p, max = 300) {
  const saida = [];
  const frames = p.frames();
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const prefixo = i === 0 ? 'e' : `f${i}e`;
    if (i > 0 && ehFrameVerif(f)) {
      if (!/[?&]size=invisible/.test(f.url())) saida.push(`-- iframe f${i}: verificação anti-robô (${tipoVerif(f.url())}); o Felipe resolve, elementos não listados`);
      continue;
    }
    try {
      const r = await f.evaluate(scriptMarcar, { prefixo, max });
      if (r.lista.length) {
        if (i > 0) saida.push(`-- iframe f${i}: ${f.url().slice(0, 100)}`);
        saida.push(...r.lista);
        if (r.total > max) saida.push(`(... mais elementos omitidos neste quadro; limite ${max})`);
      }
    } catch {}
  }
  return saida;
}

// Localiza um elemento por ref (e12, f1e3), seletor CSS/Playwright ou texto visível.
async function localizar(p, { ref, seletor, texto }) {
  if (ref) {
    const m = /^f(\d+)e\d+$/.exec(ref);
    const frame = m ? p.frames()[Number(m[1])] : p.mainFrame();
    if (!frame) throw new Error(`Quadro do ref ${ref} não existe mais. Rode ler_pagina de novo.`);
    if (ehFrameVerif(frame)) throw new Error('Esse elemento é de uma verificação anti-robô. Peça ao Felipe para resolver e use aguardar_verificacao.');
    const loc = frame.locator(`[data-mcp-ref="${ref}"]`);
    if ((await loc.count()) === 0) throw new Error(`Ref ${ref} não encontrado (a página mudou?). Rode ler_pagina de novo.`);
    return loc.first();
  }
  if (seletor) return p.locator(seletor).first();
  if (texto) {
    const exato = p.getByText(texto, { exact: true });
    if ((await exato.count()) > 0) return exato.first();
    return p.getByText(texto).first();
  }
  throw new Error('Informe ref, seletor ou texto.');
}

async function resolverArquivos({ arquivos = [], urls = [], conteudos = [] }) {
  const saida = [];
  for (const a of arquivos) {
    const abs = path.resolve(a);
    if (!fs.existsSync(abs)) throw new Error(`Arquivo não existe: ${abs}`);
    saida.push(abs);
  }
  if (urls.length || conteudos.length) fs.mkdirSync(CFG.temp, { recursive: true });
  for (const u of urls) {
    const r = await fetch(u, { redirect: 'follow' });
    if (!r.ok) throw new Error(`Falha ao baixar ${u}: HTTP ${r.status}`);
    let nome = '';
    const cd = r.headers.get('content-disposition') || '';
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    if (m) nome = decodeURIComponent(m[1]);
    if (!nome) nome = decodeURIComponent(new URL(r.url).pathname.split('/').pop() || 'arquivo');
    const destino = path.join(CFG.temp, nome.replace(/[\\/:*?"<>|]/g, '_'));
    fs.writeFileSync(destino, Buffer.from(await r.arrayBuffer()));
    saida.push(destino);
  }
  for (const c of conteudos) {
    const destino = path.join(CFG.temp, c.nome.replace(/[\\/:*?"<>|]/g, '_'));
    fs.writeFileSync(destino, Buffer.from(c.base64, 'base64'));
    saida.push(destino);
  }
  if (!saida.length) throw new Error('Nenhum arquivo informado (use arquivos, urls ou conteudos).');
  return saida;
}

const descreverArquivos = (lista) =>
  lista.map((f) => `${path.basename(f)} (${(fs.statSync(f).size / 1024).toFixed(1)} KB)`).join(', ');

async function inputsDeArquivo(p) {
  const achados = [];
  const frames = p.frames();
  for (const f of frames) {
    const loc = f.locator('input[type=file]');
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < n; i++) achados.push(loc.nth(i));
  }
  return achados;
}

// ---------------------------------------------------------------- servidor
const server = new McpServer(
  { name: 'browsia', version: VERSAO },
  {
    instructions:
      'Controla o navegador Browsia no PC do Felipe (janela própria com Chromium e perfil persistente; logins ficam salvos). ' +
      'Fluxo: navegar -> ler_pagina (lista elementos com refs como e12) -> clicar/digitar/enviar_arquivo pelo ref. ' +
      'enviar_arquivo põe arquivos do PC (caminho), de uma URL ou em base64 num campo de upload, inclusive campos ocultos e botões que abrem a janela de arquivo; ' +
      'soltar_arquivo simula arrastar e soltar numa área de soltar. Caminhos são do Windows do PC. ' +
      'O Felipe pode estar usando a mesma janela: a aba atual é a que está ativa na janela. ' +
      'Se aparecer verificação anti-robô, não tente resolver: o Felipe resolve na janela e você chama aguardar_verificacao.',
  },
);

const alvo = {
  ref: z.string().optional().describe('Ref do elemento vindo de ler_pagina, ex.: e12 ou f1e3'),
  seletor: z.string().optional().describe('Seletor CSS ou do Playwright (alternativa ao ref)'),
  texto: z.string().optional().describe('Texto visível do elemento (alternativa ao ref)'),
};
const fontes = {
  arquivos: z.array(z.string()).optional().describe('Caminhos de arquivos no PC, ex.: C:\\Users\\...\\icone.png'),
  urls: z.array(z.string()).optional().describe('URLs que o servidor baixa antes de enviar'),
  conteudos: z
    .array(z.object({ nome: z.string(), base64: z.string() }))
    .optional()
    .describe('Arquivos pequenos em base64 (nome + conteúdo)'),
};

server.registerTool(
  'navegar',
  {
    description: 'Abre uma URL na aba atual (abre o navegador se estiver fechado). Também aceita "voltar", "avancar" e "recarregar".',
    inputSchema: { url: z.string().describe('URL, ou voltar | avancar | recarregar') },
  },
  ferramenta(async ({ url }) => {
    const p = await pag();
    if (url === 'voltar') await p.goBack({ waitUntil: 'domcontentloaded' });
    else if (url === 'avancar') await p.goForward({ waitUntil: 'domcontentloaded' });
    else if (url === 'recarregar') await p.reload({ waitUntil: 'domcontentloaded' });
    else {
      const destino = /^[a-z]+:/i.test(url) ? url : `https://${url}`;
      await p.goto(destino, { waitUntil: 'domcontentloaded', timeout: 45000 });
    }
    await esperarAssentar(p);
    return ok(await estado(p));
  }),
);

server.registerTool(
  'ler_pagina',
  {
    description:
      'Lê a aba atual: título, URL, texto visível e a lista de elementos interativos com refs (e1, e2... ; f1e3 dentro de iframes). Campos de upload aparecem como ARQUIVO, mesmo ocultos.',
    inputSchema: {
      modo: z.enum(['ambos', 'elementos', 'texto']).optional().describe('Padrão: ambos'),
      max_caracteres: z.number().int().optional().describe('Limite do texto (padrão 8000)'),
    },
  },
  ferramenta(async ({ modo = 'ambos', max_caracteres = 8000 }) => {
    const p = await pag();
    const partes = [await estado(p)];
    if (modo !== 'elementos') {
      let txt = await p.evaluate(() => document.body?.innerText || '').catch(() => '');
      txt = txt.replace(/\n{3,}/g, '\n\n').trim();
      if (txt.length > max_caracteres) txt = txt.slice(0, max_caracteres) + `\n(... texto cortado em ${max_caracteres} caracteres)`;
      partes.push('--- TEXTO ---\n' + txt);
    }
    if (modo !== 'texto') {
      const els = await marcarTudo(p);
      partes.push('--- ELEMENTOS ---\n' + (els.length ? els.join('\n') : '(nenhum)'));
    }
    return ok(partes.join('\n\n'));
  }),
);

server.registerTool(
  'clicar',
  {
    description: 'Clica num elemento (ref, seletor ou texto). duplo=true para duplo clique, direito=true para botão direito.',
    inputSchema: { ...alvo, duplo: z.boolean().optional(), direito: z.boolean().optional() },
  },
  ferramenta(async (a) => {
    const p = await pag();
    const loc = await localizar(p, a);
    const opc = { timeout: 10000, button: a.direito ? 'right' : 'left' };
    if (a.duplo) await loc.dblclick(opc);
    else await loc.click(opc);
    await esperarAssentar(p);
    return ok('Clicado.\n' + (await estado(pagina || p)));
  }),
);

server.registerTool(
  'clicar_xy',
  {
    description: 'Clica numa coordenada da tela (pixels da vista, como no print). Use quando o elemento não aparece na lista.',
    inputSchema: { x: z.number(), y: z.number() },
  },
  ferramenta(async ({ x, y }) => {
    const p = await pag();
    const v = await detectarVerificacao(p);
    if (v.some(({ caixa: c }) => c && x >= c.x && x <= c.x + c.width && y >= c.y && y <= c.y + c.height))
      throw new Error('Esse ponto fica sobre uma verificação anti-robô. Peça ao Felipe para resolver e use aguardar_verificacao.');
    await p.mouse.click(x, y);
    await esperarAssentar(p);
    return ok('Clicado.\n' + (await estado(p)));
  }),
);

server.registerTool(
  'digitar',
  {
    description: 'Escreve num campo. Por padrão apaga o conteúdo antes. enviar=true aperta Enter no fim.',
    inputSchema: {
      ...alvo,
      valor: z.string().describe('Texto a escrever'),
      limpar: z.boolean().optional().describe('Apagar antes (padrão true)'),
      enviar: z.boolean().optional(),
    },
  },
  ferramenta(async (a) => {
    const p = await pag();
    const loc = await localizar(p, a);
    if (a.limpar === false) {
      await loc.click({ timeout: 10000 });
      await p.keyboard.type(a.valor);
    } else {
      try {
        await loc.fill(a.valor, { timeout: 10000 });
      } catch {
        await loc.click({ timeout: 10000 });
        await p.keyboard.press(isWin ? 'Control+A' : 'ControlOrMeta+A');
        await p.keyboard.type(a.valor);
      }
    }
    if (a.enviar) await loc.press('Enter');
    await esperarAssentar(p);
    return ok('Digitado.\n' + (await estado(p)));
  }),
);

server.registerTool(
  'tecla',
  {
    description: 'Aperta uma tecla ou atalho na aba atual, ex.: Enter, Escape, Tab, Control+A, PageDown.',
    inputSchema: { tecla: z.string() },
  },
  ferramenta(async ({ tecla }) => {
    const p = await pag();
    await p.keyboard.press(tecla);
    await esperarAssentar(p);
    return ok(`Tecla ${tecla}.\n` + (await estado(p)));
  }),
);

server.registerTool(
  'selecionar',
  {
    description: 'Escolhe opção(ões) num <select> pelo texto ou valor.',
    inputSchema: { ...alvo, opcoes: z.array(z.string()) },
  },
  ferramenta(async (a) => {
    const p = await pag();
    const loc = await localizar(p, a);
    let r;
    try {
      r = await loc.selectOption(a.opcoes.map((o) => ({ label: o })), { timeout: 5000 });
    } catch {
      r = await loc.selectOption(a.opcoes, { timeout: 5000 });
    }
    return ok(`Selecionado: ${r.join(', ')}`);
  }),
);

server.registerTool(
  'rolar',
  {
    description: 'Rola a página (pixels; positivo = para baixo) ou até um elemento (ref/seletor/texto).',
    inputSchema: { ...alvo, pixels: z.number().optional() },
  },
  ferramenta(async (a) => {
    const p = await pag();
    if (a.ref || a.seletor || a.texto) {
      const loc = await localizar(p, a);
      await loc.scrollIntoViewIfNeeded({ timeout: 5000 });
    } else {
      await p.mouse.wheel(0, a.pixels ?? 600);
      await sleep(300);
    }
    return ok('Rolado.');
  }),
);

server.registerTool(
  'passar_mouse',
  { description: 'Põe o mouse sobre um elemento (menus que abrem ao passar o mouse).', inputSchema: { ...alvo } },
  ferramenta(async (a) => {
    const p = await pag();
    await (await localizar(p, a)).hover({ timeout: 5000 });
    return ok('Mouse sobre o elemento.');
  }),
);

server.registerTool(
  'print',
  {
    description: 'Tira um print da aba atual (vista visível, página inteira ou um elemento). Opcionalmente salva o PNG num caminho do PC.',
    inputSchema: {
      ...alvo,
      pagina_inteira: z.boolean().optional(),
      salvar_em: z.string().optional().describe('Caminho .png para salvar também no PC'),
    },
  },
  ferramenta(async (a) => {
    const p = await pag();
    let buf;
    if (a.ref || a.seletor || a.texto) buf = await (await localizar(p, a)).screenshot({ timeout: 10000 });
    else buf = await p.screenshot({ fullPage: !!a.pagina_inteira, timeout: 15000 });
    const content = [{ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' }];
    if (a.salvar_em) {
      fs.mkdirSync(path.dirname(path.resolve(a.salvar_em)), { recursive: true });
      fs.writeFileSync(a.salvar_em, buf);
      content.push({ type: 'text', text: `Salvo em ${path.resolve(a.salvar_em)}` });
    }
    return { content };
  }),
);

server.registerTool(
  'enviar_arquivo',
  {
    description:
      'Envia arquivo(s) para um campo de upload. Alvo: o ref de um ARQUIVO da lista, ou o botão que abre a janela de escolher arquivo (a janela é interceptada e não aparece). ' +
      'Sem alvo: usa o único campo de arquivo da página (ou o de numero "indice"). Arquivos: caminhos do PC, URLs ou base64.',
    inputSchema: { ...alvo, ...fontes, indice: z.number().int().optional().describe('Qual campo de arquivo usar quando há vários (0 = primeiro)') },
  },
  ferramenta(async (a) => {
    const p = await pag();
    const lista = await resolverArquivos(a);
    let como;
    if (a.ref || a.seletor || a.texto) {
      const loc = await localizar(p, a);
      const ehInput = await loc.evaluate((el) => el.tagName === 'INPUT' && el.type === 'file');
      if (ehInput) {
        await loc.setInputFiles(lista);
        como = 'direto no campo de arquivo';
      } else {
        try {
          const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 8000 }), loc.click({ timeout: 8000 })]);
          await chooser.setFiles(lista);
          como = 'pela janela de escolher arquivo (interceptada)';
        } catch (e) {
          // plano B: um input de arquivo dentro do elemento, do rótulo ou do formulário
          const interno = loc.locator('xpath=(ancestor-or-self::*[.//input[@type="file"]])[last()]//input[@type="file"]').first();
          if ((await interno.count()) === 0) throw new Error(`O clique não abriu janela de arquivo e não há campo de arquivo junto do elemento. (${e.message})`);
          await interno.setInputFiles(lista);
          como = 'no campo de arquivo próximo ao elemento';
        }
      }
    } else {
      const inputs = await inputsDeArquivo(p);
      if (!inputs.length) throw new Error('Nenhum campo de arquivo na página. Passe o ref do botão de upload para interceptar a janela.');
      if (inputs.length > 1 && a.indice === undefined)
        throw new Error(`Há ${inputs.length} campos de arquivo. Use ler_pagina para ver os refs ARQUIVO, ou informe indice (0 a ${inputs.length - 1}).`);
      const loc = inputs[a.indice ?? 0];
      if (!loc) throw new Error(`indice fora da faixa (0 a ${inputs.length - 1}).`);
      await loc.setInputFiles(lista);
      como = `no campo de arquivo ${a.indice ?? 0}`;
    }
    await esperarAssentar(p);
    return ok(`Enviado ${como}: ${descreverArquivos(lista)}.\nConfira o resultado com ler_pagina ou print (o site pode levar alguns segundos para processar).`);
  }),
);

server.registerTool(
  'soltar_arquivo',
  {
    description:
      'Simula arrastar arquivo(s) do PC e soltar numa área de "arraste aqui" (dragenter/dragover/drop com os arquivos reais). Use quando a área não tem botão nem campo de arquivo.',
    inputSchema: { ...alvo, ...fontes },
  },
  ferramenta(async (a) => {
    const p = await pag();
    const lista = await resolverArquivos(a);
    const loc = await localizar(p, a);
    const destino = await loc.elementHandle({ timeout: 10000 });
    const frame = await destino.ownerFrame();
    const tmp = await frame.evaluateHandle(() => {
      const i = document.createElement('input');
      i.type = 'file';
      i.multiple = true;
      i.style.display = 'none';
      document.documentElement.appendChild(i);
      return i;
    });
    await tmp.setInputFiles(lista);
    await frame.evaluate(
      ([alvoEl, inp]) => {
        const dt = new DataTransfer();
        for (const f of inp.files) dt.items.add(f);
        const r = alvoEl.getBoundingClientRect();
        const base = { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
        for (const t of ['dragenter', 'dragover', 'drop']) alvoEl.dispatchEvent(new DragEvent(t, base));
        inp.remove();
      },
      [destino, tmp],
    );
    await esperarAssentar(p);
    return ok(`Solto na área: ${descreverArquivos(lista)}.\nConfira com ler_pagina ou print.`);
  }),
);

server.registerTool(
  'abas',
  {
    description: 'Lista, abre, troca ou fecha abas.',
    inputSchema: {
      acao: z.enum(['listar', 'nova', 'trocar', 'fechar']),
      indice: z.number().int().optional().describe('Índice da aba (de listar) para trocar/fechar'),
      url: z.string().optional().describe('URL para a aba nova'),
    },
  },
  ferramenta(async ({ acao, indice, url }) => {
    if (CFG.app) {
      const ui = await barra();
      if (acao === 'nova') {
        await ui.evaluate((u) => window.browsia.nova(u), url ? (/^[a-z]+:/i.test(url) ? url : `https://${url}`) : undefined);
        const p = await pagApp();
        await esperarAssentar(p);
        return ok('Aba nova.\n' + (await estado(p)));
      }
      const est = await estadoApp();
      if (acao === 'trocar' || acao === 'fechar') {
        const a = est[indice ?? -1];
        if (!a) throw new Error(`Índice inválido (0 a ${est.length - 1}).`);
        await ui.evaluate(([ac, id]) => (ac === 'trocar' ? window.browsia.trocar(id) : window.browsia.fechar(id)), [acao, a.id]);
        const p = await pagApp();
        return ok((acao === 'trocar' ? 'Aba atual:\n' : 'Aba fechada. Atual:\n') + (await estado(p)));
      }
      return ok(est.map((a, i) => `${i}${a.ativa ? ' *' : ''}  ${a.titulo || '(sem título)'}  ${a.url}`).join('\n') + '\n(* = aba atual)');
    }
    await pag();
    const abas = context.pages();
    if (acao === 'nova') {
      pagina = await context.newPage();
      if (url) await pagina.goto(/^[a-z]+:/i.test(url) ? url : `https://${url}`, { waitUntil: 'domcontentloaded' });
      return ok('Aba nova.\n' + (await estado(pagina)));
    }
    if (acao === 'trocar' || acao === 'fechar') {
      const alvoP = abas[indice ?? -1];
      if (!alvoP) throw new Error(`Índice inválido (0 a ${abas.length - 1}).`);
      if (acao === 'trocar') {
        pagina = alvoP;
        await alvoP.bringToFront();
        return ok('Aba atual:\n' + (await estado(alvoP)));
      }
      await alvoP.close();
      if (pagina === alvoP) pagina = null;
      await pag();
      return ok('Aba fechada. Atual:\n' + (await estado(pagina)));
    }
    const linhas = await Promise.all(
      context.pages().map(async (p, i) => `${i}${p === pagina ? ' *' : ''}  ${(await p.title().catch(() => '')) || '(sem título)'}  ${p.url()}`),
    );
    return ok(linhas.join('\n') + '\n(* = aba atual)');
  }),
);

server.registerTool(
  'esperar',
  {
    description: 'Espera um texto aparecer na página, ou um número de segundos.',
    inputSchema: { texto: z.string().optional(), segundos: z.number().optional().describe('Máx. 60') },
  },
  ferramenta(async ({ texto, segundos }) => {
    const p = await pag();
    if (texto) {
      await p.getByText(texto).first().waitFor({ state: 'visible', timeout: Math.min(segundos ?? 30, 60) * 1000 });
      return ok(`Apareceu: "${texto}".`);
    }
    await sleep(Math.min(segundos ?? 2, 60) * 1000);
    return ok('Pronto.');
  }),
);

server.registerTool(
  'executar_js',
  {
    description: 'Executa JavaScript na aba atual e devolve o resultado (use "return"). O código roda dentro de uma função async.',
    inputSchema: { codigo: z.string() },
  },
  ferramenta(async ({ codigo }) => {
    const p = await pag();
    const r = await p.evaluate(`(async () => { ${codigo}\n })()`);
    let txt = typeof r === 'string' ? r : JSON.stringify(r, null, 2);
    if (txt === undefined) txt = '(sem retorno)';
    if (txt.length > 20000) txt = txt.slice(0, 20000) + '\n(... cortado)';
    return ok(txt);
  }),
);

server.registerTool(
  'downloads',
  {
    description: 'Lista os últimos arquivos baixados por esta janela (ficam na pasta de downloads do Browsia).',
    inputSchema: {},
  },
  ferramenta(async () => {
    if (CFG.app) {
      const ui = await barra();
      const lista = await ui.evaluate(() => window.browsia.downloads());
      const pasta = await ui.evaluate(() => window.browsia.pastaDownloads());
      if (!lista.length) return ok(`Nenhum download ainda. Pasta: ${pasta}`);
      return ok(lista.map((d) => `${d.quando}  ${d.arquivo || d.estado}  <- ${d.url}`).join('\n'));
    }
    await pag();
    if (!downloads.length) return ok(`Nenhum download nesta sessão. Pasta: ${CFG.downloads}`);
    return ok(downloads.map((d) => `${d.quando}  ${d.arquivo || 'FALHOU: ' + d.erro}  <- ${d.url}`).join('\n'));
  }),
);

server.registerTool(
  'opcoes',
  {
    description:
      'Lê ou muda as opções da janela do Browsia: adblock (bloqueador de anúncios), js, css, imagens (true = permitido) e popups (true = pop-ups abrem em aba nova). Mudar recarrega a aba atual. Sem argumentos, só mostra.',
    inputSchema: {
      adblock: z.boolean().optional(),
      js: z.boolean().optional(),
      css: z.boolean().optional(),
      imagens: z.boolean().optional(),
      popups: z.boolean().optional(),
    },
  },
  ferramenta(async (a) => {
    if (!CFG.app) throw new Error('Opções só existem na janela própria do Browsia.');
    const ui = await barra();
    let o = await ui.evaluate(() => window.browsia.opcoes());
    for (const k of ['adblock', 'js', 'css', 'imagens', 'popups']) {
      if (a[k] !== undefined && a[k] !== o[k]) o = await ui.evaluate(([n, v]) => window.browsia.opcao(n, v), [k, a[k]]);
    }
    const linhas = [
      `adblock: ${o.adblock ? 'ligado' : 'desligado'}${o.erroAdblock ? ' (erro: ' + o.erroAdblock + ')' : ''}`,
      `js: ${o.js ? 'permitido' : 'bloqueado'}`,
      `css: ${o.css ? 'permitido' : 'bloqueado'}`,
      `imagens: ${o.imagens ? 'permitidas' : 'bloqueadas'}`,
      `popups: ${o.popups ? 'abrem em aba nova' : 'bloqueados'}`,
    ];
    return ok(linhas.join('\n'));
  }),
);

server.registerTool(
  'aguardar_verificacao',
  {
    description:
      'Espera o Felipe resolver uma verificação anti-robô (reCAPTCHA, hCaptcha, Cloudflare...) na janela do Browsia. A janela mostra o aviso; esta ferramenta volta quando a verificação some ou o tempo acaba.',
    inputSchema: { segundos: z.number().optional().describe('Tempo máximo de espera (padrão 180, máx. 600)') },
  },
  ferramenta(async ({ segundos = 180 }) => {
    let p = await pag();
    const limite = Date.now() + Math.min(Math.max(segundos, 5), 600) * 1000;
    let v = await detectarVerificacao(p);
    if (!v.length) return ok('Nenhuma verificação na página.\n' + (await estado(p)));
    await sinalizarVerificacao(true, [...new Set(v.map((x) => x.tipo))].join(', '));
    while (v.length && Date.now() < limite) {
      await sleep(2000);
      p = await pag();
      v = await detectarVerificacao(p).catch(() => []);
    }
    if (v.length) return ok(`A verificação ainda está na página depois de ${segundos} s. Lembre o Felipe de resolver e chame de novo.`);
    await sinalizarVerificacao(false);
    await esperarAssentar(p);
    return ok('Verificação resolvida pelo Felipe.\n' + (await estado(p)));
  }),
);

server.registerTool(
  'fechar_navegador',
  { description: 'Fecha a janela do Browsia (o perfil e os logins continuam salvos).', inputSchema: {} },
  ferramenta(async () => {
    if (!(await cdpVivo())) return ok('O navegador já estava fechado.');
    if (CFG.app) {
      await (await barra()).evaluate(() => window.browsia.sair());
      return ok('Browsia fechado.');
    }
    await conectar();
    const s = await browser.newBrowserCDPSession();
    await s.send('Browser.close').catch(() => {});
    return ok('Navegador fechado.');
  }),
);

server.registerTool(
  'status',
  { description: 'Mostra a configuração e se o navegador está aberto e conectado.', inputSchema: {} },
  ferramenta(async () => {
    const vivo = await cdpVivo();
    let exe = '';
    try {
      exe = CFG.app ? `${process.env.BROWSIA_EXE || process.execPath} (janela própria do Browsia)` : acharExecutavel();
    } catch (e) {
      exe = e.message;
    }
    return ok(
      [
        `Browsia ${VERSAO}`,
        `Executável: ${exe}`,
        `Perfil: ${CFG.app ? 'perfil do Browsia.exe (persist:browsia)' : CFG.perfil}`,
        `Porta CDP: 127.0.0.1:${CFG.porta} (${vivo ? 'aberta' : 'fechada'})`,
        `Conectado: ${browser?.isConnected() ? 'sim' : 'não'}`,
        `Downloads: ${CFG.downloads}`,
      ].join('\n'),
    );
  }),
);

process.on('unhandledRejection', (e) => console.error('[browsia]', e));
await server.connect(new StdioServerTransport());
console.error(`[browsia] ${VERSAO} pronto (porta ${CFG.porta}, perfil ${CFG.perfil})`);
