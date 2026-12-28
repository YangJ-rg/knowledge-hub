import { t } from '../i18n';
import contentMessages from '../i18n/messages/content';
import MarkdownIt from 'markdown-it';
import { glossaryEntries, glossaryCategories, glossaryName } from '../docs/glossary';
import { enumerationEntries, enumerationGroups, enumerationLabel } from '../docs/enumerations';
import { scoreReferences, scoreName } from '../docs/scores';

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: false,
});

const defaultFenceRenderer = markdown.renderer.rules.fence.bind(markdown.renderer.rules);
const defaultLinkOpenRenderer =
  markdown.renderer.rules.link_open ??
  ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
const defaultCodeInlineRenderer =
  markdown.renderer.rules.code_inline ??
  ((tokens, index, options, _env, self) =>
    `<code${self.renderAttrs(tokens[index])}>${markdown.utils.escapeHtml(tokens[index].content)}</code>`);
const referenceByAlias = new Map();
const enumerationByFieldValue = new Map();
const enumerationCandidatesByAlias = new Map();
const scoreReferenceByAlias = new Map();

// Implicit Markdown IDs are derived from the original title. Only the table
// of contents and the accessible link label use the localized display name.
const implicitSectionKeys = new Map();
for (const [key, message] of Object.entries(contentMessages)) {
  if (!key.startsWith('content.section.')) continue;
  const slug = key.split('.')[2];
  implicitSectionKeys.set(`${slug}/${slugifyHeading(message.zh)}`, key);
}

function navigationTitle(slug, id, title) {
  const key = `content.section.${slug}.${id}`;
  if (contentMessages[key]) return t(key);
  if (slug === 'scoring-system' && contentMessages[`content.score.${id}`]) {
    return t('content.score.metric', { name: scoreName(id, title, t), metric: title });
  }
  const implicitKey = implicitSectionKeys.get(`${slug}/${id}`);
  return implicitKey ? t(implicitKey) : title;
}

function enumerationTooltip(item) {
  return t('content.enum.tooltip', {
    field: item.field,
    value: item.value,
    name: enumerationLabel(item, t),
  });
}

function scoreTooltip(item, token) {
  return t('content.score.reference', { name: scoreName(item.sectionId, token, t) });
}

for (const item of glossaryEntries) {
  for (const alias of [item.term, ...item.aliases]) {
    const key = alias.toLocaleLowerCase('en-US');
    if (!referenceByAlias.has(key)) {
      referenceByAlias.set(key, { kind: 'glossary', item });
    }
  }
}

for (const item of enumerationEntries) {
  for (const alias of [item.value, ...item.aliases]) {
    const normalizedAlias = alias.toLocaleLowerCase('en-US');
    const fieldKey = `${item.field.toLocaleLowerCase('en-US')}:${normalizedAlias}`;
    enumerationByFieldValue.set(fieldKey, item);
    if (!/^\d+$/.test(normalizedAlias)) {
      const candidates = enumerationCandidatesByAlias.get(normalizedAlias) ?? [];
      candidates.push(item);
      enumerationCandidatesByAlias.set(normalizedAlias, candidates);
    }
    if (item.linkInText && !referenceByAlias.has(normalizedAlias)) {
      referenceByAlias.set(normalizedAlias, { kind: 'enumeration', item });
    }
  }
}

for (const item of scoreReferences) {
  for (const alias of item.aliases) {
    const key = alias.toLocaleLowerCase('en-US');
    scoreReferenceByAlias.set(key, item);
    if (!referenceByAlias.has(key)) {
      referenceByAlias.set(key, { kind: 'score', item });
    }
  }
}

const referencePattern = new RegExp(
  Array.from(referenceByAlias.keys())
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join('|'),
  'giu',
);

markdown.core.ruler.after('linkify', 'mark_existing_links', (state) => {
  for (const token of state.tokens) {
    if (token.type !== 'inline' || !token.children) continue;
    let linkDepth = 0;
    for (const child of token.children) {
      if (child.type === 'link_open') {
        linkDepth += 1;
      } else if (child.type === 'link_close') {
        linkDepth = Math.max(0, linkDepth - 1);
      } else if (child.type === 'text' && linkDepth > 0) {
        child.meta = { ...child.meta, glossaryDisabled: true };
      }
    }
  }
});

markdown.renderer.rules.fence = (tokens, index, options, env, self) => {
  const token = tokens[index];
  if (token.info.trim().toLowerCase() === 'mermaid') {
    const { source, nodeLinks } = parseMermaidNodeLinks(token.content);
    const interactiveClass = nodeLinks.length ? ' docs-interactive-diagram' : '';
    const nodeLinksAttribute = nodeLinks.length
      ? ` data-node-links="${markdown.utils.escapeHtml(JSON.stringify(nodeLinks))}"`
      : '';
    return `<div class="docs-diagram${interactiveClass}"${nodeLinksAttribute}><pre class="mermaid">${markdown.utils.escapeHtml(source)}</pre></div>`;
  }
  return defaultFenceRenderer(tokens, index, options, env, self);
};

