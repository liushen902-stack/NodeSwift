# NodeSwift 节点一键通

一款面向小白用户的 **Windows 绿色单文件** 自建节点部署与连接工具：买完丽萨主机（LisaHost）或任意 Linux VPS 后，粘贴商家发来的 SSH 信息，1 分钟全自动配好免域名节点（VLESS + Reality），支持 Windows 本机一键直连（含防 WebRTC / DNS 泄露 TUN 模式）以及手机扫码秒连。

## 快速下载（Windows 绿色免安装版）

直接下载单文件 `.exe`，双击即可运行，无需安装任何运行环境：

- **最新版 v1.2.0（Windows 64 位绿色便携版）**：[点击直接下载 NodeSwift-v1.2.0-win-x64.exe](https://github.com/liushen902-stack/NodeSwift/releases/download/v1.2.0/NodeSwift-v1.2.0-win-x64.exe)
- 查看所有历史版本：[Releases 发布页](https://github.com/liushen902-stack/NodeSwift/releases)

> 首次打开若 Windows SmartScreen 弹出未签名提示，点击 **「更多信息 → 仍要运行」** 即可。本软件全部代码在此仓库公开，可自由审查。

## 核心功能

- **万能 Linux VPS 一键部署**：兼容丽萨主机、搬瓦工、DMIT、RackNerd、Vultr、DigitalOcean、AWS、Oracle Cloud、阿里云/腾讯云海外等主流服务商（自动适配 Debian / Ubuntu / CentOS / Rocky / AlmaLinux 及 `amd64` / `arm64` 架构）。
- **智能粘贴识别**：把商家后台或邮件发来的整段服务器信息粘进去，自动提取 IP、SSH 端口、用户名与密码。
- **SSH 私钥管理**：支持自动检索本机 `~/.ssh`、下载、桌面中的 `.pem` / `.key` / `id_ed25519` / `id_rsa` 私钥，支持一键生成标准 OpenSSH Ed25519 密钥对并复制公钥，支持加密私钥口令（Passphrase）。
- **免域名零配置协议**：自动部署 `sing-box`（VLESS + Reality），自动分配高位安全端口（避开常被阻断的 443）、开启 BBR 加速、放行 `ufw`/`firewalld`/`iptables`/`nftables` 防火墙，部署完成自动做本机连通性验收。
- **Windows 本机一键直连 + 零泄露保护**：
  - 内置 `sing-box` 内核、官方 `wintun.dll` 驱动与离线国内分流规则，支持**智能分流（国内直连）**与**全局模式**。
  - **TUN 防泄露模式**：接管全系统 TCP / UDP / DNS，配合 DoH 加密解析，彻底堵死 WebRTC 与 DNS 泄露。
  - **浏览器 WebRTC 防护开关**：一键为 Chrome / Edge / Brave 写入官方 `disable_non_proxied_udp` 策略。
  - 自动检测并提示其他代理软件（如 v2rayN / Clash）的 TUN 网卡冲突；退出软件自动恢复 Windows 系统代理。
- **手机扫码跨设备使用**：自动生成高清二维码、标准 `vless://` 链接和 `sing-box` JSON，安卓（v2rayNG / sing-box）和 iPhone（Shadowrocket）扫一下即可连上。
- **隐私安全承诺**：SSH 密码仅用于部署当次连接，**绝不写入硬盘或上传至任何第三方服务器**。

## 开发者本地构建

```powershell
# 安装依赖并拉取内置内核、wintun 驱动与本地分流规则
npm install
npm run prepare:assets

# 运行自动化测试（含 sing-box 真实配置校验、bash -n 与 Ed25519 校验）
npm test

# 启动开发预览
npm start

# 打包 Windows 单文件绿色版 .exe
npm run build
```
