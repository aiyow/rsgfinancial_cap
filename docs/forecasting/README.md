# ReSiDens water forecasting

**Local results through September 2026 · Prepared 2 December 2026**

### Local October forecast update

After the benchmark documented below, the app added the nine-input log-scale Ridge model to its forecast generator. The September-source refresh selected it for October. Its five-cycle WAPE was **34.73%** versus **36.28%** for the incumbent on the same **679 unit-months**. All **139** ready October predictions matched the frozen Python estimates to three decimals. Unit 503’s updated October forecast is **14.765 m³**. October accuracy requires October actual readings.

The refresh also evaluated five new candidate rows that accept estimates. Each had 100% training and scored coverage in this run. Occupancy and headcount use recent water activity when dated records are missing (36.39% WAPE). Move-in history can use the consecutive positive-use streak (36.85%). Missing annual usage can use the recent median (38.34%). Missing academic-calendar coverage can use known holiday days (36.95%). The combined candidate scored 38.94%. Each fallback carries an indicator identifying its source. The original records-only rows continue to measure verified coverage.

The tables below preserve the pre-refresh benchmark snapshot. In the frozen October file, `saved_m3` identifies the original comparator and `experimental_m3` also matches the newly adopted local forecast. This update applies to the local history-fitted policy.

ReSiDens forecasts each eligible unit’s water consumption one billing cycle ahead. The saved Ridge model scored **60.10% in September** across 136 units. A separate log-scale Ridge experiment scored **62.07%** on those same units. Across July–September, the scores were **62.87%** and **64.29%**, respectively. None of the ten tested methods reached the 70% target for September. October has **139 paired predictions** ready for a prospective comparison. Its accuracy is unknown until genuine October readings are available.

| Question | Answer for this snapshot |
| --- | --- |
| Which model produced the dashboard forecasts? | A shared Ridge regression using last month’s usage, the latest three-month mean, and billable area. |
| What does 60.10% mean? | The sum of the absolute September errors was 39.90% of total measured usage. The dashboard subtracts that error percentage from 100. |
| Did generating earlier months help? | Ridge trained with synthetic early months scored 60.51% in September. The comparable recent-pattern Ridge without augmentation scored 60.55%. |
| What is available for October? | Saved app predictions and a separate file of experimental predictions trained through September. The experiment writes its results to a file and leaves dashboard forecasts in place. |

## 1. From meter reading to forecast

1. A historical import records the unit, billing month, previous reading, current reading and any supplied water rate. Consumption in cubic metres is **current meter minus previous meter**. The import checks continuity against adjacent uploaded months for the same unit. For a backfill, the new closing reading must also match the next available adjacent month’s opening reading. A mismatch blocks confirmation. Gaps still break the model’s consecutive history.
2. Analytics can use visible historical imports and live periods that have been forwarded or closed. The observed-history query excludes historical workbook names marked fake, simulated or synthetic. A filename filter by itself does not establish the provenance of a workbook.
3. Each forecast uses a **source month** and predicts the following **target month**. ReSiDens uses the closing-month label for its fifth-to-fifth cycle. For example, July 2026 covers June 5 through July 5, or 30 days. August covers July 5 through August 5, or 31 days.
4. A unit needs **five consecutive valid monthly readings** ending in the source month. A gap or invalid reading ends the streak. Valid zero usage counts. A flagged source retains its flagged status. An insufficient streak produces an unavailable forecast and a reason. The feature builder considers up to 12 readings per unit. The shared fit can learn from many older training examples across units. Training examples can start after three valid input months, while a unit still needs five for a published prediction.
5. The backend rounds a nonnegative prediction to three decimals. The estimated water charge is predicted m³ multiplied by the **source period’s** water rate, rounded to two decimals. The current implementation uses zero when a usable rate is missing. A zero estimated charge can therefore coexist with a positive volume. Actual bills are based on billing readings.
6. Confirming an import, forwarding a billing batch or refreshing forecasts can generate saved forecast rows. Rebuilding a historical period can change its retrospective score. Forecast inputs and coefficients are restricted to the applicable source period or artifact. Dated inputs have their own availability rules. Current stored billable area is assumed constant in retrospective calculations.

