const $ = (id) => document.getElementById(id);
const b = window.browsia;
let ultimaUrl = '';

function desenhar(lista) {
  const cont = $('abas');
  cont.querySelectorAll('.aba').forEach((el) => el.remove());
  for (const a of lista) {
    const el = document.createElement('div');
    el.className = 'aba' + (a.ativa ? ' ativa' : '') + (a.carregando ? ' carregando' : '');
    el.title = a.titulo || a.url;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = a.titulo || a.url || 'Nova aba';
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.addEventListener('click', (e) => { e.stopPropagation(); b.fechar(a.id); });
    el.append(t, x);
    el.addEventListener('mousedown', (e) => { if (e.button === 1) b.fechar(a.id); else b.trocar(a.id); });
    cont.insertBefore(el, $('mais'));
    if (a.ativa) {
      $('voltar').disabled = !a.podeVoltar;
      $('avancar').disabled = !a.podeAvancar;
      $('recarregar').textContent = a.carregando ? '✕' : '⟳';
      if (document.activeElement !== $('endereco') || a.url !== ultimaUrl) $('endereco').value = a.url;
      ultimaUrl = a.url;
    }
  }
}

function aviso(txt) {
  const el = $('aviso');
  el.textContent = txt;
  el.style.display = 'block';
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => (el.style.display = 'none'), 3000);
}

$('mais').addEventListener('click', () => b.nova());
$('voltar').addEventListener('click', () => b.voltar());
$('avancar').addEventListener('click', () => b.avancar());
$('recarregar').addEventListener('click', () => b.recarregar());
$('downloads').addEventListener('click', () => b.abrirPastaDownloads());
$('claude').addEventListener('click', () => b.instalarClaude());
$('endereco').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { b.navegar(e.target.value); e.target.blur(); }
  if (e.key === 'Escape') { e.target.value = ultimaUrl; e.target.blur(); }
});
$('endereco').addEventListener('focus', (e) => setTimeout(() => e.target.select(), 0));
b.aoMudarAbas(desenhar);
b.aoFocarEndereco(() => $('endereco').focus());
b.aoDownload((d) => aviso(d.estado === 'completed' ? `Baixado: ${d.nome}` : `Download ${d.estado}: ${d.nome}`));
b.estado().then(desenhar);
b.aoVerificacao((d) => {
  document.body.classList.toggle('verif', d.ativo);
  if (d.ativo && d.texto) $('verif').textContent = `⚠ Verificação anti-robô (${d.texto}): resolva com o mouse. O Claude está esperando.`;
});

// ---- opções (AdBlock, JS, CSS, imagens, pop-ups)
const NOMES = { adblock: 'Bloqueador de anúncios', js: 'JavaScript', css: 'CSS', imagens: 'Imagens', popups: 'Pop-ups' };
function desenharOpcoes(o) {
  document.querySelectorAll('button.op').forEach((bt) => {
    const k = bt.dataset.op;
    bt.classList.toggle('ligado', !!o[k]);
    const estado = k === 'adblock' ? (o[k] ? 'ligado' : 'desligado') : o[k] ? 'permitido' : 'bloqueado';
    bt.title = `${NOMES[k]}: ${estado} (clique para trocar)`;
  });
  if (o.erroAdblock) aviso('Bloqueador sem listas: ' + o.erroAdblock.slice(0, 60));
}
document.querySelectorAll('button.op').forEach((bt) =>
  bt.addEventListener('click', async () => {
    const atual = bt.classList.contains('ligado');
    desenharOpcoes(await b.opcao(bt.dataset.op, !atual));
  }),
);
b.aoOpcoes(desenharOpcoes);
b.opcoes().then(desenharOpcoes);
b.aoAviso(aviso);

// ---- salvar senha
b.aoPedirSalvarSenha((d) => {
  $('senha-txt').textContent = `Salvar a senha${d.usuario ? ' de ' + d.usuario : ''} em ${d.origem.replace(/^https?:\/\//, '')}?`;
  document.body.classList.add('senha');
});
const fecharSenha = (sim) => {
  b.salvarSenha(sim);
  document.body.classList.remove('senha');
};
$('senha-sim').addEventListener('click', () => fecharSenha(true));
$('senha-nao').addEventListener('click', () => fecharSenha(false));

// ---- atualização
b.aoAtualizacao((v) => {
  document.body.classList.add('atualizar');
  $('atualizar').title = `Browsia ${v} baixado. Clique para instalar agora, ou ele instala quando você fechar.`;
  aviso(`Browsia ${v} baixado: instala ao fechar`);
});
$('atualizar').addEventListener('click', () => b.instalarAgora());
b.versao().then((v) => ($('marca').title = `Browsia ${v}`));
