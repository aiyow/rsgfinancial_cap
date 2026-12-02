# RSG Condo water consumption forecasting

ReSiDens uses **Ridge Regression** to predict next month's water consumption in cubic metres (m³) for each unit and estimate its water charge. The default backend fits Ridge using meter readings available through the source month. A unit qualifies with at least **five consecutive valid months**. A configured, approved Ridge artifact uses its release cutover. [Forecast generator](../backend/services/analytics.js) · [Ridge configuration](../backend/services/ridgeForecast.js)

The history-fitted model starts with last month's usage and the latest three-month average. It tests saved billable area, usage two months before the forecast, usage in the same month last year, daily-rate normalization for a fixed billing cycle, the six-month median, and target-month seasonality. Each candidate must lower pooled WAPE on the same units across at least two recent target months, with each forecast trained on earlier readings. A unit with a missing optional input uses a simpler fitted model. These checks treat the saved unit area as constant over the evaluated history.

ReSiDens labels its 5th-to-5th billing cycles by their closing month. A July reading covers June 5 to July 5, so it uses 30 days. The forecast for August covers July 5 to August 5, so it uses 31 days. An installation whose workbooks use opening-month labels can set `RIDGE_FORECAST_CYCLE_MONTH_LABEL=opening`. An explicit empty override disables cycle-based inputs. For imported readings, date calculations use the billing schedule because imports store calendar-month dates. A daily-rate model divides each usage lag by its own cycle length, divides the three-month total by the number of days in those three cycles, and multiplies the predicted daily usage by the target cycle's length.

## Why the imported months originally showed zero forecasts

Before this change, a local PostgreSQL check matched the seven rows visible in the Billing Associate screenshot. **June through December 2025** each had **142 readings, zero flagged readings, and zero saved forecast rows**. All seven periods were visible to analytics. The configured local Ridge preview artifact had **January 1, 2026** as its first source month, and the database contained only 2025 periods. The earlier preview applied the artifact's cutover to the rebuild and skipped all seven periods.

