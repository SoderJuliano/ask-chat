// app.js — Ask-Chat // Controle remoto multi-máquina e multi-sessão do Helper Node via Conta Google.
// Compatível diretamente com sessões do Helper Node já abertas no PC (sem códigos extras).

(function () {
  'use strict';

  const ABLY_KEY_URL = 'https://abra-api.top/notifications/retrieve?key=YXNrLWNoYXQtYXBpa2V5LWhlbHBlci1ub2Rl';
  const STORAGE_ACCOUNT = 'askchat_google_account_v2';
  const STORAGE_CLIENT_ID = 'askchat_google_client_id_v1';
  const STORAGE_THEME = 'askchat_theme_v2';
  const STORAGE_MACHINE_PREFS = 'askchat_machine_prefs_v1';
  const AUTO_REFRESH_MS = 30000;

  const ICON_CHOICES = [
    { id: 'server', label: 'Server' },
    { id: 'laptop', label: 'Laptop' },
    { id: 'phone', label: 'Mobile' },
    { id: 'desktop', label: 'Desktop' },
  ];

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
  let preferredMachineId = null;
  let currentSnapshot = null;
  let cachedConversations = [];
  const cachedHardwareByMachine = new Map();
  let userScrolledUp = false;

  // Timers de auto-sincronização (evita precisar dar F5)
  let autoRefreshTimer = null;
  let snapshotWatchdogTimer = null;
  let snapshotWatchdogAttempts = 0;

  // Controle de conversa ativa / carregamento otimista ao clicar na barra lateral
  let pendingConversationId = null;
  let pendingConversationTitle = '';
  let pendingConversationRequestedAt = 0;
  let pendingConversationTimer = null;
  let lastConfirmedConversationId = null;

  function clearPendingConversation() {
    if (pendingConversationTimer) {
      clearTimeout(pendingConversationTimer);
      pendingConversationTimer = null;
    }
    pendingConversationId = null;
    pendingConversationTitle = '';
    pendingConversationRequestedAt = 0;
  }

  function resolveActiveConversationId() {
    if (pendingConversationId != null) return pendingConversationId;

    const sess = getSelectedSession();
    const snap = currentSnapshot && currentSnapshot.sessionId === selectedSessionId ? currentSnapshot : null;

    if (snap && snap.conversationId != null && snap.conversationId !== '') {
      return snap.conversationId;
    }
    if (sess && sess.conversationId != null && sess.conversationId !== '') {
      return sess.conversationId;
    }

    // Fallback de compatibilidade caso algum PC ainda rode versão anterior do Helper Node
    if (
      lastConfirmedConversationId != null &&
      cachedConversations.some((c) => String(c.id) === String(lastConfirmedConversationId))
    ) {
      return lastConfirmedConversationId;
    }

    const titleCandidate = String((snap && snap.conversationTitle) || (sess && sess.conversationTitle) || '')
      .trim()
      .toLowerCase();
    if (titleCandidate && titleCandidate !== 'novo chat' && titleCandidate !== 'nenhuma conversa ativa') {
      const byTitle = cachedConversations.find((c) => String(c.title || '').trim().toLowerCase() === titleCandidate);
      if (byTitle) return byTitle.id;
    }

    return null;
  }

  // Cards de equipamentos na lateral começam COLAPSADOS (só o nome) para economizar espaço
  const expandedMachines = new Set();
  const editingMachines = new Set();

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
    clearPendingConversation();
    lastConfirmedConversationId = null;
    appShell.hidden = true;
    authScreen.hidden = false;
    initGoogleIdentityButton();
  });

  // ================= PREFERÊNCIAS DE NOME & ÍCONE POR EQUIPAMENTO (CACHE + HELPER NODE) =================
  function loadMachinePrefsMap() {
    try {
      const raw = localStorage.getItem(STORAGE_MACHINE_PREFS);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveMachinePrefsMap(map) {
    try {
      localStorage.setItem(STORAGE_MACHINE_PREFS, JSON.stringify(map));
    } catch (_) {}
  }

  function getCachedMachinePref(machineId, hostname) {
    const map = loadMachinePrefsMap();
    return map[machineId] || (hostname ? map[`host:${hostname}`] : null) || null;
  }

  function setCachedMachinePref(machineId, hostname, { customName, customDeviceType }) {
    const map = loadMachinePrefsMap();
    const cleanName = String(customName || '').trim().slice(0, 60);
    const cleanType = ['server', 'laptop', 'phone', 'desktop'].includes(customDeviceType) ? customDeviceType : '';
    const entry = { customName: cleanName, customDeviceType: cleanType, updatedAt: Date.now() };

    if (!cleanName && !cleanType) {
      delete map[machineId];
      if (hostname) delete map[`host:${hostname}`];
    } else {
      map[machineId] = entry;
      if (hostname) map[`host:${hostname}`] = entry;
    }
    saveMachinePrefsMap(map);
  }

  function saveMachineCustomization(sess, { customName, customDeviceType }) {
    if (!sess) return;
    const machineId = sess.machineId || sess.hostname || 'unknown';
    const hostname = sess.hostname || '';
    const cleanName = String(customName || '').trim().slice(0, 60);
    const cleanType = ['server', 'laptop', 'phone', 'desktop'].includes(customDeviceType) ? customDeviceType : '';

    // 1. Salva no cache do site (localStorage) — funciona instantaneamente inclusive para PCs sem update
    setCachedMachinePref(machineId, hostname, { customName: cleanName, customDeviceType: cleanType });

    // 2. Envia para salvar na config local do Helper Node (~/.config/helper-node/device-profile.json)
    sendViewerCmd({
      type: 'set-device-profile',
      targetSessionId: sess.sessionId,
      customName: cleanName,
      customDeviceType: cleanType,
    });

    // Atualiza UI imediatamente
    renderMachinesSidebar();
    renderMobileSessionsBar();
    updateTopbar();
    updateComposerState();
    if (!hardwareModal.hidden) {
      const hw = cachedHardwareByMachine.get(machineId) || (currentSnapshot?.hostname === hostname ? currentSnapshot.hardware : null);
      renderHardwareModalContent(hw, sess);
    }
  }

  // ================= CLASSIFICAÇÃO + OVERRIDE DE NOME/ÍCONE =================
  function inferDeviceMeta(sess) {
    const hostname = String(sess.hostname || 'Computador');
    const cpu = String(sess.cpuModel || '').toLowerCase();
    const hostLower = hostname.toLowerCase();
    const plat = String(sess.platform || '').toLowerCase();
    const machineId = sess.machineId || hostname;

    let detectedType = sess.detectedDeviceType || sess.deviceType || '';
    if (!detectedType) {
      if (/\b(xeon|epyc|server|srv|homelab|nas|proxmox|node)\b/.test(cpu + ' ' + hostLower)) {
        detectedType = 'server';
      } else if (/\b(lenovo|laptop|notebook|thinkpad|ideapad|yoga|macbook|xps|air|pro)\b/.test(hostLower) || plat === 'darwin') {
        detectedType = 'laptop';
      } else {
        detectedType = 'desktop';
      }
    }

    const cachedPref = getCachedMachinePref(machineId, hostname);
    const hostCustomName = String(sess.customName || '').trim();
    const hostCustomType = String(sess.customDeviceType || '').trim();

    const customName = (cachedPref && cachedPref.customName) || hostCustomName || '';
    const customDeviceType = (cachedPref && cachedPref.customDeviceType) || hostCustomType || '';

    const deviceType = customDeviceType || sess.deviceType || detectedType || 'desktop';
    const typeLabels = { server: 'Servidor', laptop: 'Laptop', phone: 'Mobile', desktop: 'Desktop' };
    const deviceTypeLabel = typeLabels[deviceType] || 'Desktop';
    const detectedFriendlyName = sess.detectedFriendlyName || sess.friendlyName || hostname;
    const friendlyName = customName || detectedFriendlyName || hostname;
    const osUser = sess.osUser || '';

    return {
      machineId,
      hostname,
      osUser,
      deviceType,
      deviceTypeLabel,
      friendlyName,
      customName,
      customDeviceType,
      detectedType,
      detectedFriendlyName,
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
    stopAutoRefreshLoop();
    clearSnapshotWatchdog();
    try { if (channel) await channel.presence.leave(); } catch (_) {}
    try { if (channel) channel.unsubscribe(); } catch (_) {}
    try { if (ablyClient) ablyClient.close(); } catch (_) {}
    channel = null;
    ablyClient = null;
  }

  function clearSnapshotWatchdog() {
    if (snapshotWatchdogTimer) {
      clearTimeout(snapshotWatchdogTimer);
      snapshotWatchdogTimer = null;
    }
    snapshotWatchdogAttempts = 0;
  }

  function scheduleSnapshotWatchdog(sessionId) {
    clearSnapshotWatchdog();
    const tick = () => {
      if (!sessionId || sessionId !== selectedSessionId) return;
      if (currentSnapshot && currentSnapshot.sessionId === sessionId) return;
      if (snapshotWatchdogAttempts >= 3) return;
      snapshotWatchdogAttempts += 1;
      sendViewerCmd({ type: 'select-session', targetSessionId: sessionId });
      sendViewerCmd({ type: 'list-conversations', targetSessionId: sessionId });
      sendViewerCmd({ type: 'get-hardware', targetSessionId: sessionId });
      snapshotWatchdogTimer = setTimeout(tick, 3200);
    };
    snapshotWatchdogTimer = setTimeout(tick, 2800);
  }

  function stopAutoRefreshLoop() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  }

  async function syncPresenceAndRefresh({ quiet = false } = {}) {
    if (!channel || !currentAccount) return;
    try {
      const members = await channel.presence.get();
      const nextIds = new Set();
      (members || []).forEach((m) => {
        if (m?.data?.role === 'session' && m.data.sessionId) {
          nextIds.add(m.data.sessionId);
          onlineSessions.set(m.data.sessionId, m.data);
          mergePresenceHardwareCache(m.data);
        }
      });
      for (const existingId of Array.from(onlineSessions.keys())) {
        if (!nextIds.has(existingId)) {
          onlineSessions.delete(existingId);
        }
      }
      if (selectedSessionId && !onlineSessions.has(selectedSessionId)) {
        selectedSessionId = null;
        currentSnapshot = null;
        autoSelectSession();
      } else if (!selectedSessionId && onlineSessions.size > 0) {
        autoSelectSession();
      } else {
        renderMachinesSidebar();
        renderMobileSessionsBar();
        updateTopbar();
      }
    } catch (_) {}

    sendViewerCmd({ type: 'ping-sessions' });
    if (selectedSessionId) {
      if (!quiet || !currentSnapshot || currentSnapshot.sessionId !== selectedSessionId) {
        sendViewerCmd({ type: 'select-session', targetSessionId: selectedSessionId });
      }
      sendViewerCmd({ type: 'refresh', targetSessionId: selectedSessionId });
      sendViewerCmd({ type: 'list-conversations', targetSessionId: selectedSessionId });
      sendViewerCmd({ type: 'get-hardware', targetSessionId: selectedSessionId });
    }
  }

  function startAutoRefreshLoop() {
    stopAutoRefreshLoop();
    autoRefreshTimer = setInterval(() => {
      if (document.hidden || !currentAccount || !channel) return;
      syncPresenceAndRefresh({ quiet: true });
    }, AUTO_REFRESH_MS);
  }

  function mergePresenceHardwareCache(sess) {
    if (!sess) return;
    const mid = sess.machineId || sess.hostname;
    if (!mid) return;
    const prev = cachedHardwareByMachine.get(mid) || {};
    const merged = {
      ...prev,
      machineId: mid,
      hostname: sess.hostname || prev.hostname || '',
      osUser: sess.osUser || prev.osUser || '',
      deviceType: sess.deviceType || prev.deviceType || '',
      deviceTypeLabel: sess.deviceTypeLabel || prev.deviceTypeLabel || '',
      friendlyName: sess.friendlyName || prev.friendlyName || '',
      manufacturer: sess.manufacturer || prev.manufacturer || '',
      model: sess.model || prev.model || '',
      productVersion: sess.productVersion || prev.productVersion || '',
      motherboard: sess.motherboard || prev.motherboard || '',
      cpuModel: sess.cpuModel || prev.cpuModel || '',
      cpuCores: sess.cpuCores || prev.cpuCores || 0,
      gpuModel: sess.gpuModel || prev.gpuModel || '',
      ramTotalGb: sess.ramTotalGb != null ? sess.ramTotalGb : prev.ramTotalGb,
      ramUsedGb: sess.ramUsedGb != null ? sess.ramUsedGb : prev.ramUsedGb,
      ramFreeGb: sess.ramFreeGb != null ? sess.ramFreeGb : prev.ramFreeGb,
      ramUsedPct: sess.ramUsedPct != null ? sess.ramUsedPct : prev.ramUsedPct,
      ramSummary: sess.ramSummary || prev.ramSummary || '',
      osName: sess.osName || prev.osName || '',
      platform: sess.platform || prev.platform || '',
      arch: sess.arch || prev.arch || '',
      localIp: sess.localIp || prev.localIp || '',
      uptimeSeconds: sess.uptimeSeconds != null ? sess.uptimeSeconds : prev.uptimeSeconds,
    };
    cachedHardwareByMachine.set(mid, merged);
  }

  function resolveHardwareForSession(sess) {
    if (!sess) return null;
    const meta = inferDeviceMeta(sess);
    const cached = cachedHardwareByMachine.get(meta.machineId) || cachedHardwareByMachine.get(meta.hostname) || null;
    const snapHw = currentSnapshot && currentSnapshot.hardware &&
      (currentSnapshot.machineId === meta.machineId || currentSnapshot.hostname === meta.hostname)
      ? currentSnapshot.hardware
      : null;

    const merged = {
      ...(cached || {}),
      ...(snapHw || {}),
    };

    // Completa com campos da presença caso ainda faltem
    const fallbackFields = [
      'hostname', 'osUser', 'manufacturer', 'model', 'productVersion', 'motherboard',
      'cpuModel', 'cpuCores', 'gpuModel', 'ramTotalGb', 'ramUsedGb', 'ramFreeGb',
      'ramUsedPct', 'ramSummary', 'osName', 'platform', 'arch', 'localIp', 'uptimeSeconds',
    ];
    fallbackFields.forEach((k) => {
      if ((merged[k] === undefined || merged[k] === null || merged[k] === '') && sess[k] !== undefined && sess[k] !== null && sess[k] !== '') {
        merged[k] = sess[k];
      }
    });

    const hasAnyHw = !!(merged.cpuModel || merged.ramTotalGb || merged.motherboard || merged.gpuModel || merged.model || merged.manufacturer);
    return hasAnyHw ? merged : null;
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
      syncPresenceAndRefresh({ quiet: false });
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
        mergePresenceHardwareCache(member.data);
        const mid = member.data.machineId || member.data.hostname;
        if (!selectedSessionId) {
          selectSession(sid);
        } else if (preferredMachineId && mid === preferredMachineId && !onlineSessions.has(selectedSessionId)) {
          selectSession(sid);
        }
        if (!hardwareModal.hidden && sid === selectedSessionId) {
          renderHardwareModalContent(resolveHardwareForSession(member.data), member.data);
        }
      }
      renderMachinesSidebar();
      renderMobileSessionsBar();
      updateTopbar();
      if (sid === selectedSessionId) renderConversationsList();
    });

    channel.subscribe('session-snapshot', (msg) => {
      const snap = msg && msg.data;
      if (!snap || !snap.sessionId) return;
      if (snap.hardware) {
        const mid = snap.machineId || snap.hostname || snap.sessionId;
        const prev = cachedHardwareByMachine.get(mid) || {};
        cachedHardwareByMachine.set(mid, { ...prev, ...snap.hardware });
      }
      if (snap.sessionId !== selectedSessionId) return;
      clearSnapshotWatchdog();

      if (pendingConversationId != null) {
        const elapsed = Date.now() - pendingConversationRequestedAt;
        if (snap.conversationId != null && snap.conversationId !== '') {
          if (String(snap.conversationId) === String(pendingConversationId)) {
            lastConfirmedConversationId = snap.conversationId;
            clearPendingConversation();
          } else if (elapsed < 1200) {
            // Ignora snapshot atrasado da conversa anterior ainda em trânsito
            return;
          } else {
            lastConfirmedConversationId = snap.conversationId;
            clearPendingConversation();
          }
        } else if (elapsed >= 200) {
          // Versão anterior do Helper Node (sem conversationId no snapshot)
          clearPendingConversation();
        }
      } else if (snap.conversationId != null && snap.conversationId !== '') {
        lastConfirmedConversationId = snap.conversationId;
      } else if (
        (!Array.isArray(snap.messages) || snap.messages.length === 0) &&
        String(snap.conversationTitle || '').trim().toLowerCase() === 'novo chat'
      ) {
        lastConfirmedConversationId = null;
      }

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
      if (mid) {
        const prev = cachedHardwareByMachine.get(mid) || {};
        cachedHardwareByMachine.set(mid, { ...prev, ...data.hardware });
      }
      renderMachinesSidebar();
      if (!hardwareModal.hidden) {
        const sel = getSelectedSession();
        renderHardwareModalContent(resolveHardwareForSession(sel) || data.hardware, sel);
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
          mergePresenceHardwareCache(m.data);
        }
      });
      renderMachinesSidebar();
      renderMobileSessionsBar();
      autoSelectSession();
      startAutoRefreshLoop();
    } catch (e) {
      console.warn('[AskChat] presence.get falhou:', e.message);
      startAutoRefreshLoop();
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
      clearPendingConversation();
      lastConfirmedConversationId = null;
      renderNoSessionsStage();
      renderConversationsList();
      updateTopbar();
      updateComposerState();
      return;
    }
    const preferredGroup = preferredMachineId ? groups.find((g) => g.machineId === preferredMachineId) : null;
    const chosenGroup = preferredGroup || groups[0];
    selectSession(chosenGroup.sessions[0].sessionId);
  }

  function selectSession(sessionId) {
    const sess = onlineSessions.get(sessionId);
    if (!sess) return;

    if (selectedSessionId && selectedSessionId !== sessionId) {
      sendViewerCmd({ type: 'unselect-session', targetSessionId: selectedSessionId });
    }

    selectedSessionId = sessionId;
    preferredMachineId = sess.machineId || sess.hostname || null;
    currentSnapshot = null;
    cachedConversations = [];
    userScrolledUp = false;
    clearPendingConversation();
    lastConfirmedConversationId = sess.conversationId != null ? sess.conversationId : null;

    renderMachinesSidebar();
    renderMobileSessionsBar();
    updateTopbar();
    updateComposerState();
    renderLoadingStage(sess);

    sendViewerCmd({ type: 'select-session', targetSessionId: sessionId });
    sendViewerCmd({ type: 'list-conversations', targetSessionId: sessionId });
    sendViewerCmd({ type: 'get-hardware', targetSessionId: sessionId });
    scheduleSnapshotWatchdog(sessionId);
  }

  function refreshSelectedSession() {
    if (!selectedSessionId) return;
    sendViewerCmd({ type: 'refresh', targetSessionId: selectedSessionId });
    sendViewerCmd({ type: 'list-conversations', targetSessionId: selectedSessionId });
    sendViewerCmd({ type: 'get-hardware', targetSessionId: selectedSessionId });
  }

  // ================= RENDER: SIDEBAR & MOBILE BAR =================
  function createInlineMachineEditor(g, onDone) {
    const wrap = document.createElement('div');
    wrap.className = 'machine-editor';

    let chosenType = g.customDeviceType || g.deviceType || 'desktop';

    wrap.innerHTML = `
      <div class="machine-editor-label">Nome do equipamento</div>
      <input type="text" class="me-name-input" maxlength="60" value="${esc(g.friendlyName)}" placeholder="${esc(g.detectedFriendlyName || g.hostname)}">
      <div class="machine-editor-label">Ícone</div>
      <div class="icon-picker-grid">
        ${ICON_CHOICES.map((opt) => `
          <button type="button" class="icon-pick-btn${chosenType === opt.id ? ' selected' : ''}" data-pick-icon="${opt.id}">
            ${Icons.deviceIcon(opt.id, 16)}
            <span>${opt.label}</span>
          </button>
        `).join('')}
      </div>
      <div class="machine-editor-footer">
        <button type="button" class="btn btn-ghost btn-xs me-reset-btn">Padrão</button>
        <button type="button" class="btn btn-primary btn-xs me-save-btn">Salvar</button>
      </div>
    `;

    const nameInput = wrap.querySelector('.me-name-input');
    const pickBtns = wrap.querySelectorAll('[data-pick-icon]');
    pickBtns.forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        chosenType = b.dataset.pickIcon;
        pickBtns.forEach((other) => other.classList.toggle('selected', other === b));
      });
    });

    wrap.querySelector('.me-reset-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      saveMachineCustomization(g.sessions[0], { customName: '', customDeviceType: '' });
      if (onDone) onDone();
    });

    wrap.querySelector('.me-save-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      saveMachineCustomization(g.sessions[0], {
        customName: nameInput.value.trim(),
        customDeviceType: chosenType,
      });
      if (onDone) onDone();
    });

    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        wrap.querySelector('.me-save-btn').click();
      }
    });

    return wrap;
  }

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
      const anyBusy = g.sessions.some((s) => s.isBusy);
      const isExpanded = expandedMachines.has(g.machineId);
      const isEditing = editingMachines.has(g.machineId);

      const card = document.createElement('div');
      card.className = `machine-card${hasActive ? ' has-active' : ''}${isExpanded ? ' expanded' : ''}`;

      // Cabeçalho compacto (quando colapsado, mostra só ícone + nome da máquina)
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'machine-card-head';
      head.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      head.title = `${g.friendlyName} (${g.hostname}) — clique para ${isExpanded ? 'recolher' : 'expandir'}`;
      head.innerHTML = `
        <span class="machine-icon-box">${Icons.deviceIcon(g.deviceType, 15)}</span>
        <span class="machine-card-meta">
          <span class="machine-card-name">${esc(g.friendlyName)}</span>
        </span>
        <span class="machine-card-right">
          <span class="session-dot" style="${anyBusy ? 'background:var(--info);animation:pulse 1s infinite;' : ''}"></span>
          ${g.sessions.length > 1 ? `<span class="machine-sess-count">${g.sessions.length}</span>` : ''}
          <span class="machine-chevron">${Icons.chevronRight(13)}</span>
        </span>
      `;

      head.addEventListener('click', () => {
        if (expandedMachines.has(g.machineId)) {
          expandedMachines.delete(g.machineId);
          editingMachines.delete(g.machineId);
        } else {
          expandedMachines.add(g.machineId);
        }
        renderMachinesSidebar();
      });

      // Corpo expansível (detalhes, editar nome/ícone, botão hardware e sessões)
      const body = document.createElement('div');
      body.className = 'machine-card-body';

      const subParts = [g.hostname, g.osUser, g.deviceTypeLabel].filter(Boolean);
      const subRow = document.createElement('div');
      subRow.className = 'machine-card-subrow';
      subRow.innerHTML = `
        <span class="machine-card-sub" title="${esc(subParts.join(' • '))}">${esc(subParts.join(' • '))}</span>
        <span class="machine-card-actions">
          <button type="button" class="machine-hw-btn${isEditing ? ' active' : ''}" data-edit-machine title="Editar nome e ícone">${Icons.edit(13)}</button>
          <button type="button" class="machine-hw-btn" data-hw-machine title="Detalhes do hardware">${Icons.cpu(13)}</button>
        </span>
      `;

      subRow.querySelector('[data-edit-machine]').addEventListener('click', (e) => {
        e.stopPropagation();
        if (editingMachines.has(g.machineId)) editingMachines.delete(g.machineId);
        else editingMachines.add(g.machineId);
        renderMachinesSidebar();
      });

      subRow.querySelector('[data-hw-machine]').addEventListener('click', (e) => {
        e.stopPropagation();
        openHardwareModalForSession(g.sessions[0]);
      });

      body.appendChild(subRow);

      const hwPreview = resolveHardwareForSession(g.sessions[0]);
      if (hwPreview) {
        const hwSpecs = [];
        if (hwPreview.cpuModel) {
          const shortCpu = hwPreview.cpuModel.replace(/\(R\)|\(TM\)|CPU|Processor/gi, '').replace(/\s+/g, ' ').trim();
          hwSpecs.push(shortCpu.length > 32 ? shortCpu.slice(0, 31) + '…' : shortCpu);
        }
        if (hwPreview.ramTotalGb) {
          hwSpecs.push(`${hwPreview.ramTotalGb} GB RAM${hwPreview.ramUsedPct != null ? ` (${hwPreview.ramUsedPct}%)` : ''}`);
        }
        if (hwPreview.motherboard) {
          hwSpecs.push(hwPreview.motherboard);
        }
        if (hwSpecs.length > 0) {
          const hwStrip = document.createElement('div');
          hwStrip.className = 'machine-hw-strip';
          hwStrip.title = hwSpecs.join(' • ');
          hwStrip.textContent = hwSpecs.join(' • ');
          body.appendChild(hwStrip);
        }
      }

      if (isEditing) {
        body.appendChild(createInlineMachineEditor(g, () => {
          editingMachines.delete(g.machineId);
          renderMachinesSidebar();
        }));
      }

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

      body.appendChild(list);
      card.appendChild(head);
      card.appendChild(body);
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

    activeConversationTitle.textContent =
      (pendingConversationId != null && pendingConversationTitle) ||
      (snap && snap.conversationTitle) ||
      sess.conversationTitle ||
      'Novo chat';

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

    const activeId = resolveActiveConversationId();
    conversationsList.innerHTML = '';
    filtered.forEach((c) => {
      const isActive = activeId != null && String(activeId) === String(c.id);
      const isLoading = pendingConversationId != null && String(pendingConversationId) === String(c.id);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'conv-item' + (isActive ? ' active' : '') + (isLoading ? ' loading' : '');
      if (isActive) btn.setAttribute('aria-current', 'true');

      const relTime = formatRelativeTime(c.updatedAt);
      const metaText = isLoading ? 'Carregando...' : relTime;

      btn.innerHTML = `
        <span class="conv-item-row">
          ${isLoading
            ? '<span class="live-spinner conv-item-spinner"></span>'
            : (isActive ? '<span class="conv-active-dot" aria-hidden="true"></span>' : '')}
          <span class="conv-item-title">${esc(c.title || 'Conversa sem título')}</span>
        </span>
        ${metaText ? `<span class="conv-item-meta">${esc(metaText)}</span>` : ''}
      `;
      btn.addEventListener('click', () => {
        if (!selectedSessionId) return;
        const alreadyLoaded =
          currentSnapshot &&
          currentSnapshot.sessionId === selectedSessionId &&
          currentSnapshot.conversationId != null &&
          String(currentSnapshot.conversationId) === String(c.id);

        clearPendingConversation();
        userScrolledUp = false;
        lastConfirmedConversationId = c.id;

        if (!alreadyLoaded) {
          pendingConversationId = c.id;
          pendingConversationTitle = c.title || 'Conversa sem título';
          pendingConversationRequestedAt = Date.now();
          liveStatusBanner.hidden = false;
          liveStatusText.textContent = `Carregando conversa "${pendingConversationTitle}"...`;

          pendingConversationTimer = setTimeout(() => {
            if (pendingConversationId != null && String(pendingConversationId) === String(c.id)) {
              clearPendingConversation();
              renderConversationsList();
              updateTopbar();
              if (!currentSnapshot?.isBusy) liveStatusBanner.hidden = true;
              sendViewerCmd({ type: 'refresh', targetSessionId: selectedSessionId });
            }
          }, 8000);
        }

        renderConversationsList();
        updateTopbar();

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

  function buildFilesCard(files) {
    const card = document.createElement('div');
    card.className = 'files-card';
    const label = files.length === 1 ? '1 arquivo alterado' : `${files.length} arquivos alterados`;
    card.innerHTML = `
      <div class="files-card-head">
        ${Icons.edit(13)}
        <span>${esc(label)}</span>
      </div>
      <div class="files-chips-list">
        ${files.map((f) => {
          const act = ['create', 'delete', 'edit'].includes(f.action) ? f.action : 'edit';
          const badge = act === 'create' ? '+' : (act === 'delete' ? '−' : '•');
          return `<span class="file-chip action-${act}" title="${esc(f.path || f.label)}"><span class="file-chip-badge">${badge}</span><span>${esc(f.label || f.path)}</span></span>`;
        }).join('')}
      </div>
    `;
    return card;
  }

  function buildToolsCard(msgId, tools, activitySummary) {
    const runningCount = tools.filter((t) => t.status === 'running').length;
    const key = `tl:${msgId}`;
    const isOpen = expandedToolsCards.has(key) || runningCount > 0;

    const baseLabel = activitySummary || (tools.length === 1 ? '1 comando executado' : `${tools.length} comandos executados`);
    const runningSuffix = runningCount > 0 && !/execu/i.test(baseLabel) ? ` • ${runningCount} em execução` : '';

    const card = document.createElement('div');
    card.className = `tools-card${isOpen ? ' open' : ''}`;
    card.innerHTML = `
      <button type="button" class="tools-header" aria-expanded="${isOpen ? 'true' : 'false'}">
        <span class="tools-header-left">
          ${runningCount > 0 ? '<span class="live-spinner"></span>' : Icons.cmd(14)}
          <span>${esc(baseLabel + runningSuffix)}</span>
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

    if (pendingConversationId != null) {
      liveStatusBanner.hidden = false;
      liveStatusText.textContent = `Carregando conversa "${pendingConversationTitle}"...`;
    } else if (snap.isBusy) {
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
          bubble.appendChild(buildToolsCard(msgKey, m.tools, m.activitySummary));
        }

        // Arquivos alterados
        if (Array.isArray(m.files) && m.files.length > 0) {
          bubble.appendChild(buildFilesCard(m.files));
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
    const meta = sess ? inferDeviceMeta(sess) : { deviceType: 'desktop', deviceTypeLabel: 'Desktop', friendlyName: 'Computador', hostname: '-', osUser: '', osName: '-', detectedFriendlyName: 'Computador' };
    const devType = meta.deviceType || (hw && hw.deviceType) || 'desktop';
    const typeLabel = meta.deviceTypeLabel || (hw && hw.deviceTypeLabel) || 'Desktop';
    const friendly = meta.friendlyName || (hw && hw.friendlyName) || 'Computador';
    const hostname = (hw && hw.hostname) || meta.hostname;
    const osUser = (hw && hw.osUser) || meta.osUser || 'Não informado nesta versão';

    hwModalIcon.innerHTML = Icons.deviceIcon(devType, 24);
    hwModalTitle.textContent = friendly;
    hwModalSubtitle.textContent = `${typeLabel} • ${hostname}${hw?.osUser ? ` • usuário: ${hw.osUser}` : ''}`;

    const ramPct = hw && typeof hw.ramUsedPct === 'number' ? hw.ramUsedPct : null;
    const ramClass = ramPct != null ? (ramPct >= 88 ? 'critical' : (ramPct >= 72 ? 'high' : '')) : '';
    const modelLine = [hw?.manufacturer, hw?.productVersion || hw?.model].filter(Boolean).join(' ') || '-';
    const motherboardLine = hw?.motherboard || [hw?.motherboardManufacturer, hw?.motherboardModel].filter(Boolean).join(' ') || '';

    let chosenIcon = devType;

    hwModalBody.innerHTML = `
      <div class="hw-customize-card">
        <div class="machine-editor-label">Personalizar nome e ícone deste equipamento</div>
        <div class="machine-editor" style="border:none;padding:0;background:transparent;">
          <input type="text" id="hwCustomNameInput" maxlength="60" value="${esc(friendly)}" placeholder="${esc(meta.detectedFriendlyName || hostname)}">
          <div class="icon-picker-grid" id="hwIconPicker">
            ${ICON_CHOICES.map((opt) => `
              <button type="button" class="icon-pick-btn${chosenIcon === opt.id ? ' selected' : ''}" data-hw-icon="${opt.id}">
                ${Icons.deviceIcon(opt.id, 17)}
                <span>${opt.label}</span>
              </button>
            `).join('')}
          </div>
          <div class="machine-editor-footer">
            <button type="button" class="btn btn-ghost btn-xs" id="hwResetProfileBtn">Restaurar padrão</button>
            <button type="button" class="btn btn-primary btn-xs" id="hwSaveProfileBtn">Salvar alterações</button>
          </div>
        </div>
      </div>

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
          <div class="hw-cell-label">Modelo do equipamento</div>
          <div class="hw-cell-value">${esc(typeLabel)}${modelLine !== '-' ? ` • ${esc(modelLine)}` : ''}</div>
        </div>
        <div class="hw-cell">
          <div class="hw-cell-label">Placa-mãe</div>
          <div class="hw-cell-value">${esc(motherboardLine || 'Não informada')}</div>
        </div>
        <div class="hw-cell full">
          <div class="hw-cell-label">Processador (CPU)</div>
          <div class="hw-cell-value">${esc(hw?.cpuModel || meta.cpuModel || 'Não informado')}${hw?.cpuCores ? ` — ${hw.cpuCores} threads` : ''}</div>
        </div>
        <div class="hw-cell full">
          <div class="hw-cell-label">Memória RAM</div>
          ${hw?.ramTotalGb ? `
            <div class="hw-cell-value">${esc(`${hw.ramUsedGb ?? (hw.ramTotalGb - (hw.ramFreeGb || 0)).toFixed(1)} GB em uso de ${hw.ramTotalGb} GB (${ramPct ?? 0}%) — ${hw.ramFreeGb ?? '-'} GB livre`)}</div>
            ${hw.ramSummary ? `<div class="hw-cell-sub">${esc(hw.ramSummary)}</div>` : ''}
            <div class="ram-bar-track"><div class="ram-bar-fill ${ramClass}" style="width:${Math.min(100, Math.max(0, ramPct || 0))}%"></div></div>
          ` : '<div class="hw-cell-value">Aguardando dados do Helper Node...</div>'}
        </div>
        ${hw?.gpuModel ? `
          <div class="hw-cell full">
            <div class="hw-cell-label">Placa de Vídeo (GPU)</div>
            <div class="hw-cell-value">${esc(hw.gpuModel)}</div>
          </div>
        ` : ''}
        <div class="hw-cell">
          <div class="hw-cell-label">Sistema Operacional</div>
          <div class="hw-cell-value">${esc(hw?.osName || meta.osName || '-')}${hw?.arch ? ` (${esc(hw.arch)})` : ''}</div>
        </div>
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
      ${!hw ? '<p style="font-size:12px;color:var(--text-muted);">Atualize e reinicie o Helper Node neste equipamento para enviar modelo, placa-mãe, CPU, GPU e RAM completos.</p>' : ''}
    `;

    const hwPickerBtns = hwModalBody.querySelectorAll('[data-hw-icon]');
    hwPickerBtns.forEach((b) => {
      b.addEventListener('click', () => {
        chosenIcon = b.dataset.hwIcon;
        hwPickerBtns.forEach((other) => other.classList.toggle('selected', other === b));
      });
    });

    const hwNameInput = hwModalBody.querySelector('#hwCustomNameInput');
    hwModalBody.querySelector('#hwSaveProfileBtn')?.addEventListener('click', () => {
      if (!sess) return;
      saveMachineCustomization(sess, {
        customName: hwNameInput ? hwNameInput.value.trim() : '',
        customDeviceType: chosenIcon,
      });
    });

    hwModalBody.querySelector('#hwResetProfileBtn')?.addEventListener('click', () => {
      if (!sess) return;
      saveMachineCustomization(sess, { customName: '', customDeviceType: '' });
    });
  }

  function openHardwareModalForSession(sess) {
    if (!sess) return;
    const hw = resolveHardwareForSession(sess);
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
    clearPendingConversation();
    lastConfirmedConversationId = null;
    userScrolledUp = false;
    if (currentSnapshot && currentSnapshot.sessionId === selectedSessionId) {
      currentSnapshot = {
        ...currentSnapshot,
        conversationId: null,
        conversationTitle: 'Novo chat',
        messages: [],
      };
    }
    renderConversationsList();
    updateTopbar();
    sendViewerCmd({ type: 'new-chat', targetSessionId: selectedSessionId });
    closeDrawer();
  });

  btnRefreshSession?.addEventListener('click', () => {
    syncPresenceAndRefresh({ quiet: false });
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentAccount) {
      syncPresenceAndRefresh({ quiet: false });
    }
  });

  window.addEventListener('online', () => {
    if (currentAccount) {
      syncPresenceAndRefresh({ quiet: false });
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
