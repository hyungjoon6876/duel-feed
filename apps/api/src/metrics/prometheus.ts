/**
 * Lightweight Prometheus metrics registry.
 *
 * Supports Counter, Gauge, and Summary metric types with label dimensions.
 * No external dependencies -- values are kept in memory and serialised
 * to the Prometheus text exposition format via `toPrometheusText()`.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Serialise a labels object to `{k1="v1",k2="v2"}` or empty string. */
function serializeLabels(labels: Record<string, string>): string {
  const keys = Object.keys(labels);
  if (keys.length === 0) return '';
  const pairs = keys
    .sort()
    .map((k) => `${k}="${escapeLabel(labels[k])}"`)
    .join(',');
  return `{${pairs}}`;
}

/** Escape special characters inside a Prometheus label value. */
function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** Compute a given quantile from an array of *unsorted* numbers. */
function computeQuantile(values: number[], quantile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1));
  return sorted[index];
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** Maximum number of observation values stored per summary series. */
const DEFAULT_SUMMARY_MAX_AGE = 5000;

export interface SummaryOptions {
  /** Quantiles to report (default: [0.5, 0.95, 0.99]). */
  quantiles?: number[];
  /** Maximum observations to keep per label set (default: 5000). */
  maxAge?: number;
}

export class MetricsRegistry {
  // name -> labelKey -> value
  private counters = new Map<string, Map<string, number>>();
  // name -> labelKey -> value
  private gauges = new Map<string, Map<string, number>>();
  // name -> labelKey -> observations[]
  private summaries = new Map<string, Map<string, number[]>>();

  // metadata per metric name
  private helpText = new Map<string, string>();
  private typeText = new Map<string, 'counter' | 'gauge' | 'summary'>();
  private summaryOpts = new Map<string, Required<SummaryOptions>>();

  // ------------------------------------------------------------------
  // Registration helpers (optional but recommended for HELP / TYPE)
  // ------------------------------------------------------------------

  registerCounter(name: string, help: string): void {
    this.helpText.set(name, help);
    this.typeText.set(name, 'counter');
  }

  registerGauge(name: string, help: string): void {
    this.helpText.set(name, help);
    this.typeText.set(name, 'gauge');
  }

  registerSummary(name: string, help: string, opts?: SummaryOptions): void {
    this.helpText.set(name, help);
    this.typeText.set(name, 'summary');
    this.summaryOpts.set(name, {
      quantiles: opts?.quantiles ?? [0.5, 0.95, 0.99],
      maxAge: opts?.maxAge ?? DEFAULT_SUMMARY_MAX_AGE,
    });
  }

  // ------------------------------------------------------------------
  // Mutation
  // ------------------------------------------------------------------

  /** Increment a counter by 1. */
  counter(name: string, labels: Record<string, string> = {}): void {
    const key = serializeLabels(labels);
    let series = this.counters.get(name);
    if (!series) {
      series = new Map();
      this.counters.set(name, series);
    }
    series.set(key, (series.get(key) ?? 0) + 1);
    // Auto-register type if not already known
    if (!this.typeText.has(name)) this.typeText.set(name, 'counter');
  }

  /** Set a gauge to an absolute value.  Passing `undefined` value increments by 1. */
  gauge(name: string, labels: Record<string, string> = {}, value?: number): void {
    const key = serializeLabels(labels);
    let series = this.gauges.get(name);
    if (!series) {
      series = new Map();
      this.gauges.set(name, series);
    }
    if (value === undefined) {
      series.set(key, (series.get(key) ?? 0) + 1);
    } else {
      series.set(key, value);
    }
    if (!this.typeText.has(name)) this.typeText.set(name, 'gauge');
  }

  /** Increment a gauge by a delta (positive or negative). */
  gaugeInc(name: string, labels: Record<string, string> = {}, delta = 1): void {
    const key = serializeLabels(labels);
    let series = this.gauges.get(name);
    if (!series) {
      series = new Map();
      this.gauges.set(name, series);
    }
    series.set(key, (series.get(key) ?? 0) + delta);
    if (!this.typeText.has(name)) this.typeText.set(name, 'gauge');
  }

