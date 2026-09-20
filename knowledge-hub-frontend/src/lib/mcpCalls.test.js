import { describe, expect, it } from 'vitest';
import { getLatestFinishedMcpCall, mergeMcpCallEvents } from './mcpCalls';

describe('MCP call events', () => {
  it('keeps arguments from started and merges the successful result', () => {
    const calls = mergeMcpCallEvents(
      [{ id: 'call-1', tool: 'getAssets', status: 'started', arguments: { userId: '1' } }],
      [{ id: 'call-1', tool: 'getAssets', status: 'completed', output: { count: 2 } }],
    );

    expect(calls).toEqual([{
      id: 'call-1',
      tool: 'getAssets',
      status: 'completed',
      arguments: { userId: '1' },
      output: { count: 2 },
    }]);
  });

  it('keeps failed calls with their input, output and error', () => {
    const latest = getLatestFinishedMcpCall([
      { id: 'call-1', status: 'completed', output: 'old' },
      { id: 'call-2', status: 'started', arguments: { family: '杨家' } },
      { id: 'call-2', status: 'failed', output: null, error: '服务不可用' },
    ]);

    expect(latest).toEqual({
      id: 'call-2',
      status: 'failed',
      arguments: { family: '杨家' },
      output: null,
      error: '服务不可用',
    });
  });

  it('does not expose an unfinished call as a result', () => {
    expect(getLatestFinishedMcpCall([
      { id: 'call-1', status: 'started', arguments: { userId: '1' } },
    ])).toBeNull();
  });
});
