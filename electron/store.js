const fs = require('fs');
const path = require('path');

const DEFAULT_DATA = {
  nodes: [],
  selectedNodeId: null,
  settings: {
    routeMode: 'smart', // 'smart' | 'global'
    tunMode: false, // true = WinTUN 虚拟网卡（接管 TCP/UDP/DNS 防 WebRTC 泄露）
    localPort: 17890,
    minimizeToTray: true,
    proxyActiveMarker: false,
    savedOriginalProxy: null
  }
};

class Store {
  constructor(baseDir) {
    this.baseDir = baseDir;
    fs.mkdirSync(baseDir, { recursive: true });
    this.filePath = path.join(baseDir, 'nodeswift-data.json');
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        return {
          nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
          selectedNodeId: parsed.selectedNodeId || null,
          settings: {
            ...DEFAULT_DATA.settings,
            ...(parsed.settings || {})
          }
        };
      }
    } catch (err) {
      console.error('Failed to read store, resetting to default:', err.message);
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }

  _save() {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  getAll() {
    return this.data;
  }

  getNodes() {
    return this.data.nodes;
  }

  getNode(id) {
    return this.data.nodes.find((n) => n.id === id) || null;
  }

  addNode(node) {
    const existingIdx = this.data.nodes.findIndex(
      (n) => n.host === node.host && Number(n.port) === Number(node.port)
    );
    if (existingIdx !== -1) {
      this.data.nodes[existingIdx] = { ...this.data.nodes[existingIdx], ...node };
    } else {
      this.data.nodes.unshift(node);
    }
    this.data.selectedNodeId = node.id;
    this._save();
    return node;
  }

  updateNode(id, patch) {
    const idx = this.data.nodes.findIndex((n) => n.id === id);
    if (idx === -1) return null;
    this.data.nodes[idx] = { ...this.data.nodes[idx], ...patch };
    this._save();
    return this.data.nodes[idx];
  }

  deleteNode(id) {
    this.data.nodes = this.data.nodes.filter((n) => n.id !== id);
    if (this.data.selectedNodeId === id) {
      this.data.selectedNodeId = this.data.nodes[0]?.id || null;
    }
    this._save();
    return this.data.nodes;
  }

  setSelectedNode(id) {
    this.data.selectedNodeId = id;
    this._save();
  }

  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this._save();
    return this.data.settings;
  }
}

module.exports = { Store };
