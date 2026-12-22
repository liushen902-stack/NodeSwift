const crypto = require('crypto');
const fs = require('fs');
const { Client } = require('ssh2');
const { buildVlessUri } = require('./parser');

const DEFAULT_SINGBOX_VER = '1.14.10';
const SAFE_SNI_LIST = [
  'www.microsoft.com',
  'www.apple.com',
  'www.icloud.com',
  'swdist.apple.com',
  'www.yahoo.com'
];

function friendlySshError(err) {
  const msg = String(err?.message || err || '');
  if (/All configured authentication methods failed/i.test(msg)) {
    return 'SSH 登录失败：用户名、密码或私钥不正确，请检查后重试。';
  }
  if (/ECONNREFUSED/i.test(msg)) {
    return '连接被拒绝：请检查服务器 IP 和 SSH 端口是否正确（部分商家 SSH 端口不是 22）。';
  }
  if (/ETIMEDOUT|Timed out/i.test(msg)) {
    return '连接超时：无法访问该服务器 IP，请确认 VPS 已开机且未被防火墙拦截。';
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return '无法解析主机地址，请检查服务器 IP 或域名是否输入正确。';
  }
  if (/EHOSTUNREACH|ENETUNREACH/i.test(msg)) {
    return '网络不可达：请检查本机网络连接或确认服务器 IP 是否正确。';
  }
  return `SSH 连接错误：${msg}`;
}

function connectSsh(config) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const connectOpts = {
      host: String(config.host || '').trim(),
      port: Number(config.port) || 22,
      username: String(config.username || 'root').trim(),
      readyTimeout: 20000,
      keepaliveInterval: 10000,
      tryKeyboard: true
    };

    if (config.authType === 'key') {
      let keyContent = config.privateKey || '';
      if (!keyContent && config.privateKeyPath && fs.existsSync(config.privateKeyPath)) {
        keyContent = fs.readFileSync(config.privateKeyPath, 'utf8');
      }
      if (!keyContent.trim()) {
        return reject(new Error('请提供有效的 SSH 私钥内容或选择私钥文件。'));
      }
      connectOpts.privateKey = keyContent;
      if (config.passphrase) connectOpts.passphrase = config.passphrase;
    } else {
      if (!config.password) {
        return reject(new Error('请输入 SSH 登录密码。'));
      }
      connectOpts.password = config.password;
    }

    let settled = false;
    conn.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => config.password || ''));
    });

    conn.on('ready', () => {
      settled = true;
      resolve(conn);
    });

    conn.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(new Error(friendlySshError(err)));
      }
    });

    conn.connect(connectOpts);
  });
}

function execSsh(conn, command, { onStdout, onStderr, stdinData } = {}) {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err, stream) => {
      if (err) return reject(err);
      let stdout = '';
      let stderr = '';

      stream.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stdout += text;
        if (onStdout) onStdout(text);
      });

      stream.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stderr += text;
        if (onStderr) onStderr(text);
      });

      stream.on('close', (code) => {
        resolve({ code: code ?? 0, stdout, stderr });
      });

      if (stdinData) {
        stream.write(stdinData);
        stream.end();
      }
    });
  });
}

