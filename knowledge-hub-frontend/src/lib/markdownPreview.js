import { t } from '../i18n';
export function renderMarkdown(markdown, assets = [], resolveImage) {
  const lines = String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const html = [];
  let paragraph = [];
  let listItems = [];
  let listType = '';
  let quoteLines = [];
  let codeLines = [];
  let tableLines = [];
  let inCodeBlock = false;
  let inHtmlTable = false;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${renderInlineMarkdown(paragraph.join(' '), assets, resolveImage)}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!listItems.length) return;
    const tag = listType === 'ol' ? 'ol' : 'ul';
    html.push(
      `<${tag}>${listItems
        .map((item) => `<li>${renderInlineMarkdown(item, assets, resolveImage)}</li>`)
        .join('')}</${tag}>`,
    );
    listItems = [];
    listType = '';
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    html.push(
      `<blockquote>${quoteLines
        .map((line) => `<p>${renderInlineMarkdown(line, assets, resolveImage)}</p>`)
        .join('')}</blockquote>`,
    );
    quoteLines = [];
  };
  const flushCode = () => {
    html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
    codeLines = [];
  };
  const flushHtmlTable = () => {
    if (!tableLines.length) return;
    html.push(
      `<div class="smart-markdown-table-wrap">${renderSafeHtmlTable(
        tableLines.join('\n'),
      )}</div>`,
    );
    tableLines = [];
  };
  const flushBlocks = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (inHtmlTable) {
      tableLines.push(line);
      if (/<\/table\s*>/i.test(trimmed)) {
        flushHtmlTable();
        inHtmlTable = false;
      }
      continue;
    }

    if (/^```/.test(trimmed)) {
      if (inCodeBlock) {
        flushCode();
        inCodeBlock = false;
      } else {
        flushBlocks();
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      flushBlocks();
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushBlocks();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(heading[2], assets, resolveImage)}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushBlocks();
      html.push('<hr>');
      continue;
    }

    if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) {
      flushBlocks();
      html.push(renderInlineMarkdown(trimmed, assets, resolveImage));
      continue;
    }

    if (/^<table(?:\s|>)/i.test(trimmed)) {
      flushBlocks();
      tableLines.push(line);
      if (/<\/table\s*>/i.test(trimmed)) {
        flushHtmlTable();
      } else {
        inHtmlTable = true;
      }
      continue;
    }

    const unordered = trimmed.match(/^[-*+]\s+(.+)$/);
    const ordered = trimmed.match(/^\d+\.\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      flushQuote();
      const nextType = ordered ? 'ol' : 'ul';
      if (listType && listType !== nextType) flushList();
      listType = nextType;
      listItems.push((unordered || ordered)[1]);
      continue;
    }

    const quote = trimmed.match(/^>\s?(.+)$/);
    if (quote) {
      flushParagraph();
      flushList();
      quoteLines.push(quote[1]);
      continue;
    }

    flushList();
    flushQuote();
    paragraph.push(trimmed);
  }

  if (inCodeBlock) flushCode();
  if (inHtmlTable) flushHtmlTable();
  flushBlocks();
  return html.join('\n');
}

function renderSafeHtmlTable(rawHtml) {
  const source = String(rawHtml ?? '').trim();
  if (!source) return '';

  const allowedTags = new Set([
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
    'br',
    'strong',
    'b',
    'em',
    'i',
    'u',
    'code',
  ]);

  let cursor = 0;
  let output = '';

  source.replace(/<[^>]*>/g, (tagText, index) => {
    output += escapeHtml(source.slice(cursor, index));
    output += sanitizeTableTag(tagText, allowedTags);
    cursor = index + tagText.length;
    return tagText;
  });

  output += escapeHtml(source.slice(cursor));
  return output;
}

function sanitizeTableTag(tagText, allowedTags) {
  const match = String(tagText).match(/^<\s*(\/?)\s*([a-z][\w:-]*)([\s\S]*?)(\/?)\s*>$/i);
  if (!match) return escapeHtml(tagText);

  const [, closingSlash, rawTag, rawAttrs, selfClosingSlash] = match;
  const tag = rawTag.toLowerCase();
  if (!allowedTags.has(tag)) return escapeHtml(tagText);

  if (closingSlash) return `</${tag}>`;

  const attrs = sanitizeTableAttributes(tag, rawAttrs);
  const suffix = selfClosingSlash || tag === 'br' || tag === 'col' ? ' /' : '';
  if (tag === 'table') {
    return `<table class="smart-markdown-table"${attrs}${suffix}>`;
  }
  return `<${tag}${attrs}${suffix}>`;
}

function sanitizeTableAttributes(tag, rawAttrs) {
  const allowed = {
    td: new Set(['colspan', 'rowspan', 'align']),
    th: new Set(['colspan', 'rowspan', 'align', 'scope']),
    col: new Set(['span']),
  }[tag];
  if (!allowed) return '';

  const attrs = [];
  const pattern = /([a-zA-Z:-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>/`]+)))?/g;
  let match;
  while ((match = pattern.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    if (!allowed.has(name)) continue;

    const value = match[3] ?? match[4] ?? match[5] ?? '';
    const sanitized = sanitizeTableAttributeValue(name, value);
    if (sanitized === null) continue;
    attrs.push(`${name}="${escapeAttribute(sanitized)}"`);
  }

  return attrs.length ? ` ${attrs.join(' ')}` : '';
}

