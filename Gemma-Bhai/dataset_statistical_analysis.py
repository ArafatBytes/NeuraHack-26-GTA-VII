"""
Statistical analysis of Data_Pack/ for Probaho (NeuraHack 2026).
Inspects all sample, scenario, and schema files to determine synthetic data generation needs.
"""

from __future__ import annotations

import csv
import json
import math
import statistics
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_PACK = ROOT / "Data_Pack" / "Data_Pack"
OUT_DIR = Path(__file__).resolve().parent


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def summary_stats(values: list[float]) -> dict[str, float | int | None]:
    if not values:
        return {"n": 0}
    s = sorted(values)
    n = len(s)
    med = statistics.median(s)
    mad = statistics.median([abs(v - med) for v in s])
    mean = statistics.fmean(s)
    stdev = statistics.stdev(s) if n > 1 else 0.0
    return {
        "n": n,
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
        "mean": round(mean, 4),
        "std": round(stdev, 4),
        "median": round(med, 4),
        "mad": round(mad, 4),
        "sum": round(sum(s), 4),
        "cv": round(stdev / mean, 4) if mean != 0 else None,
    }


def detect_script_lang(text: str) -> str:
    has_bn = any("\u0980" <= ch <= "\u09FF" for ch in text)
    has_ascii_alpha = any("a" <= ch.lower() <= "z" for ch in text)
    banglish_tokens = {"pani", "kom", "e", "nai", "matro", "chap"}
    words = {w.strip(".,!?-").lower() for w in text.split()}
    has_banglish = bool(words & banglish_tokens)
    if has_bn and has_ascii_alpha:
        return "mixed(bn+ascii)"
    if has_bn:
        return "bn_script"
    if has_banglish:
        return "banglish_latin"
    return "en_latin"