function shellEscapeSingle(str) {
  return `'${String(str || '').replace(/'/g, `'\\''`)}'`;
}

function buildRemoteDeployScript({ preferredPort, sni, singboxVersion }) {
  const safeSni = SAFE_SNI_LIST.includes(sni) || /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(sni)
    ? sni
    : 'www.microsoft.com';
  const portVal = Number(preferredPort) > 0 && Number(preferredPort) <= 65535 ? Number(preferredPort) : 0;
  const ver = singboxVersion || DEFAULT_SINGBOX_VER;

  return `#!/usr/bin/env bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

step() {
  echo "@@STEP@@$1@@$2"
}

step 2 "正在检测系统版本与 CPU 架构..."
OS_NAME="Linux"
if [ -f /etc/os-release ]; then
  . /etc/os-release
  OS_NAME="\${PRETTY_NAME:-Linux}"
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "不支持的 CPU 架构: $ARCH_RAW" >&2; exit 1 ;;
esac
echo "系统: $OS_NAME | 架构: $ARCH"

# 安装必要基础工具
need_pkg=""
command -v curl >/dev/null 2>&1 || need_pkg="$need_pkg curl"
command -v tar >/dev/null 2>&1 || need_pkg="$need_pkg tar"
command -v gzip >/dev/null 2>&1 || need_pkg="$need_pkg gzip"
if [ -n "$need_pkg" ]; then
  echo "安装基础依赖:$need_pkg"
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y -qq >/dev/null 2>&1 || true
    apt-get install -y -qq $need_pkg ca-certificates >/dev/null 2>&1
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q $need_pkg ca-certificates >/dev/null 2>&1
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q $need_pkg ca-certificates >/dev/null 2>&1
  fi
fi

step 3 "正在开启 BBR 网络加速..."
if sysctl net.ipv4.tcp_available_congestion_control 2>/dev/null | grep -q bbr; then
  if ! grep -q "net.core.default_qdisc=fq" /etc/sysctl.conf 2>/dev/null; then
    echo "net.core.default_qdisc=fq" >> /etc/sysctl.conf
  fi
  if ! grep -q "net.ipv4.tcp_congestion_control=bbr" /etc/sysctl.conf 2>/dev/null; then
    echo "net.ipv4.tcp_congestion_control=bbr" >> /etc/sysctl.conf
  fi
  sysctl -p >/dev/null 2>&1 || true
  echo "BBR 加速已启用。"
else
  echo "当前内核不支持或已预设拥塞控制，跳过 BBR 修改。"
fi

step 4 "正在安装 sing-box 服务端核心并生成安全密钥..."
SB_VER="${ver}"
LATEST_TAG="$(curl -fsSL --connect-timeout 8 --max-time 12 https://api.github.com/repos/SagerNet/sing-box/releases/latest 2>/dev/null | grep -oE '"tag_name":[[:space:]]*"v?[0-9]+\.[0-9]+\.[0-9]+"' | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)"
if [ -n "$LATEST_TAG" ]; then
  SB_VER="$LATEST_TAG"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TAR_NAME="sing-box-\${SB_VER}-linux-\${ARCH}.tar.gz"
DL_URL="https://github.com/SagerNet/sing-box/releases/download/v\${SB_VER}/\${TAR_NAME}"
echo "下载 sing-box v\${SB_VER} (\${ARCH})..."
if ! curl -fSL --retry 2 --connect-timeout 15 --max-time 120 "$DL_URL" -o "$TMP_DIR/sb.tar.gz"; then
  # 回退至稳定版本
  SB_VER="${ver}"
  TAR_NAME="sing-box-\${SB_VER}-linux-\${ARCH}.tar.gz"
  DL_URL="https://github.com/SagerNet/sing-box/releases/download/v\${SB_VER}/\${TAR_NAME}"
  curl -fSL --retry 2 --connect-timeout 15 --max-time 120 "$DL_URL" -o "$TMP_DIR/sb.tar.gz"
fi

tar -xzf "$TMP_DIR/sb.tar.gz" -C "$TMP_DIR"
SB_BIN="$(find "$TMP_DIR" -type f -name sing-box | head -n1)"
if [ -z "$SB_BIN" ]; then
  echo "解压 sing-box 失败，未找到可执行文件" >&2
  exit 1
fi
install -m 755 "$SB_BIN" /usr/local/bin/sing-box
echo "已安装: $(/usr/local/bin/sing-box version | head -n1)"

# 停止旧服务以检测端口占用
systemctl stop sing-box >/dev/null 2>&1 || true

# 自动决定端口
PORT="${portVal}"
is_port_busy() {
  local p="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\\\\])\${p}$"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\\\\])\${p}$"
  else
    return 1
  fi
}

if [ "$PORT" = "0" ]; then
  # 优先自动选用高位端口（20000~49999），避开常被线路封锁或被占用的 443 端口
  PORT=$(( (RANDOM % 29000) + 20000 ))
  while is_port_busy "$PORT"; do
    PORT=$(( (RANDOM % 29000) + 20000 ))
  done
  echo "已自动分配高位安全端口: $PORT"
fi

