"""Train and validate the ReSiDens water forecast offline."""

import argparse
import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np


MIN_TRAIN = 6
MIN_VALIDATION = 3
HOLDOUT = 3
CORE = ("lag_1", "mean_3")
ADDITIONS = (("area",), ("lag_2",), ("unitId",), ("lag_12",), ("cycle_length",),
             ("median_6",), ("month_sin", "month_cos"), ("occupied_fraction",), ("average_residents",),
             ("academic_break_days",))
RATE_FIELDS = {"lag_1", "mean_3", "lag_2", "lag_12", "median_6"}
ALPHAS = (0.01, 0.1, 1, 10, 100)
PREVIEW_MIN_TARGET_MONTHS = 3
PREVIEW_ALPHA = 1


def metrics(pairs):
    if not pairs:
        return {"count": 0, "mae": None, "wape": None, "rmse": None}
    actual, predicted = np.asarray(pairs, dtype=float).T
    error = np.abs(predicted - actual)
    return {
        "count": len(pairs),
        "mae": float(error.mean()),
        "wape": float(100 * error.sum() / actual.sum()) if actual.sum() > 0 else None,
        "rmse": float(np.sqrt(np.mean(error ** 2))),
    }


def fit(rows, fields, alpha, min_target_months=MIN_TRAIN, *, daily_rate=False):
    rows = [row for row in rows if all(row["features"].get(field) is not None for field in fields)
            and (not daily_rate or (row["features"].get("cycle_days") or 0) > 0)]
    if len({row["targetMonth"] for row in rows}) < min_target_months:
        return None
    columns, terms = [], []
    for field in fields:
        if field == "unitId":
            ids = [row["features"][field] for row in rows]
            for category in sorted(set(ids)):
                columns.append(np.asarray([value == category for value in ids], dtype=float))
                terms.append({"name": field, "category": category, "mean": 0, "scale": 1})
            continue
        values = np.asarray([row["features"][field] for row in rows], dtype=float)
        mean, scale = float(values.mean()), float(values.std()) or 1
        columns.append((values - mean) / scale)
        terms.append({"name": field, "mean": mean, "scale": scale})

    # Center all columns for an unpenalized intercept. SVD handles correlated lags
    # and one-hot columns without inverting a potentially singular covariance matrix.
    x = np.column_stack(columns)
    y = np.asarray([row["actual"] / row["features"]["cycle_days"] if daily_rate else row["actual"]
                    for row in rows])
    center, y_mean = x.mean(axis=0), y.mean()
    u, singular, vt = np.linalg.svd(x - center, full_matrices=False)
    factors = singular / (singular ** 2 + alpha)
    coefficients = vt.T @ (factors * (u.T @ (y - y_mean)))
    for term, coefficient in zip(terms, coefficients):
        term["coefficient"] = float(coefficient)
    model = {"features": terms, "intercept": float(y_mean - center @ coefficients), "alpha": alpha}
    if daily_rate:
        model["dailyRate"] = True
    return model


def predict(row, models):
    features = row["features"]
    for model in reversed(models):
        if not model:
            continue
        cycle_days = features.get("cycle_days") if model.get("dailyRate") else 1
        if not cycle_days or cycle_days <= 0:
            continue
        value = model["intercept"]
        for term in model["features"]:
            name = term["name"]
            feature = int(features[name] == term["category"]) if name == "unitId" else features.get(name)
            if feature is None:
                break
            value += ((feature - term["mean"]) / term["scale"]) * term["coefficient"]
        else:
            return max(0, value * cycle_days)
    return None


def rolling_predict(rows, validation, specs):
    results = []
    for month in validation:
        train = [row for row in rows if row["targetMonth"] < month]
        models = [fit(train, fields, alpha, daily_rate=daily_rate) for fields, alpha, daily_rate in specs]
        results.extend((row["actual"], round(predict(row, models), 3))
                       for row in rows if row["targetMonth"] == month and row["score"])
    return metrics(results)


def simple(row, field):
    return row["features"].get(field)


