"""Core ETL engine: clean Taiwan LVR sale & rental datasets and compute rent-to-price ratios."""

from __future__ import annotations

import csv
import io
import json
import math
import re
import sqlite3
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pipeline.config import (
    AGE_GROUPS,
    AREA_GROUPS,
    BUILDING_TYPES,
    CBC_MORTGAGE_RATES,
    CITY_CODE_MAP,
    CITY_REGION_MAP,
    LVR_RAW_DIR,
    MAX_RENT_AREA_SQM,
    MAX_RENT_PRICE_PER_PING,
    MAX_RENT_TOTAL,
    MAX_SALE_AREA_SQM,
    MAX_SALE_PRICE_PER_PING,
    MIN_RENT_AREA_SQM,
    MIN_RENT_PRICE_PER_PING,
    MIN_RENT_TOTAL,
    MIN_SALE_AREA_SQM,
    MIN_SALE_PRICE_PER_PING,
    MOI_115H1_PUBLISHED_BENCHMARKS,
    NON_RESIDENTIAL_USE_KEYWORDS,
    PROCESSED_DIR,
    SPECIAL_SALE_NOTE_KEYWORDS,
    SQM_PER_PING,
)
from pipeline.import_moi_rent_stats import load_local_moi_rent_stats


def to_float(val: str | None) -> float:
    if not val:
        return 0.0
    s = val.strip().replace(",", "")
    if not s:
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def parse_roc_year(yyyymmdd: str | None) -> int | None:
    if not yyyymmdd:
        return None
    s = yyyymmdd.strip()
    if len(s) < 3:
        return None
    if len(s) == 7 and s[:3].isdigit():
        return int(s[:3])
    if len(s) == 6 and s[:2].isdigit():
        return int(s[:2])
    if len(s) >= 3 and s[:3].isdigit():
        yr = int(s[:3])
        if 40 <= yr <= 130:
            return yr
    return None


def classify_building_type(raw_type: str) -> str:
    t = (raw_type or "").strip()
    if "套房" in t:
        return "套房"
    if "住宅大樓" in t or "華廈" in t:
        return "電梯大樓/華廈"
    if "公寓" in t:
        return "公寓"
    if "透天" in t:
        return "透天厝"
    return "其他"


def classify_rent_layout(raw_layout: str) -> str:
    t = (raw_layout or "").strip()
    if "整棟" in t or "整戶" in t or "分層" in t:
        return "整戶(層)"
    if "獨立套房" in t:
        return "獨立套房"
    if "分租" in t or "雅房" in t:
        return "分租套雅房"
    return "其他"


def classify_age_group(tx_date: str | None, build_date: str | None) -> str:
    """Classify building age into 3 tiers: 10年內 / 10–30年 / 30年以上 / 未知."""
    tx_yr = parse_roc_year(tx_date)
    b_yr = parse_roc_year(build_date)
    if tx_yr is None or b_yr is None or b_yr < 30 or b_yr > tx_yr + 2:
        return "未知"
    age = max(0, tx_yr - b_yr)
    if age <= 10:
        return "10年內"
    if age < 30:
        return "10–30年"
    return "30年以上"


def classify_area_group(area_ping: float) -> str:
    """Classify net residential area (ping, parking stripped) into 3 tiers."""
    if area_ping < 15.0:
        return "15坪以下"
    if area_ping < 30.0:
        return "15–30坪"
    return "30坪以上"


def format_data_period(seasons: list[str]) -> str:
    """Convert ROC season list (e.g. ['114S4', ..., '115S3', '當期']) to human-readable CE range."""
    parsed: list[tuple[int, int]] = []
    has_current = False
    for s in seasons:
        if s == "當期":
            has_current = True
            continue
        m = re.match(r"^(\d{3})S([1-4])$", s.strip(), re.IGNORECASE)
        if m:
            parsed.append((int(m.group(1)) + 1911, int(m.group(2))))
    if not parsed:
        return " / ".join(seasons)
    parsed.sort()
    start_y, start_q = parsed[0]
    end_y, end_q = parsed[-1]
    base = f"{start_y} Q{start_q} – {end_y} Q{end_q}"
    return f"{base}（含當期最新）" if has_current else base


def is_residential(building_type: str, main_use: str, tx_target: str) -> bool:
    if not tx_target:
        return False
    if tx_target in ("土地", "車位", "租賃土地", "租賃車位"):
        return False
    use = (main_use or "").strip()
    btype = (building_type or "").strip()
    if any(k in use for k in NON_RESIDENTIAL_USE_KEYWORDS):
        return False
    if any(k in btype for k in ("辦公", "廠辦", "工廠", "倉庫", "店面", "農舍")):
        return False
    if use in ("住家用", "國民住宅", "集合住宅", "見使用執照", "住工用", "住商用", ""):
        return btype != "" and classify_building_type(btype) != "其他"
    return "住" in use and classify_building_type(btype) != "其他"


