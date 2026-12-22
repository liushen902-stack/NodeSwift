const path = require('path');
const fs = require('fs');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  dialog,
  clipboard,
  shell,
  nativeImage
} = require('electron');
const QRCode = require('qrcode');
const { Store } = require('./store');
const { parseVpsText, buildVlessUri, parseVlessUri } = require('./parser');
const { deployVps, testSshConnection, uninstallRemoteNode, SAFE_SNI_LIST } = require('./deployer');
const { scanLocalSshKeys, generateAndSaveSshKey, readPrivateKeyFile } = require('./sshKeys');
const { getWebRtcGuardStatus, setWebRtcGuard } = require('./webrtcGuard');
const {
  ProxyManager,
  buildSingboxClientConfig,
  testTcpLatency,
  fetchExitIpViaProxy,
  detectConflictingTunAdapters,
  isWindowsAdmin
} = require('./proxyManager');
const { spawn } = require('child_process');

// 保证只运行一个实例
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let store = null;
let proxyManager = null;
let isQuitting = false;

let persistentAssetsDir = null;

function getBundledResourcePath(...segments) {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  return path.join(__dirname, '..', 'resources', ...segments);
}

/**
 * 便携版 .exe 被重复双击时，NSIS 便携外壳退出可能会清理 Temp 目录下的未锁定文件。
 * 启动时将 bin / rules / icons 持久化缓存到 userData\core\<version>，彻底避免内核丢失。
 */
function ensurePersistentAssets() {
  if (!app.isPackaged) {
    persistentAssetsDir = path.join(__dirname, '..', 'resources');
    return persistentAssetsDir;
  }
  const cacheRoot = path.join(app.getPath('userData'), 'core', app.getVersion());
  const groups = ['bin', 'rules', 'icons'];
  for (const group of groups) {
    const srcDir = getBundledResourcePath(group);
    const dstDir = path.join(cacheRoot, group);
    fs.mkdirSync(dstDir, { recursive: true });
    if (!fs.existsSync(srcDir)) continue;
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const srcFile = path.join(srcDir, entry.name);
      const dstFile = path.join(dstDir, entry.name);
      try {
        const srcStat = fs.statSync(srcFile);
        const needCopy = !fs.existsSync(dstFile) || fs.statSync(dstFile).size !== srcStat.size;
        if (needCopy) {
          fs.copyFileSync(srcFile, dstFile);
        }
      } catch {
        // 如果目标文件正在运行被占用，说明已存在有效副本，忽略
      }
    }
  }
  persistentAssetsDir = cacheRoot;
  return cacheRoot;
}

function getResourcePath(...segments) {
  if (persistentAssetsDir) {
    const cached = path.join(persistentAssetsDir, ...segments);
    if (fs.existsSync(cached)) return cached;
  }
  return getBundledResourcePath(...segments);
}

function getDataDir() {
  // 便携版优先将数据放在 userData 目录（避免在只读目录运行失败）
  return path.join(app.getPath('userData'), 'data');
}

