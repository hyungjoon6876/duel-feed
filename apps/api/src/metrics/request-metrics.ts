/**
 * HTTP request metrics recording helper.
 *
 * Provides a single function that updates both the `http_requests_total`
 * counter and the `http_request_duration_ms` summary in one call.
 */

import type { MetricsRegistry } from './prometheus.ts';

/**
 * Record an HTTP request completing.
 *
 * Call this once per request, after the response status code and
 * timing are known.
 */
export function recordRequest(
  registry: MetricsRegistry,
  method: string,
  route: string,
  status: number,
  durationMs: number,
): void {
  registry.counter('http_requests_total', { method, route, status: String(status) });
  registry.observe('http_request_duration_ms', { method, route }, durationMs);
}

/**
 * Register the HTTP metric definitions with HELP / TYPE metadata.
 * Call once at startup.
 */
export function registerHttpMetrics(registry: MetricsRegistry): void {
  registry.registerCounter('http_requests_total', 'Total HTTP requests');
  registry.registerSummary('http_request_duration_ms', 'HTTP request duration in milliseconds', {
    quantiles: [0.5, 0.95, 0.99],
  });
}
