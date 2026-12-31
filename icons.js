// icons.js — Biblioteca de ícones SVG monocromáticos e detecção de tipo de dispositivo.
(function (global) {
  'use strict';

  function svg(inner, size = 18, extraClass = '') {
    const cls = extraClass ? ` class="${extraClass}"` : '';
    return `<svg${cls} viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }

  const ICONS = {
    // Equipamentos monocromáticos
    server: (s = 18, c = '') => svg(
      '<rect x="2" y="3" width="20" height="7" rx="2"/>' +
      '<rect x="2" y="14" width="20" height="7" rx="2"/>' +
      '<line x1="6" y1="6.5" x2="6.01" y2="6.5"/>' +
      '<line x1="6" y1="17.5" x2="6.01" y2="17.5"/>' +
      '<line x1="10" y1="6.5" x2="18" y2="6.5"/>' +
      '<line x1="10" y1="17.5" x2="18" y2="17.5"/>',
      s, c
    ),
    laptop: (s = 18, c = '') => svg(
      '<rect x="3" y="4" width="18" height="12" rx="2"/>' +
      '<path d="M2 20h20"/>',
      s, c
    ),
    desktop: (s = 18, c = '') => svg(
      '<rect x="2" y="3" width="20" height="14" rx="2"/>' +
      '<line x1="8" y1="21" x2="16" y2="21"/>' +
      '<line x1="12" y1="17" x2="12" y2="21"/>',
      s, c
    ),
    phone: (s = 18, c = '') => svg(
      '<rect x="6" y="2" width="12" height="20" rx="2.5"/>' +
      '<line x1="12" y1="18" x2="12.01" y2="18"/>',
      s, c
    ),

    // Hardware & sistema
    cpu: (s = 16, c = '') => svg(
      '<rect x="6" y="6" width="12" height="12" rx="2"/>' +
      '<rect x="9" y="9" width="6" height="6"/>' +
      '<path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
      s, c
    ),
    shield: (s = 18, c = '') => svg(
      '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>' +
      '<polyline points="9 12 11 14 15 10"/>',
      s, c
    ),
    lock: (s = 15, c = '') => svg(
      '<rect x="3" y="11" width="18" height="11" rx="2"/>' +
      '<path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
      s, c
    ),

    // Pensamento & ferramentas da IA
    brain: (s = 15, c = '') => svg(
      '<path d="M12 3a4 4 0 0 0-4 4v1a3 3 0 0 0-2 5.2A3.5 3.5 0 0 0 8.5 19H12"/>' +
      '<path d="M12 3a4 4 0 0 1 4 4v1a3 3 0 0 1 2 5.2A3.5 3.5 0 0 1 15.5 19H12"/>' +
      '<line x1="12" y1="3" x2="12" y2="21"/>',
      s, c
    ),
    cmd: (s = 14, c = '') => svg(
      '<polyline points="4 17 10 11 4 5"/>' +
      '<line x1="12" y1="19" x2="20" y2="19"/>',
      s, c
    ),
    read: (s = 14, c = '') => svg(
      '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>' +
      '<circle cx="12" cy="12" r="3"/>',
      s, c
    ),
    edit: (s = 14, c = '') => svg(
      '<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>' +
      '<path d="M15 5l4 4"/>',
      s, c
    ),
    search: (s = 14, c = '') => svg(
      '<circle cx="11" cy="11" r="8"/>' +
      '<line x1="21" y1="21" x2="16.65" y2="16.65"/>',
      s, c
    ),
    tool: (s = 14, c = '') => svg(
      '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
      s, c
    ),

    // UI Geral
    check: (s = 14, c = '') => svg('<polyline points="20 6 9 17 4 12"/>', s, c),
    x: (s = 16, c = '') => svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', s, c),
    chevronRight: (s = 14, c = '') => svg('<polyline points="9 18 15 12 9 6"/>', s, c),
    chevronDown: (s = 14, c = '') => svg('<polyline points="6 9 12 15 18 9"/>', s, c),
    plus: (s = 16, c = '') => svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>', s, c),
    refresh: (s = 16, c = '') => svg('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>', s, c),
    menu: (s = 18, c = '') => svg('<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>', s, c),
    sun: (s = 15, c = '') => svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>', s, c),
    moon: (s = 15, c = '') => svg('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>', s, c),
    logout: (s = 15, c = '') => svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', s, c),
    send: (s = 16, c = '') => svg('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>', s, c),
    stop: (s = 14, c = '') => svg('<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>', s, c),
    copy: (s = 13, c = '') => svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', s, c),
    message: (s = 14, c = '') => svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', s, c),
    folder: (s = 13, c = '') => svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', s, c),
    folderPlus: (s = 14, c = '') => svg(
      '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>' +
      '<line x1="12" y1="11" x2="12" y2="17"/>' +
      '<line x1="9" y1="14" x2="15" y2="14"/>',
      s, c
    ),
    file: (s = 13, c = '') => svg(
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>' +
      '<polyline points="14 2 14 8 20 8"/>',
      s, c
    ),
    paperclip: (s = 13, c = '') => svg(
      '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
      s, c
    ),
    swap: (s = 13, c = '') => svg(
      '<polyline points="17 1 21 5 17 9"/>' +
      '<path d="M3 11V9a4 4 0 0 1 4-4h14"/>' +
      '<polyline points="7 23 3 19 7 15"/>' +
      '<path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
      s, c
    ),
    arrowLeft: (s = 14, c = '') => svg('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>', s, c),
    hardDrive: (s = 14, c = '') => svg(
      '<line x1="22" y1="12" x2="2" y2="12"/>' +
      '<path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>' +
      '<line x1="6" y1="16" x2="6.01" y2="16"/>' +
      '<line x1="10" y1="16" x2="10.01" y2="16"/>',
      s, c
    ),
    trash: (s = 13, c = '') => svg(
      '<polyline points="3 6 5 6 21 6"/>' +
      '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
      s, c
    ),
    user: (s = 13, c = '') => svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>', s, c),
    alert: (s = 16, c = '') => svg('<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>', s, c),
    arrowDown: (s = 14, c = '') => svg('<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>', s, c),
    panelLeftClose: (s = 16, c = '') => svg(
      '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
      '<line x1="9" y1="3" x2="9" y2="21"/>' +
      '<polyline points="15 9 12 12 15 15"/>',
      s, c
    ),
    panelLeftOpen: (s = 16, c = '') => svg(
      '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
      '<line x1="9" y1="3" x2="9" y2="21"/>' +
      '<polyline points="13 9 16 12 13 15"/>',
      s, c
    ),
  };

  function deviceIcon(deviceType, size = 18, extraClass = '') {
    const t = String(deviceType || 'desktop').toLowerCase();
    if (t === 'server') return ICONS.server(size, extraClass);
    if (t === 'laptop') return ICONS.laptop(size, extraClass);
    if (t === 'phone') return ICONS.phone(size, extraClass);
    return ICONS.desktop(size, extraClass);
  }

  function toolIcon(toolType, size = 14) {
    const t = String(toolType || 'tool').toLowerCase();
    if (t === 'cmd') return ICONS.cmd(size);
    if (t === 'read') return ICONS.read(size);
    if (t === 'edit') return ICONS.edit(size);
    if (t === 'search') return ICONS.search(size);
    return ICONS.tool(size);
  }

  function detectClientDevice() {
    const ua = navigator.userAgent || '';
    const isPhone = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    let browser = 'Navegador';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/OPR\//i.test(ua)) browser = 'Opera';
    else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Safari\//i.test(ua)) browser = 'Safari';

    let osName = 'Web';
    if (/Android/i.test(ua)) osName = 'Android';
    else if (/iPhone/i.test(ua)) osName = 'iPhone';
    else if (/iPad/i.test(ua)) osName = 'iPad';
    else if (/Windows/i.test(ua)) osName = 'Windows';
    else if (/Mac OS X|Macintosh/i.test(ua)) osName = 'macOS';
    else if (/Linux/i.test(ua)) osName = 'Linux';

    const deviceType = isPhone ? 'phone' : (/Mac OS X/i.test(ua) ? 'laptop' : 'desktop');
    return {
      deviceType,
      browser,
      osName,
      deviceName: `${browser} em ${osName}`,
    };
  }

  global.AskIcons = {
    ...ICONS,
    deviceIcon,
    toolIcon,
    detectClientDevice,
  };
})(window);
