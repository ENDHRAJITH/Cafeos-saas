import { PermanentError, RetryableError } from "../errors";

/**
 * JSON-over-HTTPS helper for provider APIs with timeouts and error
 * classification: 5xx/429/network → retryable, other 4xx → permanent.
 * Response bodies are truncated in errors and never include request secrets.
 */
export async function providerFetch<T>(
  provider: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { "content-type": "application/json", accept: "application/json", ...init.headers },
    });
  } catch (err) {
    throw new RetryableError(`${provider}: network error calling ${new URL(url).pathname}`, err);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  if (!res.ok) {
    const detail = text.slice(0, 300);
    const msg = `${provider}: ${init.method ?? "GET"} ${new URL(url).pathname} -> ${res.status} ${detail}`;
    if (res.status >= 500 || res.status === 429 || res.status === 408) throw new RetryableError(msg);
    throw new PermanentError(msg);
  }
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new RetryableError(`${provider}: invalid JSON response from ${new URL(url).pathname}`);
  }
}
