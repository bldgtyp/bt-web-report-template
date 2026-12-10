import { describe, expect, it } from "vitest";

import type { CsvRow } from "../src/data/csv";
import { parsePhiusCfm50Limit, phiusCompliance, phiusComplianceLabel } from "../src/data/phius-compliance";

// Values from 2625 2500 Linden (Phius ZERO 2024), in the scraped units.
const LIMITS = { heat_demand: 19163, total_cooling_demand: 13537, peak_heat_load: 16526, peak_cooling_load: 6153 };

function variant(
  id: string,
  results: { heat_demand: number; total_cooling_demand: number; peak_heat_load: number; peak_cooling_load: number },
  netSource: number,
  q50: number,
) {
  const certification: CsvRow[] = Object.entries(results).flatMap(([metric, value]) => [
    { metric, role: "result", variant_id: id, value },
    { metric, role: "limit", variant_id: id, value: LIMITS[metric as keyof typeof LIMITS] },
  ]);
  const energy: CsvRow[] = [
    { metric_group: "phius_net_source_energy", end_use: "total", variant_id: id, value: netSource },
    { metric_group: "phius_net_source_energy", end_use: "limit", variant_id: id, value: 39300 },
  ];
  const variants: CsvRow[] = [
    { field_id: "report_inputs.envelope_air_leakage_rate_q50", variant_id: id, value: q50 },
  ];
  return { certification, energy, variants };
}

const BUILDING = { heat_demand: 17451, total_cooling_demand: 5772, peak_heat_load: 12614, peak_cooling_load: 4078 };

describe("phiusCompliance", () => {
  it("fails a building that meets the space-conditioning limits but not the source energy limit", () => {
    const result = phiusCompliance(variant("shading", BUILDING, 42704, 0.0599862), "shading");
    expect(result).toEqual({ level: "none", failures: ["source energy"] });
    expect(phiusComplianceLabel(result)).toBe("No");
  });

  it("passes CORE when net source energy is within the CORE limit", () => {
    const result = phiusCompliance(variant("core", BUILDING, 35912, 0.0599862), "core");
    expect(result.level).toBe("core");
    expect(phiusComplianceLabel(result)).toBe("Yes – Phius CORE");
  });

  it("passes ZERO when net source energy is zero or less", () => {
    const result = phiusCompliance(variant("zero", BUILDING, -4176, 0.0599862), "zero");
    expect(result.level).toBe("zero");
    expect(phiusComplianceLabel(result)).toBe("Yes – Phius ZERO");
  });

  it("fails on heating demand and airtightness", () => {
    const result = phiusCompliance(
      variant("code", { ...BUILDING, heat_demand: 58380, peak_heat_load: 32071 }, 74372, 0.173),
      "code",
    );
    expect(result.failures).toEqual(["heating demand", "peak heating load", "source energy", "airtightness"]);
  });

  it("treats missing variant data as unknown rather than non-compliant", () => {
    const result = phiusCompliance({ certification: [], energy: [], variants: [] }, "x");
    expect(result.level).toBe("unknown");
    expect(phiusComplianceLabel(result)).toBe("—");
  });

  it("fails when results are present but a required limit is missing", () => {
    const v = variant("no_source_limit", BUILDING, 35912, 0.0599862);
    const energyWithoutLimit = v.energy.filter((row) => row.end_use !== "limit");
    const result = phiusCompliance({ ...v, energy: energyWithoutLimit }, "no_source_limit");
    expect(result).toEqual({ level: "none", failures: ["source energy"] });
    expect(phiusComplianceLabel(result)).toBe("No");
  });

  it("supports a zero source-energy limit for Phius ZERO-only models", () => {
    const passing = variant("zero_limit_pass", BUILDING, -4176, 0.0599862);
    passing.energy[1].value = 0;
    expect(phiusCompliance(passing, "zero_limit_pass")).toEqual({ level: "zero", failures: [] });
    expect(phiusComplianceLabel(phiusCompliance(passing, "zero_limit_pass"))).toBe("Yes – Phius ZERO");

    const failing = variant("zero_limit_fail", BUILDING, 1500, 0.0599862);
    failing.energy[1].value = 0;
    expect(phiusCompliance(failing, "zero_limit_fail")).toEqual({ level: "none", failures: ["source energy"] });
    expect(phiusComplianceLabel(phiusCompliance(failing, "zero_limit_fail"))).toBe("No");
  });

  it("uses custom cfm50Limit when positive and falls back to 0.06 when invalid", () => {
    expect(phiusCompliance(variant("noncomb_pass", BUILDING, 35912, 0.075), "noncomb_pass", 0.08).level).toBe("core");
    expect(phiusCompliance(variant("noncomb_fail", BUILDING, 35912, 0.085), "noncomb_fail", 0.08).failures).toEqual([
      "airtightness",
    ]);

    for (const invalidLimit of [0, -0.06, Number.NaN]) {
      expect(phiusCompliance(variant("fallback_pass", BUILDING, 35912, 0.0599), "fallback_pass", invalidLimit).level).toBe(
        "core",
      );
      expect(
        phiusCompliance(variant("fallback_fail", BUILDING, 35912, 0.07), "fallback_fail", invalidLimit).failures,
      ).toEqual(["airtightness"]);
    }
  });

  it("evaluates a variant against a separate target limitVariantId when provided", () => {
    const phiLeb = variant("phi_leb", { ...BUILDING, heat_demand: 25000 }, 35912, 0.0599);
    // Suppose the non-recommended variant's own column had a looser 30000 limit,
    // while the recommended Phius variant carries the 19163 Phius limit.
    phiLeb.certification[1].value = 30000;
    const phiusTarget = variant("phius_core", BUILDING, 35912, 0.0599);
    const combined = {
      certification: [...phiLeb.certification, ...phiusTarget.certification],
      energy: [...phiLeb.energy, ...phiusTarget.energy],
      variants: [...phiLeb.variants, ...phiusTarget.variants],
    };
    expect(phiusCompliance(combined, "phi_leb").level).toBe("core");
    expect(phiusCompliance(combined, "phi_leb", 0.06, "phius_core")).toEqual({
      level: "none",
      failures: ["heating demand"],
    });
  });
});

describe("parsePhiusCfm50Limit", () => {
  it("parses numeric, <= prefixed, and unit-suffixed limits", () => {
    expect(parsePhiusCfm50Limit("0.06")).toBe(0.06);
    expect(parsePhiusCfm50Limit("0.08 cfm50/sf")).toBe(0.08);
    expect(parsePhiusCfm50Limit("≤ 0.08")).toBe(0.08);
    expect(parsePhiusCfm50Limit("<= 0.08 cfm50/sf envelope")).toBe(0.08);
  });

  it("returns null for blank, non-positive, or non-numeric strings", () => {
    expect(parsePhiusCfm50Limit("   ")).toBeNull();
    expect(parsePhiusCfm50Limit("0")).toBeNull();
    expect(parsePhiusCfm50Limit("-0.06")).toBeNull();
    expect(parsePhiusCfm50Limit(null)).toBeNull();
    expect(parsePhiusCfm50Limit(undefined)).toBeNull();
    expect(parsePhiusCfm50Limit("Set per project")).toBeNull();
  });
});
