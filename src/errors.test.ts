import { relayErrorMessage } from './errors';

describe('relayErrorMessage', () => {
  it('flattens the gateway structured error into renderable text', () => {
    expect(
      relayErrorMessage({
        status: 502,
        data: { error: { code: 'aggregate_failed', message: 'All targets in the aggregate query failed' } },
      })
    ).toBe('aggregate_failed: All targets in the aggregate query failed');
  });

  it('preserves ordinary errors and has a safe fallback', () => {
    expect(relayErrorMessage(new Error('network unavailable'))).toBe('network unavailable');
    expect(relayErrorMessage({})).toBe('Relay Logs query failed');
  });
});
