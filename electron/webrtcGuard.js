const { execFile } = require('child_process');

const BROWSER_POLICIES = [
  { name: 'Chrome', key: 'HKCU\\Software\\Policies\\Google\\Chrome' },
  { name: 'Edge', key: 'HKCU\\Software\\Policies\\Microsoft\\Edge' },
  { name: 'Brave', key: 'HKCU\\Software\\Policies\\BraveSoftware\\Brave' }
];

const POLICY_NAME = 'WebRtcIPHandling';
const POLICY_VALUE = 'disable_non_proxied_udp';

function runReg(args) {
  return new Promise((resolve, reject) => {
    execFile('reg.exe', args, { timeout: 6000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(stdout.trim());
    });
  });
}

async function getWebRtcGuardStatus() {
  if (process.platform !== 'win32') return { enabled: false, browsers: [] };
  const enabledBrowsers = [];
  for (const b of BROWSER_POLICIES) {
    try {
      const out = await runReg(['query', b.key, '/v', POLICY_NAME]);
      if (out.includes(POLICY_VALUE)) {
        enabledBrowsers.push(b.name);
      }
    } catch {
      // not set
    }
  }
  return {
    enabled: enabledBrowsers.length >= 2, // Chrome + Edge
    browsers: enabledBrowsers
  };
}

async function setWebRtcGuard(enable) {
  if (process.platform !== 'win32') return { enabled: false, browsers: [] };
  for (const b of BROWSER_POLICIES) {
    if (enable) {
      await runReg(['add', b.key, '/v', POLICY_NAME, '/t', 'REG_SZ', '/d', POLICY_VALUE, '/f']);
    } else {
      await runReg(['delete', b.key, '/v', POLICY_NAME, '/f']).catch(() => {});
    }
  }
  return getWebRtcGuardStatus();
}

module.exports = {
  getWebRtcGuardStatus,
  setWebRtcGuard,
  POLICY_VALUE
};