function createWindow() {
  const iconPath = getResourcePath('icons', 'app.png');
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 920,
    minHeight: 620,
    title: 'NodeSwift 节点一键通',
    backgroundColor: '#F6F7F9',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.on('close', (e) => {
    const settings = store.getSettings();
    if (!isQuitting && settings.minimizeToTray && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function updateTrayMenu() {
  if (!tray || !proxyManager) return;
  const st = proxyManager.getState();
  const iconName = st.connected ? 'tray-connected.png' : 'tray-idle.png';
  const iconPath = getResourcePath('icons', iconName);
  if (fs.existsSync(iconPath)) {
    tray.setImage(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  }
  tray.setToolTip(
    st.connected
      ? `NodeSwift · 已连接 (${st.nodeName})`
      : 'NodeSwift 节点一键通 · 未连接'
  );

  const selectedNode =
    store.getNode(store.getAll().selectedNodeId) || store.getNodes()[0] || null;

  const menu = Menu.buildFromTemplate([
    {
      label: '打开主界面',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: st.connected ? `断开连接（${st.nodeName}）` : selectedNode ? `连接：${selectedNode.name}` : '暂无可用节点',
      enabled: st.connected || Boolean(selectedNode),
      click: async () => {
        if (st.connected) {
          await proxyManager.disconnect();
        } else if (selectedNode) {
          await proxyManager.connect(selectedNode, store.getSettings().routeMode).catch(() => {});
        }
      }
    },
    {
      label: '智能分流（国内直连）',
      type: 'radio',
      checked: st.routeMode === 'smart',
      click: async () => {
        store.updateSettings({ routeMode: 'smart' });
        if (st.connected && selectedNode) {
          await proxyManager.connect(selectedNode, 'smart').catch(() => {});
        } else {
          proxyManager.state.routeMode = 'smart';
          proxyManager._emit();
        }
      }
    },
    {
      label: '全局代理模式',
      type: 'radio',
      checked: st.routeMode === 'global',
      click: async () => {
        store.updateSettings({ routeMode: 'global' });
        if (st.connected && selectedNode) {
          await proxyManager.connect(selectedNode, 'global').catch(() => {});
        } else {
          proxyManager.state.routeMode = 'global';
          proxyManager._emit();
        }
      }
    },
    {
      label: 'TUN 防泄露模式（全系统防 WebRTC）',
      type: 'checkbox',
      checked: Boolean(st.tunMode),
      click: async () => {
        const nextTun = !st.tunMode;
        store.updateSettings({ tunMode: nextTun });
        if (st.connected && selectedNode) {
          await proxyManager.connect(selectedNode, st.routeMode, nextTun).catch(() => {});
        } else {
          proxyManager.state.tunMode = nextTun;
          proxyManager._emit();
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出并恢复网络',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const iconPath = getResourcePath('icons', 'tray-idle.png');
  const img = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  updateTrayMenu();
}

function registerIpc() {
  ipcMain.handle('app:init', async () => {
    const data = store.getAll();
    const nodes = data.nodes.map((n) => ({
      ...n,
      uri: n.uri || buildVlessUri(n)
    }));
    const [isAdmin, webrtcGuard] = await Promise.all([isWindowsAdmin(), getWebRtcGuardStatus()]);
    return {
      nodes,
      selectedNodeId: data.selectedNodeId || nodes[0]?.id || null,
      settings: data.settings,
      proxyState: proxyManager.getState(),
      sniOptions: SAFE_SNI_LIST,
      appVersion: app.getVersion(),
      isAdmin,
      webrtcGuard
    };
  });

  ipcMain.handle('nodes:select', (_e, id) => {
    store.setSelectedNode(id);
    updateTrayMenu();
    return { ok: true, selectedNodeId: id };
  });

  ipcMain.handle('nodes:rename', (_e, { id, name }) => {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('节点名称不能为空');
    const node = store.getNode(id);
    if (!node) throw new Error('节点不存在');
    const updated = store.updateNode(id, {
      name: clean,
      uri: buildVlessUri({ ...node, name: clean })
    });
    updateTrayMenu();
    return updated;
  });

  ipcMain.handle('nodes:delete', async (_e, id) => {
    if (proxyManager.getState().connected && proxyManager.getState().nodeId === id) {
      await proxyManager.disconnect();
    }
    const nodes = store.deleteNode(id);
    updateTrayMenu();
    return { nodes, selectedNodeId: store.getAll().selectedNodeId };
  });

  ipcMain.handle('nodes:importVless', (_e, uri) => {
    const parsed = parseVlessUri(uri);
    parsed.uri = String(uri).trim();
    const saved = store.addNode(parsed);
    updateTrayMenu();
    return { node: saved, nodes: store.getNodes(), selectedNodeId: saved.id };
  });

  ipcMain.handle('nodes:share', async (_e, id) => {
    const node = store.getNode(id);
    if (!node) throw new Error('未找到该节点');
    const uri = node.uri || buildVlessUri(node);
    const qrDataUrl = await QRCode.toDataURL(uri, {
      width: 280,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' }
    });
    const singboxJson = JSON.stringify(
      buildSingboxClientConfig(node, {
        localPort: store.getSettings().localPort || 17890,
        routeMode: 'global'
      }),
      null,
      2
    );
    return { node, uri, qrDataUrl, singboxJson };
  });

  ipcMain.handle('nodes:ping', async (_e, id) => {
    const node = store.getNode(id);
    if (!node) return { id, latency: -1 };
    const latency = await testTcpLatency(node.host, node.port);
    return { id, latency };
  });

  ipcMain.handle('nodes:pingAll', async () => {
    const nodes = store.getNodes();
    const results = await Promise.all(
      nodes.map(async (n) => ({
        id: n.id,
        latency: await testTcpLatency(n.host, n.port)
      }))
    );
    return results;
  });

  ipcMain.handle('deploy:parseText', (_e, text) => parseVpsText(text));

  ipcMain.handle('deploy:pickKeyFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择 SSH 私钥文件',
      properties: ['openFile'],
      filters: [
        { name: 'SSH 密钥', extensions: ['pem', 'key', 'ppk', 'id_rsa', 'id_ed25519', '*'] }
      ]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return readPrivateKeyFile(res.filePaths[0]);
  });

  ipcMain.handle('ssh:scanKeys', () => scanLocalSshKeys());
  ipcMain.handle('ssh:generateKey', () => generateAndSaveSshKey());
  ipcMain.handle('ssh:readKey', (_e, filePath) => readPrivateKeyFile(filePath));
  ipcMain.handle('proxy:checkConflicts', () => detectConflictingTunAdapters());

  ipcMain.handle('deploy:testSsh', async (_e, params) => {
    return testSshConnection(params);
  });

  ipcMain.handle('deploy:start', async (_e, params) => {
    const emit = (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('deploy:event', payload);
      }
    };
    const node = await deployVps(params, emit);
    store.addNode(node);
    updateTrayMenu();
    return {
      node,
      nodes: store.getNodes(),
      selectedNodeId: node.id
    };
  });

  ipcMain.handle('deploy:uninstall', async (_e, params) => {
    return uninstallRemoteNode(params);
  });

  ipcMain.handle('proxy:connect', async (_e, { nodeId, routeMode, tunMode }) => {
    const node = store.getNode(nodeId) || store.getNode(store.getAll().selectedNodeId);
    if (!node) throw new Error('请先部署或导入一个节点');
    store.setSelectedNode(node.id);
    const state = await proxyManager.connect(node, routeMode, tunMode);
    updateTrayMenu();
    return state;
  });

  ipcMain.handle('proxy:disconnect', async () => {
    const state = await proxyManager.disconnect();
    updateTrayMenu();
    return state;
  });

  ipcMain.handle('proxy:setMode', async (_e, routeMode) => {
    store.updateSettings({ routeMode });
    const st = proxyManager.getState();
    if (st.connected) {
      const node = store.getNode(st.nodeId);
      if (node) {
        const next = await proxyManager.connect(node, routeMode, st.tunMode);
        updateTrayMenu();
        return next;
      }
    }
    proxyManager.state.routeMode = routeMode;
    proxyManager._emit();
    updateTrayMenu();
    return proxyManager.getState();
  });

  ipcMain.handle('proxy:setTunMode', async (_e, tunMode) => {
    const enabled = Boolean(tunMode);
    if (enabled) {
      const admin = await isWindowsAdmin();
      if (!admin) {
        throw new Error('ADMIN_REQUIRED');
      }
    }
    store.updateSettings({ tunMode: enabled });
    const st = proxyManager.getState();
    if (st.connected) {
      const node = store.getNode(st.nodeId);
      if (node) {
        const next = await proxyManager.connect(node, st.routeMode, enabled);
        updateTrayMenu();
        return next;
      }
    }
    proxyManager.state.tunMode = enabled;
    proxyManager._emit();
    updateTrayMenu();
    return proxyManager.getState();
  });

  ipcMain.handle('webrtc:setGuard', async (_e, enable) => {
    return setWebRtcGuard(Boolean(enable));
  });

  ipcMain.handle('app:relaunchAdmin', async () => {
    const targetExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const escaped = targetExe.replace(/'/g, "''");
    if (proxyManager && (proxyManager.getState().connected || proxyManager.child)) {
      await proxyManager.disconnect().catch(() => {});
    }
    spawn(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Start-Process -FilePath '${escaped}' -Verb RunAs`],
      { detached: true, stdio: 'ignore', windowsHide: true }
    ).unref();
    isQuitting = true;
    app.quit();
    return { ok: true };
  });

  ipcMain.handle('proxy:resetSystem', async () => {
    const res = await proxyManager.resetSystemProxy();
    updateTrayMenu();
    return res;
  });

  ipcMain.handle('proxy:refreshExitIp', async () => {
    const st = proxyManager.getState();
    if (!st.connected) return { ok: false };
    const info = await fetchExitIpViaProxy(st.localPort);
    if (info.ok) {
      proxyManager.state.exitInfo = info;
      proxyManager._emit();
    }
    return info;
  });

  ipcMain.handle('util:copy', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.handle('util:openExternal', (_e, url) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { ok: true };
  });

  ipcMain.handle('settings:update', (_e, patch) => {
    return store.updateSettings(patch);
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  ensurePersistentAssets();
  const dataDir = getDataDir();
  store = new Store(dataDir);
  proxyManager = new ProxyManager({
    binPath: getResourcePath('bin', 'sing-box.exe'),
    rulesDir: getResourcePath('rules'),
    runtimeDir: path.join(dataDir, 'runtime'),
    store,
    onStatusChange: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('proxy:status', state);
      }
      updateTrayMenu();
    }
  });

  await proxyManager.cleanupStaleProxyOnStartup();
  registerIpc();
  createWindow();
  createTray();
});

app.on('before-quit', async (e) => {
  if (!isQuitting) {
    isQuitting = true;
  }
  if (proxyManager && (proxyManager.getState().connected || proxyManager.child)) {
    e.preventDefault();
    try {
      await proxyManager.disconnect();
    } catch {
      // ignore
    }
    app.exit(0);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
