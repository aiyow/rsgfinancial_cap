# RSG Condo water consumption forecasting

The system predicts **next month's water consumption in cubic metres (m³) for each unit** and estimates the water charge. The default model is **ordinary least-squares linear regression**, fitted to each unit's own readings. A fixed rule temporarily switches the forecast to **Stable Recent Months** when it finds a qualifying recent spike or unexpected zero.

The backend implements the regression formula directly in JavaScript. The formula and switching rules are written in the code. The model learns its slope and intercept from the readings each time the forecast is built. [Forecast model source](../backend/services/analytics.js#L79)

## Input data and eligibility

| Input | How forecasting uses it |
| --- | --- |
| Unit ID | Groups readings so each unit gets its own fit. |
| Calendar month | Orders the observations, checks for gaps, and determines the forecast month. |
| Opening and closing meter readings | Computes actual consumption as closing minus opening. |
| Validation status | Determines which readings can enter the model. |
| Water rate per m³ | Converts predicted consumption into an estimated charge using the source billing period's rate. |

The backend reads PostgreSQL meter and billing records. Live billing periods become eligible when they are forwarded or closed. Historical analytics periods become eligible when their readings are marked visible. The workbook importer reads the unit and meter readings into the historical workflow. The forecasting job reads the resulting database records. [Period eligibility](../backend/services/analytics.js#L17) · [Workbook importer](../backend/routes/analyticsImportRoutes.js#L80) · [Forecast data query](../backend/services/analytics.js#L362)

The model needs **5–12 consecutive valid monthly readings**, ending in the source month. It stops collecting earlier months at a gap or invalid reading. A valid zero is a usable observation. A missing source-month reading or fewer than five valid consecutive readings yields **Insufficient data**. If the source reading is flagged, the forecast has **Flagged reading** status. The interface shows unavailable predictions as **No forecast**. [Training window and forecast statuses](../backend/services/analytics.js#L276) · [Display labels](../frontend/src/utils/forecastModelLabel.js)

## How the forecast is calculated

### Linear Regression

The model assigns each selected month an index starting at zero. It fits a line to the month's consumption and evaluates that line at the next index. If the fitted value is below zero, the system uses zero.

For example, five monthly readings of **2, 4, 6, 8, and 10 m³** produce a next-month forecast of **12 m³**. At an illustrative source-period rate of **₱23 per m³**, the estimated water charge is **₱276.00**. The system rounds predicted volume to three decimal places and the charge to two. [Regression formula](../backend/services/analytics.js#L103) · [Charge calculation](../backend/services/analytics.js#L326)

### Stable Recent Months

The active policy, `regression_first`, checks the latest **three** months in the valid training window, starting with the newest. Each month under review needs **five preceding valid months** to establish its baseline.

| Event | What triggers the backup |
| --- | --- |
| Usage spike | The reading exceeds the preceding five-month median by more than the largest of **3 m³**, **75% of that median**, or **three times the median absolute deviation** from that median. |
| Unexpected zero | The reading is zero, the preceding five-month median is at least **1 m³**, and the three readings immediately before the zero are all positive. |

The system averages three values equally: **last month's consumption, the last three months' mean, and the last five months' median**. For example, if the six latest valid readings are **6, 6, 6, 6, 6, and 15 m³**, the last reading triggers the backup. The three inputs to the backup are **15, 9, and 6 m³**, giving a forecast of **10 m³**.

The backup retains the actual readings in its calculation. When the last qualifying event leaves the three-month window, the system returns to regression. A nonzero usage drop can appear in the separate usage review. The forecast switches only for a qualifying spike or unexpected zero. [Usage change thresholds](../backend/services/analytics.js#L29) · [Model selection](../backend/services/analytics.js#L249)

## Saved forecasts and accuracy

The backend saves the prediction, estimated charge, model name, sample count, and status in `billing_forecasts`. Forwarding a billing batch or publishing historical readings can regenerate affected forecasts. Admin and Collector can also run the forecast refresh from Analytics. [Saved forecasts](../backend/services/analytics.js#L389) · [Forecast refresh](../backend/routes/analyticsRoutes.js#L39) · [Billing batch forwarding](../backend/routes/billingPeriodRoutes.js#L559)

Analytics pairs a ready forecast with a valid actual reading for the **same unit and target calendar month**. It compares the forecast with two benchmarks on the same eligible pairs: **last month's usage** and the **three-month average**. The dashboard excludes zero-actual pairs for units with no prior valid positive usage and reports how many pairs it evaluated or excluded. [Actual-reading match](../backend/routes/analyticsRoutes.js#L117) · [Dashboard scoring and exclusions](../backend/services/analytics.js#L827)

| Metric | Meaning |
| --- | --- |
| **MAE** | Mean absolute error in m³. |
| **RMSE** | Root mean squared error in m³. Larger misses have more influence. |
| **WAPE** | Total absolute error divided by total actual consumption, expressed as a percentage. It is unavailable when the total actual consumption is zero. |
| **Displayed accuracy** | `max(0, 100 − WAPE%)`. For example, 43.20% WAPE produces a dashboard score of 56.80%. |

The project recorded a retrospective comparison on **551 eligible unit-month pairs**. The current regression-first policy scored **2.494 m³ MAE** and **43.20% WAPE**. The earlier `stable` policy scored **2.293 m³ MAE** and **39.73% WAPE** on the same pairs. The earlier policy is a separate model-selection policy. **Stable Recent Months** is also the name of the fallback used by the current policy. [Metric implementation](../backend/services/analytics.js#L340) · [Historical comparison report](../artifacts/regression-first/report.md)

## April–June 2025 workbook findings

In the earlier workbook audit, each of the three files contained readings for 142 units. Comparing one month's closing reading with the next month's opening reading showed that **133 units broke continuity from April to May**. In each mismatch, May opened below April's closing reading. **141 units matched from May to June**. Unit 317 was the only exception, with a **792.94 m³** discrepancy.

The pattern suggests overlapping or mislabeled April and May reading intervals. The original meter logs are needed to establish the actual dates. In the workbook backtest, using both months gave **38.30% WAPE**, dropping April alone gave **61.81%**, and starting in June gave **38.13%**, on the same **1,491** forecast/actual pairs. With April present, the continuity check flags the mismatched May readings. Removing April alone can let those May readings into training. Pending verification, use validated readings from June onward for experiments. The workbook results describe a local data check. The dashboard scores the records available in its database. [May workbook](../datasets/ML%20datasets%202025-2026/2025%20data/May%202025%20cleaned.xlsx) · [June workbook](../datasets/ML%20datasets%202025-2026/2025%20data/June%202025%20-%20Cleaned.xlsx) · [Meter validation](../backend/services/billing.js#L138)

## Current model scope

The active regression uses the month index as its predictor and historical monthly consumption as its learning target. Occupancy, resident count, weather, reading-interval length, and known leaks are potential predictors for a future model. A move-in or move-out affects the present model once its effect appears in the meter readings. Ridge regression is an option for future evaluation. The current estimated water charge reflects predicted volume and the source-period rate.
