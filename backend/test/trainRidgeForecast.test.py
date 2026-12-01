import json
from datetime import date
from pathlib import Path
import subprocess
import sys
import unittest

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND / "scripts"))
from trainRidgeForecast import predict, train, train_preview


def fixture(count=15):
    months = [f"{2025 + (month + 5) // 12}-{(month + 5) % 12 + 1:02d}-01" for month in range(count)]
    rows = []
    for index, month in enumerate(months):
        for unit in range(10):
            lag_1 = (index * 7 + unit * 3) % 19 + 1
            mean_3 = (index * 4 + unit * 7) % 14 + 6
            rows.append({
                "targetMonth": month, "sampleCount": 5, "score": True,
                "features": {"lag_1": lag_1, "mean_3": mean_3, "unitId": str(unit)},
                "actual": 4 + 0.25 * lag_1 + 0.5 * mean_3,
                "historyRidge": lag_1 + 2,
            })
    return {"rows": rows, "observedMonths": months, "verifiedAreas": {}, "excludedMonths": []}


class RidgeTrainingTests(unittest.TestCase):
    def test_preview_fits_core_predictors_without_creating_an_approved_release(self):
        report, artifact = train_preview(fixture(2), "preview")
        self.assertFalse(report["approved"])
        self.assertIsNone(artifact)
        data = fixture(3)
        report, artifact = train_preview(data, "preview")
        self.assertFalse(report["approved"])
        self.assertTrue(artifact["localPreview"])
        self.assertFalse(artifact["approved"])
        self.assertEqual(artifact["trainedThroughMonth"], data["observedMonths"][-1])
        self.assertEqual([term["name"] for term in artifact["models"][0]["features"]], ["lag_1", "mean_3"])

    def test_incomplete_or_inferior_model_cannot_produce_release(self):
        report, artifact = train(fixture(11), "too-short")
        self.assertEqual(report["requiredTargetMonths"], 12)
        self.assertFalse(report["approved"])
        self.assertIsNone(artifact)
        data = fixture()
        for row in data["rows"]:
            row["historyRidge"] = row["actual"]
        report, artifact = train(data, "inferior")
        self.assertFalse(report["approved"])
        self.assertIsNone(artifact)

    def test_chronological_validation_and_runtime_prediction_match(self):
        data = fixture()
        report, artifact = train(data, "parity-fixture")
        self.assertTrue(report["approved"], report)
        self.assertEqual(report["holdoutMonths"], data["observedMonths"][-3:])
        self.assertLess(report["validationMonths"][-1], report["holdoutMonths"][0])
        self.assertEqual(report["holdout"]["coverage"]["lostHistoryRidgePairs"], 0)

        # Change a held-out actual to an extreme value. The selected features
        # and alpha are fixed before any holdout actual is scored.
        data["rows"][-1]["actual"] = 10000
        changed, _ = train(data, "later-actual-changed")
        self.assertEqual(changed["featureTrials"], report["featureTrials"])
        self.assert_runtime_parity(artifact, [row["features"] for row in data["rows"][-10:]])

    def test_daily_rate_artifact_preserves_monthly_fallback_and_runtime_parity(self):
        data = fixture()
        data["cycleMonthLabel"] = "closing"
        for row in data["rows"]:
            features = row["features"]
            closing = date.fromisoformat(row["targetMonth"]).replace(day=5)
            opening = closing.replace(year=closing.year - (closing.month == 1), month=(closing.month - 2) % 12 + 1)
            days = (closing - opening).days
            lag, recent = features["lag_1"] / 31, features["mean_3"] / 31
            features.update(cycle_days=days, daily_lag_1=lag, daily_mean_3=recent)
            row["actual"] = (1.5 + 0.5 * lag + 0.4 * recent) * days
        report, artifact = train(data, "daily-parity-fixture")
        self.assertTrue(report["approved"], report)
        self.assertTrue(artifact["models"][0]["dailyRate"])
        self.assertEqual(artifact["cycleMonthLabel"], "closing")
        last = data["rows"][-1]["features"]
        self.assert_runtime_parity(artifact, [last, {**last, "cycle_days": None}])

    def assert_runtime_parity(self, artifact, inputs):
        js = """
          import { readFileSync } from 'node:fs';
          import { predictRidge, validateRidgeArtifact } from './services/ridgeForecast.js';
          const { artifact, inputs } = JSON.parse(readFileSync(0, 'utf8'));
          validateRidgeArtifact(artifact, artifact.firstSourceMonth);
          process.stdout.write(JSON.stringify(inputs.map(row => predictRidge(row, artifact.models))));
        """
        result = subprocess.run(
            ["node", "--input-type=module", "-e", js],
            cwd=BACKEND, input=json.dumps({"artifact": artifact, "inputs": inputs}),
            text=True, capture_output=True, check=True,
        )
        for observed, features in zip(json.loads(result.stdout), inputs, strict=True):
            self.assertAlmostEqual(observed, predict({"features": features}, list(reversed(artifact["models"]))), places=10)


if __name__ == "__main__":
    unittest.main()