  /** Record an observation value for a summary metric. */
  observe(name: string, labels: Record<string, string> = {}, value: number): void {
    const key = serializeLabels(labels);
    let series = this.summaries.get(name);
    if (!series) {
      series = new Map();
      this.summaries.set(name, series);
    }
    let observations = series.get(key);
    if (!observations) {
      observations = [];
      series.set(key, observations);
    }
    const maxAge = this.summaryOpts.get(name)?.maxAge ?? DEFAULT_SUMMARY_MAX_AGE;
    observations.push(value);
    if (observations.length > maxAge) {
      // evict oldest half to amortise cost
      const half = Math.floor(maxAge / 2);
      observations.splice(0, observations.length - half);
    }
    if (!this.typeText.has(name)) this.typeText.set(name, 'summary');
  }

  // ------------------------------------------------------------------
  // Read helpers (useful for testing / programmatic access)
  // ------------------------------------------------------------------

  getCounter(name: string, labels: Record<string, string> = {}): number {
    return this.counters.get(name)?.get(serializeLabels(labels)) ?? 0;
  }

  getGauge(name: string, labels: Record<string, string> = {}): number {
    return this.gauges.get(name)?.get(serializeLabels(labels)) ?? 0;
  }

  getObservations(name: string, labels: Record<string, string> = {}): number[] {
    return this.summaries.get(name)?.get(serializeLabels(labels)) ?? [];
  }

  // ------------------------------------------------------------------
  // Serialisation
  // ------------------------------------------------------------------

  /** Produce Prometheus text exposition format (text/plain; version=0.0.4). */
  toPrometheusText(): string {
    const lines: string[] = [];
    const emitted = new Set<string>();

    const emitMeta = (name: string) => {
      if (emitted.has(name)) return;
      emitted.add(name);
      const help = this.helpText.get(name);
      const type = this.typeText.get(name);
      if (help) lines.push(`# HELP ${name} ${help}`);
      if (type) lines.push(`# TYPE ${name} ${type}`);
    };

    // Counters
    for (const [name, series] of this.counters) {
      emitMeta(name);
      for (const [labelKey, value] of series) {
        lines.push(`${name}${labelKey} ${value}`);
      }
    }

    // Gauges
    for (const [name, series] of this.gauges) {
      emitMeta(name);
      for (const [labelKey, value] of series) {
        lines.push(`${name}${labelKey} ${value}`);
      }
    }

    // Summaries
    for (const [name, series] of this.summaries) {
      emitMeta(name);
      const quantiles = this.summaryOpts.get(name)?.quantiles ?? [0.5, 0.95, 0.99];
      for (const [labelKey, observations] of series) {
        const count = observations.length;
        const sum = observations.reduce((a, b) => a + b, 0);
        // Strip outer braces from labelKey so we can merge with quantile label
        const baseLabelInner = labelKey.startsWith('{') ? labelKey.slice(1, -1) : '';
        for (const q of quantiles) {
          const qLabel = `quantile="${q}"`;
          const merged = baseLabelInner ? `${baseLabelInner},${qLabel}` : qLabel;
          lines.push(`${name}{${merged}} ${computeQuantile(observations, q)}`);
        }
        lines.push(`${name}_sum${labelKey} ${sum}`);
        lines.push(`${name}_count${labelKey} ${count}`);
      }
    }

    // Ensure trailing newline per spec
    if (lines.length > 0) lines.push('');
    return lines.join('\n');
  }

  /** Reset all metrics (useful for testing). */
  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.summaries.clear();
    this.helpText.clear();
    this.typeText.clear();
    this.summaryOpts.clear();
  }
}

// ---------------------------------------------------------------------------
// Singleton for the API process
// ---------------------------------------------------------------------------

export const registry = new MetricsRegistry();
