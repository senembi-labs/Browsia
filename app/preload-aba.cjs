// Roda em cada página das abas (sandbox). Oferece salvar a senha depois de um login
// e preenche usuário/senha salvos para a mesma origem (exatamente o mesmo site).
const { ipcRenderer } = require('electron');

const CHAVE_USUARIO = '__browsia_usuario';
let pendente = null;

const visivel = (el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
};
const ehCampoUsuario = (el) =>
  el instanceof HTMLInputElement &&
  ['text', 'email', 'tel', ''].includes((el.getAttribute('type') || '').toLowerCase()) &&
  /user|email|login|ident|conta|usuario|cpf/i.test(`${el.name} ${el.id} ${el.autocomplete} ${el.getAttribute('aria-label') || ''}`);

function usuarioPerto(senha) {
  const form = senha.form || document;
  const cands = [...form.querySelectorAll('input')].filter((i) => ehCampoUsuario(i) && i.value);
  if (cands.length) return cands[cands.length - 1].value;
  try {
    return sessionStorage.getItem(CHAVE_USUARIO) || '';
  } catch {
    return '';
  }
}

document.addEventListener(
  'input',
  (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.type === 'password' && t.value) pendente = { senha: t.value, usuario: usuarioPerto(t) };
    else if (ehCampoUsuario(t) && t.value) {
      try {
        sessionStorage.setItem(CHAVE_USUARIO, t.value);
      } catch {}
    }
  },
  true,
);

function enviar() {
  if (!pendente?.senha) return;
  ipcRenderer.send('senha-candidata', { origem: location.origin, usuario: pendente.usuario, senha: pendente.senha });
  pendente = null;
}
document.addEventListener('submit', () => setTimeout(enviar, 0), true);
document.addEventListener('keydown', (e) => e.key === 'Enter' && pendente && setTimeout(enviar, 0), true);
document.addEventListener('click', (e) => pendente && e.target.closest?.('button,[role=button],input[type=submit]') && setTimeout(enviar, 0), true);
window.addEventListener('pagehide', enviar);

// ---- preenchimento
const definir = (el, v) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
let credencial;
async function preencher() {
  if (credencial === undefined) credencial = await ipcRenderer.invoke('senha-para', location.origin).catch(() => null);
  if (!credencial) return;
  for (const s of document.querySelectorAll('input[type=password]')) {
    if (!visivel(s) || s.value || s.dataset.browsiaPreenchido) continue;
    s.dataset.browsiaPreenchido = '1';
    definir(s, credencial.senha);
    const form = s.form || document;
    const u = [...form.querySelectorAll('input')].filter((i) => ehCampoUsuario(i) && visivel(i) && !i.value).pop();
    if (u) definir(u, credencial.usuario);
  }
  for (const u of document.querySelectorAll('input')) {
    if (ehCampoUsuario(u) && visivel(u) && !u.value && !u.dataset.browsiaPreenchido && /email|user|ident/i.test(u.autocomplete + u.type + u.name)) {
      u.dataset.browsiaPreenchido = '1';
      definir(u, credencial.usuario);
    }
  }
}
let agendado = false;
const agendar = () => {
  if (agendado) return;
  agendado = true;
  setTimeout(() => {
    agendado = false;
    preencher();
  }, 400);
};
window.addEventListener('DOMContentLoaded', () => {
  agendar();
  new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true });
});
