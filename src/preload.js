const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');

const pdfjsUrl = pathToFileURL(
  path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build', 'pdf.min.mjs')
).href;
const pdfWorkerUrl = pathToFileURL(
  path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs')
).href;

contextBridge.exposeInMainWorld('occlusionAPI', {
  pdfjsUrl,
  pdfWorkerUrl,
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (data) => ipcRenderer.invoke('library:save', data),
  getPdfBytes: (pdfRelativePath) => ipcRenderer.invoke('library:getPdfBytes', pdfRelativePath),
  importPdf: () => ipcRenderer.invoke('library:importPdf'),
  exportBackup: (data) => ipcRenderer.invoke('library:exportBackup', data),
  importBackup: () => ipcRenderer.invoke('library:importBackup'),
  getPaths: () => ipcRenderer.invoke('app:getPaths')
});
