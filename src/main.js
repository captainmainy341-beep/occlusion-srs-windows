const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const APP_DATA_DIR_NAME = 'OcclusionSRS';

function getBundledDataDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bundled-data');
  }
  return path.join(__dirname, '..', 'bundled-data');
}

function getUserLibraryDir() {
  return path.join(app.getPath('userData'), APP_DATA_DIR_NAME);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function ensureUserLibraryInitialized() {
  const userDir = getUserLibraryDir();
  const userLibPath = path.join(userDir, 'library.json');
  const bundledDir = getBundledDataDir();
  const bundledLibPath = path.join(bundledDir, 'library.json');

  fs.mkdirSync(userDir, { recursive: true });
  fs.mkdirSync(path.join(userDir, 'documents'), { recursive: true });

  if (!fs.existsSync(userLibPath)) {
    if (fs.existsSync(bundledLibPath)) {
      fs.copyFileSync(bundledLibPath, userLibPath);
      const bundledDocs = path.join(bundledDir, 'documents');
      if (fs.existsSync(bundledDocs)) {
        copyDirRecursive(bundledDocs, path.join(userDir, 'documents'));
      }
    } else {
      const empty = {
        version: 1,
        folders: [],
        decks: [],
        cards: [],
        pageModes: {},
        reviewStates: {},
        reviewLogs: [],
        settings: { desiredRetention: 0.9, theme: 'system' }
      };
      fs.writeFileSync(userLibPath, JSON.stringify(empty, null, 2), 'utf8');
    }
  }
  return userDir;
}

function readLibrary() {
  const userDir = ensureUserLibraryInitialized();
  const raw = fs.readFileSync(path.join(userDir, 'library.json'), 'utf8');
  return JSON.parse(raw);
}

function writeLibrary(data) {
  const userDir = ensureUserLibraryInitialized();
  const target = path.join(userDir, 'library.json');
  const tmp = path.join(userDir, 'library.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, target);
  return { ok: true };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    title: 'Occlusion SRS',
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  ensureUserLibraryInitialized();

  ipcMain.handle('library:load', () => readLibrary());

  ipcMain.handle('library:save', (_event, data) => writeLibrary(data));

  ipcMain.handle('library:getPdfBytes', (_event, pdfRelativePath) => {
    const userDir = ensureUserLibraryInitialized();
    const normalized = path.normalize(pdfRelativePath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(userDir, normalized);
    if (!fs.existsSync(fullPath)) {
      const fallback = path.join(getBundledDataDir(), normalized);
      if (fs.existsSync(fallback)) {
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.copyFileSync(fallback, fullPath);
      } else {
        throw new Error(`PDF not found: ${normalized}`);
      }
    }
    const buf = fs.readFileSync(fullPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  ipcMain.handle('library:importPdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: 'Import PDF Deck',
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      properties: ['openFile']
    });
    if (result.canceled || !result.filePaths.length) return null;

    const srcPath = result.filePaths[0];
    const deckId = crypto.randomUUID().toUpperCase();
    const userDir = ensureUserLibraryInitialized();
    const relPath = `documents/${deckId}/document.pdf`;
    const destPath = path.join(userDir, relPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);

    const filename = path.basename(srcPath);
    const title = filename.replace(/\.pdf$/i, '');
    const buf = fs.readFileSync(destPath);
    return {
      deckId,
      title,
      sourceFilename: filename,
      pdfRelativePath: relPath,
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    };
  });

  ipcMain.handle('library:exportBackup', async (event, data) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(win, {
      title: 'Export Progress & Cards Backup',
      defaultPath: `occlusion-srs-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON Backup', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, JSON.stringify(data, null, 2), 'utf8');
    return { canceled: false, filePath: result.filePath };
  });

  ipcMain.handle('library:importBackup', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: 'Restore Backup JSON',
      filters: [{ name: 'JSON Backup', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (result.canceled || !result.filePaths.length) return null;
    const raw = fs.readFileSync(result.filePaths[0], 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
      throw new Error('Invalid Occlusion SRS backup file.');
    }
    writeLibrary(parsed);
    return parsed;
  });

  ipcMain.handle('app:getPaths', () => ({
    userData: getUserLibraryDir(),
    pdfjsPath: path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build', 'pdf.min.mjs'),
    pdfWorkerPath: path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs')
  }));

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
