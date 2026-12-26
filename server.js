// server.js — Controle remoto multi-sessão do Helper Node no Ask-Chat (Mobile-First)
// Autenticação via Conta Google + conexão Ably Realtime no canal privado da conta.

(function () {
  'use strict';

  const ABLY_KEY_URL = 'https://abra-api.top/notifications/retrieve?key=YXNrLWNoYXQtYXBpa2V5LWhlbHBlci1ub2Rl';
  const STORAGE_ACCOUNT_KEY = 'askchat_google_account_v1';
  const STORAGE_CLIENT_ID_KEY = 'askchat_google_client_id_v1';
  const STORAGE_THEME_KEY = 'mcp_chat_theme';

  let currentAccount = null; // { email, name, picture }
  let ablyClient = null;
  let channel = null;
  let viewerId = `viewer-${Math.random().toString(36).slice(2, 10)}`;

  // Mapa de sessões abertas no Helper Node: sessionId -> presence data
  const onlineSessions = new Map();
  let selectedSessionId = null;
  let currentSnapshot = null;
  let userScrolledUp = false;

  // DOM
  const authScreen = document.getElementById('authScreen');
  const appShell = document.getElementById('appShell');
  const gisButtonWrap = document.getElementById('gisButtonWrap');
  const emailLoginForm = document.getElementById('emailLoginForm');
  const googleEmailInput = document.getElementById('googleEmailInput');
  const googleNameInput = document.getElementById('googleNameInput');
  const googleClientIdInput = document.getElementById('googleClientIdInput');
  const btnSaveClientId = document.getElementById('btnSaveClientId');

  const sideDrawer = document.getElementById('sideDrawer');
  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const btnOpenDrawer = document.getElementById('btnOpenDrawer');
  const btnCloseDrawer = document.getElementById('btnCloseDrawer');
  const btnNewChat = document.getElementById('btnNewChat');
  const conversationsList = document.getElementById('conversationsList');
  const accountAvatar = document.getElementById('accountAvatar');
  const accountName = document.getElementById('accountName');
  const accountEmail = document.getElementById('accountEmail');
  const btnThemeToggle = document.getElementById('btnThemeToggle');
  const btnLogout = document.getElementById('btnLogout');

  const activeSessionTitle = document.getElementById('activeSessionTitle');
  const activeSessionSubtitle = document.getElementById('activeSessionSubtitle');
  const connBadge = document.getElementById('connBadge');
  const connText = document.getElementById('connText');
  const btnRefreshSession = document.getElementById('btnRefreshSession');
  const sessionsBar = document.getElementById('sessionsBar');
  const liveStatusBanner = document.getElementById('liveStatusBanner');
  const liveStatusText = document.getElementById('liveStatusText');
  const messagesViewport = document.getElementById('messagesViewport');
  const emptyStage = document.getElementById('emptyStage');
  const emptyStageTitle = document.getElementById('emptyStageTitle');
  const emptyStageDesc = document.getElementById('emptyStageDesc');
  const btnScrollBottom = document.getElementById('btnScrollBottom');

  const remoteComposer = document.getElementById('remoteComposer');
  const remotePromptInput = document.getElementById('remotePromptInput');
  const btnSendPrompt = document.getElementById('btnSendPrompt');
  const btnStopAi = document.getElementById('btnStopAi');

  // ================= TEMA =================
  function applyTheme(theme) {
    document.body.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_THEME_KEY, theme);
  }
  applyTheme(localStorage.getItem(STORAGE_THEME_KEY) || 'dark');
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

  // ================= CRYPTO: MESMO CANAL DO HELPER NODE =================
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

  function decodeJwtPayload(token) {
    try {
      const part = token.split('.')[1];
      const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(
        atob(base64)
          .split('')
          .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      return JSON.parse(json);
    } catch (_) {
      return null;
    }
  }

  // ================= GOOGLE IDENTITY SERVICES (OPCIONAL) =================
  function initGoogleIdentityButton() {
    const clientId = (localStorage.getItem(STORAGE_CLIENT_ID_KEY) || '').trim();
    if (googleClientIdInput && clientId) googleClientIdInput.value = clientId;
    if (!clientId || !window.google || !window.google.accounts || !window.google.accounts.id || !gisButtonWrap) {
      return;
    }
    try {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => {
          const payload = decodeJwtPayload(response && response.credential);
          if (payload && payload.email) {
            completeLogin({
              email: payload.email.trim().toLowerCase(),
              name: payload.name || payload.email.split('@')[0],
              picture: payload.picture || '',
            });
          }
        },
      });
      gisButtonWrap.innerHTML = '';
      gisButtonWrap.style.display = 'flex';
      window.google.accounts.id.renderButton(gisButtonWrap, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        width: 300,
      });
    } catch (e) {
      console.warn('[AskChat] GIS init notice:', e.message);
    }
  }

  btnSaveClientId?.addEventListener('click', () => {
    const val = (googleClientIdInput?.value || '').trim();
    if (val) localStorage.setItem(STORAGE_CLIENT_ID_KEY, val);
    else localStorage.removeItem(STORAGE_CLIENT_ID_KEY);
    initGoogleIdentityButton();
  });

  // ================= AUTH =================
  function loadSavedAccount() {
    try {
      const raw = localStorage.getItem(STORAGE_ACCOUNT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.email && parsed.email.includes('@')) return parsed;
    } catch (_) {}
    return null;
  }

  function completeLogin(account) {
    currentAccount = {
      email: account.email.trim().toLowerCase(),
      name: (account.name || account.email.split('@')[0]).trim(),
      picture: account.picture || '',
    };
    localStorage.setItem(STORAGE_ACCOUNT_KEY, JSON.stringify(currentAccount));
    renderAccountUi();
    authScreen.style.display = 'none';
    appShell.style.display = 'flex';
    connectToGoogleChannel();
  }

  function renderAccountUi() {
    if (!currentAccount) return;
    if (accountName) accountName.textContent = currentAccount.name;
    if (accountEmail) accountEmail.textContent = currentAccount.email;
    if (accountAvatar) {
      if (currentAccount.picture) {
        accountAvatar.innerHTML = `<img src="${escapeAttr(currentAccount.picture)}" alt="Avatar">`;
      } else {
        accountAvatar.textContent = currentAccount.name.charAt(0).toUpperCase();
      }
    }
  }

  emailLoginForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = (googleEmailInput?.value || '').trim().toLowerCase();
    const name = (googleNameInput?.value || '').trim();
    if (!email || !email.includes('@')) return;
    completeLogin({ email, name });
  });

  btnLogout?.addEventListener('click', async () => {
    closeDrawer();
    await disconnectAbly();
    localStorage.removeItem(STORAGE_ACCOUNT_KEY);
    currentAccount = null;
    onlineSessions.clear();
    selectedSessionId = null;
    currentSnapshot = null;
    appShell.style.display = 'none';
    authScreen.style.display = 'flex';
  });

  // ================= ABLY REALTIME =================
  function setConnState(state, text) {
    if (!connBadge || !connText) return;
    connBadge.className = `conn-badge state-${state}`;
    connText.textContent = text;
  }

  async function fetchAblyKey() {
    try {
      const resp = await fetch(ABLY_KEY_URL);
      if (!resp.ok) return null;
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) {
        const item = data[data.length - 1];
        if (item && item.content && item.content.includes('.')) {
          return item.content.trim();
        }
      }
    } catch (e) {
      console.error('[AskChat] Falha ao buscar chave Ably:', e.message);
    }
    return null;
  }

  async function disconnectAbly() {
    try {
      if (channel) await channel.presence.leave();
    } catch (_) {}
    try {
      if (ablyClient) ablyClient.close();
    } catch (_) {}
    channel = null;
    ablyClient = null;
  }

  async function connectToGoogleChannel() {
    if (!currentAccount || !currentAccount.email) return;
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
    });
    ablyClient.connection.on('disconnected', () => setConnState('connecting', 'Reconectando'));
    ablyClient.connection.on('failed', () => setConnState('offline', 'Offline'));

    channel = ablyClient.channels.get(channelName);
    await channel.attach();

    channel.presence.subscribe((member) => {
      if (!member || !member.data || member.data.role !== 'session') return;
      const sid = member.data.sessionId;
      if (!sid) return;
      if (member.action === 'leave') {
        onlineSessions.delete(sid);
        if (selectedSessionId === sid) {
          selectedSessionId = null;
          currentSnapshot = null;
          autoSelectFirstSession();
        }
      } else {
        onlineSessions.set(sid, member.data);
        if (!selectedSessionId) {
          selectSession(sid);
        }
      }
      renderSessionsBar();
      updateHeaderFromSelection();
    });

    channel.subscribe('session-snapshot', (msg) => {
      const snap = msg && msg.data;
      if (!snap || !snap.sessionId) return;
      if (snap.sessionId !== selectedSessionId) return;
      currentSnapshot = snap;
      renderSnapshot(snap);
    });

    channel.subscribe('conversations-list', (msg) => {
      const data = msg && msg.data;
      if (!data || data.sessionId !== selectedSessionId) return;
      renderConversationsList(data.items || []);
    });

    await channel.presence.enter({
      role: 'viewer',
      email: currentAccount.email,
      userAgent: navigator.userAgent.slice(0, 100),
    });

    // Carrega sessões já presentes no canal
    try {
      const members = await channel.presence.get();
      onlineSessions.clear();
      (members || []).forEach((m) => {
        if (m && m.data && m.data.role === 'session' && m.data.sessionId) {
          onlineSessions.set(m.data.sessionId, m.data);
        }
      });
      renderSessionsBar();
      autoSelectFirstSession();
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

  // ================= SESSÕES =================
  function getSortedSessions() {
    return Array.from(onlineSessions.values()).sort((a, b) => {
      const numDiff = (a.sessionNumber || 99) - (b.sessionNumber || 99);
      if (numDiff !== 0) return numDiff;
      return String(a.hostname || '').localeCompare(String(b.hostname || ''));
    });
  }

  function autoSelectFirstSession() {
    const sorted = getSortedSessions();
    if (sorted.length > 0) {
      selectSession(sorted[0].sessionId);
    } else {
      selectedSessionId = null;
      currentSnapshot = null;
      renderEmptyNoSessions();
      updateComposerState();
    }
  }

  function selectSession(sessionId) {
    if (!sessionId || !onlineSessions.has(sessionId)) return;
    if (selectedSessionId && selectedSessionId !== sessionId) {
      sendViewerCmd({ type: 'unselect-session', targetSessionId: selectedSessionId });
    }
    selectedSessionId = sessionId;
    currentSnapshot = null;
    userScrolledUp = false;
    renderSessionsBar();
    updateHeaderFromSelection();
    updateComposerState();

    // Solicita snapshot da tela + lista de conversas da sessão escolhida
    sendViewerCmd({ type: 'select-session', targetSessionId: sessionId });
    sendViewerCmd({ type: 'list-conversations', targetSessionId: sessionId });
  }

  function renderSessionsBar() {
    if (!sessionsBar) return;
    const list = getSortedSessions();
    if (list.length === 0) {
      sessionsBar.innerHTML = `<div class="sessions-empty-chip">Nenhuma sessão aberta para ${escapeHtml(currentAccount?.email || '')}</div>`;
      return;
    }

    sessionsBar.innerHTML = '';
    list.forEach((sess) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'session-pill' +
        (sess.sessionId === selectedSessionId ? ' active' : '') +
        (sess.isBusy ? ' busy' : '');
      const projectMeta = Array.isArray(sess.projects) && sess.projects.length > 0
        ? sess.projects[0]
        : (sess.conversationTitle || sess.hostname || '');
      btn.innerHTML = `
        <span class="pill-dot"></span>
        <span>${escapeHtml(sess.label || `Sessão ${sess.sessionNumber}`)}</span>
        ${projectMeta ? `<span class="pill-meta">${escapeHtml(projectMeta)}</span>` : ''}
      `;
      btn.addEventListener('click', () => selectSession(sess.sessionId));
      sessionsBar.appendChild(btn);
    });
  }

  function updateHeaderFromSelection() {
    const sess = selectedSessionId ? onlineSessions.get(selectedSessionId) : null;
    if (!sess) {
      if (activeSessionTitle) activeSessionTitle.textContent = 'Helper Node';
      if (activeSessionSubtitle) activeSessionSubtitle.textContent = 'Nenhuma sessão online';
      return;
    }
    const snap = currentSnapshot && currentSnapshot.sessionId === sess.sessionId ? currentSnapshot : null;
    const title = (snap && snap.conversationTitle) || sess.conversationTitle || sess.label;
    const parts = [sess.label || `Sessão ${sess.sessionNumber}`];
    if (sess.hostname) parts.push(sess.hostname);
    if ((snap && snap.model) || sess.model) parts.push((snap && snap.model) || sess.model);

    if (activeSessionTitle) activeSessionTitle.textContent = title;
    if (activeSessionSubtitle) activeSessionSubtitle.textContent = parts.join(' • ');
  }

  function renderEmptyNoSessions() {
    if (!messagesViewport) return;
    messagesViewport.innerHTML = '';
    if (emptyStage) {
      emptyStage.style.display = 'flex';
      if (emptyStageTitle) emptyStageTitle.textContent = 'Nenhuma sessão aberta encontrada';
      if (emptyStageDesc) {
        emptyStageDesc.textContent = `Abra o Helper Node no PC logado em ${currentAccount?.email || 'sua conta Google'}. Assim que abrir, Sessão 1, 2, 3... aparecem aqui em tempo real.`;
      }
      messagesViewport.appendChild(emptyStage);
    }
    if (liveStatusBanner) liveStatusBanner.style.display = 'none';
  }

  // ================= RENDERIZAÇÃO DA TELA DA SESSÃO =================
  function renderSnapshot(snap) {
    updateHeaderFromSelection();
    updateComposerState();

    // Banner de atividade ao vivo
    if (liveStatusBanner && liveStatusText) {
      if (snap.isBusy) {
        liveStatusBanner.style.display = 'flex';
        liveStatusText.textContent = snap.statusText || 'Executando...';
      } else {
        liveStatusBanner.style.display = 'none';
      }
    }

    if (!messagesViewport) return;
    const msgs = Array.isArray(snap.messages) ? snap.messages : [];
    if (msgs.length === 0) {
      messagesViewport.innerHTML = '';
      if (emptyStage) {
        emptyStage.style.display = 'flex';
        if (emptyStageTitle) emptyStageTitle.textContent = `${snap.label || 'Sessão'} pronta`;
        if (emptyStageDesc) {
          emptyStageDesc.textContent = 'Nenhuma mensagem ainda nesta conversa. Envie um comando abaixo ou use o Helper Node no PC para acompanhar tudo ao vivo aqui.';
        }
        messagesViewport.appendChild(emptyStage);
      }
      return;
    }

    const wasNearBottom = !userScrolledUp;
    const fragment = document.createDocumentFragment();

    msgs.forEach((m) => {
      const row = document.createElement('div');
      row.className = `msg-row ${m.role === 'user' ? 'user' : 'assistant'}`;

      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';

      const roleLabel = document.createElement('div');
      roleLabel.className = 'msg-role-label';
      roleLabel.textContent = m.role === 'user' ? 'Você' : (snap.model || 'Helper Node');
      bubble.appendChild(roleLabel);

      if (m.toolSummary) {
        const toolChip = document.createElement('div');
        toolChip.className = 'msg-tool-chip';
        toolChip.textContent = m.toolSummary;
        bubble.appendChild(toolChip);
      }

      const contentEl = document.createElement('div');
      contentEl.className = 'msg-content';
      contentEl.innerHTML = renderMarkdown(m.content || '') + (m.streaming ? '<span class="stream-cursor"></span>' : '');
      bubble.appendChild(contentEl);

      row.appendChild(bubble);
      fragment.appendChild(row);
    });

    messagesViewport.innerHTML = '';
    messagesViewport.appendChild(fragment);

    if (wasNearBottom) {
      scrollToBottom();
    } else if (btnScrollBottom) {
      btnScrollBottom.style.display = 'block';
    }
  }

  function renderConversationsList(items) {
    if (!conversationsList) return;
    if (!items || items.length === 0) {
      conversationsList.innerHTML = '<li class="empty-list-item">Nenhuma conversa salva</li>';
      return;
    }
    const activeConvId = currentSnapshot && currentSnapshot.conversationId;
    conversationsList.innerHTML = '';
    items.forEach((c) => {
      const li = document.createElement('li');
      li.textContent = c.title || 'Conversa sem título';
      if (activeConvId != null && String(c.id) === String(activeConvId)) {
        li.classList.add('active');
      }
      li.addEventListener('click', () => {
        if (!selectedSessionId) return;
        sendViewerCmd({
          type: 'load-conversation',
          targetSessionId: selectedSessionId,
          conversationId: c.id,
        });
        closeDrawer();
      });
      conversationsList.appendChild(li);
    });
  }

  // ================= SCROLL INTELIGENTE =================
  function scrollToBottom() {
    if (!messagesViewport) return;
    messagesViewport.scrollTop = messagesViewport.scrollHeight;
    userScrolledUp = false;
    if (btnScrollBottom) btnScrollBottom.style.display = 'none';
  }

  messagesViewport?.addEventListener('scroll', () => {
    const dist = messagesViewport.scrollHeight - messagesViewport.scrollTop - messagesViewport.clientHeight;
    userScrolledUp = dist > 90;
    if (!userScrolledUp && btnScrollBottom) {
      btnScrollBottom.style.display = 'none';
    }
  });

  btnScrollBottom?.addEventListener('click', scrollToBottom);

  // ================= CONTROLES REMOTOS =================
  function updateComposerState() {
    const hasSession = !!selectedSessionId && onlineSessions.has(selectedSessionId);
    const isBusy = !!(currentSnapshot && currentSnapshot.isBusy);

    if (remotePromptInput) {
      const sess = hasSession ? onlineSessions.get(selectedSessionId) : null;
      remotePromptInput.disabled = !hasSession;
      remotePromptInput.placeholder = hasSession
        ? `Mensagem para ${sess.label || 'sessão'}...`
        : 'Aguardando sessão online...';
    }
    if (btnSendPrompt) {
      btnSendPrompt.disabled = !hasSession || !(remotePromptInput && remotePromptInput.value.trim());
    }
    if (btnStopAi) {
      btnStopAi.style.display = hasSession && isBusy ? 'inline-flex' : 'none';
    }
  }

  function autoResizeTextarea() {
    if (!remotePromptInput) return;
    remotePromptInput.style.height = 'auto';
    remotePromptInput.style.height = Math.min(130, Math.max(42, remotePromptInput.scrollHeight)) + 'px';
  }

  remotePromptInput?.addEventListener('input', () => {
    autoResizeTextarea();
    updateComposerState();
  });

  remotePromptInput?.addEventListener('keydown', (e) => {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!isMobile && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      remoteComposer?.requestSubmit();
    }
  });

  remoteComposer?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!selectedSessionId) return;
    const text = (remotePromptInput?.value || '').trim();
    if (!text) return;
    sendViewerCmd({
      type: 'send-prompt',
      targetSessionId: selectedSessionId,
      text,
    });
    remotePromptInput.value = '';
    autoResizeTextarea();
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
    if (selectedSessionId) {
      sendViewerCmd({ type: 'refresh', targetSessionId: selectedSessionId });
      sendViewerCmd({ type: 'list-conversations', targetSessionId: selectedSessionId });
    }
  });

  // ================= MARKDOWN SEGURO =================
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  function renderMarkdown(text) {
    if (!text) return '';
    const codeBlocks = [];
    let safe = String(text).replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, _lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(
        `<div class="code-block"><button type="button" class="code-copy-btn" data-copy-code>Copiar</button><pre><code>${escapeHtml(code.trim())}</code></pre></div>`
      );
      return `@@CODEBLOCK_${idx}@@`;
    });

    safe = escapeHtml(safe);
    safe = safe.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    safe = safe.replace(/\n\n+/g, '</p><p>');
    safe = safe.replace(/\n/g, '<br>');
    safe = `<p>${safe}</p>`;

    codeBlocks.forEach((html, idx) => {
      safe = safe.replace(`@@CODEBLOCK_${idx}@@`, html);
    });
    return safe;
  }

  messagesViewport?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy-code]');
    if (!btn) return;
    const code = btn.parentElement?.querySelector('code')?.textContent || '';
    navigator.clipboard?.writeText(code).then(() => {
      btn.textContent = 'Copiado!';
      setTimeout(() => { btn.textContent = 'Copiar'; }, 1400);
    }).catch(() => {});
  });

  // ================= BOOT =================
  function boot() {
    const saved = loadSavedAccount();
    if (saved) {
      completeLogin(saved);
    } else {
      authScreen.style.display = 'flex';
      appShell.style.display = 'none';
      // Tenta inicializar GIS assim que o script carregar
      setTimeout(initGoogleIdentityButton, 600);
      setTimeout(initGoogleIdentityButton, 1800);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
