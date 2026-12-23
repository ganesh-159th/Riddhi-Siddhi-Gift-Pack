import { S3Client, ListObjectsV2Command, GetObjectCommand } from "@aws-sdk/client-s3";

const bucket = process.env.ENQUIRIES_BUCKET;
const marker = (process.env.ENQUIRY_MARKER || "").trim().toLowerCase();
const sinceMinutes = Number(process.env.SINCE_MINUTES || "60");
const maxKeys = Math.min(Number(process.env.MAX_KEYS || "50"), 200);

if (!bucket) {
  console.error("Usage: ENQUIRIES_BUCKET=<bucket> [ENQUIRY_MARKER=text] [SINCE_MINUTES=60] node scripts/verify-enquiry.mjs");
  process.exit(1);
}

const s3 = new S3Client({ region: process.env.AWS_REGION || "ap-south-1" });
const cutoff = Date.now() - sinceMinutes * 60 * 1000;
const prefixes = ["enquiries/"];

const found = [];
for (const Prefix of prefixes) {
  let ContinuationToken;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix, ContinuationToken, MaxKeys: 100 }));
    for (const obj of res.Contents || []) {
      if (!obj.Key || !obj.LastModified) continue;
      if (obj.LastModified.getTime() < cutoff) continue;
      found.push(obj);
    }
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken && found.length < 500);
}

found.sort((a, b) => b.LastModified - a.LastModified);
const recent = found.slice(0, maxKeys);

const matches = [];
for (const obj of recent) {
  const body = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: obj.Key }));
  const text = await body.Body.transformToString();
  const haystack = `${obj.Key}\n${text}`.toLowerCase();
  if (!marker || haystack.includes(marker)) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 300) }; }
    matches.push({
      key: obj.Key,
      lastModified: obj.LastModified.toISOString(),
      name: parsed.name,
      phone: parsed.phone,
      product: parsed.product,
      source: parsed.source,
      submittedAt: parsed.submittedAt,
    });
  }
}

if (!matches.length) {
  console.error(marker
    ? `No enquiry objects found in last ${sinceMinutes}m matching "${marker}".`
    : `No enquiry objects found in last ${sinceMinutes}m.`);
  console.error(`Bucket: s3://${bucket}/enquiries/ (checked ${recent.length} recent objects)`);
  process.exit(2);
}

console.log(`Found ${matches.length} matching enquiry object(s) in s3://${bucket}:`);
for (const m of matches) {
  console.log(JSON.stringify(m));
}
