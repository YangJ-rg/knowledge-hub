// A full URI may include a replica set, TLS and a different authSource.
// Never silently fall back to it when application credentials were supplied.
export function mongoUri(env: Record<string, unknown>): string {
  const uri = String(env.MONGO_URI ?? '');
  const split = env.MONGO_APP_USER != null || env.MONGO_APP_PASSWORD != null;
  if (uri.trim()) {
    if (split) {
      throw new Error('Use either MONGO_URI or MONGO_APP credentials');
    }
    return uri;
  }
  if (!split && env.NODE_ENV !== 'production') {
    return 'mongodb://localhost:27017/knowledge_hub';
  }

  const user = String(env.MONGO_APP_USER ?? 'knowledge_hub_user');
  const password = String(env.MONGO_APP_PASSWORD ?? '');
  const database = String(env.MONGO_DB ?? 'knowledge_hub');
  const host = String(env.MONGO_HOST ?? 'mongodb');
  const port = String(env.MONGO_PORT ?? '27017');
  if (!user.trim() || !password.trim()) {
    throw new Error(
      'Set MONGO_URI or provide MongoDB application credentials with MONGO_APP_PASSWORD',
    );
  }
  if (
    !/^[a-zA-Z0-9_-]{1,63}$/.test(database) ||
    /^(admin|config|local)$/i.test(database)
  ) {
    throw new Error('Invalid MongoDB application database');
  }
  if (
    !/^[a-zA-Z0-9_.-]+$/.test(host) ||
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535
  ) {
    throw new Error('Invalid MONGO_HOST or MONGO_PORT');
  }

  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}?authSource=${database}`;
}
