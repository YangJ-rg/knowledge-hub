/**
 * 隐藏回答正文里的数字引用标记；引用元数据仅保留在后端链路，不进入用户可见答案。
 */
export function stripCitationMarkers(value) {
  return String(value ?? '')
    .replace(/^[ \t]*参考\s*[:：]\s*(?:\[\d+]\s*)+$/gm, '')
    .replace(/[ \t]*\[\d+]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
  if ((body.match(/^```/gm)?.length ?? 0) % 2) return text;
  return body;
}
