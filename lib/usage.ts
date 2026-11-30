import { sheet } from "./sheet";

// Tracks Places API call volume per UTC month so we can enforce a hard
// cost cap in /api/places. Counter resets automatically on the first
// of each month: the current "YYYY-MM" is the row key in the Sheet's
// Usage tab, and a missing row means zero calls.
//
// The count lives in memory while the dev server runs, so the 49 calls
// in a scan don't each wait on the Sheet. New calls are sent to the
// Sheet in one batch a couple of seconds after the last one.

// Per Google Maps Platform pricing list (Places API New, Text Search):
//
//   Pro tier — 5,000 free/mo, then $32/1k
//     Triggered by field mask: id, displayName, formattedAddress, location
//     i.e. our default scan and resolve calls.
//
//   Enterprise + Atmosphere tier — 1,000 free/mo, then $40/1k
//     Triggered by adding `rating` / `userRatingCount` to the field mask
//     i.e. the admin business-picker call (includeRatings=true).
//
// Cap math uses the first paid tier; if you ever push past 100k Pro or
// 100k Enterprise+Atmosphere calls in a month you'll want to revisit
// these constants — Google's higher-volume tiers are cheaper.
const PRO_FREE = 5_000;
const PRO_RATE_PER_CALL = 32 / 1000;
const ENTERPRISE_ATMOSPHERE_FREE = 1_000;
const ENTERPRISE_ATMOSPHERE_RATE_PER_CALL = 40 / 1000;

type Usage = {
  month: string; // "YYYY-MM" UTC
  proCalls: number;
  enterpriseAtmosphereCalls: number;
  lastUpdated: string;
};

function currentMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function freshUsage(): Usage {
  return {
    month: currentMonth(),
    proCalls: 0,
    enterpriseAtmosphereCalls: 0,
    lastUpdated: new Date().toISOString(),
  };
}

type SheetUsage = {
  month: string;
  proCalls: number;
  enterpriseCalls: number;
  lastUpdated: string;
};

type UsageCache = {
  usage: Usage;
  unsentPro: number;
  unsentEnterprise: number;
  timer: ReturnType<typeof setTimeout> | null;
};

// Kept on globalThis so a dev-server hot reload doesn't drop the count.
const store = globalThis as typeof globalThis & {
  __geomapUsage?: UsageCache;
  __geomapUsageLoading?: Promise<UsageCache>;
};

const FLUSH_AFTER_MS = 2000;

async function loadCache(): Promise<UsageCache> {
  const month = currentMonth();
  const cached = store.__geomapUsage;
  if (cached && cached.usage.month === month) return cached;
  if (!store.__geomapUsageLoading) {
    store.__geomapUsageLoading = (async () => {
      // Throws if the Sheet can't be reached; /api/places then fails closed.
      const { usage } = await sheet<{ usage: SheetUsage | null }>("getUsage", {
        month,
      });
      const fresh: UsageCache = {
        usage: usage
          ? {
              month,
              proCalls: usage.proCalls,
              enterpriseAtmosphereCalls: usage.enterpriseCalls,
              lastUpdated: usage.lastUpdated || new Date().toISOString(),
            }
          : freshUsage(),
        unsentPro: 0,
        unsentEnterprise: 0,
        timer: null,
      };
      store.__geomapUsage = fresh;
      return fresh;
    })().finally(() => {
      store.__geomapUsageLoading = undefined;
    });
  }
  return store.__geomapUsageLoading;
}

async function readUsage(): Promise<Usage> {
  return (await loadCache()).usage;
}

async function flush(cache: UsageCache) {
  cache.timer = null;
  const pro = cache.unsentPro;
  const ent = cache.unsentEnterprise;
  if (pro === 0 && ent === 0) return;
  cache.unsentPro = 0;
  cache.unsentEnterprise = 0;
  try {
    await sheet("addUsage", {
      month: cache.usage.month,
      proCalls: pro,
      enterpriseCalls: ent,
    });
  } catch (e) {
    // Put the counts back and try again on the next call.
    cache.unsentPro += pro;
    cache.unsentEnterprise += ent;
    console.warn("[usage] Sheet write failed, will retry:", (e as Error).message);
  }
}

export async function recordPlacesCall(includeRatings: boolean) {
  const cache = await loadCache();
  if (includeRatings) {
    cache.usage.enterpriseAtmosphereCalls += 1;
    cache.unsentEnterprise += 1;
  } else {
    cache.usage.proCalls += 1;
    cache.unsentPro += 1;
  }
  cache.usage.lastUpdated = new Date().toISOString();
  if (cache.timer) clearTimeout(cache.timer);
  cache.timer = setTimeout(() => void flush(cache), FLUSH_AFTER_MS);
}

// Per-scan cost estimate, ignoring the monthly free tier. Used to populate
// the per-scan cost column so each row reflects what the scan would cost
// a paying customer; the global usage counter handles real spend tracking.
export function costForCalls(
  proCalls: number,
  enterpriseAtmosphereCalls: number
): number {
  return (
    proCalls * PRO_RATE_PER_CALL +
    enterpriseAtmosphereCalls * ENTERPRISE_ATMOSPHERE_RATE_PER_CALL
  );
}

export async function getEstimatedCostUsd(): Promise<number> {
  const usage = await readUsage();
  const proBilled = Math.max(0, usage.proCalls - PRO_FREE);
  const eaBilled = Math.max(
    0,
    usage.enterpriseAtmosphereCalls - ENTERPRISE_ATMOSPHERE_FREE
  );
  return (
    proBilled * PRO_RATE_PER_CALL +
    eaBilled * ENTERPRISE_ATMOSPHERE_RATE_PER_CALL
  );
}

export async function isOverBudget(maxUsd: number): Promise<boolean> {
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return false;
  const cost = await getEstimatedCostUsd();
  return cost >= maxUsd;
}

export async function getUsageSnapshot() {
  const usage = await readUsage();
  return { ...usage, estimatedCostUsd: await getEstimatedCostUsd() };
}
