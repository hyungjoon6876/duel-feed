# Cycle 9: Notification Channel Provider (In-App / Email / Webhook)

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the stub `ChannelProvider` in the notification-delivery handler with real dispatch implementations for `in_app`, `email`, and `webhook` channels.

**Architecture:** Create a `RoutingChannelProvider` that delegates to channel-specific adapters based on `input.channel`. Each channel adapter implements a common `ChannelAdapter` interface. In-app notifications INSERT into a `user_notifications` table. Email dispatches via SMTP (nodemailer). Webhook dispatches via HTTP POST. All adapters are independently testable with fakes.

**Tech Stack:** TypeScript, node:test, nodemailer (to be added for email)

---

## Context for Implementer

### Key Files to Read First
- `apps/worker/src/handlers/notification-delivery-handler.ts` — defines `ChannelProvider` interface (lines 29-36), `NotificationFailureCode` type (lines 40-48), and handler logic
- `apps/worker/src/main.ts` — where to wire (currently stub at lines 117-123)
- `PLAN.md` lines 1996-2033 — Notification Delivery Queue spec (9.12)
- `PLAN.md` lines 2019-2021 — Retry classification by failure code
- `packages/db/prisma/schema.prisma` — check for `user_notifications` table schema (if exists)

### Interface Contract

```typescript
// From notification-delivery-handler.ts
export type ChannelDispatchResult =
  | { ok: true }
  | { ok: false; failureCode: NotificationFailureCode; message: string };

export interface ChannelProvider {
  dispatch(input: {
    channel: 'in_app' | 'email' | 'webhook';
    recipientUserId: string | null;
    payload: Record<string, unknown>;
    eventType: string;
  }): Promise<ChannelDispatchResult>;
}

export type NotificationFailureCode =
  | 'smtp_timeout'
  | 'webhook_5xx'
  | 'provider_429'
  | 'network_error'
  | 'invalid_recipient'
  | 'template_render_error'
  | 'payload_schema_error'
  | 'webhook_4xx';
```

### Channel Behavior Summary

| Channel | Action | Failure Codes |
|---------|--------|---------------|
| `in_app` | INSERT into `user_notifications` table | `invalid_recipient` (null recipientUserId), `network_error` (DB error) |
| `email` | Send via SMTP (nodemailer) | `smtp_timeout`, `invalid_recipient`, `template_render_error`, `network_error` |
| `webhook` | HTTP POST to configured URL from payload | `webhook_5xx`, `webhook_4xx`, `provider_429`, `network_error` |

### Test Command

```bash
cd apps/worker && node --import tsx --test src/**/*.test.ts
```

### Typecheck Command

```bash
cd /path/to/monorepo && npx tsc --noEmit -p apps/worker/tsconfig.json
```

---

### Task 1: Create ChannelAdapter interface + InAppChannelAdapter

**Files:**
- Create: `apps/worker/src/channels/channel-adapter.ts`
- Create: `apps/worker/src/channels/in-app-adapter.ts`
- Create: `apps/worker/src/channels/in-app-adapter.test.ts`

**Implementation:**

1. **Shared interface** (`channel-adapter.ts`):
   ```typescript
   import type { ChannelDispatchResult } from '../handlers/notification-delivery-handler.ts';

   export type ChannelDispatchInput = {
     recipientUserId: string | null;
     payload: Record<string, unknown>;
     eventType: string;
   };

   export interface ChannelAdapter {
     dispatch(input: ChannelDispatchInput): Promise<ChannelDispatchResult>;
   }
   ```

2. **InAppChannelAdapter** (`in-app-adapter.ts`):
   - Depends on `SqlExecutor`
   - Validates `recipientUserId` is not null (else `invalid_recipient`)
   - INSERTs into `user_notifications`:
     ```sql
     INSERT INTO user_notifications (user_id, event_type, payload, read)
     VALUES ($1, $2, $3::jsonb, false)
     ```
   - On success: `{ ok: true }`
   - On DB error: catch and return `{ ok: false, failureCode: 'network_error', message }`

**Tests (4 tests):**
1. `dispatch inserts notification for valid recipient`
2. `dispatch returns invalid_recipient when recipientUserId is null`
3. `dispatch returns network_error on DB failure`
4. `dispatch serializes payload as JSON`

---

### Task 2: Create WebhookChannelAdapter

**Files:**
- Create: `apps/worker/src/channels/webhook-adapter.ts`
- Create: `apps/worker/src/channels/webhook-adapter.test.ts`

**Implementation:**

`WebhookChannelAdapter`:
- Uses Node.js built-in `fetch` (no external dependency)
- Extracts webhook URL from `payload.webhookUrl` (string)
- If no `webhookUrl` in payload: return `{ ok: false, failureCode: 'payload_schema_error' }`
- POST to webhook URL with JSON body: `{ eventType, payload, timestamp }`
- Timeout: 15 seconds via `AbortSignal.timeout(15_000)`
- Map responses:
  - `2xx` -> `{ ok: true }`
  - `429` -> `provider_429`
  - `4xx` -> `webhook_4xx`
  - `5xx` -> `webhook_5xx`
  - Timeout/network error -> `network_error`

**Testing approach:** Inject a `fetchFn` dependency instead of using global `fetch`:

```typescript
type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export class WebhookChannelAdapter implements ChannelAdapter {
  constructor(private readonly fetchFn: FetchFn = globalThis.fetch) {}
}
```

