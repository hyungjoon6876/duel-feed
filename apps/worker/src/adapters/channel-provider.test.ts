import test from 'node:test';
import assert from 'node:assert/strict';
import { createChannelProvider } from './channel-provider.ts';

test('in_app dispatch is acknowledged immediately', async () => {
  const provider = createChannelProvider(async () => {
    throw new Error('fetch should not be called');
  });

  const result = await provider.dispatch({
    channel: 'in_app',
    recipientUserId: 'user-1',
    payload: {},
    eventType: 'report_decision'
  });

  assert.deepEqual(result, { ok: true });
});

test('in_app/email dispatch rejects missing recipientUserId', async () => {
  const provider = createChannelProvider(async () => ({
    ok: true,
    status: 200,
    async text() {
      return '';
    }
  }));

  const inApp = await provider.dispatch({
    channel: 'in_app',
    recipientUserId: null,
    payload: {},
    eventType: 'report_decision'
  });

  assert.deepEqual(inApp, {
    ok: false,
    failureCode: 'invalid_recipient',
    message: 'recipientUserId is required for in_app/email channel'
  });

  const email = await provider.dispatch({
    channel: 'email',
    recipientUserId: '',
    payload: {},
    eventType: 'report_decision'
  });

  assert.deepEqual(email, {
    ok: false,
    failureCode: 'invalid_recipient',
    message: 'recipientUserId is required for in_app/email channel'
  });
});

test('webhook dispatch rejects missing or invalid webhookUrl payload', async () => {
  const provider = createChannelProvider(async () => ({
    ok: true,
    status: 200,
    async text() {
      return '';
    }
  }));

  const missing = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: null,
    payload: {},
    eventType: 'legal_request_updated'
  });

  assert.deepEqual(missing, {
    ok: false,
    failureCode: 'payload_schema_error',
    message: 'missing or invalid webhookUrl in payload'
  });

  const invalid = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: null,
    payload: { webhookUrl: 'javascript:alert(1)' },
    eventType: 'legal_request_updated'
  });

  assert.deepEqual(invalid, {
    ok: false,
    failureCode: 'payload_schema_error',
    message: 'missing or invalid webhookUrl in payload'
  });
});

test('webhook dispatch maps 5xx to retryable failure', async () => {
  const provider = createChannelProvider(async () => ({
    ok: false,
    status: 503,
    async text() {
      return 'down';
    }
  }));

  const result = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: 'user-2',
    payload: { webhookUrl: 'https://example.com/hook' },
    eventType: 'account_suspended'
  });

  assert.deepEqual(result, {
    ok: false,
    failureCode: 'webhook_5xx',
    message: 'webhook returned 503: down'
  });
});

test('webhook dispatch includes retry-after hint on provider 429', async () => {
  const provider = createChannelProvider(async () => ({
    ok: false,
    status: 429,
    headers: {
      get(name: string) {
        return name.toLowerCase() === 'retry-after' ? '30' : null;
      }
    },
    async text() {
      return 'rate limited';
    }
  }));

  const result = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: 'user-2',
    payload: { webhookUrl: 'https://example.com/hook' },
    eventType: 'account_suspended'
  });

  assert.deepEqual(result, {
    ok: false,
    failureCode: 'provider_429',
    message: 'webhook returned 429 (retry-after: 30): rate limited',
    retryAfterMs: 30_000
  });
});

test('webhook dispatch parses HTTP-date retry-after on provider 429', async () => {
  const retryAt = new Date(Date.now() + 45_000).toUTCString();
  const provider = createChannelProvider(async () => ({
    ok: false,
    status: 429,
    headers: {
      get(name: string) {
        return name.toLowerCase() === 'retry-after' ? retryAt : null;
      }
    },
    async text() {
      return 'slow down';
    }
  }));

  const result = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: 'user-2',
    payload: { webhookUrl: 'https://example.com/hook' },
    eventType: 'account_suspended'
  });

  assert.equal(result.ok, false);
  assert.equal(result.failureCode, 'provider_429');
  assert.match(result.message, /retry-after:/);
  assert.equal(typeof result.retryAfterMs, 'number');
  assert.ok((result.retryAfterMs ?? 0) >= 0);
  assert.ok((result.retryAfterMs ?? 0) <= 45_000);
});

test('webhook dispatch strips transport-only webhookUrl from forwarded payload', async () => {
  let capturedBody = '';
  const provider = createChannelProvider(async (_url, init) => {
    capturedBody = init?.body ?? '';
    return {
      ok: true,
      status: 200,
      async text() {
        return '';
      }
    };
  });

  const result = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: 'user-3',
    payload: {
      webhookUrl: 'https://example.com/hook',
      message: 'hello',
      severity: 'info'
    },
    eventType: 'notification_created'
  });

  assert.deepEqual(result, { ok: true });
  assert.notEqual(capturedBody.length, 0);

  const parsed = JSON.parse(capturedBody) as { payload: Record<string, unknown> };
  assert.deepEqual(parsed.payload, {
    message: 'hello',
    severity: 'info'
  });
});

