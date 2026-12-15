export type MetricLabels = Readonly<Record<string, string>>;

const ALLOWED_LABEL_KEYS = new Set(["role", "connector", "status", "outcome", "route"]);

function validateLabels(labels: MetricLabels): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  for (const [key, value] of entries) {
    if (!ALLOWED_LABEL_KEYS.has(key)) {
      throw new Error(`Unbounded metric label key rejected: ${key}`);
    }
    if (value.includes("@")) {
      throw new Error(`Metric label value must not contain '@': ${key}`);
    }
    if (value.length > 64) {
      throw new Error(`Metric label value too long: ${key}`);
    }
  }
  return entries.map(([k, v]) => `${k}="${v.replace(/"/g, '\\"')}"`).join(",");
}

export class MetricsRegistry {
  private readonly counters = new Map<string, Map<string, number>>();
  private readonly gauges = new Map<string, Map<string, number>>();

  incCounter(name: string, labels: MetricLabels = {}, delta = 1): void {
    const labelKey = validateLabels(labels);
    let series = this.counters.get(name);
    if (!series) {
      series = new Map();
      this.counters.set(name, series);
    }
    series.set(labelKey, (series.get(labelKey) ?? 0) + delta);
  }

  setGauge(name: string, value: number, labels: MetricLabels = {}): void {
    const labelKey = validateLabels(labels);
    let series = this.gauges.get(name);
    if (!series) {
      series = new Map();
      this.gauges.set(name, series);
    }
    series.set(labelKey, value);
  }

  renderPrometheus(): string {
    const lines: string[] = [];

    for (const [name, series] of this.counters) {
      lines.push(`# TYPE ${name} counter`);
      for (const [labelKey, value] of series) {
        lines.push(labelKey ? `${name}{${labelKey}} ${value}` : `${name} ${value}`);
      }
    }

    for (const [name, series] of this.gauges) {
      lines.push(`# TYPE ${name} gauge`);
      for (const [labelKey, value] of series) {
        lines.push(labelKey ? `${name}{${labelKey}} ${value}` : `${name} ${value}`);
      }
    }

    return lines.join("\n") + (lines.length > 0 ? "\n" : "");
  }
}
