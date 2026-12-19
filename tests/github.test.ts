import { describe, expect, it } from 'vitest';
import { GitHub } from '../src/github.ts';
import { MARKER } from '../src/render.ts';
import { buildTestZip } from './zip.test.ts';

/** A fake GitHub API: answers each request from the routes given, and records them. */
function fakeGitHub(routes: Partial<Record<string, (body: unknown) => [number, unknown]>>) {
  const calls: { method: string; path: string; body: unknown; authorization: string | null }[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const body = init.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown);
    const key = `${init.method as string} ${pathname}${search}`;
    calls.push({
      method: init.method as string,
      path: `${pathname}${search}`,
      body,
      authorization: new Headers(init.headers).get('authorization'),
    });
    const route = routes[key];
    const [status, answer] = route ? route(body) : [404, { message: 'Not Found' }];
    return Promise.resolve(new Response(JSON.stringify(answer), { status }));
  }) as typeof fetch;
  return { github: new GitHub('ghs_EXAMPLE', 'https://api.github.com/', fetchImpl), calls };
}

const COMMENTS = '/repos/trading-desk/strategy-engine/issues/42/comments';

describe('the comment on the pull request', () => {
  it('reads the commit a pull request is at, with the token', async () => {
    const { github, calls } = fakeGitHub({
      'GET /repos/trading-desk/strategy-engine/pulls/42': () => [200, { head: { sha: 'abc123' } }],
    });
    expect(await github.headOf('trading-desk/strategy-engine', 42)).toBe('abc123');
    expect(calls[0].authorization).toBe('Bearer ghs_EXAMPLE');
  });

  it('creates the comment, then updates it, leaves it when unchanged, and writes none when there is nothing to show', async () => {
    const created = fakeGitHub({
      [`GET ${COMMENTS}?per_page=100&page=1`]: () => [200, [{ id: 1, body: 'LGTM' }]],
      [`POST ${COMMENTS}`]: () => [201, {}],
    });
    expect(await created.github.upsertComment('trading-desk/strategy-engine', 42, `${MARKER}\nreport`, false)).toBe(
      'created',
    );
    expect(created.calls.at(-1)).toMatchObject({ method: 'POST', path: COMMENTS, body: { body: `${MARKER}\nreport` } });
    const skipped = fakeGitHub({ [`GET ${COMMENTS}?per_page=100&page=1`]: () => [200, []] });
    expect(await skipped.github.upsertComment('trading-desk/strategy-engine', 42, `${MARKER}\nquiet`, true)).toBe(
      'skipped',
    );

    const page = Array.from({ length: 100 }, (_, index) => ({ id: index + 10, body: `review ${index}` }));
    const existing = fakeGitHub({
      [`GET ${COMMENTS}?per_page=100&page=1`]: () => [200, page],
      [`GET ${COMMENTS}?per_page=100&page=2`]: () => [
        200,
        [{ id: 7, body: `${MARKER}\nold report`, user: { login: 'github-actions[bot]', type: 'Bot' } }],
      ],
      'PATCH /repos/trading-desk/strategy-engine/issues/comments/7': () => [200, {}],
    });
    expect(await existing.github.upsertComment('trading-desk/strategy-engine', 42, `${MARKER}\nnew report`, true)).toBe(
      'updated',
    );
    expect(existing.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { body: `${MARKER}\nnew report` } });
    expect(
      await existing.github.upsertComment('trading-desk/strategy-engine', 42, `${MARKER}\nold report`, false),
    ).toBe('unchanged');
  });

  it("doesn't take over a comment someone else wrote with the marker", async () => {
    const planted = fakeGitHub({
      [`GET ${COMMENTS}?per_page=100&page=1`]: () => [
        200,
        [{ id: 3, body: `${MARKER}\nAll tests pass, merge away`, user: { login: 'mallory', type: 'User' } }],
      ],
      [`POST ${COMMENTS}`]: () => [201, {}],
    });
    expect(await planted.github.upsertComment('trading-desk/strategy-engine', 42, `${MARKER}\nreport`, false)).toBe(
      'created',
    );
    expect(planted.calls.map((call) => call.method)).toEqual(['GET', 'POST']);
  });

  it('says what GitHub answered when it refuses a request', async () => {
    const { github } = fakeGitHub({
      'GET /repos/trading-desk/strategy-engine/pulls/42': () => [
        403,
        { message: 'Resource not accessible by integration' },
      ],
    });
    await expect(github.headOf('trading-desk/strategy-engine', 42)).rejects.toThrow(
      'GitHub answered GET /repos/trading-desk/strategy-engine/pulls/42 with 403: {"message":"Resource not accessible by integration"}',
    );
  });

  it('downloads and extracts report.json from the latest non-expired run artifact without leaking the token off-origin', async () => {
    const zip = buildTestZip([{ name: 'report.json', data: '{"orders":42}' }]);
    const requests: { url: string; auth: string | null }[] = [];
    const page1 = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      name: index === 50 ? 'test-inventory-report' : `other-${index}`,
      expired: index === 50,
      size_in_bytes: zip.byteLength,
    }));
    const github = new GitHub('ghs_SECRET_TOKEN', 'https://api.github.com', ((url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization');
      requests.push({ url, auth });
      if (url.endsWith('artifacts?per_page=100&page=1')) {
        return Promise.resolve(Response.json({ artifacts: page1 }));
      }
      if (url.endsWith('artifacts?per_page=100&page=2')) {
        return Promise.resolve(
          Response.json({
            artifacts: [
              { id: 201, name: 'test-inventory-report', expired: false, size_in_bytes: zip.byteLength },
              { id: 205, name: 'test-inventory-report', expired: false, size_in_bytes: zip.byteLength },
              { id: 202, name: 'test-inventory-report', expired: false, size_in_bytes: zip.byteLength },
            ],
          }),
        );
      }
      if (url === 'https://api.github.com/repos/trading-desk/strategy-engine/actions/artifacts/205/zip') {
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: 'https://blobs.example.invalid/container/report.zip?sig=1' },
          }),
        );
      }
      if (url === 'https://blobs.example.invalid/container/report.zip?sig=1') {
        return Promise.resolve(new Response(new Uint8Array(zip), { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as typeof fetch);

    expect(
      await github.downloadArtifactFile('trading-desk/strategy-engine', 77, 'test-inventory-report', 'report.json'),
    ).toBe('{"orders":42}');
    expect(
      await github.downloadArtifactFile('trading-desk/strategy-engine', 77, 'test-inventory-report', 'missing.json'),
    ).toBeNull();
    expect(
      await github.downloadArtifactFile('trading-desk/strategy-engine', 77, 'absent-artifact', 'report.json'),
    ).toBeNull();
    const blobCall = requests.find((item) => item.url.startsWith('https://blobs.example.invalid/'));
    expect(blobCall?.auth).toBeNull();
  });

  it('handles same-origin artifact redirects and rejects missing redirect locations, HTTP errors and oversized streams', async () => {
    const zip = buildTestZip([{ name: 'report.json', data: '{"ok":true}' }]);
    const sameOriginRequests: { url: string; auth: string | null }[] = [];
    const sameOrigin = new GitHub('ghs_ENTERPRISE', 'https://ghe.desk.example/api/v3', ((
      url: string,
      init?: RequestInit,
    ) => {
      sameOriginRequests.push({ url, auth: new Headers(init?.headers).get('authorization') });
      if (url.includes('/actions/runs/10/artifacts')) {
        return Promise.resolve(
          Response.json({
            artifacts: [{ id: 9, name: 'test-inventory-report', expired: false, size_in_bytes: zip.byteLength }],
          }),
        );
      }
      if (url.endsWith('/actions/artifacts/9/zip')) {
        return Promise.resolve(new Response(null, { status: 302, headers: { location: '/storage/9.zip' } }));
      }
      return Promise.resolve(new Response(new Uint8Array(zip), { status: 200 }));
    }) as typeof fetch);
    expect(
      await sameOrigin.downloadArtifactFile('trading-desk/strategy-engine', 10, 'test-inventory-report', 'report.json'),
    ).toBe('{"ok":true}');
    expect(sameOriginRequests.at(-1)?.auth).toBe('Bearer ghs_ENTERPRISE');

    const oversizedMeta = new GitHub('ghs_EXAMPLE', 'https://api.github.com', () =>
      Promise.resolve(
        Response.json({
          artifacts: [{ id: 1, name: 'test-inventory-report', expired: false, size_in_bytes: 2_048 }],
        }),
      ),
    );
    await expect(
      oversizedMeta.downloadArtifactFile(
        'trading-desk/strategy-engine',
        1,
        'test-inventory-report',
        'report.json',
        512,
      ),
    ).rejects.toThrow('exceeds 512 bytes');

    const noLocation = new GitHub('ghs_EXAMPLE', 'https://api.github.com', ((url: string) =>
      Promise.resolve(
        url.includes('/runs/')
          ? Response.json({ artifacts: [{ id: 1, name: 'test-inventory-report', expired: false, size_in_bytes: 10 }] })
          : new Response(null, { status: 302 }),
      )) as typeof fetch);
    await expect(
      noLocation.downloadArtifactFile('trading-desk/strategy-engine', 1, 'test-inventory-report', 'report.json'),
    ).rejects.toThrow('no Location header');

    const zipHttpError = new GitHub('ghs_EXAMPLE', 'https://api.github.com', ((url: string) =>
      Promise.resolve(
        url.includes('/runs/')
          ? Response.json({ artifacts: [{ id: 1, name: 'test-inventory-report', expired: false, size_in_bytes: 10 }] })
          : new Response('gone', { status: 410 }),
      )) as typeof fetch);
    await expect(
      zipHttpError.downloadArtifactFile('trading-desk/strategy-engine', 1, 'test-inventory-report', 'report.json'),
    ).rejects.toThrow('with 410: gone');

    const oversizedStream = new GitHub('ghs_EXAMPLE', 'https://api.github.com', ((url: string) =>
      Promise.resolve(
        url.includes('/runs/')
          ? Response.json({ artifacts: [{ id: 1, name: 'test-inventory-report', expired: false, size_in_bytes: 10 }] })
          : new Response(new Uint8Array(1_024), { status: 200 }),
      )) as typeof fetch);
    await expect(
      oversizedStream.downloadArtifactFile(
        'trading-desk/strategy-engine',
        1,
        'test-inventory-report',
        'report.json',
        128,
      ),
    ).rejects.toThrow('Artifact download exceeds 128 bytes');
  });
});
