import type { CsvRow } from "./csv";
import { MISSING_VALUE, cellNumber, cellText } from "./rows";

/**
 * Phius performance-path compliance for one variant, evaluated from the scraped
 * PHPP results:
 *
 * - CORE: heating demand, total cooling demand, peak heating load and peak
 *   cooling load each at or below their limits (certification.csv), net source
 *   energy at or below the CORE limit (energy.csv), and envelope air leakage at
 *   or below the Phius cfm50/ft² limit.
 * - ZERO: everything CORE requires, plus net source energy of zero or less.
 *
 * A check whose result or limit is missing makes the variant non-compliant
 * rather than silently passing.
 */
export type PhiusLevel = "zero" | "core" | "none" | "unknown";

export interface PhiusComplianceInputs {
  certification: CsvRow[];
  energy: CsvRow[];
  variants: CsvRow[];
}

export interface PhiusCompliance {
  level: PhiusLevel;
  /** Names of the CORE checks that failed (or could not be evaluated). */
  failures: string[];
}

const SPACE_CONDITIONING_METRICS = [
  ["heat_demand", "heating demand"],
  ["total_cooling_demand", "cooling demand"],
  ["peak_heat_load", "peak heating load"],
  ["peak_cooling_load", "peak cooling load"],
] as const;

const AIR_LEAKAGE_FIELD = "report_inputs.envelope_air_leakage_rate_q50";
const DEFAULT_CFM50_LIMIT = 0.06;
// Floating-point comparison tolerance when comparing scraped PHPP outputs
// against limits.
const TOLERANCE = 1e-6;

export function parsePhiusCfm50Limit(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^(?:≤|<=)\s*/, "");
  if (!trimmed) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function certificationValue(rows: CsvRow[], variantId: string, metric: string, role: string): number | null {
  const row = rows.find(
    (candidate) =>
      cellText(candidate, "variant_id") === variantId &&
      cellText(candidate, "metric") === metric &&
      cellText(candidate, "role") === role,
  );
  return row ? cellNumber(row, "value") : null;
}

function energyValue(rows: CsvRow[], variantId: string, endUse: string): number | null {
  const row = rows.find(
    (candidate) =>
      cellText(candidate, "variant_id") === variantId &&
      cellText(candidate, "metric_group") === "phius_net_source_energy" &&
      cellText(candidate, "end_use") === endUse,
  );
  return row ? cellNumber(row, "value") : null;
}

function variantsValue(rows: CsvRow[], variantId: string, fieldId: string): number | null {
  const row = rows.find(
    (candidate) => cellText(candidate, "variant_id") === variantId && cellText(candidate, "field_id") === fieldId,
  );
  return row ? cellNumber(row, "value") : null;
}

function meets(result: number | null, limit: number | null): boolean {
  return result !== null && limit !== null && result <= limit + TOLERANCE * Math.max(1, Math.abs(limit));
}

export function phiusCompliance(
  data: PhiusComplianceInputs,
  variantId: string,
  cfm50Limit: number | null = DEFAULT_CFM50_LIMIT,
  limitVariantId: string = variantId,
): PhiusCompliance {
  const failures: string[] = [];
  let hasAnyResult = false;

  for (const [metric, label] of SPACE_CONDITIONING_METRICS) {
    const result = certificationValue(data.certification, variantId, metric, "result");
    if (result !== null) hasAnyResult = true;
    const limit = certificationValue(data.certification, limitVariantId, metric, "limit");
    if (!meets(result, limit === null || limit <= 0 ? null : limit)) failures.push(label);
  }

  const netSource = energyValue(data.energy, variantId, "total");
  if (netSource !== null) hasAnyResult = true;
  const sourceLimit = energyValue(data.energy, limitVariantId, "limit");
  if (sourceLimit !== null && sourceLimit > 0) {
    if (!meets(netSource, sourceLimit)) failures.push("source energy");
  } else if (sourceLimit === 0) {
    // A zero source-energy limit represents Phius ZERO-only criteria (net source energy <= 0).
    if (!meets(netSource, 0)) failures.push("source energy");
  } else {
    failures.push("source energy");
  }

  const airLeakage = variantsValue(data.variants, variantId, AIR_LEAKAGE_FIELD);
  if (airLeakage !== null) hasAnyResult = true;
  const resolvedCfm50Limit =
    cfm50Limit !== null && Number.isFinite(cfm50Limit) && cfm50Limit > 0 ? cfm50Limit : DEFAULT_CFM50_LIMIT;
  if (!meets(airLeakage, resolvedCfm50Limit)) failures.push("airtightness");

  if (!hasAnyResult) return { level: "unknown", failures };
  if (failures.length > 0) return { level: "none", failures };
  return { level: meets(netSource, 0) ? "zero" : "core", failures };
}

export function phiusComplianceLabel(compliance: PhiusCompliance): string {
  switch (compliance.level) {
    case "zero":
      return "Yes – Phius ZERO";
    case "core":
      return "Yes – Phius CORE";
    case "none":
      return "No";
    case "unknown":
      return MISSING_VALUE;
    default: {
      const _exhaustive: never = compliance.level;
      return _exhaustive;
    }
  }
}
