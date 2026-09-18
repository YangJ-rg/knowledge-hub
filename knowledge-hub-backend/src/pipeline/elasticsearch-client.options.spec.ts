import { elasticsearchClientOptions } from './elasticsearch-client.options';

describe('elasticsearchClientOptions', () => {
  it('always attaches basic authentication credentials', () => {
    expect(
      elasticsearchClientOptions({
        node: 'http://localhost:9200',
        username: 'elastic',
        password: 'test-password',
      }),
    ).toEqual({
      node: 'http://localhost:9200',
      auth: {
        username: 'elastic',
        password: 'test-password',
      },
    });
  });

  it('refuses to create an anonymous client', () => {
    expect(() =>
      elasticsearchClientOptions({
        node: 'http://localhost:9200',
        username: 'elastic',
        password: '',
      }),
    ).toThrow('Elasticsearch authentication credentials are required');
  });
});
