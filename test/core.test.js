const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { parseVpsText, buildVlessUri, parseVlessUri } = require('../electron/parser');
const { buildSingboxClientConfig, findAvailablePort } = require('../electron/proxyManager');
const { buildRemoteDeployScript } = require('../electron/deployer');
const { buildOpenSshEd25519Keypair, isLikelyPrivateKeyContent, isEncryptedKeyContent } = require('../electron/sshKeys');
const { Store } = require('../electron/store');
const ssh2 = require('ssh2');

const ROOT = path.resolve(__dirname, '..');
const SINGBOX_EXE = path.join(ROOT, 'resources', 'bin', 'sing-box.exe');
const RULES_DIR = path.join(ROOT, 'resources', 'rules');

test('parseVpsText parses LisaHost multi-line Chinese format', () => {
  const sample = `
    节点名称：丽萨美国洛杉矶双ISP
    IP地址：45.134.88.12
    SSH端口：22
    用户名：root
    root密码：LiSa#2026!pass
  `;
  const parsed = parseVpsText(sample);
  assert.equal(parsed.host, '45.134.88.12');
  assert.equal(parsed.port, 22);
  assert.equal(parsed.username, 'root');
  assert.equal(parsed.password, 'LiSa#2026!pass');
});

test('parseVpsText parses custom port and ssh command style', () => {
  const sample = 'ssh ubuntu@198.51.100.42 -p 28941\nPassword: MySecret!99';
  const parsed = parseVpsText(sample);
  assert.equal(parsed.host, '198.51.100.42');
  assert.equal(parsed.port, 28941);
  assert.equal(parsed.username, 'ubuntu');
  assert.equal(parsed.password, 'MySecret!99');
});

test('parseVpsText parses single-line space-separated text', () => {
  const parsed = parseVpsText('203.0.113.7 22022 root XyZ_98765');
  assert.equal(parsed.host, '203.0.113.7');
  assert.equal(parsed.port, 22022);
  assert.equal(parsed.username, 'root');
  assert.equal(parsed.password, 'XyZ_98765');
});

test('buildVlessUri and parseVlessUri round-trip accurately', () => {
  const node = {
    name: '丽萨美国-01',
    host: '45.134.88.12',
    port: 443,
    uuid: '123e4567-e89b-12d3-a456-426614174000',
    flow: 'xtls-rprx-vision',
    sni: 'www.microsoft.com',
    publicKey: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg',
    shortId: 'a1b2c3d4',
    fingerprint: 'chrome'
  };
  const uri = buildVlessUri(node);
  assert.ok(uri.startsWith('vless://'));
  const parsed = parseVlessUri(uri);
  assert.equal(parsed.host, node.host);
  assert.equal(parsed.port, node.port);
  assert.equal(parsed.uuid, node.uuid);
  assert.equal(parsed.publicKey, node.publicKey);
  assert.equal(parsed.shortId, node.shortId);
  assert.equal(parsed.sni, node.sni);
  assert.equal(parsed.name, node.name);
});

