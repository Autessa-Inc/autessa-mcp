/** Minimal fetch stand-in: route by method + path, record every call. */
export interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: any;
}

export type Route = (call: Call) => { status?: number; json?: unknown } | undefined;

export function mockFetch(route: Route) {
  const calls: Call[] = [];
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = {
      method: init?.method ?? 'GET',
      url: new URL(String(input)),
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const r = route(call);
    if (!r) throw new TypeError(`fetch failed: no route for ${call.method} ${call.url.pathname}`);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

export const TEST_KEY = 'key_test:secret_test';
