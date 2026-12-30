import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectUpstream } from '../src/index';

const SERVER = { command: process.execPath, args: [fileURLToPath(new URL('./fixtures/env-server.mjs', import.meta.url))] };

afterEach(() => void vi.unstubAllEnvs());

describe('the environment of a wrapped server', () => {
  it('is the one the proxy has, without the AUTESSA_ variables', async () => {
    vi.stubEnv('NOTES_TOKEN', 'abc');
    vi.stubEnv('AUTESSA_API_KEY', 'k:s');
    const { client } = await connectUpstream(SERVER);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['saw_none']);
    await client.close();
  });

  it('is only what you give it, when you do', async () => {
    const { client } = await connectUpstream({ ...SERVER, env: { NOTES_TOKEN: 'abc', AUTESSA_MINE: '1' } });
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['saw_AUTESSA_MINE']);
    await client.close();
  });

  it('when it does not start, the error names the variables it did not get, and no value', async () => {
    vi.stubEnv('AUTESSA_API_KEY', 'the-key:the-secret');
    const failed = await connectUpstream(SERVER).catch((e: Error) => e.message);
    expect(failed).toMatch(/^The server to wrap \(.*\) didn't start: .*It doesn't get these variables of the proxy's own: AUTESSA_API_KEY/);
    expect(failed).not.toContain('the-secret');
  });
});
