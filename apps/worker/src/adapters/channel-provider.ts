import type { ChannelProvider, ChannelDispatchResult } from '../handlers/notification-delivery-handler.ts';

type DispatchInput = {
  channel: 'in_app' | 'email' | 'webhook';
  recipientUserId: string | null;
  payload: Record<string, unknown>;
  eventType: string;
};

type HeaderLike = {
  get(name: string): string | null;
};

type FetchLike = (input: string, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; headers?: HeaderLike; text(): Promise<string> }>;

type ChannelProviderOptions = {
  emailWebhookUrl?: string;
  emailWebhookAuthToken?: string;
  emailWebhookTimeoutMs?: number;
  webhookTimeoutMs?: number;
};

function parseRetryAfterMs(retryAfter: string | null): number | undefined {
  if (!retryAfter) {
    return undefined;
  }

  const trimmed = retryAfter.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.floor(asSeconds * 1000);
  }

  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, asDate - Date.now());
  }

  return undefined;
}

function toFailureCode(
  status: number,
  responseText: string,
  channel: 'webhook' | 'email',
  retryAfter: string | null = null
): ChannelDispatchResult {
  const suffix = responseText.length > 0 ? `: ${responseText.slice(0, 160)}` : '';
  const prefix = channel === 'email' ? 'email webhook' : 'webhook';

  if (status === 429) {
    const retrySuffix = retryAfter ? ` (retry-after: ${retryAfter})` : '';
    return {
      ok: false,
      failureCode: 'provider_429',
      message: `${prefix} returned 429${retrySuffix}${suffix}`,
      retryAfterMs: parseRetryAfterMs(retryAfter)
    };
  }

  if (status >= 500) {
    return { ok: false, failureCode: 'webhook_5xx', message: `${prefix} returned ${status}${suffix}` };
  }

  return { ok: false, failureCode: 'webhook_4xx', message: `${prefix} returned ${status}${suffix}` };
}

function resolveWebhookUrl(payload: Record<string, unknown>): string | null {
  const candidate = payload.webhookUrl;
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    return null;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveEmailWebhookUrl(options: ChannelProviderOptions): string | null {
  const fromOptions = options.emailWebhookUrl;
  const fromEnv = process.env.EMAIL_WEBHOOK_URL;
  const candidate = typeof fromOptions === 'string' ? fromOptions : fromEnv;

  if (!candidate || candidate.trim().length === 0) {
    return null;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveEmailWebhookAuthToken(options: ChannelProviderOptions): string | null {
  const fromOptions = options.emailWebhookAuthToken;
  const fromEnv = process.env.EMAIL_WEBHOOK_AUTH_TOKEN;
  const candidate = typeof fromOptions === 'string' ? fromOptions : fromEnv;
  if (!candidate) {
    return null;
  }

  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    return null;
  }

  return trimmed;
}

function resolveTimeoutMs(fromOptions: number | undefined, fromEnv: string | undefined): number | undefined {
  const candidate = typeof fromOptions === 'number' ? fromOptions : typeof fromEnv === 'string' ? Number(fromEnv) : undefined;

  if (!Number.isFinite(candidate) || (candidate as number) <= 0) {
    return undefined;
  }

  return Math.floor(candidate as number);
}

function resolveEmailWebhookTimeoutMs(options: ChannelProviderOptions): number | undefined {
  return resolveTimeoutMs(options.emailWebhookTimeoutMs, process.env.EMAIL_WEBHOOK_TIMEOUT_MS);
}

function resolveWebhookTimeoutMs(options: ChannelProviderOptions): number | undefined {
  return resolveTimeoutMs(options.webhookTimeoutMs, process.env.WEBHOOK_TIMEOUT_MS);
}

function toWebhookPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'webhookUrl') {
      continue;
    }
    next[key] = value;
  }
  return next;
}

function hasRecipient(input: DispatchInput): boolean {
  return typeof input.recipientUserId === 'string' && input.recipientUserId.trim().length > 0;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return error.name === 'AbortError'
    || error.name === 'TimeoutError'
    || /timed?\s*out/i.test(error.message);
}

async function dispatchWebhook(
  fetchImpl: FetchLike,
  url: string,
  body: Record<string, unknown>,
  channel: 'webhook' | 'email',
  headers: Record<string, string> = {},
  timeoutMs?: number
): Promise<ChannelDispatchResult> {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers
      },
      body: JSON.stringify(body),
      signal: timeoutMs && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined
    });

    if (response.ok) {
      return { ok: true };
    }

    const responseText = await response.text();
    const retryAfter = response.headers?.get('retry-after') ?? null;
    return toFailureCode(response.status, responseText, channel, retryAfter);
  } catch (error) {
    if (channel === 'email' && isTimeoutError(error)) {
      return {
        ok: false,
        failureCode: 'smtp_timeout',
        message: error instanceof Error ? error.message : 'email dispatch timed out'
      };
    }

    return {
      ok: false,
      failureCode: 'network_error',
      message: error instanceof Error ? error.message : `${channel} dispatch failed`
    };
  }
}

export function createChannelProvider(
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  options: ChannelProviderOptions = {}
): ChannelProvider {
  const emailWebhookUrl = resolveEmailWebhookUrl(options);
  const emailWebhookAuthToken = resolveEmailWebhookAuthToken(options);
  const emailWebhookTimeoutMs = resolveEmailWebhookTimeoutMs(options);
  const webhookTimeoutMs = resolveWebhookTimeoutMs(options);

  return {
    async dispatch(input: DispatchInput): Promise<ChannelDispatchResult> {
      if (!hasRecipient(input) && (input.channel === 'in_app' || input.channel === 'email')) {
        return { ok: false, failureCode: 'invalid_recipient', message: 'recipientUserId is required for in_app/email channel' };
      }

      if (input.channel === 'in_app') {
        return { ok: true };
      }

      if (input.channel === 'email') {
        if (!emailWebhookUrl) {
          return { ok: false, failureCode: 'template_render_error', message: 'email provider is not configured yet' };
        }

        const headers: Record<string, string> | undefined = emailWebhookAuthToken
          ? { authorization: `Bearer ${emailWebhookAuthToken}` }
          : undefined;

        return dispatchWebhook(fetchImpl, emailWebhookUrl, {
          eventType: input.eventType,
          recipientUserId: input.recipientUserId,
          payload: input.payload,
          channel: 'email'
        }, 'email', headers, emailWebhookTimeoutMs);
      }

      const webhookUrl = resolveWebhookUrl(input.payload);
      if (!webhookUrl) {
        return { ok: false, failureCode: 'payload_schema_error', message: 'missing or invalid webhookUrl in payload' };
      }

      return dispatchWebhook(fetchImpl, webhookUrl, {
        eventType: input.eventType,
        recipientUserId: input.recipientUserId,
        payload: toWebhookPayload(input.payload)
      }, 'webhook', undefined, webhookTimeoutMs);
    }
  };
}
