import { namedEntitySubject } from './named-entity-lookup';

/** 只对明确对象、引用和标识符加权，避免把普通问句当作必含词。 */
export function retrievalPhrases(query: string): string[] {
  const text = query.normalize('NFKC').trim();
  const phrases = new Set<string>();
  const add = (value?: string) => {
    const term = value?.trim().toLowerCase();
    if (
      term &&
      term.length >= 2 &&
      term.length <= 64 &&
      /[\p{L}\d]/u.test(term)
    )
      phrases.add(term);
  };
  add(namedEntitySubject(text));
  for (const match of text.matchAll(
    /“([^”\n]+)”|《([^》\n]+)》|"([^"\n]+)"|`([^`\n]+)`/gu,
  ))
    add(match[1] ?? match[2] ?? match[3] ?? match[4]);
  for (const [token] of text.matchAll(/[a-z0-9]+(?:[_-][a-z0-9]+)*/gi)) {
    if (/[a-z]/i.test(token) && /[0-9_-]/.test(token)) add(token);
  }
  return [...phrases].slice(0, 4);
}

export function phraseCoverage(phrases: string[], value: string): number {
  const text = value.normalize('NFKC').toLowerCase();
  const matches = phrases.filter((term) => {
    if (!/^[a-z0-9_-]+$/.test(term)) return text.includes(term);
    // 防止 ID-12 命中 ID-123。
    return new RegExp('(?:^|[^a-z0-9_-])' + term + '(?![a-z0-9_-])').test(text);
  });
  return matches.length / phrases.length;
}
