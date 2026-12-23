import { Fault } from "../core/store.js";

// Supplement per-IP limits with an instance-wide per-nickname window. Bound
// storage; a full window fails closed rather than displacing existing counters.
export function loginWindow(now = Date.now) {
  const counts = new Map<string, number>();
  let reset = now() + 60000;
  return (nickname: string) => {
    const time = now();
    if (time >= reset) {
      counts.clear();
      reset = time + 60000;
    }
    const key = nickname.trim().toLowerCase();
    const count = counts.get(key) ?? 0;
    if (count >= 10 || (!count && counts.size >= 10000))
      throw new Fault(429, "Too many attempts; please wait a minute");
    counts.set(key, count + 1);
  };
}

export function perMinute(max: number) {
  return { config: { rateLimit: { max, timeWindow: 60000 } } };
}