// These are published section IDs, independent of the current title translations.
const referencePageAnchors = new Map([
  ['glossary', { id: '英文术语字典', alias: 'technical-glossary' }],
  ['enumerations', { id: '枚举值字典', alias: 'enumeration-reference' }],
]);

markdown.renderer.rules.heading_open = (tokens, index, _options, env) => {
  const token = tokens[index];
  const level = Number(token.tag.slice(1));
  const { title, explicitId } = readHeading(tokens[index + 1]);
  const pageAnchor = level === 1 && !explicitId && env.headings.length === 0
    ? referencePageAnchors.get(env.slug)
    : undefined;
  // Preserve existing links when the generated reference headings change language.
  let anchor = pageAnchor?.id ?? title;
  if (level === 2 && env.slug === 'glossary') {
    anchor = glossaryCategories[env.referenceIndex++] ?? title;
  } else if (level === 2 && env.slug === 'enumerations') {
    anchor = enumerationGroups[env.referenceIndex++]?.title ?? title;
  }
  const baseId = explicitId || slugifyHeading(anchor) || `section-${env.headings.length + 1}`;
  const count = env.headingCounts.get(baseId) ?? 0;
  env.headingCounts.set(baseId, count + 1);
  const id = count ? `${baseId}-${count + 1}` : baseId;
  const displayTitle = navigationTitle(env.slug, id, title);
  env.headings.push({ id, title: displayTitle, level });
  const href = `#/docs/${env.slug}?section=${encodeURIComponent(id)}`;
  // Legacy English links target the existing # link inside the same heading.
  const aliasId = pageAnchor ? ` id="${pageAnchor.alias}"` : '';
  if (pageAnchor) env.headingCounts.set(pageAnchor.alias, 1);
  return `<h${level} id="${markdown.utils.escapeHtml(id)}"><a class="docs-heading-anchor"${aliasId} href="${href}" aria-label="${markdown.utils.escapeHtml(t('content.docs.heading', { title: displayTitle }))}">#</a>`;
};

markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const hrefIndex = token.attrIndex('href');
  const href = hrefIndex >= 0 ? token.attrs[hrefIndex][1] : '';
  const documentationHref = env.resolveDocumentationLink?.(href);

  if (documentationHref && hrefIndex >= 0) {
    token.attrs[hrefIndex][1] = documentationHref;
  } else if (/^https?:\/\//i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noreferrer');
  } else if (/\.\.\/src\//.test(href)) {
    token.attrSet('class', 'docs-source-link');
    token.attrSet('title', t('content.docs.path'));
  }

  return defaultLinkOpenRenderer(tokens, index, options, env, self);
};

markdown.renderer.rules.code_inline = (tokens, index, options, env, self) => {
  const token = tokens[index];
  if (env.slug === 'enumerations' || env.slug === 'scoring-system') {
    return defaultCodeInlineRenderer(tokens, index, options, env, self);
  }

  const scoreReference = scoreReferenceByAlias.get(
    token.content.trim().toLocaleLowerCase('en-US'),
  );
  if (scoreReference) {
    const href = `#/docs/scoring-system?section=${encodeURIComponent(scoreReference.sectionId)}`;
    const label = markdown.utils.escapeHtml(scoreTooltip(scoreReference, token.content));
    return `<code class="docs-score-code"><a class="docs-score-reference" href="${href}" title="${label}" aria-label="${label}">${markdown.utils.escapeHtml(token.content)}</a></code>`;
  }

  const match = matchEnumerationCode(token.content);
  if (!match) return defaultCodeInlineRenderer(tokens, index, options, env, self);
  const label = enumerationTooltip(match.item);
  const href = `#/docs/enumerations?section=${encodeURIComponent(match.item.sectionId)}`;
  return `<code class="docs-enum-code">${markdown.utils.escapeHtml(match.before)}<a class="docs-enum-value" href="${href}" title="${markdown.utils.escapeHtml(label)}" aria-label="${markdown.utils.escapeHtml(t('content.docs.enumLink', { label }))}">${markdown.utils.escapeHtml(match.value)}</a>${markdown.utils.escapeHtml(match.after)}</code>`;
};

markdown.renderer.rules.text = (tokens, index, _options, env) => {
  const token = tokens[index];
  if (
    env.slug === 'glossary' ||
    env.slug === 'enumerations' ||
    env.slug === 'scoring-system' ||
    token.meta?.glossaryDisabled
  ) {
    return markdown.utils.escapeHtml(token.content);
  }
  return renderReferenceLinks(token.content);
};

export function renderDocumentationMarkdown(content, options = {}) {
  const env = {
    slug: options.slug ?? 'project-overview',
    headings: [],
    headingCounts: new Map(),
    referenceIndex: 0,
    resolveDocumentationLink: options.resolveDocumentationLink,
  };
  const html = markdown.render(String(content ?? ''), env);
  return {
    html,
    headings: env.headings.filter((heading) => heading.level >= 2 && heading.level <= 4),
  };
}

