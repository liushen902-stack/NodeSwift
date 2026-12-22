const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, execFile } = require('child_process');

const PROXY_BYPASS =
  'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>';

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

function execQuiet(file, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(stdout.trim());
    });
  });
}

async function readRegValue(name) {
  try {
    const out = await execQuiet('reg.exe', ['query', REG_KEY, '/v', name]);
    const match = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.+)$`, 'mi'));
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

async function readWindowsProxy() {
  if (process.platform !== 'win32') return null;
  try {
    const [enableRaw, server, override] = await Promise.all([
      readRegValue('ProxyEnable'),
      readRegValue('ProxyServer'),
      readRegValue('ProxyOverride')
    ]);
    const enableNum = enableRaw.startsWith('0x') ? parseInt(enableRaw, 16) : Number(enableRaw) || 0;
    return {
      ProxyEnable: enableNum ? 1 : 0,
      ProxyServer: server || '',
      ProxyOverride: override || ''
    };
  } catch {
    return { ProxyEnable: 0, ProxyServer: '', ProxyOverride: '' };
  }
}

async function notifyWinInetBestEffort() {
  // 在标准 Windows 环境下即时通知 WinINet 刷新；若处于受限 PowerShell 模式则静默跳过，浏览器会自动监听注册表变化
  const ps =
    "try { Add-Type -Namespace WinInet -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(System.IntPtr hInternet, int dwOption, System.IntPtr lpBuffer, int dwBufferLength);'; [WinInet.Native]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [WinInet.Native]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null } catch {}";
  await execQuiet(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps],
    4000
  ).catch(() => {});
}

async function applyWindowsProxy({ enable, server = '', override = PROXY_BYPASS }) {
  if (process.platform !== 'win32') return;
  const enableVal = enable ? '1' : '0';
  await execQuiet('reg.exe', ['add', REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', enableVal, '/f']);
  if (enable) {
    await execQuiet('reg.exe', ['add', REG_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', String(server), '/f']);
    await execQuiet('reg.exe', ['add', REG_KEY, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', String(override), '/f']);
  }
  await notifyWinInetBestEffort();
}

async function restoreWindowsProxy(saved) {
  if (process.platform !== 'win32') return;
  const srv = String(saved?.ProxyServer || '');
  const isOwnLoopback = /^127\.0\.0\.1:(10808|1789\d|179\d\d)$/.test(srv);
  const enable = saved && Number(saved.ProxyEnable) === 1 && srv && !isOwnLoopback;
  if (enable) {
    await applyWindowsProxy({
      enable: true,
      server: saved.ProxyServer,
      override: saved.ProxyOverride || PROXY_BYPASS
    });
  } else {
    await applyWindowsProxy({ enable: false });
  }
}

function buildSingboxClientConfig(
  node,
  { localPort = 17890, routeMode = 'smart', tunMode = false, rulesDir = '' } = {}
) {
  const outbound = {
    type: 'vless',
    tag: 'proxy',
    server: node.host,
    server_port: Number(node.port),
    uuid: node.uuid,
    packet_encoding: 'xudp'
  };

  if (node.flow) {
    outbound.flow = node.flow;
  }

  if (node.security === 'reality' || (!node.security && node.publicKey)) {
    outbound.tls = {
      enabled: true,
      server_name: node.sni || 'www.microsoft.com',
      utls: {
        enabled: true,
        fingerprint: node.fingerprint || 'chrome'
      },
      reality: {
        enabled: true,
        public_key: node.publicKey,
        short_id: node.shortId || ''
      }
    };
  } else if (node.security === 'tls') {
    outbound.tls = {
      enabled: true,
      server_name: node.sni || node.host,
      utls: {
        enabled: true,
        fingerprint: node.fingerprint || 'chrome'
      }
    };
  }

  if (node.network === 'ws') {
    outbound.transport = {
      type: 'ws',
      path: node.path || '/',
      headers: node.sni ? { Host: node.sni } : undefined
    };
  }

  const rules = [{ action: 'sniff' }];
  if (tunMode) {
    rules.push({ protocol: 'dns', action: 'hijack-dns' });
  }
  rules.push({ ip_is_private: true, outbound: 'direct' });

  const ruleSets = [];
  let hasGeositeCn = false;

  if (routeMode === 'smart' && rulesDir) {
    const geositePath = path.join(rulesDir, 'geosite-cn.srs');
    const geoipPath = path.join(rulesDir, 'geoip-cn.srs');
    const activeTags = [];
    if (fs.existsSync(geositePath)) {
      ruleSets.push({
        type: 'local',
        tag: 'geosite-cn',
        format: 'binary',
        path: geositePath
      });
      activeTags.push('geosite-cn');
      hasGeositeCn = true;
    }
    if (fs.existsSync(geoipPath)) {
      ruleSets.push({
        type: 'local',
        tag: 'geoip-cn',
        format: 'binary',
        path: geoipPath
      });
      activeTags.push('geoip-cn');
    }
    if (activeTags.length > 0) {
      rules.push({
        rule_set: activeTags,
        outbound: 'direct'
      });
    }
  }

  const inbounds = [
    {
      type: 'mixed',
      tag: 'mixed-in',
      listen: '127.0.0.1',
      listen_port: Number(localPort)
    }
  ];

  if (tunMode) {
    inbounds.push({
      type: 'tun',
      tag: 'tun-in',
      interface_name: 'nodeswift_tun',
      address: ['172.19.0.1/30'],
      auto_route: true,
      strict_route: true,
      stack: 'gvisor'
    });
  }

  let dns;
  let defaultDomainResolver = 'local-dns';
  if (tunMode) {
    defaultDomainResolver = 'direct-dns';
    dns = {
      servers: [
        {
          tag: 'proxy-dns',
          type: 'https',
          server: '1.1.1.1',
          detour: 'proxy'
        },
        {
          tag: 'direct-dns',
          type: 'udp',
          server: '223.5.5.5'
        }
      ],
      rules:
        routeMode === 'smart' && hasGeositeCn
          ? [{ rule_set: ['geosite-cn'], server: 'direct-dns' }]
          : [],
      final: 'proxy-dns',
      strategy: 'prefer_ipv4'
    };
  } else {
    dns = {
      servers: [
        {
          tag: 'local-dns',
          type: 'local'
        }
      ]
    };
  }

  const route = {
    default_domain_resolver: defaultDomainResolver,
    rules,
    final: 'proxy'
  };
  if (tunMode) {
    route.auto_detect_interface = true;
  }
  if (ruleSets.length > 0) {
    route.rule_set = ruleSets;
  }

  return {
    log: {
      level: 'warn',
      timestamp: true
    },
    dns,
    inbounds,
    outbounds: [
      outbound,
      {
        type: 'direct',
        tag: 'direct'
      }
    ],
    route
  };
}

function testTcpLatency(host, port, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port: Number(port) });
    let done = false;
    const finish = (ms) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ms);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(Math.max(1, Date.now() - start)));
    socket.on('timeout', () => finish(-1));
    socket.on('error', () => finish(-1));
  });
}

function waitForPortOpen(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`本地代理端口 ${port} 启动超时`));
        } else {
          setTimeout(attempt, 150);
        }
      });
    };
    attempt();
  });
}

function detectConflictingTunAdapters() {
  const ifaces = os.networkInterfaces();
  const hits = [];
  for (const name of Object.keys(ifaces)) {
    if (/^nodeswift_tun$/i.test(name)) continue;
    if (/singbox_tun|sing-tun|clash|mihomo|meta|wintun|v2ray|hiddify|nekobox/i.test(name)) {
      hits.push(name);
    }
  }
  return hits;
}

function isWindowsAdmin() {
  if (process.platform !== 'win32') return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile('net.exe', ['session'], { timeout: 3000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(Number(port), '127.0.0.1');
  });
}

async function findAvailablePort(preferredPort = 17890) {
  let candidate = Number(preferredPort) || 17890;
  // 避开 v2rayN 默认的 10808（若被占用自动切到 17890+）
  if (await isPortFree(candidate)) {
    return candidate;
  }
  candidate = candidate === 17890 ? 17891 : 17890;
  for (let i = 0; i < 40; i++) {
    if (await isPortFree(candidate + i)) {
      return candidate + i;
    }
  }
  throw new Error('未找到可用的本地代理端口，请检查是否开启了过多代理软件');
}

function fetchExitIpViaProxy(localPort = 17890, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: Number(localPort),
        method: 'GET',
        path: 'http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,query',
        headers: {
          Host: 'ip-api.com',
          'User-Agent': 'NodeSwift/1.0'
        },
        timeout: timeoutMs
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString('utf8');
        });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            if (json && json.status === 'success') {
              const parts = [json.country, json.city || json.regionName].filter(Boolean);
              return resolve({
                ok: true,
                ip: json.query,
                location: parts.join(' · '),
                isp: json.isp || ''
              });
            }
          } catch {
            // ignore
          }
          resolve({ ok: false });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.on('error', () => resolve({ ok: false }));
    req.end();
  });
}

class ProxyManager {
  constructor({ binPath, rulesDir, runtimeDir, store, onStatusChange }) {
    this.binPath = binPath;
    this.rulesDir = rulesDir;
    this.runtimeDir = runtimeDir;
    this.store = store;
    this.onStatusChange = onStatusChange || (() => {});
    this.child = null;
    this.state = {
      connected: false,
      connecting: false,
      nodeId: null,
      nodeName: '',
      routeMode: store.getSettings().routeMode || 'smart',
      tunMode: Boolean(store.getSettings().tunMode),
      localPort: store.getSettings().localPort || 17890,
      connectedAt: null,
      exitInfo: null,
      conflictAdapters: detectConflictingTunAdapters(),
      lastError: ''
    };
    fs.mkdirSync(this.runtimeDir, { recursive: true });
  }

  getState() {
    return {
      ...this.state,
      conflictAdapters: detectConflictingTunAdapters()
    };
  }

  _emit() {
    this.onStatusChange(this.getState());
  }

  async cleanupStaleProxyOnStartup() {
    const settings = this.store.getSettings();
    if (settings.proxyActiveMarker) {
      await restoreWindowsProxy(settings.savedOriginalProxy);
      this.store.updateSettings({ proxyActiveMarker: false });
    }
  }

  async connect(node, routeMode, tunModeOverride) {
    if (!fs.existsSync(this.binPath)) {
      throw new Error(`未找到内置内核文件：${this.binPath}`);
    }
    if (!node) {
      throw new Error('请先选择一个节点');
    }

    const settings = this.store.getSettings();
    const mode = routeMode || settings.routeMode || 'smart';
    const useTun = typeof tunModeOverride === 'boolean' ? tunModeOverride : Boolean(settings.tunMode);

    if (useTun) {
      const admin = await isWindowsAdmin();
      if (!admin) {
        const err = new Error('开启「TUN 防泄露模式」需要管理员权限，请点击「以管理员身份重启」后再开启。');
        err.code = 'ADMIN_REQUIRED';
        throw err;
      }
      const wintunPath = path.join(path.dirname(this.binPath), 'wintun.dll');
      if (!fs.existsSync(wintunPath)) {
        throw new Error(`未找到虚拟网卡驱动：${wintunPath}`);
      }
    }

    if (this.child) {
      await this.disconnect();
    }

    const preferredPort = Number(settings.localPort) || 17890;
    const localPort = await findAvailablePort(preferredPort);
    const conflictAdapters = detectConflictingTunAdapters();

    this.state = {
      ...this.state,
      connecting: true,
      connected: false,
      nodeId: node.id,
      nodeName: node.name,
      routeMode: mode,
      tunMode: useTun,
      localPort,
      exitInfo: null,
      conflictAdapters,
      lastError: ''
    };
    this._emit();

    const cfg = buildSingboxClientConfig(node, {
      localPort,
      routeMode: mode,
      tunMode: useTun,
      rulesDir: this.rulesDir
    });
    const configPath = path.join(this.runtimeDir, 'client-config.json');
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');

    try {
      const originalProxy = await readWindowsProxy();
      this.store.updateSettings({
        routeMode: mode,
        tunMode: useTun,
        savedOriginalProxy: originalProxy
      });

      const proc = spawn(this.binPath, ['run', '-c', configPath], {
        windowsHide: true,
        cwd: path.dirname(this.binPath),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.child = proc;

      let stderrTail = '';
      proc.stderr.on('data', (d) => {
        stderrTail = (stderrTail + d.toString('utf8')).slice(-800);
      });

      const exitEarly = new Promise((_, reject) => {
        proc.once('exit', (code) => {
          if (this.child === proc) {
            this.child = null;
          }
          if (this.state.connecting) {
            reject(new Error(stderrTail.trim() || `内核意外退出（代码 ${code}）`));
          } else if (this.state.connected) {
            this.state.connected = false;
            this.state.lastError = '核心进程已停止';
            restoreWindowsProxy(this.store.getSettings().savedOriginalProxy).catch(() => {});
            this.store.updateSettings({ proxyActiveMarker: false });
            this._emit();
          }
        });
      });

      await Promise.race([waitForPortOpen(localPort, 8000), exitEarly]);

      // TUN 模式下多给 400ms 确认 WinTUN 创建没有延迟报错
      if (useTun) {
        await new Promise((r) => setTimeout(r, 400));
      }

      if (proc.exitCode !== null || proc.killed) {
        throw new Error(stderrTail.trim() || '本地内核未能正常启动');
      }

      if (useTun) {
        // TUN 模式接管全系统 TCP+UDP+DNS，关闭系统代理避免双重代理
        await applyWindowsProxy({ enable: false });
        this.store.updateSettings({ proxyActiveMarker: true });
      } else {
        await applyWindowsProxy({
          enable: true,
          server: `127.0.0.1:${localPort}`,
          override: PROXY_BYPASS
        });
        this.store.updateSettings({ proxyActiveMarker: true });
      }

      this.state = {
        ...this.state,
        connecting: false,
        connected: true,
        connectedAt: Date.now(),
        lastError: ''
      };
      this._emit();

      // 异步探测出口 IP（首次失败时 1.5 秒后自动重试一次）
      const probeExit = async () => {
        let info = await fetchExitIpViaProxy(localPort, 10000);
        if (!info.ok && this.state.connected && this.state.nodeId === node.id) {
          await new Promise((r) => setTimeout(r, 1500));
          info = await fetchExitIpViaProxy(localPort, 10000);
        }
        if (this.state.connected && this.state.nodeId === node.id && info.ok) {
          this.state.exitInfo = info;
          this._emit();
        }
      };
      probeExit();

      return this.getState();
    } catch (err) {
      await this.disconnect();
      this.state.lastError = err.message;
      this._emit();
      throw err;
    }
  }

  async disconnect() {
    const proc = this.child;
    this.child = null;
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    try {
      await restoreWindowsProxy(this.store.getSettings().savedOriginalProxy);
    } catch {
      await applyWindowsProxy({ enable: false }).catch(() => {});
    }
    this.store.updateSettings({ proxyActiveMarker: false });

    this.state = {
      ...this.state,
      connecting: false,
      connected: false,
      connectedAt: null,
      exitInfo: null
    };
    this._emit();
    return this.getState();
  }

  async resetSystemProxy() {
    if (this.child) {
      await this.disconnect();
    } else {
      await applyWindowsProxy({ enable: false });
      this.store.updateSettings({ proxyActiveMarker: false });
    }
    return { ok: true };
  }
}

module.exports = {
  ProxyManager,
  buildSingboxClientConfig,
  testTcpLatency,
  fetchExitIpViaProxy,
  detectConflictingTunAdapters,
  findAvailablePort,
  isWindowsAdmin
};
