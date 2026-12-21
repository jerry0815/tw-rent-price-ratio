"""Download official Taiwan Real Estate Actual Price Registration (實價登錄) Open Data ZIPs."""

from __future__ import annotations

import argparse
import urllib.request
import zipfile
from pathlib import Path

from pipeline.config import (
    DEFAULT_SEASONS,
    LVR_CURRENT_URL,
    LVR_RAW_DIR,
    LVR_SEASON_URL_TEMPLATE,
)

USER_AGENT = "tw-rent-price-ratio/1.0 (+https://github.com/jerry0815/tw-rent-price-ratio)"


def download_file(url: str, dest: Path, timeout: int = 60) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        with tmp.open("wb") as f:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                f.write(chunk)
    if not zipfile.is_zipfile(tmp):
        tmp.unlink(missing_ok=True)
        raise ValueError(f"Downloaded file from {url} is not a valid ZIP archive")
    tmp.replace(dest)
    return dest


def fetch_lvr_datasets(
    seasons: list[str] | None = None,
    include_current: bool = True,
    force: bool = False,
    output_dir: Path = LVR_RAW_DIR,
) -> list[Path]:
    """Fetch quarterly historical ZIPs and optional current-period ZIP from plvr.land.moi.gov.tw."""
    seasons = seasons if seasons is not None else list(DEFAULT_SEASONS)
    output_dir.mkdir(parents=True, exist_ok=True)
    downloaded: list[Path] = []

    for season in seasons:
        dest = output_dir / f"{season}.zip"
        if dest.exists() and zipfile.is_zipfile(dest) and not force:
            print(f"[skip] {dest.name} already exists ({dest.stat().st_size:,} bytes)")
            downloaded.append(dest)
            continue
        url = LVR_SEASON_URL_TEMPLATE.format(season=season)
        print(f"[fetch] {season} <- {url}")
        download_file(url, dest)
        print(f"[ok]    {dest.name} ({dest.stat().st_size:,} bytes)")
        downloaded.append(dest)

    if include_current:
        dest = output_dir / "current.zip"
        if dest.exists() and zipfile.is_zipfile(dest) and not force:
            print(f"[skip] {dest.name} already exists ({dest.stat().st_size:,} bytes)")
            downloaded.append(dest)
        else:
            print(f"[fetch] current <- {LVR_CURRENT_URL}")
            download_file(LVR_CURRENT_URL, dest)
            print(f"[ok]    {dest.name} ({dest.stat().st_size:,} bytes)")
            downloaded.append(dest)

    return downloaded


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch Taiwan MOI LVR Open Data ZIPs.")
    parser.add_argument(
        "--seasons",
        nargs="+",
        default=DEFAULT_SEASONS,
        help="ROC seasons to fetch, e.g. 114S4 115S1 115S2 115S3",
    )
    parser.add_argument(
        "--no-current",
        action="store_true",
        help="Skip fetching the current 10-day release ZIP",
    )
    parser.add_argument("--force", action="store_true", help="Re-download existing ZIP files")
    args = parser.parse_args()
    fetch_lvr_datasets(
        seasons=args.seasons,
        include_current=not args.no_current,
        force=args.force,
    )


if __name__ == "__main__":
    main()
