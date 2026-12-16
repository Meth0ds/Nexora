import { performance } from "node:perf_hooks";
import { requireThat } from "./db.mjs";

// Per-process admission control for the two bounded resources (DB and signer).
// Production ingress must also enforce network-level quotas across replicas.
export function budget({
  burst,
  perMinute,
  maxSubjects,
  clock = () => performance.now(),
}) {
  const buckets = new Map();
  const interval = 60000 / perMinute;
  let nextSweep = 0;
  return function take(subject) {
    const time = clock();
    if (time >= nextSweep) {
      for (const [key, item] of buckets)
        if (time - item.at >= burst * interval) buckets.delete(key);
      nextSweep = time + 10000;
    }
    const prev = buckets.get(subject);
    requireThat(prev || buckets.size < maxSubjects, "rate_limited");
    const available = prev
      ? Math.min(burst, prev.left + (time - prev.at) / interval)
      : burst;
    requireThat(available >= 1, "rate_limited");
    buckets.set(subject, { at: time, left: available - 1 });
  };
}
