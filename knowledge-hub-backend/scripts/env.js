const postgres = {
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  user: process.env.POSTGRES_USER ?? 'user',
  password: process.env.POSTGRES_PASSWORD ?? '123456',
  database: process.env.POSTGRES_DB ?? 'knowledge_hub',
};

module.exports = {
  apiBaseUrl: process.env.API_BASE_URL ?? 'http://localhost:3000',
  elasticsearchNode: process.env.ELASTICSEARCH_NODE ?? 'http://localhost:9200',
  neo4j: {
    uri: process.env.NEO4J_URI ?? 'bolt://localhost:7687',
    user: process.env.NEO4J_USER ?? 'neo4j',
    password: process.env.NEO4J_PASSWORD ?? 'knowledgehub',
    database: process.env.NEO4J_DATABASE ?? 'neo4j',
  },
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
  postgres,
};
