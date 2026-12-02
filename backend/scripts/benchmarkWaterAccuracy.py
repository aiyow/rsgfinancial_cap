"""Compare water forecasts against saved predictions on identical real unit-months.

Run python backend/scripts/benchmarkWaterAccuracy.py --through YYYY-MM from the repo.
A private temporary export is deleted when the experiment finishes.
"""
import argparse
import calendar
import json
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import HuberRegressor, Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits


def month_index(label):
    year, month = map(int, label[:7].split("-"))
    if not 1 <= month <= 12:
        raise ValueError("Expected a calendar month")
    return 12 * year + month - 1


def label(index):
    return f"{index // 12:04}-{index % 12 + 1:02}"


def days(index):
    # A closing-month cycle runs from the fifth of the previous month.
    previous = index - 1
    return calendar.monthrange(previous // 12, previous % 12 + 1)[1]


def features(history, area, annual, month):
    last = history[-1]
    avg = np.mean(history[-3:])
    typical = np.median(history[-5:])
    daily = [v / days(month - offset) for offset, v in enumerate(reversed(history[-3:]), 1)]
    weights = 0.5 ** np.arange(len(history))
    smooth = np.average(history[::-1], weights=weights)
    return [last, avg, area, typical, smooth, history[-2], np.mean(history),
            np.mean(np.asarray(history[-3:]) > 0), days(month) * np.mean(daily),
            annual if annual is not None else typical, float(annual is not None)]


def build_examples(records, end):
    units = defaultdict(dict)
    for row in records:
        month = month_index(row["month"])
        if month > end:
            continue
        timeline = units[row["unit"]]
        if month in timeline:
            raise ValueError("Duplicate unit and calendar month")
        timeline[month] = row
    examples = []
    for unit, timeline in units.items():
        history = []
        positive = False
        for month, row in sorted(timeline.items()):
            if month - 1 not in timeline:
                history.clear()
            value = row["usage"]
            if row["status"] != "VALID" or value is None or not np.isfinite(value) or value < 0:
                history.clear()
                continue
            if len(history) >= 3:
                annual = timeline.get(month - 12, {})
                year_usage = annual.get("usage") if annual.get("status") == "VALID" else None
                area = row["area"]
                # The current metered area is also used by the app's retrospective model.
                x = features(history[-12:], area if area is not None else 0, year_usage, month)
                saved = timeline[month - 1]["saved"]
                score = saved is not None and len(history) >= 5 and (positive or value > 0)
                examples.append((month, unit, x, value, saved if score else None))
            history.append(value)
            positive |= value > 0
    return sorted(examples), units


def synthetic_prefix(units, cutoff):
    # Fixed-seed bootstrap within each unit's first three consecutive observations.
    # Only available readings enter each fold. Six earlier months exist in memory only.
    rng = np.random.default_rng(17)
    xs, ys = [], []
    for timeline in units.values():
        first = min(timeline)
        if first + 2 >= cutoff:
            continue
        early = [timeline.get(first + i, {}) for i in range(3)]
        if any(r.get("status") != "VALID" or r.get("usage") is None for r in early):
            continue
        series = rng.choice([r["usage"] for r in early], size=6).tolist()
        for i in range(3, len(series)):
            xs.append(features(series[:i], early[0]["area"] or 0, None, first - 6 + i))
            ys.append(series[i])
    return xs, ys


def forecast_fold(training, testing, units, cutoff):
    x = np.asarray([r[2] for r in training])
    y = np.asarray([r[3] for r in training])
    t = np.asarray([r[2] for r in testing])
    predictions = {"Saved Ridge": [r[4] for r in testing], "Last month": t[:, 0],
                   "Three-month average": t[:, 1], "Exponential smoothing": t[:, 4]}
    for name, width, estimator in [
        ("Ridge with recent patterns", 9, Ridge(alpha=10)),
        ("Ridge with estimated prior year", 11, Ridge(alpha=10)),
        ("Robust regression", 9, HuberRegressor(epsilon=1.35, max_iter=500)),
    ]:
        model = make_pipeline(StandardScaler(), estimator)
        predictions[name] = model.fit(x[:, :width], y).predict(t[:, :width])
    model = make_pipeline(StandardScaler(), Ridge(alpha=10))
    predictions["Log-scale Ridge"] = np.expm1(model.fit(np.log1p(x[:, :9]), np.log1p(y))
                                              .predict(np.log1p(t[:, :9])))
    model = HistGradientBoostingRegressor(loss="absolute_error", max_leaf_nodes=7,
                                          max_iter=80, min_samples_leaf=35, random_state=17,
                                          early_stopping=False)
    predictions["Median gradient boosting"] = model.fit(x[:, :9], y).predict(t[:, :9])
    extra_x, extra_y = synthetic_prefix(units, cutoff)
    predictions["Ridge with synthetic early months"] = predictions["Ridge with recent patterns"]
    if extra_y:
        augmented_x = np.vstack([x, extra_x])
        augmented_y = np.r_[y, extra_y]
        weights = np.r_[np.ones(len(y)), np.full(len(extra_y), 0.25)]
        model = make_pipeline(StandardScaler(), Ridge(alpha=10))
        model.fit(augmented_x[:, :9], augmented_y, ridge__sample_weight=weights)
        predictions["Ridge with synthetic early months"] = model.predict(t[:, :9])
    return {name: np.maximum(0, p) for name, p in predictions.items()}


def metrics(actual, predicted):
    err = predicted - actual
    return {"pairs": len(actual), "mae": np.abs(err).mean(), "rmse": np.sqrt(np.mean(err ** 2)),
            "wape": 100 * np.abs(err).sum() / actual.sum() if actual.sum() > 0 else None}


def compare(records, end):
    examples, units = build_examples(records, end)
    months = sorted({r[0] for r in examples if r[4] is not None})
    if len(months) < 7 or months[-3:] != list(range(end - 2, end + 1)):
        raise ValueError("Need four earlier scoreable months and three consecutive final months")
    outcomes = {}
    for month in months:
        testing = [r for r in examples if r[0] == month and r[4] is not None]
        training = [r for r in examples if r[0] < month]
        if not training:
            continue
        outcomes[month] = (np.array([r[3] for r in testing]),
                           forecast_fold(training, testing, units, month))
    def score(folds):
        actual = np.concatenate([outcomes[m][0] for m in folds])
        return {name: metrics(actual, np.concatenate([outcomes[m][1][name] for m in folds]))
                for name in outcomes[folds[0]][1]}
    development = [m for m in months[:-3] if m in outcomes]
    if len(development) < 4:
        raise ValueError("Insufficient earlier rolling folds")
    validation = score(development)
    # Choose once using the earlier folds. Later folds may use earlier real actuals to refit.
    chosen = min(validation, key=lambda name: validation[name]["wape"])
    holdout = score(months[-3:])
    forward = []
    for unit, timeline in units.items():
        source = timeline.get(end)
        if not source or source["saved"] is None:
            continue
        history = []
        for prior in range(end, end - 12, -1):
            row = timeline.get(prior)
            if not row or row["status"] != "VALID" or row["usage"] is None or row["usage"] < 0:
                break
            history.append(row["usage"])
        if len(history) < 5:
            continue
        annual = timeline.get(end + 1 - 12, {})
        year_usage = annual.get("usage") if annual.get("status") == "VALID" else None
        x = features(history[::-1], source["area"] or 0, year_usage, end + 1)
        forward.append((end + 1, unit, x, None, source["saved"]))
    estimates = forecast_fold(examples, forward, units, end + 1)[chosen] if forward else []
    forecast = [{"unit": row[1], "experimental_m3": round(float(p), 3), "saved_m3": row[4]}
                for row, p in zip(forward, estimates, strict=True)]
    return {"development_months": list(map(label, development)), "selected": chosen,
            "development": validation, "holdout": holdout,
            "holdout_months": {label(m): score([m]) for m in months[-3:]},
            "forward": {"source": label(end), "target": label(end + 1),
                        "units_scored": len(forecast), "forecasts": forecast}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--through", required=True, help="Last real target month (YYYY-MM)")
    parser.add_argument("--out", type=Path, help="Save aggregate results and next-month predictions to a new JSON file")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "readings.json"
        subprocess.run(["node", str(Path(__file__).with_name("exportWaterExperiment.js")), str(path)],
                       check=True)
        records = json.loads(path.read_text())
    with threadpool_limits(limits=1):
        report = compare(records, month_index(args.through))
    if args.out:
        with args.out.open("x", encoding="utf-8") as output:
            json.dump(report, output, indent=2, allow_nan=False)
        print(f"Saved {report['selected']} results and {report['forward']['units_scored']} forecasts.")
    else:
        print(json.dumps(report, indent=2, allow_nan=False))
