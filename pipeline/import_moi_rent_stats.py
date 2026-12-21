"""Importer for MOI National District Rent Statistics (內政部全國行政區租金統計表一/表三).

Supports importing either:
1. Official MOI PDF releases (e.g. 表三、全國各行政區租金單價四分位數 downloaded from
   https://pip.moi.gov.tw/Publicize/Info/E1080 or https://www.land.moi.gov.tw/upload/d4-*.pdf)
2. Normalized CSV exports with columns:
   city,district,rent_type,age_group,floor_group,sample_count,q25,median,q75,metric
"""

from __future__ import annotations

import argparse
import csv
import json
import re
from pathlib import Path
from typing import Any

from pipeline.config import MOI_RENT_RAW_DIR, PROCESSED_DIR

VALID_CITIES = {
    "臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市",
    "基隆市", "新竹市", "嘉義市", "新竹縣", "苗栗縣", "彰化縣",
    "南投縣", "雲林縣", "嘉義縣", "屏東縣", "宜蘭縣", "花蓮縣",
    "臺東縣", "澎湖縣", "金門縣", "連江縣",
}


def normalize_city(name: str) -> str:
    s = name.strip().replace("台", "臺")
    if s == "桃園縣":
        return "桃園市"
    return s


def parse_number(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).strip().replace(",", "").replace("元", "")
    if not s or s in ("-", "--", "—", "N/A", "不適用"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_moi_csv(csv_path: Path) -> list[dict[str, Any]]:
    """Parse a structured CSV of MOI rent statistics (Table 1 total or Table 3 unit price)."""
    records: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            city = normalize_city(row.get("city") or row.get("縣市") or "")
            district = (row.get("district") or row.get("行政區") or row.get("鄉鎮市區") or "").strip()
            if city not in VALID_CITIES or not district:
                continue
            median = parse_number(row.get("median") or row.get("中位數") or row.get("50%"))
            if median is None:
                continue
            records.append(
                {
                    "city": city,
                    "district": district,
                    "rent_type": (row.get("rent_type") or row.get("租屋型態") or "不分類").strip(),
                    "age_group": (row.get("age_group") or row.get("屋齡類型") or "不分類").strip(),
                    "floor_group": (row.get("floor_group") or row.get("樓高") or "不分類").strip(),
                    "sample_count": int(parse_number(row.get("sample_count") or row.get("有效租約數") or row.get("樣本數")) or 0),
                    "q25": parse_number(row.get("q25") or row.get("25%")),
                    "median": median,
                    "q75": parse_number(row.get("q75") or row.get("75%")),
                    "metric": (row.get("metric") or "unit_price_ping").strip(),
                }
            )
    return records


def parse_moi_pdf(pdf_path: Path, metric: str = "unit_price_ping") -> list[dict[str, Any]]:
    """Extract district-level quartile rows from MOI Table 1 / Table 3 PDFs using pdfplumber."""
    try:
        import pdfplumber  # type: ignore
    except ImportError as exc:
        raise RuntimeError("pdfplumber is required to parse MOI PDFs: pip install pdfplumber") from exc

    records: list[dict[str, Any]] = []
    current_city = ""
    current_district = ""

    with pdfplumber.open(pdf_path) as pdf:
        for page in pdf.pages:
            tables = page.extract_tables() or []
            for table in tables:
                for raw_row in table:
                    cells = [re.sub(r"\s+", "", c or "") for c in raw_row]
                    if len(cells) < 5:
                        continue
                    # Skip header rows
                    joined = "".join(cells)
                    if "行政區" in joined or "25分位" in joined or "四分位" in joined:
                        continue

                    cand_city = normalize_city(cells[0])
                    if cand_city in VALID_CITIES:
                        current_city = cand_city

                    if cells[1] and any(cells[1].endswith(s) for s in ("區", "鄉", "鎮", "市")):
                        current_district = cells[1]

                    if not current_city or not current_district:
                        continue

                    # Locate trailing numeric columns (sample_count, q25, median, q75)
                    nums = [parse_number(c) for c in cells[-4:]]
                    if nums[2] is None:
                        nums3 = [parse_number(c) for c in cells[-3:]]
                        if nums3[1] is None:
                            continue
                        sample_count = 0
                        q25, median, q75 = nums3[0], nums3[1], nums3[2]
                        meta_cells = cells[2:-3]
                    else:
                        sample_count = int(nums[0] or 0)
                        q25, median, q75 = nums[1], nums[2], nums[3]
                        meta_cells = cells[2:-4]

                    rent_type = meta_cells[0] if len(meta_cells) >= 1 and meta_cells[0] else "不分類"
                    age_group = meta_cells[1] if len(meta_cells) >= 2 and meta_cells[1] else "不分類"
                    floor_group = meta_cells[2] if len(meta_cells) >= 3 and meta_cells[2] else "不分類"

                    records.append(
                        {
                            "city": current_city,
                            "district": current_district,
                            "rent_type": rent_type,
                            "age_group": age_group,
                            "floor_group": floor_group,
                            "sample_count": sample_count,
                            "q25": q25,
                            "median": median,
                            "q75": q75,
                            "metric": metric,
                        }
                    )
    return records


def load_local_moi_rent_stats(raw_dir: Path = MOI_RENT_RAW_DIR) -> dict[tuple[str, str], dict[str, Any]]:
    """Load any locally supplied MOI Table 3 unit-price CSV/PDF files into a district lookup map.

    Returns {(city, district): {"unit_rent_median": ..., "unit_rent_q25": ..., "unit_rent_q75": ..., "sample_count": ...}}
    prioritizing "不分類" or "整戶(層)" records.
    """
    if not raw_dir.exists():
        return {}

    all_records: list[dict[str, Any]] = []
    for path in sorted(raw_dir.glob("*.csv")):
        all_records.extend(parse_moi_csv(path))
    for path in sorted(raw_dir.glob("*.pdf")):
        metric = "unit_price_ping" if ("d4" in path.name.lower() or "單價" in path.name or "table3" in path.name.lower()) else "total_rent"
        all_records.extend(parse_moi_pdf(path, metric=metric))

    lookup: dict[tuple[str, str], dict[str, Any]] = {}
    for rec in all_records:
        if rec["metric"] != "unit_price_ping":
            continue
        key = (rec["city"], rec["district"])
        is_general = rec["rent_type"] in ("不分類", "全部", "整戶(層)") and rec["age_group"] in ("不分類", "全部")
        if key not in lookup or is_general:
            lookup[key] = {
                "unit_rent_q25": rec["q25"],
                "unit_rent_median": rec["median"],
                "unit_rent_q75": rec["q75"],
                "sample_count": rec["sample_count"],
                "rent_type": rec["rent_type"],
            }
    return lookup


def main() -> None:
    parser = argparse.ArgumentParser(description="Parse MOI district rent statistics PDF/CSV into JSON.")
    parser.add_argument("input_file", type=Path, help="Path to MOI Table 3 PDF or CSV file")
    parser.add_argument(
        "--metric",
        choices=["unit_price_ping", "total_rent"],
        default="unit_price_ping",
        help="Metric represented in the input file",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=PROCESSED_DIR / "moi_rent_stats.json",
        help="Output JSON path",
    )
    args = parser.parse_args()

    if args.input_file.suffix.lower() == ".pdf":
        rows = parse_moi_pdf(args.input_file, metric=args.metric)
    else:
        rows = parse_moi_csv(args.input_file)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ok] Parsed {len(rows)} rows -> {args.output}")


if __name__ == "__main__":
    main()
