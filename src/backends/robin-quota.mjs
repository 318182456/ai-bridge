import {AppError} from "../common.mjs";
import {fields} from "./robin-wire.mjs";

const periods = new Map([[1n, "five_hour"], [2n, "weekly"]]);
const maxResponseSize = 512 * 1024;
const invalid = () => new AppError(502, "Robin 未返回可识别的额度数据", "invalid_robin_quota");

function optionalField(list, tag, wire) {
  const matches = list.filter(field => field.tag === tag);
  if (matches.length > 1 || matches.some(field => field.wire !== wire)) throw invalid();
  return matches[0]?.value;
}

function windowRefreshAt(bytes) {
  if (!bytes) return null;
  const timestamp = fields(bytes);
  const seconds = optionalField(timestamp, 1, 0);
  const nanos = optionalField(timestamp, 2, 0) ?? 0n;
  if (seconds === undefined || seconds > 253402300799n || nanos > 999999999n) return null;
  return new Date(Number(seconds) * 1000 + Number(nanos / 1000000n)).toISOString();
}

// GetUsageInfo has repeated budget groups (field 3) and usage rows (group field 2).
// Cross-checked against Summeretto's usage-info protocol notes and gemini-app2api's GxuPool decoder.
export function decodeRobinQuota(payload) {
  if (!Buffer.isBuffer(payload) || payload.length > maxResponseSize) throw invalid();
  const groups = fields(payload).filter(field => field.tag === 3);
  if (groups.length > 16 || groups.some(field => field.wire !== 2)) throw invalid();
  const windows = [];

  for (const group of groups) {
    const groupFields = fields(group.value);
    const type = periods.get(optionalField(groupFields, 1, 0));
    if (!type) continue;

    // Credits are a different budget type. If the union switches to credits,
    // earlier usage fields from that group no longer describe an active window.
    const lastCredits = groupFields.findLastIndex(field => field.tag === 3 && field.wire === 2);
    const rows = groupFields.slice(lastCredits + 1).filter(field => field.tag === 2);
    if (windows.length + rows.length > 32 || rows.some(field => field.wire !== 2)) throw invalid();
    for (const row of rows) {
      const rowFields = fields(row.value);
      const rawUsage = optionalField(rowFields, 2, 5)?.readFloatLE(0);
      const used = Number.isFinite(rawUsage) && rawUsage >= 0 && rawUsage <= 1 ? rawUsage : null;
      const label = optionalField(rowFields, 3, 2)?.toString("utf8").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 100);
      windows.push({
        type,
        ...(label ? {label} : {}),
        used_fraction: used,
        remaining_fraction: used === null ? null : 1 - used,
        refresh_at: windowRefreshAt(optionalField(rowFields, 1, 2)),
      });
    }
  }
  return windows;
}
