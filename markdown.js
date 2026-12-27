// markdown.js — Renderizador Markdown seguro (XSS-safe) com blocos de código, tabelas, listas e citações.
(function (global) {
  'use strict';

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInline(raw) {
    const inlineCodes = [];
    let s = escapeHtml(raw);

    // Inline code primeiro para proteger conteúdo interno
    s = s.replace(/`([^`\n]+)`/g, (_m, code) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code class="inline-code">${code}</code>`);
      return `@@INLINECODE_${idx}@@`;
    });

    // Links seguros [label](https://...)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="md-link">${label}</a>`;
    });

    // Negrito, itálico e tachado
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

    inlineCodes.forEach((html, idx) => {
      s = s.replace(`@@INLINECODE_${idx}@@`, html);
    });
    return s;
  }

  function renderTable(lines) {
    if (lines.length < 2) return null;
    const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const headers = splitRow(lines[0]);
    const bodyRows = lines.slice(2).map(splitRow);

    const thead = `<thead><tr>${headers.map((h) => `<th>${formatInline(h)}</th>`).join('')}</tr></thead>`;
    const tbody = `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${formatInline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
    return `<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`;
  }

  function renderMarkdown(text) {
    if (!text) return '';
    const src = String(text).replace(/\r\n/g, '\n');

    // Extrai blocos de código cercados (```lang ... ```)
    const codeBlocks = [];
    const withTokens = src.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
      const idx = codeBlocks.length;
      const cleanLang = escapeHtml((lang || '').trim() || 'texto');
      const copyIcon = global.AskIcons ? global.AskIcons.copy(13) : '';
      codeBlocks.push(
        `<div class="code-block">` +
          `<div class="code-block-bar">` +
            `<span class="code-lang">${cleanLang}</span>` +
            `<button type="button" class="code-copy-btn" data-copy-code>${copyIcon}<span>Copiar</span></button>` +
          `</div>` +
          `<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>` +
        `</div>`
      );
      return `\n@@CODEBLOCK_${idx}@@\n`;
    });

    const lines = withTokens.split('\n');
    const html = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Placeholder de bloco de código
      const cbMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
      if (cbMatch) {
        html.push(codeBlocks[Number(cbMatch[1])] || '');
        i++;
        continue;
      }

      // Linha horizontal
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        html.push('<hr class="md-hr">');
        i++;
        continue;
      }

      // Cabeçalhos
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        html.push(`<h${level} class="md-h md-h${level}">${formatInline(hMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // Tabela Markdown
      if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const tblLines = [lines[i], lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          tblLines.push(lines[i]);
          i++;
        }
        const tblHtml = renderTable(tblLines);
        if (tblHtml) html.push(tblHtml);
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(trimmed)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        html.push(`<blockquote class="md-quote">${quoteLines.map(formatInline).join('<br>')}</blockquote>`);
        continue;
      }

      // Lista não ordenada
      if (/^[-*+]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i++;
        }
        html.push(`<ul class="md-list">${items.map((it) => `<li>${formatInline(it)}</li>`).join('')}</ul>`);
        continue;
      }

      // Lista ordenada
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i++;
        }
        html.push(`<ol class="md-list">${items.map((it) => `<li>${formatInline(it)}</li>`).join('')}</ol>`);
        continue;
      }

      // Parágrafo comum
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^@@CODEBLOCK_\d+@@$/.test(lines[i].trim()) &&
        !/^(#{1,4})\s+/.test(lines[i].trim()) &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !/^>\s?/.test(lines[i].trim()) &&
        !/^([-*_])\1{2,}$/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      html.push(`<p>${paraLines.map(formatInline).join('<br>')}</p>`);
    }

    return html.join('');
  }

  global.AskMarkdown = {
    escapeHtml,
    render: renderMarkdown,
  };
})(window);
