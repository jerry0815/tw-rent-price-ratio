"""Unit tests for Taiwan Rent-to-Price Ratio ETL cleaning and ratio calculations."""

import json
import unittest
from pathlib import Path

from pipeline.config import PROCESSED_DIR, SQM_PER_PING
from pipeline.process_data import (
    calc_yield_metrics,
    classify_age_group,
    classify_building_type,
    compute_rent_unit_price_ping,
    compute_sale_unit_price_ping,
    is_residential,
    quantiles,
)


class TestPipelineCleaning(unittest.TestCase):
    def test_sale_unit_price_strips_parking(self) -> None:
        row = {
            "總價元": "22000000",
            "建物移轉總面積平方公尺": "132.2314",  # 40 ping total
            "車位移轉總面積平方公尺": "33.05785",  # 10 ping parking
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

    def test_building_and_age_classification(self) -> None:
        self.assertEqual(classify_building_type("住宅大樓(11層含以上有電梯)"), "電梯大樓/華廈")
        self.assertEqual(classify_building_type("公寓(5樓含以下無電梯)"), "公寓")
        self.assertEqual(classify_building_type("透天厝"), "透天厝")
        self.assertEqual(classify_building_type("套房(1房1廳1衛)"), "套房")
        self.assertEqual(classify_age_group("1150901", "0800501"), "30年以上")
        self.assertEqual(classify_age_group("1150901", "1050501"), "未滿30年")

    def test_yield_calculation(self) -> None:
        # 500,000/ping sale, 1,250/ping/mo rent -> 15,000/yr / 500,000 = 3.00%, P/R = 33.3y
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
            self.assertGreaterEqual(data["metadata"]["clean_sale_rows"], 100_000)
            self.assertGreaterEqual(data["metadata"]["clean_rent_rows"], 100_000)
            self.assertGreaterEqual(len(data["counties"]), 20)
            self.assertGreaterEqual(len(data["districts"]), 200)
            svg_path = PROCESSED_DIR / "tw_county_svg.json"
            self.assertTrue(svg_path.exists())
            svg = json.loads(svg_path.read_text(encoding="utf-8"))
            self.assertEqual(len(svg["counties"]), 22)


if __name__ == "__main__":
    unittest.main()
