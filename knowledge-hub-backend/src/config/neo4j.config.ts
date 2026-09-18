import { registerAs } from '@nestjs/config';

export interface Neo4jConfig {
  enabled: boolean;
  uri: string;
  user: string;
  password: string;
  database: string;
}

export const NEO4J_CONFIG_NAMESPACE = 'neo4j';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/**
 * Neo4j 知识图谱配置。
 *
 * 默认关闭：本地只跑 RAG / Search 时不会强依赖 Neo4j。
 * 开启后 GraphModule 会连接 docker-compose 中的 Neo4j，并在启动时创建基础约束。
 */
const neo4jConfig = registerAs(NEO4J_CONFIG_NAMESPACE, (): Neo4jConfig => ({
  enabled: parseBoolean(process.env.NEO4J_ENABLED, false),
  uri: process.env.NEO4J_URI || 'bolt://localhost:7687',
  user: process.env.NEO4J_USER || 'neo4j',
  password: process.env.NEO4J_PASSWORD || 'knowledgehub',
  database: process.env.NEO4J_DATABASE || 'neo4j',
}));

export default neo4jConfig;
