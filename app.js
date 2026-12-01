// Controle remoto do Helper Node. Este site só mostra e envia comandos: quem
// executa é o PC. O caminho é um canal privado do Ably derivado de ID + senha
// (mesma conta de services/webRemote/credentials.js no helper-node).
(function () {
  'use strict';

  const STORAGE = 'helper_node_remote';
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const TOKEN_URL = local ? '/web-remote/token' : 'https://abra-api.top/web-remote/token';
  const $ = (id) => document.getElementById(id);

  let client = null;
  let channel = null;
  let access = null; // { id, channel } — a senha nunca é guardada
  let expiresAt = 0;
  let busy = false;
  let live = null; // { el, text }
  let lastSeq = null;
  let conversationId = null;
  let project = null;
  let historyAsked = false;
  let hostOnline = false;
  let firstState = null; // resolve a tentativa de login

  async function channelFor(id, password) {
    const encoder = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(`helper-node-web|${id}`), iterations: 150000 },
      base,
      160
    );
    return `hnweb:${[...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }

  // Todo texto é escapado antes: a resposta da IA não pode virar HTML na página.
  function markdown(text) {
    const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return String(text).split(/```[\w-]*\n?/).map((part, i) => {
      if (i % 2) return `<pre><code>${escape(part)}</code></pre>`;
      return escape(part)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    }).join('');
  }

  const send = (type, extra = {}) => channel && channel.publish('cmd', { type, ...extra }).catch(() => {});

  function nearBottom() {
    const box = $('messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  }
  const toBottom = () => { $('messages').scrollTop = $('messages').scrollHeight; };

  function addBlock(className, html) {
    $('messages').querySelector('.empty')?.remove();
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html;
    $('messages').appendChild(el);
    return el;
  }

  const addMessage = (role, text) => addBlock(`message ${role}`, markdown(text));
  const addNote = (text, error) => {
    const el = addBlock(`note${error ? ' error' : ''}`, '');
    el.textContent = text;
    toBottom();
  };

  function clearMessages() {
    $('messages').innerHTML = '<div class="empty">Escreva o que a IA deve fazer no seu PC.</div>';
    live = null;
  }

  function setBusy(value, status) {
    busy = value;
    $('sendBtn').hidden = value;
    $('stopBtn').hidden = !value;
    $('activity').hidden = !value;
    if (status) $('activity').textContent = `${status}…`;
  }

  function appendLive(text) {
    const follow = nearBottom();
    if (!live) live = { el: addMessage('assistant', ''), text: '' };
    live.text += text;
    live.el.innerHTML = markdown(live.text);
    if (follow) toBottom();
  }

  function setConnection(text, tone) {
    $('connection').textContent = text;
    $('connection').className = tone || '';
  }

  function updateExpiry() {
    if (!expiresAt) return;
    const minutes = Math.round((expiresAt - Date.now()) / 60000);
    if (minutes <= 0) return end('expired');
    $('expiry').textContent = minutes >= 1440
      ? `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
      : `${Math.floor(minutes / 60)}h ${minutes % 60}min`;
    return undefined;
  }

  function showList(title, entries) {
    $('listTitle').textContent = title;
    $('list').innerHTML = '';
    for (const entry of entries) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.label;
      if (entry.active) button.className = 'active';
      button.onclick = () => {
        $('overlay').hidden = true;
        entry.pick();
      };
      const li = document.createElement('li');
      li.appendChild(button);
      $('list').appendChild(li);
    }
  }

  const events = {
    state(event) {
      hostOnline = true;
      $('hostName').textContent = event.host;
      setConnection('Conectado', 'on');
      expiresAt = event.expiresAt;
      updateExpiry();
      project = event.project;
      conversationId = event.conversationId;
      $('projectBar').textContent = project ? `📁 ${project}` : 'Sem projeto anexado — toque para escolher';
      $('provider').innerHTML = '';
      for (const [value, label] of Object.entries(event.providers)) $('provider').add(new Option(label, value));
      $('provider').value = event.provider;

      if (event.turn) {
        if (!live) addMessage('user', event.turn.prompt);
        if (!live) live = { el: addMessage('assistant', ''), text: '' };
        live.text = event.turn.text;
        live.el.innerHTML = markdown(live.text);
        setBusy(true, event.turn.status);
        lastSeq = null;
        toBottom();
      } else {
        if (busy && conversationId != null) send('open', { id: conversationId }); // terminou enquanto estava fora
        else if (!historyAsked && conversationId != null) send('open', { id: conversationId });
        setBusy(false);
      }
      historyAsked = true;
      if (firstState) firstState();
    },
    'turn-start'(event) {
      addMessage('user', event.prompt);
      live = null;
      lastSeq = 0;
      setBusy(true, 'pensando');
      toBottom();
    },
    turn(event) {
      if (lastSeq !== null && event.seq !== lastSeq + 1) return send('hello'); // perdeu um bloco
      lastSeq = event.seq;
      if (event.status) setBusy(true, event.status);
      if (event.text) appendLive(event.text);
      if (!event.done) return undefined;
      setBusy(false);
      live = null;
      conversationId = event.conversationId ?? conversationId;
      if (event.aborted) addNote('Interrompido.');
      else if (event.error) addNote(`Erro: ${event.error}`, true);
      else if (!event.ok) addNote('A IA terminou sem resposta.', true);
      if (event.files?.length) addNote(`Arquivos alterados:\n${event.files.map((f) => `${f.kind}: ${f.file}`).join('\n')}`);
      return undefined;
    },
    conversation(event) {
      if (event.part === 0) clearMessages();
      for (const message of event.messages) addMessage(message.role, message.content);
      conversationId = event.id;
      toBottom();
    },
    conversations(event) {
      showList('Conversas', event.items.map((c) => ({
        label: c.title || 'Sem título',
        active: c.id === conversationId,
        pick: () => send('open', { id: c.id }),
      })));
    },
    projects(event) {
      $('overlay').hidden = false;
      const pick = (path) => () => send('project', { path });
      showList(`Projetos em ${event.root}`, [
        { label: 'Sem projeto', active: !project, pick: pick(null) },
        ...event.items.map((p) => ({ label: p.name, active: p.path === project, pick: pick(p.path) })),
      ]);
    },
    error(event) { addNote(event.message, true); },
    online() { send('hello'); },
    ended(event) { end(event.reason); },
  };

  function disconnect() {
    if (client) client.close();
    client = null;
    channel = null;
  }

  function showLogin(message) {
    disconnect();
    expiresAt = 0;
    historyAsked = false;
    setBusy(false);
    $('app').hidden = true;
    $('overlay').hidden = true;
    $('login').hidden = false;
    $('connectBtn').disabled = false;
    $('connectBtn').textContent = 'Conectar';
    $('loginError').textContent = message || '';
  }

  function forget(message) {
    localStorage.removeItem(STORAGE);
    access = null;
    showLogin(message);
  }

  function end(reason) {
    const messages = {
      expired: 'A validade da senha acabou. Gere outra no PC.',
      revoked: 'O acesso foi desligado no PC.',
      replaced: 'Uma nova senha foi gerada no PC.',
    };
    forget(messages[reason] || 'O acesso foi encerrado.');
  }

  async function requestToken(channelName, clientId) {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: channelName, clientId }),
    });
    if (res.status === 429) throw new Error('Muitas tentativas. Aguarde 10 minutos.');
    if (!res.ok) throw new Error(`Servidor de acesso indisponível (${res.status}).`);
    return res.json();
  }

  async function connect() {
    disconnect();
    const clientId = `web-${Math.random().toString(36).slice(2, 10)}`;
    let authError = null;
    client = new window.Ably.Realtime({
      clientId,
      echoMessages: false,
      authCallback: (_params, done) => {
        requestToken(access.channel, clientId)
          .then((token) => done(null, token))
          .catch((e) => {
            authError = e;
            done(e.message, null);
          });
      },
    });
    channel = client.channels.get(access.channel);
    const current = client;
    current.connection.on(['disconnected', 'suspended'], () => { if (current === client) setConnection('Reconectando…', 'off'); });
    current.connection.on('connected', () => { if (current === client) send('hello'); });

    const answered = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(authError || new Error('timeout')), 9000);
      firstState = () => { clearTimeout(timer); firstState = null; resolve(); };
    });
    answered.catch(() => {});
    await Promise.race([
      (async () => {
        await channel.subscribe('evt', (message) => events[message.data?.type]?.(message.data));
        await channel.presence.subscribe((member) => {
          if (member.data?.role !== 'host') return;
          hostOnline = member.action !== 'leave';
          if (!hostOnline) setConnection('PC desconectado', 'off');
          else send('hello');
        });
        await channel.presence.enter({ role: 'web' });
        send('hello');
      })().catch((e) => { throw authError || e; }),
      answered,
    ]);
    await answered;
  }

  async function open(isLogin) {
    clearMessages();
    $('connectBtn').disabled = true;
    $('connectBtn').textContent = 'Conectando…';
    $('loginError').textContent = '';
    if (!isLogin) {
      $('login').hidden = true;
      $('app').hidden = false;
      setConnection('Conectando…');
    }
    try {
      await connect();
      localStorage.setItem(STORAGE, JSON.stringify(access));
      $('login').hidden = true;
      $('app').hidden = false;
      toBottom();
    } catch (e) {
      const notFound = 'PC não encontrado. Confira o ID e a senha, e se o Helper Node está aberto.';
      const message = e.message === 'timeout' ? notFound : e.message;
      if (isLogin) return forget(message);
      // Reabertura: o PC pode estar só desligado; mantém o acesso salvo.
      setConnection('PC desconectado', 'off');
      addNote('O PC não respondeu. A conexão volta sozinha quando o Helper Node estiver aberto.', true);
    }
    return undefined;
  }

  $('loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = $('idInput').value.replace(/\D/g, '');
    const password = $('passwordInput').value.replace(/\D/g, '');
    if (id.length !== 9 || password.length !== 9) {
      $('loginError').textContent = 'ID e senha têm 9 números cada.';
      return;
    }
    $('connectBtn').disabled = true;
    access = { id, channel: await channelFor(id, password) };
    $('passwordInput').value = '';
    await open(true);
  });

  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    const prompt = $('input').value.trim();
    if (!prompt || busy) return;
    if (!hostOnline) return addNote('O PC está desconectado.', true);
    send('ask', { prompt });
    $('input').value = '';
    $('input').style.height = 'auto';
  });
  $('input').addEventListener('input', (event) => {
    event.target.style.height = 'auto';
    event.target.style.height = `${event.target.scrollHeight}px`;
  });
  $('stopBtn').onclick = () => send('abort');
  $('menuBtn').onclick = () => {
    $('overlay').hidden = false;
    showList('Conversas', []);
    send('conversations');
  };
  $('projectBar').onclick = () => send('projects');
  $('overlay').onclick = (event) => { if (event.target === $('overlay')) $('overlay').hidden = true; };
  $('newBtn').onclick = () => {
    $('overlay').hidden = true;
    send('new');
    clearMessages();
  };
  $('provider').onchange = (event) => send('provider', { provider: event.target.value });
  $('logoutBtn').onclick = () => forget('');
  // Celular volta do segundo plano: pede o estado atual.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) send('hello'); });
  setInterval(updateExpiry, 30000);

  try { access = JSON.parse(localStorage.getItem(STORAGE)); } catch (_) {}
  if (access?.channel) open(false);
})();
