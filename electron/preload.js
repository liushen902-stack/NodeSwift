const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nodeSwift', {
  // 应用初始状态与节点管理
  getInitState: () => ipcRenderer.invoke('app:init'),
  selectNode: (id) => ipcRenderer.invoke('nodes:select', id),
  renameNode: (id, name) => ipcRenderer.invoke('nodes:rename', { id, name }),
  deleteNode: (id) => ipcRenderer.invoke('nodes:delete', id),
  importVless: (uri) => ipcRenderer.invoke('nodes:importVless', uri),
  getNodeShare: (id) => ipcRenderer.invoke('nodes:share', id),
  pingNode: (id) => ipcRenderer.invoke('nodes:ping', id),
  pingAllNodes: () => ipcRenderer.invoke('nodes:pingAll'),

  // 智能解析 & SSH 部署 & 私钥管理
  parseVpsText: (text) => ipcRenderer.invoke('deploy:parseText', text),
  pickKeyFile: () => ipcRenderer.invoke('deploy:pickKeyFile'),
  scanSshKeys: () => ipcRenderer.invoke('ssh:scanKeys'),
  generateSshKey: () => ipcRenderer.invoke('ssh:generateKey'),
  readSshKey: (filePath) => ipcRenderer.invoke('ssh:readKey', filePath),
  testSsh: (params) => ipcRenderer.invoke('deploy:testSsh', params),
  startDeploy: (params) => ipcRenderer.invoke('deploy:start', params),
  uninstallRemote: (params) => ipcRenderer.invoke('deploy:uninstall', params),

  // 本地一键连接控制
  connect: (nodeId, routeMode, tunMode) => ipcRenderer.invoke('proxy:connect', { nodeId, routeMode, tunMode }),
  disconnect: () => ipcRenderer.invoke('proxy:disconnect'),
  switchRouteMode: (routeMode) => ipcRenderer.invoke('proxy:setMode', routeMode),
  setTunMode: (tunMode) => ipcRenderer.invoke('proxy:setTunMode', tunMode),
  setWebRtcGuard: (enable) => ipcRenderer.invoke('webrtc:setGuard', enable),
  relaunchAsAdmin: () => ipcRenderer.invoke('app:relaunchAdmin'),
  resetSystemProxy: () => ipcRenderer.invoke('proxy:resetSystem'),
  refreshExitIp: () => ipcRenderer.invoke('proxy:refreshExitIp'),
  checkTunConflicts: () => ipcRenderer.invoke('proxy:checkConflicts'),

  // 工具方法
  copyText: (text) => ipcRenderer.invoke('util:copy', text),
  openExternal: (url) => ipcRenderer.invoke('util:openExternal', url),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),

  // 实时事件监听
  onDeployEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('deploy:event', listener);
    return () => ipcRenderer.removeListener('deploy:event', listener);
  },
  onProxyStatus: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('proxy:status', listener);
    return () => ipcRenderer.removeListener('proxy:status', listener);
  }
});
