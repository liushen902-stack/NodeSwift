(() => {
  const api = window.nodeSwift;

  const state = {
    nodes: [],
    selectedNodeId: null,
    settings: { routeMode: 'smart', tunMode: false, localPort: 17890, minimizeToTray: true },
    proxyState: { connected: false, connecting: false, nodeId: null, routeMode: 'smart', tunMode: false, exitInfo: null, conflictAdapters: [] },
    isAdmin: false,
    webrtcGuard: { enabled: false, browsers: [] },
    latencies: {},
    authType: 'password',
    scannedKeys: [],
    privateKeyContent: '',
    currentPublicKey: '',
    deploying: false,
    lastDeployedNodeId: null,
    currentShareData: null,
    renamingNodeId: null
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, isError = false) {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  function switchView(viewName) {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });
    if (viewName === 'mobile') {
      renderMobileShareSelect();
    }
  }

  function getSelectedNode() {
    return state.nodes.find((n) => n.id === state.selectedNodeId) || state.nodes[0] || null;
  }

  function renderConflictBanner() {
    const banner = $('tunWarningBanner');
    const text = $('tunWarningText');
    const adapters = state.proxyState.conflictAdapters || [];
    if (adapters.length > 0) {
      text.textContent = `检测到本机正在运行其他代理的虚拟网卡（${adapters.join(', ')}），可能拦截连接导致网页打不开。建议先退出 v2rayN / Clash 或关闭其 TUN 模式。`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  function renderConnectStage() {
    renderConflictBanner();
    const stage = $('connectStage');
    const title = $('stageTitle');
    const subtitle = $('stageSubtitle');
    const meta = $('stageMeta');
    const btn = $('connectBtn');
    const btnText = $('connectBtnText');
    const dot = $('sidebarDot');
    const sideText = $('sidebarStatusText');

    const ps = state.proxyState;
    const node = getSelectedNode();

    const tunSwitch = $('tunModeSwitch');
    const webrtcSwitch = $('webrtcGuardSwitch');
    const elevateBtn = $('elevateAdminBtn');
    if (tunSwitch) tunSwitch.checked = Boolean(ps.tunMode ?? state.settings.tunMode);
    if (webrtcSwitch) webrtcSwitch.checked = Boolean(state.webrtcGuard?.enabled);
    if (elevateBtn) elevateBtn.classList.toggle('hidden', state.isAdmin);

    document.querySelectorAll('.connect-controls .seg-btn').forEach((b) => {
      const active = b.dataset.mode === (ps.routeMode || state.settings.routeMode);
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });

    stage.classList.toggle('is-connected', Boolean(ps.connected));
    btn.classList.toggle('is-connected', Boolean(ps.connected));
    dot.className = `status-indicator${ps.connected ? ' connected' : ps.connecting ? ' connecting' : ''}`;

    if (!node) {
      title.textContent = '尚未配置节点';
      subtitle.textContent = '买完丽萨主机或任意 Linux VPS 后，点击右侧按钮 1 分钟自动配好。';
      meta.innerHTML = '';
      btn.disabled = false;
      btnText.textContent = '去部署 VPS';
      sideText.textContent = '未配置节点';
      return;
    }

    if (ps.connecting) {
      title.textContent = `正在连接 ${node.name}`;
      subtitle.textContent = `正在启动本地加密通道并应用系统代理...`;
      meta.innerHTML = `<span>服务器 <strong>${escapeHtml(node.host)}:${node.port}</strong></span>`;
      btn.disabled = true;
      btnText.textContent = '连接中...';
      sideText.textContent = '正在连接...';
      return;
    }

    if (ps.connected) {
      const activeNode = state.nodes.find((n) => n.id === ps.nodeId) || node;
      const modeTag = ps.tunMode ? 'TUN 防泄露' : '系统代理';
      title.textContent = `已连接 · ${activeNode.name}`;
      subtitle.textContent = ps.tunMode
        ? ps.routeMode === 'smart'
          ? 'TUN 防泄露已开启（智能分流）：全系统 TCP/UDP/DNS 零泄露，国内直连。'
          : 'TUN 防泄露已开启（全局模式）：全系统 TCP/UDP/DNS 均通过节点，彻底防止 WebRTC 泄露。'
        : ps.routeMode === 'smart'
          ? '智能分流已开启：国内网站直连，海外网站自动通过节点访问。'
          : '全局代理已开启：如需防 WebRTC UDP 泄露，建议打开下方「TUN 防泄露模式」。';

      const exitHtml = ps.exitInfo?.ok
        ? `<span>当前出口 <strong>${escapeHtml(ps.exitInfo.ip)}</strong>（${escapeHtml(ps.exitInfo.location || '海外')}）</span>`
        : `<span>服务器 <strong>${escapeHtml(activeNode.host)}:${activeNode.port}</strong></span>`;
      meta.innerHTML = `${exitHtml}<span>模式 <strong>${modeTag}</strong></span><span>端口 <strong>127.0.0.1:${ps.localPort || 17890}</strong></span><button type="button" class="meta-link" id="refreshExitBtn">刷新出口</button>`;
      const refBtn = $('refreshExitBtn');
      if (refBtn) {
        refBtn.addEventListener('click', async () => {
          refBtn.textContent = '检测中...';
          const info = await api.refreshExitIp();
          if (!info.ok) {
            showToast('未能探测到出口 IP，请确认未开启其他代理 TUN 模式', true);
            refBtn.textContent = '刷新出口';
          }
        });
      }
      btn.disabled = false;
      btnText.textContent = '断开连接';
      sideText.textContent = `已连接 (${activeNode.name})`;
      return;
    }

    title.textContent = node.name;
    subtitle.textContent = `已就绪 · 点击右侧按钮一键连接，或点击节点行右侧生成手机二维码。`;
    const lat = state.latencies[node.id];
    const latStr = typeof lat === 'number' ? (lat > 0 ? `${lat} ms` : '超时') : '未测速';
    meta.innerHTML = `<span>地址 <strong>${escapeHtml(node.host)}:${node.port}</strong></span><span>协议 <strong>VLESS Reality</strong></span><span>延迟 <strong>${latStr}</strong></span>`;
    btn.disabled = false;
    btnText.textContent = '一键连接';
    sideText.textContent = '未连接';
  }

  function renderNodeList() {
    const list = $('nodeList');
    if (state.nodes.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          <p>暂无已保存的节点。你可以一键部署一台新的 VPS，或直接导入已有的 vless:// 链接。</p>
          <button type="button" class="primary-cta" id="emptyDeployBtn">一键部署我的第一台 VPS</button>
        </div>
      `;
      const emptyBtn = $('emptyDeployBtn');
      if (emptyBtn) emptyBtn.addEventListener('click', () => switchView('deploy'));
      return;
    }

    list.innerHTML = state.nodes
      .map((node) => {
        const isSelected = node.id === state.selectedNodeId;
        const isRunning = state.proxyState.connected && state.proxyState.nodeId === node.id;
        const lat = state.latencies[node.id];
        let latText = '测速';
        let latClass = '';
        if (lat === 'testing') {
          latText = '...';
        } else if (typeof lat === 'number') {
          if (lat < 0) {
            latText = '超时';
            latClass = 'bad';
          } else {
            latText = `${lat} ms`;
            latClass = lat < 180 ? 'good' : lat < 350 ? 'mid' : 'bad';
          }
        }
        const osTag = node.meta?.os ? ` · ${node.meta.os}` : '';
        const runningTag = isRunning ? ' · 运行中' : '';
        return `
          <div class="node-row${isSelected ? ' selected' : ''}" data-id="${escapeHtml(node.id)}">
            <div class="node-main">
              <span class="node-radio"></span>
              <div class="node-text">
                <div class="node-name">${escapeHtml(node.name)}${runningTag}</div>
                <div class="node-sub">${escapeHtml(node.host)}:${node.port}${escapeHtml(osTag)}</div>
              </div>
            </div>
            <div class="node-ops">
              <span class="latency-text ${latClass}" data-action="ping">${latText}</span>
              <button type="button" class="row-action" data-action="qr">扫码</button>
              <button type="button" class="row-action" data-action="rename">改名</button>
              <button type="button" class="row-action danger" data-action="delete">删除</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function openQrModal(nodeId) {
    try {
      const data = await api.getNodeShare(nodeId);
      state.currentShareData = data;
      $('qrModalTitle').textContent = `手机扫码 · ${data.node.name}`;
      $('qrModalImg').src = data.qrDataUrl;
      $('qrModalUri').value = data.uri;
      $('qrModal').classList.remove('hidden');
    } catch (err) {
      showToast(err.message || '生成二维码失败', true);
    }
  }

  async function renderMobileShareSelect() {
    const sel = $('mobileNodeSelect');
    const stage = $('mobileQrStage');
    const actions = $('mobileShareActions');

    if (state.nodes.length === 0) {
      sel.innerHTML = '<option value="">暂无节点</option>';
      stage.innerHTML = '<p class="empty-hint">还没有可用节点，请先在「一键部署 VPS」中完成部署。</p>';
      actions.classList.add('hidden');
      return;
    }

    sel.innerHTML = state.nodes
      .map((n) => `<option value="${escapeHtml(n.id)}"${n.id === state.selectedNodeId ? ' selected' : ''}>${escapeHtml(n.name)} (${escapeHtml(n.host)})</option>`)
      .join('');

    await loadMobileQr(sel.value);
  }

  async function loadMobileQr(nodeId) {
    const stage = $('mobileQrStage');
    const actions = $('mobileShareActions');
    if (!nodeId) return;
    try {
      const data = await api.getNodeShare(nodeId);
      state.currentShareData = data;
      stage.innerHTML = `<img src="${data.qrDataUrl}" alt="节点二维码" class="qr-img" />`;
      actions.classList.remove('hidden');
    } catch (err) {
      stage.innerHTML = `<p class="empty-hint">${escapeHtml(err.message || '加载失败')}</p>`;
      actions.classList.add('hidden');
    }
  }

  function resetDeploySteps() {
    document.querySelectorAll('#deployStepList li').forEach((li) => {
      li.className = '';
    });
    $('deployLog').textContent = '';
    $('deployResultBar').classList.add('hidden');
    $('deployProgressStatus').className = 'progress-status';
    $('deployProgressStatus').textContent = '进行中';
    $('deployProgressTitle').textContent = '正在自动配置服务器...';
  }

  function getDeployFormParams() {
    return {
      host: $('vpsHost').value.trim(),
      port: Number($('vpsPort').value) || 22,
      username: $('vpsUser').value.trim() || 'root',
      authType: state.authType,
      password: $('vpsPassword').value,
      privateKey: state.privateKeyContent,
      passphrase: $('vpsKeyPassphrase').value,
      name: $('vpsName').value.trim(),
      listenPort: Number($('advListenPort').value) || 0,
      sni: $('advSni').value
    };
  }

  async function refreshScannedKeys(selectPath = '') {
    const sel = $('sshKeySelect');
    const keys = await api.scanSshKeys();
    state.scannedKeys = keys;

    if (keys.length === 0) {
      sel.innerHTML = '<option value="">未在 ~/.ssh、下载、桌面发现私钥（可点击生成或浏览）</option>';
      state.privateKeyContent = '';
      state.currentPublicKey = '';
      $('copyPubKeyBtn').classList.add('hidden');
      $('keyHintText').classList.add('hidden');
      return;
    }

    sel.innerHTML = keys
      .map((k) => {
        const lock = k.encrypted ? ' [已加密]' : '';
        return `<option value="${escapeHtml(k.path)}">[${escapeHtml(k.source)}] ${escapeHtml(k.name)}${lock}</option>`;
      })
      .join('');

    const targetPath = selectPath && keys.some((k) => k.path === selectPath) ? selectPath : keys[0].path;
    sel.value = targetPath;
    await loadKeyFromPath(targetPath);
  }

  async function loadKeyFromPath(filePath) {
    if (!filePath) return;
    try {
      const info = await api.readSshKey(filePath);
      state.privateKeyContent = info.content;
      state.currentPublicKey = info.publicKey || '';
      $('copyPubKeyBtn').classList.toggle('hidden', !state.currentPublicKey);
      const hint = $('keyHintText');
      hint.textContent = info.encrypted
        ? `已载入加密私钥：${info.name}（请在上方填写私钥口令）`
        : `已自动载入私钥：${info.name}`;
      hint.classList.remove('hidden');
    } catch (err) {
      showToast(err.message || '读取私钥失败', true);
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function bindEvents() {
    // 导航切换
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('goDeployBtn').addEventListener('click', () => switchView('deploy'));

    // 连接 / 断开按钮
    $('connectBtn').addEventListener('click', async () => {
      const node = getSelectedNode();
      if (!node) {
        switchView('deploy');
        return;
      }
      try {
        if (state.proxyState.connected) {
          await api.disconnect();
          showToast('已断开连接并恢复系统网络');
        } else {
          await api.connect(node.id, state.settings.routeMode, state.settings.tunMode);
          showToast(`已连接至 ${node.name}`);
        }
      } catch (err) {
        showToast(err.message || '连接操作失败', true);
      }
    });

    // TUN 防泄露模式开关
    $('tunModeSwitch').addEventListener('change', async (e) => {
      const wantTun = e.target.checked;
      try {
        state.proxyState = await api.setTunMode(wantTun);
        state.settings.tunMode = wantTun;
        renderConnectStage();
        showToast(wantTun ? '已开启 TUN 防泄露模式（接管全系统 TCP/UDP/DNS）' : '已关闭 TUN 模式，切回系统代理模式');
      } catch (err) {
        e.target.checked = !wantTun;
        if (String(err.message || '').includes('ADMIN_REQUIRED')) {
          if (confirm('开启「TUN 防泄露模式」需要 Windows 管理员权限来创建虚拟网卡。是否立即以管理员身份重启软件？')) {
            await api.relaunchAsAdmin();
          }
        } else {
          showToast(err.message || '切换 TUN 模式失败', true);
        }
      }
    });

    $('elevateAdminBtn').addEventListener('click', async () => {
      await api.relaunchAsAdmin();
    });

    // 浏览器 WebRTC 防护开关
    $('webrtcGuardSwitch').addEventListener('change', async (e) => {
      const wantGuard = e.target.checked;
      try {
        state.webrtcGuard = await api.setWebRtcGuard(wantGuard);
        e.target.checked = Boolean(state.webrtcGuard.enabled);
        showToast(
          wantGuard
            ? '已开启 Chrome / Edge WebRTC 防泄露策略，请重启浏览器生效'
            : '已恢复浏览器默认 WebRTC 设置（重启浏览器生效）'
        );
      } catch (err) {
        e.target.checked = !wantGuard;
        showToast(err.message || '设置 WebRTC 防护失败', true);
      }
    });

    // 分流模式切换
    document.querySelectorAll('.connect-controls .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.mode;
        state.settings.routeMode = mode;
        try {
          state.proxyState = await api.switchRouteMode(mode);
          renderConnectStage();
          showToast(mode === 'smart' ? '已切换为智能分流（国内直连）' : '已切换为全局代理模式');
        } catch (err) {
          showToast(err.message || '切换模式失败', true);
        }
      });
    });

    // 节点列表点击委托
    $('nodeList').addEventListener('click', async (e) => {
      const row = e.target.closest('.node-row');
      if (!row) return;
      const id = row.dataset.id;
      const actionEl = e.target.closest('[data-action]');
      const action = actionEl?.dataset.action;

      if (action === 'qr') {
        e.stopPropagation();
        return openQrModal(id);
      }

      if (action === 'rename') {
        e.stopPropagation();
        const node = state.nodes.find((n) => n.id === id);
        state.renamingNodeId = id;
        $('renameInput').value = node?.name || '';
        $('renameModal').classList.remove('hidden');
        $('renameInput').focus();
        return;
      }

      if (action === 'delete') {
        e.stopPropagation();
        const node = state.nodes.find((n) => n.id === id);
        if (!confirm(`确定删除节点「${node?.name || id}」吗？（仅从本软件移除，不会影响你 VPS 上的其他数据）`)) {
          return;
        }
        const res = await api.deleteNode(id);
        state.nodes = res.nodes;
        state.selectedNodeId = res.selectedNodeId;
        renderNodeList();
        renderConnectStage();
        showToast('已删除节点');
        return;
      }

      if (action === 'ping') {
        e.stopPropagation();
        state.latencies[id] = 'testing';
        renderNodeList();
        const res = await api.pingNode(id);
        state.latencies[id] = res.latency;
        renderNodeList();
        renderConnectStage();
        return;
      }

      // 选中节点
      state.selectedNodeId = id;
      await api.selectNode(id);
      renderNodeList();
      renderConnectStage();
      if (state.proxyState.connected && state.proxyState.nodeId !== id) {
        try {
          await api.connect(id, state.settings.routeMode);
          const n = state.nodes.find((x) => x.id === id);
          showToast(`已切换节点至 ${n?.name || ''}`);
        } catch (err) {
          showToast(err.message || '切换节点失败', true);
        }
      }
    });

    // 全部测速
    $('pingAllBtn').addEventListener('click', async () => {
      if (state.nodes.length === 0) return;
      state.nodes.forEach((n) => (state.latencies[n.id] = 'testing'));
      renderNodeList();
      const results = await api.pingAllNodes();
      results.forEach((r) => (state.latencies[r.id] = r.latency));
      renderNodeList();
      renderConnectStage();
      showToast('全部节点延迟检测完成');
    });

    // 智能粘贴识别
    const applySmartParse = async () => {
      const raw = $('smartPasteInput').value.trim();
      if (!raw) return;
      const parsed = await api.parseVpsText(raw);
      if (parsed.host) $('vpsHost').value = parsed.host;
      if (parsed.port) $('vpsPort').value = parsed.port;
      if (parsed.username) $('vpsUser').value = parsed.username;
      if (parsed.password) $('vpsPassword').value = parsed.password;
      if (parsed.name && !$('vpsName').value.trim()) $('vpsName').value = parsed.name;
      if (parsed.host || parsed.password) {
        showToast('已自动识别并填入服务器参数');
      } else {
        showToast('未识别到 IP 或密码，请手动填写下方表单', true);
      }
    };
    $('parsePasteBtn').addEventListener('click', applySmartParse);
    $('smartPasteInput').addEventListener('paste', () => setTimeout(applySmartParse, 50));

    // 登录方式切换
    document.querySelectorAll('#authTypeSwitch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.authType = btn.dataset.auth;
        document.querySelectorAll('#authTypeSwitch .seg-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        $('passwordFieldWrap').classList.toggle('hidden', state.authType !== 'password');
        $('keyFieldWrap').classList.toggle('hidden', state.authType !== 'key');
        if (state.authType === 'key') {
          refreshScannedKeys();
        }
      });
    });

    $('recheckTunBtn').addEventListener('click', async () => {
      const adapters = await api.checkTunConflicts();
      state.proxyState.conflictAdapters = adapters;
      renderConflictBanner();
      showToast(adapters.length === 0 ? '未检测到冲突的虚拟网卡，可以正常连接！' : `仍检测到 ${adapters.join(', ')} 正在运行`, adapters.length > 0);
    });

    $('togglePwdBtn').addEventListener('click', () => {
      const inp = $('vpsPassword');
      const showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      $('togglePwdBtn').textContent = showing ? '显示' : '隐藏';
    });

    $('sshKeySelect').addEventListener('change', (e) => loadKeyFromPath(e.target.value));

    $('scanKeysBtn').addEventListener('click', async () => {
      await refreshScannedKeys();
      showToast(state.scannedKeys.length > 0 ? `共检索到 ${state.scannedKeys.length} 个本地私钥` : '未发现本地私钥，可点击「生成新密钥」');
    });

    $('pickKeyBtn').addEventListener('click', async () => {
      try {
        const picked = await api.pickKeyFile();
        if (picked) {
          state.privateKeyContent = picked.content;
          state.currentPublicKey = picked.publicKey || '';
          const sel = $('sshKeySelect');
          if (!Array.from(sel.options).some((o) => o.value === picked.path)) {
            const opt = document.createElement('option');
            opt.value = picked.path;
            opt.textContent = `[手动选择] ${picked.name}`;
            sel.prepend(opt);
          }
          sel.value = picked.path;
          $('copyPubKeyBtn').classList.toggle('hidden', !state.currentPublicKey);
          const hint = $('keyHintText');
          hint.textContent = `已载入私钥：${picked.name}`;
          hint.classList.remove('hidden');
          showToast(`已载入密钥：${picked.name}`);
        }
      } catch (err) {
        showToast(err.message || '载入私钥失败', true);
      }
    });

    $('genKeyBtn').addEventListener('click', async () => {
      try {
        const gen = await api.generateSshKey();
        await refreshScannedKeys(gen.path);
        state.privateKeyContent = gen.privateKey;
        state.currentPublicKey = gen.publicKey;
        await api.copyText(gen.publicKey);
        $('copyPubKeyBtn').classList.remove('hidden');
        const hint = $('keyHintText');
        hint.textContent = `已生成 ${gen.name} 并保存至 ~/.ssh，公钥已自动复制到剪贴板！`;
        hint.classList.remove('hidden');
        showToast('已生成新 Ed25519 密钥对，公钥已自动复制！');
      } catch (err) {
        showToast(err.message || '生成密钥失败', true);
      }
    });

    $('copyPubKeyBtn').addEventListener('click', async () => {
      if (!state.currentPublicKey) return;
      await api.copyText(state.currentPublicKey);
      showToast('已复制 SSH 公钥，可直接粘贴到 VPS 服务商后台');
    });

    // 测试 SSH
    $('testSshBtn').addEventListener('click', async () => {
      const params = getDeployFormParams();
      if (!params.host) return showToast('请先填写服务器 IP 地址', true);
      $('testSshBtn').disabled = true;
      $('testSshBtn').textContent = '测试中...';
      try {
        const res = await api.testSsh(params);
        showToast(`SSH 连接正常：${res.os}`);
      } catch (err) {
        showToast(err.message || 'SSH 测试失败', true);
      } finally {
        $('testSshBtn').disabled = false;
        $('testSshBtn').textContent = '先测试 SSH';
      }
    });

    // 一键部署提交
    $('deployForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.deploying) return;
      const params = getDeployFormParams();
      if (!params.host) return showToast('请填写服务器 IP 地址', true);
      if (params.authType === 'password' && !params.password) return showToast('请填写 SSH 登录密码', true);
      if (params.authType === 'key' && !params.privateKey) return showToast('请选择 SSH 私钥文件', true);

      state.deploying = true;
      $('startDeployBtn').disabled = true;
      $('startDeployBtn').textContent = '部署中...';
      $('deployProgress').classList.remove('hidden');
      resetDeploySteps();
      $('deployProgress').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

      try {
        const res = await api.startDeploy(params);
        state.nodes = res.nodes;
        state.selectedNodeId = res.selectedNodeId;
        state.lastDeployedNodeId = res.node.id;

        $('deployProgressTitle').textContent = '部署成功，节点已就绪';
        $('deployProgressStatus').textContent = '全部完成';
        $('deployResultText').textContent = `${res.node.name}（${res.node.host}:${res.node.port}）已自动保存`;
        $('deployResultBar').classList.remove('hidden');

        // 清空密码框，保护隐私
        $('vpsPassword').value = '';
        renderNodeList();
        renderConnectStage();
        showToast('VPS 节点部署成功！');
      } catch (err) {
        $('deployProgressTitle').textContent = '部署未完成';
        $('deployProgressStatus').textContent = '出错';
        $('deployProgressStatus').classList.add('error');
        $('logDisclosure').open = true;
        showToast(err.message || '部署失败，请查看日志', true);
      } finally {
        state.deploying = false;
        $('startDeployBtn').disabled = false;
        $('startDeployBtn').textContent = '开始一键部署';
      }
    });

    // 部署完成后快捷按钮
    $('resultConnectBtn').addEventListener('click', async () => {
      switchView('home');
      if (state.lastDeployedNodeId) {
        try {
          await api.connect(state.lastDeployedNodeId, state.settings.routeMode);
          showToast('已连接至新部署的节点！');
        } catch (err) {
          showToast(err.message || '连接失败', true);
        }
      }
    });
    $('resultQrBtn').addEventListener('click', () => {
      if (state.lastDeployedNodeId) openQrModal(state.lastDeployedNodeId);
    });

    // 手机页切换节点 & 复制
    $('mobileNodeSelect').addEventListener('change', (e) => loadMobileQr(e.target.value));
    $('mobileCopyUriBtn').addEventListener('click', async () => {
      if (!state.currentShareData) return;
      await api.copyText(state.currentShareData.uri);
      showToast('已复制 VLESS 节点链接');
    });
    $('mobileCopyJsonBtn').addEventListener('click', async () => {
      if (!state.currentShareData) return;
      await api.copyText(state.currentShareData.singboxJson);
      showToast('已复制 sing-box JSON 配置');
    });

    // 弹窗复制
    $('qrModalCopyUri').addEventListener('click', async () => {
      if (!state.currentShareData) return;
      await api.copyText(state.currentShareData.uri);
      showToast('已复制节点链接');
    });
    $('qrModalCopyJson').addEventListener('click', async () => {
      if (!state.currentShareData) return;
      await api.copyText(state.currentShareData.singboxJson);
      showToast('已复制 sing-box 配置');
    });

    // 导入链接弹窗
    $('openImportBtn').addEventListener('click', () => {
      $('importUriInput').value = '';
      $('importModal').classList.remove('hidden');
      $('importUriInput').focus();
    });
    $('confirmImportBtn').addEventListener('click', async () => {
      const uri = $('importUriInput').value.trim();
      if (!uri) return showToast('请粘贴 vless:// 链接', true);
      try {
        const res = await api.importVless(uri);
        state.nodes = res.nodes;
        state.selectedNodeId = res.selectedNodeId;
        $('importModal').classList.add('hidden');
        renderNodeList();
        renderConnectStage();
        showToast(`已导入节点：${res.node.name}`);
      } catch (err) {
        showToast(err.message || '导入失败', true);
      }
    });

    // 重命名弹窗
    $('confirmRenameBtn').addEventListener('click', async () => {
      const name = $('renameInput').value.trim();
      if (!name || !state.renamingNodeId) return;
      try {
        const updated = await api.renameNode(state.renamingNodeId, name);
        const idx = state.nodes.findIndex((n) => n.id === updated.id);
        if (idx !== -1) state.nodes[idx] = updated;
        $('renameModal').classList.add('hidden');
        renderNodeList();
        renderConnectStage();
        showToast('节点名称已更新');
      } catch (err) {
        showToast(err.message || '重命名失败', true);
      }
    });

    // 设置弹窗
    $('openSettingsBtn').addEventListener('click', () => {
      $('settingTray').checked = Boolean(state.settings.minimizeToTray);
      $('settingPort').value = state.settings.localPort || 17890;
      $('settingsModal').classList.remove('hidden');
    });
    $('saveSettingsBtn').addEventListener('click', async () => {
      const localPort = Number($('settingPort').value) || 17890;
      const minimizeToTray = $('settingTray').checked;
      state.settings = await api.updateSettings({ localPort, minimizeToTray });
      $('settingsModal').classList.add('hidden');
      showToast('设置已保存');
    });
    $('resetProxyBtn').addEventListener('click', async () => {
      await api.resetSystemProxy();
      showToast('已重置 Windows 系统代理，网络已恢复直连');
    });

    // 通用关闭弹窗
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // 监听主进程实时事件
    api.onDeployEvent((ev) => {
      if (ev.type === 'step') {
        const li = document.querySelector(`#deployStepList li[data-step="${ev.step}"]`);
        if (li) {
          li.className = ev.status;
        }
        if (ev.message) {
          $('deployProgressTitle').textContent = ev.message;
        }
      } else if (ev.type === 'log') {
        const logEl = $('deployLog');
        logEl.textContent += `${ev.line}\n`;
        logEl.scrollTop = logEl.scrollHeight;
      }
    });

    api.onProxyStatus((nextState) => {
      state.proxyState = nextState;
      renderConnectStage();
      renderNodeList();
    });
  }

  async function init() {
    bindEvents();
    const initData = await api.getInitState();
    state.nodes = initData.nodes || [];
    state.selectedNodeId = initData.selectedNodeId;
    state.settings = initData.settings || state.settings;
    state.proxyState = initData.proxyState || state.proxyState;
    state.isAdmin = Boolean(initData.isAdmin);
    state.webrtcGuard = initData.webrtcGuard || { enabled: false, browsers: [] };
    $('appVersionText').textContent = `NodeSwift v${initData.appVersion || '1.2.0'}`;

    renderConnectStage();
    renderNodeList();
  }

  init();
})();
