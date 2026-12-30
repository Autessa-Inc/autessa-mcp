import { scenarioSessionId } from '@autessa/firewall/testing';
import { mockFetch as plainMockFetch, type Route } from '../../mcp-tools/test/mockFetch';

process.env['AUTESSA_FIREWALL_ID'] = 'fw_test';

export { TEST_KEY, type Call } from '../../mcp-tools/test/mockFetch';

/** `mockFetch` that also starts firewall sessions. Those requests are in `started`, not in `calls`. */
export function mockFetch(route: Route) {
  const inspect = plainMockFetch(route);
  const sessions = plainMockFetch(({ body }) => ({
    json: { sessionId: scenarioSessionId(body.conversationId, body.subjectId), expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() },
  }));
  const fetchFn: typeof fetch = (input, init) =>
    (new URL(String(input)).pathname === '/clients/aaf/session/start' ? sessions : inspect).fetch(input, init);
  return { fetch: fetchFn, calls: inspect.calls, started: sessions.calls };
}