function sanitizeTableAttributeValue(name, value) {
  const normalized = String(value ?? '').trim();
  if (name === 'colspan' || name === 'rowspan' || name === 'span') {
    const numeric = Number.parseInt(normalized, 10);
    return Number.isFinite(numeric) && numeric >= 1 && numeric <= 100
      ? String(numeric)
      : null;
  }
  if (name === 'align') {
    return ['left', 'center', 'right', 'justify'].includes(normalized.toLowerCase())
      ? normalized.toLowerCase()
      : null;
  }
  if (name === 'scope') {
    return ['col', 'row', 'colgroup', 'rowgroup'].includes(normalized.toLowerCase())
      ? normalized.toLowerCase()
      : null;
  }
  return null;
}

function renderInlineMarkdown(text, assets, resolveImage) {
  const placeholders = [];
  const reserveHtml = (html) => {
    const key = `%%MDHTML${placeholders.length}%%`;
    placeholders.push(html);
    return key;
  };

  const rendered = restoreSafeInlineHtml(escapeHtml(text))
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, url) =>
      reserveHtml(renderMarkdownImage(alt, url, assets, resolveImage)),
    )
    .replace(/`([^`]+)`/g, (_match, code) => reserveHtml(`<code>${code}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_match, label, url) =>
      reserveHtml(
        `<a href="${escapeAttribute(decodeHtmlEntities(url))}" target="_blank" rel="noreferrer">${label}</a>`,
      ),
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>');

  return placeholders.reduce(
    (html, placeholder, index) => html.replace(`%%MDHTML${index}%%`, placeholder),
    rendered,
  );
}

function renderMarkdownImage(alt, url, assets, resolveImage) {
  const rawUrl = cleanMarkdownUrl(decodeHtmlEntities(String(url ?? '').trim()));
  const resolved = resolveImage?.(decodeHtmlEntities(alt), rawUrl);
  if (resolved === '') return '';
  // Only the caller's resolver can provide blob URLs created by the application.
  const source = resolved === undefined
    ? normalizeMarkdownAssetUrl(url, assets)
    : escapeAttribute(resolved);
  if (!source) return escapeHtml(alt || t('content.guide.image'));
  const safeAlt = escapeAttribute(decodeHtmlEntities(String(alt ?? '')));
  return `<figure class="smart-markdown-image"><img src="${source}" alt="${safeAlt}" loading="lazy" referrerpolicy="no-referrer" /><figcaption>${safeAlt || t('content.guide.image')}</figcaption></figure>`;
}

function normalizeMarkdownAssetUrl(url, assets) {
  const raw = cleanMarkdownUrl(decodeHtmlEntities(String(url ?? '').trim()));
  if (!raw) return '';
  const assetUrl = findAssetUrl(raw, assets);
  if (assetUrl) return escapeAttribute(assetUrl);
  if (/^https?:\/\//i.test(raw)) return escapeAttribute(raw);
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(raw)) {
    return escapeAttribute(raw);
  }
  if (raw.startsWith('/')) return escapeAttribute(raw);
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return '';
  return escapeAttribute(raw);
}

function cleanMarkdownUrl(url) {
  const withoutAngle = url.replace(/^<(.+)>$/, '$1').trim();
  const titleMatch = withoutAngle.match(/^(.+?)\s+["'][^"']+["']$/);
  return (titleMatch?.[1] ?? withoutAngle).trim();
}

function findAssetUrl(rawUrl, assets) {
  const normalizedRaw = normalizeAssetPath(rawUrl);
  const matched = (Array.isArray(assets) ? assets : []).find((asset) => {
    const candidates = [
      asset?.path,
      asset?.assetPath,
      asset?.url,
      asset?.name,
    ].filter(Boolean);
    return candidates.some((candidate) => {
      const normalizedCandidate = normalizeAssetPath(candidate);
      return (
        normalizedCandidate === normalizedRaw ||
        getAssetFileName(normalizedCandidate) === getAssetFileName(normalizedRaw)
      );
    });
  });

  return typeof matched?.url === 'string' ? matched.url : '';
}

function normalizeAssetPath(value) {
  return decodeUriComponentSafe(decodeHtmlEntities(String(value ?? '')))
    .trim()
    .replace(/^\.?\//, '')
    .replace(/^\/+/, '');
}

function decodeUriComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getAssetFileName(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).pathname.split('/').pop() || '';
  } catch {
    return raw.split(/[?#]/)[0].split('/').pop() || '';
  }
}

function restoreSafeInlineHtml(html) {
  return html.replace(
    /&lt;(\/?)(strong|b|u|em|i|br)&gt;/gi,
    (_match, slash, tag) => `<${slash}${tag.toLowerCase()}>`,
  );
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function escapeAttribute(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
