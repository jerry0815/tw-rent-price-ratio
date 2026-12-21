"""One-command pipeline runner: fetch LVR Open Data, process ratios, build map paths, and sync to web."""

from __future__ import annotations

import argparse
import shutil

from pipeline.build_map_paths import build_svg_map
from pipeline.config import DEFAULT_SEASONS, PROCESSED_DIR, WEB_PUBLIC_DATA_DIR
from pipeline.fetch_lvr import fetch_lvr_datasets
from pipeline.process_data import process_all


def sync_to_web() -> None:
    WEB_PUBLIC_DATA_DIR.mkdir(parents=True, exist_ok=True)
    for fname in ("summary.json", "tw_county_svg.json"):
        src = PROCESSED_DIR / fname
        if src.exists():
            dst = WEB_PUBLIC_DATA_DIR / fname
            shutil.copy2(src, dst)
            print(f"[sync] {src} -> {dst}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run full Taiwan Rent-to-Price Ratio ETL pipeline.")
    parser.add_argument("--skip-fetch", action="store_true", help="Use already downloaded ZIP files")
    parser.add_argument("--force-fetch", action="store_true", help="Re-download all ZIP files")
    parser.add_argument("--seasons", nargs="+", default=DEFAULT_SEASONS, help="Seasons to download")
    args = parser.parse_args()

    if not args.skip_fetch:
        fetch_lvr_datasets(seasons=args.seasons, include_current=True, force=args.force_fetch)

    process_all()
    build_svg_map()
    sync_to_web()
    print("[done] Full pipeline completed successfully.")


if __name__ == "__main__":
    main()
