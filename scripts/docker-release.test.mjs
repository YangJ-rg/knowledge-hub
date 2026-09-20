import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceImageValues, selectComponents } from './docker-release.mjs';

test('maps application and specialized source changes to their images', () => {
  assert.deepEqual(selectComponents([
    'knowledge-hub-backend/src/main.ts',
    'knowledge-hub-backend/mineru/Dockerfile',
    'knowledge-hub-backend/elasticsearch/Dockerfile',
    'knowledge-hub-frontend/src/App.vue',
  ]), ['backend', 'frontend', 'mineru', 'elasticsearch']);
});

test('maps shared Docker inputs without rebuilding unchanged infrastructure', () => {
  assert.deepEqual(selectComponents(['Dockerfile', 'compose.infrastructure.yml']), ['backend', 'frontend']);
  assert.deepEqual(selectComponents(['docker/backend-entrypoint.sh']), ['backend']);
  assert.deepEqual(selectComponents(['docker/nginx.conf']), ['frontend']);
  assert.deepEqual(selectComponents(['.env.example', 'README.md', 'scripts/knowledge-hub.sh']), []);
});

test('updates only selected image variables and preserves other values', () => {
  const source = '# example\nJWT_SECRET=keep-this-value\nKNOWLEDGE_HUB_BACKEND_IMAGE=old\nOTHER=keep\n';
  assert.equal(replaceImageValues(source, { KNOWLEDGE_HUB_BACKEND_IMAGE: 'repo:backend-v1' }),
    '# example\nJWT_SECRET=keep-this-value\nKNOWLEDGE_HUB_BACKEND_IMAGE=repo:backend-v1\nOTHER=keep\n');
  assert.throws(() => replaceImageValues(source, { KNOWLEDGE_HUB_FRONTEND_IMAGE: 'repo:frontend-v1' }),
    /Expected exactly one/);
  assert.throws(() => replaceImageValues(`${source}KNOWLEDGE_HUB_BACKEND_IMAGE=duplicate\n`,
    { KNOWLEDGE_HUB_BACKEND_IMAGE: 'repo:backend-v1' }), /Expected exactly one/);
});