UUID="$(/usr/local/bin/sing-box generate uuid)"
KEYPAIR="$(/usr/local/bin/sing-box generate reality-keypair)"
PRIV_KEY="$(echo "$KEYPAIR" | awk -F': ' '/PrivateKey/{print $2}' | tr -d '\\r\\n ')"
PUB_KEY="$(echo "$KEYPAIR" | awk -F': ' '/PublicKey/{print $2}' | tr -d '\\r\\n ')"
SHORT_ID="$(/usr/local/bin/sing-box generate rand --hex 4 | tr -d '\\r\\n ')"
SNI="${safeSni}"

if [ -z "$PRIV_KEY" ] || [ -z "$PUB_KEY" ] || [ -z "$UUID" ]; then
  echo "生成 Reality 密钥对失败" >&2
  exit 1
fi

step 5 "正在写入安全配置、放行防火墙并启动守护服务..."
mkdir -p /etc/sing-box
cat > /etc/sing-box/config.json <<EOF
{
  "log": {
    "level": "warn",
    "timestamp": true
  },
  "inbounds": [
    {
      "type": "vless",
      "tag": "vless-in",
      "listen": "::",
      "listen_port": \${PORT},
      "users": [
        {
          "uuid": "\${UUID}",
          "flow": "xtls-rprx-vision"
        }
      ],
      "tls": {
        "enabled": true,
        "server_name": "\${SNI}",
        "reality": {
          "enabled": true,
          "handshake": {
            "server": "\${SNI}",
            "server_port": 443
          },
          "private_key": "\${PRIV_KEY}",
          "short_id": [
            "\${SHORT_ID}"
          ]
        }
      }
    }
  ],
  "outbounds": [
    {
      "type": "direct",
      "tag": "direct"
    }
  ]
}
EOF

/usr/local/bin/sing-box check -c /etc/sing-box/config.json

# 安全放行防火墙端口
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "active"; then
  ufw allow "\${PORT}/tcp" >/dev/null 2>&1 || true
  echo "已在 UFW 防火墙放行 TCP \${PORT}"
fi
if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then
  firewall-cmd --permanent --add-port="\${PORT}/tcp" >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
  echo "已在 firewalld 放行 TCP \${PORT}"
fi
if command -v iptables >/dev/null 2>&1; then
  if ! iptables -C INPUT -p tcp --dport "\${PORT}" -j ACCEPT >/dev/null 2>&1; then
    iptables -I INPUT -p tcp --dport "\${PORT}" -j ACCEPT >/dev/null 2>&1 || true
  fi
fi
if command -v nft >/dev/null 2>&1; then
  if nft list table inet filter >/dev/null 2>&1 && nft list chain inet filter input >/dev/null 2>&1; then
    if ! nft list chain inet filter input 2>/dev/null | grep -q "tcp dport \${PORT} accept"; then
      nft insert rule inet filter input tcp dport "\${PORT}" accept >/dev/null 2>&1 || true
      echo "已在 nftables 放行 TCP \${PORT}"
    fi
  fi
fi

cat > /etc/systemd/system/sing-box.service <<'EOF'
[Unit]
Description=sing-box service (managed by NodeSwift)
Documentation=https://sing-box.sagernet.org
After=network.target nss-lookup.target

[Service]
Type=simple
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_SYS_PTRACE CAP_DAC_READ_SEARCH
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_SYS_PTRACE CAP_DAC_READ_SEARCH
ExecStart=/usr/local/bin/sing-box run -c /etc/sing-box/config.json
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=5s
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable sing-box >/dev/null 2>&1
systemctl restart sing-box

step 6 "正在验证节点运行状态与公网信息..."
sleep 1.5
if ! systemctl is-active --quiet sing-box; then
  echo "sing-box 启动失败，错误日志：" >&2
  journalctl -u sing-box -n 20 --no-pager >&2 || true
  exit 1
fi

