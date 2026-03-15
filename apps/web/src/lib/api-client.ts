import type { ApiResponse } from './types';

const BASE_PATH = '/api/v1';

/**
 * Typed fetch wrapper for the Duel Feed API.
 *
 * - Prepends `/api/v1` (proxied to the real API server via Next.js rewrites)
 * - Sets JSON headers
 * - Includes credentials (cookies) for auth
 * - Returns a discriminated `ApiResponse<T>`
 */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<ApiResponse<T>> {
  const url = `${BASE_PATH}${path}`;

  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json');

  try {
    const res = await fetch(url, {
      ...init,
      headers,
      credentials: 'include',
    });

    const body = await res.json();

    if (!res.ok) {
      return {
        ok: false,
        error: {
          code: body?.error?.code ?? 'UNKNOWN_ERROR',
          message: body?.error?.message ?? res.statusText,
          retryable: res.status >= 500 || res.status === 429,
        },
      };
    }

    // The API returns { data, meta? } on success
    return {
      ok: true,
      data: body.data as T,
      ...(body.meta ? { meta: body.meta } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Network request failed',
        retryable: true,
      },
    };
  }
}