def main() -> None:
    samples = DATA_PACK / "samples"
    scenarios = DATA_PACK / "scenarios"

    dma_master = read_csv(samples / "dma_master.csv")
    dma_metrics = read_csv(samples / "dma_metrics.csv")
    citizen_reports = read_csv(samples / "citizen_reports.csv")
    work_orders = read_csv(samples / "work_orders.csv")
    pressure_events = read_csv(samples / "pressure_events.csv")
    critical_sites = read_csv(samples / "critical_sites.csv")
    crews = read_csv(samples / "crews.csv")
    gazetteer = read_csv(samples / "landmark_gazetteer.csv")
    holdout = read_csv(samples / "holdout_injection.csv")
    invalid_ingest = read_csv(samples / "invalid_ingest.csv")
    boundaries = read_json(samples / "dma_boundaries.geojson")

    # Scenarios
    scen_a = read_csv(scenarios / "scenario_a_billing_spike" / "dma_metrics_overlay.csv")
    scen_b_rep = read_csv(scenarios / "scenario_b_report_flood" / "citizen_reports_burst.csv")
    scen_b_met = read_csv(scenarios / "scenario_b_report_flood" / "dma_metrics_overlay.csv")
    scen_c = read_json(scenarios / "scenario_c_stale_pressure" / "pressure_feed_status.json")
    scen_d = read_csv(scenarios / "scenario_d_combined_stress" / "dma_metrics_overlay.csv")
    scen_e_met = read_csv(scenarios / "scenario_e_case_closure" / "dma_metrics_normalize.csv")
    scen_e_wo = read_json(scenarios / "scenario_e_case_closure" / "work_order_update.json")

    master_by_id = {r["dma_id"]: r for r in dma_master}

    # 1. Inventory
    inventory = {
        "samples/dma_master.csv": len(dma_master),
        "samples/dma_metrics.csv": len(dma_metrics),
        "samples/citizen_reports.csv": len(citizen_reports),
        "samples/work_orders.csv": len(work_orders),
        "samples/pressure_events.csv": len(pressure_events),
        "samples/critical_sites.csv": len(critical_sites),
        "samples/crews.csv": len(crews),
        "samples/landmark_gazetteer.csv": len(gazetteer),
        "samples/holdout_injection.csv": len(holdout),
        "samples/invalid_ingest.csv": len(invalid_ingest),
        "samples/dma_boundaries.geojson(features)": len(boundaries["features"]),
        "scenario_a/dma_metrics_overlay.csv": len(scen_a),
        "scenario_b/citizen_reports_burst.csv": len(scen_b_rep),
        "scenario_b/dma_metrics_overlay.csv": len(scen_b_met),
        "scenario_c/sensors": len(scen_c["sensors"]),
        "scenario_c/dma_metric_overlay": len(scen_c["dma_metric_overlay"]),
        "scenario_d/dma_metrics_overlay.csv": len(scen_d),
        "scenario_e/dma_metrics_normalize.csv": len(scen_e_met),
        "scenario_e/work_order_update.json": 1,
    }

    # 2. DMA master & spatial stats
    pops = [float(r["population_est"]) for r in dma_master]
    pipes = [float(r["pipe_km_est"]) for r in dma_master]
    pop_per_km = [float(r["population_est"]) / float(r["pipe_km_est"]) for r in dma_master]
    poly_dmas = {f["properties"]["dma_id"] for f in boundaries["features"]}
    poly_dims = []
    for f in boundaries["features"]:
        coords = f["geometry"]["coordinates"][0]
        lons = [c[0] for c in coords]
        lats = [c[1] for c in coords]
        w_m = haversine_m(min(lats), min(lons), min(lats), max(lons))
        h_m = haversine_m(min(lats), min(lons), max(lats), min(lons))
        poly_dims.append({
            "dma_id": f["properties"]["dma_id"],
            "dlon": round(max(lons) - min(lons), 5),
            "dlat": round(max(lats) - min(lats), 5),
            "width_m": round(w_m, 1),
            "height_m": round(h_m, 1),
            "area_km2": round((w_m * h_m) / 1e6, 4),
        })

    site_distances = []
    sites_per_dma = Counter()
    for s in critical_sites:
        sites_per_dma[s["dma_id"]] += 1
        m = master_by_id[s["dma_id"]]
        d = haversine_m(float(m["centroid_lat"]), float(m["centroid_lon"]), float(s["lat"]), float(s["lon"]))
        site_distances.append({
            "site_id": s["site_id"],
            "dma_id": s["dma_id"],
            "site_type": s["site_type"],
            "dist_to_centroid_m": round(d, 1),
        })

    # 3. DMA Metrics analysis
    metrics_by_dma: dict[str, list[dict[str, Any]]] = defaultdict(list)
    all_starter_enriched = []
    for r in dma_metrics:
        cons = float(r["metered_consumption_kl"])
        nf = float(r["night_flow_kl_h"])
        inf = float(r["inflow_kl"])
        loss = inf - cons
        loss_pct = (loss / inf * 100.0) if inf else 0.0
        nf_daily = nf * 24.0
        nf_share = (nf_daily / inf * 100.0) if inf else 0.0
        m = master_by_id[r["dma_id"]]
        lpd_per_cap = (cons * 1000.0) / float(m["population_est"])
        nf_per_km = nf / float(m["pipe_km_est"])
        row_obj = {
            "dma_id": r["dma_id"],
            "ts": r["ts"],
            "metered_consumption_kl": cons,
            "night_flow_kl_h": nf,
            "inflow_kl": inf,
            "apparent_loss_kl": round(loss, 3),
            "apparent_loss_pct": round(loss_pct, 2),
            "nf_lt_avg_inflow": nf < (inf / 24.0),
            "nf_share_of_inflow_pct": round(nf_share, 2),
            "lpd_per_capita": round(lpd_per_cap, 2),
            "nf_per_pipe_km": round(nf_per_km, 3),
            "flags": r["data_quality_flags"],
            "ground_truth_tag": r["ground_truth_tag"] or "normal_untagged",
        }
        metrics_by_dma[r["dma_id"]].append(row_obj)
        all_starter_enriched.append(row_obj)

    per_dma_metric_summary = {}
    for dma_id, rows in metrics_by_dma.items():
        rows_sorted = sorted(rows, key=lambda x: x["ts"])
        clean_rows = [x for x in rows_sorted if x["flags"] == "ok"]
        per_dma_metric_summary[dma_id] = {
            "total_rows": len(rows_sorted),
            "clean_rows": len(clean_rows),
            "date_range": [rows_sorted[0]["ts"][:10], rows_sorted[-1]["ts"][:10]],
            "night_flow_kl_h": summary_stats([x["night_flow_kl_h"] for x in rows_sorted]),
            "inflow_kl": summary_stats([x["inflow_kl"] for x in rows_sorted]),
            "metered_consumption_kl": summary_stats([x["metered_consumption_kl"] for x in rows_sorted]),
            "apparent_loss_kl": summary_stats([x["apparent_loss_kl"] for x in rows_sorted]),
            "lpd_per_capita_first_day": rows_sorted[0]["lpd_per_capita"],
            "nf_share_pct_first_day": rows_sorted[0]["nf_share_of_inflow_pct"],
            "tags": dict(Counter(x["ground_truth_tag"] for x in rows_sorted)),
        }

    # Combine all labelled metrics rows across starter + scenarios + holdout to check ML training feasibility
    tag_counts_starter = Counter(r["ground_truth_tag"] or "normal_untagged" for r in dma_metrics)
    tag_counts_scenarios = Counter()
    for rows in [scen_a, scen_b_met, scen_d, scen_e_met]:
        for r in rows:
            tag_counts_scenarios[r["ground_truth_tag"] or "normal_untagged"] += 1
    tag_counts_holdout = Counter(r["ground_truth_tag"] or "normal_untagged" for r in holdout)

    # Check night_flow < inflow/24 invariant across starter + scenarios
    invariant_violations = []
    for src_name, rows in [
        ("starter", dma_metrics),
        ("scen_a", scen_a),
        ("scen_b", scen_b_met),
        ("scen_d", scen_d),
        ("scen_e", scen_e_met),
    ]:
        for r in rows:
            nf = float(r["night_flow_kl_h"])
            inf = float(r["inflow_kl"])
            if not (nf < inf / 24.0):
                invariant_violations.append((src_name, r["dma_id"], r["ts"], nf, inf / 24.0))

    # 4. Citizen reports analysis (baseline + scenario B)
    def analyze_reports(rows: list[dict[str, str]]) -> dict[str, Any]:
        channels = Counter(r["channel"] for r in rows)
        declared_langs = Counter(r["language"] for r in rows)
        detected_langs = Counter(detect_script_lang(r["text"]) for r in rows)
        mismatches = [
            {
                "report_id": r["report_id"],
                "declared": r["language"],
                "detected": detect_script_lang(r["text"]),
                "text": r["text"],
            }
            for r in rows
            if (r["language"] == "en" and detect_script_lang(r["text"]) != "en_latin")
            or (r["language"] == "bn" and detect_script_lang(r["text"]) not in {"bn_script", "mixed(bn+ascii)"})
        ]
        missing_hint = sum(1 for r in rows if not r["dma_id_hint"].strip())
        missing_geo = sum(1 for r in rows if not r["lat"].strip() or not r["lon"].strip())
        explicit_dup = sum(1 for r in rows if r["duplicate_of"].strip())
        dmas = Counter(r["dma_id_hint"] or "MISSING" for r in rows)
        tss = sorted(datetime.fromisoformat(r["ts"].replace("Z", "+00:00")) for r in rows)
        span_min = (tss[-1] - tss[0]).total_seconds() / 60.0 if len(tss) > 1 else 0.0
        return {
            "count": len(rows),
            "time_span_minutes": round(span_min, 2),
            "channels": dict(channels),
            "declared_languages": dict(declared_langs),
            "detected_languages": dict(detected_langs),
            "language_mismatches": mismatches,
            "missing_dma_id_hint": missing_hint,
            "missing_lat_lon": missing_geo,
            "explicit_duplicate_of": explicit_dup,
            "dma_hint_distribution": dict(dmas),
        }

    # 5. Gazetteer ambiguity analysis
    alias_to_dmas: dict[str, set[str]] = defaultdict(set)
    total_aliases = 0
    for g in gazetteer:
        for a in g["aliases"].split("|"):
            a_norm = a.strip().lower()
            total_aliases += 1
            alias_to_dmas[a_norm].add(g["dma_id"])

    # 6. Pressure events & Work orders & Crews
    pressure_dmas = {r["dma_id"] for r in pressure_events}
    wo_dmas = {r["dma_id"] for r in work_orders}
    wo_null_assignee = sum(1 for r in work_orders if r["assignee_role"].strip().lower() in {"", "null"})

    results = {
        "inventory": inventory,
        "dma_master": {
            "count": len(dma_master),
            "zone_codes": dict(Counter(r["zone_code"] for r in dma_master)),
            "population_est": summary_stats(pops),
            "pipe_km_est": summary_stats(pipes),
            "pop_per_pipe_km": summary_stats(pop_per_km),
            "boundary_polygons_present": len(poly_dmas),
            "boundary_polygons_missing": sorted(set(master_by_id) - poly_dmas),
            "provided_polygon_dimensions": poly_dims,
            "critical_sites_total": len(critical_sites),
            "critical_sites_by_type": dict(Counter(s["site_type"] for s in critical_sites)),
            "dmas_with_zero_critical_sites": sorted(set(master_by_id) - set(sites_per_dma)),
            "critical_site_distances_m": site_distances,
        },
        "dma_metrics_starter": {
            "total_rows": len(dma_metrics),
            "dmas_with_4_days": sorted([k for k, v in metrics_by_dma.items() if len(v) == 4]),
            "dmas_with_1_day": sorted([k for k, v in metrics_by_dma.items() if len(v) == 1]),
            "global_consumption_kl": summary_stats([x["metered_consumption_kl"] for x in all_starter_enriched]),
            "global_night_flow_kl_h": summary_stats([x["night_flow_kl_h"] for x in all_starter_enriched]),
            "global_inflow_kl": summary_stats([x["inflow_kl"] for x in all_starter_enriched]),
            "global_apparent_loss_kl": summary_stats([x["apparent_loss_kl"] for x in all_starter_enriched]),
            "global_lpd_per_capita": summary_stats([x["lpd_per_capita"] for x in all_starter_enriched]),
            "global_nf_share_pct": summary_stats([x["nf_share_of_inflow_pct"] for x in all_starter_enriched]),
            "invariant_nf_lt_inflow_div_24_violations": invariant_violations,
            "per_dma": per_dma_metric_summary,
            "ground_truth_tags_starter": dict(tag_counts_starter),
            "ground_truth_tags_scenarios": dict(tag_counts_scenarios),
            "ground_truth_tags_holdout": dict(tag_counts_holdout),
        },
        "citizen_reports_starter": analyze_reports(citizen_reports),
        "citizen_reports_scenario_b": analyze_reports(scen_b_rep),
        "gazetteer": {
            "rows": len(gazetteer),
            "total_aliases": total_aliases,
            "dmas_covered": len({g["dma_id"] for g in gazetteer}),
            "ambiguous_exact_aliases": {k: sorted(v) for k, v in alias_to_dmas.items() if len(v) > 1},
        },
        "pressure_events": {
            "count": len(pressure_events),
            "dmas_with_sensors_or_events": sorted(pressure_dmas),
            "dmas_without_any_pressure_data": sorted(set(master_by_id) - pressure_dmas),
            "ongoing_count": sum(1 for r in pressure_events if not r["ts_end"].strip()),
            "pressure_kpa_stats": summary_stats([float(r["pressure_kpa"]) for r in pressure_events]),
        },
        "work_orders": {
            "count": len(work_orders),
            "dmas_with_work_orders": sorted(wo_dmas),
            "dmas_without_work_orders": sorted(set(master_by_id) - wo_dmas),
            "null_literal_assignee_role": wo_null_assignee,
            "sla_hours_remaining": summary_stats([float(r["sla_hours_remaining"]) for r in work_orders]),
        },
        "crews": {
            "count": len(crews),
            "by_status": dict(Counter(r["status"] for r in crews)),
            "by_shift": dict(Counter(r["shift"] for r in crews)),
            "by_type": dict(Counter(r["crew_type"] for r in crews)),
            "total_available_night_capacity": sum(
                int(r["max_jobs_per_shift"]) for r in crews if r["status"] == "available"
            ),
        },
        "holdout_injection": {
            "rows": len(holdout),
            "columns": list(holdout[0].keys()) if holdout else [],
            "missing_required_schema_fields": ["metered_consumption_kl", "data_quality_flags", "inflow_kl (optional in schema but needed for loss)"],
        },
        "invalid_ingest": {
            "rows": len(invalid_ingest),
            "rows_detail": invalid_ingest,
        },
    }

    out_json = OUT_DIR / "dataset_stats.json"
    out_json.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8", newline="\n")
    print(f"Wrote {out_json}")
    print(json.dumps(results, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
