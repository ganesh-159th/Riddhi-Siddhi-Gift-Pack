import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

export class ThrottleStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "ThrottleStoreError";
  }
}

const THROTTLE_OBJECT_PATH = ["admin", "login-throttle.json"].join("/");
const cache = { loadedAt: 0, etag: null, data: { ips: {}, accounts: {} } };
const TTL_MS = 15_000;
const MAX_WRITE_ATTEMPTS = 5;

const now = () => Date.now();
const bucket = () => process.env.ENQUIRIES_BUCKET || "";

const cfg = () => ({
  maxAttempts: Math.max(1, Number(process.env.ADMIN_LOGIN_MAX_ATTEMPTS) || 5),
  windowMs: Math.max(60_000, Number(process.env.ADMIN_LOGIN_WINDOW_MS) || 15 * 60_000),
  baseLockMs: Math.max(30_000, Number(process.env.ADMIN_LOGIN_LOCK_MS) || 5 * 60_000),
  maxLockMs: Math.max(60_000, Number(process.env.ADMIN_LOGIN_MAX_LOCK_MS) || 60 * 60_000),
});

function s3() {
  return new S3Client({ region: process.env.AWS_REGION || "ap-south-1" });
}

function isNotFound(e) {
  return e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404;
}

function isPreconditionFailed(e) {
  return e?.name === "PreconditionFailed" || e?.$metadata?.httpStatusCode === 412;
}

function invalidateCache() {
  cache.loadedAt = 0;
  cache.etag = null;
  cache.data = { ips: {}, accounts: {} };
}

async function load() {
  const b = bucket();
  if (!b) return cache.data;
  if (cache.loadedAt && now() - cache.loadedAt < TTL_MS) return cache.data;
  let res;
  try {
    res = await s3().send(new GetObjectCommand({ Bucket: b, Key: THROTTLE_OBJECT_PATH }));
  } catch (e) {
    if (isNotFound(e)) {
      invalidateCache();
      return cache.data;
    }
    invalidateCache();
    throw new ThrottleStoreError("Login throttle store unavailable");
  }
  try {
    const data = JSON.parse(await res.Body.transformToString());
    cache.data = {
      ips: data?.ips && typeof data.ips === "object" ? data.ips : {},
      accounts: data?.accounts && typeof data.accounts === "object" ? data.accounts : {},
    };
    cache.etag = res.ETag || null;
    cache.loadedAt = now();
    return cache.data;
  } catch {
    invalidateCache();
    throw new ThrottleStoreError("Login throttle store unavailable");
  }
}

async function save(data) {
  const b = bucket();
  if (!b) {
    cache.data = data;
    cache.loadedAt = now();
    return true;
  }
  const condition = cache.etag ? { IfMatch: cache.etag } : { IfNoneMatch: "*" };
  try {
    await s3().send(
      new PutObjectCommand({
        Bucket: b,
        Key: THROTTLE_OBJECT_PATH,
        Body: JSON.stringify(data),
        ContentType: "application/json",
        ...condition,
      })
    );
    invalidateCache();
    return true;
  } catch (e) {
    invalidateCache();
    if (isPreconditionFailed(e)) return false;
    throw new ThrottleStoreError("Login throttle store unavailable");
  }
}

async function withConditionalWrite(update) {
  const { windowMs } = cfg();
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    const data = await load();
    pruneMap(data.ips, windowMs);
    pruneMap(data.accounts, windowMs);
    const result = update(data);
    if (await save(data)) return result;
  }
  throw new ThrottleStoreError("Could not persist login throttle state after concurrent updates");
}

function pruneMap(map, windowMs) {
  const t = now();
  for (const [k, v] of Object.entries(map)) {
    const lockedUntil = Number(v?.lockedUntil) || 0;
    const last = Number(v?.last) || 0;
    if (lockedUntil < t && last + windowMs < t) delete map[k];
  }
}

function stateFor(map, key) {
  const v = map[key] && typeof map[key] === "object" ? map[key] : {};
  return {
    count: Math.max(0, Number(v.count) || 0),
    last: Math.max(0, Number(v.last) || 0),
    lockedUntil: Math.max(0, Number(v.lockedUntil) || 0),
    strikes: Math.max(0, Number(v.strikes) || 0),
  };
}


export function __resetLoginThrottleForTests() {
  cache.loadedAt = 0;
  cache.etag = null;
  cache.data = { ips: {}, accounts: {} };
}

export async function checkLoginThrottle({ ip, account }) {
  const { windowMs } = cfg();
  const data = await load();
  pruneMap(data.ips, windowMs);
  pruneMap(data.accounts, windowMs);
  const t = now();
  const keys = [
    ["ip", ip || "unknown"],
    ["account", account || "admin"],
  ];
  let lockedUntil = 0;
  for (const [kind, key] of keys) {
    const s = stateFor(data[kind === "ip" ? "ips" : "accounts"], key);
    if (s.lockedUntil > t) lockedUntil = Math.max(lockedUntil, s.lockedUntil);
  }
  if (lockedUntil > t) {
    return { allowed: false, retryAfterMs: lockedUntil - t, lockedUntil };
  }
  return { allowed: true, retryAfterMs: 0 };
}

export async function recordLoginFailure({ ip, account }) {
  const { maxAttempts, windowMs, baseLockMs, maxLockMs } = cfg();
  const t = now();
  return withConditionalWrite((data) => {
    const apply = (map, key) => {
      const s = stateFor(map, key);
      const within = s.last + windowMs >= t;
      const count = within ? s.count + 1 : 1;
      let strikes = within ? s.strikes : 0;
      let lockedUntil = s.lockedUntil > t ? s.lockedUntil : 0;
      if (count >= maxAttempts) {
        strikes += 1;
        const lockMs = Math.min(maxLockMs, baseLockMs * 2 ** Math.max(0, strikes - 1));
        lockedUntil = Math.max(lockedUntil, t + lockMs);
      }
      map[key] = { count, last: t, lockedUntil, strikes };
      return lockedUntil;
    };
    const lockIp = apply(data.ips, ip || "unknown");
    const lockAcct = apply(data.accounts, account || "admin");
    const lockedUntil = Math.max(lockIp, lockAcct);
    return { locked: lockedUntil > t, lockedUntil, retryAfterMs: Math.max(0, lockedUntil - t) };
  });
}

export async function clearLoginFailures({ ip, account }) {
  return withConditionalWrite((data) => {
    delete data.ips[ip || "unknown"];
    delete data.accounts[account || "admin"];
  });
}
