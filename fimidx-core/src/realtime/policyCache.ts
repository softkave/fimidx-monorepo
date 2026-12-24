import { LRUCache } from "lru-cache";
import {
  type IRealtimeKey,
  type IRealtimeQuota,
  type IRealtimeRule,
  kEmptyRealtimeQuota,
  kRealtimeLimits,
} from "../definitions/realtime.js";

export interface RealtimePolicyLoader {
  /** All keys for a project, any status. */
  loadKeys(projectId: string): Promise<IRealtimeKey[]>;
  loadRules(projectId: string): Promise<IRealtimeRule[]>;
  /** Operator limits for the project; omit to use platform defaults only. */
  loadQuota?(projectId: string): Promise<IRealtimeQuota>;
}

interface ProjectPolicy {
  keys: IRealtimeKey[];
  rules: IRealtimeRule[];
  quota: IRealtimeQuota;
  loadedAt: number;
  generation: number;
}

/**
 * Per-node cache of project keys and rules. Entries expire after 30 seconds
 * and are dropped on control-channel invalidation and whenever the control
 * subscriber reconnects (it may have missed invalidations). Loads that fail
 * reject, and callers must deny access rather than fall back to stale data.
 */
export class RealtimePolicyCache {
  private readonly cache: LRUCache<string, ProjectPolicy>;
  private readonly inflight = new Map<string, Promise<ProjectPolicy>>();
  /** Bumped by invalidate/clear so in-flight loads can't repopulate stale data. */
  private generation = 0;
  private readonly projectGenerations = new Map<string, number>();

  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly loader: RealtimePolicyLoader,
    options: { ttlMs?: number; max?: number; now?: () => number } = {}
  ) {
    this.ttlMs = options.ttlMs ?? kRealtimeLimits.policyCacheTtlMs;
    this.now = options.now ?? Date.now;
    this.cache = new LRUCache<string, ProjectPolicy>({
      max: options.max ?? 10_000,
    });
  }

  private projectGeneration(projectId: string) {
    return this.generation + (this.projectGenerations.get(projectId) ?? 0);
  }

  private async load(projectId: string): Promise<ProjectPolicy> {
    const cached = this.cache.get(projectId);
    if (cached && this.now() - cached.loadedAt < this.ttlMs) {
      return cached;
    }

    const existing = this.inflight.get(projectId);
    if (existing) {
      return existing;
    }

    const generation = this.projectGeneration(projectId);
    const promise = (async () => {
      const [keys, rules, quota] = await Promise.all([
        this.loader.loadKeys(projectId),
        this.loader.loadRules(projectId),
        this.loader.loadQuota?.(projectId) ?? kEmptyRealtimeQuota,
      ]);
      const policy: ProjectPolicy = {
        keys,
        rules,
        quota,
        loadedAt: this.now(),
        generation,
      };
      if (this.projectGeneration(projectId) === generation) {
        this.cache.set(projectId, policy);
      }

      return policy;
    })().finally(() => {
      if (this.inflight.get(projectId) === promise) {
        this.inflight.delete(projectId);
      }
    });

    this.inflight.set(projectId, promise);
    return promise;
  }

  /** Returns the key only if it exists in this project and is active. */
  async getActiveKey(projectId: string, kid: string) {
    const { keys } = await this.load(projectId);
    return keys.find(
      (key) =>
        key.kid === kid && key.projectId === projectId && key.status === "active"
    );
  }

  async getActiveKeys(projectId: string) {
    const { keys } = await this.load(projectId);
    return keys.filter(
      (key) => key.projectId === projectId && key.status === "active"
    );
  }

  async getRules(projectId: string) {
    const { rules } = await this.load(projectId);
    return rules.filter((rule) => rule.projectId === projectId);
  }

  async getQuota(projectId: string) {
    const { quota } = await this.load(projectId);
    return quota;
  }

  invalidate(projectId: string) {
    this.projectGenerations.set(
      projectId,
      (this.projectGenerations.get(projectId) ?? 0) + 1
    );
    this.cache.delete(projectId);
    this.inflight.delete(projectId);
  }

  /** Drop everything, e.g. after the control subscriber reconnects. */
  clear() {
    this.generation += 1;
    this.projectGenerations.clear();
    this.cache.clear();
    this.inflight.clear();
  }
}
