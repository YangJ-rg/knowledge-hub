export function period(text: string) {
  const match = text.match(
    /((?:19|20)\d{2})年?\s*(?:至|到|[-~—～])\s*((?:19|20)\d{2}|至今|今)/u,
  );
  if (!match) return {};
  const start = Number(match[1]),
    end = match[2].includes('今') ? null : Number(match[2]);
  return end !== null && end < start ? {} : { start, end };
}
export type Fact = {
  id: string;
  doc: string;
  title: string;
  left: string;
  right: string;
  leftId: string;
  rightId: string;
  leftKey: string;
  rightKey: string;
  kind: string;
  text: string;
  page: number | null;
  chunk: string | null;
  start?: number | null;
  end?: number | null;
  status: string;
};
export function overlap(a: Fact, b: Fact) {
  if (!a.start || !b.start) return '时间未知';
  const current = new Date().getFullYear();
  return Math.max(a.start, b.start) <=
    Math.min(a.end ?? current, b.end ?? current)
    ? '年份重叠'
    : '年份不重叠';
}
// 仅对权限过滤后的关系做弱连通分量划分。人物默认按文档区分。
export function analyze(facts: Fact[], query = '') {
  const adj = new Map<
    string,
    Array<{ edge: Fact; key: string; name: string }>
  >();
  const names = new Map<string, string>();
  const attach = (a: string, b: string, name: string, edge: Fact) => {
    const list = adj.get(a) ?? [];
    list.push({ key: b, name, edge });
    adj.set(a, list);
    names.set(b, name);
  };
  for (const f of facts) {
    if (f.status === 'rejected' || f.leftKey === f.rightKey) continue;
    attach(f.leftKey, f.rightKey, f.right, f);
    attach(f.rightKey, f.leftKey, f.left, f);
  }
  const seen = new Set<string>();
  const communities: string[][] = [];
  const paths: Array<{
    via: string;
    from: string;
    to: string;
    time: string;
    edges: Fact[];
  }> = [];
  for (const key of adj.keys()) {
    if (!seen.has(key)) {
      const group = [key];
      seen.add(key);
      for (const k of group)
        for (const n of adj.get(k) ?? [])
          if (!seen.has(n.key)) {
            seen.add(n.key);
            group.push(n.key);
          }
      communities.push(group.map((k) => names.get(k)!));
    }
    const neighbors = adj
      .get(key)!
      .filter(
        (n) => !query || query.toLowerCase().includes(n.name.toLowerCase()),
      )
      .slice(0, 60);
    for (let i = 0; i < neighbors.length && paths.length < 80; i++)
      for (const b of neighbors.slice(i + 1)) {
        const a = neighbors[i];
        if (a.key === b.key || a.name === b.name || paths.length >= 80)
          continue;
        paths.push({
          from: a.name,
          via: names.get(key)!,
          to: b.name,
          time: overlap(a.edge, b.edge),
          edges: [a.edge, b.edge],
        });
      }
  }
  return {
    communities: communities.sort((a, b) => b.length - a.length),
    paths,
  };
}

export function factQuery(visibility: string) {
  const key = (v: string) =>
    `coalesce(${v}.identityKey,CASE WHEN ${v}.entityType IN ['organization','technology'] THEN ${v}.canonicalKey ELSE ${v}.id END)`;
  return `MATCH (a:Entity)-[:HAS_RELATION]->(r:Relation)-[:TO]->(b:Entity)
 MATCH (d:Document {id:r.documentId})
 WHERE d.status=1 AND a.documentId=d.id AND b.documentId=d.id AND ${visibility}
 AND (size($documentIds)=0 OR d.id IN $documentIds)
 AND ($query='' OR $query CONTAINS toLower(a.name) OR $query CONTAINS toLower(b.name))
 OPTIONAL MATCH (r)-[:EVIDENCED_BY]->(c:Chunk {documentId:d.id})
 WITH a,b,d,r,c ORDER BY c.chunkIndex
 WITH a,b,d,r,head(collect(c)) AS c
 RETURN {id:r.id,doc:d.id,title:d.title,left:a.name,right:b.name,leftId:a.id,rightId:b.id,
 leftKey:${key('a')},rightKey:${key('b')},kind:r.relationType,text:left(r.evidenceText,500),
 page:toFloat(c.pageNumber),chunk:c.id,start:toFloat(r.startYear),end:toFloat(r.endYear),status:coalesce(r.review,'pending')} AS fact
 ORDER BY r.id LIMIT 1000`;
}