**Data coverage.** June 2025 through September 2026 supplied 16 consecutive monthly imports of 142 rows each, or 2,272 unit-month readings. March 2026 had one flagged reading, June 2026 had two and August 2026 had one. The other 13 months had zero flagged rows. With June as the starting point, October 2025 was the first five-reading source and November 2025 was the first scoreable target. The May 2025 workbook’s reading interval still needs confirmation from the original meter logs. Historical continuity findings are in the [operations guide](../WATER_FORECASTING.md).

## 2. Active predictors and model parameters

| Saved input | Definition | September forecast example |
| --- | --- | --- |
| `lag_1` | Most recent valid source-month consumption, m³ | August 2026 usage |
| `mean_3` | Arithmetic mean of the three consecutive months ending at the source, m³ | June through August 2026 |
| `area` | Saved billable floor area of the unit, m² | The same verified area is used across that unit’s history |

Ridge is multiple linear regression with an L2 penalty. It minimizes squared training errors plus **α × the sum of squared coefficients**. The penalty shrinks coefficients and can stabilize the fit when inputs overlap, as `lag_1` and `mean_3` do. Each input is centered and scaled during fitting. At prediction time the model adds the intercept to the sum of standardized inputs multiplied by their fitted coefficients. Alpha controls shrinkage. A coefficient expresses the change in predicted m³ per one training standard deviation of its input, holding the other inputs fixed. None of these parameters measures forecast accuracy.

| Target month | Training cutoff | Ready predictions with these fields | Training examples | α | Feature-set version |
| --- | --- | ---: | ---: | ---: | --- |
| September 2026 | August 2026 | 139 | 1,693 | 0.1 | `baseline-86dbdd9fbe` |
| October 2026 | September 2026 | 139 | 1,832 | 0.1 | `baseline-86dbdd9fbe` |

The version identifies the selected fields and tuning configuration. The fitted coefficients can change as new readings arrive under the same version.

**Worked example — Unit 503, September.** The saved intercept was **5.599497 m³**. The exact calculation uses more precision than shown below.

| Input | Raw value | Standardized value | Fitted coefficient | Contribution (m³) |
| --- | ---: | ---: | ---: | ---: |
| Previous month | 0.013 m³ | −0.995280 | 2.526625 | −2.514700 |
| Three-month mean | 0.216667 m³ | −1.077013 | 2.003612 | −2.157917 |
| Billable area | 13.76 m² | −0.206275 | 0.077155 | −0.015915 |

Adding the three contributions to the intercept gives **0.911 m³** after rounding. The actual reading was **40.052 m³**. The September spike first becomes a predictor for October, when the app predicted **24.888 m³** and the experiment predicted **14.765 m³** for this unit.

## 3. Other factors and when they can be used

