// No application bootstrap, model provider, queue or external networking.
const n = require('neo4j-driver');
const { GraphSyncService } = require('../src/graph/graph-sync.service');
const env = process.env;
const url = new URL(env.NEO4J_URI);
if (!['localhost', '127.0.0.1'].includes(url.hostname))
  throw Error('Local Neo4j only');
const driver = n.driver(
  'bolt://127.0.0.1:' + (url.port || 7687),
  n.auth.basic(env.NEO4J_USER, env.NEO4J_PASSWORD),
);
const session = driver.session({ database: env.NEO4J_DATABASE });
const service = new GraphSyncService(null, null, null, {
  get: () => ({ llm: { extractionEnabled: false } }),
});
session
  .executeWrite((tx) => service.supplementLocal(tx))
  .then((count) => console.log('本地规则补充文档数', count))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await session.close();
    await driver.close();
  });
