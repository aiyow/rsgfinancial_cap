# RapidOCR receipt pilot

The local app uses RapidOCR for receipt previews and for OCR after submission. It uses Python 3.12, CPU ONNX Runtime, and PP-OCRv5 mobile models with English recognition. The first real image initializes the model sessions, and the worker reuses them across jobs.

## Windows setup

From the repository root in PowerShell, use the following commands with Python 3.12 installed.

```powershell
Set-Location backend
npm ci
py -3.12 -m venv .venv-ocr
& .\.venv-ocr\Scripts\python.exe -m pip install -r ocr/requirements.txt
npm run ocr:models
npm run dev
```

With `uv`, the two virtual environment commands can be run as follows.

```powershell
uv venv --python 3.12 .venv-ocr
uv pip install --python .venv-ocr/Scripts/python.exe -r ocr/requirements.txt
```

`npm run ocr:models` downloads and checksum-verifies three model files in `backend/.ocr-models` and runs a CPU smoke test. The running worker reads the local files. Set `RAPIDOCR_PYTHON` to an interpreter path if the virtual environment is stored elsewhere. Restart the backend after setting up the environment or changing the interpreter.

## Receipt behavior

- A receipt can contain one or two JPEG or PNG images, with the existing filename validation and 5 MiB file limit. The input limit remains 20 megapixels. The quality check still rejects an image if either side is under 600 pixels or the blur score falls below the existing threshold.
- The first OCR pass keeps the image in color and caps the longest side at 1440 pixels. A second, contrast-normalized grayscale pass can use up to 1600 pixels. Both preserve aspect ratio and avoid enlarging smaller images. RapidOCR has a 1280-pixel detection cap and recognizes each detected region from the prepared image.
- A second pass runs when a required field is missing or malformed, field evidence is weak, the overall confidence is low, or a GoTyme reference needs confirmation. A valid value can survive a missing fallback reading. If both passes disagree on a value, higher field confidence wins and the existing review panel shows a warning. Disagreement between separate images still leaves the conflicting field blank. Scores reflect model confidence. Admin checks the original receipt before accepting the payment.
- One receipt job runs at a time, with up to four waiting. The OCR deadlines include time in the OCR queue. For an OCR outage, preview still checks image quality and lets residents submit readable images for Admin review.
- Preview and background logs report the image number, preprocessing, worker startup, image decode, inference, estimated process communication time, parsing and fallback reasons. The background total also reports storage download and result save time. The first pass on a cold worker includes lazy model initialization in inference time. Log entries contain timings and categories.

### Backend configuration

Set these optional values in the backend environment and restart the backend. An unset or out-of-range value uses the default.

| Variable | Default | What it controls |
| --- | ---: | --- |
| `RAPIDOCR_MIN_AVERAGE_CONFIDENCE` | 0.88 | Character-weighted average across recognized text |
| `RAPIDOCR_MIN_FIELD_CONFIDENCE` | 0.90 | Confidence in the text supporting each required field |
| `RAPIDOCR_MAX_SIDE` | 1440 | Primary image longest side in pixels |
| `RAPIDOCR_FALLBACK_MAX_SIDE` | 1600 | Fallback image longest side, at least the primary limit |
| `RAPIDOCR_IDLE_MS` | 600000 | Ten minutes of worker idle time |
| `RAPIDOCR_PREVIEW_TIMEOUT_MS` | 30000 | OCR preview deadline in milliseconds |
| `RAPIDOCR_BACKGROUND_TIMEOUT_MS` | 180000 | Background recognition deadline in milliseconds |

Confidence thresholds accept values from 0 to 1. Image side settings accept integers from 640 to 2048. Idle time accepts 1000 to 3600000 ms, preview accepts 1000 to 60000 ms, and background accepts 1000 to 360000 ms. The ID benchmark uses the same image preparation and conditional recognition with a synthetic card parser. Registration proof scanning continues through its existing verification workflow.

## Tests and benchmark

Run both commands from `backend` after model setup.

```powershell
npm run test:receipt-images
npm run ocr:benchmark
```

The benchmark runs engines in separate processes and reports aggregate results as JSON. It renders the same 24 synthetic receipts, four sample IDs, and two multi-image cases for each engine. The crop experiment runs with the 600-pixel condition disabled locally and still applies the blur check. Each cold time includes the first complete receipt OCR and worker startup. Warm timings exclude rejected images and the separate crop experiment. Peak RAM is sampled every 25 ms by summing resident memory for the benchmark Node process and its OCR subprocesses. The benchmark runs without the web server and database.