| Factor | How ReSiDens constructs or obtains it | Status in the September saved forecasts |
| --- | --- | --- |
| `lag_2` | The same unit’s consumption two months before the target, July for a September target | Available for comparison. The August-source validation favored the incumbent. |
| `lag_12` | Exact valid reading for the target’s calendar month one year earlier, September 2025 for September 2026 | Some units have the value. The evaluation lacked sufficient training and scored coverage. |
| Cycle length and daily usage | Scheduled days in the target cycle. The daily-rate model converts historical volume to rates and scales its estimate back to the target cycle’s days. | Candidate. The saved three-input fit predicts monthly volume directly. |
| Typical usage and season | Six-cycle median when six valid months exist. Month sine/cosine represents the target’s position in the year. | Available to model selection. |
| Verified occupancy and headcount | Dated occupied/vacant status, occupied share of cycle, average headcount and a known-value indicator. A verified vacancy can contribute zero headcount. | The occupancy candidate had zero scoreable pairs. A blank headcount is unknown. |
| Move-in | Dated verified move-in or vacancy-to-occupancy change, elapsed months capped at 24, plus a known-value indicator | Zero scoreable pairs. |
| Holidays, long weekends and non-working days | Known calendar entries overlapping the fifth-to-fifth cycle, alongside cycle length and month seasonality | Calendar candidate scored below the incumbent in the August-source run. |
| University vacations | Distinct known academic-break days in the billing cycle, including published PUP Sta. Mesa ranges and dated staff entries. Outside published coverage, a cycle can be unknown. | The academic-break candidate had zero scoreable pairs. A campus break alone supplies no verified student occupancy for an individual unit. |
| Temperature and rainfall | Archived daily weather from Open-Meteo, aggregated for the same cycle in up to five prior years with complete, nonprovisional coverage. This gives an estimate available at forecast time. | Weather candidate had coverage. It increased rolling error before September. |
| Recent water activity and estimated headcount | Share of the last three cycles with positive use. Estimated headcount converts recent volume to litres/day and divides by 115, the midpoint of the configured 80–150 L/person/day reference. | Both are evaluation-only proxies. The water-equivalent estimate cannot verify who lived in a unit. |
| Unit identity and type | Unit ID groups histories. The offline trainer can test one-hot unit ID to learn different unit baselines. Unit classification is disabled in the live feature registry. | Neither was a fitted September predictor. |
| Leaks, outages, irregular reading intervals and unit-specific vacation plans | These require dated evidence about the unit or the reading interval. | No such inputs appear in the saved three-factor model. |

**Selection happens across units.** An eligible candidate must perform well on the same unit-month pairs as the incumbent. When a preferred model needs a missing input, inference tries a simpler available model for that unit. The app does not independently pick whichever factor happened to work best for each unit after its actual is known.

The history-fitted Ridge selector starts with two usage inputs and can add fields when pooled WAPE improves on at least two of up to three recent target months. Its default fit uses α = 1. The separate factor-comparison policy evaluates up to five rolling cycles and tests α values of 0.1, 0.3, 1, 3, 10 and 30 on earlier splits. Its default promotion rule requires **four comparable cycles, at least 60% training and scored coverage, and at least 2% relative improvement in both MAE and WAPE**. A locked artifact controls its own release. These are distinct selection rules. [Ridge selector](../../backend/services/ridgeForecast.js) · [Factor registry](../../backend/services/forecastFeatureRegistry.js) · [Promotion policy](../../backend/services/forecastPolicy.js)

### Factor results for the August source used to forecast September

The validation target months were April through August 2026. The reference column uses exactly the pairs available to that candidate. A dash indicates an unavailable or inapplicable value. A candidate with zero pairs has no measurable error.

| Candidate | Pairs | Cycles | Train coverage | Scored coverage | MAE (m³) | RMSE (m³) | WAPE | Incumbent WAPE on same pairs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Incumbent Ridge | 680 | 5 | — | 100.00% | 1.949 | 3.341 | 33.71% | — |
| Lag 1, mean 3, area | 680 | 5 | 100.00% | 100.00% | 1.954 | 3.344 | 33.80% | 33.71% |
| Verified occupancy | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Verified move-in | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Calendar | 680 | 5 | 100.00% | 100.00% | 2.038 | 3.368 | 35.25% | 33.71% |
| Weather | 680 | 5 | 100.00% | 100.00% | 2.016 | 3.349 | 34.86% | 33.71% |
| Lag 2 | 680 | 5 | 100.00% | 100.00% | 1.956 | 3.343 | 33.83% | 33.71% |
| Lag 12 | 271 | 2 | 24.69% | 39.85% | 2.275 | 3.880 | 39.10% | 36.14% |
| Academic breaks | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Combined candidates | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Water activity¹ | 680 | 5 | 100.00% | 100.00% | 1.956 | 3.348 | 33.82% | 33.71% |
| Estimated headcount¹ | 680 | 5 | 100.00% | 100.00% | 1.953 | 3.344 | 33.78% | 33.71% |
| Last month | 680 | — | — | 100.00% | 1.963 | 3.489 | 33.94% | — |
| Three-month average | 680 | — | — | 100.00% | 1.985 | 3.531 | 34.33% | — |

