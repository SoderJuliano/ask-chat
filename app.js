// app.js — Ask-Chat // Controle remoto multi-máquina e multi-sessão do Helper Node via Conta Google.
// Compatível diretamente com sessões do Helper Node já abertas no PC (sem códigos extras).

(function () {
  'use strict';

  const ABLY_KEY_URL = 'https://abra-api.top/notifications/retrieve?key=YXNrLWNoYXQtYXBpa2V5LWhlbHBlci1ub2Rl';
  const STORAGE_ACCOUNT = 'askchat_google_account_v2';
  const STORAGE_CLIENT_ID = 'askchat_google_client_id_v1';
  const STORAGE_THEME = 'askchat_theme_v2';

  const Icons = window.AskIcons;
  const Md = window.AskMarkdown;
  const esc = Md.escapeHtml;

  const clientDevice = Icons.detectClientDevice();
  const viewerId = `viewer-${Math.random().toString(36).slice(2, 10)}`;

  // Estado global
  let currentAccount = null; // { email, name, picture, authMethod }
  let ablyClient = null;
  let channel = null;

  const onlineSessions = new Map(); // sessionId -> presence data
  let selectedSessionId = null;
  let currentSnapshot = null;
  let cachedConversations = [];
  const cachedHardwareByMachine = new Map();
  let userScrolledUp = false;

  // Preserva blocos abertos pelo usuário durante atualizações de streaming
  const expandedThoughts = new Set();
  const expandedToolsCards = new Set();
  const expandedToolItems = new Set();

  // DOM
  const $ = (id) => document.getElementById(id);
  const authScreen = $('authScreen');
  const appShell = $('appShell');
  const gisReadyBlock = $('gisReadyBlock');
  const gisSetupBlock = $('gisSetupBlock');
  const gisButtonWrap = $('gisButtonWrap');
  const accountLoginForm = $('accountLoginForm');
  const googleEmailInput = $('googleEmailInput');
  const googleClientIdInput = $('googleClientIdInput');
  const btnSaveClientId = $('btnSaveClientId');
  const authDevicePreview = $('authDevicePreview');

  const sideDrawer = $('sideDrawer');
  const drawerBackdrop = $('drawerBackdrop');
  const btnOpenDrawer = $('btnOpenDrawer');
  const btnCloseDrawer = $('btnCloseDrawer');
  const machinesCount = $('machinesCount');
  const machinesList = $('machinesList');
  const btnNewChat = $('btnNewChat');
  const convSearchInput = $('convSearchInput');
  const conversationsList = $('conversationsList');
  const accountAvatar = $('accountAvatar');
  const accountName = $('accountName');
  const accountEmail = $('accountEmail');
  const btnThemeToggle = $('btnThemeToggle');
  const btnLogout = $('btnLogout');

  const btnTopbarHardware = $('btnTopbarHardware');
  const topbarDeviceIcon = $('topbarDeviceIcon');
  const topbarMachineTitle = $('topbarMachineTitle');
  const topbarMachineSub = $('topbarMachineSub');
  const btnHardwareDetails = $('btnHardwareDetails');
  const connBadge = $('connBadge');
  const connText = $('connText');
  const btnRefreshSession = $('btnRefreshSession');

  const activeConversationTitle = $('activeConversationTitle');
  const contextMetaChips = $('contextMetaChips');
  const mobileSessionsBar = $('mobileSessionsBar');
  const liveStatusBanner = $('liveStatusBanner');
  const liveStatusText = $('liveStatusText');
  const messagesViewport = $('messagesViewport');
  const btnScrollBottom = $('btnScrollBottom');

  const remoteComposer = $('remoteComposer');
  const remotePromptInput = $('remotePromptInput');
  const btnSendPrompt = $('btnSendPrompt');
  const btnStopAi = $('btnStopAi');

  const hardwareModal = $('hardwareModal');
  const hwModalIcon = $('hwModalIcon');
  const hwModalTitle = $('hwModalTitle');
  const hwModalSubtitle = $('hwModalSubtitle');
  const hwModalBody = $('hwModalBody');
  const btnCloseHwModal = $('btnCloseHwModal');

  // ================= ÍCONES ESTÁTICOS =================
  function mountStaticIcons() {
    $('authShieldIcon').innerHTML = Icons.shield(19);
    $('btnOpenDrawer').innerHTML = Icons.menu(19);
    $('btnCloseDrawer').innerHTML = Icons.x(18);
    $('btnNewChatIcon').innerHTML = Icons.plus(13);
    $('convSearchIcon').innerHTML = Icons.search(14);
    $('btnHardwareIcon').innerHTML = Icons.cpu(15);
    $('btnRefreshSession').innerHTML = Icons.refresh(16);
    $('btnScrollBottomIcon').innerHTML = Icons.arrowDown(14);
    $('btnSendPrompt').innerHTML = Icons.send(16);
    $('btnStopAi').innerHTML = `${Icons.stop(12)}<span>Parar</span>`;
    $('btnCloseHwModal').innerHTML = Icons.x(18);
    $('btnLogout').innerHTML = `${Icons.logout(14)}<span>Sair</span>`;

    if (authDevicePreview) {
      authDevicePreview.innerHTML = `${Icons.deviceIcon(clientDevice.deviceType, 15)}<span>Este aparelho: <strong>${esc(clientDevice.deviceName)}</strong></span>`;
    }
  }

  // ================= TEMA =================
  function applyTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', t);
    localStorage.setItem(STORAGE_THEME, t);
    if (btnThemeToggle) {
      btnThemeToggle.innerHTML = t === 'dark'
        ? `${Icons.sun(14)}<span>Claro</span>`
        : `${Icons.moon(14)}<span>Escuro</span>`;
    }
  }

  btnThemeToggle?.addEventListener('click', () => {
    const next = document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  // ================= DRAWER MOBILE =================
  function openDrawer() {
    sideDrawer?.classList.add('open');
    drawerBackdrop?.classList.add('open');
  }
  function closeDrawer() {
    sideDrawer?.classList.remove('open');
    drawerBackdrop?.classList.remove('open');
  }
  btnOpenDrawer?.addEventListener('click', openDrawer);
  btnCloseDrawer?.addEventListener('click', closeDrawer);
  drawerBackdrop?.addEventListener('click', closeDrawer);

  // ================= CANAL DA CONTA GOOGLE =================
  async function deriveChannelName(email) {
    const normalized = String(email || '').trim().toLowerCase();
    const data = new TextEncoder().encode(`helper-node-google-mirror-v1|${normalized}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32);
    return `hngm:${hex}`;
  }

  // ================= GOOGLE IDENTITY SERVICES (OAUTH REAL) =================
  function getConfiguredClientId() {
    const urlParam = new URLSearchParams(window.location.search).get('client_id');
    if (urlParam && urlParam.includes('.apps.googleusercontent.com')) {
      localStorage.setItem(STORAGE_CLIENT_ID, urlParam.trim());
    }
    const cfg = (window.ASKCHAT_CONFIG && window.ASKCHAT_CONFIG.GOOGLE_CLIENT_ID) || '';
    const saved = localStorage.getItem(STORAGE_CLIENT_ID) || '';
    return (cfg || saved).trim();
  }

  function decodeJwtPayload(token) {
    try {
      const part = token.split('.')[1];
      const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(
        atob(base64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
      );
      return JSON.parse(json);
    } catch (_) {
      return null;
    }
  }

  function initGoogleIdentityButton() {
    const clientId = getConfiguredClientId();
    if (googleClientIdInput && clientId) googleClientIdInput.value = clientId;

    if (!clientId) {
      if (gisReadyBlock) gisReadyBlock.hidden = true;
      if (gisSetupBlock) gisSetupBlock.hidden = false;
      return;
    }

    if (gisReadyBlock) gisReadyBlock.hidden = false;
    if (gisSetupBlock) gisSetupBlock.hidden = true;

    if (!window.google?.accounts?.id || !gisButtonWrap) return;
    try {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => {
          const payload = decodeJwtPayload(response && response.credential);
          if (payload && payload.email) {
            completeAccountSignIn({
              email: payload.email.trim().toLowerCase(),
              name: payload.name || payload.email.split('@')[0],
              picture: payload.picture || '',
              authMethod: 'google-oauth',
            });
          }
        },
      });
      gisButtonWrap.innerHTML = '';
      window.google.accounts.id.renderButton(gisButtonWrap, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        width: 340,
      });
    } catch (e) {
      console.warn('[AskChat] GIS aviso:', e.message);
    }
  }

  btnSaveClientId?.addEventListener('click', () => {
    const val = (googleClientIdInput?.value || '').trim();
    if (!val) return;
    localStorage.setItem(STORAGE_CLIENT_ID, val);
    initGoogleIdentityButton();
  });

  // ================= LOGIN / LOGOUT =================
  function loadSavedAccount() {
    try {
      const raw = localStorage.getItem(STORAGE_ACCOUNT) || localStorage.getItem('askchat_google_account_v1');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.email && parsed.email.includes('@')) return parsed;
    } catch (_) {}
    return null;
  }

  function completeAccountSignIn(acc) {
    currentAccount = {
      email: acc.email.trim().toLowerCase(),
      name: (acc.name || acc.email.split('@')[0]).trim(),
      picture: acc.picture || '',
      authMethod: acc.authMethod || 'google-oauth',
    };
    localStorage.setItem(STORAGE_ACCOUNT, JSON.stringify(currentAccount));
    renderAccountUi();
    authScreen.hidden = true;
    appShell.hidden = false;
    connectToAbly();
  }

  function renderAccountUi() {
    if (!currentAccount) return;
    accountName.textContent = currentAccount.name;
    accountEmail.textContent = currentAccount.email;
    if (currentAccount.picture) {
      accountAvatar.innerHTML = `<img src="${esc(currentAccount.picture)}" alt="Avatar">`;
    } else {
      accountAvatar.textContent = currentAccount.name.charAt(0).toUpperCase();
    }
  }

  accountLoginForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = (googleEmailInput.value || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    completeAccountSignIn({ email, name: email.split('@')[0], authMethod: 'account-email' });
  });

  btnLogout?.addEventListener('click', async () => {
    closeDrawer();
    await disconnectAbly();
    localStorage.removeItem(STORAGE_ACCOUNT);
    localStorage.removeItem('askchat_google_account_v1');
    currentAccount = null;
    onlineSessions.clear();
    cachedConversations = [];
    selectedSessionId = null;
    currentSnapshot = null;
    appShell.hidden = true;
    authScreen.hidden = false;
    initGoogleIdentityButton();
  });

  // ================= CLASSIFICAÇÃO FALLBACK PARA PCs AINDA NA VERSÃO ANTERIOR =================
  function inferDeviceMeta(sess) {
    const hostname = String(sess.hostname || 'Computador');
    const cpu = String(sess.cpuModel || '').toLowerCase();
    const hostLower = hostname.toLowerCase();
    const plat = String(sess.platform || '').toLowerCase();

    let deviceType = sess.deviceType || '';
    if (!deviceType) {
      if (/\b(xeon|epyc|server|srv|homelab|nas|proxmox|node)\b/.test(cpu + ' ' + hostLower)) {
        deviceType = 'server';
      } else if (/\b(lenovo|laptop|notebook|thinkpad|ideapad|yoga|macbook|xps|air|pro)\b/.test(hostLower) || plat === 'darwin') {
        deviceType = 'laptop';
      } else {
        deviceType = 'desktop';
      }
    }

    const typeLabels = { server: 'Servidor', laptop: 'Laptop', phone: 'Smartphone', desktop: 'Desktop' };
    const deviceTypeLabel = sess.deviceTypeLabel || typeLabels[deviceType] || 'Desktop';
    const friendlyName = sess.friendlyName || hostname;
    const osUser = sess.osUser || '';
    const machineId = sess.machineId || hostname;

    return {
      machineId,
      hostname,
      osUser,
      deviceType,
      deviceTypeLabel,
      friendlyName,
      cpuModel: sess.cpuModel || '',
      osName: sess.osName || (plat === 'win32' ? 'Windows' : plat === 'linux' ? 'Linux' : plat === 'darwin' ? 'macOS' : plat),
      aiModel: sess.aiModel || sess.model || '',
    };
  }

  // ================= ABLY REALTIME =================
  function setConnState(state, label) {
    connBadge.className = `conn-badge state-${state}`;
    connText.textContent = label;
  }

  async function fetchAblyKey() {
    try {
      const resp = await fetch(ABLY_KEY_URL);
      if (!resp.ok) return null;
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) {
        const last = data[data.length - 1];
        if (last && last.content && last.content.includes('.')) return last.content.trim();
      }
    } catch (e) {
      console.error('[AskChat] Falha chave Ably:', e.message);
    }
    return null;
  }

  async function disconnectAbly() {
    try { if (channel) await channel.presence.leave(); } catch (_) {}
    try { if (channel) channel.unsubscribe(); } catch (_) {}
    try { if (ablyClient) ablyClient.close(); } catch (_) {}
    channel = null;
    ablyClient = null;
  }

  async function connectToAbly() {
    if (!currentAccount?.email) return;
    await disconnectAbly();
    setConnState('connecting', 'Conectando');

    const apiKey = await fetchAblyKey();
    if (!apiKey || typeof window.Ably === 'undefined') {
      setConnState('offline', 'Indisponível');
      return;
    }

    const channelName = await deriveChannelName(currentAccount.email);
    ablyClient = new window.Ably.Realtime({
      key: apiKey,
      clientId: viewerId,
      autoConnect: true,
      echoMessages: false,
    });

    ablyClient.connection.on('connected', () => {
      setConnState('online', 'Online');
      sendViewerCmd({ type: 'ping-sessions' });
      if (selectedSessionId) refreshSelectedSession();
    });
    ablyClient.connection.on('disconnected', () => setConnState('connecting', 'Reconectando'));
    ablyClient.connection.on('failed', () => setConnState('offline', 'Offline'));

    channel = ablyClient.channels.get(channelName);
    await channel.attach();

    channel.presence.subscribe((member) => {
      if (!member?.data || member.data.role !== 'session' || !member.data.sessionId) return;
      const sid = member.data.sessionId;
      if (member.action === 'leave') {
        onlineSessions.delete(sid);
        if (selectedSessionId === sid) {
          selectedSessionId = null;
          currentSnapshot = null;
          autoSelectSession();
        }
      } else {
        onlineSessions.set(sid, member.data);
        if (!selectedSessionId) {
          selectSession(sid);
        }
      }
      renderMachinesSidebar();
      renderMobileSessionsBar();
      updateTopbar();
    });

    channel.subscribe('session-snapshot', (msg) => {
      const snap = msg && msg.data;
      if (!snap || !snap.sessionId) return;
      if (snap.hardware) {
        const mid = snap.machineId || snap.hostname || snap.sessionId;
        cachedHardwareByMachine.set(mid, snap.hardware);
      }
      if (snap.sessionId !== selectedSessionId) return;
      currentSnapshot = snap;
      renderSnapshot(snap);
    });

    channel.subscribe('conversations-list', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      cachedConversations = Array.isArray(data.items) ? data.items : [];
      renderConversationsList();
    });

    channel.subscribe('hardware-details', (msg) => {
      const data = msg && msg.data;
      if (!data || !data.hardware) return;
      const mid = data.hardware.machineId || data.hardware.hostname;
      if (mid) cachedHardwareByMachine.set(mid, data.hardware);
      if (!hardwareModal.hidden) {
        renderHardwareModalContent(data.hardware, getSelectedSession());
      }
    });

    await channel.presence.enter({
      role: 'viewer',
      email: currentAccount.email,
      deviceName: clientDevice.deviceName,
      deviceType: clientDevice.deviceType,
    });

    try {
      const members = await channel.presence.get();
      onlineSessions.clear();
      (members || []).forEach((m) => {
        if (m?.data?.role === 'session' && m.data.sessionId) {
          onlineSessions.set(m.data.sessionId, m.data);
        }
      });
      renderMachinesSidebar();
      renderMobileSessionsBar();
      autoSelectSession();
    } catch (e) {
      console.warn('[AskChat] presence.get falhou:', e.message);
    }
  }

  function sendViewerCmd(payload) {
    if (!channel) return;
    channel.publish('viewer-cmd', {
      ...payload,
      viewerId,
      sentAt: Date.now(),
    }).catch(() => {});
  }

  // ================= EQUIPAMENTOS & SESSÕES =================
  function getMachineGroups() {
    const groups = new Map();
    for (const sess of onlineSessions.values()) {
      const meta = inferDeviceMeta(sess);
      if (!groups.has(meta.machineId)) {
        groups.set(meta.machineId, { ...meta, sessions: [] });
      }
      groups.get(meta.machineId).sessions.push(sess);
    }

    const list = Array.from(groups.values());
    list.forEach((g) => {
      g.sessions.sort((a, b) => (a.sessionNumber || 99) - (b.sessionNumber || 99));
    });
    list.sort((a, b) => a.friendlyName.localeCompare(b.friendlyName));
    return list;
  }

  function getSelectedSession() {
    return selectedSessionId ? onlineSessions.get(selectedSessionId) || null : null;
  }

  function autoSelectSession() {
    const groups = getMachineGroups();
    if (groups.length === 0) {
      selectedSessionId = null;
      currentSnapshot = null;
      cachedConversations = [];
      renderNoSessionsStage();
      renderConversationsList();
      updateTopbar();
      updateComposerState();
      return;
    }
    selectSession(groups[0].sessions[0].sessionId);
  }

  function selectSession(sessionId) {
    const sess = onlineSessions.get(sessionId);
    if (!sess) return;

    if (selectedSessionId && selectedSessionId !== sessionId) {
      sendViewerCmd({ type: 'unselect-session', targetSessionId: selectedSessionId });
    }

    selectedSessionId = sessionId;
    currentSnapshot = null;
    cachedConversations = [];
    userScrolledUp = false;

    renderMachinesSidebar();
    renderMobileSessionsBar();
    updateTopbar();
    updateComposerState();
    renderLoadingStage(sess);

    sendViewerCmd({ type: 'select-session', targetSessionId: sessionId });
    sendViewerCmd({ type: 'list-conversations', targetSessionId: sessionId });
    sendViewerCmd({ type: 'get-hardware', targetSessionId: sessionId });
  }

  function refreshSelectedSession() {
    if (!selectedSessionId) return;
    sendViewerCmd({ type: 'refresh', targetSessionId: selectedSessionId });
    sendViewerCmd({ type: 'list-conversations', targetSessionId: selectedSessionId });
    sendViewerCmd({ type: 'get-hardware', targetSessionId: selectedSessionId });
  }

  // ================= RENDER: SIDEBAR & MOBILE BAR =================
  function renderMachinesSidebar() {
    const groups = getMachineGroups();
    machinesCount.textContent = String(groups.length);

    if (groups.length === 0) {
      machinesList.innerHTML = `<div class="sidebar-empty">Nenhum computador online em <strong>${esc(currentAccount?.email || '')}</strong></div>`;
      return;
    }

    machinesList.innerHTML = '';
    groups.forEach((g) => {
      const hasActive = g.sessions.some((s) => s.sessionId === selectedSessionId);
      const card = document.createElement('div');
      card.className = `machine-card${hasActive ? ' has-active' : ''}`;

      const subParts = [g.hostname, g.osUser, g.osName].filter(Boolean);
      const head = document.createElement('div');
      head.className = 'machine-card-head';
      head.innerHTML = `
        <div class="machine-icon-box" title="${esc(g.deviceTypeLabel)}">${Icons.deviceIcon(g.deviceType, 16)}</div>
        <div class="machine-card-meta">
          <div class="machine-card-name" title="${esc(g.friendlyName)}">${esc(g.friendlyName)}</div>
          <div class="machine-card-sub" title="${esc(subParts.join(' • '))}">${esc(subParts.join(' • '))}</div>
        </div>
        <button type="button" class="machine-hw-btn" title="Detalhes do hardware">${Icons.cpu(14)}</button>
      `;

      head.querySelector('.machine-hw-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        openHardwareModalForSession(g.sessions[0]);
      });

      const list = document.createElement('div');
      list.className = 'machine-sessions';

      g.sessions.forEach((sess) => {
        const isActive = sess.sessionId === selectedSessionId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'session-item' + (isActive ? ' active' : '') + (sess.isBusy ? ' busy' : '');

        const preview = (Array.isArray(sess.projects) && sess.projects[0]) || sess.conversationTitle || 'Pronta';
        btn.innerHTML = `
          <span class="session-dot"></span>
          <div class="session-item-info">
            <div class="session-item-top">
              <span>${esc(sess.label || `Sessão ${sess.sessionNumber}`)}</span>
            </div>
            <div class="session-item-sub">${esc(preview)}</div>
          </div>
        `;
        btn.addEventListener('click', () => {
          selectSession(sess.sessionId);
          closeDrawer();
        });
        list.appendChild(btn);
      });

      card.appendChild(head);
      card.appendChild(list);
      machinesList.appendChild(card);
    });
  }

  function renderMobileSessionsBar() {
    const groups = getMachineGroups();
    if (groups.length === 0) {
      mobileSessionsBar.innerHTML = '';
      return;
    }
    mobileSessionsBar.innerHTML = '';
    groups.forEach((g) => {
      g.sessions.forEach((sess) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `m-sess-pill${sess.sessionId === selectedSessionId ? ' active' : ''}`;
        const shortName = g.friendlyName.length > 18 ? g.friendlyName.slice(0, 17) + '…' : g.friendlyName;
        btn.innerHTML = `${Icons.deviceIcon(g.deviceType, 13)}<span>${esc(shortName)} · S${sess.sessionNumber || 1}</span>`;
        btn.addEventListener('click', () => selectSession(sess.sessionId));
        mobileSessionsBar.appendChild(btn);
      });
    });
  }

  function updateTopbar() {
    const sess = getSelectedSession();
    if (!sess) {
      topbarDeviceIcon.innerHTML = Icons.desktop(17);
      topbarMachineTitle.textContent = 'Helper Node';
      topbarMachineSub.textContent = 'Nenhum computador online';
      btnTopbarHardware.disabled = true;
      btnHardwareDetails.disabled = true;
      activeConversationTitle.textContent = 'Nenhuma sessão selecionada';
      contextMetaChips.innerHTML = '';
      return;
    }

    const meta = inferDeviceMeta(sess);
    const snap = currentSnapshot && currentSnapshot.sessionId === sess.sessionId ? currentSnapshot : null;
    topbarDeviceIcon.innerHTML = Icons.deviceIcon(meta.deviceType, 17);
    topbarMachineTitle.textContent = `${meta.friendlyName} • ${sess.label || `Sessão ${sess.sessionNumber}`}`;
    const subParts = [meta.hostname, meta.osUser ? `usuário: ${meta.osUser}` : '', meta.deviceTypeLabel].filter(Boolean);
    topbarMachineSub.textContent = subParts.join(' • ');

    btnTopbarHardware.disabled = false;
    btnHardwareDetails.disabled = false;

    activeConversationTitle.textContent = (snap && snap.conversationTitle) || sess.conversationTitle || 'Novo chat';

    const chips = [];
    const projects = (snap && snap.projects) || sess.projects || [];
    if (projects.length > 0) {
      chips.push(`<span class="meta-chip">${Icons.folder(12)}<span>${esc(projects[0])}</span></span>`);
    }
    const model = (snap && snap.model) || meta.aiModel || '';
    if (model) {
      chips.push(`<span class="meta-chip">${esc(model)}</span>`);
    }
    contextMetaChips.innerHTML = chips.join('');
  }

  // ================= RENDER: CONVERSAS =================
  function formatRelativeTime(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
      if (diffMin < 1) return 'agora';
      if (diffMin < 60) return `${diffMin} min atrás`;
      const diffH = Math.floor(diffMin / 60);
      if (diffH < 24) return `${diffH}h atrás`;
      return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function renderConversationsList() {
    const sess = getSelectedSession();
    btnNewChat.disabled = !sess;

    if (!sess) {
      conversationsList.innerHTML = '<div class="sidebar-empty">Selecione uma sessão online</div>';
      return;
    }

    const q = (convSearchInput?.value || '').trim().toLowerCase();
    const filtered = cachedConversations.filter((c) => !q || String(c.title || '').toLowerCase().includes(q));

    if (filtered.length === 0) {
      conversationsList.innerHTML = `<div class="sidebar-empty">${q ? 'Nenhuma conversa encontrada' : 'Nenhuma conversa salva'}</div>`;
      return;
    }

    const activeId = currentSnapshot && currentSnapshot.conversationId;
    conversationsList.innerHTML = '';
    filtered.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'conv-item' + (activeId != null && String(activeId) === String(c.id) ? ' active' : '');
      const relTime = formatRelativeTime(c.updatedAt);
      btn.innerHTML = `
        <span class="conv-item-title">${esc(c.title || 'Conversa sem título')}</span>
        ${relTime ? `<span class="conv-item-meta">${esc(relTime)}</span>` : ''}
      `;
      btn.addEventListener('click', () => {
        if (!selectedSessionId) return;
        sendViewerCmd({
          type: 'load-conversation',
          targetSessionId: selectedSessionId,
          conversationId: c.id,
        });
        closeDrawer();
      });
      conversationsList.appendChild(btn);
    });
  }

  convSearchInput?.addEventListener('input', renderConversationsList);

  // ================= RENDER: PALCO PRINCIPAL =================
  function renderNoSessionsStage() {
    liveStatusBanner.hidden = true;
    messagesViewport.innerHTML = `
      <div class="stage-card">
        <div class="stage-icon">${Icons.desktop(24)}</div>
        <h2>Nenhum computador online encontrado</h2>
        <p>Abra o Helper Node no seu PC ou servidor logado com <strong>${esc(currentAccount?.email || '')}</strong>. Todos os computadores e sessões (Sessão 1, 2, 3...) aparecerão automaticamente aqui.</p>
      </div>
    `;
  }

  function renderLoadingStage(sess) {
    const meta = inferDeviceMeta(sess);
    liveStatusBanner.hidden = true;
    messagesViewport.innerHTML = `
      <div class="stage-card">
        <div class="stage-icon accent">${Icons.deviceIcon(meta.deviceType, 24)}</div>
        <h2>Conectando a ${esc(meta.friendlyName)}</h2>
        <p>Carregando a tela ao vivo da <strong>${esc(sess.label || `Sessão ${sess.sessionNumber}`)}</strong>...</p>
      </div>
    `;
  }

  function buildThoughtCard(msgId, thoughts) {
    const anyThinking = thoughts.some((t) => t.isThinking);
    const key = `th:${msgId}`;
    const isOpen = expandedThoughts.has(key);

    const last = thoughts[thoughts.length - 1];
    const tag = anyThinking ? (last.phaseTag || 'Pensando') : 'Pensamento da IA';
    const combinedText = thoughts
      .map((t) => {
        const header = [t.phaseTag, t.phaseText].filter(Boolean).join(' — ');
        if (t.text && header && !t.text.startsWith(header)) return `${header}\n${t.text}`;
        return t.text || header;
      })
      .filter(Boolean)
      .join('\n\n---\n\n');

    const previewSrc = (last.phaseText || last.text || 'Raciocinando...').replace(/\s+/g, ' ').trim();
    const preview = previewSrc.length > 100 ? previewSrc.slice(0, 99) + '…' : previewSrc;

    const card = document.createElement('div');
    card.className = `thought-card${anyThinking ? ' is-thinking' : ''}${isOpen ? ' open' : ''}`;
    card.innerHTML = `
      <button type="button" class="thought-header" aria-expanded="${isOpen ? 'true' : 'false'}">
        <span class="thought-icon">${anyThinking ? '<span class="live-spinner"></span>' : Icons.brain(15)}</span>
        <span class="thought-tag">${esc(tag)}</span>
        <span class="thought-preview">${esc(preview)}</span>
        <span class="thought-chevron">${Icons.chevronRight(14)}</span>
      </button>
      <div class="thought-body">${esc(combinedText || preview)}</div>
    `;

    card.querySelector('.thought-header').addEventListener('click', () => {
      const next = !card.classList.contains('open');
      card.classList.toggle('open', next);
      card.querySelector('.thought-header').setAttribute('aria-expanded', next ? 'true' : 'false');
      if (next) expandedThoughts.add(key);
      else expandedThoughts.delete(key);
    });

    return card;
  }

  function buildToolsCard(msgId, tools) {
    const runningCount = tools.filter((t) => t.status === 'running').length;
    const key = `tl:${msgId}`;
    const isOpen = expandedToolsCards.has(key) || runningCount > 0;

    const labelCount = tools.length === 1 ? '1 comando executado' : `${tools.length} comandos executados`;
    const runningSuffix = runningCount > 0 ? ` • ${runningCount} em execução` : '';

    const card = document.createElement('div');
    card.className = `tools-card${isOpen ? ' open' : ''}`;
    card.innerHTML = `
      <button type="button" class="tools-header" aria-expanded="${isOpen ? 'true' : 'false'}">
        <span class="tools-header-left">
          ${runningCount > 0 ? '<span class="live-spinner"></span>' : Icons.cmd(14)}
          <span>${esc(labelCount + runningSuffix)}</span>
        </span>
        <span class="tools-chevron">${Icons.chevronRight(14)}</span>
      </button>
      <div class="tools-list"></div>
    `;

    card.querySelector('.tools-header').addEventListener('click', () => {
      const next = !card.classList.contains('open');
      card.classList.toggle('open', next);
      card.querySelector('.tools-header').setAttribute('aria-expanded', next ? 'true' : 'false');
      if (next) expandedToolsCards.add(key);
      else expandedToolsCards.delete(key);
    });

    const listEl = card.querySelector('.tools-list');
    tools.forEach((tool, idx) => {
      const itemKey = `tli:${msgId}:${tool.id || idx}`;
      const hasIo = !!(tool.input || tool.output);
      const itemOpen = hasIo && expandedToolItems.has(itemKey);

      const item = document.createElement('div');
      item.className = `tool-item ${esc(tool.status || 'done')}${hasIo ? ' has-io' : ''}${itemOpen ? ' expanded' : ''}`;

      const statusIcon = tool.status === 'running'
        ? '<span class="live-spinner" style="width:12px;height:12px;"></span>'
        : (tool.status === 'fail' ? Icons.x(13) : Icons.check(13));

      let ioHtml = '';
      if (hasIo) {
        ioHtml = `<div class="tool-io">` +
          (tool.input ? `<div class="tool-io-block"><label>Entrada</label><pre>${esc(tool.input)}</pre></div>` : '') +
          (tool.output ? `<div class="tool-io-block"><label>Saída</label><pre>${esc(tool.output)}</pre></div>` : '') +
        `</div>`;
      }

      item.innerHTML = `
        <button type="button" class="tool-item-row" title="${esc(tool.label || tool.name)}">
          <span class="tool-status-ic">${statusIcon}</span>
          <span class="tool-type-ic">${Icons.toolIcon(tool.type, 13)}</span>
          <span class="tool-label">${esc(tool.label || tool.name || 'Ferramenta')}</span>
          ${hasIo ? `<span class="thought-chevron">${Icons.chevronRight(13)}</span>` : ''}
        </button>
        ${ioHtml}
      `;

      if (hasIo) {
        item.querySelector('.tool-item-row').addEventListener('click', () => {
          const next = !item.classList.contains('expanded');
          item.classList.toggle('expanded', next);
          if (next) expandedToolItems.add(itemKey);
          else expandedToolItems.delete(itemKey);
        });
      }

      listEl.appendChild(item);
    });

    return card;
  }

  function renderSnapshot(snap) {
    updateTopbar();
    updateComposerState();
    renderConversationsList();

    if (snap.isBusy) {
      liveStatusBanner.hidden = false;
      liveStatusText.textContent = snap.statusText || 'Processando...';
    } else {
      liveStatusBanner.hidden = true;
    }

    const msgs = Array.isArray(snap.messages) ? snap.messages : [];
    if (msgs.length === 0) {
      const meta = inferDeviceMeta(snap);
      messagesViewport.innerHTML = `
        <div class="stage-card">
          <div class="stage-icon accent">${Icons.deviceIcon(meta.deviceType, 24)}</div>
          <h2>${esc(meta.friendlyName)} • ${esc(snap.label || 'Sessão')} pronta</h2>
          <p>Nenhuma mensagem nesta conversa ainda. Envie um comando abaixo ou acompanhe ao vivo o que rodar no Helper Node deste computador.</p>
        </div>
      `;
      return;
    }

    const shouldFollow = !userScrolledUp;
    const prevScrollTop = messagesViewport.scrollTop;
    const fragment = document.createDocumentFragment();

    if (snap.totalMessages && snap.totalMessages > msgs.length) {
      const notice = document.createElement('div');
      notice.className = 'trim-notice';
      notice.textContent = `Exibindo as últimas ${msgs.length} de ${snap.totalMessages} mensagens desta conversa.`;
      fragment.appendChild(notice);
    }

    msgs.forEach((m, idx) => {
      const msgKey = `${snap.conversationId || 'c'}-${m.id || idx}`;
      const row = document.createElement('div');
      row.className = `msg-row ${m.role === 'user' ? 'user' : 'assistant'}`;

      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';

      if (m.role === 'user') {
        bubble.innerHTML = `
          <div class="msg-head"><span class="msg-role">Você</span></div>
          <div class="md-body">${Md.render(m.content || '')}</div>
        `;
      } else {
        const head = document.createElement('div');
        head.className = 'msg-head';
        head.innerHTML = `
          <span class="msg-role">${esc(snap.model || 'Helper Node')}</span>
          ${m.streaming ? '<span class="msg-live-pill"><span class="live-spinner" style="width:10px;height:10px;"></span>Respondendo</span>' : ''}
        `;
        bubble.appendChild(head);

        // Pensamentos (formato novo) ou toolSummary legado
        if (Array.isArray(m.thoughts) && m.thoughts.length > 0) {
          bubble.appendChild(buildThoughtCard(msgKey, m.thoughts));
        } else if (m.toolSummary) {
          bubble.appendChild(buildThoughtCard(msgKey, [{ text: m.toolSummary, phaseTag: 'Atividade', isThinking: !!m.streaming }]));
        }

        // Comandos e ferramentas
        if (Array.isArray(m.tools) && m.tools.length > 0) {
          bubble.appendChild(buildToolsCard(msgKey, m.tools));
        }

        // Resposta em Markdown
        if (m.content || m.streaming) {
          const body = document.createElement('div');
          body.className = 'md-body';
          body.innerHTML = Md.render(m.content || '') + (m.streaming ? '<span class="stream-cursor"></span>' : '');
          bubble.appendChild(body);
        }

        // Erro se houver
        if (m.error) {
          const errEl = document.createElement('div');
          errEl.className = 'msg-error-box';
          errEl.innerHTML = `${Icons.alert(15)}<span>${esc(m.error)}</span>`;
          bubble.appendChild(errEl);
        }
      }

      row.appendChild(bubble);
      fragment.appendChild(row);
    });

    messagesViewport.innerHTML = '';
    messagesViewport.appendChild(fragment);

    if (shouldFollow) {
      scrollToBottom();
    } else {
      messagesViewport.scrollTop = prevScrollTop;
      btnScrollBottom.hidden = false;
    }
  }

  // ================= MODAL DE DETALHES DO HARDWARE =================
  function formatUptime(sec) {
    if (!sec || sec < 0) return '-';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return [d && `${d}d`, (d || h) && `${h}h`, `${m}min`].filter(Boolean).join(' ');
  }

  function renderHardwareModalContent(hw, sess) {
    const meta = sess ? inferDeviceMeta(sess) : { deviceType: 'desktop', deviceTypeLabel: 'Desktop', friendlyName: 'Computador', hostname: '-', osUser: '', osName: '-' };
    const devType = (hw && hw.deviceType) || meta.deviceType;
    const typeLabel = (hw && hw.deviceTypeLabel) || meta.deviceTypeLabel;
    const friendly = (hw && hw.friendlyName) || meta.friendlyName;
    const hostname = (hw && hw.hostname) || meta.hostname;
    const osUser = (hw && hw.osUser) || meta.osUser || 'Não informado nesta versão';

    hwModalIcon.innerHTML = Icons.deviceIcon(devType, 24);
    hwModalTitle.textContent = friendly;
    hwModalSubtitle.textContent = `${typeLabel} • ${hostname}${hw?.osUser ? ` • usuário: ${hw.osUser}` : ''}`;

    const ramPct = hw && typeof hw.ramUsedPct === 'number' ? hw.ramUsedPct : null;
    const ramClass = ramPct != null ? (ramPct >= 88 ? 'critical' : (ramPct >= 72 ? 'high' : '')) : '';
    const modelLine = [hw?.manufacturer, hw?.productVersion || hw?.model].filter(Boolean).join(' ') || '-';

    hwModalBody.innerHTML = `
      <div class="hw-grid">
        <div class="hw-cell">
          <div class="hw-cell-label">Nome do equipamento</div>
          <div class="hw-cell-value mono">${esc(hostname)}</div>
        </div>
        <div class="hw-cell">
          <div class="hw-cell-label">Usuário do sistema</div>
          <div class="hw-cell-value mono">${esc(osUser)}</div>
        </div>
        <div class="hw-cell">
          <div class="hw-cell-label">Tipo &amp; Modelo</div>
          <div class="hw-cell-value">${esc(typeLabel)}${modelLine !== '-' ? ` • ${esc(modelLine)}` : ''}</div>
        </div>
        <div class="hw-cell">
          <div class="hw-cell-label">Sistema Operacional</div>
          <div class="hw-cell-value">${esc(hw?.osName || meta.osName || '-')}${hw?.arch ? ` (${esc(hw.arch)})` : ''}</div>
        </div>
        ${hw?.cpuModel ? `
          <div class="hw-cell full">
            <div class="hw-cell-label">Processador (CPU)</div>
            <div class="hw-cell-value">${esc(hw.cpuModel)}${hw.cpuCores ? ` — ${hw.cpuCores} threads` : ''}</div>
          </div>
        ` : ''}
        ${hw?.gpuModel ? `
          <div class="hw-cell full">
            <div class="hw-cell-label">Placa de Vídeo (GPU)</div>
            <div class="hw-cell-value">${esc(hw.gpuModel)}</div>
          </div>
        ` : ''}
        ${hw?.ramTotalGb ? `
          <div class="hw-cell full">
            <div class="hw-cell-label">Memória RAM</div>
            <div class="hw-cell-value">${esc(`${hw.ramUsedGb ?? (hw.ramTotalGb - hw.ramFreeGb).toFixed(1)} GB em uso de ${hw.ramTotalGb} GB (${ramPct}%) — ${hw.ramFreeGb} GB livre`)}</div>
            <div class="ram-bar-track"><div class="ram-bar-fill ${ramClass}" style="width:${Math.min(100, Math.max(0, ramPct || 0))}%"></div></div>
          </div>
        ` : ''}
        ${hw?.localIp ? `
          <div class="hw-cell">
            <div class="hw-cell-label">IP Local</div>
            <div class="hw-cell-value mono">${esc(hw.localIp)}</div>
          </div>
        ` : ''}
        ${hw?.uptimeSeconds ? `
          <div class="hw-cell">
            <div class="hw-cell-label">Tempo ligado (Uptime)</div>
            <div class="hw-cell-value">${esc(formatUptime(hw.uptimeSeconds))}</div>
          </div>
        ` : ''}
        <div class="hw-cell">
          <div class="hw-cell-label">Sessão ativa</div>
          <div class="hw-cell-value">${esc(sess?.label || 'Sessão 1')}${meta.aiModel ? ` • ${esc(meta.aiModel)}` : ''}</div>
        </div>
        <div class="hw-cell">
          <div class="hw-cell-label">Projetos abertos</div>
          <div class="hw-cell-value">${esc((sess?.projects && sess.projects.length) ? sess.projects.join(', ') : 'Nenhum projeto')}</div>
        </div>
      </div>
      ${!hw ? '<p style="font-size:12px;color:var(--text-muted);">Hardware completo (CPU, GPU, RAM, usuário do SO) aparece automaticamente quando este PC estiver com a versão atualizada do Helper Node.</p>' : ''}
    `;
  }

  function openHardwareModalForSession(sess) {
    if (!sess) return;
    const meta = inferDeviceMeta(sess);
    const hw = cachedHardwareByMachine.get(meta.machineId) || (currentSnapshot?.hostname === meta.hostname ? currentSnapshot.hardware : null);
    renderHardwareModalContent(hw, sess);
    hardwareModal.hidden = false;
    sendViewerCmd({ type: 'get-hardware', targetSessionId: sess.sessionId });
  }

  btnTopbarHardware?.addEventListener('click', () => openHardwareModalForSession(getSelectedSession()));
  btnHardwareDetails?.addEventListener('click', () => openHardwareModalForSession(getSelectedSession()));
  btnCloseHwModal?.addEventListener('click', () => { hardwareModal.hidden = true; });
  hardwareModal?.addEventListener('click', (e) => {
    if (e.target === hardwareModal) hardwareModal.hidden = true;
  });

  // ================= SCROLL & COPIAR CÓDIGO =================
  function scrollToBottom() {
    messagesViewport.scrollTop = messagesViewport.scrollHeight;
    userScrolledUp = false;
    btnScrollBottom.hidden = true;
  }

  messagesViewport?.addEventListener('scroll', () => {
    const dist = messagesViewport.scrollHeight - messagesViewport.scrollTop - messagesViewport.clientHeight;
    userScrolledUp = dist > 90;
    if (!userScrolledUp) btnScrollBottom.hidden = true;
  });

  btnScrollBottom?.addEventListener('click', scrollToBottom);

  messagesViewport?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy-code]');
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent || '';
    navigator.clipboard?.writeText(code).then(() => {
      btn.innerHTML = `${Icons.check(13)}<span>Copiado</span>`;
      setTimeout(() => { btn.innerHTML = `${Icons.copy(13)}<span>Copiar</span>`; }, 1500);
    }).catch(() => {});
  });

  // ================= COMPOSER & CONTROLES =================
  function updateComposerState() {
    const sess = getSelectedSession();
    const ready = !!sess;
    const isBusy = !!(currentSnapshot && currentSnapshot.sessionId === selectedSessionId && currentSnapshot.isBusy);

    remotePromptInput.disabled = !ready;
    if (ready) {
      const meta = inferDeviceMeta(sess);
      remotePromptInput.placeholder = `Mensagem para ${meta.friendlyName} (${sess.label || 'Sessão 1'})...`;
    } else {
      remotePromptInput.placeholder = 'Aguardando computador online...';
    }

    btnSendPrompt.disabled = !ready || !remotePromptInput.value.trim();
    btnStopAi.hidden = !(ready && isBusy);
  }

  function autoResizeInput() {
    remotePromptInput.style.height = 'auto';
    remotePromptInput.style.height = Math.min(140, Math.max(36, remotePromptInput.scrollHeight)) + 'px';
  }

  remotePromptInput?.addEventListener('input', () => {
    autoResizeInput();
    updateComposerState();
  });

  remotePromptInput?.addEventListener('keydown', (e) => {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!isMobile && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      remoteComposer.requestSubmit();
    }
  });

  remoteComposer?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!selectedSessionId) return;
    const text = remotePromptInput.value.trim();
    if (!text) return;

    sendViewerCmd({
      type: 'send-prompt',
      targetSessionId: selectedSessionId,
      text,
    });

    remotePromptInput.value = '';
    autoResizeInput();
    updateComposerState();
    userScrolledUp = false;
  });

  btnStopAi?.addEventListener('click', () => {
    if (!selectedSessionId) return;
    sendViewerCmd({ type: 'cancel-request', targetSessionId: selectedSessionId });
  });

  btnNewChat?.addEventListener('click', () => {
    if (!selectedSessionId) return;
    sendViewerCmd({ type: 'new-chat', targetSessionId: selectedSessionId });
    closeDrawer();
  });

  btnRefreshSession?.addEventListener('click', () => {
    sendViewerCmd({ type: 'ping-sessions' });
    refreshSelectedSession();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentAccount) {
      sendViewerCmd({ type: 'ping-sessions' });
      refreshSelectedSession();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !hardwareModal.hidden) {
      hardwareModal.hidden = true;
    }
  });

  // ================= BOOT =================
  function boot() {
    mountStaticIcons();
    applyTheme(localStorage.getItem(STORAGE_THEME) || 'dark');

    const saved = loadSavedAccount();
    if (saved) {
      completeAccountSignIn(saved);
    } else {
      authScreen.hidden = false;
      appShell.hidden = true;
      initGoogleIdentityButton();
      setTimeout(initGoogleIdentityButton, 700);
      setTimeout(initGoogleIdentityButton, 2000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