test('webhook dispatch forwards AbortSignal timeout when configured', async () => {
  let capturedSignal: AbortSignal | undefined;
  const provider = createChannelProvider(
    async (_url, init) => {
      capturedSignal = init?.signal;
      return {
        ok: true,
        status: 200,
        async text() {
          return '';
        }
      };
    },
    { webhookTimeoutMs: 2_000 }
  );

  const result = await provider.dispatch({
    channel: 'webhook',
    recipientUserId: null,
    payload: { webhookUrl: 'https://example.com/hook', message: 'hello' },
    eventType: 'notification_created'
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(typeof capturedSignal?.aborted, 'boolean');
});

test('email dispatch returns not configured error without EMAIL_WEBHOOK_URL', async () => {
  const provider = createChannelProvider(async () => ({
    ok: true,
    status: 200,
    async text() {
      return '';
    }
  }));

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-5',
    payload: { subject: 'hello' },
    eventType: 'report_decision'
  });

  assert.deepEqual(result, {
    ok: false,
    failureCode: 'template_render_error',
    message: 'email provider is not configured yet'
  });
});

test('email dispatch uses configured emailWebhookUrl', async () => {
  let capturedUrl = '';
  let capturedBody = '';
  let capturedAuthHeader: string | undefined;
  const provider = createChannelProvider(
    async (url, init) => {
      capturedUrl = url;
      capturedBody = init?.body ?? '';
      capturedAuthHeader = init?.headers?.authorization;
      return {
        ok: true,
        status: 200,
        async text() {
          return '';
        }
      };
    },
    { emailWebhookUrl: 'https://email.example.com/send' }
  );

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-6',
    payload: { subject: 'Notice', body: 'hello' },
    eventType: 'legal_request_updated'
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(capturedUrl, 'https://email.example.com/send');

  const parsed = JSON.parse(capturedBody) as {
    channel: string;
    eventType: string;
    recipientUserId: string;
    payload: Record<string, unknown>;
  };
  assert.equal(parsed.channel, 'email');
  assert.equal(parsed.eventType, 'legal_request_updated');
  assert.equal(parsed.recipientUserId, 'user-6');
  assert.deepEqual(parsed.payload, { subject: 'Notice', body: 'hello' });
  assert.equal(capturedAuthHeader, undefined);
});

test('email dispatch sends bearer token when configured', async () => {
  let capturedAuthHeader: string | undefined;
  const provider = createChannelProvider(
    async (_url, init) => {
      capturedAuthHeader = init?.headers?.authorization;
      return {
        ok: true,
        status: 200,
        async text() {
          return '';
        }
      };
    },
    {
      emailWebhookUrl: 'https://email.example.com/send',
      emailWebhookAuthToken: 'super-secret-token'
    }
  );

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-7',
    payload: { subject: 'Auth test' },
    eventType: 'report_decision'
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(capturedAuthHeader, 'Bearer super-secret-token');
});

test('email dispatch maps timeout errors to smtp_timeout', async () => {
  const provider = createChannelProvider(
    async () => {
      const error = new Error('request timed out');
      error.name = 'TimeoutError';
      throw error;
    },
    {
      emailWebhookUrl: 'https://email.example.com/send',
      emailWebhookTimeoutMs: 1_500
    }
  );

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-8',
    payload: { subject: 'Timeout test' },
    eventType: 'report_decision'
  });

  assert.deepEqual(result, {
    ok: false,
    failureCode: 'smtp_timeout',
    message: 'request timed out'
  });
});

test('email dispatch maps provider 429 with retry-after metadata', async () => {
  const provider = createChannelProvider(
    async () => ({
      ok: false,
      status: 429,
      headers: {
        get(name: string) {
          return name.toLowerCase() === 'retry-after' ? '15' : null;
        }
      },
      async text() {
        return 'mail provider throttled';
      }
    }),
    {
      emailWebhookUrl: 'https://email.example.com/send'
    }
  );

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-8',
    payload: { subject: 'Throttle test' },
    eventType: 'report_decision'
  });

  assert.deepEqual(result, {
    ok: false,
    failureCode: 'provider_429',
    message: 'email webhook returned 429 (retry-after: 15): mail provider throttled',
    retryAfterMs: 15_000
  });
});

test('email dispatch forwards AbortSignal timeout when configured', async () => {
  let capturedSignal: AbortSignal | undefined;
  const provider = createChannelProvider(
    async (_url, init) => {
      capturedSignal = init?.signal;
      return {
        ok: true,
        status: 200,
        async text() {
          return '';
        }
      };
    },
    {
      emailWebhookUrl: 'https://email.example.com/send',
      emailWebhookTimeoutMs: 1_500
    }
  );

  const result = await provider.dispatch({
    channel: 'email',
    recipientUserId: 'user-9',
    payload: { subject: 'Signal test' },
    eventType: 'report_decision'
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(typeof capturedSignal?.aborted, 'boolean');
});