### Factor results for the September source used to forecast October

The validation target months were May through September 2026. These figures describe earlier rolling forecasts. October’s actuals are needed to measure October accuracy.

| Candidate | Pairs | Cycles | Train coverage | Scored coverage | MAE (m³) | RMSE (m³) | WAPE | Incumbent WAPE on same pairs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Incumbent Ridge | 679 | 5 | — | 100.00% | 2.123 | 4.031 | 36.28% | — |
| Lag 1, mean 3, area | 679 | 5 | 100.00% | 100.00% | 2.123 | 4.031 | 36.28% | 36.28% |
| Verified occupancy | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Verified move-in | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Calendar | 679 | 5 | 100.00% | 100.00% | 2.190 | 4.029 | 37.42% | 36.28% |
| Weather | 679 | 5 | 100.00% | 100.00% | 2.182 | 4.042 | 37.28% | 36.28% |
| Lag 2 | 679 | 5 | 100.00% | 100.00% | 2.126 | 4.025 | 36.32% | 36.28% |
| Lag 12 | 407 | 3 | 30.40% | 59.94% | 2.350 | 4.536 | 39.75% | 37.43% |
| Academic breaks | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Combined candidates | 0 | 0 | 0.00% | 0.00% | — | — | — | — |
| Water activity¹ | 679 | 5 | 100.00% | 100.00% | 2.128 | 4.028 | 36.36% | 36.28% |
| Estimated headcount¹ | 679 | 5 | 100.00% | 100.00% | 2.125 | 4.032 | 36.30% | 36.28% |
| Last month | 679 | — | — | 100.00% | 2.181 | 4.239 | 37.26% | — |
| Three-month average | 679 | — | — | 100.00% | 2.215 | 4.347 | 37.84% | — |

¹ Evaluation-only. “Combined candidates” is the registered bundle of baseline, verified occupancy, move-in, calendar, weather and lag inputs. Academic breaks and the two proxies are evaluated separately. Input coverage measures the availability of complete records. Zero scored pairs can occur even when some information exists in the administration screens.

## 4. How the dashboard measures accuracy

A scored pair is a ready prediction and a valid actual for the same unit and target month, with sufficient comparable history. A zero actual is excluded when the unit has never had positive valid usage through the source month. A genuine zero after earlier positive use stays in the score. A ready prediction and a scored prediction therefore have different denominators.

| Metric | Calculation | Interpretation |
| --- | --- | --- |
| MAE | Sum of absolute unit errors ÷ number of scored units | Typical error magnitude in m³, averaged across units. |
| RMSE | Square root of the mean squared unit error | Large misses have greater influence. |
| WAPE | 100 × sum of absolute unit errors ÷ sum of actual m³ | Error relative to total measured consumption. Opposite errors across units cannot cancel. If total actual use is zero, WAPE is unavailable. |
| Overall derived accuracy | max(0, 100 − WAPE%) | A volume-based score. It gives no count of units predicted exactly or within a tolerance. |
| Typical-usage score | The same metrics on units outside the usage-change review rules | A retrospective diagnostic. The overall score still includes unusual valid readings. |
| Coverage | Ready units out of units considered, or evaluated pairs out of candidate pairs, as labelled | Always read the denominator alongside the score. |

### Saved dashboard scores for every eligible target month

