// 服务端可能补一行「参考：[1] [2]」。这仅说明取回了哪些材料，不能建立正文关联。
export function withoutReferenceFooter(value) {
  const text = String(value ?? '');
  const tail = text.match(/(?:^|\n+)[ ]{0,3}参考\s*[:：]\s*(?:\[C?[1-9]\d*]\s*)+$/);
  if (!tail) return text;
  const body = text.slice(0, tail.index);
  return openFence(body) ? text : body;
}

function nextFence(fence, line) {
  const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && line.trim() === marker ? '' : fence;
}

function openFence(text) {
  return text.split('\n').reduce(nextFence, '');
}

// 保守识别句中引用。行首列表编号、转义、代码、数组下标、链接、普通括号均原样显示。
function splitLine(line) {
  const parts = [];
  let offset = 0;
  let inline = '';
  for (const m of line.matchAll(/`+|\[(C?[1-9]\d*)]/g)) {
    if (line[m.index - 1] === '\\') continue;
    if (!m[1]) {
      if (!inline) inline = m[0];
      else if (inline === m[0]) inline = '';
      continue;
    }
    if (inline) continue;
    const before = line.slice(0, m.index);
    const after = line.slice(m.index + m[0].length);
    // 保留 Markdown 参考链接、JSON 数组，以及普通代码表达式中的数字。
    const previous = before.trimEnd();
    const adjacentMarker = parts.at(-1)?.marker && !line.slice(offset, m.index).trim();
    if (!previous || /[\w$]$/.test(before) || /[![(（=:：]$/.test(previous) ||
        (previous.endsWith(']') && !adjacentMarker) ||
        !/^(?:$|[\s，。！？、；：,.;:!?）)]|\[C?[1-9]\d*])/.test(after)) continue;
    if (offset < m.index) parts.push({ text: line.slice(offset, m.index) });
    parts.push({ marker: m[1], text: m[0] });
    offset = m.index + m[0].length;
  }
  if (offset < line.length) parts.push({ text: line.slice(offset) });
  return parts;
}

export function answerRows(value) {
  let fence = '';
  return withoutReferenceFooter(value).split(/\r?\n/).map(text => {
    const code = Boolean(fence);
    fence = nextFence(fence, text);
    const protectedLine = code || Boolean(fence) || /^(?: {4}|\t)/.test(text);
    if (!protectedLine && /^ *参考\s*[:：]\s*(?:\[C?[1-9]\d*]\s*)+$/.test(text)) {
      return { text: '', parts: [] };
    }
    return { text, code: protectedLine, parts: protectedLine ? [{ text }] : splitLine(text) };
  });
}

/** 复制纯文本时省去交互编号，保留代码、原文空行和非引用方括号。 */
export function stripCitationMarkers(value) {
  return answerRows(value).map(row =>
    row.parts.filter(part => !part.marker).map(part => part.text).join(''),
  ).join('\n');
}

// 仅处理独立的末尾提示段，保留真正的拒答、正文内的限制和后续回答。
export function hideEvidenceFooter(text, streaming = false) {
  const split = text.lastIndexOf('\n');
  if (split < 0) return text;
  const tail = text.slice(split + 1).trimStart().replace(/^(?:>\s*)?(?:\*\*)?(?:(?:注|提示|说明)[:：]\s*)?/, '');
  const marker = '当前知识库证据不足';
  // 流式输出可能拆开提示语，避免先渲染再回删导致打字机重播。
  if (!(streaming && tail && marker.startsWith(tail)) &&
      !/^当前知识库证据不足(?:$|[。.!！,，：:（(\s*])/.test(tail)) return text;
  const body = text.slice(0, split).trimEnd();
  if (!body || /[：:]$/.test(body) || /^#{1,6} [^\n]+$/.test(body) ||
      /^(?:抱歉|对不起|很遗憾|未能找到|没有找到|当前知识库证据不足)[，,。！!\s]*$/.test(body)) return text;
  if (openFence(body)) return text;
  return body;
}