def compute_sale_unit_price_ping(row: dict[str, str]) -> tuple[float | None, float, float]:
    """Return (unit_price_ntd_per_ping, net_area_ping, net_total_ntd) stripping parking when available."""
    total_ntd = to_float(row.get("總價元"))
    bldg_sqm = to_float(row.get("建物移轉總面積平方公尺"))
    park_sqm = to_float(row.get("車位移轉總面積平方公尺"))
    park_ntd = to_float(row.get("車位總價元"))
    official_unit_sqm = to_float(row.get("單價元平方公尺"))

    if total_ntd <= 0 or bldg_sqm <= 0:
        return None, 0.0, 0.0

    net_sqm = bldg_sqm
    net_ntd = total_ntd
    if park_ntd > 0 and park_sqm > 0 and bldg_sqm > park_sqm + 5.0 and total_ntd > park_ntd:
        net_sqm = bldg_sqm - park_sqm
        net_ntd = total_ntd - park_ntd
        unit_ping = (net_ntd / net_sqm) * SQM_PER_PING
    elif official_unit_sqm > 0:
        unit_ping = official_unit_sqm * SQM_PER_PING
        if park_sqm > 0 and bldg_sqm > park_sqm + 5.0:
            net_sqm = bldg_sqm - park_sqm
    else:
        unit_ping = (net_ntd / net_sqm) * SQM_PER_PING

    if not (MIN_SALE_AREA_SQM <= net_sqm <= MAX_SALE_AREA_SQM):
        return None, 0.0, 0.0
    if not (MIN_SALE_PRICE_PER_PING <= unit_ping <= MAX_SALE_PRICE_PER_PING):
        return None, 0.0, 0.0
    return unit_ping, net_sqm / SQM_PER_PING, net_ntd


def compute_rent_unit_price_ping(row: dict[str, str]) -> tuple[float | None, float, float]:
    """Return (monthly_rent_ntd_per_ping, net_area_ping, net_rent_ntd) stripping parking when available."""
    total_ntd = to_float(row.get("總額元"))
    bldg_sqm = to_float(row.get("建物總面積平方公尺"))
    park_sqm = to_float(row.get("車位面積平方公尺"))
    park_ntd = to_float(row.get("車位總額元"))
    official_unit_sqm = to_float(row.get("單價元平方公尺"))

    if not (MIN_RENT_TOTAL <= total_ntd <= MAX_RENT_TOTAL) or bldg_sqm <= 0:
        return None, 0.0, 0.0

    net_sqm = bldg_sqm
    net_ntd = total_ntd
    if park_ntd > 0 and park_sqm > 0 and bldg_sqm > park_sqm + 4.0 and total_ntd > park_ntd:
        net_sqm = bldg_sqm - park_sqm
        net_ntd = total_ntd - park_ntd
        unit_ping = (net_ntd / net_sqm) * SQM_PER_PING
    elif official_unit_sqm > 0:
        unit_ping = official_unit_sqm * SQM_PER_PING
        if park_sqm > 0 and bldg_sqm > park_sqm + 4.0:
            net_sqm = bldg_sqm - park_sqm
    else:
        unit_ping = (net_ntd / net_sqm) * SQM_PER_PING

    if not (MIN_RENT_AREA_SQM <= net_sqm <= MAX_RENT_AREA_SQM):
        return None, 0.0, 0.0
    if not (MIN_RENT_PRICE_PER_PING <= unit_ping <= MAX_RENT_PRICE_PER_PING):
        return None, 0.0, 0.0
    return unit_ping, net_sqm / SQM_PER_PING, net_ntd


def quantiles(values: list[float]) -> tuple[float, float, float, float] | None:
    """Return (q25, median, q75, mean) for a non-empty list of numbers."""
    n = len(values)
    if n == 0:
        return None
    s = sorted(values)

    def pct(p: float) -> float:
        idx = (n - 1) * p
        lo = math.floor(idx)
        hi = math.ceil(idx)
        if lo == hi:
            return s[lo]
        return s[lo] + (s[hi] - s[lo]) * (idx - lo)

    return pct(0.25), pct(0.50), pct(0.75), sum(s) / n