| Target | Evaluated | Excluded | MAE (m³) | RMSE (m³) | WAPE | Derived accuracy |
| --- | --- | --- | --- | --- | --- | --- |
| Nov 2025 | 138 | 4 | 1.793 | 2.631 | 28.62% | 71.38% |
| Dec 2025 | 138 | 4 | 2.290 | 5.776 | 36.53% | 63.47% |
| Jan 2026 | 138 | 4 | 2.558 | 4.392 | 52.75% | 47.25% |
| Feb 2026 | 138 | 4 | 2.335 | 3.906 | 39.15% | 60.85% |
| Mar 2026 | 137 | 5 | 1.547 | 2.643 | 28.87% | 71.13% |
| Apr 2026 | 137 | 5 | 1.505 | 2.580 | 26.19% | 73.81% |
| May 2026 | 137 | 5 | 1.624 | 2.594 | 29.46% | 70.54% |
| Jun 2026 | 135 | 7 | 2.239 | 4.076 | 37.20% | 62.80% |
| Jul 2026 | 136 | 6 | 1.915 | 3.246 | 32.79% | 67.21% |
| Aug 2026 | 135 | 7 | 2.237 | 3.986 | 38.59% | 61.41% |
| Sep 2026 | 136 | 6 | 2.434 | 5.659 | 39.90% | 60.10% |

### What drove the September result

Of 142 units, 139 had ready forecasts and 136 were scored. Three units lacked a usable forecast and three had a zero actual with no positive valid history through August. Measured use for the scored group was **829.575 m³**. Absolute errors summed to **331.000 m³**, giving **39.90% WAPE**. For 70% overall accuracy on those same readings, the error budget was **248.873 m³**, about **82.13 m³** below the saved model’s error.

| Unit | Predicted (m³) | Actual (m³) | Absolute error (m³) | Share of total error |
| --- | --- | --- | --- | --- |
| 503 | 0.911 | 40.052 | 39.141 | 11.83% |
| 440 | 6.729 | 41.681 | 34.952 | 10.56% |
| 437 | 7.004 | 27.214 | 20.210 | 6.11% |
| 235 | 26.431 | 7.522 | 18.909 | 5.71% |
| 231 | 14.527 | 3.884 | 10.643 | 3.22% |

The three largest misses accounted for **28.50%** of the error. The 18 units identified by usage review accounted for **143.794 m³**, or **43.44%**, of the total. The remaining 118 units scored **70.46%** with 29.54% WAPE, 1.586 m³ MAE and 2.824 m³ RMSE. A sudden change can be real. The stored data alone cannot establish a leak, meter error or move-in.

The review compares actual use with the median of five prior valid cycles. Its change threshold is the largest of 3 m³, 75% of the median, and three times the median absolute deviation. An unexpected zero also triggers review when the usual level is at least 1 m³ and all three recent cycles had positive use. An earlier zero in the recent three suppresses a repeat zero alert. [Scoring and usage review](../../backend/services/analytics.js)

## 5. Ten-method accuracy experiment

**Design.** The experiment used a read-only local database snapshot. It compared all ten methods on identical real unit-month pairs. The eight development target months were November 2025 through June 2026, with **1,098 pairs**. The method with the lowest pooled development WAPE was selected once. The final comparison used July, August and September 2026, with **407 pairs**. At each monthly origin, the experiment refitted the method using only targets from earlier months. The October predictions use real data through September. The saved Ridge comparator comes from the app’s stored predictions.

**Inputs and parameters.** The recent-pattern models use nine inputs from up to 12 preceding valid months. In order, these are last month’s usage, mean of the last three, area, median of up to five, a recency-weighted average, lag 2, mean of the available window, share of positive months in the latest three, and mean of the latest three daily rates multiplied by target cycle length. The recency weights are proportional to 1, 0.5, 0.25 and so on. The experiment codes unavailable area as zero and assumes stored areas apply throughout the study. The selected model applies `log1p` to its nine inputs and target, standardizes transformed inputs, fits Ridge with **α = 10**, applies `expm1` to the prediction, and clamps negative estimates to zero. Zero consumption is valid in this transformation.

