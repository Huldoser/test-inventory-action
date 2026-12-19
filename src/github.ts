import { MARKER } from './render.ts';
import { extractZipEntry, MAX_ARTIFACT_BYTES } from './zip.ts';

interface RunArtifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Artifact download exceeds ${maxBytes} bytes.`);
    }
    chunks.push(step.value);
  }
  return Buffer.concat(chunks, total);
}

/** The REST API calls the action makes, with the token it is given. */
export class GitHub {
  private readonly token: string;
  private readonly apiUrl: string;
  private readonly fetch: typeof fetch;

  constructor(token: string, apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.token = token;
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
  }

  async request(method: 'GET' | 'POST' | 'PATCH', route: string, body?: unknown): Promise<unknown> {
    const response = await this.fetch(`${this.apiUrl}${route}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        `GitHub answered ${method} ${route} with ${response.status}: ${(await response.text()).slice(0, 300)}`,
      );
    }
    return response.json();
  }

  /** The commit where `head` last met the branch `base`. */
  async mergeBase(repository: string, base: string, head: string): Promise<string> {
    const branch = base.split('/').map(encodeURIComponent).join('/');
    const comparison = (await this.request('GET', `/repos/${repository}/compare/${branch}...${head}?per_page=1`)) as {
      merge_base_commit: { sha: string };
    };
    return comparison.merge_base_commit.sha;
  }

  /** The commit a pull request's head is at now. */
  async headOf(repository: string, number: number): Promise<string> {
    const pull = (await this.request('GET', `/repos/${repository}/pulls/${number}`)) as { head: { sha: string } };
    return pull.head.sha;
  }

  /**
   * Downloads `fileName` from the latest non-expired `artifactName` uploaded by workflow run `runId`, or returns `null`
   * when no matching artifact or entry exists. Cross-origin storage redirects never receive the GitHub token.
   */
  async downloadArtifactFile(
    repository: string,
    runId: number,
    artifactName: string,
    fileName: string,
    maxBytes = MAX_ARTIFACT_BYTES,
  ): Promise<string | null> {
    let selected: RunArtifact | undefined;
    for (let page = 1; ; page++) {
      const listing = (await this.request(
        'GET',
        `/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100&page=${page}`,
      )) as { artifacts: RunArtifact[] };
      for (const artifact of listing.artifacts) {
        if (artifact.name === artifactName && !artifact.expired && (!selected || artifact.id > selected.id)) {
          selected = artifact;
        }
      }
      if (listing.artifacts.length < 100) break;
    }
    if (!selected) return null;
    if (selected.size_in_bytes > maxBytes) {
      throw new Error(`Artifact ${artifactName} (${selected.size_in_bytes} bytes) exceeds ${maxBytes} bytes.`);
    }

    const route = `/repos/${repository}/actions/artifacts/${selected.id}/zip`;
    const apiOrigin = new URL(this.apiUrl).origin;
    let response = await this.fetch(`${this.apiUrl}${route}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`GitHub answered GET ${route} with ${response.status} and no Location header.`);
      const target = new URL(location, `${this.apiUrl}${route}`);
      const headers: Record<string, string> =
        target.origin === apiOrigin ? { authorization: `Bearer ${this.token}` } : {};
      response = await this.fetch(target.href, { method: 'GET', headers });
    }
    if (!response.ok) {
      throw new Error(`GitHub answered GET ${route} with ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const bytes = await readBoundedBytes(response, maxBytes);
    const extracted = extractZipEntry(bytes, fileName, maxBytes);
    return extracted ? extracted.toString('utf8') : null;
  }

  /**
   * Writes the report as the action's one comment on the pull request: updates the comment it wrote before, found by
   * its marker, or creates one. With nothing to show and no earlier comment, it writes none.
   */
  async upsertComment(
    repository: string,
    number: number,
    body: string,
    quiet: boolean,
  ): Promise<'created' | 'updated' | 'unchanged' | 'skipped'> {
    let existing: { id: number; body: string } | undefined;
    for (let page = 1; existing === undefined; page++) {
      const comments = (await this.request(
        'GET',
        `/repos/${repository}/issues/${number}/comments?per_page=100&page=${page}`,
      )) as { id: number; body?: string; user?: { type: string } | null }[];
      // Anyone can write the marker; only a bot's comment, such as the workflow token's, is the action's own.
      const found = comments.find((comment) => comment.user?.type === 'Bot' && comment.body?.startsWith(MARKER));
      if (found) existing = { id: found.id, body: found.body as string };
      if (comments.length < 100) break;
    }
    if (!existing) {
      if (quiet) return 'skipped';
      await this.request('POST', `/repos/${repository}/issues/${number}/comments`, { body });
      return 'created';
    }
    if (existing.body === body) return 'unchanged';
    await this.request('PATCH', `/repos/${repository}/issues/comments/${existing.id}`, { body });
    return 'updated';
  }
}
