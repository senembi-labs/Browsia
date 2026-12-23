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

const srv = http.createServer((req, res) => {
  if (req.url === '/') return res.end(html);
  if (req.url === '/a.txt') return res.end('oi\n');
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
await call('fechar_navegador');
await c.close();
srv.close();
console.log(`\n${falhas ? falhas + ' falha(s)' : 'Tudo certo'}`);
process.exit(falhas ? 1 : 0);
