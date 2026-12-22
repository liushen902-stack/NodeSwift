const crypto = require('crypto');

const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/;

/**
 * 智能解析从丽萨主机、搬瓦工、Vultr、RackNerd 等服务商复制出来的服务器信息文本
 * 支持多行键值格式、ssh 命令格式、以及空格分隔格式
 */
function parseVpsText(rawText) {
  const text = String(rawText || '').trim();
  const result = {
    host: '',
    port: 22,
    username: 'root',
    password: '',
    name: ''
  };
  if (!text) return result;

  // 1. 提取 IPv4 地址
  const ipMatch = text.match(IPV4_RE);
  if (ipMatch) {
    result.host = ipMatch[0];
  } else {
    // 尝试匹配域名形式的服务器地址
    const domainMatch = text.match(/(?:ip|host|地址|服务器|主机)\s*[:：=]\s*([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
    if (domainMatch) result.host = domainMatch[1].trim();
  }

  // 2. 尝试匹配 ssh root@1.2.3.4 -p 22222 或 root@1.2.3.4:22222
  const sshCmdMatch = text.match(/ssh\s+(?:-p\s*(\d+)\s+)?([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+)(?:\s+-p\s*(\d+))?/i);
  if (sshCmdMatch) {
    result.username = sshCmdMatch[2];
    if (!result.host) result.host = sshCmdMatch[3];
    const p = sshCmdMatch[1] || sshCmdMatch[4];
    if (p) result.port = Number(p);
  }

  const userAtHost = text.match(/([a-zA-Z0-9._-]+)@((?:\d{1,3}\.){3}\d{1,3})(?::(\d{1,5}))?/);
  if (userAtHost) {
    result.username = userAtHost[1];
    result.host = userAtHost[2];
    if (userAtHost[3]) result.port = Number(userAtHost[3]);
  }

  // 3. 逐行匹配常见中文/英文标签
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    // 端口
    const portMatch = line.match(/(?:ssh\s*端口|端口|ssh\s*port|port)\s*[:：=]\s*(\d{1,5})/i);
    if (portMatch) {
      const p = Number(portMatch[1]);
      if (p >= 1 && p <= 65535) result.port = p;
    }

    // 用户名
    const userMatch = line.match(/(?:用户名|账号|账户|登录名|ssh\s*用户|user(?:name)?|login)\s*[:：=]\s*([^\s,;]+)/i);
    if (userMatch && !/^https?:/i.test(userMatch[1])) {
      result.username = userMatch[1].trim();
    }

    // 密码（避免误截断带特殊符号的密码）
    const passMatch = line.match(/(?:root\s*密码|ssh\s*密码|初始密码|登录密码|密码|pass(?:word)?|pwd)\s*[:：=]\s*(.+)$/i);
    if (passMatch) {
      let pwd = passMatch[1].trim();
      // 去掉末尾可能附带的中文注释括号
      pwd = pwd.replace(/\s*[（(].*[）)]$/, '').trim();
      if (pwd) result.password = pwd;
    }

    // 备注 / 地区 / 套餐名
    const nameMatch = line.match(/(?:节点名|名称|备注|地区|机房|location|region|hostname)\s*[:：=]\s*(.+)$/i);
    if (nameMatch && !result.name) {
      result.name = nameMatch[1].trim().slice(0, 32);
    }
  }

  // 4. 处理 IP:端口 格式
  if (result.host && result.port === 22) {
    const escapedHost = result.host.replace(/\./g, '\\.');
    const hostPortMatch = text.match(new RegExp(`${escapedHost}:(\\d{1,5})`));
    if (hostPortMatch) {
      const p = Number(hostPortMatch[1]);
      if (p >= 1 && p <= 65535) result.port = p;
    }
  }

  // 5. 处理单行空格/制表符分隔: "1.2.3.4 22 root MyPass123" 或 "1.2.3.4 root MyPass123"
  if (lines.length === 1 && result.host && !result.password) {
    const tokens = lines[0].split(/\s+/);
    const ipIdx = tokens.findIndex((t) => t.startsWith(result.host));
    if (ipIdx !== -1 && tokens.length >= 3) {
      const rest = tokens.slice(ipIdx + 1);
      if (rest.length >= 3 && /^\d{1,5}$/.test(rest[0])) {
        result.port = Number(rest[0]);
        result.username = rest[1];
        result.password = rest[2];
      } else if (rest.length === 2) {
        if (/^\d{1,5}$/.test(rest[0])) {
          result.port = Number(rest[0]);
          result.password = rest[1];
        } else {
          result.username = rest[0];
          result.password = rest[1];
        }
      }
    }
  }

  return result;
}

/**
 * 构建标准 VLESS + Reality 分享链接（兼容 v2rayNG / v2rayN / Shadowrocket / sing-box / Nekobox）
 */
function buildVlessUri(node) {
  const params = new URLSearchParams({
    encryption: 'none',
    flow: node.flow || 'xtls-rprx-vision',
    security: 'reality',
    sni: node.sni || 'www.microsoft.com',
    fp: node.fingerprint || 'chrome',
    pbk: node.publicKey,
    sid: node.shortId,
    type: 'tcp',
    headerType: 'none'
  });

  const host = node.host.includes(':') && !node.host.startsWith('[') ? `[${node.host}]` : node.host;
  const label = encodeURIComponent(node.name || `节点-${node.host}`);
  return `vless://${node.uuid}@${host}:${node.port}?${params.toString()}#${label}`;
}

/**
 * 解析外部标准 vless:// 链接，方便用户导入已有节点直接使用软件一键连接
 */
function parseVlessUri(uri) {
  const raw = String(uri || '').trim();
  if (!raw.toLowerCase().startsWith('vless://')) {
    throw new Error('链接格式不正确，必须以 vless:// 开头');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('无法解析该 VLESS 链接，请检查是否复制完整');
  }

  const uuid = decodeURIComponent(parsed.username || '');
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = Number(parsed.port || 443);
  const q = parsed.searchParams;
  const security = (q.get('security') || 'none').toLowerCase();

  if (!uuid || !host || !port) {
    throw new Error('链接缺少服务器地址、端口或 UUID');
  }

  const name = parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : `导入节点-${host}`;
  return {
    id: crypto.randomUUID(),
    name,
    protocol: 'vless',
    security,
    host,
    port,
    uuid,
    flow: q.get('flow') || '',
    sni: q.get('sni') || q.get('host') || 'www.microsoft.com',
    publicKey: q.get('pbk') || '',
    shortId: q.get('sid') || '',
    fingerprint: q.get('fp') || 'chrome',
    network: q.get('type') || 'tcp',
    path: q.get('path') || '',
    source: 'imported',
    createdAt: new Date().toISOString()
  };
}

module.exports = {
  parseVpsText,
  buildVlessUri,
  parseVlessUri
};
