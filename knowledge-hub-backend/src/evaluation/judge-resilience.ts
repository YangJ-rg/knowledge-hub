import { setTimeout as delay } from 'node:timers/promises';

export function setting(
  key: string,
  fallback: number,
  min: number,
  max: number,
) {
  const raw = process.env[key]?.trim();
  const value = Number(raw);
  return raw && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function judgePolicy() {
  return {
    timeoutMs: setting('EVAL_JUDGE_TIMEOUT_MS', 30000, 100, 120000),
    budgetMs: setting('EVAL_JUDGE_CASE_BUDGET_MS', 45000, 100, 180000),
    retries: setting('EVAL_JUDGE_MAX_RETRIES', 1, 0, 2),
    failureLimit: setting('EVAL_JUDGE_FAILURE_LIMIT', 3, 1, 20),
    cooldownMs: setting('EVAL_JUDGE_COOLDOWN_MS', 15000, 100, 120000),
  };
}

// 同一个 Nest 进程内并发运行的实验共享额度。超时的等待者必须从 FIFO 中移除。
export class JudgeSlots {
  private available = setting('EVAL_JUDGE_CONCURRENCY', 2, 1, 10);
  private readonly waiting = new Set<() => void>();

  acquire(ms: number): Promise<boolean> {
    if (ms <= 0) return Promise.resolve(false);
    if (this.available > 0) {
      this.available--;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const grant = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.waiting.delete(grant);
        resolve(false);
      }, ms);
      this.waiting.add(grant);
    });
  }

  release() {
    for (const next of this.waiting) {
      this.waiting.delete(next);
      next();
      return;
    }
    this.available++;
  }
}

export function retryAfterMs(value: string | null, now = Date.now()) {
  if (!value?.trim()) return 0;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : 0;
}

export const judgeStats = () => ({
  cases: 0,
  requests: 0,
  retries: 0,
  recovered: 0,
  incomplete: 0,
  timeouts: 0,
  rateLimited: 0,
  invalidResponses: 0,
  circuitSkipped: 0,
});
export type JudgeStats = ReturnType<typeof judgeStats>;

// 熔断仅作用于当前实验，防止鉴权异常或持续故障影响下一轮实验。
export class JudgeRun {
  readonly policy = judgePolicy();
  readonly stats = judgeStats();
  readonly errors = new Map<unknown, string>();
  private blocked = '';
  private resumeAt = 0;
  private failures = 0;
  private cooldownUntil = 0;
  private probing = false;
  constructor(private readonly slots: JudgeSlots) {}

  httpFailure(response: Response) {
    const status = response.status;
    if (status === 401 || status === 403)
      this.blocked = 'Judge HTTP ' + status + '，本轮已停止请求';
    if (status === 429) this.stats.rateLimited++;
    if (status === 429 || status === 503) {
      const wait = retryAfterMs(response.headers.get('retry-after'));
      this.resumeAt = Math.max(this.resumeAt, Date.now() + wait);
    }
  }

  // 退避不占用网络请求名额。获得名额后重新检查其他并发请求发出的限流信号。
  async request(
    deadline: number,
    attempt: number,
    send: (signal: AbortSignal) => Promise<Attempt>,
  ): Promise<Attempt> {
    if (
      attempt &&
      this.resumeAt < deadline &&
      !this.blocked &&
      this.cooldownUntil <= Date.now()
    ) {
      const backoff =
        250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 125);
      if (Date.now() + backoff >= deadline)
        return { issue: '单题预算不足，已停止重试', budgetExceeded: true };
      await delay(backoff);
    }
    while (true) {
      if (this.blocked || this.cooldownUntil > Date.now() || this.probing) {
        this.stats.circuitSkipped++;
        return { issue: this.blocked || 'Judge 服务连续失败，熔断保护中' };
      }
      const wait = this.resumeAt - Date.now();
      if (wait > 0) {
        if (this.resumeAt >= deadline)
          return {
            issue: 'Judge 服务要求的等待时间超过单题预算',
            budgetExceeded: true,
          };
        await delay(wait);
        continue;
      }
      if (!(await this.slots.acquire(deadline - Date.now()))) {
        this.stats.timeouts++;
        return { issue: 'Judge 排队超时' };
      }
      let probe = false;
      try {
        if (
          this.blocked ||
          this.resumeAt > Date.now() ||
          this.cooldownUntil > Date.now() ||
          this.probing
        )
          continue;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          this.stats.timeouts++;
          return { issue: 'Judge 单题超时' };
        }
        probe = this.cooldownUntil > 0;
        if (probe) this.probing = true;
        this.stats.requests++;
        if (attempt) this.stats.retries++;
        const signal = AbortSignal.timeout(
          Math.min(remaining, this.policy.timeoutMs),
        );
        let result: Attempt;
        try {
          result = await send(signal);
          signal.throwIfAborted();
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof Error && error.name === 'TimeoutError')
          ) {
            this.stats.timeouts++;
            result = { issue: 'Judge 请求超时', transient: true };
          } else if (error instanceof SyntaxError) {
            result = { issue: 'Judge 返回的 JSON 无效', invalid: true };
          } else result = { issue: 'Judge 请求失败', transient: true };
        }
        if (result.transient) {
          if (++this.failures >= this.policy.failureLimit)
            this.cooldownUntil = Date.now() + this.policy.cooldownMs;
        } else if (probe || !this.cooldownUntil) {
          this.failures = 0;
          this.cooldownUntil = 0;
        }
        return result;
      } finally {
        if (probe) this.probing = false;
        this.slots.release();
      }
    }
  }
}

export type Attempt = {
  issue: string;
  budgetExceeded?: boolean;
  transient?: boolean;
  invalid?: boolean;
  payload?: Record<string, unknown>;
};