| Method | What the experiment tested |
| --- | --- |
| Saved Ridge | Archived app estimate, including the feature policy active for that source. |
| Last month | Reuse the most recent reading. |
| Three-month average | Average the three latest monthly volumes. |
| Exponential smoothing | Normalized exponentially decreasing weights on up to 12 observed months. |
| Ridge with recent patterns | Standardized nine-input Ridge, α = 10, on the original scale. |
| Ridge with estimated prior year | Adds exact annual usage where observed, otherwise the recent median, plus an indicator for an observed annual value. This fallback exists only in the experiment. |
| Robust regression | Huber regression with standardized inputs, ε = 1.35 and a maximum of 500 iterations. |
| Log-scale Ridge | The nine-input model described above, selected on development WAPE. |
| Median gradient boosting | Absolute-error loss, up to seven leaves, 80 iterations, minimum 35 samples per leaf, fixed seed 17, early stopping disabled. |
| Ridge with synthetic early months | For each eligible unit, resample its first three genuine observations six times with replacement, producing three extra training examples. Each synthetic example has weight 0.25. Fixed seed 17. A fold can use these samples only after all three genuine readings are known. |

### Development results · November 2025 through June 2026

| Method | Pairs | MAE (m³) | RMSE (m³) | WAPE | Derived accuracy |
| --- | --- | --- | --- | --- | --- |
| Saved Ridge | 1098 | 1.987 | 3.740 | 34.57% | 65.43% |
| Last month | 1098 | 2.056 | 3.999 | 35.76% | 64.24% |
| Three-month average | 1098 | 2.047 | 3.881 | 35.61% | 64.39% |
| Exponential smoothing | 1098 | 1.953 | 3.691 | 33.98% | 66.02% |
| Ridge with recent patterns | 1098 | 1.978 | 3.686 | 34.41% | 65.59% |
| Ridge with estimated prior year | 1098 | 1.995 | 3.697 | 34.70% | 65.30% |
| Robust regression | 1098 | 1.967 | 3.727 | 34.22% | 65.78% |
| Log-scale Ridge | 1098 | 1.948 | 3.708 | 33.89% | 66.11% |
| Median gradient boosting | 1098 | 1.984 | 3.758 | 34.52% | 65.48% |
| Ridge with synthetic early months | 1098 | 1.983 | 3.671 | 34.50% | 65.50% |

### Final comparison · July through September 2026 pooled

| Method | Pairs | MAE (m³) | RMSE (m³) | WAPE | Derived accuracy |
| --- | --- | --- | --- | --- | --- |
| Saved Ridge | 407 | 2.195 | 4.415 | 37.13% | 62.87% |
| Last month | 407 | 2.309 | 4.688 | 39.06% | 60.94% |
| Three-month average | 407 | 2.336 | 4.756 | 39.52% | 60.48% |
| Exponential smoothing | 407 | 2.205 | 4.525 | 37.30% | 62.70% |
| Ridge with recent patterns | 407 | 2.156 | 4.338 | 36.47% | 63.53% |
| Ridge with estimated prior year | 407 | 2.269 | 4.339 | 38.38% | 61.62% |
| Robust regression | 407 | 2.092 | 4.323 | 35.39% | 64.61% |
| Log-scale Ridge | 407 | 2.111 | 4.387 | 35.71% | 64.29% |
| Median gradient boosting | 407 | 2.103 | 4.508 | 35.58% | 64.42% |
| Ridge with synthetic early months | 407 | 2.155 | 4.348 | 36.45% | 63.55% |

### Individual final months · Derived accuracy

| Method | Jul 2026 (136 pairs) | Aug 2026 (135 pairs) | Sep 2026 (136 pairs) |
| --- | --- | --- | --- |
| Saved Ridge | 67.21% | 61.41% | 60.10% |
| Last month | 66.63% | 57.71% | 58.53% |
| Three-month average | 65.59% | 61.61% | 54.52% |
| Exponential smoothing | 67.64% | 62.41% | 58.25% |
| Ridge with recent patterns | 66.89% | 63.28% | 60.55% |
| Ridge with estimated prior year | 64.07% | 61.18% | 59.69% |
| Robust regression | 68.19% | 64.68% | 61.11% |
| Log-scale Ridge | 66.52% | 64.36% | 62.07% |
| Median gradient boosting | 66.09% | 65.35% | 61.94% |
| Ridge with synthetic early months | 66.82% | 63.47% | 60.51% |