def compare(rows, ridge):
    predictions = {}
    for row in rows:
        value = predict(row, ridge) if row["sampleCount"] >= 5 else None
        predictions[id(row)] = {
            "ridge": round(value, 3) if value is not None else None,
            "historyRidge": row["historyRidge"],
            "lastMonth": simple(row, "lag_1"),
            "threeMonthAverage": simple(row, "mean_3"),
        }
    scored = [row for row in rows if row["score"]]
    names = ("ridge", "historyRidge", "lastMonth", "threeMonthAverage")
    common = [row for row in scored if all(predictions[id(row)][name] is not None for name in names)]
    scores = {name: metrics([(row["actual"], predictions[id(row)][name]) for row in common]) for name in names}
    scores["coverage"] = {
        "targetRows": len(rows),
        "commonScoredRows": len(common),
        "ridgeReady": sum(predictions[id(row)]["ridge"] is not None for row in rows),
        "historyRidgeReady": sum(row["historyRidge"] is not None for row in rows),
        "lostHistoryRidgePairs": sum(row["historyRidge"] is not None and predictions[id(row)]["ridge"] is None for row in rows),
    }
    return scores


def write_json(path, value):
    with path.open("x", encoding="utf-8") as output:
        json.dump(value, output, indent=2, allow_nan=False)
        output.write("\n")


def train(data, version):
    all_rows = data["rows"]
    rows = [row for row in all_rows if row["sampleCount"] >= 5]
    months = sorted({row["targetMonth"] for row in rows if row["score"]})
    needed = MIN_TRAIN + MIN_VALIDATION + HOLDOUT
    report = {"approved": False, "observedMonths": data["observedMonths"], "eligibleTargetMonths": months,
              "requiredTargetMonths": needed, "trainingUnitMonths": len(rows)}
    if len(months) < needed:
        report["reason"] = "Insufficient chronological target months after the five-month warm-up."
        return report, None

    validation, holdout = months[MIN_TRAIN:-HOLDOUT], months[-HOLDOUT:]
    specs = []
    trials = []
    fields = CORE
    daily_rate = False
    cycle_month_label = data.get("cycleMonthLabel")
    best = None
    for addition in ((), *ADDITIONS):
        proposal_daily_rate = daily_rate
        if addition == ("cycle_length",):
            if cycle_month_label not in ("opening", "closing"):
                continue
            proposal = tuple(f"daily_{field}" if field in RATE_FIELDS else field for field in fields)
            proposal_daily_rate = True
        else:
            added_fields = tuple(f"daily_{field}" if daily_rate and field in RATE_FIELDS else field
                                 for field in addition)
            proposal = (*fields, *added_fields)
        options = [(alpha, rolling_predict(rows, validation, [*specs, (proposal, alpha, proposal_daily_rate)]))
                   for alpha in ALPHAS]
        if any(result["wape"] is None for _, result in options):
            report["reason"] = "Validation has no positive measured water usage."
            return report, None
        alpha, score = min(options, key=lambda entry: (entry[1]["wape"], entry[1]["mae"], entry[0]))
        accepted = best is None or (score["wape"] < best["wape"] and score["mae"] <= best["mae"])
        trials.append({"features": proposal, "dailyRate": proposal_daily_rate,
                       "alpha": alpha, "validation": score, "accepted": accepted})
        if accepted:
            fields, daily_rate, best = proposal, proposal_daily_rate, score
            specs.append((fields, alpha, daily_rate))

    validation_rows = [row for row in rows if row["targetMonth"] in validation and row["score"] and row["historyRidge"] is not None]
    baseline_scores = {name: metrics([(row["actual"], simple(row, field)) for row in validation_rows])
                       for name, field in (("lastMonth", "lag_1"), ("threeMonthAverage", "mean_3"))}
    if not validation_rows or baseline_scores["lastMonth"]["wape"] is None:
        report["reason"] = "Validation has no comparable pairs with positive measured water usage."
        return report, None
    baseline = min(baseline_scores, key=lambda name: (baseline_scores[name]["wape"], baseline_scores[name]["mae"]))
    before_holdout = [row for row in rows if row["targetMonth"] < holdout[0]]
    model = [fit(before_holdout, features, alpha, daily_rate=uses_daily_rate)
             for features, alpha, uses_daily_rate in specs]
    tests = [row for row in all_rows if row["targetMonth"] in holdout]
    aggregate = compare(tests, model)
    ridge, history_ridge, simple_baseline = (aggregate[name] for name in ("ridge", "historyRidge", baseline))
    passed = (
        history_ridge["wape"] is not None and
        ridge["mae"] < min(history_ridge["mae"], simple_baseline["mae"]) and
        ridge["wape"] < min(history_ridge["wape"], simple_baseline["wape"]) and
        ridge["rmse"] <= history_ridge["rmse"] and
        aggregate["coverage"]["lostHistoryRidgePairs"] == 0
    )
    report.update({
        "approved": passed,
        "reason": "Passed all release criteria." if passed else "Ridge did not meet all release criteria.",
        "validationMonths": validation, "holdoutMonths": holdout, "featureTrials": trials,
        "validationBaselines": baseline_scores, "strongestSimpleBaseline": baseline,
        "holdout": aggregate,
        "holdoutByMonth": {month: compare([row for row in tests if row["targetMonth"] == month], model)
                           for month in holdout},
        "shortHistoryResearch": {
            str(count): metrics([(row["actual"], predict(row, model)) for row in tests
                                 if row["sampleCount"] == count and row["score"]])
            for count in (3, 4)
        },
    })
    if not passed:
        return report, None

    cutoff = max(row["targetMonth"] for row in rows)
    artifact = {
        "schemaVersion": 1, "approved": True, "modelVersion": version,
        "trainedThroughMonth": cutoff, "firstSourceMonth": max(data["observedMonths"]),
        "verifiedAreas": data["verifiedAreas"], "excludedMonths": data["excludedMonths"],
        "cycleMonthLabel": cycle_month_label,
        "models": [fitted for features, alpha, uses_daily_rate in reversed(specs)
                   if (fitted := fit(rows, features, alpha, daily_rate=uses_daily_rate))],
    }
    return report, artifact