def calc_yield_metrics(
    sale_vals: list[float],
    rent_vals: list[float],
    override_rent_stats: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    sq = quantiles(sale_vals)
    if sq is None:
        return None
    sale_q25, sale_med, sale_q75, sale_mean = sq

    if override_rent_stats is not None:
        rent_med = override_rent_stats.get("unit_rent_median")
        if not rent_med or rent_med <= 0:
            return None
        rent_q25 = override_rent_stats.get("unit_rent_q25") or rent_med
        rent_q75 = override_rent_stats.get("unit_rent_q75") or rent_med
        rent_count = int(override_rent_stats.get("sample_count") or 0)
        source_note = override_rent_stats.get("source_note")
    else:
        rq = quantiles(rent_vals)
        if rq is None:
            return None
        rent_q25, rent_med, rent_q75, _ = rq
        rent_count = len(rent_vals)
        source_note = None

    sale_count = len(sale_vals)
    gross_yield_pct = (rent_med * 12.0 / sale_med) * 100.0
    price_to_rent_years = sale_med / (rent_med * 12.0)

    min_n = min(sale_count, rent_count) if rent_count > 0 else sale_count
    if min_n >= 30:
        confidence = "high"
    elif min_n >= 10:
        confidence = "medium"
    else:
        confidence = "low"

    out: dict[str, Any] = {
        "sale_unit_q25": round(sale_q25),
        "sale_unit_median": round(sale_med),
        "sale_unit_q75": round(sale_q75),
        "sale_unit_mean": round(sale_mean),
        "sale_count": sale_count,
        "rent_unit_q25": round(rent_q25),
        "rent_unit_median": round(rent_med),
        "rent_unit_q75": round(rent_q75),
        "rent_count": rent_count,
        "gross_yield_pct": round(gross_yield_pct, 2),
        "price_to_rent_years": round(price_to_rent_years, 1),
        "confidence": confidence,
    }
    if source_note:
        out["source_note"] = source_note
    return out


def extract_season_label(zip_path: Path) -> str:
    stem = zip_path.stem
    if stem.lower() == "current":
        return "當期"
    return stem


def process_all(
    lvr_dir: Path = LVR_RAW_DIR,
    output_dir: Path = PROCESSED_DIR,
) -> dict[str, Any]:
    zip_paths = sorted(lvr_dir.glob("*.zip"))
    if not zip_paths:
        raise FileNotFoundError(f"No LVR ZIP files found in {lvr_dir}. Run pipeline/fetch_lvr.py first.")

    output_dir.mkdir(parents=True, exist_ok=True)

    seen_sale_ids: set[str] = set()
    seen_rent_ids: set[str] = set()
    sales_rows: list[tuple[Any, ...]] = []
    rents_rows: list[tuple[Any, ...]] = []

    seasons_included: list[str] = []

    # County aggregators
    county_sales: dict[str, list[float]] = defaultdict(list)
    county_sales_by_btype: dict[tuple[str, str], list[float]] = defaultdict(list)
    county_sales_by_age: dict[tuple[str, str], list[float]] = defaultdict(list)
    county_sales_by_area: dict[tuple[str, str], list[float]] = defaultdict(list)
    county_sales_by_age_area: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    county_sales_by_season: dict[tuple[str, str], list[float]] = defaultdict(list)
    county_sale_total_wan: dict[str, list[float]] = defaultdict(list)

    county_rents: dict[tuple[str, str], list[float]] = defaultdict(list)
    county_rents_by_btype: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    county_rents_by_age: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    county_rents_by_area: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    county_rents_by_age_area: dict[tuple[str, str, str, str], list[float]] = defaultdict(list)
    county_rents_by_season: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    county_rent_total: dict[tuple[str, str], list[float]] = defaultdict(list)

    # District aggregators
    dist_sales: dict[tuple[str, str], list[float]] = defaultdict(list)
    dist_sales_by_btype: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    dist_sales_by_age: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    dist_sales_by_area: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    dist_sales_by_age_area: dict[tuple[str, str, str, str], list[float]] = defaultdict(list)
    dist_sale_total_wan: dict[tuple[str, str], list[float]] = defaultdict(list)

    dist_rents: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    dist_rents_by_btype: dict[tuple[str, str, str, str], list[float]] = defaultdict(list)
    dist_rents_by_age: dict[tuple[str, str, str, str], list[float]] = defaultdict(list)
    dist_rents_by_area: dict[tuple[str, str, str, str], list[float]] = defaultdict(list)
    dist_rents_by_age_area: dict[tuple[str, str, str, str, str], list[float]] = defaultdict(list)
    dist_rent_total: dict[tuple[str, str, str], list[float]] = defaultdict(list)

    raw_sale_total = 0
    raw_rent_total = 0

    for zp in zip_paths:
        season = extract_season_label(zp)
        seasons_included.append(season)
        with zipfile.ZipFile(zp) as zf:
            for fn in zf.namelist():
                lower = fn.lower()
                if not (lower.endswith("_lvr_land_a.csv") or lower.endswith("_lvr_land_c.csv")):
                    continue
                city_code = lower[0]
                city = CITY_CODE_MAP.get(city_code)
                if not city:
                    continue
                is_sale = lower.endswith("_lvr_land_a.csv")
                text = zf.read(fn).decode("utf-8-sig", errors="replace")
                reader = csv.DictReader(io.StringIO(text))
                for idx, row in enumerate(reader):
                    if idx == 0 and "district" in (row.get("鄉鎮市區") or "").lower():
                        continue
                    dist = (row.get("鄉鎮市區") or "").strip()
                    if not dist:
                        continue
                    rid = (row.get("編號") or "").strip()

                    if is_sale:
                        raw_sale_total += 1
                        if rid and rid in seen_sale_ids:
                            continue
                        if rid:
                            seen_sale_ids.add(rid)
                        note = (row.get("備註") or "").strip()
                        if any(k in note for k in SPECIAL_SALE_NOTE_KEYWORDS):
                            continue
                        btype_raw = (row.get("建物型態") or "").strip()
                        main_use = (row.get("主要用途") or "").strip()
                        tx_target = (row.get("交易標的") or "").strip()
                        if not is_residential(btype_raw, main_use, tx_target):
                            continue
                        unit_ping, area_ping, net_total = compute_sale_unit_price_ping(row)
                        if unit_ping is None:
                            continue

                        btype = classify_building_type(btype_raw)
                        tx_date = (row.get("交易年月日") or "").strip()
                        age_group = classify_age_group(tx_date, row.get("建築完成年月"))
                        area_group = classify_area_group(area_ping)
                        total_wan = net_total / 10_000.0

                        sales_rows.append(
                            (
                                rid,
                                season,
                                city,
                                dist,
                                tx_date,
                                btype,
                                age_group,
                                area_group,
                                round(area_ping, 2),
                                round(total_wan, 1),
                                round(unit_ping),
                            )
                        )
                        county_sales[city].append(unit_ping)
                        county_sales_by_btype[(city, btype)].append(unit_ping)
                        county_sales_by_area[(city, area_group)].append(unit_ping)
                        if age_group != "未知":
                            county_sales_by_age[(city, age_group)].append(unit_ping)
                            county_sales_by_age_area[(city, age_group, area_group)].append(unit_ping)
                        if season != "當期":
                            county_sales_by_season[(city, season)].append(unit_ping)
                        county_sale_total_wan[city].append(total_wan)

                        dist_sales[(city, dist)].append(unit_ping)
                        dist_sales_by_btype[(city, dist, btype)].append(unit_ping)
                        dist_sales_by_area[(city, dist, area_group)].append(unit_ping)
                        if age_group != "未知":
                            dist_sales_by_age[(city, dist, age_group)].append(unit_ping)
                            dist_sales_by_age_area[(city, dist, age_group, area_group)].append(unit_ping)
                        dist_sale_total_wan[(city, dist)].append(total_wan)
                    else:
                        raw_rent_total += 1
                        if rid and rid in seen_rent_ids:
                            continue
                        if rid:
                            seen_rent_ids.add(rid)
                        btype_raw = (row.get("建物型態") or "").strip()
                        main_use = (row.get("主要用途") or "").strip()
                        tx_target = (row.get("交易標的") or "").strip()
                        if not is_residential(btype_raw, main_use, tx_target):
                            continue
                        unit_ping, area_ping, net_rent = compute_rent_unit_price_ping(row)
                        if unit_ping is None:
                            continue

                        btype = classify_building_type(btype_raw)
                        tx_date = (row.get("租賃年月日") or "").strip()
                        age_group = classify_age_group(tx_date, row.get("建築完成年月"))
                        area_group = classify_area_group(area_ping)
                        service = (row.get("租賃住宅服務") or "").strip()
                        layout = classify_rent_layout(row.get("出租型態") or "")
                        is_social = "社會住宅" in service
                        sub_track = "social_housing" if is_social else "market_only"

                        rents_rows.append(
                            (
                                rid,
                                season,
                                city,
                                dist,
                                tx_date,
                                btype,
                                layout,
                                age_group,
                                area_group,
                                service or "一般仲介/未填",
                                1 if is_social else 0,
                                round(area_ping, 2),
                                round(net_rent),
                                round(unit_ping),
                            )
                        )

                        for track in ("all_lvr", sub_track):
                            county_rents[(city, track)].append(unit_ping)
                            county_rents_by_btype[(city, track, btype)].append(unit_ping)
                            county_rents_by_area[(city, track, area_group)].append(unit_ping)
                            if age_group != "未知":
                                county_rents_by_age[(city, track, age_group)].append(unit_ping)
                                county_rents_by_age_area[(city, track, age_group, area_group)].append(unit_ping)
                            if season != "當期":
                                county_rents_by_season[(city, track, season)].append(unit_ping)
                            county_rent_total[(city, track)].append(net_rent)

                            dist_rents[(city, dist, track)].append(unit_ping)
                            dist_rents_by_btype[(city, dist, track, btype)].append(unit_ping)
                            dist_rents_by_area[(city, dist, track, area_group)].append(unit_ping)
                            if age_group != "未知":
                                dist_rents_by_age[(city, dist, track, age_group)].append(unit_ping)
                                dist_rents_by_age_area[(city, dist, track, age_group, area_group)].append(unit_ping)
                            dist_rent_total[(city, dist, track)].append(net_rent)

    # Merge local MOI Table 3 rent stats + verified officially published 115H1 district unit rents
    moi_lookup = load_local_moi_rent_stats()
    moi_local_count = len(moi_lookup)
    for k_str, unit_val in MOI_115H1_PUBLISHED_BENCHMARKS["notable_district_unit_rent_studio"].items():
        city_k, dist_k = k_str.split("_", 1)
        if (city_k, dist_k) not in moi_lookup:
            moi_lookup[(city_k, dist_k)] = {
                "unit_rent_q25": None,
                "unit_rent_median": float(unit_val),
                "unit_rent_q75": None,
                "sample_count": 40,  # MOI 發布門檻為有效租約樣本達 40 筆以上
                "rent_type": "獨立套房(專有實坪)",
                "source_note": "國土署115H1表三公開基準（獨立套房專有實坪單價中位數）",
            }
    for k, rec in moi_lookup.items():
        rec.setdefault("source_note", "國土署租金補貼統計表三（本地匯入）")

    # Group MOI district stats by county so county-level moi_subsidy track can also display when available
    moi_by_county: dict[str, list[float]] = defaultdict(list)
    for (c_k, _), rec in moi_lookup.items():
        if rec.get("unit_rent_median"):
            moi_by_county[c_k].append(float(rec["unit_rent_median"]))

    tracks = ["all_lvr", "market_only", "social_housing"]
    quarterly_seasons = [s for s in seasons_included if s != "當期"]
    mortgage_by_season = CBC_MORTGAGE_RATES["by_season"]

    # Build county summaries
    counties_out: list[dict[str, Any]] = []
    for city in CITY_REGION_MAP:
        s_vals = county_sales.get(city, [])
        if not s_vals:
            continue
        track_metrics: dict[str, Any] = {}
        for tr in tracks:
            m = calc_yield_metrics(s_vals, county_rents.get((city, tr), []))
            if m:
                rt = quantiles(county_rent_total.get((city, tr), []))
                st = quantiles(county_sale_total_wan.get(city, []))
                m["rent_total_median"] = round(rt[1]) if rt else None
                m["sale_total_median_wan"] = round(st[1], 1) if st else None
                track_metrics[tr] = m

        if city in moi_by_county:
            mq = quantiles(moi_by_county[city])
            if mq:
                m_moi = calc_yield_metrics(
                    s_vals,
                    [],
                    override_rent_stats={
                        "unit_rent_q25": mq[0],
                        "unit_rent_median": mq[1],
                        "unit_rent_q75": mq[2],
                        "sample_count": len(moi_by_county[city]) * 40,
                        "source_note": f"國土署115H1統計（彙整已收錄 {len(moi_by_county[city])} 行政區）",
                    },
                )
                if m_moi:
                    track_metrics["moi_subsidy"] = m_moi

        by_btype: dict[str, Any] = {}
        for bt in BUILDING_TYPES:
            bt_tracks: dict[str, Any] = {}
            for tr in tracks:
                m = calc_yield_metrics(
                    county_sales_by_btype.get((city, bt), []),
                    county_rents_by_btype.get((city, tr, bt), []),
                )
                if m:
                    bt_tracks[tr] = m
            if bt_tracks:
                by_btype[bt] = bt_tracks

        by_age: dict[str, Any] = {}
        for ag in AGE_GROUPS:
            ag_tracks: dict[str, Any] = {}
            for tr in tracks:
                m = calc_yield_metrics(
                    county_sales_by_age.get((city, ag), []),
                    county_rents_by_age.get((city, tr, ag), []),
                )
                if m:
                    ag_tracks[tr] = m
            if ag_tracks:
                by_age[ag] = ag_tracks

        by_area: dict[str, Any] = {}
        for ar in AREA_GROUPS:
            ar_tracks: dict[str, Any] = {}
            for tr in tracks:
                m = calc_yield_metrics(
                    county_sales_by_area.get((city, ar), []),
                    county_rents_by_area.get((city, tr, ar), []),
                )
                if m:
                    ar_tracks[tr] = m
            if ar_tracks:
                by_area[ar] = ar_tracks

        by_age_area: dict[str, Any] = {}
        for ag in AGE_GROUPS:
            for ar in AREA_GROUPS:
                aa_tracks: dict[str, Any] = {}
                for tr in tracks:
                    sv = county_sales_by_age_area.get((city, ag, ar), [])
                    rv = county_rents_by_age_area.get((city, tr, ag, ar), [])
                    if len(sv) >= 3 and len(rv) >= 3:
                        m = calc_yield_metrics(sv, rv)
                        if m:
                            aa_tracks[tr] = m
                if aa_tracks:
                    by_age_area[f"{ag}|{ar}"] = aa_tracks

        trend: list[dict[str, Any]] = []
        for s in quarterly_seasons:
            m_all = calc_yield_metrics(
                county_sales_by_season.get((city, s), []),
                county_rents_by_season.get((city, "all_lvr", s), []),
            )
            m_mkt = calc_yield_metrics(
                county_sales_by_season.get((city, s), []),
                county_rents_by_season.get((city, "market_only", s), []),
            )
            if m_all:
                trend.append(
                    {
                        "season": s,
                        "sale_unit_median": m_all["sale_unit_median"],
                        "rent_unit_median_all": m_all["rent_unit_median"],
                        "yield_all": m_all["gross_yield_pct"],
                        "rent_unit_median_market": m_mkt["rent_unit_median"] if m_mkt else None,
                        "yield_market": m_mkt["gross_yield_pct"] if m_mkt else None,
                        "mortgage_rate": mortgage_by_season.get(s),
                    }
                )

        moi_bench = MOI_115H1_PUBLISHED_BENCHMARKS["county_total_rent_median"].get(city)
        counties_out.append(
            {
                "city": city,
                "region": CITY_REGION_MAP[city],
                "tracks": track_metrics,
                "by_btype": by_btype,
                "by_age": by_age,
                "by_area": by_area,
                "by_age_area": by_age_area,
                "trend": trend,
                "moi_115h1_benchmark": moi_bench,
            }
        )

    # Build district summaries
    districts_out: list[dict[str, Any]] = []
    all_dist_keys = sorted(set(dist_sales.keys()) | {(c, d) for c, d, _ in dist_rents.keys()})
    notable_totals = MOI_115H1_PUBLISHED_BENCHMARKS["notable_district_total_rent"]

    for city, dist in all_dist_keys:
        s_vals = dist_sales.get((city, dist), [])
        if len(s_vals) < 3:
            continue
        track_metrics = {}
        for tr in tracks:
            r_vals = dist_rents.get((city, dist, tr), [])
            if len(r_vals) < 3:
                continue
            m = calc_yield_metrics(s_vals, r_vals)
            if m:
                rt = quantiles(dist_rent_total.get((city, dist, tr), []))
                st = quantiles(dist_sale_total_wan.get((city, dist), []))
                m["rent_total_median"] = round(rt[1]) if rt else None
                m["sale_total_median_wan"] = round(st[1], 1) if st else None
                track_metrics[tr] = m

        if (city, dist) in moi_lookup:
            m_moi = calc_yield_metrics(s_vals, [], override_rent_stats=moi_lookup[(city, dist)])
            if m_moi:
                tot_ref = notable_totals.get(f"{city}_{dist}")
                if tot_ref:
                    m_moi["rent_total_median"] = tot_ref.get("studio") or tot_ref.get("shared_room")
                track_metrics["moi_subsidy"] = m_moi

        if not track_metrics:
            continue

        by_btype = {}
        for bt in BUILDING_TYPES:
            bt_tracks = {}
            for tr in tracks:
                sv = dist_sales_by_btype.get((city, dist, bt), [])
                rv = dist_rents_by_btype.get((city, dist, tr, bt), [])
                if len(sv) >= 3 and len(rv) >= 3:
                    m = calc_yield_metrics(sv, rv)
                    if m:
                        bt_tracks[tr] = m
            if bt_tracks:
                by_btype[bt] = bt_tracks

        by_age = {}
        for ag in AGE_GROUPS:
            ag_tracks = {}
            for tr in tracks:
                sv = dist_sales_by_age.get((city, dist, ag), [])
                rv = dist_rents_by_age.get((city, dist, tr, ag), [])
                if len(sv) >= 3 and len(rv) >= 3:
                    m = calc_yield_metrics(sv, rv)
                    if m:
                        ag_tracks[tr] = m
            if ag_tracks:
                by_age[ag] = ag_tracks

        by_area = {}
        for ar in AREA_GROUPS:
            ar_tracks = {}
            for tr in tracks:
                sv = dist_sales_by_area.get((city, dist, ar), [])
                rv = dist_rents_by_area.get((city, dist, tr, ar), [])
                if len(sv) >= 3 and len(rv) >= 3:
                    m = calc_yield_metrics(sv, rv)
                    if m:
                        ar_tracks[tr] = m
            if ar_tracks:
                by_area[ar] = ar_tracks

        by_age_area = {}
        for ag in AGE_GROUPS:
            for ar in AREA_GROUPS:
                aa_tracks = {}
                for tr in tracks:
                    sv = dist_sales_by_age_area.get((city, dist, ag, ar), [])
                    rv = dist_rents_by_age_area.get((city, dist, tr, ag, ar), [])
                    if len(sv) >= 3 and len(rv) >= 3:
                        m = calc_yield_metrics(sv, rv)
                        if m:
                            aa_tracks[tr] = m
                if aa_tracks:
                    by_age_area[f"{ag}|{ar}"] = aa_tracks

        dist_entry: dict[str, Any] = {
            "id": f"{city}_{dist}",
            "city": city,
            "district": dist,
            "region": CITY_REGION_MAP.get(city, "其他"),
            "tracks": track_metrics,
            "by_btype": by_btype,
            "by_age": by_age,
            "by_area": by_area,
            "by_age_area": by_age_area,
        }
        tot_ref = notable_totals.get(f"{city}_{dist}")
        if tot_ref:
            dist_entry["moi_total_ref"] = tot_ref
        districts_out.append(dist_entry)

    # National overview
    all_sale_vals = [v for vals in county_sales.values() for v in vals]
    national_tracks: dict[str, Any] = {}
    for tr in tracks:
        all_rent_vals = [v for (c, t), vals in county_rents.items() if t == tr for v in vals]
        m = calc_yield_metrics(all_sale_vals, all_rent_vals)
        if m:
            national_tracks[tr] = m

    if moi_lookup:
        moi_unit_vals = [float(r["unit_rent_median"]) for r in moi_lookup.values() if r.get("unit_rent_median")]
        mq = quantiles(moi_unit_vals)
        if mq:
            m_nat_moi = calc_yield_metrics(
                all_sale_vals,
                [],
                override_rent_stats={
                    "unit_rent_q25": mq[0],
                    "unit_rent_median": mq[1],
                    "unit_rent_q75": mq[2],
                    "sample_count": len(moi_unit_vals) * 40,
                    "source_note": f"國土署115H1表三已收錄 {len(moi_unit_vals)} 行政區彙整",
                },
            )
            if m_nat_moi:
                national_tracks["moi_subsidy"] = m_nat_moi

    national_trend: list[dict[str, Any]] = []
    for s in quarterly_seasons:
        sv = [v for (c, sn), vals in county_sales_by_season.items() if sn == s for v in vals]
        rv_all = [v for (c, tr, sn), vals in county_rents_by_season.items() if tr == "all_lvr" and sn == s for v in vals]
        rv_mkt = [v for (c, tr, sn), vals in county_rents_by_season.items() if tr == "market_only" and sn == s for v in vals]
        m_all = calc_yield_metrics(sv, rv_all)
        m_mkt = calc_yield_metrics(sv, rv_mkt)
        if m_all:
            national_trend.append(
                {
                    "season": s,
                    "sale_unit_median": m_all["sale_unit_median"],
                    "rent_unit_median_all": m_all["rent_unit_median"],
                    "yield_all": m_all["gross_yield_pct"],
                    "rent_unit_median_market": m_mkt["rent_unit_median"] if m_mkt else None,
                    "yield_market": m_mkt["gross_yield_pct"] if m_mkt else None,
                    "mortgage_rate": mortgage_by_season.get(s),
                }
            )

    now_utc = datetime.now(timezone.utc)
    summary = {
        "metadata": {
            "generated_at": now_utc.strftime("%Y-%m-%d %H:%M UTC"),
            "last_updated": now_utc.strftime("%Y-%m-%d"),
            "data_period": format_data_period(seasons_included),
            "seasons": seasons_included,
            "raw_sale_rows": raw_sale_total,
            "clean_sale_rows": len(sales_rows),
            "raw_rent_rows": raw_rent_total,
            "clean_rent_rows": len(rents_rows),
            "county_count": len(counties_out),
            "district_count": len(districts_out),
            "age_groups": AGE_GROUPS,
            "area_groups": AREA_GROUPS,
            "building_types": BUILDING_TYPES,
            "moi_subsidy_districts_loaded": len(moi_lookup),
            "moi_subsidy_local_imported": moi_local_count,
            "moi_115h1_benchmarks": MOI_115H1_PUBLISHED_BENCHMARKS,
            "mortgage_rates": CBC_MORTGAGE_RATES,
            "methodology": {
                "unit_basis": "每坪單價（拆算車位面積與車位價格後之純住宅單價，1 坪 = 3.305785 m²）",
                "gross_yield_formula": "(每坪月租金中位數 × 12) ÷ 每坪買賣單價中位數 × 100%",
                "net_yield_formula": "(每坪月租金中位數 × (12 − 年空置月數) × (1 − 稅費修繕折損%)) ÷ 每坪買賣單價中位數 × 100%",
                "price_to_rent_formula": "每坪買賣單價中位數 ÷ 年租金單價",
                "exclusions": "排除純土地/純車位、非住宅用途（商辦/廠房/店面/農舍）、親友及特殊關係交易、極端離群值",
            },
        },
        "national": {
            "tracks": national_tracks,
            "trend": national_trend,
        },
        "counties": counties_out,
        "districts": districts_out,
    }

    # Write summary.json
    summary_path = output_dir / "summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Write districts.csv (UTF-8-SIG for Excel compatibility)
    csv_path = output_dir / "districts.csv"
    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "縣市",
                "行政區",
                "區域",
                "買賣單價中位數(元/坪)",
                "買賣總價中位數(萬元)",
                "買賣樣本數",
                "全體租金單價中位數(元/坪/月)",
                "全體月租金總價中位數(元)",
                "全體租賃樣本數",
                "全體毛租金投報率(%)",
                "全體房價租金比(年)",
                "市場租金單價中位數(排除社宅,元/坪/月)",
                "市場租賃樣本數",
                "市場毛租金投報率(%)",
                "市場房價租金比(年)",
                "社宅租金單價中位數(元/坪/月)",
                "社宅租賃樣本數",
                "國土署租金補貼單價中位數(元/坪/月)",
                "資料信賴度",
            ]
        )
        for d in sorted(
            districts_out,
            key=lambda x: x["tracks"].get("all_lvr", {}).get("gross_yield_pct", 0),
            reverse=True,
        ):
            t_all = d["tracks"].get("all_lvr", {})
            t_mkt = d["tracks"].get("market_only", {})
            t_soc = d["tracks"].get("social_housing", {})
            t_moi = d["tracks"].get("moi_subsidy", {})
            writer.writerow(
                [
                    d["city"],
                    d["district"],
                    d["region"],
                    t_all.get("sale_unit_median", ""),
                    t_all.get("sale_total_median_wan", ""),
                    t_all.get("sale_count", ""),
                    t_all.get("rent_unit_median", ""),
                    t_all.get("rent_total_median", ""),
                    t_all.get("rent_count", ""),
                    t_all.get("gross_yield_pct", ""),
                    t_all.get("price_to_rent_years", ""),
                    t_mkt.get("rent_unit_median", ""),
                    t_mkt.get("rent_count", ""),
                    t_mkt.get("gross_yield_pct", ""),
                    t_mkt.get("price_to_rent_years", ""),
                    t_soc.get("rent_unit_median", ""),
                    t_soc.get("rent_count", ""),
                    t_moi.get("rent_unit_median", ""),
                    t_all.get("confidence", ""),
                ]
            )

    # Write SQLite database
    db_path = output_dir / "tw_rent_price.sqlite"
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE sales_clean (
            record_id TEXT,
            season TEXT,
            city TEXT,
            district TEXT,
            tx_date TEXT,
            building_type TEXT,
            age_group TEXT,
            area_group TEXT,
            area_ping REAL,
            total_price_wan REAL,
            unit_price_ping INTEGER
        );
        CREATE TABLE rents_clean (
            record_id TEXT,
            season TEXT,
            city TEXT,
            district TEXT,
            tx_date TEXT,
            building_type TEXT,
            rent_layout TEXT,
            age_group TEXT,
            area_group TEXT,
            service_type TEXT,
            is_social_housing INTEGER,
            area_ping REAL,
            monthly_rent_ntd INTEGER,
            unit_rent_ping INTEGER
        );
        CREATE TABLE district_summary (
            city TEXT,
            district TEXT,
            region TEXT,
            track TEXT,
            sale_unit_median INTEGER,
            sale_count INTEGER,
            rent_unit_median INTEGER,
            rent_count INTEGER,
            gross_yield_pct REAL,
            price_to_rent_years REAL,
            confidence TEXT,
            PRIMARY KEY (city, district, track)
        );
        """
    )
    cur.executemany("INSERT INTO sales_clean VALUES (?,?,?,?,?,?,?,?,?,?,?)", sales_rows)
    cur.executemany("INSERT INTO rents_clean VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rents_rows)

    dist_db_rows = []
    for d in districts_out:
        for tr, m in d["tracks"].items():
            dist_db_rows.append(
                (
                    d["city"],
                    d["district"],
                    d["region"],
                    tr,
                    m["sale_unit_median"],
                    m["sale_count"],
                    m["rent_unit_median"],
                    m["rent_count"],
                    m["gross_yield_pct"],
                    m["price_to_rent_years"],
                    m["confidence"],
                )
            )
    cur.executemany("INSERT INTO district_summary VALUES (?,?,?,?,?,?,?,?,?,?,?)", dist_db_rows)
    cur.execute("CREATE INDEX idx_sales_city_dist ON sales_clean(city, district)")
    cur.execute("CREATE INDEX idx_rents_city_dist ON rents_clean(city, district, is_social_housing)")
    conn.commit()
    conn.close()

    print(
        f"[ok] Cleaned {len(sales_rows):,}/{raw_sale_total:,} sales & "
        f"{len(rents_rows):,}/{raw_rent_total:,} rents -> "
        f"{len(counties_out)} counties, {len(districts_out)} districts "
        f"({summary['metadata']['data_period']}, updated {summary['metadata']['last_updated']})"
    )
    print(f"[ok] Saved: {summary_path} ({summary_path.stat().st_size:,} bytes)")
    print(f"[ok] Saved: {csv_path} ({csv_path.stat().st_size:,} bytes)")
    print(f"[ok] Saved: {db_path} ({db_path.stat().st_size:,} bytes)")
    return summary


if __name__ == "__main__":
    process_all()
