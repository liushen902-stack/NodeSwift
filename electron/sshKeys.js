const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function writeSshString(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function buildOpenSshEd25519Keypair(comment = 'nodeswift') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

  // SPKI DER for Ed25519 ends with the 32-byte raw public key
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const rawPub = spki.subarray(spki.length - 32);

  // PKCS8 DER for Ed25519 ends with the 32-byte raw seed
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  const rawSeed = pkcs8.subarray(pkcs8.length - 32);

  // Public key blob: string("ssh-ed25519") + string(rawPub)
  const pubBlob = Buffer.concat([writeSshString('ssh-ed25519'), writeSshString(rawPub)]);
  const publicKeyLine = `ssh-ed25519 ${pubBlob.toString('base64')} ${comment}`;

  // OpenSSH private key format (openssh-key-v1)
  const checkInt = crypto.randomBytes(4);
  const rawPriv64 = Buffer.concat([rawSeed, rawPub]);
  const privSectionParts = [
    checkInt,
    checkInt,
    writeSshString('ssh-ed25519'),
    writeSshString(rawPub),
    writeSshString(rawPriv64),
    writeSshString(comment)
  ];
  let privSection = Buffer.concat(privSectionParts);
  const blockSize = 8;
  const padLen = (blockSize - (privSection.length % blockSize)) % blockSize;
  if (padLen > 0) {
    const pad = Buffer.alloc(padLen);
    for (let i = 0; i < padLen; i++) pad[i] = i + 1;
    privSection = Buffer.concat([privSection, pad]);
  }

  const numKeys = Buffer.alloc(4);
  numKeys.writeUInt32BE(1, 0);

  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'ascii'),
    writeSshString('none'), // ciphername
    writeSshString('none'), // kdfname
    writeSshString(Buffer.alloc(0)), // kdfoptions
    numKeys,
    writeSshString(pubBlob),
    writeSshString(privSection)
  ]);

  const b64 = body.toString('base64');
  const wrapped = b64.match(/.{1,70}/g).join('\n');
  const privateKeyPem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${wrapped}\n-----END OPENSSH PRIVATE KEY-----\n`;

  return {
    privateKey: privateKeyPem,
    publicKey: `${publicKeyLine}\n`
  };
}

function isLikelyPrivateKeyContent(text) {
  return /-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(text);
}

function isEncryptedKeyContent(text) {
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(text)) return true;
  if (/Proc-Type:\s*4,ENCRYPTED/i.test(text)) return true;
  // OpenSSH format: decode header to check ciphername !== "none"
  const m = text.match(/-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/);
  if (m) {
    try {
      const raw = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
      const magic = 'openssh-key-v1\0';
      if (raw.subarray(0, magic.length).toString('ascii') === magic) {
        const len = raw.readUInt32BE(magic.length);
        const cipher = raw.subarray(magic.length + 4, magic.length + 4 + len).toString('ascii');
        return cipher !== 'none';
      }
    } catch {
      return false;
    }
  }
  return false;
}

function scanLocalSshKeys() {
  const home = os.homedir();
  const candidates = [
    { dir: path.join(home, '.ssh'), source: '~/.ssh', scanAll: true },
    { dir: path.join(home, 'Downloads'), source: '下载', scanAll: false },
    { dir: path.join(home, 'Desktop'), source: '桌面', scanAll: false }
  ];

  const found = [];
  const seen = new Set();

  for (const loc of candidates) {
    if (!fs.existsSync(loc.dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(loc.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (/\.(pub|txt|log|json|zip|exe|msi|png|jpg|pdf|config)$/i.test(name)) continue;
      if (/^(known_hosts|authorized_keys|config)(\.|$)/i.test(name)) continue;

      if (!loc.scanAll && !/\.(pem|key)$/i.test(name) && !/^id_(ed25519|rsa|ecdsa)/i.test(name)) {
        continue;
      }

      const fullPath = path.join(loc.dir, name);
      if (seen.has(fullPath)) continue;

      try {
        const stat = fs.statSync(fullPath);
        if (stat.size <= 32 || stat.size > 65536) continue;
        const head = fs.readFileSync(fullPath, 'utf8');
        if (!isLikelyPrivateKeyContent(head)) continue;

        seen.add(fullPath);
        const pubPath = `${fullPath}.pub`;
        let publicKey = '';
        if (fs.existsSync(pubPath)) {
          try {
            publicKey = fs.readFileSync(pubPath, 'utf8').trim();
          } catch {
            // ignore
          }
        }

        found.push({
          name,
          path: fullPath,
          source: loc.source,
          encrypted: isEncryptedKeyContent(head),
          hasPublicKey: Boolean(publicKey),
          publicKey
        });
      } catch {
        // ignore unreadable files
      }
    }
  }

  // ~/.ssh 排在最前
  found.sort((a, b) => (a.source === '~/.ssh' ? -1 : 1) - (b.source === '~/.ssh' ? -1 : 1) || a.name.localeCompare(b.name));
  return found;
}

function generateAndSaveSshKey(namePrefix = 'nodeswift_ed25519') {
  const sshDir = path.join(os.homedir(), '.ssh');
  fs.mkdirSync(sshDir, { recursive: true });

  let baseName = String(namePrefix || 'nodeswift_ed25519').replace(/[^a-zA-Z0-9._-]/g, '_');
  let privPath = path.join(sshDir, baseName);
  let idx = 1;
  while (fs.existsSync(privPath)) {
    privPath = path.join(sshDir, `${baseName}_${idx}`);
    idx += 1;
  }
  const pubPath = `${privPath}.pub`;

  const { privateKey, publicKey } = buildOpenSshEd25519Keypair(`nodeswift-${os.hostname()}`);
  fs.writeFileSync(privPath, privateKey, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey, { encoding: 'utf8', mode: 0o644 });

  return {
    name: path.basename(privPath),
    path: privPath,
    pubPath,
    source: '~/.ssh',
    encrypted: false,
    hasPublicKey: true,
    privateKey,
    publicKey: publicKey.trim()
  };
}

function readPrivateKeyFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  if (!isLikelyPrivateKeyContent(content)) {
    throw new Error('所选文件不是有效的 SSH 私钥格式');
  }
  const pubPath = `${filePath}.pub`;
  let publicKey = '';
  if (fs.existsSync(pubPath)) {
    try {
      publicKey = fs.readFileSync(pubPath, 'utf8').trim();
    } catch {
      // ignore
    }
  }
  return {
    name: path.basename(filePath),
    path: filePath,
    content,
    encrypted: isEncryptedKeyContent(content),
    publicKey
  };
}

module.exports = {
  buildOpenSshEd25519Keypair,
  scanLocalSshKeys,
  generateAndSaveSshKey,
  readPrivateKeyFile,
  isLikelyPrivateKeyContent,
  isEncryptedKeyContent
};
