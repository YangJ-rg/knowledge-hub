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
