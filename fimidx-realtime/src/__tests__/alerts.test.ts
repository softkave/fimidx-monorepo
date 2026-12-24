import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { startTestNode, type TestNode } from "./helpers.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const runbookPath = path.resolve(packageRoot, "../notes/impls/realtime-operations.md");

interface AlertRule {
  alert: string;
  expr: string;
  for?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

const doc = parse(readFileSync(path.join(packageRoot, "ops/alerts.yml"), "utf8")) as {
  groups: { name: string; rules: AlertRule[] }[];
};
const rules = doc.groups.flatMap((group) => group.rules);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      return entry === "__tests__" ? [] : sourceFiles(full);
    }
    return full.endsWith(".ts") ? [full] : [];
  });
}

/** Every metric the code can emit, with the label values it can emit them with. */
function emittedMetrics() {
  const counters = new Map<string, Map<string, Set<string> | null>>();
  const gauges = new Set<string>();
  for (const file of sourceFiles(path.join(packageRoot, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\.gauge\(\s*"(realtime_[a-z_]+)"/g)) gauges.add(match[1]!);
    for (const match of text.matchAll(/\binc\(\s*"(realtime_[a-z_]+)"\s*(?:,\s*\{([^}]*)\})?/g)) {
      const labels = counters.get(match[1]!) ?? new Map<string, Set<string> | null>();
      counters.set(match[1]!, labels);
      for (const part of (match[2] ?? "").split(",")) {
        const [rawKey, ...rest] = part.split(":");
        const key = rawKey?.trim();
        if (!key) continue;
        const expression = rest.join(":");
        const values = [...expression.matchAll(/"([^"$`{}]+)"/g)].map((m) => m[1]!);
        // Shorthand ({ reason }) and computed values have no literal to check.
        const dynamic = !rest.length || /[`$]/.test(expression) || !values.length;
        const known = labels.get(key);
        if (dynamic || known === null) labels.set(key, null);
        else labels.set(key, new Set([...(known ?? []), ...values]));
      }
    }
  }
  for (const name of [
    "realtime_event_loop_lag_seconds",
    "realtime_process_heap_bytes",
    "realtime_process_rss_bytes",
  ]) {
    gauges.add(name);
  }
  return { counters, gauges };
}

const emitted = emittedMetrics();
const known = new Set([...emitted.counters.keys(), ...emitted.gauges]);

function metricsIn(expr: string) {
  return [...new Set([...expr.matchAll(/\brealtime_[a-z_]+/g)].map((m) => m[0]))];
}

function slug(heading: string) {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .replace(/ /g, "-");
}

describe("realtime alert rules", () => {
  let node: TestNode;
  let rendered: string;

  beforeAll(async () => {
    node = await startTestNode();
    rendered = await (await fetch(`${node.adminUrl}/metrics`)).text();
  });

  afterAll(async () => {
    await node?.close();
  });

  it("has uniquely named rules with a severity, summary and runbook", () => {
    expect(rules.length).toBeGreaterThan(15);
    const names = rules.map((rule) => rule.alert);
    expect(new Set(names).size).toBe(names.length);
    for (const rule of rules) {
      expect(["page", "ticket", "info"], rule.alert).toContain(rule.labels?.severity);
      expect(rule.annotations?.summary, rule.alert).toBeTruthy();
      expect(rule.annotations?.runbook, rule.alert).toMatch(
        /^notes\/impls\/realtime-operations\.md#[a-z0-9-]+$/
      );
      expect(rule.expr.trim(), rule.alert).not.toBe("");
    }
  });

  it("only references metrics the code emits", () => {
    for (const rule of rules) {
      for (const metric of metricsIn(rule.expr)) {
        expect(known.has(metric), `${rule.alert}: ${metric} is not emitted`).toBe(true);
      }
    }
  });

  it("applies rate() and increase() to counters and plain comparisons to gauges", () => {
    for (const rule of rules) {
      for (const match of rule.expr.matchAll(/\b(rate|increase)\(\s*(realtime_[a-z_]+)/g)) {
        expect(emitted.counters.has(match[2]!), `${rule.alert}: ${match[2]} isn't a counter`).toBe(true);
      }

      for (const metric of metricsIn(rule.expr)) {
        if (!emitted.gauges.has(metric)) continue;
        expect(
          new RegExp(`(rate|increase)\\(\\s*${metric}`).test(rule.expr),
          `${rule.alert}: ${metric} is a gauge`
        ).toBe(false);
      }
    }
  });

  it("selects and groups only by labels the metrics carry", () => {
    for (const rule of rules) {
      for (const match of rule.expr.matchAll(/\b(realtime_[a-z_]+)\{([^}]*)\}/g)) {
        const labels = emitted.counters.get(match[1]!);
        expect(labels, `${rule.alert}: ${match[1]}`).toBeTruthy();
        for (const matcher of match[2]!.matchAll(/(\w+)\s*(=~|!~|!=|=)\s*"([^"]*)"/g)) {
          const [, label, op, value] = matcher;
          expect(labels!.has(label!), `${rule.alert}: ${match[1]} has no label ${label}`).toBe(true);
          const allowed = labels!.get(label!);
          if (!allowed || op === "!=" || op === "!~") continue;
          for (const alternative of op === "=~" ? value!.split("|") : [value!]) {
            expect(
              allowed.has(alternative),
              `${rule.alert}: ${match[1]}{${label}="${alternative}"} is never emitted`
            ).toBe(true);
          }
        }
      }

      const metrics = metricsIn(rule.expr);
      for (const match of rule.expr.matchAll(/\bby\s*\(([^)]*)\)/g)) {
        for (const label of match[1]!.split(",").map((l) => l.trim())) {
          if (["instance", "job"].includes(label)) continue;
          for (const metric of metrics) {
            const labels = emitted.counters.get(metric);
            if (labels) expect(labels.has(label), `${rule.alert}: ${metric} has no label ${label}`).toBe(true);
          }
        }
      }
    }
  });

  it("only uses {{ $labels }} that the expression keeps", () => {
    for (const rule of rules) {
      const grouped = [...rule.expr.matchAll(/\bby\s*\(([^)]*)\)/g)].flatMap((m) =>
        m[1]!.split(",").map((l) => l.trim())
      );
      const aggregated = /\b(sum|count|max|min|avg)\s*(by\s*\([^)]*\))?\s*\(/.test(rule.expr);
      const text = JSON.stringify(rule.annotations);
      for (const match of text.matchAll(/\$labels\.(\w+)/g)) {
        const label = match[1]!;
        // `up`/gauge selectors keep instance and job; aggregates keep only their groups.
        const keeps = grouped.includes(label) || (!aggregated && ["instance", "job"].includes(label));
        expect(keeps, `${rule.alert}: $labels.${label} is lost by the expression`).toBe(true);
      }
    }
  });

  it("links runbook sections that exist", () => {
    const headings = readFileSync(runbookPath, "utf8")
      .split("\n")
      .filter((line) => /^#{1,4} /.test(line))
      .map((line) => slug(line.replace(/^#+ /, "")));
    for (const rule of rules) {
      const anchor = rule.annotations!.runbook!.split("#")[1]!;
      expect(headings, `${rule.alert}: missing section ${anchor}`).toContain(anchor);
    }
  });

  it("references gauges a running node exports", () => {
    for (const rule of rules) {
      for (const metric of metricsIn(rule.expr)) {
        if (!emitted.gauges.has(metric)) continue;
        expect(rendered, `${rule.alert}: ${metric}`).toContain(`\n${metric} `);
      }
    }
  });
});
