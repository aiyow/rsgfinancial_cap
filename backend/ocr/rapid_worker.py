"""Local CPU OCR worker. Standard output is reserved for the Node protocol."""

import contextlib
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
from tempfile import NamedTemporaryFile
from time import perf_counter
from urllib.request import urlopen

MODEL_ROOT = Path(__file__).resolve().parents[1] / ".ocr-models"
MODEL_URL = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/"
MODELS = {
    "Det": ("det/ch_PP-OCRv5_det_mobile.onnx", "multi", "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae"),
    "Cls": ("cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx", "ch", "54379ae5174d026780215fc748a7f31910dee36818e63d49e17dc598ecc82df7"),
    "Rec": ("rec/en_PP-OCRv5_rec_mobile.onnx", "en", "c3461add59bb4323ecba96a492ab75e06dda42467c9e3d0c18db5d1d21924be8"),
}
MAX_FRAME_BYTES = 16 * 1024 * 1024
MAX_SIDE = 2048
PROTOCOL = sys.stdout.buffer


def verified(path, expected):
    if not path.is_file():
        return False
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest() == expected


def prepare_models():
    MODEL_ROOT.mkdir(parents=True, exist_ok=True)
    for relative, _, expected in MODELS.values():
        destination = MODEL_ROOT / Path(relative).name
        if verified(destination, expected):
            continue
        print(f"Downloading {destination.name}", flush=True)
        temporary = None
        try:
            with NamedTemporaryFile(dir=MODEL_ROOT, delete=False) as output:
                temporary = Path(output.name)
                with urlopen(MODEL_URL + relative, timeout=35) as response:
                    data = response.read(32 * 1024 * 1024 + 1)
                    if len(data) > 32 * 1024 * 1024:
                        raise ValueError("Model download exceeds its size limit")
                    output.write(data)
            if not verified(temporary, expected):
                raise ValueError("Downloaded model checksum did not match")
            temporary.replace(destination)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def load_engine():
    from rapidocr import EngineType, LangCls, LangDet, LangRec, ModelType, OCRVersion, RapidOCR
    import cv2
    import numpy as np

    cv2.setNumThreads(1)
    settings = {
        "Global.log_level": "error",
        "Global.max_side_len": MAX_SIDE,
        "Global.text_score": 0.0,
        "EngineConfig.onnxruntime.intra_op_num_threads": 1,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "Det.limit_type": "max",
        "Det.limit_side_len": 1280,
        "Det.max_candidates": 512,
    }
    language_types = {"Det": LangDet, "Cls": LangCls, "Rec": LangRec}
    for stage, (relative, language, expected) in MODELS.items():
        model = MODEL_ROOT / Path(relative).name
        if not verified(model, expected):
            raise FileNotFoundError("Run npm run ocr:models to prepare the verified model files")
        settings.update({
            f"{stage}.engine_type": EngineType.ONNXRUNTIME,
            f"{stage}.lang_type": language_types[stage](language),
            f"{stage}.model_type": ModelType.MOBILE,
            f"{stage}.ocr_version": OCRVersion.PPOCRV5,
            f"{stage}.model_path": str(model),
        })
    return RapidOCR(params=settings), cv2, np


def smoke_test(engine, cv2, np):
    sample = np.full((192, 512, 3), 255, dtype=np.uint8)
    cv2.putText(sample, "OCR fixture 123", (24, 108), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (0, 0, 0), 3)
    if not engine(sample).txts:
        raise RuntimeError("OCR warmup did not recognize the synthetic sample")


def send(message):
    PROTOCOL.write(json.dumps(message, ensure_ascii=True, allow_nan=False).encode("ascii") + b"\n")
    PROTOCOL.flush()


def read_image():
    header = sys.stdin.buffer.read(4)
    if not header:
        return None
    if len(header) != 4:
        raise ValueError("Incomplete header")
    (size,) = struct.unpack(">I", header)
    if not 24 <= size <= MAX_FRAME_BYTES:
        raise ValueError("Invalid frame size")
    data = sys.stdin.buffer.read(size)
    if len(data) != size:
        raise ValueError("Incomplete frame")
    return data


def recognize(data, engine, cv2, np):
    if data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
        return {"error": "OCR_UNREADABLE"}
    width, height = struct.unpack(">II", data[16:24])
    if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE):
        return {"error": "OCR_UNREADABLE"}
    started = perf_counter()
    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    decoded = perf_counter()
    if image is None or image.shape[:2] != (height, width):
        return {"error": "OCR_UNREADABLE"}
    result = engine(image)
    recognized = perf_counter()
    spans = []
    if result.boxes is not None and result.txts is not None and result.scores is not None:
        for coordinates, text, score in zip(result.boxes, result.txts, result.scores, strict=True):
            if len(spans) == 512 or len(text) > 256:
                return {"error": "OCR_WORKER_ERROR"}
            spans.append({"text": text, "polygon": coordinates.tolist(), "score": float(score)})
    return {
        "spans": spans,
        "decodeMs": (decoded - started) * 1000,
        "inferenceMs": (recognized - decoded) * 1000,
    }


def main():
    if sys.argv[1:] == ["--prepare-models"]:
        prepare_models()
        smoke_test(*load_engine())
        print("RapidOCR CPU models are ready.")
        return
    with contextlib.redirect_stdout(sys.stderr):
        engine, cv2, np = load_engine()
        # The first real image initializes RapidOCR's lazy model sessions.
        send({"ready": True})
        while (data := read_image()) is not None:
            try:
                send(recognize(data, engine, cv2, np))
            except Exception:
                send({"error": "OCR_WORKER_ERROR"})
                return
            finally:
                del data


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    if sys.argv[1:] == ["--prepare-models"]:
        main()
    else:
        try:
            main()
        except Exception:
            send({"error": "OCR_WORKER_ERROR"})
            sys.exit(1)