function slugifyHeading(value) {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('zh-CN')
    .replace(/[^\p{Letter}\p{Number}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function readHeading(inlineToken) {
  const rawTitle = inlineToken?.content ?? '';
  const explicitIdMatch = rawTitle.match(/\s+\{#([a-z0-9-]+)\}\s*$/i);
  if (!explicitIdMatch) return { title: rawTitle, explicitId: '' };

  const title = rawTitle.slice(0, explicitIdMatch.index).trimEnd();
  inlineToken.content = title;
  for (let index = (inlineToken.children?.length ?? 0) - 1; index >= 0; index -= 1) {
    const child = inlineToken.children[index];
    if (child.type !== 'text') continue;
    child.content = child.content.replace(/\s+\{#[a-z0-9-]+\}\s*$/i, '');
    break;
  }

  return { title, explicitId: explicitIdMatch[1] };
}

function parseMermaidNodeLinks(content) {
  const nodeLinks = [];
  const sourceLines = [];
  const directivePattern =
    /^\s*%%\s*@link\s+([a-z][\w-]*)\s+(#\/docs\/[a-z0-9-]+(?:\?section=[a-z0-9%-]+)?)\s*(?:"([^"]+)")?\s*$/i;

  for (const line of String(content ?? '').split('\n')) {
    const match = line.match(directivePattern);
    if (!match) {
      sourceLines.push(line);
      continue;
    }
    nodeLinks.push({
      nodeId: match[1],
      href: match[2],
      label: match[3] || t('content.docs.nodeDetails'),
    });
  }

  return { source: sourceLines.join('\n'), nodeLinks };
}

function renderReferenceLinks(text) {
  const source = String(text ?? '');
  let cursor = 0;
  let html = '';
  referencePattern.lastIndex = 0;

  for (const match of source.matchAll(referencePattern)) {
    const index = match.index ?? 0;
    const value = match[0];
    const previous = source[index - 1] ?? '';
    const next = source[index + value.length] ?? '';
    if (/[a-z0-9]/i.test(previous) || /[a-z0-9]/i.test(next)) continue;

    const reference = referenceByAlias.get(value.toLocaleLowerCase('en-US'));
    if (!reference) continue;
    html += markdown.utils.escapeHtml(source.slice(cursor, index));
    if (reference.kind === 'glossary') {
      const name = glossaryName(reference.item, t);
      const label = name.toLowerCase() === reference.item.term.toLowerCase()
        ? reference.item.term
        : t('content.glossary.tooltip', { term: reference.item.term, name });
      html += `<a class="docs-glossary-term" href="#/docs/glossary?section=${encodeURIComponent(reference.item.id)}" title="${markdown.utils.escapeHtml(label)}" aria-label="${markdown.utils.escapeHtml(t('content.docs.termLink', { label }))}">${markdown.utils.escapeHtml(value)}</a>`;
    } else if (reference.kind === 'enumeration') {
      const label = enumerationTooltip(reference.item);
      html += `<a class="docs-enum-value" href="#/docs/enumerations?section=${encodeURIComponent(reference.item.sectionId)}" title="${markdown.utils.escapeHtml(label)}" aria-label="${markdown.utils.escapeHtml(t('content.docs.enumLink', { label }))}">${markdown.utils.escapeHtml(value)}</a>`;
    } else {
      const label = markdown.utils.escapeHtml(scoreTooltip(reference.item, value));
      html += `<a class="docs-score-reference" href="#/docs/scoring-system?section=${encodeURIComponent(reference.item.sectionId)}" title="${label}" aria-label="${label}">${markdown.utils.escapeHtml(value)}</a>`;
    }
    cursor = index + value.length;
  }

  html += markdown.utils.escapeHtml(source.slice(cursor));
  return html;
}

function matchEnumerationCode(content) {
  const source = String(content ?? '');
  const trimmed = source.trim();
  if (!trimmed) return null;

  const assignment = trimmed.match(/^([a-zA-Z][\w.-]*)\s*=\s*([a-zA-Z0-9_]+)$/);
  if (assignment) {
    const field = assignment[1].toLocaleLowerCase('en-US');
    const shortField = field.split('.').pop();
    const enumValue = assignment[2].toLocaleLowerCase('en-US');
    const item =
      enumerationByFieldValue.get(`${field}:${enumValue}`) ??
      enumerationByFieldValue.get(`${shortField}:${enumValue}`);
    if (item) return buildCodeMatch(source, assignment[2], item);
  }

  const candidates = enumerationCandidatesByAlias.get(
    trimmed.toLocaleLowerCase('en-US'),
  );
  if (!candidates?.length) return null;
  const sorted = [...candidates].sort(
    (left, right) => right.autoLinkPriority - left.autoLinkPriority,
  );
  if (
    sorted.length > 1 &&
    sorted[0].autoLinkPriority === sorted[1].autoLinkPriority
  ) {
    return null;
  }
  return buildCodeMatch(source, trimmed, sorted[0]);
}

function buildCodeMatch(source, value, item) {
  const valueIndex = source.lastIndexOf(value);
  return {
    item,
    value,
    before: source.slice(0, valueIndex),
    after: source.slice(valueIndex + value.length),
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
