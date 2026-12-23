// Ponte entre a barra (ui.html) e o processo principal. Também é usada pelo
// servidor MCP, que chama window.browsia.* na página da barra.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('browsia', {
  nova: (url) => ipcRenderer.invoke('nova', url),
  fechar: (id) => ipcRenderer.invoke('fechar', id),
  trocar: (id) => ipcRenderer.invoke('trocar', id),
  estado: () => ipcRenderer.invoke('estado'),
  navegar: (url) => ipcRenderer.invoke('navegar', url),
  voltar: () => ipcRenderer.invoke('voltar'),
  avancar: () => ipcRenderer.invoke('avancar'),
  recarregar: () => ipcRenderer.invoke('recarregar'),
  downloads: () => ipcRenderer.invoke('downloads'),
  pastaDownloads: () => ipcRenderer.invoke('pasta-downloads'),
  sair: () => ipcRenderer.invoke('sair'),
  verificacao: (ativo, texto) => ipcRenderer.invoke('verificacao', ativo, texto),
  aoVerificacao: (fn) => ipcRenderer.on('verificacao', (_e, d) => fn(d)),
  abrirPastaDownloads: () => ipcRenderer.invoke('abrir-pasta-downloads'),
  instalarClaude: () => ipcRenderer.invoke('instalar-claude'),
  aoMudarAbas: (fn) => ipcRenderer.on('abas', (_e, l) => fn(l)),
  aoFocarEndereco: (fn) => ipcRenderer.on('focar-endereco', () => fn()),
  aoDownload: (fn) => ipcRenderer.on('download', (_e, d) => fn(d)),
});
