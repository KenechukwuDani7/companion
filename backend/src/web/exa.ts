/**
 * Web access for Ichaka through Exa (https://exa.ai): search the web, or read one page.
 * Results are passed to the model as data; their text is never treated as instructions.
 */
const BASE = "https://api.exa.ai";

export interface WebResult { title: string; url: string; published?: string; text: string }

export interface WebSearch {
  search(query: string, opts?: { results?: number; days?: number }): Promise<WebResult[]>;
  read(url: string): Promise<WebResult | null>;
}

export class WebError extends Error {}

export function exaSearch(apiKey: string, fetchFn: typeof fetch = fetch): WebSearch {
  const call = async (path: string, body: unknown) => {
    const r = await fetchFn(`${BASE}${path}`, {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    }).catch(() => { throw new WebError("couldn't reach the web search service"); });
    if (r.status === 402) throw new WebError("the web search service is out of credits");
    if (!r.ok) throw new WebError(`web search failed (HTTP ${r.status})`);
    return (await r.json()) as { results?: { title?: string; url?: string; publishedDate?: string; text?: string; highlights?: string[] }[] };
  };
  const toResult = (x: { title?: string; url?: string; publishedDate?: string; text?: string; highlights?: string[] }): WebResult => ({
    title: (x.title ?? "").trim(), url: x.url ?? "",
    ...(x.publishedDate ? { published: x.publishedDate.slice(0, 10) } : {}),
    text: (x.text ?? x.highlights?.join(" … ") ?? "").replace(/\s+/g, " ").trim(),
  });
  return {
    async search(query, opts = {}) {
      const j = await call("/search", {
        query, type: "auto", numResults: Math.min(Math.max(opts.results ?? 5, 1), 8),
        ...(opts.days ? { startPublishedDate: new Date(Date.now() - opts.days * 86_400_000).toISOString() } : {}),
        contents: { text: { maxCharacters: 1500 } },
      });
      return (j.results ?? []).map(toResult).filter((r) => r.url);
    },
    async read(url) {
      const j = await call("/contents", { urls: [url], text: { maxCharacters: 8000 } });
      const x = j.results?.[0];
      return x ? toResult(x) : null;
    },
  };
}
