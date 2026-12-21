# 台灣租金房價比分析平台 (Taiwan Rent-to-Price Ratio Explorer)

整合**內政部實價登錄 Open Data（買賣與租賃）**與**內政部「全國行政區租金統計」**之自動化資料管線與互動式視覺化分析平台，以「去車位純住宅每坪單價」為公平基準，查詢與比較全台 22 縣市、246+ 行政區的毛租金投報率與房價租金比（回本年數）。

> **線上網站（GitHub Pages）**：https://jerry0815.github.io/tw-rent-price-ratio/

## 核心特色

- **自動化資料管線 (`pipeline/`)**
  - 一鍵自動抓取內政部 `plvr.land.moi.gov.tw` 近四季與最新當期實價登錄批次檔（涵蓋買賣 `*_a.csv` 與租賃 `*_c.csv`，清洗後逾 20 萬筆住宅買賣、17 萬筆住宅租賃）。
  - 內建**車位拆算**（分離車位面積與車位價格）、**純住宅過濾**、**特殊親友交易排除**與**離群值保護**。
  - 輸出標準化 **SQLite 資料庫** (`data/processed/tw_rent_price.sqlite`)、**Excel 友善 CSV** (`data/processed/districts.csv`) 與前端聚合 JSON (`data/processed/summary.json`)。
  - 支援**多軌租金口徑切換**：
    1. **全體實價租賃**：涵蓋全台 246 行政區，樣本覆蓋率最高。
    2. **一般市場租賃（排除社宅）**：過濾社會住宅包租代管折扣，真實呈現私人市場租屋投報率。
    3. **社宅包租代管**：檢視社會住宅租金與一般市場落差。
    4. **內政部租金補貼統計匯入器** (`pipeline/import_moi_rent_stats.py`)：支援匯入內政部不動產資訊平台 (`pip.moi.gov.tw/Publicize/Info/E1080`) 半年期「表三、全國各行政區租金單價四分位數」PDF 或 CSV，自動併入比較口徑。
- **互動式查詢儀表板 (`web/`)**
  - **台灣 22 縣市地理分布地圖**（含連江、金門、澎湖離島圖框），點擊縣市即時篩選。
  - **房價單價 vs. 租金單價散佈圖**：內建 2%～5% 投報率等值線，一眼判讀高投報與高房價低投報區域。
  - **近四季走勢圖**：對照全體實價 vs. 一般市場投報率季度變化。
  - **地區 PK 比較器**：並列比較最多 4 個行政區之投報率、回本年數與 30 坪租買試算。
  - **完整行政區排行表**：支援關鍵字搜尋、依建物型態（大樓／公寓／透天／套房）與屋齡（未滿 30 年／30 年以上）篩選、四分位數細項彈窗與篩選結果 CSV 匯出。

## 計算公式與方法論

為避免租屋樣本偏小坪數、買賣樣本偏中大坪數造成的「總價錯配」，本專案統一採用**每坪純住宅單價中位數**計算：

- **毛租金投報率（%）** = `(中位數月租金單價 × 12) ÷ 中位數買賣單價 × 100%`
- **房價租金比（回本年數）** = `中位數買賣單價 ÷ (中位數月租金單價 × 12)`
- **單位換算**：`1 坪 = 3.305785 平方公尺`

## 快速開始

### 1. 執行資料管線（下載最新實價登錄並產出分析資料）

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 下載近 4 季 + 當期實價登錄、清洗計算並同步至前端
python3 -m pipeline.run_all

# 若需指定自訂季度
python3 -m pipeline.run_all --seasons 114S4 115S1 115S2 115S3
```

### 2. （選用）匯入內政部「全國行政區租金統計」表三 PDF/CSV

因 `pip.moi.gov.tw` 偶有海外 IP 連線限制，於台灣本機下載內政部「表三、全國各行政區租金單價四分位數」PDF 或 CSV 後，置於 `data/raw/moi_rent_stats/` 並重新執行處理即可自動併入：

```bash
python3 -m pipeline.run_all --skip-fetch
```

### 3. 啟動互動式網頁儀表板

```bash
cd web
npm install
npm run dev
```

### 4. 執行單元測試

```bash
python3 -m unittest discover -s tests -v
```

## 專案結構

```text
tw-rent-price-ratio/
├── pipeline/
│   ├── config.py                # 端點、縣市代碼、清洗規則與官方基準常數
│   ├── fetch_lvr.py             # 內政部實價登錄 ZIP 自動下載器
│   ├── import_moi_rent_stats.py # 內政部全國行政區租金統計 PDF/CSV 解析器
│   ├── process_data.py          # 核心清洗、車位拆算、統計與 SQLite/JSON/CSV 產出
│   ├── build_map_paths.py       # 台灣 22 縣市 GeoJSON 簡化 SVG 路徑產生器
│   └── run_all.py               # 一鍵更新與同步至前端
├── data/processed/              # 清洗後的 JSON、CSV 與地圖路徑
├── web/                         # Vite + Vanilla JS/CSS 互動式網頁儀表板
└── tests/                       # ETL 清洗與公式計算單元測試
```

## 資料來源與免責聲明

- 不動產買賣與租賃資料：內政部不動產交易實價查詢服務網 Open Data（政府資料開放授權條款第 1 版）
- 租金統計基準參考：內政部國土管理署全國行政區租金統計資訊
- 台灣縣市界線圖資：g0v `twgeojson`
- 本工具計算之毛租金投報率未扣除房屋稅、地價稅、管理費、修繕與空置率，僅供研究與趨勢觀察參考。