Log-scale Ridge improved pooled accuracy by **1.42 percentage points** and September accuracy by **1.97 points**. July declined by **0.68 points** using the unrounded scores. Robust regression had the highest final pooled accuracy (**64.61%**), but choosing it on that result would use the final comparison for model selection. The declared development winner supplies the October experimental predictions. Pooled WAPE is calculated from the pooled error and actual-volume totals, so its complement can differ from the average of the three monthly percentages.

**What the synthetic test established.** The six generated values per eligible unit existed only in experiment memory. Across the final three months, adding them changed the comparable recent-pattern Ridge score from **63.53% to 63.55%**. In September it moved from **60.55% to 60.51%**. Estimating missing prior-year usage produced **59.69%** in September. Neither approach supplies independent evidence of pre-June usage or a future change in occupancy.

<details>
<summary>Monthly MAE, RMSE and WAPE for all ten methods</summary>

All MAE and RMSE values are in m³. Each method uses the same 136 July, 135 August and 136 September pairs.

| Method | July MAE | July RMSE | July WAPE | August MAE | August RMSE | August WAPE | September MAE | September RMSE | September WAPE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Saved Ridge | 1.915 | 3.246 | 32.79% | 2.237 | 3.986 | 38.59% | 2.434 | 5.659 | 39.90% |
| Last month | 1.948 | 3.032 | 33.37% | 2.451 | 4.701 | 42.29% | 2.530 | 5.884 | 41.47% |
| Three-month average | 2.009 | 3.551 | 34.41% | 2.225 | 3.915 | 38.39% | 2.774 | 6.314 | 45.48% |
| Exponential smoothing | 1.890 | 3.267 | 32.36% | 2.179 | 3.955 | 37.59% | 2.547 | 5.923 | 41.75% |
| Ridge with recent patterns | 1.933 | 3.434 | 33.11% | 2.129 | 3.752 | 36.72% | 2.406 | 5.527 | 39.45% |
| Ridge with estimated prior year | 2.098 | 3.455 | 35.93% | 2.250 | 3.805 | 38.82% | 2.459 | 5.481 | 40.31% |
| Robust regression | 1.858 | 3.366 | 31.81% | 2.047 | 3.704 | 35.32% | 2.372 | 5.566 | 38.89% |
| Log-scale Ridge | 1.955 | 3.570 | 33.48% | 2.066 | 3.795 | 35.64% | 2.313 | 5.527 | 37.93% |
| Median gradient boosting | 1.980 | 4.033 | 33.91% | 2.008 | 3.690 | 34.65% | 2.321 | 5.572 | 38.06% |
| Ridge with synthetic early months | 1.937 | 3.473 | 33.18% | 2.117 | 3.736 | 36.53% | 2.409 | 5.537 | 39.49% |

</details>

## 6. October predictions and the path to 70%

The saved comparison file contains two predictions for each of **139 eligible units** for October 2026. Across these same units, the saved app forecasts sum to **815.959 m³** and the experimental forecasts sum to **709.967 m³**. These sums describe forecast volume. An accurate building-wide total can still hide offsetting errors between units.

1. Preserve the original October comparison file. In its `forward.forecasts` array, `unit` is the unit number, `saved_m3` is the existing app forecast, and `experimental_m3` is the log-scale Ridge forecast. The field `units_scored` in this forward section counts units given predictions. October actuals were unavailable in this snapshot.
2. When the genuine October workbook arrives, join actual consumption to the frozen predictions by unit and October target month. Apply the same validity and zero-history rules to both forecasts. Compute coverage, MAE, RMSE and WAPE on identical pairs. Preserve genuine spikes in the overall score.
3. For the largest September misses, check the original meter log, reading interval, verified occupancy changes and any documented interruption. A forecast can use an event only when its information was available by the forecast cutoff. Genuine earlier monthly readings can expand annual-lag coverage.
4. Track whether overall WAPE reaches **30% or less** across successive real cycles with comparable coverage. The experiment evaluates a candidate model. Its output file cannot activate that model in Express.