The **source month** is the last month of actual readings used. The **forecast month** is the calendar month immediately after it. Under the earlier preview, the January cutover skipped December as a source for the **January 2026** forecast. The current preview rebuilds December using a separate model fitted only with actuals available through December. [Target-month calculation](../backend/services/analytics.js#L96)

### What the history columns mean

| Display | Meaning in the current code |
| --- | --- |
| **142 Readings** | The source import has 142 saved meter-reading rows. |
| **0 Flagged** | Zero readings in that source period currently have the database status `FLAGGED`. |
| **Forecast Month = –**, **Ready Forecasts = 0** | There are no saved forecast rows for that source period. The table gets the forecast month from saved rows. |
| **Forecast Month has a date**, **Ready Forecasts = 0** | The generator saved rows for that source period. Every row has an unavailable status, such as `INSUFFICIENT_DATA` or `FLAGGED_READING`. |
| **Ready Forecasts > 0** | That many units have a saved `READY` estimate. A valid prediction of 0 m³ counts as ready. |

The history page displays the counts from `GET /api/analytics/imports`. An approved-release rebuild can skip a successfully imported month when its source date falls before the cutover. [Import listing query](../backend/routes/analyticsImportRoutes.js#L260) · [History table](../frontend/src/pages/admin/WaterHistoryImportPage.jsx#L226)

### What the saved readings can produce

A local rebuild verified the following results from the saved June–December readings.

| Source import | Consecutive readings per unit | Forecast target | Ready | Model for the ready units |
| --- | ---: | --- | ---: | --- |
| June 2025 | 1 | July 2025 | 0 | Insufficient data for all 142 units |
| July 2025 | 2 | August 2025 | 0 | Insufficient data for all 142 units |
| August 2025 | 3 | September 2025 | 0 | Insufficient data for all 142 units |
| September 2025 | 4 | October 2025 | 0 | Insufficient data for all 142 units |
| October 2025 | 5 | November 2025 | 142 | Ridge Regression |
| November 2025 | 6 | December 2025 | 142 | Ridge Regression |
| December 2025 | 7 | January 2026 | 142 | Ridge Regression |

### How to rebuild forecasts

Open **Predictive & Prescriptive Water Analytics → Refresh forecasts** to recalculate forecasts from saved readings. Once actual readings show in Analytics, the refresh button is available even before the first forecast. An authenticated Billing Associate, Admin, or Super Admin can also run the rebuild through `POST /api/analytics/refresh-forecasts`. Confirming a workbook automatically generates statuses and forecasts for affected periods. [Analytics page](../frontend/src/pages/shared/AnalyticsPage.jsx#L133) · [Refresh endpoint](../backend/routes/analyticsRoutes.js#L43)

## Which model the backend uses

| Backend configuration | Generation behavior |
| --- | --- |
| No artifact cutover configured | Rebuilds all eligible source periods with Ridge fitted through each source month. An offline model file is optional. |
| Valid cutover and usable approved Ridge artifact | Uses Ridge on or after the cutover. Excludes earlier source periods from generation and leaves previously saved forecasts for them in place. |
| Local preview enabled without an approved artifact | Rebuilds all eligible source periods with Ridge. A valid preview artifact is used starting with its first source month. Earlier months, or all months when the preview artifact is unavailable, use coefficients fitted through their own source months. |
| Valid cutover with a missing, unreadable, incompatible, or disallowed artifact and preview disabled | Attempts eligible source periods on or after the cutover. Units with sufficient readings receive `INSUFFICIENT_DATA` and the reason “The Ridge Regression model is unavailable.” Earlier sources remain outside the rebuild. |
| Malformed nonempty cutover and preview disabled | The effective cutover becomes `9999-12-01`, which skips ordinary calendar periods. Use a date in `YYYY-MM-01` format. |

The runtime validates that an artifact's `firstSourceMonth` equals the configured cutover and caches the release in the running backend. Restart after changing the artifact or its configuration. The backend can fit its default Ridge model during the rebuild. The approval process below applies to optional offline artifacts. [Artifact loading and validation](../backend/services/ridgeForecast.js#L34) · [Forecast refresh transaction](../backend/services/analytics.js#L931)

## Optional Ridge artifact training and release

From the backend directory, review the actual meter history first. Choose the last verified month and exclude any suspect imports with repeated `--exclude YYYY-MM` arguments. The exporter reads PostgreSQL without writing to it. It excludes workbooks named as fake, simulated, or synthetic. Keep its output in a private location because it includes internal unit IDs and consumption.

```powershell
$forecastRun = Join-Path ([IO.Path]::GetTempPath()) ('residens-ridge-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $forecastRun
$examples = Join-Path $forecastRun 'ridge-examples.json'
npm run forecast:export -- --through 2026-09 --out $examples
python -m pip install "numpy>=2,<3"
python scripts/trainRidgeForecast.py $examples --report (Join-Path $forecastRun 'ridge-report.json') --model (Join-Path $forecastRun 'ridge-model.json')
```

Ridge uses validated meter history from June 2025 and requires five consecutive valid months per unit. The base model uses the source month's usage and the mean of the latest three months. The exporter reads billable area from the Unit Directory. Use `--areas` with a JSON mapping of internal unit IDs to positive areas in m² if staff have verified a different set for the training period. The trainer tests the same optional inputs as the history-fitted model plus unit ID. The exporter includes the configured cycle-label convention and the trainer stores it with the artifact so prediction uses the same calendar. The trainer retains optional inputs when rolling validation improves WAPE without increasing MAE. At runtime, the backend tries the saved models in order and can use the two-input model when richer inputs are unavailable. It uses pre-trained coefficients with standardized inputs and clamps negative results to zero. [Ridge inputs and estimate](../backend/services/analytics.js) · [Ridge inference](../backend/services/ridgeForecast.js)

The production trainer needs at least **12 eligible target months** after the five-reading warm-up, with six for initial training, at least three for rolling validation, and the last three held out. Each eligible training target requires an actual reading for the predicted month. To approve the artifact, the candidate must beat history-fitted Ridge and the strongest simple baseline on both holdout MAE and WAPE, achieve RMSE no higher than history-fitted Ridge, and retain coverage for the comparable pairs. The exporter computes each Ridge baseline from readings available through its source month. Regenerate older training exports to include that baseline. The report includes research results for units with three or four months when available. Exit code 2 indicates that the data or model missed the training requirements. Use new output filenames for subsequent runs. [Ridge trainer](../backend/scripts/trainRidgeForecast.py) · [Training exporter](../backend/scripts/exportRidgeForecast.js)

Use the offline production artifact after the report approves it. Put the approved artifact in the backend deployment or mount it at a readable path. Configure `RIDGE_FORECAST_MODEL_PATH` and set `RIDGE_FORECAST_CUTOVER_MONTH` to the file's `firstSourceMonth` in `YYYY-MM-01` form. Run `npm run forecast:preflight` with that configuration before releasing. Deploy and refresh forecasts from Analytics. Every new forecast from the cutover uses Ridge. Earlier saved forecast labels remain available. If the configured model is unavailable, affected units show **No forecast** with the reason. Restore the previous validated Ridge artifact together with its cutover setting and refresh to recover from a failed model update.

For local preview, set `RIDGE_FORECAST_LOCAL_PREVIEW=true` on a non-production backend connected to loopback PostgreSQL. A configured preview artifact uses its saved coefficients starting at its first source month. Earlier source months use the default history-fitted Ridge model.

To build an optional preview artifact offline, add `--local-preview` to the training command. That command requires at least three eligible target months and positive measured usage. The dashboard labels preview forecasts **Ridge Regression · Local preview**. Its coverage and charts use the latest imported source period with saved Ridge rows and show actuals through that source and the next-month projection when estimates are ready. [Local preview trainer](../backend/scripts/trainRidgeForecast.py#L208) · [Local runtime fitting](../backend/services/analytics.js#L181)

## Input data and eligibility

| Input | How forecasting uses it |
| --- | --- |
| Unit ID | Groups readings so each unit gets its own fit. |
| Calendar month | Orders the observations, checks for gaps, and determines the forecast month. |
| Opening and closing meter readings | Computes actual consumption as closing minus opening. |
| Validation status | Determines which readings can enter the model. |
| Water rate per m³ | Converts predicted consumption into an estimated charge using the source billing period's rate. |

The backend reads PostgreSQL meter and billing records. Live billing periods become eligible when they are forwarded or closed. Historical analytics periods become eligible when their readings are marked visible. The workbook importer reads the unit and meter readings into the historical workflow. The forecasting job reads the resulting database records. [Period eligibility](../backend/services/analytics.js#L17) · [Workbook importer](../backend/routes/analyticsImportRoutes.js#L80) · [Forecast data query](../backend/services/analytics.js#L235)

The model needs **5–12 consecutive valid monthly readings**, ending in the source month. It stops collecting earlier months at a gap or invalid reading. A valid zero is a usable observation. A missing source-month reading or fewer than five valid consecutive readings yields **Insufficient data**. If the source reading is flagged, the forecast has **Flagged reading** status. The interface shows unavailable predictions as **No forecast**. [Training window and forecast statuses](../backend/services/analytics.js#L101) · [Display labels](../frontend/src/utils/forecastModelLabel.js)

### Workbook and meter validation

1. In **Analytics History Import**, select the month covered by the workbook. The importer assigns all its readings to that month and uses the first worksheet of a single `.xlsx` file up to 5 MiB. The required headers are `UNIT` (or `UNITS`), `PREVIOUS`, and `PRESENT` (or `CURRENT`). Each unit in the database must appear exactly once with two non-negative numeric readings. Optional `WRATE` or `WATER RATE` supplies a consistent positive rate with up to two decimal places. Without a workbook rate, the import reuses the saved rate for that month, then looks for the latest positive rate from that month or earlier, then the earliest later positive rate. [Workbook parser](../backend/routes/analyticsImportRoutes.js#L80) · [Rate lookup](../backend/routes/analyticsImportRoutes.js#L171)
2. **Preview** validates the workbook format and warns when the closing reading is lower than the opening reading. **Confirm import** saves a visible historical period and revalidates imported history in chronological order, so the saved flagged count can differ from the preview. If the selected month already has a live billing batch, the import verifies the rate and readings against that batch and reuses it when they match. [Preview and import handlers](../backend/routes/analyticsImportRoutes.js#L311)
3. A closing reading below opening is flagged. The backend also flags an opening reading that differs from the previous recorded closing by more than **0.001 m³**. A recognized meter reset can stay `VALID`: the new opening is near zero, the new closing is at least the new opening, and the older closing exceeds the new closing by more than the tolerance. The forecasting code checks the stored validity and calendar continuity, so a reset row marked `VALID` can count in the same window. The historical continuity check uses the previous imported observation. The forecast window checks actual month-by-month adjacency independently. [Meter validation](../backend/services/billing.js#L139) · [Historical revalidation](../backend/routes/analyticsImportRoutes.js#L187) · [Consecutive-month selection](../backend/services/analytics.js#L101)
4. Ridge reads eligible records from **June 2025** onward. It drops any months excluded in the artifact and filters historical source readings whose original workbook filename matches `fake`, `simulat`, or `synthetic` case-insensitively. A skipped observation can create a gap for Ridge even if the import's reading and flagged counts look normal. [Ridge history filter](../backend/services/ridgeForecast.js#L4) · [Ridge feature window](../backend/services/analytics.js#L119)

## How the forecast is calculated

### Enter water and occupancy history

1. In the **Super Admin** portal, go to **Manage → Water Forecast Data → Upload Water History**. Choose the closing month, select the Excel workbook, click **Preview**, review any warnings, and click **Confirm import**. For example, a workbook covering June 5 to July 5 is labeled July. The same page lists saved imports and offers their Excel downloads.
2. Go to **Manage → Water Forecast Data → Occupancy History → Record Change**, select a unit, and enter the effective date and status. For an occupied unit, enter a whole headcount or select **Headcount unknown**. Vacancy has a headcount of zero. Add the occupancy type and a note when available. Select **This date is a verified move-in** only if the date is known. Use the current-occupancy panel to review upcoming changes and confirm a record that is still accurate. The confirmation reminder defaults to six months and can be configured with `OCCUPANCY_STALE_MONTHS`.
3. Open **History → Recorded activity** to filter and export activity. **Import verified baselines** is optional and uses one verified entry per unit at the start of the first imported cycle. If the original status is unknown, use **Record Change** for the earliest status and effective date you can verify. The CSV template uses `UNIT,EFFECTIVE DATE,STATUS,HEADCOUNT,TYPE` and dates in `YYYY-MM-DD` format. Use `UNKNOWN` in HEADCOUNT for a verified occupied unit whose count is unknown. Click **Preview CSV**, review the results, then **Confirm import**.
4. Open **History → Water-based estimates** for June–December 2025. The view uses up to three consecutive valid readings strictly before each month. It skips May 2025 and simulated imports, and stops at a missing or flagged reading. The app divides total prior liters by total prior billing days, then uses a reference band of 80–150 liters per person per day to show a rough headcount range. It rounds the range outward to whole people. Positive use below the reference band appears as below one full-time equivalent. Zero use and insufficient readings leave headcount unknown. The estimates create no occupancy revisions. [Metered water reference, section 37.2](https://metromidsayap-water.gov.ph/wp-content/uploads/2023/03/URR-2023-March-2023.pdf#page=22)
5. In **Water Analytics → Forecast Quality Metrics → Factor Comparison**, run **Evaluate Factors** to score **Baseline + estimated headcount**. This evaluation-only feature divides average daily use by the midpoint of the reference band. **Baseline + recent water activity** tests the share of the last three valid cycles with positive usage. Rolling comparison uses the same eligible forecasts. Verified occupancy and move-in still require dated records.
6. Ridge divides occupied days and person-days by the cycle length. An occupied unit with an unknown headcount can still contribute its occupied days. For existing month-based forecasts the model only has the configured schedule, so it uses changes recorded before midnight at the start of the cycle in Manila. A change already on file can take effect later in the cycle. The interval service accepts verified opening and closing dates and a forecast timestamp when those are available.

For an existing database, run `npm run occupancy:migrate` from the backend directory before opening the Occupancy History page. The built-in closing-month convention applies to occupancy dates for this property's 5th-to-5th water cycles. `npm run occupancy:rollback` restores the previous occupancy schema behavior and archives the new event metadata. Reapplying the migration restores that metadata.

## Weather, calendar, and factor evaluation

1. Run `npm run forecast:migrate` in the backend directory to install the archive, calendar, evaluation, forecast-detail tables, and academic range fields. The command seeds the verified national dates from the Philippine annual proclamations for 2025–2027, cross-checked with the Philippine data in date-holidays. The published dates take priority over library estimates. `npm run forecast:rollback` archives these tables so a later migration can restore them.
2. Set `FORECAST_WEATHER_ACCESS=non-commercial` for eligible academic or other non-commercial use. For commercial use, set `FORECAST_WEATHER_ACCESS=customer` and supply the customer key through `FORECAST_WEATHER_API_KEY`. Set the property’s latitude and longitude with `FORECAST_WEATHER_LATITUDE` and `FORECAST_WEATHER_LONGITUDE`. Weather requests use the Manila timezone. [Open-Meteo terms](https://open-meteo.com/en/terms) · [Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api)
3. Go to **Manage → Water Forecast Data → Weather**. Use **Sync weather** to start or retry the backfill from 2020, and **Check status** to refresh the sync status and history. Select a year in **Monthly weather history** to see average temperature, total rainfall, and coverage by calendar month. The table identifies incomplete months and days still marked provisional.
4. In **Holiday Calendar**, **Academic breaks** shows PUP Sta. Mesa’s published Christmas and long vacations and any staff entries. Use **Edit** to adjust a PUP range. The calendar displays the original published dates alongside the staff revision. Use **Add academic break** for another campus or **Add holiday** for a holiday or long weekend. Enter the start date and, for a range, the inclusive end date. An optional source link can point to the published schedule. The vacation feature counts each known date once per billing cycle and assigns the closing day to the next cycle. A covered PUP cycle without a vacation gets zero. Months outside the published coverage with no break on file have an unknown value. Staff entries and corrections apply to cycles opening after they were saved. [PUP University Calendar](https://www.pup.edu.ph/about/calendar)
5. As a Super Admin, go to **Water Analytics → Forecast Quality Metrics → Factor Comparison** to see the candidate results or run **Evaluate Factors**. A local candidate needs four scored cycles, sufficient coverage, and lower MAE and WAPE to be selected. The monthly import rebuilds affected periods using stored inputs. The backend also checks the latest forecast nightly at 02:15 Manila time. Manual and nightly evaluation preserve saved forecasts when no candidate passes. A configured approved artifact controls its release. The training exporter includes academic break days for comparison in future offline artifacts.
6. In the Admin or Super Admin portal, select **Why this forecast?** for a forecast with recorded details. The feature-set version identifies the model configuration or release associated with the forecast. The drawer shows each standardized input used and reports when a simpler model was selected because inputs for the preferred model were unavailable. Older saved rows can have no details because their original fitted coefficients were not stored. Academic vacation days describe the building’s local calendar. A student-specific effect would require dated evidence about which units house affected residents.

In the calendar editor, choose **Delete entry** to remove a staff-created range or **Reset to published dates** to clear a PUP override. Both actions are dated revisions. Earlier cycles keep the calendar information available when they opened.

The evaluation compares up to five recent target cycles, trains each fold on earlier cycles, and tunes alpha using earlier rolling splits. Candidates use complete cases, and the incumbent and simple benchmarks are scored on the same pairs for each candidate. Promotion requires four comparable cycles, 60% training and evaluation coverage, and at least 2% relative improvement on both MAE and WAPE by default. Set those thresholds with `FORECAST_FACTOR_MIN_COVERAGE` and `FORECAST_FACTOR_MARGIN`. A confirmed vacant cycle contributes zero headcount to the predictor. Unverified counts remain missing.

Forecast weather uses the same calendar window in up to five prior years with complete, nonprovisional weather. Both historical and live forecasts use this climatology. For month-labeled meter records, cycle dates come from the confirmed 5th-to-5th schedule. The underlying interval functions can use verified actual dates when supplied.

The default model pools training examples across units. Each example uses three consecutive valid months to predict the actual reading immediately after them. The predictors are usage in the latest input month and the mean usage across the three input months. The backend standardizes both predictors, fits Ridge with a penalty of 1, and limits all training examples to actuals through the forecast source month. For example, when October is the fifth valid month, the model can learn from September and October actuals to forecast November.

At prediction time, each unit still needs at least five consecutive valid readings through the source. The six-month median uses the last six consecutive valid months and reflects typical use when one month spikes. With five valid months, a unit can use a fitted model without the median. If seasonality is selected, the model uses sine and cosine of the forecast month to represent its position in the yearly cycle. Negative estimates are clamped to zero. The predicted volume is rounded to three decimals and multiplied by the source water rate to estimate the charge, rounded to two decimals. The five-to-twelve-month window controls per-unit eligibility and sample count. The pooled fit can use older eligible examples.

Usage spikes, unexpected zeros, and drops still feed the separate usage review. Forecast generation uses Ridge for those cases. The old Linear Regression and Stable Recent Months results are recorded in the historical comparison below. [Ridge generation](../backend/services/analytics.js)

## Comparison used to retire the previous policy

A read-only backtest compared the default history-fitted Ridge with the former Linear Regression plus Stable Recent Months policy on the same **1,234 eligible unit-month pairs** from November 2025 through July 2026. Each Ridge fit used only data through its forecast source month. Both policies had the same coverage on these months.

| Forecast method | MAE (m³) | RMSE (m³) | WAPE |
| --- | ---: | ---: | ---: |
| History-fitted Ridge | 2.018 | 3.680 | 35.05% |
| Former Linear Regression and Stable Recent Months | 2.160 | 3.879 | 37.51% |
| Previous month's usage | 2.044 | 3.904 | 35.50% |
| Three-month mean | 2.042 | 3.846 | 35.47% |

The separate local Ridge preview artifact, trained through January 2026, achieved **32.41% WAPE** and **1.860 m³ MAE** across the 820 matched pairs from February through July. The former policy had **36.15% WAPE** and **2.075 m³ MAE** on those pairs. The history-fitted approach beat the former policy in seven of nine months on WAPE. January and February favored the former policy.

## Saved forecasts and accuracy

The backend saves one row per unit and processed source period in `billing_forecasts`. It stores the source period ID, target date, predicted consumption, estimated charge, model name, sample count, slope and intercept where available, and the status and reason. Confirming or replacing an import, deleting an import, and forwarding a live batch can regenerate affected eligible periods. The manual refresh rebuilds eligible periods in chronological order in one transaction and updates the recommendations. Each path uses the same rules for local preview and approved releases. [Forecast storage](../backend/services/analytics.js#L262) · [Historical writes](../backend/routes/analyticsImportRoutes.js#L338) · [Billing batch forwarding](../backend/routes/billingPeriodRoutes.js#L560)

**Latest forecast coverage** shows the target and ready/excluded counts for the latest source with saved rows. In local Ridge preview the overview prefers the latest historical source with saved Ridge rows. The chart draws the projection past its latest actual point. When actuals for a forecast month arrive, look under **Historical forecasts versus actual readings** to review paired results. The unit view can display the saved reason when an estimate is unavailable. [Analytics overview](../backend/routes/analyticsRoutes.js#L155) · [Forecast chart logic](../frontend/src/utils/forecastChart.js#L18) · [Unit forecast display](../frontend/src/components/UnitWaterAnalytics.jsx#L218)

Analytics pairs a ready forecast with a valid actual reading for the **same unit and target calendar month**. The target month can be predicted as soon as its source qualifies. Scoring starts after matching actuals arrive and the history can also supply the baseline estimates. Analytics compares the same eligible pairs against **last month's usage** and the **three-month average**. It excludes zero-actual pairs for units with no prior valid positive usage through the source month. These exclusions affect evaluation, while valid zero readings still count for forecast eligibility. Historical results are retrospective because a refresh recalculates saved forecasts from today's eligible data and applicable model. [Actual-reading match](../backend/routes/analyticsRoutes.js#L110) · [Dashboard scoring and exclusions](../backend/services/analytics.js#L674)

| Metric | Meaning |
| --- | --- |
| **MAE** | Mean absolute error in m³. |
| **RMSE** | Root mean squared error in m³. Larger misses have more influence. |
| **WAPE** | Total absolute error divided by total actual consumption, expressed as a percentage. It is unavailable when the total actual consumption is zero. |
| **Displayed accuracy** | `max(0, 100 − WAPE%)`. For example, 43.20% WAPE produces a dashboard score of 56.80%. |

The project recorded a retrospective comparison on **551 eligible unit-month pairs**. The former regression-first policy scored **2.494 m³ MAE** and **43.20% WAPE**. The earlier `stable` policy scored **2.293 m³ MAE** and **39.73% WAPE** on the same pairs. The earlier policy is a separate model-selection policy. **Stable Recent Months** was also the name of the fallback used by the former regression-first policy. [Metric implementation](../backend/services/analytics.js#L202) · [Historical comparison report](../artifacts/regression-first/report.md)

## April–June 2025 workbook findings

In the earlier workbook audit, each of the three files contained readings for 142 units. Comparing one month's closing reading with the next month's opening reading showed that **133 units broke continuity from April to May**. In each mismatch, May opened below April's closing reading. **141 units matched from May to June**. Unit 317 was the only exception, with a **792.94 m³** discrepancy.

The pattern suggests overlapping or mislabeled April and May reading intervals. The original meter logs are needed to establish the actual dates. In the workbook backtest, using both months gave **38.30% WAPE**, dropping April alone gave **61.81%**, and starting in June gave **38.13%**, on the same **1,491** forecast/actual pairs. With April present, the continuity check flags the mismatched May readings. Removing April alone can let those May readings into training. Pending verification, use validated readings from June onward for experiments. The workbook results describe a local data check. The dashboard scores the records available in its database. [May workbook](../datasets/ML%20datasets%202025-2026/2025%20data/May%202025%20cleaned.xlsx) · [June workbook](../datasets/ML%20datasets%202025-2026/2025%20data/June%202025%20-%20Cleaned.xlsx) · [Meter validation](../backend/services/billing.js#L138)

## Current model scope

Weather, unscheduled reading dates, and known leaks are outside the model inputs. Ridge can test verified occupancy and headcounts when enough matched data is available. The forecasted charge is a water-only estimate based on predicted volume and the source-period rate. Historical imports feed analytics and do not create statements of account. [Forecast calculation](../backend/services/analytics.js) · [History import page](../frontend/src/pages/admin/WaterHistoryImportPage.jsx#L209)
