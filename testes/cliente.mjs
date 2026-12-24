// Teste de ponta a ponta: sobe uma página local, conecta no servidor MCP e
// confere upload direto, upload por janela interceptada, arrastar e soltar,
// select, digitação e download.
// Uso: node testes/cliente.mjs   (NAVEGADOR=<caminho do chrome> HEADLESS=1 opcionais)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsia-'));
fs.writeFileSync(path.join(tmp, 'a.txt'), 'oi\n');
fs.writeFileSync(path.join(tmp, 'grande.bin'), Buffer.alloc(300000, 7));
const html = fs.readFileSync(path.join(aqui, 'pagina.html'));
fs.writeFileSync(path.join(tmp, 'filtros.txt'), '/anuncio.js\n');

const srv = http.createServer((req, res) => {
  if (req.url === '/') return res.end(html);
  if (req.url === '/a.txt') return res.end('oi\n');
  if (req.url === '/recursos')
    return res.end(`<html><head><title>sem-js</title><link rel=stylesheet href="/estilo.css"><script>document.title='js-ok'</script><script src="/anuncio.js"></script></head>
<body><h1 id=t>Oi</h1><img id=im src="/img.png"><button id=pop onclick="window.open('/a.txt')">abrir</button></body></html>`);
  if (req.url === '/estilo.css') { res.setHeader('content-type', 'text/css'); return res.end('#t{color:rgb(255, 0, 0)}'); }
  if (req.url === '/anuncio.js') { res.setHeader('content-type', 'text/javascript'); return res.end('window.anuncio = 1'); }
  if (req.url === '/img.png') { res.setHeader('content-type', 'image/png'); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')); }
  if (req.url === '/login')
    return res.end('<title>login</title><form onsubmit="event.preventDefault();location.href=\'/a.txt\'"><input id=u name=email type=email autocomplete=username><input id=p type=password><button id=entrar>Entrar</button></form>');
  if (req.url === '/cookie') { res.setHeader('set-cookie', 'sessao=abc; Path=/'); return res.end('<title>cookie</title>ok'); }
  if (req.url === '/captcha-teste') return res.end('<button>Nao sou um robo</button>');
  if (req.url === '/com-captcha') return res.end('<h1>Login</h1><iframe id=cap src="/captcha-teste" style="width:300px;height:80px;position:absolute;left:10px;top:100px"></iframe>');
  if (req.url === '/dl') {
    res.setHeader('content-disposition', 'attachment; filename="baixado.bin"');
    return res.end(Buffer.alloc(1234, 1));
  }
  res.statusCode = 404;
  res.end();
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

// MODO_APP=1: testa o Browsia.exe (Electron) com --mcp; senão, o servidor com Chrome externo.
const modoApp = process.env.MODO_APP === '1';
const electron = modoApp ? (await import('electron')).default : null;
// EXE_TESTE=<Browsia empacotado>: testa o executável; COMO_NODE=1 usa ELECTRON_RUN_AS_NODE (modo do config).
const exe = process.env.EXE_TESTE;
const comoNode = process.env.COMO_NODE === '1';
let comando = modoApp ? electron : process.execPath;
let argumentos = modoApp ? ['--no-sandbox', path.join(aqui, '..'), '--mcp'] : [process.env.SERVIDOR || path.join(aqui, '..', 'server', 'index.js')];
const extra = {};
if (modoApp && exe) {
  comando = exe;
  argumentos = comoNode ? [path.join(path.dirname(exe), 'resources', 'app.asar', 'server', 'index.js')] : ['--no-sandbox', '--mcp'];
  if (comoNode) Object.assign(extra, { ELECTRON_RUN_AS_NODE: '1', BROWSIA_APP: '1', BROWSIA_EXE_ARGS: '["--no-sandbox"]' });
}
const t = new StdioClientTransport({
  command: comando,
  args: argumentos,
  env: {
    ...extra,
    ...process.env,
    PERFIL: path.join(tmp, 'perfil'),
    DOWNLOADS: path.join(tmp, 'dl'),
    PORTA: process.env.PORTA || '9444',
    BROWSIA_PORTA: process.env.PORTA || '9444',
    BROWSIA_PERFIL: path.join(tmp, 'perfil-app'),
    BROWSIA_DOWNLOADS: path.join(tmp, 'dl'),
    BROWSIA_SEM_SANDBOX: '1',
    BROWSIA_VERIF_TESTE: 'captcha-teste',
    BROWSIA_FILTROS_TESTE: path.join(tmp, 'filtros.txt'),
  },
});
const c = new Client({ name: 'teste', version: '1' });
await c.connect(t);
let falhas = 0;
const call = async (name, args = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const txt = r.content.map((x) => (x.type === 'text' ? x.text : `[imagem ${x.data.length} b64]`)).join('\n');
  console.log(`\n### ${name}${r.isError ? ' [ERRO]' : ''}\n${txt.slice(0, 1200)}`);
  return { ...r, txt };
};
const confere = (cond, msg) => {
  console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`);
  if (!cond) falhas++;
};

await call('navegar', { url: base + '/' });
if (modoApp) {
  await call('abas', { acao: 'nova', url: base + '/a.txt' });
  const ab = await call('abas', { acao: 'listar' });
  confere(/1 \*/.test(ab.txt), 'aba nova vira a atual');
  await call('abas', { acao: 'trocar', indice: 0 });
}
const lp = await call('ler_pagina', { modo: 'elementos' });
confere(/\[e1\] ARQUIVO/.test(lp.txt) && /ARQUIVO \(oculto\)/.test(lp.txt), 'campos de arquivo listados, inclusive oculto');
await call('enviar_arquivo', { ref: 'e1', arquivos: [path.join(tmp, 'a.txt'), path.join(tmp, 'grande.bin')] });
await call('enviar_arquivo', { texto: 'Escolher arquivo', urls: [base + '/a.txt'] });
await call('soltar_arquivo', { texto: 'Arraste aqui', conteudos: [{ nome: 'x.txt', base64: Buffer.from('ola mundo').toString('base64') }] });
const varios = await call('enviar_arquivo', { arquivos: [path.join(tmp, 'a.txt')] });
confere(varios.isError, 'sem alvo e com 2 campos pede indice');
await call('selecionar', { seletor: '#s', opcoes: ['Dois'] });
await call('digitar', { seletor: '#nome', valor: 'Felipe' });
const r = await call('executar_js', {
  codigo: "return ['r1','r2','r3'].map(i=>document.getElementById(i).textContent).join('|') + '|' + s.value + '|' + nome.value",
});
confere(r.txt === 'a.txt:3,grande.bin:300000|a.txt:3|x.txt:9|Dois|Felipe', 'uploads, drop, select e digitação: ' + r.txt);
const pr = await call('print', {});
confere(pr.content[0].type === 'image', 'print devolve imagem');
await call('executar_js', { codigo: `location.href='${base}/dl'; return 1` });
await call('esperar', { segundos: 2 });
const dl = await call('downloads');
confere(/baixado\.bin/.test(dl.txt), 'download salvo na pasta');

// verificação anti-robô: aviso, elementos fora da lista, clique recusado, espera
const nv = await call('navegar', { url: base + '/com-captcha' });
confere(/VERIFICAÇÃO ANTI-ROBÔ/.test(nv.txt), 'verificação detectada ao navegar');
const lv = await call('ler_pagina', { modo: 'elementos' });
confere(/verificação anti-robô/.test(lv.txt) && !/Nao sou um robo/.test(lv.txt), 'elementos da verificação não listados');
const cx = await call('clicar_xy', { x: 150, y: 140 });
confere(cx.isError, 'clique sobre a verificação recusado');
await call('executar_js', { codigo: "setTimeout(() => document.getElementById('cap').remove(), 3000); return 1" });
const av = await call('aguardar_verificacao', { segundos: 20 });
confere(/resolvida/.test(av.txt), 'aguardar_verificacao volta quando some');
if (modoApp) {
  const { chromium } = await import('playwright-core');
  const js = (codigo) => call('executar_js', { codigo }).then((r) => r.txt);
  // AdBlock (lista de teste bloqueia /anuncio.js), JS, CSS, imagens, pop-ups
  await call('navegar', { url: base + '/recursos' });
  confere((await js('return String(window.anuncio)')) === 'undefined', 'AdBlock bloqueia o script da lista');
  confere((await js("return getComputedStyle(t).color + '|' + document.title + '|' + (im.naturalWidth > 0)")) === 'rgb(255, 0, 0)|js-ok|true', 'JS, CSS e imagens permitidos por padrão');
  await call('opcoes', { adblock: false });
  await call('esperar', { segundos: 1 });
  confere((await js('return String(window.anuncio)')) === '1', 'AdBlock desligado libera o script');
  await call('opcoes', { js: false, css: false, imagens: false });
  await call('esperar', { segundos: 1 });
  confere((await js("return getComputedStyle(t).color + '|' + document.title + '|' + (im.naturalWidth > 0)")) === 'rgb(0, 0, 0)|sem-js|false', 'JS, CSS e imagens bloqueados');
  await call('opcoes', { js: true, css: true, imagens: true, popups: false, adblock: true });
  await call('esperar', { segundos: 1 });
  await call('clicar', { seletor: '#pop' });
  const abasPop = await call('abas', { acao: 'listar' });
  confere(!/a\.txt/.test(abasPop.txt.split('\n').slice(2).join('\n')) && abasPop.txt.trim().split('\n').length === 3, 'pop-up bloqueado');
  await call('opcoes', { popups: true });
  // senha: oferecer salvar, salvar pela barra, preencher de novo
  await call('navegar', { url: base + '/login' });
  await call('digitar', { seletor: '#u', valor: 'felipe@exemplo.com' });
  await call('digitar', { seletor: '#p', valor: 'segredo123' });
  const lpSenha = await call('ler_pagina', { modo: 'elementos' });
  confere(!/segredo123/.test(lpSenha.txt) && /\[preenchido\]/.test(lpSenha.txt), 'ler_pagina não mostra a senha');
  await call('clicar', { seletor: '#entrar' });
  await call('esperar', { segundos: 1 });
  const b2 = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.PORTA || 9444}`);
  const ui = b2.contexts()[0].pages().find((p) => p.url().endsWith('/ui.html'));
  confere(await ui.evaluate(() => document.body.classList.contains('senha')), 'barra oferece salvar a senha');
  await ui.click('#senha-sim');
  await call('navegar', { url: base + '/login' });
  await call('esperar', { segundos: 1.5 });
  confere((await js("return u.value + '|' + p.value")) === 'felipe@exemplo.com|segredo123', 'senha salva é preenchida');
  // cookie de sessão sobrevive a fechar e abrir
  await call('navegar', { url: base + '/cookie' });
  await b2.close();
  await call('fechar_navegador');
  await new Promise((r) => setTimeout(r, 3000));
  await call('navegar', { url: base + '/a.txt' });
  confere(/sessao=abc/.test(await js('return document.cookie')), 'cookie de sessão mantido depois de reabrir');
}
await call('fechar_navegador');
await c.close();
srv.close();
console.log(`\n${falhas ? falhas + ' falha(s)' : 'Tudo certo'}`);
process.exit(falhas ? 1 : 0);