**Tests (6 tests):**
1. `dispatch posts to webhookUrl from payload`
2. `dispatch returns payload_schema_error when no webhookUrl`
3. `dispatch returns ok on 2xx response`
4. `dispatch returns webhook_5xx on 500 response`
5. `dispatch returns webhook_4xx on 400 response`
6. `dispatch returns network_error on fetch failure`

---

### Task 3: Create EmailChannelAdapter (stub-ready)

**Files:**
- Create: `apps/worker/src/channels/email-adapter.ts`
- Create: `apps/worker/src/channels/email-adapter.test.ts`

**Implementation:**

Email is the most complex channel (needs SMTP config, template rendering). For this cycle, create a **structural adapter** that validates inputs and delegates to an injected transport:

```typescript
export type EmailTransport = {
  sendMail(opts: {
    to: string;
    subject: string;
    html: string;
  }): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
};

export class EmailChannelAdapter implements ChannelAdapter {
  constructor(private readonly transport: EmailTransport) {}

  async dispatch(input: ChannelDispatchInput): Promise<ChannelDispatchResult> {
    if (!input.recipientUserId) {
      return { ok: false, failureCode: 'invalid_recipient', message: 'recipientUserId required for email' };
    }
    // Extract email details from payload
    const email = input.payload.recipientEmail as string | undefined;
    if (!email) {
      return { ok: false, failureCode: 'invalid_recipient', message: 'no recipientEmail in payload' };
    }
    const subject = (input.payload.subject as string) ?? `Notification: ${input.eventType}`;
    const html = (input.payload.html as string) ?? JSON.stringify(input.payload);
    // Delegate to transport
    const result = await this.transport.sendMail({ to: email, subject, html });
    if (!result.ok) {
      const codeMap: Record<string, NotificationFailureCode> = {
        timeout: 'smtp_timeout',
        invalid_address: 'invalid_recipient',
        template_error: 'template_render_error'
      };
      return { ok: false, failureCode: codeMap[result.code] ?? 'network_error', message: result.message };
    }
    return { ok: true };
  }
}
```

This approach keeps nodemailer wiring for a future cycle while making the adapter fully testable now.

**Tests (5 tests):**
1. `dispatch sends email via transport`
2. `dispatch returns invalid_recipient when recipientUserId is null`
3. `dispatch returns invalid_recipient when no recipientEmail in payload`
4. `dispatch returns smtp_timeout on transport timeout`
5. `dispatch returns network_error on unknown transport error`

---

### Task 4: Create RoutingChannelProvider + wire into main.ts

**Files:**
- Create: `apps/worker/src/channels/routing-provider.ts`
- Create: `apps/worker/src/channels/routing-provider.test.ts`
- Modify: `apps/worker/src/main.ts`

**Implementation:**

1. **RoutingChannelProvider** — implements `ChannelProvider` from handler:
   ```typescript
   import type { ChannelProvider, ChannelDispatchResult } from '../handlers/notification-delivery-handler.ts';
   import type { ChannelAdapter } from './channel-adapter.ts';

   export class RoutingChannelProvider implements ChannelProvider {
     constructor(
       private readonly adapters: Record<'in_app' | 'email' | 'webhook', ChannelAdapter>
     ) {}

     async dispatch(input: {
       channel: 'in_app' | 'email' | 'webhook';
       recipientUserId: string | null;
       payload: Record<string, unknown>;
       eventType: string;
     }): Promise<ChannelDispatchResult> {
       const adapter = this.adapters[input.channel];
       return adapter.dispatch({
         recipientUserId: input.recipientUserId,
         payload: input.payload,
         eventType: input.eventType
       });
     }
   }
   ```

2. **Tests (3 tests):**
   - `routes in_app to in-app adapter`
   - `routes email to email adapter`
   - `routes webhook to webhook adapter`

3. **main.ts changes:**
   - Import `RoutingChannelProvider`, `InAppChannelAdapter`, `WebhookChannelAdapter`, `EmailChannelAdapter`
   - In `createNotificationDeps()`, replace stub channel:
     ```typescript
     function createNotificationDeps(db: SqlExecutor): NotificationHandlerDeps {
       const emailTransport: EmailTransport = {
         async sendMail(opts) {
           console.log(JSON.stringify({ level: 'warn', service: 'worker', msg: 'stub: email send', to: opts.to }));
           return { ok: true };
         }
       };

       const channel = new RoutingChannelProvider({
         in_app: new InAppChannelAdapter(db),
         email: new EmailChannelAdapter(emailTransport),
         webhook: new WebhookChannelAdapter()
       });

       return {
         events: new SqlNotificationEventAdapter(db),
         channel
       };
     }
     ```
   - Note: Only `emailTransport` remains as stub (SMTP wiring deferred)

4. **Update comment** to reflect remaining stubs:
   ```
   // --- Adapters (email SMTP transport remains stub) ---
   ```

---

### Verification:
- [x] All existing worker tests pass (`pnpm --filter @duel-feed/worker test`, 108/108 pass on 2026-03-10)
- [x] In-app adapter tests pass (covered in worker suite)
- [x] Webhook adapter tests pass (covered in worker suite)
- [x] Email adapter tests pass (covered in worker suite)
- [x] Routing provider tests pass (covered in worker suite)
- [x] Typecheck clean (`pnpm --filter @duel-feed/worker typecheck`)
- [x] `main.ts` uses real `RoutingChannelProvider` with real in-app + webhook adapters (`apps/worker/src/main.ts` via `createChannelProvider()`)
- [x] Only email SMTP transport remains as stub (`EMAIL_WEBHOOK_URL` bridge still used; nodemailer wiring deferred)