PUBLIC_IP="$(curl -4 -fsSL --connect-timeout 5 --max-time 6 https://api.ipify.org 2>/dev/null || curl -4 -fsSL --connect-timeout 5 --max-time 6 https://ifconfig.me 2>/dev/null || true)"
OS_SAFE="$(echo "$OS_NAME" | tr -d '"\\r\\n')"
echo "服务运行正常，正在监听端口 \${PORT}。"
echo "@@RESULT@@{\\"port\\":\${PORT},\\"uuid\\":\\"\${UUID}\\",\\"publicKey\\":\\"\${PUB_KEY}\\",\\"shortId\\":\\"\${SHORT_ID}\\",\\"sni\\":\\"\${SNI}\\",\\"arch\\":\\"\${ARCH}\\",\\"os\\":\\"\${OS_SAFE}\\",\\"singboxVersion\\":\\"\${SB_VER}\\",\\"publicIp\\":\\"\${PUBLIC_IP}\\"}"
`;
}

async function deployVps(params, emit) {
  const sendProgress = (step, status, message) => {
    if (emit) emit({ type: 'step', step, status, message });
  };
  const sendLog = (line) => {
    if (emit) emit({ type: 'log', line });
  };

  sendProgress(1, 'running', `正在连接 ${params.host}:${params.port || 22}...`);
  sendLog(`[本地] 正在通过 SSH 连接 ${params.username || 'root'}@${params.host}:${params.port || 22}`);

  const conn = await connectSsh(params);
  sendProgress(1, 'done', 'SSH 连接成功');
  sendLog('[本地] SSH 登录成功');

  try {
    // 检查当前用户权限（root 或 sudo）
    const uidRes = await execSsh(conn, 'id -u');
    const isRoot = uidRes.stdout.trim() === '0';

    const scriptContent = buildRemoteDeployScript({
      preferredPort: params.listenPort || 0,
      sni: params.sni || 'www.microsoft.com',
      singboxVersion: DEFAULT_SINGBOX_VER
    });

    const scriptB64 = Buffer.from(scriptContent, 'utf8').toString('base64');
    let remoteCmd;
    let stdinData;

    if (isRoot) {
      remoteCmd = `echo ${shellEscapeSingle(scriptB64)} | base64 -d | bash`;
    } else if (params.authType !== 'key' && params.password) {
      remoteCmd = `TMP_NS="$(mktemp)" && chmod 600 "$TMP_NS" && echo ${shellEscapeSingle(scriptB64)} | base64 -d > "$TMP_NS" && sudo -S -p '' bash "$TMP_NS"; RET=$?; rm -f "$TMP_NS"; exit $RET`;
      stdinData = `${params.password}\n`;
    } else {
      remoteCmd = `TMP_NS="$(mktemp)" && chmod 600 "$TMP_NS" && echo ${shellEscapeSingle(scriptB64)} | base64 -d > "$TMP_NS" && sudo -n bash "$TMP_NS"; RET=$?; rm -f "$TMP_NS"; exit $RET`;
    }

    let currentStep = 1;
    let resultPayload = null;
    let lineBuf = '';

    const handleLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line) return;
      if (line.startsWith('@@STEP@@')) {
        const parts = line.split('@@');
        const stepNum = Number(parts[2]);
        const msg = parts[3] || '';
        if (currentStep < stepNum) {
          for (let s = currentStep; s < stepNum; s++) {
            sendProgress(s, 'done');
          }
        }
        currentStep = stepNum;
        sendProgress(stepNum, 'running', msg);
        sendLog(`[步骤 ${stepNum}] ${msg}`);
      } else if (line.startsWith('@@RESULT@@')) {
        try {
          resultPayload = JSON.parse(line.slice('@@RESULT@@'.length));
        } catch (err) {
          sendLog(`[警告] 解析结果 JSON 失败: ${err.message}`);
        }
      } else {
        sendLog(line);
      }
    };

    const res = await execSsh(conn, remoteCmd, {
      stdinData,
      onStdout: (chunk) => {
        lineBuf += chunk;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() || '';
        lines.forEach(handleLine);
      },
      onStderr: (chunk) => {
        chunk
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .forEach((l) => sendLog(`[stderr] ${l}`));
      }
    });

    if (lineBuf.trim()) handleLine(lineBuf);

    if (res.code !== 0 || !resultPayload) {
      sendProgress(currentStep, 'error', '部署过程中出现错误，请查看下方详细日志');
      throw new Error(
        res.stderr?.trim()
          ? `远程部署失败（退出码 ${res.code}）：${res.stderr.trim().slice(-240)}`
          : `远程部署失败（退出码 ${res.code}），请展开详细日志查看具体原因。`
      );
    }

    for (let s = 1; s <= 5; s++) sendProgress(s, 'done');

    const finalHost = resultPayload.publicIp || params.host.trim();
    const finalPort = Number(resultPayload.port);

    // 可选：顺便将本机公钥写入服务器 authorized_keys，方便以后免密登录
    if (params.installPublicKey && String(params.installPublicKey).trim().startsWith('ssh-')) {
      const safePub = String(params.installPublicKey).trim().replace(/[\r\n]/g, '');
      sendLog('[本地] 正在将本机 SSH 公钥写入服务器 ~/.ssh/authorized_keys...');
      await execSsh(
        conn,
        `mkdir -p ~/.ssh && chmod 700 ~/.ssh && grep -qxF ${shellEscapeSingle(safePub)} ~/.ssh/authorized_keys 2>/dev/null || echo ${shellEscapeSingle(safePub)} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`
      ).catch(() => {});
    }

    // 第 6 步：从本机发起真实 TCP 连通性验收，避免高位端口或防火墙被拦截而不知情
    sendProgress(6, 'running', `正在从本机测试 ${finalHost}:${finalPort} 连通性...`);
    const { testTcpLatency } = require('./proxyManager');
    const localLatency = await testTcpLatency(finalHost, finalPort, 5000);
    if (localLatency > 0) {
      sendLog(`[本地验收] 直连 ${finalHost}:${finalPort} 成功，延迟 ${localLatency} ms`);
    } else {
      sendLog(`[提示] 服务端已启动，但本机直连 ${finalHost}:${finalPort} 超时。请检查云厂商安全组是否放行该端口，或在高级选项换一个端口重试。`);
    }
    sendProgress(6, 'done');

    const nodeName = (params.name || '').trim() || `节点-${finalHost}`;
    const node = {
      id: crypto.randomUUID(),
      name: nodeName,
      protocol: 'vless',
      security: 'reality',
      host: finalHost,
      port: finalPort,
      uuid: resultPayload.uuid,
      flow: 'xtls-rprx-vision',
      sni: resultPayload.sni,
      publicKey: resultPayload.publicKey,
      shortId: resultPayload.shortId,
      fingerprint: 'chrome',
      network: 'tcp',
      source: 'deployed',
      meta: {
        sshHost: params.host.trim(),
        sshPort: Number(params.port) || 22,
        sshUser: params.username || 'root',
        os: resultPayload.os,
        arch: resultPayload.arch,
        singboxVersion: resultPayload.singboxVersion,
        initialLatency: localLatency
      },
      createdAt: new Date().toISOString()
    };
    node.uri = buildVlessUri(node);
    sendLog(`[完成] 节点部署成功：${node.host}:${node.port}`);
    return node;
  } finally {
    conn.end();
  }
}

async function testSshConnection(params) {
  const conn = await connectSsh(params);
  try {
    const res = await execSsh(conn, 'uname -srm && ([ -f /etc/os-release ] && grep PRETTY_NAME /etc/os-release | cut -d= -f2 | tr -d \'"\' || echo Linux)');
    const lines = res.stdout.trim().split('\n').filter(Boolean);
    return {
      ok: true,
      kernel: lines[0] || '',
      os: lines[1] || 'Linux'
    };
  } finally {
    conn.end();
  }
}

async function uninstallRemoteNode(params) {
  const conn = await connectSsh(params);
  try {
    const uidRes = await execSsh(conn, 'id -u');
    const isRoot = uidRes.stdout.trim() === '0';
    const cmd = 'systemctl stop sing-box 2>/dev/null || true; systemctl disable sing-box 2>/dev/null || true; rm -f /etc/systemd/system/sing-box.service /usr/local/bin/sing-box; rm -rf /etc/sing-box; systemctl daemon-reload 2>/dev/null || true; echo UNINSTALL_OK';
    const res = isRoot
      ? await execSsh(conn, cmd)
      : await execSsh(conn, `sudo -S -p '' bash -c ${shellEscapeSingle(cmd)}`, {
          stdinData: `${params.password || ''}\n`
        });
    if (!res.stdout.includes('UNINSTALL_OK')) {
      throw new Error(res.stderr || '远程清理未能完成');
    }
    return { ok: true };
  } finally {
    conn.end();
  }
}

module.exports = {
  deployVps,
  testSshConnection,
  uninstallRemoteNode,
  buildRemoteDeployScript,
  SAFE_SNI_LIST
};