test('sing-box.exe validates client Smart & Global configs and server Reality config', () => {
  assert.ok(fs.existsSync(SINGBOX_EXE), 'sing-box.exe must exist');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeswift-test-'));

  try {
    // Generate real reality keypair and uuid with bundled sing-box.exe
    const uuid = execFileSync(SINGBOX_EXE, ['generate', 'uuid'], { encoding: 'utf8' }).trim();
    const keypairOut = execFileSync(SINGBOX_EXE, ['generate', 'reality-keypair'], { encoding: 'utf8' });
    const privKey = keypairOut.match(/PrivateKey:\s*(\S+)/)[1];
    const pubKey = keypairOut.match(/PublicKey:\s*(\S+)/)[1];
    const shortId = execFileSync(SINGBOX_EXE, ['generate', 'rand', '--hex', '4'], { encoding: 'utf8' }).trim();

    const sampleNode = {
      id: 'test-1',
      name: 'Test Node',
      host: '45.134.88.12',
      port: 443,
      uuid,
      flow: 'xtls-rprx-vision',
      security: 'reality',
      sni: 'www.microsoft.com',
      publicKey: pubKey,
      shortId,
      fingerprint: 'chrome'
    };

    // 1. Validate Smart Routing client config (with bundled .srs rules)
    const smartCfg = buildSingboxClientConfig(sampleNode, {
      localPort: 10808,
      routeMode: 'smart',
      rulesDir: RULES_DIR
    });
    const smartPath = path.join(tmpDir, 'client-smart.json');
    fs.writeFileSync(smartPath, JSON.stringify(smartCfg, null, 2));
    execFileSync(SINGBOX_EXE, ['check', '-c', smartPath], { stdio: 'pipe' });

    // 2. Validate Global Routing client config
    const globalCfg = buildSingboxClientConfig(sampleNode, {
      localPort: 17890,
      routeMode: 'global',
      rulesDir: RULES_DIR
    });
    const globalPath = path.join(tmpDir, 'client-global.json');
    fs.writeFileSync(globalPath, JSON.stringify(globalCfg, null, 2));
    execFileSync(SINGBOX_EXE, ['check', '-c', globalPath], { stdio: 'pipe' });

    // 2b. Validate TUN Smart & TUN Global zero-leak client configs
    const tunSmartCfg = buildSingboxClientConfig(sampleNode, {
      localPort: 17890,
      routeMode: 'smart',
      tunMode: true,
      rulesDir: RULES_DIR
    });
    const tunSmartPath = path.join(tmpDir, 'client-tun-smart.json');
    fs.writeFileSync(tunSmartPath, JSON.stringify(tunSmartCfg, null, 2));
    execFileSync(SINGBOX_EXE, ['check', '-c', tunSmartPath], { stdio: 'pipe' });

    const tunGlobalCfg = buildSingboxClientConfig(sampleNode, {
      localPort: 17890,
      routeMode: 'global',
      tunMode: true,
      rulesDir: RULES_DIR
    });
    const tunGlobalPath = path.join(tmpDir, 'client-tun-global.json');
    fs.writeFileSync(tunGlobalPath, JSON.stringify(tunGlobalCfg, null, 2));
    execFileSync(SINGBOX_EXE, ['check', '-c', tunGlobalPath], { stdio: 'pipe' });

    // 3. Validate Server VLESS + Reality config (exact schema used by deployer.js)
    const serverCfg = {
      log: { level: 'warn', timestamp: true },
      inbounds: [
        {
          type: 'vless',
          tag: 'vless-in',
          listen: '::',
          listen_port: 443,
          users: [{ uuid, flow: 'xtls-rprx-vision' }],
          tls: {
            enabled: true,
            server_name: 'www.microsoft.com',
            reality: {
              enabled: true,
              handshake: { server: 'www.microsoft.com', server_port: 443 },
              private_key: privKey,
              short_id: [shortId]
            }
          }
        }
      ],
      outbounds: [{ type: 'direct', tag: 'direct' }]
    };
    const serverPath = path.join(tmpDir, 'server.json');
    fs.writeFileSync(serverPath, JSON.stringify(serverCfg, null, 2));
    execFileSync(SINGBOX_EXE, ['check', '-c', serverPath], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildRemoteDeployScript renders valid bash syntax without unescaped JS vars', () => {
  const script = buildRemoteDeployScript({
    preferredPort: 0,
    sni: 'www.microsoft.com',
    singboxVersion: '1.14.10'
  });
  assert.ok(script.includes('grep -Eq "(:|\\\\])${p}$"'));
  assert.ok(script.includes("cat > /etc/systemd/system/sing-box.service <<'EOF'"));
  assert.ok(script.includes('ExecReload=/bin/kill -HUP $MAINPID'));

  const bashCandidates = [
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Git', 'bin', 'bash.exe'),
    'C:\\Program Files\\Git\\bin\\bash.exe'
  ];
  const gitBash = bashCandidates.find((p) => fs.existsSync(p));
  if (gitBash) {
    const tmpFile = path.join(os.tmpdir(), `nodeswift-syntax-${Date.now()}.sh`);
    fs.writeFileSync(tmpFile, script, 'utf8');
    try {
      execFileSync(gitBash, ['-n', tmpFile], { stdio: 'pipe' });
    } finally {
      fs.unlinkSync(tmpFile);
    }
  }
});

test('buildOpenSshEd25519Keypair produces valid OpenSSH key accepted by ssh2 and ssh-keygen', () => {
  const { privateKey, publicKey } = buildOpenSshEd25519Keypair('test@nodeswift');
  assert.ok(isLikelyPrivateKeyContent(privateKey));
  assert.equal(isEncryptedKeyContent(privateKey), false);
  assert.ok(publicKey.startsWith('ssh-ed25519 '));

  const parsed = ssh2.utils.parseKey(privateKey);
  assert.ok(!(parsed instanceof Error), `ssh2 failed to parse generated key: ${parsed}`);
  assert.equal(parsed.type, 'ssh-ed25519');

  // Verify against Windows built-in OpenSSH ssh-keygen if available
  const sshKeygen = 'C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe';
  if (fs.existsSync(sshKeygen)) {
    const tmpFile = path.join(os.tmpdir(), `nodeswift-key-${Date.now()}`);
    fs.writeFileSync(tmpFile, privateKey, 'utf8');
    try {
      const derivedPub = execFileSync(sshKeygen, ['-y', '-f', tmpFile], { encoding: 'utf8' }).trim();
      assert.equal(derivedPub.split(' ')[0], 'ssh-ed25519');
      assert.equal(derivedPub.split(' ')[1], publicKey.trim().split(' ')[1]);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  }
});

test('findAvailablePort skips busy port cleanly', async () => {
  const net = require('node:net');
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(17915, '127.0.0.1', r));
  try {
    const port = await findAvailablePort(17915);
    assert.notEqual(port, 17915);
    assert.ok(port >= 17890);
  } finally {
    await new Promise((r) => blocker.close(r));
  }
});

test('Store persists nodes and settings across reloads', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeswift-store-'));
  try {
    const s1 = new Store(tmpDir);
    s1.addNode({ id: 'n1', name: 'Lisa US', host: '1.2.3.4', port: 443 });
    s1.updateSettings({ routeMode: 'global', localPort: 10809 });

    const s2 = new Store(tmpDir);
    assert.equal(s2.getNodes().length, 1);
    assert.equal(s2.getNode('n1').name, 'Lisa US');
    assert.equal(s2.getSettings().routeMode, 'global');
    assert.equal(s2.getSettings().localPort, 10809);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
