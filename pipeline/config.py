"""Configuration constants and official data source definitions."""

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
LVR_RAW_DIR = RAW_DIR / "lvr"
MOI_RENT_RAW_DIR = RAW_DIR / "moi_rent_stats"
PROCESSED_DIR = DATA_DIR / "processed"
WEB_PUBLIC_DATA_DIR = PROJECT_ROOT / "web" / "public" / "data"

# 1 平方公尺 = 0.3025 坪；1 坪 = 3.305785 平方公尺
SQM_PER_PING = 3.305785

# 內政部實價登錄 Open Data 官方載點
LVR_CURRENT_URL = "https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip"
LVR_SEASON_URL_TEMPLATE = (
    "https://plvr.land.moi.gov.tw/DownloadSeason?season={season}&type=zip&fileName=lvr_landcsv.zip"
)

# 預設下載近 4 季 + 當期（滾動約 12 個月交易窗口，確保各鄉鎮市區具足夠樣本）
DEFAULT_SEASONS = ["114S4", "115S1", "115S2", "115S3"]

# 內政部 115 年上半年（截至 115/03/31 有效租約 83.3 萬筆）租金統計官方頁面與附件
MOI_RENT_STATS_PAGE = "https://pip.moi.gov.tw/Publicize/Info/E1080"
MOI_RENT_STATS_PDF_URLS = {
    "notes": "https://www.land.moi.gov.tw/upload/d1-20260813145232.pdf",
    "table1_total_by_district": "https://www.land.moi.gov.tw/upload/d2-20260813145232.pdf",
    "table2_county_summary": "https://www.land.moi.gov.tw/upload/d3-20260813145232.pdf",
    "table3_unit_price_by_district": "https://www.land.moi.gov.tw/upload/d4-20260813145232.pdf",
}

# 內政部實價登錄縣市英文字母代碼對應表
CITY_CODE_MAP = {
    "a": "臺北市",
    "b": "臺中市",
    "c": "基隆市",
    "d": "臺南市",
    "e": "高雄市",
    "f": "新北市",
    "g": "宜蘭縣",
    "h": "桃園市",
    "i": "嘉義市",
    "j": "新竹縣",
    "k": "苗栗縣",
    "m": "南投縣",
    "n": "彰化縣",
    "o": "新竹市",
    "p": "雲林縣",
    "q": "嘉義縣",
    "t": "屏東縣",
    "u": "花蓮縣",
    "v": "臺東縣",
    "w": "金門縣",
    "x": "澎湖縣",
    "z": "連江縣",
}

# 台灣區域分區（供儀表板快速篩選）
CITY_REGION_MAP = {
    "臺北市": "北部",
    "新北市": "北部",
    "基隆市": "北部",
    "桃園市": "北部",
    "新竹市": "北部",
    "新竹縣": "北部",
    "宜蘭縣": "北部",
    "苗栗縣": "中部",
    "臺中市": "中部",
    "彰化縣": "中部",
    "南投縣": "中部",
    "雲林縣": "中部",
    "嘉義市": "南部",
    "嘉義縣": "南部",
    "臺南市": "南部",
    "高雄市": "南部",
    "屏東縣": "南部",
    "花蓮縣": "東部",
    "臺東縣": "東部",
    "澎湖縣": "離島",
    "金門縣": "離島",
    "連江縣": "離島",
}

# 排除之非住宅用途關鍵字
NON_RESIDENTIAL_USE_KEYWORDS = (
    "商業用",
    "辦公",
    "工業用",
    "廠房",
    "工廠",
    "倉庫",
    "停車",
    "農舍",
    "農業",
    "店面",
    "店鋪",
    "店舖",
    "市場",
    "旅館",
    "飯店",
    "補習班",
    "診所",
    "事務所",
    "機房",
    "宗教",
)

# 排除之特殊買賣備註關鍵字（易嚴重扭曲行情）
SPECIAL_SALE_NOTE_KEYWORDS = (
    "親友",
    "員工",
    "共有人",
    "特殊關係",
    "急買急賣",
    "債權債務",
    "毛胚",
    "建商與地主合建",
    "合建分售",
    "畸零地",
    "法拍",
    "標售",
    "塔位",
    "墓地",
)

# 合理數值範圍（去除極端異常或登錄錯誤）
MIN_SALE_AREA_SQM = 10.0
MAX_SALE_AREA_SQM = 1000.0
MIN_SALE_PRICE_PER_PING = 50_000.0
MAX_SALE_PRICE_PER_PING = 3_500_000.0

MIN_RENT_AREA_SQM = 6.0
MAX_RENT_AREA_SQM = 600.0
MIN_RENT_TOTAL = 2_000.0
MAX_RENT_TOTAL = 300_000.0
MIN_RENT_PRICE_PER_PING = 150.0
MAX_RENT_PRICE_PER_PING = 6_000.0

# 內政部 115 年上半年（115/03 有效租約 83.3 萬件）官方公布基準參考（未匯入本地 PDF 時的縣市基準對照）
MOI_115H1_PUBLISHED_BENCHMARKS = {
    "period": "115年上半年（截至115/03/31，有效租約83.3萬件）",
    "source": "內政部國土管理署 300 億元中央擴大租金補貼專案統計",
    "national_total_rent_median": 8600,
    "county_total_rent_median": {
        "新北市": {"all": 13000, "whole_unit": 18000, "studio": 14000, "shared_room": 8000},
        "臺北市": {"all": 12500, "whole_unit": 21000, "studio": 15000, "shared_room": 9800},
        "桃園市": {"all": 10000, "whole_unit": 15000, "studio": 9000},
        "新竹市": {"whole_unit": 15000, "studio": 10000, "shared_room": 7000},
        "新竹縣": {"whole_unit": 15000, "studio": 10000, "shared_room": 7000},
        "臺中市": {"whole_unit": 15000},
    },
    "notable_district_unit_rent_studio": {
        "臺北市_大安區": 2175,
        "臺北市_內湖區": 2070,
        "臺北市_松山區": 2013,
    },
}
