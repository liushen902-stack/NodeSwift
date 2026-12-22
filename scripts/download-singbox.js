const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SINGBOX_VERSION = '1.11.9';
const ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT, 'resources', 'bin');
const RULES_DIR = path.join(ROOT, 'resources', 'rules');
const TMP_DIR = path.join(ROOT, '.tmp-assets');

fs.mkdirSync(BIN_DIR, { recursive: true });
fs.mkdirSync(RULES_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Too many redirects'));
    const req = https.get(url, { headers: { 'User-Agent': 'NodeSwift-Builder/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location, dest, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', (err) => {
        fs.unlink(dest, () => {});
        reject(err);
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => {
      req.destroy(new Error(`Timeout downloading ${url}`));
    });
  });
}

async function fetchJson(url) {
  const tmpFile = path.join(TMP_DIR, 'release.json');
  await download(url, tmpFile);
  return JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
}

async function main() {
  const exePath = path.join(BIN_DIR, 'sing-box.exe');
  if (!fs.existsSync(exePath)) {
    console.log('Checking latest sing-box release...');
    let version = SINGBOX_VERSION;
    let downloadUrl = `https://github.com/SagerNet/sing-box/releases/download/v${version}/sing-box-${version}-windows-amd64.zip`;
    try {
      const release = await fetchJson('https://api.github.com/repos/SagerNet/sing-box/releases/latest');
      if (release && release.tag_name) {
        const asset = (release.assets || []).find(
          (a) => /windows-amd64\.zip$/i.test(a.name) && !/legacy/i.test(a.name)
        );
        if (asset) {
          version = release.tag_name.replace(/^v/, '');
          downloadUrl = asset.browser_download_url;
        }
      }
    } catch (err) {
      console.warn('Could not query latest release, falling back to pinned version:', err.message);
    }

    const zipPath = path.join(TMP_DIR, `sing-box-${version}.zip`);
    console.log(`Downloading sing-box v${version} from ${downloadUrl}...`);
    await download(downloadUrl, zipPath);

    console.log('Extracting sing-box.exe...');
    const extractDir = path.join(TMP_DIR, 'extracted');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xf', zipPath, '-C', extractDir], { stdio: 'inherit' });

    const findExe = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = findExe(full);
          if (found) return found;
        } else if (entry.name.toLowerCase() === 'sing-box.exe') {
          return full;
        }
      }
      return null;
    };
    const found = findExe(extractDir);
    if (!found) throw new Error('sing-box.exe not found inside archive');
    fs.copyFileSync(found, exePath);
    fs.writeFileSync(path.join(BIN_DIR, 'version.txt'), version, 'utf8');
    console.log(`Saved sing-box.exe (v${version}) -> ${exePath}`);
  } else {
    console.log('sing-box.exe already exists, skipping download.');
  }

  // Download compact local rule-set (.srs) files for offline/instant Smart Routing (CN direct)
  const rules = [
    {
      name: 'geoip-cn.srs',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs'
    },
    {
      name: 'geosite-cn.srs',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs'
    }
  ];

  for (const rule of rules) {
    const dest = path.join(RULES_DIR, rule.name);
    if (!fs.existsSync(dest)) {
      console.log(`Downloading ${rule.name}...`);
      await download(rule.url, dest);
      console.log(`Saved ${rule.name} (${(fs.statSync(dest).size / 1024).toFixed(1)} KB)`);
    } else {
      console.log(`${rule.name} already exists.`);
    }
  }

  // Download official wintun.dll (amd64) for Windows TUN anti-leak mode
  const wintunPath = path.join(BIN_DIR, 'wintun.dll');
  if (!fs.existsSync(wintunPath)) {
    const wtZip = path.join(TMP_DIR, 'wintun-0.14.1.zip');
    console.log('Downloading wintun 0.14.1...');
    await download('https://www.wintun.net/builds/wintun-0.14.1.zip', wtZip);
    const wtDir = path.join(TMP_DIR, 'wintun');
    fs.rmSync(wtDir, { recursive: true, force: true });
    fs.mkdirSync(wtDir, { recursive: true });
    execFileSync('tar', ['-xf', wtZip, '-C', wtDir], { stdio: 'inherit' });
    const srcDll = path.join(wtDir, 'wintun', 'bin', 'amd64', 'wintun.dll');
    if (!fs.existsSync(srcDll)) throw new Error('wintun.dll (amd64) not found inside wintun archive');
    fs.copyFileSync(srcDll, wintunPath);
    console.log(`Saved wintun.dll -> ${wintunPath}`);
  } else {
    console.log('wintun.dll already exists.');
  }

  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  console.log('All binary and routing rule assets are ready.');
}

main().catch((err) => {
  console.error('Asset download failed:', err);
  process.exit(1);
});