The unit-level results and full-precision metrics are in the [local benchmark JSON](../../../outputs/water-forecast-experiment-2026-09.json). That companion file lives in the workspace’s `outputs` directory outside the application repository. The aggregate tables above can be read independently.

## 7. Operating and reproducing the forecast

- **Inputs.** In Super Admin → Water Forecast Data, use **Upload Water History** for meter workbooks, **Occupancy History** for dated verified changes, **Holiday Calendar** for holiday or university break ranges, and **Weather** for archive sync and monthly weather coverage.
- **Review.** In Super Admin → Water Analytics → **Show Forecast Quality Metrics**, check the target month, evaluated/excluded counts, overall score, typical-usage subset and Factor Comparison. **Evaluate Factors** compares candidates under the configured gate. The scheduled maintenance job runs at 02:15 Manila time when enabled by the running backend and available schema.
- **Reproduce the ten-method experiment.** From the repository root, use the backend’s installed Node dependencies, a loopback PostgreSQL snapshot with saved forecasts and actual readings, and Python with NumPy, scikit-learn and threadpoolctl. Choose a fresh output filename. The exporter opens a read-only transaction and the Python script deletes its temporary private input export. Results depend on the database snapshot and installed library versions.

```powershell
python backend/scripts/benchmarkWaterAccuracy.py --through 2026-09 --out ../outputs/water-forecast-repeat-2026-09.json
```

- **Production artifact approval.** The ordinary history-fitted Ridge path works without an offline artifact. The optional release trainer requires at least **12 eligible target months** after warm-up, with six initial training months, at least three rolling validation months and three final holdout months. This snapshot supplies **11** eligible target months. The release test requires lower MAE and WAPE than both history-fitted Ridge and the best simple baseline selected during validation, no higher RMSE than history-fitted Ridge and no lost comparable pairs. The optional trainer has its own implementation and supported predictors.
- **Cutover.** A validated artifact uses its configured first source month. A production release with an unavailable required artifact records a no-forecast reason for affected predictions. Local preview has separate rules. The operations guide covers export, training, preflight, rollback, rebuilds and previously saved model labels. This README describes the local snapshot. Hosted Render behavior was not verified for this report.

[Application forecast and scoring](../../backend/services/analytics.js) · [Forecast runtime](../../backend/services/ridgeForecast.js) · [Weather](../../backend/services/forecastWeather.js) · [Calendar](../../backend/services/forecastCalendar.js) · [Experiment code](../../backend/scripts/benchmarkWaterAccuracy.py) · [Read-only experiment export](../../backend/scripts/exportWaterExperiment.js) · [Offline release trainer](../../backend/scripts/trainRidgeForecast.py) · [Operational and earlier benchmark history](../WATER_FORECASTING.md)

## 8. Historical comparison with the previous model

The project’s earlier retirement study compared the history-fitted Ridge model with the former ordinary linear regression and Stable Recent Months policy on **1,234 matched unit-months**, November 2025 through July 2026. Coverage was equal. This was a separate snapshot and evaluation period from the 407-pair experiment above.

| Earlier method | MAE (m³) | RMSE (m³) | WAPE |
| --- | ---: | ---: | ---: |
| History-fitted Ridge | 2.018 | 3.680 | 35.05% |
| Former linear regression and Stable Recent Months policy | 2.160 | 3.879 | 37.51% |
| Last month | 2.044 | 3.904 | 35.50% |
| Three-month mean | 2.042 | 3.846 | 35.47% |

That comparison supports the switch to Ridge on those historical pairs. The September benchmark measures how much further the current app forecast can improve on recent real readings.