### Conditional-pass results

Measured on the same Windows laptop and synthetic fixtures as the original pilot. The runs took place at different times, so the numbers can vary with laptop load.

| RapidOCR measurement | Original two-pass version | Conditional-pass version |
| --- | ---: | ---: |
| Cold first receipt | 10.77 s | 9.37 s |
| Warm receipt p50 | 5.66 s | 2.85 s |
| Warm receipt p95 | 9.24 s | 7.99 s |
| Peak sampled process-tree RAM | 497.6 MiB | 383.0 MiB |
| Total recognition passes across 16 accepted receipt images | 32 | 18 |
| Digital receipt fields correct | 18/18 | 18/18 |
| Angled paper receipt fields correct | 18/18 | 18/18 |
| Multi-image decisions correct, including the expected blank | 6/6 | 6/6 |
| Synthetic ID fields correct | 8/8 | 8/8 |

Two of the 16 accepted receipt images needed fallback. All four sample IDs used one pass. Both versions rejected the six low-light samples and the six tight crops at the existing quality gate. Both read all 18 tight-crop fields correctly when bypassing the minimum-dimension check in the offline experiment. Representative real-world IDs, documents and receipts, and Render latency and memory, are still unverified.

### Original two-pass pilot results

Measured on 29 November 2026 on Windows with an Intel Core i5-5200U and Node.js 22.14.0. The recognition counts are listed as **exact / wrong / blank**. In the conflicting multi-image case, leaving the amount blank is the expected result.

| Fixture group | RapidOCR | Tesseract.js |
| --- | ---: | ---: |
| Digital receipts, 6 images | 18 / 0 / 0 | 18 / 0 / 0 |
| Angled paper, 6 images | 18 / 0 / 0 | 12 / 1 / 5 |
| Low-light paper, 6 images | 0 / 0 / 18 | 0 / 0 / 18 |
| Tight crops with the current minimum, 6 images | 0 / 0 / 18 | 0 / 0 / 18 |
| Tight crops with the minimum disabled for the experiment | 18 / 0 / 0 | 18 / 0 / 0 |
| Multi-image cases, 2 submissions | 6 / 0 / 0 | 6 / 0 / 0 |
| Sample ID names, 4 images | 4 / 0 / 0 | 3 / 0 / 1 |
| Sample ID numbers, 4 images | 4 / 0 / 0 | 2 / 1 / 1 |

Across the 14 accepted receipt jobs, RapidOCR matched 14 amounts, 14 references, and 14 dates, including the expected blank amount in the conflict case. Tesseract.js matched 13 amounts, 11 references, and 12 dates. It returned one wrong reference and left five other fields blank. The existing quality gate rejected all 12 low-light and tight-crop receipts in the main run. The blur check rejected the low-light fixtures before recognition, so that cohort gives no comparison of the two engines on readable low-light receipts.

| Runtime measurement | RapidOCR | Tesseract.js |
| --- | ---: | ---: |
| Cold first receipt | 10.77 s | 2.23 s |
| Warm receipt p50 / p95 | 5.66 s / 9.24 s | 1.26 s / 2.64 s |
| Warm sample ID p50 / p95 | 1.59 s / 1.94 s | 0.31 s / 0.57 s |
| Peak sampled process-tree RAM | 497.6 MiB | 215.6 MiB |

RapidOCR is ready for the local pilot. Its higher accuracy on the synthetic angled-paper fixtures came with higher latency and memory use. Test representative receipts and measure the full backend on the target host before deciding on rollout. Render performance and real receipt accuracy are unverified.

## Local rollback

Before the pilot is committed, the following PowerShell commands restore the five receipt runtime files to their pre-pilot state on the current branch. Save any later edits to those files first. Quit the running backend before restoring them.

```powershell
Set-Location backend
git restore --source=HEAD --worktree -- services/receipts.js services/receiptBatches.js services/receiptOcrQueue.js routes/paymentRoutes.js middleware/receiptUpload.js
npm run dev
```

The rollback above is for running the local app. To remove the pilot from the worktree completely, also revert its receipt-specific test and npm script changes and remove the new OCR files. Once the pilot has its own commit, revert that commit and restart the backend.
