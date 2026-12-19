import type { NextFunction, Request, Response } from 'express';
import { Logger } from '@nestjs/common';

const logger = new Logger('HttpTiming');
const buckets = new Map<
  string,
  { durations: number[]; errors: number; count: number }
>();
let timer: NodeJS.Timeout | undefined;

export function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return { p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99) };
}

// 仅记录路由模板，避免日志出现原始路径、查询参数、用户标识或请求体。
export function httpTiming(req: Request, res: Response, next: NextFunction) {
  const start = performance.now();
  res.once('close', () => {
    const path: unknown = req.route?.path;
    if (typeof path !== 'string') return;
    const key = req.method + ' ' + path;
    const bucket = buckets.get(key) ?? {
      durations: [] as number[],
      errors: 0,
      count: 0,
    };
    buckets.set(key, bucket);
    bucket.durations[bucket.count++ % 2048] = Math.round(
      performance.now() - start,
    );
    if (!res.writableFinished || res.statusCode >= 500) bucket.errors++;
    timer ??= setTimeout(() => {
      for (const [route, { durations, errors, count }] of buckets) {
        logger.log(
          JSON.stringify({
            route,
            count,
            errors,
            samples: durations.length,
            ...percentiles(durations),
          }),
        );
      }
      buckets.clear();
      timer = undefined;
    }, 60000).unref();
  });
  next();
}
