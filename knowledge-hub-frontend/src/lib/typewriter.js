let graphemeSegmenter;

function getGraphemeSegmenter() {
  if (graphemeSegmenter !== undefined) return graphemeSegmenter;
  graphemeSegmenter = typeof Intl?.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
  return graphemeSegmenter;
}

export function splitGraphemes(value) {
  const text = String(value ?? '');
  const segmenter = getGraphemeSegmenter();
  if (!segmenter) return Array.from(text);
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

function getFirstGrapheme(value) {
  const text = String(value ?? '');
  const segmenter = getGraphemeSegmenter();
  if (!segmenter) return Array.from(text)[0] ?? '';
  return segmenter.segment(text)[Symbol.iterator]().next().value?.segment ?? '';
}

export function advanceTypewriterText(currentValue, targetValue) {
  const current = String(currentValue ?? '');
  const target = String(targetValue ?? '');
  if (!target || current === target) return target;

  // MCP 补参提示可能会被最终答案整体替换。目标不再以已展示文本开头时，
  // 从新内容的第一个完整字素重新播放，避免拼接两段无关文本。
  const prefix = target.startsWith(current) ? current : '';
  const nextGrapheme = getFirstGrapheme(target.slice(prefix.length));
  return prefix + nextGrapheme;
}

export function transferTypewriterProgress(content, previousId, nextId, target) {
  if (!previousId || previousId === nextId) return content;
  const visible = content[previousId];
  if (visible === undefined || !String(target).startsWith(visible)) return content;

  const nextContent = { ...content, [nextId]: visible };
  delete nextContent[previousId];
  return nextContent;
}
