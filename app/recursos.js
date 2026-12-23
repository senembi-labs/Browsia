// Recursos do Browsia além das abas: opções (bloqueador de anúncios, JS, CSS,
// imagens, pop-ups), senhas salvas (criptografadas pelo sistema) e cookies de sessão
// mantidos entre aberturas.

import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// ------------------------------------------------------------------ opções
const PADRAO = { adblock: true, js: true, css: true, imagens: true, popups: true };
const arqOpcoes = () => path.join(app.getPath('userData'), 'opcoes.json');

export function lerOpcoes() {
  try {
    return { ...PADRAO, ...JSON.parse(fs.readFileSync(arqOpcoes(), 'utf8')) };
  } catch {
    return { ...PADRAO };
  }
}

export function gravarOpcoes(op) {
  fs.mkdirSync(path.dirname(arqOpcoes()), { recursive: true });
  fs.writeFileSync(arqOpcoes(), JSON.stringify(op, null, 2));
}

// JS, CSS e imagens por aba, via CDP do próprio webContents:
// Emulation.setScriptExecutionDisabled e Fetch com padrões por tipo de recurso.
const comPrazo = (p, ms = 1500) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
export const opcoesPadrao = (op) => op.js && op.css && op.imagens;
export async function aplicarNaAba(wc, op) {
  const d = wc.debugger;
  if (!d.isAttached()) return;
  await comPrazo(d.sendCommand('Emulation.setScriptExecutionDisabled', { value: !op.js }).catch(() => {}));
  const padroes = [];
  if (!op.css) padroes.push({ resourceType: 'Stylesheet' });
  if (!op.imagens) padroes.push({ resourceType: 'Image' });
  if (padroes.length) await comPrazo(d.sendCommand('Fetch.enable', { patterns: padroes }).catch(() => {}));
  else await comPrazo(d.sendCommand('Fetch.disable').catch(() => {}));
}

export function prepararDebugger(wc, aoAlvo) {
  const d = wc.debugger;
  try {
    d.attach('1.3');
  } catch {
    return Promise.resolve();
  }
  d.on('message', (_e, metodo, params) => {
    if (metodo === 'Fetch.requestPaused') d.sendCommand('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
  });
  return d
    .sendCommand('Target.getTargetInfo')
    .then((r) => aoAlvo(r.targetInfo.targetId))
    .catch(() => {});
}

// ------------------------------------------------------------------ bloqueador de anúncios
// Usa o @ghostery/adblocker-electron (MPL-2.0) com as listas públicas de anúncios e
// rastreadores (EasyList/EasyPrivacy e afins), guardadas em cache no perfil.
let bloqueador = null;
let carregando = null;
let ultimoErro = '';

async function obterBloqueador() {
  if (bloqueador) return bloqueador;
  if (!carregando) {
    carregando = (async () => {
      const { ElectronBlocker } = await import('@ghostery/adblocker-electron');
      if (process.env.BROWSIA_FILTROS_TESTE) return ElectronBlocker.parse(fs.readFileSync(process.env.BROWSIA_FILTROS_TESTE, 'utf8'));
      const cache = path.join(app.getPath('userData'), 'adblock-listas.bin');
      return ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
        path: cache,
        read: fs.promises.readFile,
        write: fs.promises.writeFile,
      });
    })();
  }
  try {
    bloqueador = await carregando;
    ultimoErro = '';
  } catch (e) {
    carregando = null;
    ultimoErro = String(e?.message || e);
    throw e;
  }
  return bloqueador;
}

export async function aplicarAdblock(sessao, ligado) {
  try {
    const b = await obterBloqueador();
    if (ligado && !b.isBlockingEnabled(sessao)) b.enableBlockingInSession(sessao);
    if (!ligado && b.isBlockingEnabled(sessao)) b.disableBlockingInSession(sessao);
    return { ok: true };
  } catch (e) {
    return { ok: false, erro: ultimoErro || String(e) };
  }
}

export const erroAdblock = () => ultimoErro;

// ------------------------------------------------------------------ senhas
// Guardadas em senhas.json, cada senha criptografada com safeStorage (DPAPI no Windows).
const arqSenhas = () => path.join(app.getPath('userData'), 'senhas.json');

function lerSenhas() {
  try {
    return JSON.parse(fs.readFileSync(arqSenhas(), 'utf8'));
  } catch {
    return {};
  }
}

function gravarSenhas(s) {
  fs.writeFileSync(arqSenhas(), JSON.stringify(s, null, 2));
}

const cifrar = (t) => (safeStorage.isEncryptionAvailable() ? 'c:' + safeStorage.encryptString(t).toString('base64') : 'p:' + Buffer.from(t).toString('base64'));
const decifrar = (t) => (t.startsWith('c:') ? safeStorage.decryptString(Buffer.from(t.slice(2), 'base64')) : Buffer.from(t.slice(2), 'base64').toString());

export function senhaPara(origem) {
  const c = lerSenhas()[origem];
  if (!c) return null;
  try {
    return { usuario: c.usuario, senha: decifrar(c.senha) };
  } catch {
    return null;
  }
}

export function senhaJaSalva(origem, usuario, senha) {
  const c = senhaPara(origem);
  return !!c && c.usuario === usuario && c.senha === senha;
}

export function salvarSenha(origem, usuario, senha) {
  const s = lerSenhas();
  s[origem] = { usuario, senha: cifrar(senha), quando: new Date().toISOString() };
  gravarSenhas(s);
}

export function listarSenhas() {
  return Object.entries(lerSenhas()).map(([origem, c]) => ({ origem, usuario: c.usuario, quando: c.quando }));
}

export function apagarSenha(origem) {
  const s = lerSenhas();
  delete s[origem];
  gravarSenhas(s);
}

// ------------------------------------------------------------------ cookies de sessão
// O Electron descarta cookies "de sessão" ao fechar. Antes de sair, eles viram
// cookies persistentes por 30 dias, para os logins continuarem ativos.
export async function manterCookiesDeSessao(sessao) {
  const todos = await sessao.cookies.get({});
  const validade = Date.now() / 1000 + 30 * 24 * 3600;
  let n = 0;
  for (const c of todos) {
    if (!c.session) continue;
    const host = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
    const url = `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`;
    const novo = { url, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, expirationDate: validade };
    if (c.domain.startsWith('.')) novo.domain = c.domain;
    if (c.sameSite && c.sameSite !== 'unspecified') novo.sameSite = c.sameSite;
    try {
      await sessao.cookies.set(novo);
      n++;
    } catch {}
  }
  await sessao.cookies.flushStore();
  return n;
}
