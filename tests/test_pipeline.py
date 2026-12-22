"""Unit tests for Taiwan Rent-to-Price Ratio ETL cleaning and ratio calculations."""

import json
import unittest

from pipeline.config import PROCESSED_DIR, SQM_PER_PING
from pipeline.process_data import (
    calc_yield_metrics,
    classify_age_group,
    classify_area_group,
    classify_building_type,
    compute_rent_unit_price_ping,
    compute_sale_unit_price_ping,
    format_data_period,
    is_residential,
    quantiles,
)


class TestPipelineCleaning(unittest.TestCase):
    def test_sale_unit_price_strips_parking(self) -> None:
        row = {
            "總價元": "22000000",
            "建物移轉總面積平方公尺": "132.2314",
            "車位移轉總面積平方公尺": "33.05785",
            "車位總價元": "2000000",
            "單價元平方公尺": "",
        }
        unit_ping, area_ping, net_total = compute_sale_unit_price_ping(row)
        self.assertIsNotNone(unit_ping)
        self.assertAlmostEqual(net_total, 20_000_000, delta=1)
        self.assertAlmostEqual(area_ping, 30.0, delta=0.05)
        self.assertAlmostEqual(unit_ping, 666_666.7, delta=100)

    def test_rent_unit_price_strips_parking(self) -> None:
        row = {
            "總額元": "33000",
            "建物總面積平方公尺": str(30 * SQM_PER_PING),
            "車位面積平方公尺": str(10 * SQM_PER_PING),
            "車位總額元": "3000",
            "單價元平方公尺": "",
        }
        unit_ping, area_ping, net_rent = compute_rent_unit_price_ping(row)
        self.assertIsNotNone(unit_ping)
        self.assertAlmostEqual(net_rent, 30_000, delta=1)
        self.assertAlmostEqual(area_ping, 20.0, delta=0.05)
        self.assertAlmostEqual(unit_ping, 1_500.0, delta=5)

    def test_residential_filter(self) -> None:
        self.assertTrue(is_residential("住宅大樓(11層含以上有電梯)", "住家用", "房地(土地+建物)+車位"))
        self.assertFalse(is_residential("住宅大樓(11層含以上有電梯)", "商業用", "房地(土地+建物)"))
        self.assertFalse(is_residential("工廠", "工業用", "房地(土地+建物)"))
        self.assertFalse(is_residential("其他", "停車空間", "車位"))

    def test_building_age_and_area_classification(self) -> None:
        self.assertEqual(classify_building_type("住宅大樓(11層含以上有電梯)"), "電梯大樓/華廈")
        self.assertEqual(classify_building_type("公寓(5樓含以下無電梯)"), "公寓")
        self.assertEqual(classify_building_type("透天厝"), "透天厝")
        self.assertEqual(classify_building_type("套房(1房1廳1衛)"), "套房")

        self.assertEqual(classify_age_group("1150901", "1100501"), "10年內")
        self.assertEqual(classify_age_group("1150901", "0950501"), "10–30年")
        self.assertEqual(classify_age_group("1150901", "0800501"), "30年以上")

        self.assertEqual(classify_area_group(12.5), "15坪以下")
        self.assertEqual(classify_area_group(22.0), "15–30坪")
        self.assertEqual(classify_area_group(35.0), "30坪以上")

    def test_format_data_period(self) -> None:
        self.assertEqual(
            format_data_period(["114S4", "115S1", "115S2", "115S3", "當期"]),
            "2025 Q4 – 2026 Q3（含當期最新）",
        )
        self.assertEqual(
            format_data_period(["114S4", "115S3"]),
            "2025 Q4 – 2026 Q3",
        )

    def test_yield_calculation(self) -> None:
        m = calc_yield_metrics([500_000.0] * 35, [1_250.0] * 35)
        self.assertIsNotNone(m)
        self.assertEqual(m["gross_yield_pct"], 3.0)
        self.assertEqual(m["price_to_rent_years"], 33.3)
        self.assertEqual(m["confidence"], "high")

    def test_quantiles(self) -> None:
        q = quantiles([10.0, 20.0, 30.0, 40.0, 50.0])
        self.assertEqual(q, (20.0, 30.0, 40.0, 30.0))

    def test_processed_outputs_exist_and_valid(self) -> None:
        summary_path = PROCESSED_DIR / "summary.json"
        if summary_path.exists():
            data = json.loads(summary_path.read_text(encoding="utf-8"))
            meta = data["metadata"]
            self.assertIn("data_period", meta)
            self.assertIn("last_updated", meta)
            self.assertRegex(meta["last_updated"], r"^\d{4}-\d{2}-\d{2}$")
            self.assertGreaterEqual(meta["clean_sale_rows"], 100_000)
            self.assertGreaterEqual(meta["clean_rent_rows"], 100_000)
            self.assertGreaterEqual(len(data["counties"]), 20)
            self.assertGreaterEqual(len(data["districts"]), 200)
            self.assertTrue(all("mortgage_rate" in pt for pt in data["national"]["trend"]))
            self.assertIn("moi_subsidy", data["national"]["tracks"])

            # Verify 3-tier age and area buckets exist on major districts
            daan = next((d for d in data["districts"] if d["id"] == "臺北市_大安區"), None)
            self.assertIsNotNone(daan)
            self.assertIn("10年內", daan["by_age"])
            self.assertIn("10–30年", daan["by_age"])
            self.assertIn("30年以上", daan["by_age"])
            self.assertIn("15坪以下", daan["by_area"])
            self.assertIn("15–30坪", daan["by_area"])
            self.assertIn("30坪以上", daan["by_area"])
            self.assertIn("moi_subsidy", daan["tracks"])

            svg_path = PROCESSED_DIR / "tw_county_svg.json"
            self.assertTrue(svg_path.exists())
            svg = json.loads(svg_path.read_text(encoding="utf-8"))
            self.assertEqual(len(svg["counties"]), 22)


if __name__ == "__main__":
    unittest.main()
