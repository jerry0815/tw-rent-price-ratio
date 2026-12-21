"""Convert Taiwan 22-county GeoJSON into a lightweight SVG path bundle with offshore island insets."""

from __future__ import annotations

import json
import math
import urllib.request
from pathlib import Path
from typing import Any

from pipeline.config import PROCESSED_DIR, RAW_DIR

TW_COUNTY_GEOJSON_URL = (
    "https://raw.githubusercontent.com/g0v/twgeojson/master/json/twCounty2010.geo.json"
)

# Normalize legacy 2010 county names to canonical 2026 MOI names
NAME_NORMALIZE = {
    "台北市": "臺北市",
    "台中市": "臺中市",
    "台南市": "臺南市",
    "台東縣": "臺東縣",
    "桃園縣": "桃園市",
}


def rdp_simplify(points: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Ramer-Douglas-Peucker polyline simplification."""
    if len(points) < 3:
        return points
    x1, y1 = points[0]
    x2, y2 = points[-1]
    dx = x2 - x1
    dy = y2 - y1
    denom = math.hypot(dx, dy)
    max_dist = -1.0
    max_idx = 0
    for i in range(1, len(points) - 1):
        px, py = points[i]
        if denom == 0:
            dist = math.hypot(px - x1, py - y1)
        else:
            dist = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
        if dist > max_dist:
            max_dist = dist
            max_idx = i
    if max_dist > eps:
        left = rdp_simplify(points[: max_idx + 1], eps)
        right = rdp_simplify(points[max_idx:], eps)
        return left[:-1] + right
    return [points[0], points[-1]]


def ring_area(ring: list[tuple[float, float]]) -> float:
    area = 0.0
    for i in range(len(ring) - 1):
        area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    return abs(area) * 0.5


def project_point(lon: float, lat: float, city: str) -> tuple[float, float]:
    """Project lon/lat to SVG coordinates (viewBox 0 0 420 560) with tidy insets for offshore islands."""
    # Main island & Penghu projection (cos(23.7°) ≈ 0.9157)
    if city == "金門縣":
        # Inset top-left box around x: 24..102, y: 120..186
        x = 26 + (lon - 118.20) * 205
        y = 178 - (lat - 24.38) * 225
        return x, y
    if city == "連江縣":
        # Inset top-left box around x: 24..102, y: 38..106
        x = 30 + (lon - 119.88) * 145
        y = 96 - (lat - 25.92) * 155
        return x, y
    if city == "澎湖縣":
        # Shift slightly closer to main island for balanced layout
        x = 36 + (lon - 119.28) * 128
        y = 325 - (lat - 23.18) * 140
        return x, y

    # Taiwan main island: lon 119.95..122.05, lat 21.85..25.35
    x = 128 + (lon - 119.95) * 126
    y = 535 - (lat - 21.85) * 146
    return x, y


def build_svg_map(
    geojson_path: Path = RAW_DIR / "tw_county.geojson",
    output_path: Path = PROCESSED_DIR / "tw_county_svg.json",
) -> dict[str, Any]:
    if not geojson_path.exists():
        geojson_path.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(TW_COUNTY_GEOJSON_URL, geojson_path)

    raw = json.loads(geojson_path.read_text(encoding="utf-8"))
    counties: list[dict[str, Any]] = []

    for feat in raw["features"]:
        orig_name = feat["properties"].get("COUNTYNAME") or feat["properties"].get("name") or ""
        city = NAME_NORMALIZE.get(orig_name, orig_name.replace("台", "臺"))
        geom = feat["geometry"]
        polygons = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]

        # Keep largest polygons & filter tiny distant islets for clean cartography
        ring_items = []
        for poly in polygons:
            outer = [(pt[0], pt[1]) for pt in poly[0]]
            # Filter remote South China Sea / Pratas / Diaoyu islets from county bounding boxes
            avg_lon = sum(p[0] for p in outer) / len(outer)
            avg_lat = sum(p[1] for p in outer) / len(outer)
            if city == "高雄市" and avg_lat < 21.5:
                continue
            if city == "宜蘭縣" and avg_lon > 122.3:
                continue
            if city == "金門縣" and avg_lon < 118.1:
                continue
            ring_items.append((ring_area(outer), outer))

        ring_items.sort(key=lambda x: x[0], reverse=True)
        # Keep significant islands
        max_area = ring_items[0][0] if ring_items else 0.0
        min_keep = max_area * (0.015 if city in ("澎湖縣", "金門縣", "連江縣") else 0.008)
        kept = [r for a, r in ring_items if a >= min_keep][:12]

        path_parts: list[str] = []
        largest_proj: list[tuple[float, float]] = []
        eps = 1.4 if city not in ("澎湖縣", "金門縣", "連江縣") else 0.9

        for idx, ring in enumerate(kept):
            proj = [project_point(lon, lat, city) for lon, lat in ring]
            simp = rdp_simplify(proj, eps)
            if len(simp) < 3:
                continue
            if idx == 0:
                largest_proj = simp
            cmds = [f"M{simp[0][0]:.1f},{simp[0][1]:.1f}"]
            cmds.extend(f"L{x:.1f},{y:.1f}" for x, y in simp[1:])
            cmds.append("Z")
            path_parts.append("".join(cmds))

        if not path_parts:
            continue

        # Centroid of largest polygon for label placement
        xs = [p[0] for p in largest_proj]
        ys = [p[1] for p in largest_proj]
        cx = (min(xs) + max(xs)) / 2.0
        cy = (min(ys) + max(ys)) / 2.0

        counties.append(
            {
                "city": city,
                "d": " ".join(path_parts),
                "cx": round(cx, 1),
                "cy": round(cy, 1),
            }
        )

    out = {
        "viewBox": "0 0 420 560",
        "insets": [
            {"label": "連江縣", "x": 16, "y": 24, "w": 92, "h": 84},
            {"label": "金門縣", "x": 16, "y": 116, "w": 92, "h": 76},
            {"label": "澎湖縣", "x": 16, "y": 234, "w": 92, "h": 110},
        ],
        "counties": counties,
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[ok] Built SVG map for {len(counties)} counties -> {output_path} ({output_path.stat().st_size:,} bytes)")
    return out


if __name__ == "__main__":
    build_svg_map()
