// app.js — Ask-Chat // Controle remoto multi-máquina e multi-sessão do Helper Node via Conta Google.
// Compatível diretamente com sessões do Helper Node já abertas no PC (sem códigos extras).

(function () {
  'use strict';

  const ABLY_KEY_URL = 'https://abra-api.top/notifications/retrieve?key=YXNrLWNoYXQtYXBpa2V5LWhlbHBlci1ub2Rl';
  const STORAGE_ACCOUNT = 'askchat_google_account_v2';
  const STORAGE_SAVED_ACCOUNTS = 'askchat_saved_accounts_v1';
  const STORAGE_CLIENT_ID = 'askchat_google_client_id_v1';
  const STORAGE_THEME = 'askchat_theme_v2';
  const STORAGE_MACHINE_PREFS = 'askchat_machine_prefs_v1';
  const STORAGE_SIDEBAR_COLLAPSED = 'askchat_sidebar_collapsed_v1';
  const STORAGE_CONVS_COLLAPSED = 'askchat_convs_collapsed_v1';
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
  let currentWorkspace = { enabled: true, folders: [], files: [] };
  let cachedConversations = [];
  const cachedHardwareByMachine = new Map();
  let userScrolledUp = false;

  // Estado do Explorer Remoto (somente leitura)
  const explorerState = {
    open: false,
    mode: 'switch-folder', // 'switch-folder' | 'attach-folder' | 'attach-file'
    loading: false,
    requestId: null,
    timeoutTimer: null,
    data: null,
    notice: null,
    noticeTimer: null,
  };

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
  const authNotice = $('authNotice');
  const savedAccountsBlock = $('savedAccountsBlock');
  const savedAccountsList = $('savedAccountsList');
  const gisReadyBlock = $('gisReadyBlock');
  const gisSetupDetails = $('gisSetupDetails');
  const gisButtonWrap = $('gisButtonWrap');
  const btnResetClientId = $('btnResetClientId');
  const accountLoginForm = $('accountLoginForm');
  const googleEmailInput = $('googleEmailInput');
  const googleClientIdInput = $('googleClientIdInput');
  const btnSaveClientId = $('btnSaveClientId');
  const authDevicePreview = $('authDevicePreview');

  const sideDrawer = $('sideDrawer');
  const drawerBackdrop = $('drawerBackdrop');
  const btnOpenDrawer = $('btnOpenDrawer');
  const btnCloseDrawer = $('btnCloseDrawer');
  const btnCollapseSidebar = $('btnCollapseSidebar');
  const btnExpandSidebar = $('btnExpandSidebar');
  const sidebarConvsBlock = $('sidebarConvsBlock');
  const btnToggleConversations = $('btnToggleConversations');
  const convsCollapseChevron = $('convsCollapseChevron');
  const convsCount = $('convsCount');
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
  const workspaceBar = $('workspaceBar');
  const workspaceBarItems = $('workspaceBarItems');
  const btnWsSwitchFolder = $('btnWsSwitchFolder');
  const btnWsAttachFolder = $('btnWsAttachFolder');
  const btnWsAttachFile = $('btnWsAttachFile');
  const btnWsClearAll = $('btnWsClearAll');
  const mobileSessionsBar = $('mobileSessionsBar');
  const liveStatusBanner = $('liveStatusBanner');
  const liveStatusText = $('liveStatusText');
  const messagesViewport = $('messagesViewport');
  const btnScrollBottom = $('btnScrollBottom');

  const remoteComposer = $('remoteComposer');
  const remotePromptInput = $('remotePromptInput');
  const btnSendPrompt = $('btnSendPrompt');
  const btnStopAi = $('btnStopAi');

  const explorerModal = $('explorerModal');
  const explorerModalIcon = $('explorerModalIcon');
  const explorerModalTitle = $('explorerModalTitle');
  const explorerModalSubtitle = $('explorerModalSubtitle');
  const btnCloseExplorerModal = $('btnCloseExplorerModal');
  const btnExplorerRoots = $('btnExplorerRoots');
  const btnExplorerUp = $('btnExplorerUp');
  const btnExplorerRefresh = $('btnExplorerRefresh');
  const explorerFilterIcon = $('explorerFilterIcon');
  const explorerFilterInput = $('explorerFilterInput');
  const explorerBreadcrumbs = $('explorerBreadcrumbs');
  const explorerNotice = $('explorerNotice');
  const explorerBody = $('explorerBody');
  const explorerFooterMeta = $('explorerFooterMeta');
  const explorerSecurityBadge = $('explorerSecurityBadge');
  const btnExplorerConfirmCurrent = $('btnExplorerConfirmCurrent');
  const btnExplorerDone = $('btnExplorerDone');

  const hardwareModal = $('hardwareModal');
  const hwModalIcon = $('hwModalIcon');
  const hwModalTitle = $('hwModalTitle');
  const hwModalSubtitle = $('hwModalSubtitle');
  const hwModalBody = $('hwModalBody');
  const btnCloseHwModal = $('btnCloseHwModal');

  const aiConfigModal = $('aiConfigModal');
  const btnCloseAiConfigModal = $('btnCloseAiConfigModal');
  const btnCancelAiConfig = $('btnCancelAiConfig');
  const btnApplyAiConfig = $('btnApplyAiConfig');
  const aiProviderSelect = $('aiProviderSelect');
  const aiModelSelect = $('aiModelSelect');
  const aiConfigNotice = $('aiConfigNotice');
  const aiConfigState = {
    open: false,
    loading: false,
    saving: false,
    isBusy: false,
    activeProvider: '',
    activeModel: '',
    providers: [],
    timeoutTimer: null,
  };

  // ================= ÍCONES ESTÁTICOS =================
  function mountStaticIcons() {
    $('authShieldIcon').innerHTML = Icons.shield(19);
    $('btnOpenDrawer').innerHTML = Icons.menu(19);
    $('btnCloseDrawer').innerHTML = Icons.x(18);
    if (btnCollapseSidebar) btnCollapseSidebar.innerHTML = Icons.panelLeftClose(17);
    if (btnExpandSidebar) btnExpandSidebar.innerHTML = Icons.panelLeftOpen(17);
    if (convsCollapseChevron) convsCollapseChevron.innerHTML = Icons.chevronDown(13);
    $('btnNewChatIcon').innerHTML = Icons.plus(13);
    $('convSearchIcon').innerHTML = Icons.search(14);
    $('btnHardwareIcon').innerHTML = Icons.cpu(15);
    $('btnRefreshSession').innerHTML = Icons.refresh(16);
    $('btnScrollBottomIcon').innerHTML = Icons.arrowDown(14);
    $('btnSendPrompt').innerHTML = Icons.send(16);
    $('btnStopAi').innerHTML = `${Icons.stop(12)}<span>Parar</span>`;
    $('btnCloseHwModal').innerHTML = Icons.x(18);
    if (btnCloseAiConfigModal) btnCloseAiConfigModal.innerHTML = Icons.x(18);
    $('btnLogout').innerHTML = `${Icons.logout(14)}<span>Trocar / Sair</span>`;

    if (btnWsSwitchFolder) btnWsSwitchFolder.innerHTML = `${Icons.swap(12)}<span>Trocar pasta</span>`;
    if (btnWsAttachFolder) btnWsAttachFolder.innerHTML = `${Icons.folderPlus(12)}<span>+ Pasta</span>`;
    if (btnWsAttachFile) btnWsAttachFile.innerHTML = `${Icons.paperclip(12)}<span>+ Arquivo</span>`;
    if (btnWsClearAll) btnWsClearAll.innerHTML = `${Icons.trash(12)}<span>Limpar</span>`;

    if (explorerModalIcon) explorerModalIcon.innerHTML = Icons.folder(18);
    if (btnCloseExplorerModal) btnCloseExplorerModal.innerHTML = Icons.x(18);
    if (btnExplorerRoots) btnExplorerRoots.innerHTML = `${Icons.hardDrive(13)}<span>Raízes</span>`;
    if (btnExplorerUp) btnExplorerUp.innerHTML = `${Icons.arrowLeft(13)}<span>Voltar</span>`;
    if (btnExplorerRefresh) btnExplorerRefresh.innerHTML = Icons.refresh(14);
    if (explorerFilterIcon) explorerFilterIcon.innerHTML = Icons.search(13);
    if (explorerSecurityBadge) explorerSecurityBadge.innerHTML = `${Icons.shield(12)}<span>Somente leitura</span>`;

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

  // ================= DRAWER MOBILE & SIDEBAR DESKTOP =================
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

  function setDesktopSidebarCollapsed(collapsed, { persist = true } = {}) {
    const next = !!collapsed;
    appShell?.classList.toggle('sidebar-collapsed', next);
    if (btnCollapseSidebar) {
      btnCollapseSidebar.setAttribute('aria-expanded', next ? 'false' : 'true');
    }
    if (btnExpandSidebar) {
      btnExpandSidebar.setAttribute('aria-expanded', next ? 'false' : 'true');
    }
    if (persist) {
      try { localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED, next ? '1' : '0'); } catch (_) {}
    }
  }

  function toggleDesktopSidebar() {
    const isCollapsed = !!appShell?.classList.contains('sidebar-collapsed');
    setDesktopSidebarCollapsed(!isCollapsed);
  }

  btnCollapseSidebar?.addEventListener('click', () => setDesktopSidebarCollapsed(true));
  btnExpandSidebar?.addEventListener('click', () => setDesktopSidebarCollapsed(false));

  // ================= COLAPSAR / EXPANDIR CONVERSAS =================
  function setConversationsCollapsed(collapsed, { persist = true } = {}) {
    const next = !!collapsed;
    sidebarConvsBlock?.classList.toggle('collapsed', next);
    sideDrawer?.classList.toggle('convs-collapsed', next);
    if (btnToggleConversations) {
      btnToggleConversations.setAttribute('aria-expanded', next ? 'false' : 'true');
      btnToggleConversations.title = next ? 'Expandir conversas' : 'Recolher conversas';
    }
    if (persist) {
      try { localStorage.setItem(STORAGE_CONVS_COLLAPSED, next ? '1' : '0'); } catch (_) {}
    }
  }

  btnToggleConversations?.addEventListener('click', () => {
    const isCollapsed = !!sidebarConvsBlock?.classList.contains('collapsed');
    setConversationsCollapsed(!isCollapsed);
  });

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

  // ================= GOOGLE IDENTITY SERVICES (OAUTH REAL COM VALIDAÇÃO) =================
  function showAuthNotice(type, message) {
    if (!authNotice) return;
    if (!message) {
      authNotice.hidden = true;
      authNotice.textContent = '';
      return;
    }
    authNotice.hidden = false;
    authNotice.className = `auth-notice ${type || 'info'}`;
    authNotice.innerHTML = `${type === 'error' || type === 'warn' ? Icons.alert(15) : Icons.shield(15)}<span>${esc(message)}</span>`;
  }

  function isValidGoogleClientId(val) {
    const s = String(val || '').trim();
    if (!s || s.includes('@')) return false;
    if (/helpernode\.apps\.googleusercontent\.com/i.test(s)) return false;
    if (/^123456\d*-abc\.apps\.googleusercontent\.com$/i.test(s)) return false;
    return /^\d{6,}-[a-z0-9._-]+\.apps\.googleusercontent\.com$/i.test(s);
  }

  function getConfiguredClientId() {
    const urlParam = new URLSearchParams(window.location.search).get('client_id');
    if (urlParam) {
      if (isValidGoogleClientId(urlParam)) {
        localStorage.setItem(STORAGE_CLIENT_ID, urlParam.trim());
      } else {
        showAuthNotice('warn', 'O parâmetro client_id da URL é inválido e foi ignorado.');
      }
    }
    const cfg = String((window.ASKCHAT_CONFIG && window.ASKCHAT_CONFIG.GOOGLE_CLIENT_ID) || '').trim();
    const saved = String(localStorage.getItem(STORAGE_CLIENT_ID) || '').trim();

    // Auto-limpa Client ID corrompido salvo anteriormente no navegador (evita loop de invalid_client)
    if (saved && !isValidGoogleClientId(saved)) {
      localStorage.removeItem(STORAGE_CLIENT_ID);
      showAuthNotice('warn', 'Um Google Client ID inválido salvo neste navegador foi removido automaticamente. Entre diretamente com seu e-mail Google abaixo.');
    }

    if (isValidGoogleClientId(cfg)) return cfg;
    if (isValidGoogleClientId(saved)) return saved;
    return '';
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
    if (googleClientIdInput) googleClientIdInput.value = clientId;

    if (!clientId) {
      if (gisReadyBlock) gisReadyBlock.hidden = true;
      return;
    }

    if (gisReadyBlock) gisReadyBlock.hidden = false;
    if (gisSetupDetails) gisSetupDetails.open = false;

    if (!window.google?.accounts?.id || !gisButtonWrap) return;
    try {
      window.google.accounts.id.initialize({
        client_id: clientId,
        auto_select: false,
        cancel_on_tap_outside: true,
        itp_support: true,
        callback: (response) => {
          const payload = decodeJwtPayload(response && response.credential);
          if (payload && payload.email) {
            showAuthNotice(null, '');
            completeAccountSignIn({
              email: payload.email.trim().toLowerCase(),
              name: payload.name || payload.email.split('@')[0],
              picture: payload.picture || '',
              authMethod: 'google-oauth',
            });
          } else {
            showAuthNotice('error', 'Não foi possível ler a conta retornada pelo Google. Use o acesso direto pelo e-mail abaixo.');
          }
        },
      });
      gisButtonWrap.innerHTML = '';
      window.google.accounts.id.renderButton(gisButtonWrap, {
        theme: document.body.getAttribute('data-theme') === 'light' ? 'outline' : 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        width: 340,
      });
    } catch (e) {
      console.warn('[AskChat] GIS aviso:', e.message);
      showAuthNotice('warn', 'O botão Google OAuth não pôde ser inicializado neste navegador. Conecte diretamente pelo e-mail Google abaixo.');
    }
  }

  btnSaveClientId?.addEventListener('click', () => {
    const val = (googleClientIdInput?.value || '').trim();
    if (!val) {
      localStorage.removeItem(STORAGE_CLIENT_ID);
      showAuthNotice('info', 'Client ID removido. Use o acesso direto com seu e-mail Google.');
      initGoogleIdentityButton();
      return;
    }
    if (val.includes('@')) {
      showAuthNotice('warn', 'Isso parece um e-mail, não um Google Cloud Client ID. Para entrar com e-mail, use o campo principal acima.');
      if (googleEmailInput) {
        googleEmailInput.value = val.toLowerCase();
        googleEmailInput.focus();
      }
      return;
    }
    if (!isValidGoogleClientId(val)) {
      showAuthNotice('error', 'Client ID inválido. Ele deve ter o formato "<numeros>-<hash>.apps.googleusercontent.com" (tipo Web application no Google Cloud Console).');
      return;
    }
    localStorage.setItem(STORAGE_CLIENT_ID, val);
    showAuthNotice('info', 'Google OAuth Client ID ativado. Se aparecer erro invalid_client ou origin_mismatch, verifique se "https://ask-chat.netlify.app" está em Authorized JavaScript origins no Google Cloud.');
    initGoogleIdentityButton();
  });

  btnResetClientId?.addEventListener('click', () => {
    localStorage.removeItem(STORAGE_CLIENT_ID);
    if (googleClientIdInput) googleClientIdInput.value = '';
    if (window.ASKCHAT_CONFIG) window.ASKCHAT_CONFIG.GOOGLE_CLIENT_ID = '';
    if (gisButtonWrap) gisButtonWrap.innerHTML = '';
    if (gisReadyBlock) gisReadyBlock.hidden = true;
    showAuthNotice('info', 'Client ID OAuth removido. Conecte diretamente com seu e-mail Google abaixo.');
  });

  // ================= LOGIN / LOGOUT + CONTAS SALVAS =================
  function loadSavedAccountsHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_SAVED_ACCOUNTS);
      const list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) return [];
      return list.filter((a) => a && a.email && String(a.email).includes('@'));
    } catch (_) {
      return [];
    }
  }

  function rememberAccountInHistory(acc) {
    if (!acc || !acc.email) return;
    const email = String(acc.email).trim().toLowerCase();
    const list = loadSavedAccountsHistory().filter((a) => String(a.email).toLowerCase() !== email);
    list.unshift({
      email,
      name: (acc.name || email.split('@')[0]).trim(),
      picture: acc.picture || '',
      lastUsedAt: Date.now(),
    });
    try {
      localStorage.setItem(STORAGE_SAVED_ACCOUNTS, JSON.stringify(list.slice(0, 6)));
    } catch (_) {}
  }

  function removeAccountFromHistory(email) {
    const target = String(email || '').trim().toLowerCase();
    const list = loadSavedAccountsHistory().filter((a) => String(a.email).toLowerCase() !== target);
    try {
      localStorage.setItem(STORAGE_SAVED_ACCOUNTS, JSON.stringify(list));
    } catch (_) {}
    renderSavedAccountsList();
  }

  function renderSavedAccountsList() {
    if (!savedAccountsBlock || !savedAccountsList) return;
    const list = loadSavedAccountsHistory();
    if (list.length === 0) {
      savedAccountsBlock.hidden = true;
      savedAccountsList.innerHTML = '';
      return;
    }
    savedAccountsBlock.hidden = false;
    savedAccountsList.innerHTML = '';
    list.forEach((acc) => {
      const row = document.createElement('div');
      row.className = 'saved-account-row';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'saved-account-btn';
      const initial = (acc.name || acc.email).charAt(0).toUpperCase();
      btn.innerHTML = `
        <span class="saved-account-avatar">${acc.picture ? `<img src="${esc(acc.picture)}" alt="">` : esc(initial)}</span>
        <span class="saved-account-meta">
          <span class="saved-account-name">${esc(acc.name || acc.email.split('@')[0])}</span>
          <span class="saved-account-email">${esc(acc.email)}</span>
        </span>
      `;
      btn.addEventListener('click', () => {
        showAuthNotice(null, '');
        completeAccountSignIn({
          email: acc.email,
          name: acc.name,
          picture: acc.picture || '',
          authMethod: 'account-email',
        });
      });

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'saved-account-remove';
      rm.title = `Remover ${acc.email} da lista`;
      rm.setAttribute('aria-label', `Remover ${acc.email}`);
      rm.innerHTML = Icons.x(14);
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        removeAccountFromHistory(acc.email);
      });

      row.appendChild(btn);
      row.appendChild(rm);
      savedAccountsList.appendChild(row);
    });
  }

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
      authMethod: acc.authMethod || 'account-email',
    };
    localStorage.setItem(STORAGE_ACCOUNT, JSON.stringify(currentAccount));
    rememberAccountInHistory(currentAccount);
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
    if (!email || !email.includes('@')) {
      showAuthNotice('error', 'Informe um endereço de e-mail Google válido.');
      return;
    }
    showAuthNotice(null, '');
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
    currentWorkspace = { enabled: true, folders: [], files: [] };
    closeExplorerModal();
    clearPendingConversation();
    lastConfirmedConversationId = null;
    appShell.hidden = true;
    authScreen.hidden = false;
    renderSavedAccountsList();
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
      if (snap.workspace && typeof snap.workspace === 'object') {
        syncWorkspaceState(snap.workspace);
      } else if (Array.isArray(snap.projects) && snap.projects.length > 0 && currentWorkspace.folders.length === 0) {
        syncWorkspaceState({
          enabled: true,
          folders: snap.projects.map((name, i) => ({ id: `p-${i}`, name, path: '', fileCount: 0 })),
          files: [],
        });
      }
      renderSnapshot(snap);
      if (aiConfigState.open) {
        aiConfigState.isBusy = !!snap.isBusy;
        if (!aiConfigState.isBusy && !aiConfigState.loading && !aiConfigState.saving && aiConfigNotice && aiConfigNotice.classList.contains('is-warn')) {
          setAiConfigNotice('A IA finalizou! Agora você pode trocar o provedor ou modelo.', 'success');
        }
        renderAiConfigModalState();
      }
    });

    channel.subscribe('fs-list-result', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      if (data.viewerId && data.viewerId !== viewerId) return;
      handleFsListResult(data);
    });

    channel.subscribe('workspace-action-result', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      if (data.viewerId && data.viewerId !== viewerId) return;
      handleWorkspaceActionResult(data);
    });

    channel.subscribe('ai-config-state', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      if (data.viewerId && data.viewerId !== viewerId) return;
      handleAiConfigState(data);
    });

    channel.subscribe('ai-config-result', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      if (data.viewerId && data.viewerId !== viewerId) return;
      handleAiConfigResult(data);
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
      currentWorkspace = { enabled: true, folders: [], files: [] };
      cachedConversations = [];
      closeExplorerModal();
      clearPendingConversation();
      lastConfirmedConversationId = null;
      renderNoSessionsStage();
      renderConversationsList();
      renderWorkspaceBar();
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
    if (aiConfigState.open) closeAiConfigModal();

    selectedSessionId = sessionId;
    preferredMachineId = sess.machineId || sess.hostname || null;
    currentSnapshot = null;
    currentWorkspace = {
      enabled: true,
      folders: Array.isArray(sess.projects)
        ? sess.projects.map((name, i) => ({ id: `p-${i}`, name, path: '', fileCount: 0 }))
        : [],
      files: [],
    };
    cachedConversations = [];
    userScrolledUp = false;
    closeExplorerModal();
    clearPendingConversation();
    lastConfirmedConversationId = sess.conversationId != null ? sess.conversationId : null;

    renderMachinesSidebar();
    renderMobileSessionsBar();
    renderWorkspaceBar();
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
      if (workspaceBar) workspaceBar.hidden = true;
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
    const folderCount = currentWorkspace.folders.length;
    const fileCount = currentWorkspace.files.length;
    if (folderCount > 0) {
      const label = folderCount === 1 ? currentWorkspace.folders[0].name : `${folderCount} pastas`;
      chips.push(`<span class="meta-chip">${Icons.folder(12)}<span>${esc(label)}</span></span>`);
    } else {
      const projects = (snap && snap.projects) || sess.projects || [];
      if (projects.length > 0) {
        chips.push(`<span class="meta-chip">${Icons.folder(12)}<span>${esc(projects[0])}</span></span>`);
      }
    }
    if (fileCount > 0) {
      chips.push(`<span class="meta-chip">${Icons.file(12)}<span>${fileCount} ${fileCount === 1 ? 'arquivo' : 'arquivos'}</span></span>`);
    }
    const model = (snap && snap.model) || meta.aiModel || '';
    const isBusy = !!(snap && snap.isBusy);
    const chipLabel = model ? `${model} ▾` : 'Trocar IA ▾';
    const chipTitle = isBusy
      ? 'IA em execução — aguarde finalizar para trocar o provedor/modelo'
      : 'Trocar provedor e modelo de IA no servidor';
    chips.push(
      `<button type="button" class="meta-chip meta-chip-btn${isBusy ? ' is-busy' : ''}" id="btnOpenAiConfig" title="${esc(chipTitle)}"><span>${esc(chipLabel)}</span></button>`
    );
    contextMetaChips.innerHTML = chips.join('');
    const btnOpenAiConfig = $('btnOpenAiConfig');
    if (btnOpenAiConfig) {
      btnOpenAiConfig.addEventListener('click', () => openAiConfigModal());
    }
    renderWorkspaceBar();
  }

  // ================= TROCA REMOTA DE PROVEDOR & MODELO DE IA =================
  function setAiConfigNotice(text, type = 'info') {
    if (!aiConfigNotice) return;
    if (!text) {
      aiConfigNotice.hidden = true;
      aiConfigNotice.textContent = '';
      aiConfigNotice.className = 'ai-config-notice';
      return;
    }
    aiConfigNotice.hidden = false;
    aiConfigNotice.textContent = text;
    aiConfigNotice.className = `ai-config-notice is-${type}`;
  }

  function populateAiModelsForProvider(providerId, preferredModel = '') {
    if (!aiModelSelect) return;
    const entry = aiConfigState.providers.find((p) => p.id === providerId);
    const models = entry && Array.isArray(entry.models) ? entry.models : [];
    if (models.length === 0) {
      aiModelSelect.innerHTML = '<option value="">Padrão do provedor</option>';
      return;
    }
    const selected = preferredModel || (entry && entry.currentModel) || models[0];
    aiModelSelect.innerHTML = models
      .map((m) => `<option value="${esc(m)}"${m === selected ? ' selected' : ''}>${esc(m)}</option>`)
      .join('');
  }

  function renderAiConfigModalState() {
    if (!aiProviderSelect || !aiModelSelect || !btnApplyAiConfig) return;
    const busyNow = !!(aiConfigState.isBusy || (currentSnapshot && currentSnapshot.isBusy));
    const disabled = aiConfigState.loading || aiConfigState.saving || busyNow || aiConfigState.providers.length === 0;

    aiProviderSelect.disabled = aiConfigState.loading || aiConfigState.saving || aiConfigState.providers.length === 0;
    aiModelSelect.disabled = aiProviderSelect.disabled;
    btnApplyAiConfig.disabled = disabled;
    btnApplyAiConfig.textContent = aiConfigState.saving ? 'Aplicando...' : 'Aplicar no Servidor';

    if (busyNow && !aiConfigState.loading) {
      setAiConfigNotice('A IA está executando uma atividade agora. Aguarde concluir para trocar o provedor ou modelo.', 'warn');
    }
  }

  function openAiConfigModal() {
    if (!aiConfigModal || !selectedSessionId) return;
    if (aiConfigState.timeoutTimer) {
      clearTimeout(aiConfigState.timeoutTimer);
      aiConfigState.timeoutTimer = null;
    }
    aiConfigState.open = true;
    aiConfigState.loading = true;
    aiConfigState.saving = false;
    aiConfigState.isBusy = !!(currentSnapshot && currentSnapshot.isBusy);
    aiConfigModal.hidden = false;
    setAiConfigNotice('Carregando provedores e modelos do servidor...', 'info');
    if (aiProviderSelect) aiProviderSelect.innerHTML = '<option value="">Carregando...</option>';
    if (aiModelSelect) aiModelSelect.innerHTML = '<option value="">Carregando...</option>';
    renderAiConfigModalState();

    sendViewerCmd({
      type: 'get-ai-config',
      targetSessionId: selectedSessionId,
      requestId: `aicfg-${Date.now()}`,
    });

    aiConfigState.timeoutTimer = setTimeout(() => {
      if (aiConfigState.open && aiConfigState.loading) {
        aiConfigState.loading = false;
        setAiConfigNotice('O servidor não respondeu a tempo. Verifique se o Helper Node está atualizado e online.', 'error');
        renderAiConfigModalState();
      }
    }, 7000);
  }

  function closeAiConfigModal() {
    if (aiConfigState.timeoutTimer) {
      clearTimeout(aiConfigState.timeoutTimer);
      aiConfigState.timeoutTimer = null;
    }
    aiConfigState.open = false;
    if (aiConfigModal) aiConfigModal.hidden = true;
  }

  function handleAiConfigState(data) {
    if (aiConfigState.timeoutTimer) {
      clearTimeout(aiConfigState.timeoutTimer);
      aiConfigState.timeoutTimer = null;
    }
    aiConfigState.loading = false;
    if (!data.ok) {
      setAiConfigNotice(data.error || 'Não foi possível carregar a configuração de IA.', 'error');
      renderAiConfigModalState();
      return;
    }
    aiConfigState.isBusy = !!data.isBusy;
    aiConfigState.activeProvider = data.activeProvider || '';
    aiConfigState.activeModel = data.activeModel || '';
    aiConfigState.providers = Array.isArray(data.providers) ? data.providers : [];

    if (aiProviderSelect) {
      aiProviderSelect.innerHTML = aiConfigState.providers
        .map((p) => `<option value="${esc(p.id)}"${p.id === aiConfigState.activeProvider ? ' selected' : ''}>${esc(p.label)}</option>`)
        .join('');
    }
    populateAiModelsForProvider(aiConfigState.activeProvider, aiConfigState.activeModel);

    if (aiConfigState.isBusy) {
      setAiConfigNotice('A IA está executando uma atividade agora. Aguarde concluir para trocar o provedor ou modelo.', 'warn');
    } else {
      setAiConfigNotice('', 'info');
    }
    renderAiConfigModalState();
  }

  function handleAiConfigResult(data) {
    aiConfigState.saving = false;
    if (!data.ok) {
      if (data.state) {
        aiConfigState.isBusy = !!data.state.isBusy;
      }
      setAiConfigNotice(data.error || 'Falha ao trocar provedor/modelo.', 'error');
      renderAiConfigModalState();
      return;
    }
    if (data.state) {
      aiConfigState.activeProvider = data.state.activeProvider || aiConfigState.activeProvider;
      aiConfigState.activeModel = data.state.activeModel || aiConfigState.activeModel;
      aiConfigState.isBusy = !!data.state.isBusy;
    }
    setAiConfigNotice('Provedor e modelo atualizados no servidor com sucesso!', 'success');
    renderAiConfigModalState();
    setTimeout(() => {
      if (aiConfigState.open) closeAiConfigModal();
    }, 850);
  }

  if (aiProviderSelect) {
    aiProviderSelect.addEventListener('change', () => {
      populateAiModelsForProvider(aiProviderSelect.value);
    });
  }
  if (btnCloseAiConfigModal) btnCloseAiConfigModal.addEventListener('click', closeAiConfigModal);
  if (btnCancelAiConfig) btnCancelAiConfig.addEventListener('click', closeAiConfigModal);
  if (aiConfigModal) {
    aiConfigModal.addEventListener('click', (e) => {
      if (e.target === aiConfigModal) closeAiConfigModal();
    });
  }
  if (btnApplyAiConfig) {
    btnApplyAiConfig.addEventListener('click', () => {
      if (!selectedSessionId || !aiProviderSelect || !aiModelSelect) return;
      if (currentSnapshot && currentSnapshot.isBusy) {
        setAiConfigNotice('A IA está executando uma atividade agora. Aguarde concluir para trocar.', 'warn');
        renderAiConfigModalState();
        return;
      }
      aiConfigState.saving = true;
      setAiConfigNotice('Aplicando no servidor Helper Node...', 'info');
      renderAiConfigModalState();
      sendViewerCmd({
        type: 'set-ai-config',
        targetSessionId: selectedSessionId,
        provider: aiProviderSelect.value,
        model: aiModelSelect.value,
        requestId: `aisave-${Date.now()}`,
      });
    });
  }

  // ================= WORKSPACE ANEXADO & EXPLORER REMOTO (SOMENTE LEITURA) =================
  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function syncWorkspaceState(ws) {
    if (!ws || typeof ws !== 'object') return;
    currentWorkspace = {
      enabled: ws.enabled !== false,
      folders: Array.isArray(ws.folders) ? ws.folders : [],
      files: Array.isArray(ws.files) ? ws.files : [],
    };
    if (currentSnapshot && currentSnapshot.sessionId === selectedSessionId) {
      currentSnapshot.workspace = currentWorkspace;
      currentSnapshot.projects = currentWorkspace.folders.map((f) => f.name);
    }
    renderWorkspaceBar();
  }

  function renderWorkspaceBar() {
    if (!workspaceBar || !workspaceBarItems) return;
    const sess = getSelectedSession();
    if (!sess) {
      workspaceBar.hidden = true;
      return;
    }

    workspaceBar.hidden = false;
    const folders = currentWorkspace.folders || [];
    const files = currentWorkspace.files || [];
    const total = folders.length + files.length;

    if (btnWsSwitchFolder) {
      btnWsSwitchFolder.innerHTML = folders.length > 0
        ? `${Icons.swap(12)}<span>Trocar pasta</span>`
        : `${Icons.folder(12)}<span>Abrir pasta</span>`;
    }
    if (btnWsClearAll) {
      btnWsClearAll.hidden = total < 2;
    }

    workspaceBarItems.innerHTML = '';

    if (currentWorkspace.enabled === false && total > 0) {
      const pill = document.createElement('span');
      pill.className = 'ws-disabled-pill';
      pill.textContent = 'Modo arquivos OFF';
      pill.title = 'O acesso a arquivos está desligado no Helper Node (será ativado ao anexar via Ask-Chat).';
      workspaceBarItems.appendChild(pill);
    }

    if (total === 0) {
      const empty = document.createElement('span');
      empty.className = 'ws-empty-hint';
      empty.innerHTML = `${Icons.folder(13)}<span>Nenhuma pasta ou arquivo anexado nesta conversa</span>`;
      workspaceBarItems.appendChild(empty);
      return;
    }

    folders.forEach((f) => {
      const chip = document.createElement('div');
      chip.className = 'ws-chip ws-chip-folder';
      const titleParts = [f.path || f.name];
      if (f.fileCount) titleParts.push(`${f.fileCount} arquivos`);
      chip.title = titleParts.join(' • ');

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ws-chip-btn';
      openBtn.innerHTML = `${Icons.folder(12)}<span class="ws-chip-label">${esc(f.name || f.path)}</span>`;
      openBtn.addEventListener('click', () => {
        openExplorerModal('attach-file', f.path || '');
      });
      chip.appendChild(openBtn);

      if (f.id && !String(f.id).startsWith('p-')) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'ws-chip-remove';
        rmBtn.title = `Remover pasta "${f.name}"`;
        rmBtn.setAttribute('aria-label', `Remover pasta ${f.name}`);
        rmBtn.innerHTML = Icons.x(11);
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          sendWorkspaceAction('workspace-remove-item', { id: f.id, path: f.path });
        });
        chip.appendChild(rmBtn);
      }

      workspaceBarItems.appendChild(chip);
    });

    files.forEach((f) => {
      const chip = document.createElement('div');
      chip.className = 'ws-chip ws-chip-file';
      const sizeStr = formatFileSize(f.sizeBytes);
      chip.title = [f.path || f.name, sizeStr].filter(Boolean).join(' • ');

      const labelWrap = document.createElement('span');
      labelWrap.className = 'ws-chip-btn';
      labelWrap.style.cursor = 'default';
      labelWrap.innerHTML = `${Icons.file(12)}<span class="ws-chip-label">${esc(f.name || f.path)}</span>`;
      chip.appendChild(labelWrap);

      if (f.id) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'ws-chip-remove';
        rmBtn.title = `Remover arquivo "${f.name}"`;
        rmBtn.setAttribute('aria-label', `Remover arquivo ${f.name}`);
        rmBtn.innerHTML = Icons.x(11);
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          sendWorkspaceAction('workspace-remove-item', { id: f.id, path: f.path });
        });
        chip.appendChild(rmBtn);
      }

      workspaceBarItems.appendChild(chip);
    });
  }

  function makeRequestId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function showExplorerNotice(type, text, autoHideMs = 4500) {
    if (explorerState.noticeTimer) {
      clearTimeout(explorerState.noticeTimer);
      explorerState.noticeTimer = null;
    }
    if (!text) {
      explorerState.notice = null;
      if (explorerNotice) explorerNotice.hidden = true;
      return;
    }
    explorerState.notice = { type, text };
    if (explorerNotice) {
      explorerNotice.hidden = false;
      explorerNotice.className = `explorer-notice ${type}`;
      const ic = type === 'error' ? Icons.alert(14) : (type === 'ok' ? Icons.check(14) : Icons.shield(14));
      explorerNotice.innerHTML = `${ic}<span>${esc(text)}</span>`;
    }
    if (autoHideMs > 0) {
      explorerState.noticeTimer = setTimeout(() => {
        explorerState.notice = null;
        if (explorerNotice) explorerNotice.hidden = true;
      }, autoHideMs);
    }
  }

  function clearExplorerTimeout() {
    if (explorerState.timeoutTimer) {
      clearTimeout(explorerState.timeoutTimer);
      explorerState.timeoutTimer = null;
    }
  }

  function setExplorerMode(mode) {
    const valid = ['switch-folder', 'attach-folder', 'attach-file'].includes(mode) ? mode : 'switch-folder';
    explorerState.mode = valid;

    if (explorerModalIcon) {
      explorerModalIcon.classList.toggle('mode-file', valid === 'attach-file');
      if (valid === 'switch-folder') explorerModalIcon.innerHTML = Icons.swap(18);
      else if (valid === 'attach-folder') explorerModalIcon.innerHTML = Icons.folderPlus(18);
      else explorerModalIcon.innerHTML = Icons.paperclip(18);
    }

    if (explorerModalTitle) {
      if (valid === 'switch-folder') explorerModalTitle.textContent = 'Trocar Pasta da Conversa';
      else if (valid === 'attach-folder') explorerModalTitle.textContent = 'Anexar Pasta ao Workspace';
      else explorerModalTitle.textContent = 'Anexar Arquivo(s) pelo Caminho';
    }

    if (explorerModalSubtitle) {
      if (valid === 'switch-folder') {
        explorerModalSubtitle.textContent = 'Navegue e selecione a pasta principal • Pastas críticas bloqueadas';
      } else if (valid === 'attach-folder') {
        explorerModalSubtitle.textContent = 'Adicione pastas extras à conversa • Pastas críticas bloqueadas';
      } else {
        explorerModalSubtitle.textContent = 'Abra uma pasta e clique nos arquivos para anexar o caminho';
      }
    }

    renderExplorerModal();
  }

  function openExplorerModal(mode = 'switch-folder', initialPath = '') {
    if (!selectedSessionId || !explorerModal) return;
    explorerState.open = true;
    explorerState.data = null;
    explorerModal.hidden = false;
    if (explorerFilterInput) explorerFilterInput.value = '';
    showExplorerNotice(null, '');
    setExplorerMode(mode);

    if (initialPath) {
      requestFsList(initialPath);
    } else if (mode === 'attach-file' && currentWorkspace.folders.length === 1 && currentWorkspace.folders[0].path) {
      requestFsList(currentWorkspace.folders[0].path);
    } else {
      requestFsRoots();
    }
  }

  function closeExplorerModal() {
    explorerState.open = false;
    explorerState.loading = false;
    explorerState.requestId = null;
    clearExplorerTimeout();
    if (explorerModal) explorerModal.hidden = true;
  }

  function requestFsRoots() {
    if (!selectedSessionId) return;
    const reqId = makeRequestId('fsr');
    explorerState.requestId = reqId;
    explorerState.loading = true;
    if (explorerFilterInput) explorerFilterInput.value = '';
    renderExplorerModal();

    clearExplorerTimeout();
    explorerState.timeoutTimer = setTimeout(() => {
      if (explorerState.requestId === reqId && explorerState.loading) {
        explorerState.loading = false;
        showExplorerNotice('error', 'O Helper Node deste computador não respondeu ao Explorer remoto. Atualize e reinicie o Helper Node no PC.', 0);
        renderExplorerModal();
      }
    }, 5500);

    sendViewerCmd({
      type: 'fs-roots',
      targetSessionId: selectedSessionId,
      requestId: reqId,
    });
  }

  function requestFsList(targetPath, query = '') {
    if (!selectedSessionId) return;
    if (!targetPath) {
      requestFsRoots();
      return;
    }
    const reqId = makeRequestId('fsl');
    explorerState.requestId = reqId;
    explorerState.loading = true;
    renderExplorerModal();

    clearExplorerTimeout();
    explorerState.timeoutTimer = setTimeout(() => {
      if (explorerState.requestId === reqId && explorerState.loading) {
        explorerState.loading = false;
        showExplorerNotice('error', 'Tempo esgotado ao listar esta pasta. Verifique se o Helper Node está online e atualizado.', 0);
        renderExplorerModal();
      }
    }, 5500);

    sendViewerCmd({
      type: 'fs-list',
      targetSessionId: selectedSessionId,
      requestId: reqId,
      path: targetPath,
      query,
    });
  }

  function sendWorkspaceAction(type, extra = {}) {
    if (!selectedSessionId) return;
    const reqId = makeRequestId('wsa');
    sendViewerCmd({
      type,
      targetSessionId: selectedSessionId,
      requestId: reqId,
      ...extra,
    });
  }

  function handleFsListResult(data) {
    if (data.workspace) {
      syncWorkspaceState(data.workspace);
    }
    if (!explorerState.open) return;
    if (data.requestId && explorerState.requestId && data.requestId !== explorerState.requestId) return;

    clearExplorerTimeout();
    explorerState.loading = false;

    if (!data.ok && data.error) {
      showExplorerNotice('error', data.error, 6000);
      // Mantem listagem anterior se houver, ou exibe roots seguras
      if (!explorerState.data) {
        explorerState.data = { ...data, mode: 'roots' };
      }
    } else {
      explorerState.data = data;
    }

    renderExplorerModal();
  }

  function handleWorkspaceActionResult(data) {
    if (data.workspace) {
      syncWorkspaceState(data.workspace);
      updateTopbar();
    }

    if (explorerState.open) {
      if (data.ok) {
        showExplorerNotice('ok', data.message || 'Anexos atualizados com sucesso.');
        // Atualiza flags isAttached da tela atual do Explorer
        const curPath = explorerState.data && explorerState.data.mode === 'dir' ? explorerState.data.currentPath : '';
        if (curPath) {
          requestFsList(curPath, (explorerFilterInput && explorerFilterInput.value.trim()) || '');
        } else {
          requestFsRoots();
        }
      } else {
        showExplorerNotice('error', data.error || 'Não foi possível concluir a ação.', 6000);
      }
      renderExplorerModal();
    } else if (!data.ok && data.error) {
      liveStatusBanner.hidden = false;
      liveStatusText.textContent = data.error;
      setTimeout(() => {
        if (!currentSnapshot?.isBusy && pendingConversationId == null) {
          liveStatusBanner.hidden = true;
        }
      }, 4500);
    }
  }

  function renderExplorerBreadcrumbs(data) {
    if (!explorerBreadcrumbs) return;
    explorerBreadcrumbs.innerHTML = '';

    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.className = `explorer-crumb${!data || data.mode === 'roots' ? ' current' : ''}`;
    rootBtn.textContent = 'Pastas permitidas';
    if (data && data.mode === 'dir') {
      rootBtn.addEventListener('click', () => requestFsRoots());
    }
    explorerBreadcrumbs.appendChild(rootBtn);

    const crumbs = (data && Array.isArray(data.breadcrumbs)) ? data.breadcrumbs : [];
    crumbs.forEach((c, idx) => {
      const sep = document.createElement('span');
      sep.className = 'explorer-crumb-sep';
      sep.innerHTML = Icons.chevronRight(12);
      explorerBreadcrumbs.appendChild(sep);

      const isLast = idx === crumbs.length - 1;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `explorer-crumb${isLast ? ' current' : ''}`;
      btn.textContent = c.name;
      btn.title = c.path;
      if (!isLast) {
        btn.addEventListener('click', () => {
          if (explorerFilterInput) explorerFilterInput.value = '';
          requestFsList(c.path);
        });
      }
      explorerBreadcrumbs.appendChild(btn);
    });
  }

  function renderExplorerModal() {
    if (!explorerState.open || !explorerBody) return;

    const data = explorerState.data;
    const mode = explorerState.mode;
    const folders = currentWorkspace.folders || [];
    const files = currentWorkspace.files || [];

    if (explorerFooterMeta) {
      const fLabel = `${folders.length} ${folders.length === 1 ? 'pasta' : 'pastas'}`;
      const aLabel = `${files.length} ${files.length === 1 ? 'arquivo' : 'arquivos'}`;
      explorerFooterMeta.textContent = `Anexado: ${fLabel} • ${aLabel}`;
    }

    if (btnExplorerUp) {
      btnExplorerUp.disabled = explorerState.loading || !data || data.mode !== 'dir';
    }

    if (btnExplorerConfirmCurrent) {
      const inDir = !!(data && data.mode === 'dir' && data.currentPath);
      const alreadyAttachedCurrent = inDir && folders.some(
        (f) => f.path && f.path.toLowerCase() === String(data.currentPath || '').toLowerCase()
      );
      if (inDir && (mode === 'switch-folder' || (mode === 'attach-folder' && !alreadyAttachedCurrent))) {
        const curName = (data.breadcrumbs && data.breadcrumbs.length > 0)
          ? data.breadcrumbs[data.breadcrumbs.length - 1].name
          : data.currentPath;
        btnExplorerConfirmCurrent.hidden = false;
        btnExplorerConfirmCurrent.innerHTML = mode === 'switch-folder'
          ? `${Icons.swap(12)}<span>Usar "${esc(curName)}"</span>`
          : `${Icons.folderPlus(12)}<span>Anexar "${esc(curName)}"</span>`;
        btnExplorerConfirmCurrent.onclick = () => {
          sendWorkspaceAction(
            mode === 'switch-folder' ? 'workspace-switch-folder' : 'workspace-attach-folder',
            { path: data.currentPath }
          );
        };
      } else {
        btnExplorerConfirmCurrent.hidden = true;
      }
    }

    renderExplorerBreadcrumbs(data);

    if (explorerState.loading && !data) {
      explorerBody.innerHTML = `
        <div class="explorer-empty">
          <span class="live-spinner" style="width:20px;height:20px;color:var(--info);"></span>
          <span>Carregando pastas permitidas do computador...</span>
        </div>
      `;
      return;
    }

    if (!data) {
      explorerBody.innerHTML = `
        <div class="explorer-empty">
          <span>Não foi possível carregar o explorador remoto.</span>
          <button type="button" class="btn btn-secondary btn-xs" id="btnExplorerRetryEmpty">Tentar novamente</button>
        </div>
      `;
      explorerBody.querySelector('#btnExplorerRetryEmpty')?.addEventListener('click', () => requestFsRoots());
      return;
    }

    const filterText = (explorerFilterInput ? explorerFilterInput.value : '').trim().toLowerCase();
    explorerBody.innerHTML = '';

    if (explorerState.loading) {
      const loadingRow = document.createElement('div');
      loadingRow.className = 'explorer-notice info';
      loadingRow.style.margin = '0';
      loadingRow.innerHTML = '<span class="live-spinner"></span><span>Atualizando listagem...</span>';
      explorerBody.appendChild(loadingRow);
    }

    if (data.mode === 'roots') {
      const allRoots = (Array.isArray(data.roots) ? data.roots : []).filter(
        (r) => !filterText || String(r.name || '').toLowerCase().includes(filterText) || String(r.path || '').toLowerCase().includes(filterText)
      );

      const attachedRoots = allRoots.filter((r) => r.kind === 'attached');
      const userRoots = allRoots.filter((r) => r.kind === 'user');
      const driveRoots = allRoots.filter((r) => r.kind === 'drive');

      const renderRootGroup = (title, items) => {
        if (!items.length) return;
        const h = document.createElement('div');
        h.className = 'explorer-section-title';
        h.textContent = title;
        explorerBody.appendChild(h);

        const listEl = document.createElement('div');
        listEl.className = 'explorer-list';

        items.forEach((r) => {
          const row = document.createElement('div');
          row.className = `explorer-row is-dir${r.isAttached ? ' is-attached' : ''}`;

          const mainBtn = document.createElement('button');
          mainBtn.type = 'button';
          mainBtn.className = 'explorer-row-main';
          mainBtn.title = r.path;
          mainBtn.innerHTML = `
            <span class="explorer-row-ic">${r.kind === 'drive' ? Icons.hardDrive(14) : Icons.folder(14)}</span>
            <span class="explorer-row-text">
              <span class="explorer-row-name">${esc(r.name)}</span>
              <span class="explorer-row-sub">${esc(r.path)}</span>
            </span>
          `;
          mainBtn.addEventListener('click', () => {
            if (explorerFilterInput) explorerFilterInput.value = '';
            requestFsList(r.path);
          });

          const actions = document.createElement('div');
          actions.className = 'explorer-row-actions';

          if (r.isAttached) {
            actions.innerHTML += '<span class="explorer-attached-pill">Anexada</span>';
          }

          if (mode === 'switch-folder') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-secondary btn-xs';
            btn.textContent = 'Usar';
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              sendWorkspaceAction('workspace-switch-folder', { path: r.path });
            });
            actions.appendChild(btn);
          } else if (mode === 'attach-folder' && !r.isAttached) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-secondary btn-xs';
            btn.textContent = '+ Anexar';
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              sendWorkspaceAction('workspace-attach-folder', { path: r.path });
            });
            actions.appendChild(btn);
          }

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'icon-btn';
          openBtn.style.width = '28px';
          openBtn.style.height = '28px';
          openBtn.title = 'Abrir pasta';
          openBtn.innerHTML = Icons.chevronRight(14);
          openBtn.addEventListener('click', () => {
            if (explorerFilterInput) explorerFilterInput.value = '';
            requestFsList(r.path);
          });
          actions.appendChild(openBtn);

          row.appendChild(mainBtn);
          row.appendChild(actions);
          listEl.appendChild(row);
        });

        explorerBody.appendChild(listEl);
      };

      renderRootGroup('Anexadas nesta conversa', attachedRoots);
      renderRootGroup('Pastas permitidas do usuário', userRoots);
      renderRootGroup('Discos de dados', driveRoots);

      if (allRoots.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'explorer-empty';
        empty.textContent = filterText ? 'Nenhuma pasta encontrada com esse filtro.' : 'Nenhuma raiz permitida encontrada neste computador.';
        explorerBody.appendChild(empty);
      }
    } else {
      const rawEntries = Array.isArray(data.entries) ? data.entries : [];
      const entries = rawEntries.filter((e) => !filterText || String(e.name || '').toLowerCase().includes(filterText));

      if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'explorer-empty';
        empty.textContent = filterText
          ? 'Nenhum item corresponde ao filtro nesta pasta.'
          : 'Pasta vazia (ou contém apenas itens ocultos/bloqueados).';
        explorerBody.appendChild(empty);
      } else {
        const listEl = document.createElement('div');
        listEl.className = 'explorer-list';

        entries.forEach((entry) => {
          const isDir = entry.type === 'dir';
          const attachedMatch = isDir
            ? folders.find((f) => f.path && f.path.toLowerCase() === String(entry.path || '').toLowerCase())
            : files.find((f) => f.path && f.path.toLowerCase() === String(entry.path || '').toLowerCase());
          const isAttached = !!(entry.isAttached || attachedMatch);

          const isFileReadOnly = !isDir && mode !== 'attach-file';
          const row = document.createElement('div');
          row.className = `explorer-row${isDir ? ' is-dir' : ''}${isAttached ? ' is-attached' : ''}${isFileReadOnly ? ' is-readonly-file' : ''}`;

          const mainBtn = document.createElement('button');
          mainBtn.type = 'button';
          mainBtn.className = 'explorer-row-main';
          mainBtn.title = entry.path;
          if (isFileReadOnly) mainBtn.disabled = true;
          const sizeTxt = !isDir && entry.sizeBytes ? formatFileSize(entry.sizeBytes) : '';
          mainBtn.innerHTML = `
            <span class="explorer-row-ic">${isDir ? Icons.folder(14) : Icons.file(14)}</span>
            <span class="explorer-row-text">
              <span class="explorer-row-name">${esc(entry.name)}</span>
              ${sizeTxt ? `<span class="explorer-row-sub">${esc(sizeTxt)}</span>` : ''}
            </span>
          `;

          if (isDir) {
            mainBtn.addEventListener('click', () => {
              if (explorerFilterInput) explorerFilterInput.value = '';
              requestFsList(entry.path);
            });
          } else if (mode === 'attach-file') {
            mainBtn.addEventListener('click', () => {
              if (isAttached && attachedMatch) {
                sendWorkspaceAction('workspace-remove-item', { id: attachedMatch.id, path: entry.path });
              } else {
                sendWorkspaceAction('workspace-attach-file', { path: entry.path });
              }
            });
          }

          const actions = document.createElement('div');
          actions.className = 'explorer-row-actions';

          if (isAttached) {
            const pill = document.createElement('span');
            pill.className = 'explorer-attached-pill';
            pill.textContent = isDir ? 'Anexada' : 'Anexado';
            actions.appendChild(pill);
          }

          if (isDir) {
            if (mode === 'switch-folder') {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-secondary btn-xs';
              btn.textContent = 'Usar pasta';
              btn.addEventListener('click', (e) => {
                e.stopPropagation();
                sendWorkspaceAction('workspace-switch-folder', { path: entry.path });
              });
              actions.appendChild(btn);
            } else if (mode === 'attach-folder') {
              if (isAttached && attachedMatch) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn btn-ghost btn-danger-ghost btn-xs';
                btn.textContent = 'Remover';
                btn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  sendWorkspaceAction('workspace-remove-item', { id: attachedMatch.id, path: entry.path });
                });
                actions.appendChild(btn);
              } else {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn btn-secondary btn-xs';
                btn.textContent = '+ Anexar';
                btn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  sendWorkspaceAction('workspace-attach-folder', { path: entry.path });
                });
                actions.appendChild(btn);
              }
            }

            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'icon-btn';
            openBtn.style.width = '28px';
            openBtn.style.height = '28px';
            openBtn.title = 'Abrir pasta';
            openBtn.innerHTML = Icons.chevronRight(14);
            openBtn.addEventListener('click', () => {
              if (explorerFilterInput) explorerFilterInput.value = '';
              requestFsList(entry.path);
            });
            actions.appendChild(openBtn);
          } else if (mode === 'attach-file') {
            if (isAttached && attachedMatch) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-ghost btn-danger-ghost btn-xs';
              btn.textContent = 'Remover';
              btn.addEventListener('click', (e) => {
                e.stopPropagation();
                sendWorkspaceAction('workspace-remove-item', { id: attachedMatch.id, path: entry.path });
              });
              actions.appendChild(btn);
            } else {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-secondary btn-xs';
              btn.textContent = '+ Anexar';
              btn.addEventListener('click', (e) => {
                e.stopPropagation();
                sendWorkspaceAction('workspace-attach-file', { path: entry.path });
              });
              actions.appendChild(btn);
            }
          }

          row.appendChild(mainBtn);
          row.appendChild(actions);
          listEl.appendChild(row);
        });

        explorerBody.appendChild(listEl);

        if (data.truncated) {
          const note = document.createElement('div');
          note.className = 'trim-notice';
          note.textContent = `Exibindo os primeiros ${rawEntries.length} de ${data.totalEntries} itens. Use o campo de filtro e pressione Enter para buscar no servidor.`;
          explorerBody.appendChild(note);
        }
      }
    }
  }

  // Listeners da Workspace Bar e Modal do Explorer
  btnWsSwitchFolder?.addEventListener('click', () => openExplorerModal('switch-folder'));
  btnWsAttachFolder?.addEventListener('click', () => openExplorerModal('attach-folder'));
  btnWsAttachFile?.addEventListener('click', () => openExplorerModal('attach-file'));
  btnWsClearAll?.addEventListener('click', () => {
    if (!selectedSessionId) return;
    if (window.confirm('Remover todas as pastas e arquivos anexados desta conversa?')) {
      sendWorkspaceAction('workspace-clear');
    }
  });

  btnExplorerRoots?.addEventListener('click', () => requestFsRoots());
  btnExplorerUp?.addEventListener('click', () => {
    const data = explorerState.data;
    if (!data || data.mode !== 'dir') return;
    if (explorerFilterInput) explorerFilterInput.value = '';
    if (data.parentPath) {
      requestFsList(data.parentPath);
    } else {
      requestFsRoots();
    }
  });
  btnExplorerRefresh?.addEventListener('click', () => {
    const data = explorerState.data;
    if (data && data.mode === 'dir' && data.currentPath) {
      requestFsList(data.currentPath, (explorerFilterInput && explorerFilterInput.value.trim()) || '');
    } else {
      requestFsRoots();
    }
  });
  explorerFilterInput?.addEventListener('input', () => renderExplorerModal());
  explorerFilterInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const data = explorerState.data;
      if (data && data.mode === 'dir' && data.currentPath) {
        requestFsList(data.currentPath, explorerFilterInput.value.trim());
      }
    }
  });
  btnCloseExplorerModal?.addEventListener('click', closeExplorerModal);
  btnExplorerDone?.addEventListener('click', closeExplorerModal);
  explorerModal?.addEventListener('click', (e) => {
    if (e.target === explorerModal) closeExplorerModal();
  });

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
    if (convsCount) {
      convsCount.textContent = String(sess ? cachedConversations.length : 0);
    }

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
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
      if (!appShell.hidden && window.innerWidth > 900) {
        e.preventDefault();
        toggleDesktopSidebar();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (explorerState.open) closeExplorerModal();
      else if (aiConfigState.open) closeAiConfigModal();
      else if (!hardwareModal.hidden) hardwareModal.hidden = true;
    }
  });

  // ================= BOOT =================
  function boot() {
    mountStaticIcons();
    applyTheme(localStorage.getItem(STORAGE_THEME) || 'dark');
    setDesktopSidebarCollapsed(localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED) === '1', { persist: false });
    setConversationsCollapsed(localStorage.getItem(STORAGE_CONVS_COLLAPSED) === '1', { persist: false });
    renderSavedAccountsList();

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