def train_preview(data, version):
    rows = [row for row in data["rows"] if row["sampleCount"] >= 5]
    months = sorted({row["targetMonth"] for row in rows})
    report = {
        "approved": False, "localPreview": True, "eligibleTargetMonths": months,
        "requiredTargetMonths": PREVIEW_MIN_TARGET_MONTHS, "trainingUnitMonths": len(rows),
    }
    model = fit(rows, CORE, PREVIEW_ALPHA, PREVIEW_MIN_TARGET_MONTHS)
    if model is None or not any(row["actual"] > 0 for row in rows):
        report["reason"] = "The local preview needs three eligible target months and positive measured usage."
        return report, None

    report["reason"] = "Fitted a local preview using a fixed alpha. Production validation is pending."
    return report, {
        "schemaVersion": 1, "approved": False, "localPreview": True, "modelVersion": version,
        "trainedThroughMonth": months[-1], "firstSourceMonth": max(data["observedMonths"]),
        "verifiedAreas": {}, "excludedMonths": data["excludedMonths"], "models": [model],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--model", type=Path)
    parser.add_argument("--local-preview", action="store_true")
    args = parser.parse_args()
    if args.local_preview and not args.model:
        parser.error("--local-preview requires --model.")
    raw = args.dataset.read_bytes()
    data = json.loads(raw)
    if data.get("schemaVersion") != 2:
        parser.error("Re-export the dataset with npm run forecast:export to include the history-fitted Ridge baseline.")
    fingerprint = hashlib.sha256(raw).hexdigest()
    version = hashlib.sha256(raw + Path(__file__).read_bytes()).hexdigest()[:12]
    if args.local_preview:
        report, artifact = train_preview(data, "ridge-preview-" + version)
    else:
        report, artifact = train(data, "ridge-" + version)
    report["datasetSha256"] = fingerprint
    write_json(args.report, report)
    if args.model and artifact:
        write_json(args.model, artifact)
    print(report["reason"])
    print(f'Eligible target months: {len(report["eligibleTargetMonths"])} / {report["requiredTargetMonths"]} required')
    return 0 if artifact else 2


if __name__ == "__main__":
    raise SystemExit(main())
