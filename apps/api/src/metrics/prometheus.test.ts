import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MetricsRegistry } from './prometheus.ts';
import { recordRequest, registerHttpMetrics } from './request-metrics.ts';

describe('MetricsRegistry', () => {
  let reg: MetricsRegistry;

  beforeEach(() => {
    reg = new MetricsRegistry();
  });

  // -----------------------------------------------------------------
  // Counter
  // -----------------------------------------------------------------
  describe('counter', () => {
    it('starts at zero for unknown metrics', () => {
      assert.equal(reg.getCounter('unknown'), 0);
    });

    it('increments by one per call', () => {
      reg.counter('http_requests_total', { method: 'GET', route: '/health' });
      reg.counter('http_requests_total', { method: 'GET', route: '/health' });
      reg.counter('http_requests_total', { method: 'GET', route: '/health' });
      assert.equal(reg.getCounter('http_requests_total', { method: 'GET', route: '/health' }), 3);
    });

    it('tracks separate label sets independently', () => {
      reg.counter('http_requests_total', { method: 'GET', route: '/a' });
      reg.counter('http_requests_total', { method: 'POST', route: '/b' });
      reg.counter('http_requests_total', { method: 'POST', route: '/b' });
      assert.equal(reg.getCounter('http_requests_total', { method: 'GET', route: '/a' }), 1);
      assert.equal(reg.getCounter('http_requests_total', { method: 'POST', route: '/b' }), 2);
    });

    it('works with no labels', () => {
      reg.counter('auth_refresh_total');
      reg.counter('auth_refresh_total');
      assert.equal(reg.getCounter('auth_refresh_total'), 2);
    });

    it('exports counter in Prometheus text format', () => {
      reg.registerCounter('auth_refresh_total', 'Total auth refresh attempts');
      reg.counter('auth_refresh_total');
      reg.counter('auth_refresh_total');
      const text = reg.toPrometheusText();
      assert.ok(text.includes('# HELP auth_refresh_total Total auth refresh attempts'));
      assert.ok(text.includes('# TYPE auth_refresh_total counter'));
      assert.ok(text.includes('auth_refresh_total 2'));
    });
  });

  // -----------------------------------------------------------------
  // Gauge
  // -----------------------------------------------------------------
  describe('gauge', () => {
    it('starts at zero for unknown metrics', () => {
      assert.equal(reg.getGauge('unknown'), 0);
    });

    it('sets absolute value', () => {
      reg.gauge('duel_api_ready', {}, 1);
      assert.equal(reg.getGauge('duel_api_ready'), 1);
      reg.gauge('duel_api_ready', {}, 0);
      assert.equal(reg.getGauge('duel_api_ready'), 0);
    });

    it('increments by 1 when value is omitted', () => {
      reg.gauge('queue_waiting_jobs', { queue: 'eval' });
      reg.gauge('queue_waiting_jobs', { queue: 'eval' });
      assert.equal(reg.getGauge('queue_waiting_jobs', { queue: 'eval' }), 2);
    });

    it('gaugeInc adds a delta', () => {
      reg.gauge('report_open_total', { type: 'harassment' }, 10);
      reg.gaugeInc('report_open_total', { type: 'harassment' }, -3);
      assert.equal(reg.getGauge('report_open_total', { type: 'harassment' }), 7);
    });

    it('exports gauge in Prometheus text format', () => {
      reg.registerGauge('duel_api_ready', 'Whether API dependencies are configured');
      reg.gauge('duel_api_ready', {}, 1);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('# HELP duel_api_ready Whether API dependencies are configured'));
      assert.ok(text.includes('# TYPE duel_api_ready gauge'));
      assert.ok(text.includes('duel_api_ready 1'));
    });

    it('exports gauge with labels', () => {
      reg.gauge('queue_waiting_jobs', { queue: 'match-evaluation' }, 42);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('queue_waiting_jobs{queue="match-evaluation"} 42'));
    });
  });

  // -----------------------------------------------------------------
  // Summary
  // -----------------------------------------------------------------
  describe('summary / observe', () => {
    it('starts with empty observations for unknown metrics', () => {
      assert.deepEqual(reg.getObservations('unknown'), []);
    });

    it('records observations', () => {
      reg.observe('http_request_duration_ms', { method: 'GET', route: '/health' }, 12);
      reg.observe('http_request_duration_ms', { method: 'GET', route: '/health' }, 35);
      const obs = reg.getObservations('http_request_duration_ms', { method: 'GET', route: '/health' });
      assert.equal(obs.length, 2);
      assert.ok(obs.includes(12));
      assert.ok(obs.includes(35));
    });

    it('computes p50 correctly for odd-length arrays', () => {
      reg.registerSummary('latency', 'test', { quantiles: [0.5] });
      // Values: 1, 2, 3, 4, 5 -> p50 = 3
      for (const v of [5, 1, 3, 2, 4]) reg.observe('latency', {}, v);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('latency{quantile="0.5"} 3'));
    });

    it('computes p50 correctly for even-length arrays', () => {
      reg.registerSummary('latency', 'test', { quantiles: [0.5] });
      // Values: 10, 20, 30, 40 -> ceil(4 * 0.5) - 1 = 1 -> sorted[1] = 20
      for (const v of [40, 10, 30, 20]) reg.observe('latency', {}, v);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('latency{quantile="0.5"} 20'));
    });

    it('computes p95 and p99 for larger datasets', () => {
      reg.registerSummary('dur', 'test', { quantiles: [0.95, 0.99] });
      // 100 values: 1..100
      for (let i = 1; i <= 100; i++) reg.observe('dur', {}, i);
      const text = reg.toPrometheusText();
      // p95 -> ceil(100*0.95)-1 = 94 -> sorted[94] = 95
      assert.ok(text.includes('dur{quantile="0.95"} 95'));
      // p99 -> ceil(100*0.99)-1 = 98 -> sorted[98] = 99
      assert.ok(text.includes('dur{quantile="0.99"} 99'));
    });

    it('computes p50, p95, p99 with default quantiles', () => {
      reg.registerSummary('report_assignment_latency_ms', 'Assignment latency');
      for (let i = 1; i <= 100; i++) reg.observe('report_assignment_latency_ms', {}, i * 100);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('report_assignment_latency_ms{quantile="0.5"}'));
      assert.ok(text.includes('report_assignment_latency_ms{quantile="0.95"}'));
      assert.ok(text.includes('report_assignment_latency_ms{quantile="0.99"}'));
    });

    it('exports _sum and _count for summaries', () => {
      reg.registerSummary('dur', 'test', { quantiles: [0.5] });
      reg.observe('dur', {}, 10);
      reg.observe('dur', {}, 20);
      reg.observe('dur', {}, 30);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('dur_sum 60'));
      assert.ok(text.includes('dur_count 3'));
    });

    it('exports summary with labels — quantile label is merged', () => {
      reg.registerSummary('http_request_duration_ms', 'Request duration', { quantiles: [0.5] });
      reg.observe('http_request_duration_ms', { method: 'GET', route: '/api' }, 100);
      const text = reg.toPrometheusText();
      // Labels should be merged: method, quantile, route (sorted)
      assert.ok(text.includes('http_request_duration_ms{method="GET",route="/api",quantile="0.5"} 100'));
      assert.ok(text.includes('http_request_duration_ms_sum{method="GET",route="/api"} 100'));
      assert.ok(text.includes('http_request_duration_ms_count{method="GET",route="/api"} 1'));
    });

    it('evicts old observations when maxAge is exceeded', () => {
      reg.registerSummary('tiny', 'test', { quantiles: [0.5], maxAge: 10 });
      // Push 20 values -- only the last ~5 should survive (evicts to half = 5)
      for (let i = 1; i <= 20; i++) reg.observe('tiny', {}, i);
      const obs = reg.getObservations('tiny');
      assert.ok(obs.length <= 10, `Expected <= 10 observations, got ${obs.length}`);
      // The newest values should be present
      assert.ok(obs.includes(20));
    });
  });

  // -----------------------------------------------------------------
  // Label serialisation
  // -----------------------------------------------------------------
  describe('label serialisation', () => {
    it('sorts label keys alphabetically', () => {
      reg.counter('test_metric', { z: '1', a: '2', m: '3' });
      const text = reg.toPrometheusText();
      assert.ok(text.includes('test_metric{a="2",m="3",z="1"} 1'));
    });

    it('escapes backslash, double-quote, and newline in label values', () => {
      reg.counter('escaped', { path: '/a"b\\c\nd' });
      const text = reg.toPrometheusText();
      assert.ok(text.includes('escaped{path="/a\\"b\\\\c\\nd"} 1'));
    });

    it('handles empty labels as no braces', () => {
      reg.counter('bare_metric', {});
      const text = reg.toPrometheusText();
      assert.ok(text.includes('bare_metric 1'));
      assert.ok(!text.includes('bare_metric{'));
    });
  });

  // -----------------------------------------------------------------
  // Prometheus text format
  // -----------------------------------------------------------------
  describe('toPrometheusText', () => {
    it('returns empty string for empty registry', () => {
      assert.equal(reg.toPrometheusText(), '');
    });

    it('includes HELP and TYPE lines when registered', () => {
      reg.registerCounter('http_requests_total', 'Total HTTP requests');
      reg.counter('http_requests_total', { method: 'GET', route: '/health', status: '200' });
      const text = reg.toPrometheusText();
      const lines = text.split('\n');
      const helpIdx = lines.findIndex((l) => l.startsWith('# HELP http_requests_total'));
      const typeIdx = lines.findIndex((l) => l.startsWith('# TYPE http_requests_total'));
      const dataIdx = lines.findIndex((l) => l.startsWith('http_requests_total{'));
      assert.ok(helpIdx >= 0, 'HELP line should exist');
      assert.ok(typeIdx >= 0, 'TYPE line should exist');
      assert.ok(dataIdx >= 0, 'data line should exist');
      assert.ok(helpIdx < typeIdx, 'HELP should precede TYPE');
      assert.ok(typeIdx < dataIdx, 'TYPE should precede data');
    });

    it('ends with trailing newline when non-empty', () => {
      reg.counter('c');
      const text = reg.toPrometheusText();
      assert.ok(text.endsWith('\n'));
    });

    it('auto-assigns type when registering implicitly', () => {
      reg.counter('auto_counter');
      reg.gauge('auto_gauge', {}, 1);
      reg.observe('auto_summary', {}, 42);
      const text = reg.toPrometheusText();
      assert.ok(text.includes('# TYPE auto_counter counter'));
      assert.ok(text.includes('# TYPE auto_gauge gauge'));
      assert.ok(text.includes('# TYPE auto_summary summary'));
    });

    it('produces well-formed output for all metric types together', () => {
      reg.registerCounter('requests', 'Total requests');
      reg.registerGauge('api_ready', 'API readiness');
      reg.registerSummary('latency', 'Latency', { quantiles: [0.5, 0.99] });

      reg.counter('requests', { method: 'GET' });
      reg.counter('requests', { method: 'GET' });
      reg.counter('requests', { method: 'POST' });
      reg.gauge('api_ready', {}, 1);
      reg.observe('latency', {}, 10);
      reg.observe('latency', {}, 50);

      const text = reg.toPrometheusText();
      const lines = text.split('\n').filter((l) => l.length > 0);

      // Every non-comment line must match: metric_name{labels} value  or  metric_name value
      for (const line of lines) {
        if (line.startsWith('#')) continue;
        assert.match(line, /^[a-z_]+(\{[^}]*\})? -?\d+(\.\d+)?$/,
          `Line does not match Prometheus format: "${line}"`);
      }
    });
  });

  // -----------------------------------------------------------------
  // reset
  // -----------------------------------------------------------------
  describe('reset', () => {
    it('clears all metrics', () => {
      reg.counter('a');
      reg.gauge('b', {}, 5);
      reg.observe('c', {}, 42);
      reg.reset();
      assert.equal(reg.getCounter('a'), 0);
      assert.equal(reg.getGauge('b'), 0);
      assert.deepEqual(reg.getObservations('c'), []);
      assert.equal(reg.toPrometheusText(), '');
    });
  });

  // -----------------------------------------------------------------
  // recordRequest helper
  // -----------------------------------------------------------------
  describe('recordRequest', () => {
    it('increments http_requests_total and observes http_request_duration_ms', () => {
      registerHttpMetrics(reg);
      recordRequest(reg, 'GET', '/health', 200, 12.5);
      recordRequest(reg, 'GET', '/health', 200, 8.3);
      recordRequest(reg, 'POST', '/votes', 201, 45.0);

      assert.equal(
        reg.getCounter('http_requests_total', { method: 'GET', route: '/health', status: '200' }),
        2,
      );
      assert.equal(
        reg.getCounter('http_requests_total', { method: 'POST', route: '/votes', status: '201' }),
        1,
      );

      const getObs = reg.getObservations('http_request_duration_ms', { method: 'GET', route: '/health' });
      assert.equal(getObs.length, 2);
      assert.ok(getObs.includes(12.5));
      assert.ok(getObs.includes(8.3));

      const postObs = reg.getObservations('http_request_duration_ms', { method: 'POST', route: '/votes' });
      assert.deepEqual(postObs, [45.0]);
    });

    it('exports correct Prometheus text for HTTP metrics', () => {
      registerHttpMetrics(reg);
      recordRequest(reg, 'GET', '/health', 200, 10);
      recordRequest(reg, 'GET', '/health', 200, 20);

      const text = reg.toPrometheusText();
      assert.ok(text.includes('# TYPE http_requests_total counter'));
      assert.ok(text.includes('# TYPE http_request_duration_ms summary'));
      assert.ok(text.includes('http_requests_total{method="GET",route="/health",status="200"} 2'));
      assert.ok(text.includes('http_request_duration_ms{method="GET",route="/health",quantile="0.5"}'));
    });
  });
});
