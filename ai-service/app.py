from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from pathlib import Path

import numpy as np
from flask import Flask, jsonify, request
from PIL import Image, ImageStat, UnidentifiedImageError
from werkzeug.exceptions import RequestEntityTooLarge

from latih import potong_bingkai_gelap

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = int(os.environ.get("MAKS_UKURAN_FOTO", 5 * 1024 * 1024))

BASE = Path(__file__).resolve().parent
MODEL_DIR = BASE / "model"
BERKAS_EMBEDDER = MODEL_DIR / "efficientnet_lite0.tflite"
BERKAS_LABEL_IMAGENET = MODEL_DIR / "imagenet_labels.txt"
BERKAS_DETEKTOR = MODEL_DIR / "efficientdet_lite0.tflite"

BERKAS_KUNCI_GEMINI = BASE / ".gemini-key"

def baca_kunci_gemini() -> str:
    kunci = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if kunci:
        return kunci
    if BERKAS_KUNCI_GEMINI.exists():
        try:
            return BERKAS_KUNCI_GEMINI.read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""

KUNCI_GEMINI = baca_kunci_gemini()
MODEL_GEMINI = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
BATAS_WAKTU_GEMINI = float(os.environ.get("GEMINI_TIMEOUT", 4))
BATAS_TOTAL_PENDAPAT = float(os.environ.get("GEMINI_TOTAL_TIMEOUT", 4))

EKSTENSI_DIIZINKAN = {"jpg", "jpeg", "png"}
FORMAT_DIIZINKAN = {"JPEG", "PNG", "MPO"}
UKURAN_MODEL = (224, 224)
AMBANG_PERINGATAN = 0.70
AMBANG_TIDAK_DIKENAL = float(os.environ.get("AMBANG_TIDAK_DIKENAL", 0.45))
AMBANG_MARGIN = float(os.environ.get("AMBANG_MARGIN", 0.10))
# Sapi sehat sering berdekatan dengan LSD; margin sedikit dilonggarkan khusus sapi
# agar foto sehat tidak otomatis dianggap "tidak dikenali".
AMBANG_MARGIN_SPESIES = {
    "sapi": float(os.environ.get("AMBANG_MARGIN_SAPI", 0.08)),
}
AMBANG_MAKANAN = float(os.environ.get("AMBANG_MAKANAN", 0.15))
AMBANG_MAKANAN_TOTAL = float(os.environ.get("AMBANG_MAKANAN_TOTAL", 0.30))
AMBANG_BANGUNAN = float(os.environ.get("AMBANG_BANGUNAN", 0.15))
AMBANG_BANGUNAN_TOTAL = float(os.environ.get("AMBANG_BANGUNAN_TOTAL", 0.30))
AMBANG_KEMIRIPAN_SPESIES = float(os.environ.get("AMBANG_KEMIRIPAN_SPESIES", 0.16))
# Embedding kambing lebih jauh dari prototipe, terutama pada foto close-up lesi.
# Ambang khusus kambing dibuat lebih longgar agar foto kulit tetap bisa diperiksa.
AMBANG_KEMIRIPAN_PER_SPESIES = {
    "kambing": float(os.environ.get("AMBANG_KEMIRIPAN_KAMBING", 0.08)),
}
AMBANG_BEDA_SPESIES = float(os.environ.get("AMBANG_BEDA_SPESIES", 0.55))
MAKS_PIKSEL = int(os.environ.get("MAKS_PIKSEL", 40_000_000))
MAKS_SISI = int(os.environ.get("MAKS_SISI", 10_000))
Image.MAX_IMAGE_PIXELS = MAKS_PIKSEL

CIRI_KELAS = {
    "Sehat": [
        "Tidak terlihat luka, benjolan, atau keropeng pada bagian yang tampak",
        "Bulu tampak rata dan ternak berdiri normal",
        "Tidak ada pembengkakan pada kuku atau mulut",
    ],
    "Lumpy Skin Disease (LSD)": [
        "Benjolan keras (nodul) pada kulit",
        "Nodul dapat tersebar di leher, punggung, dan ambing",
        "Kulit tampak menebal di sekitar nodul",
    ],
    "Penyakit Mulut dan Kuku (PMK)": [
        "Luka atau lepuh pada mulut, gusi, dan lidah",
        "Luka pada kuku dan sekitar kuku",
        "Ternak tampak lemas serta tidak mau makan",
    ],
    "Gangguan Kulit (Scabies/Orf)": [
        "Keropeng atau luka pada kulit dan sekitar mulut",
        "Kerontokan bulu setempat",
        "Kulit menebal, bersisik, atau tampak berkerak",
    ],
    "Coccidiosis": [
        "Kotoran berdarah atau berlendir pada alas kandang",
        "Ayam lesu dan bulu tampak kusam",
        "Nafsu makan menurun",
    ],
    "Tetelo (Newcastle Disease)": [
        "Kotoran encer kehijauan",
        "Ayam tampak lesu dan sulit bernapas",
        "Kepala berputar atau sayap terkulai",
    ],
    "Salmonellosis": [
        "Kotoran encer berwarna keputihan atau kekuningan",
        "Ayam tampak lemas dan mengantuk",
        "Bulu di sekitar dubur tampak kotor",
    ],
}

PENYAKIT_DUMMY = {
    "sapi": ["Penyakit Mulut dan Kuku (PMK)", "Lumpy Skin Disease (LSD)"],
    "kambing": ["Gangguan Kulit (Scabies/Orf)"],
    "ayam": ["Coccidiosis", "Tetelo (Newcastle Disease)", "Salmonellosis"],
}

LABEL_MAKANAN = {
    "plate", "soup bowl", "mixing bowl", "hot pot", "wok", "frying pan",
    "menu", "restaurant", "dining table", "tray", "plate rack",
    "guacamole", "consomme", "hotdog", "cheeseburger", "carbonara",
    "chocolate sauce", "dough", "meat loaf", "pizza", "potpie", "burrito",
    "ice cream", "ice lolly", "French loaf", "bagel", "pretzel",
    "mashed potato", "broccoli", "cauliflower", "zucchini",
    "spaghetti squash", "acorn squash", "butternut squash", "cucumber",
    "artichoke", "bell pepper", "cardoon", "mushroom", "strawberry",
    "orange", "lemon", "fig", "pineapple", "banana", "jackfruit",
    "custard apple", "pomegranate", "espresso", "cup", "eggnog",
    "coffee mug", "beer glass", "wine bottle", "water bottle", "pop bottle",
    "bakery", "confectionery", "grocery store",
    "rotisserie", "wooden spoon", "spatula", "waffle iron", "toaster",
}

LABEL_BANGUNAN = {
    "pier", "steel arch bridge", "suspension bridge", "viaduct",
    "greenhouse", "dome", "crane", "palace", "church", "monastery",
    "mosque", "castle", "hospital", "house", "mobile home", "boathouse",
    "library", "planetarium", "restaurant", "lighthouse",
}

HEWAN_COCO = {
    "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe",
}

HEWAN_TERNAK_COCO = {"bird", "sheep", "cow"}

KATA_HEWAN_BUKAN_TERNAK = (
    "dog", "terrier", "hound", "retriever", "spaniel", "poodle",
    "collie", "shepherd", "husky", "malamute", "schnauzer", "pinscher",
    "setter", "wolf", "fox", "dingo", "coyote", "hyena", "jackal",
    "cat", "tabby", "siamese", "persian", "lynx", "cougar", "leopard",
    "jaguar", "cheetah", "lion", "tiger", "puma", "ocelot", "serval",
    "horse", "sorrel", "zebra", "donkey", "elephant", "bear", "giraffe",
    "monkey", "baboon", "macaque", "chimpanzee", "gorilla", "orangutan",
    "rabbit", "hare", "hamster", "guinea pig", "squirrel", "kangaroo",
    "koala", "panda", "deer", "gazelle", "impala", "antelope",
    "goldfish", "shark", "snake", "lizard", "turtle", "crocodile",
)

OBJEK_BUKAN_TERNAK_COCO = {
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train",
    "truck", "boat", "traffic light", "fire hydrant", "stop sign",
    "parking meter", "bench", "backpack", "umbrella", "handbag", "tie",
    "suitcase", "sports ball", "kite", "baseball bat", "baseball glove",
    "skateboard", "surfboard", "tennis racket", "bottle", "wine glass",
    "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich",
    "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake",
    "chair", "couch", "potted plant", "bed", "dining table", "toilet",
    "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator", "book",
    "clock", "vase", "scissors", "teddy bear", "hair drier", "toothbrush",
}

OBJEK_MAKANAN_COCO = {
    "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl",
    "banana", "apple", "sandwich", "orange", "broccoli", "carrot",
    "hot dog", "pizza", "donut", "cake", "dining table",
}

class ModelKlasifikasi:

    def __init__(self, spesies: str, berkas: Path):
        isi = np.load(berkas, allow_pickle=False)
        self.spesies = spesies
        self.W = isi["W"].astype(np.float32)
        self.b = isi["b"].astype(np.float32)
        self.bias = isi["bias"].astype(np.float32) if "bias" in isi.files else np.zeros_like(self.b)
        self.suhu = float(isi["suhu"])
        self.kelas = [str(k) for k in isi["kelas"]]
        self.nama = f"efficientnet-lite0+softmax-{spesies}-v1"

    def prediksi(self, embedding: np.ndarray) -> tuple[str, float, list[dict]]:
        logits = (embedding @ self.W + self.b + self.bias) / self.suhu
        logits = logits - logits.max()
        exp = np.exp(logits)
        peluang = exp / exp.sum()
        urut = np.argsort(-peluang)
        peringkat = [
            {"kelas": self.kelas[i], "peluang": round(float(peluang[i]), 4)} for i in urut
        ]
        teratas = urut[0]
        return self.kelas[teratas], float(peluang[teratas]), peringkat

class ModelSpesies:

    def __init__(self, berkas: Path):
        isi = np.load(berkas, allow_pickle=False)
        self.W = isi["W"].astype(np.float32)
        self.b = isi["b"].astype(np.float32)
        self.suhu = float(isi["suhu"])
        self.kelas = [str(k) for k in isi["kelas"]]
        self.prototipe = {
            sp: isi[f"proto_{sp}"].astype(np.float32)
            for sp in self.kelas
            if f"proto_{sp}" in isi.files
        }

    def evaluasi(self, embedding: np.ndarray) -> tuple[str, float, dict[str, float], dict[str, float]]:
        logits = (embedding @ self.W + self.b) / self.suhu
        logits = logits - logits.max()
        exp = np.exp(logits)
        peluang = exp / exp.sum()
        prob = {self.kelas[i]: float(peluang[i]) for i in range(len(self.kelas))}
        teratas = max(prob, key=prob.get)
        kemiripan = {
            sp: float((proto @ embedding).max()) if len(proto) else 0.0
            for sp, proto in self.prototipe.items()
        }
        return teratas, prob[teratas], prob, kemiripan


MODEL: dict[str, ModelKlasifikasi] = {}
MODEL_SPESIES: ModelSpesies | None = None
METADATA: dict = {}
LABELS_IMAGENET: list[str] = []

if BERKAS_LABEL_IMAGENET.exists():
    try:
        LABELS_IMAGENET = BERKAS_LABEL_IMAGENET.read_text(encoding="utf-8").splitlines()
    except OSError:
        LABELS_IMAGENET = []

LABEL_HEWAN_BUKAN_TERNAK = {
    label for label in LABELS_IMAGENET
    if any(kata in label.lower() for kata in KATA_HEWAN_BUKAN_TERNAK)
}

def siapkan_model() -> None:

    global METADATA, MODEL_SPESIES
    berkas_meta = MODEL_DIR / "metadata.json"
    if berkas_meta.exists():
        try:
            METADATA = json.loads(berkas_meta.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            METADATA = {}

    for spesies in ("sapi", "kambing", "ayam"):
        berkas = MODEL_DIR / f"{spesies}.npz"
        if berkas.exists():
            try:
                MODEL[spesies] = ModelKlasifikasi(spesies, berkas)
            except Exception as e:
                print(f"[ai-service] gagal memuat model {spesies}: {e}")

    berkas_spesies = MODEL_DIR / "spesies.npz"
    if berkas_spesies.exists():
        try:
            MODEL_SPESIES = ModelSpesies(berkas_spesies)
        except Exception as e:
            MODEL_SPESIES = None
            print(f"[ai-service] gagal memuat model spesies: {e}")

def ambil_embedder():

    global _EMBEDDER
    if _EMBEDDER is False:
        return None
    if _EMBEDDER is not None:
        return _EMBEDDER
    if not BERKAS_EMBEDDER.exists():
        print(f"[ai-service] {BERKAS_EMBEDDER.name} tidak ada -> mode dummy")
        _EMBEDDER = False
        return None
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    dasar = mp_python.BaseOptions(model_asset_path=str(BERKAS_EMBEDDER))
    opsi = vision.ImageEmbedderOptions(base_options=dasar, l2_normalize=True, quantize=False)
    _EMBEDDER = vision.ImageEmbedder.create_from_options(opsi)
    return _EMBEDDER

_EMBEDDER = None

_KLASIFIKASI = None
_KLASIFIKASI_GAGAL = False

def ambil_klasifikasi_gambar():

    global _KLASIFIKASI, _KLASIFIKASI_GAGAL
    if _KLASIFIKASI_GAGAL:
        return None
    if _KLASIFIKASI is not None:
        return _KLASIFIKASI
    if not BERKAS_EMBEDDER.exists() or not LABELS_IMAGENET:
        _KLASIFIKASI_GAGAL = True
        return None
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    dasar = mp_python.BaseOptions(model_asset_path=str(BERKAS_EMBEDDER))
    opsi = vision.ImageClassifierOptions(base_options=dasar, max_results=5)
    try:
        _KLASIFIKASI = vision.ImageClassifier.create_from_options(opsi)
    except Exception as e:
        print(f"[ai-service] pemeriksa makanan tidak aktif: {e}")
        _KLASIFIKASI_GAGAL = True
        return None
    return _KLASIFIKASI

def klasifikasi_imagenet(rgb: Image.Image) -> list[tuple[str, float]]:

    klasifikasi = ambil_klasifikasi_gambar()
    if klasifikasi is None:
        return []
    try:
        import mediapipe as mp
        hasil = klasifikasi.classify(
            mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(rgb))
        )
        kategori = hasil.classifications[0].categories
    except Exception:
        return []

    daftar = []
    for item in kategori:
        indeks = int(item.index) + 1
        label = LABELS_IMAGENET[indeks] if 0 <= indeks < len(LABELS_IMAGENET) else ""
        daftar.append((label, float(item.score)))
    return daftar

def deteksi_makanan(rgb: Image.Image, kategori: list[tuple[str, float]] | None = None) -> bool:

    if kategori is None:
        kategori = klasifikasi_imagenet(rgb)
    if not kategori:
        return False

    label_teratas, skor_teratas = kategori[0]
    skor_makanan = sum(skor for label, skor in kategori if label in LABEL_MAKANAN)
    if label_teratas in LABEL_MAKANAN and skor_teratas >= AMBANG_MAKANAN:
        return True
    return skor_makanan >= AMBANG_MAKANAN_TOTAL

def deteksi_bangunan(rgb: Image.Image, kategori: list[tuple[str, float]] | None = None) -> bool:

    if kategori is None:
        kategori = klasifikasi_imagenet(rgb)
    if not kategori:
        return False

    label_teratas, skor_teratas = kategori[0]
    skor_bangunan = sum(skor for label, skor in kategori if label in LABEL_BANGUNAN)
    if label_teratas in LABEL_BANGUNAN and skor_teratas >= AMBANG_BANGUNAN:
        return True
    return skor_bangunan >= AMBANG_BANGUNAN_TOTAL

_DETEKTOR = None
_DETEKTOR_GAGAL = False

def ambil_detektor_objek():

    global _DETEKTOR, _DETEKTOR_GAGAL
    if _DETEKTOR_GAGAL:
        return None
    if _DETEKTOR is not None:
        return _DETEKTOR
    if not BERKAS_DETEKTOR.exists():
        _DETEKTOR_GAGAL = True
        return None
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    dasar = mp_python.BaseOptions(model_asset_path=str(BERKAS_DETEKTOR))
    opsi = vision.ObjectDetectorOptions(base_options=dasar, score_threshold=0.25, max_results=10)
    try:
        _DETEKTOR = vision.ObjectDetector.create_from_options(opsi)
    except Exception as e:
        print(f"[ai-service] pemeriksa objek tidak aktif: {e}")
        _DETEKTOR_GAGAL = True
        return None
    return _DETEKTOR

def deteksi_coco(rgb: Image.Image) -> list[tuple[str, float]]:
    detektor = ambil_detektor_objek()
    if detektor is None:
        return []
    try:
        import mediapipe as mp
        hasil = detektor.detect(
            mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(rgb))
        )
        deteksi = hasil.detections
    except Exception:
        return []

    daftar = []
    for item in deteksi:
        if not item.categories:
            continue
        kategori = item.categories[0]
        daftar.append((str(kategori.category_name or ""), float(kategori.score)))
    return daftar

def deteksi_objek_bukan_ternak(
    rgb: Image.Image,
    objek_coco: list[tuple[str, float]] | None = None,
    cocok_dataset: bool = False,
) -> str | None:
    if objek_coco is None:
        objek_coco = deteksi_coco(rgb)
    if not objek_coco:
        return None

    ada_ternak = any(nama in HEWAN_TERNAK_COCO and skor >= 0.25 for nama, skor in objek_coco)
    if ada_ternak:
        return None

    for nama, skor in objek_coco:
        if nama == "person" and skor >= (0.55 if cocok_dataset else 0.35):
            return "manusia"
        if nama in OBJEK_MAKANAN_COCO and skor >= 0.45:
            return "objek"
        if not cocok_dataset and nama in OBJEK_BUKAN_TERNAK_COCO and skor >= 0.40:
            return "objek"
    return None

def deteksi_hewan_bukan_ternak(
    rgb: Image.Image,
    kategori: list[tuple[str, float]] | None = None,
    objek_coco: list[tuple[str, float]] | None = None,
    cocok_dataset: bool = False,
    spesies: str | None = None,
) -> bool:
    if objek_coco is None:
        objek_coco = deteksi_coco(rgb)

    # COCO tidak punya kelas "kambing"; kambing sering terbaca sebagai sheep/horse.
    ternak_coco = set(HEWAN_TERNAK_COCO)
    if spesies == "kambing":
        ternak_coco.add("horse")

    ada_ternak = any(nama in ternak_coco and skor >= 0.25 for nama, skor in objek_coco)
    if ada_ternak:
        return False

    hewan_coco_lain = any(
        nama in HEWAN_COCO and nama not in ternak_coco and skor >= 0.55
        for nama, skor in objek_coco
    )
    if hewan_coco_lain and not cocok_dataset and spesies != "kambing":
        return True

    if kategori is None:
        kategori = klasifikasi_imagenet(rgb)
    if not kategori:
        return False

    skor_hewan = sum(skor for label, skor in kategori if label in LABEL_HEWAN_BUKAN_TERNAK)
    label_kuat = any(label in LABEL_HEWAN_BUKAN_TERNAK and skor >= 0.30 for label, skor in kategori)
    if spesies == "kambing":
        # Close-up kulit kambing bisa terbaca "bear"/"horse" oleh COCO dan label
        # ImageNet yang lemah tersebar. Veto hanya jika ada satu label yang kuat.
        return label_kuat and not cocok_dataset
    return (label_kuat or skor_hewan >= 0.40) and not cocok_dataset

def cek_ketidaksesuaian_coco(spesies: str, objek_coco: list[tuple[str, float]]) -> str | None:
    if not objek_coco:
        return None
    ada_mamalia_ternak = any(nama in ("cow", "sheep") and skor >= 0.45 for nama, skor in objek_coco)
    ada_ayam = any(nama == "bird" and skor >= 0.45 for nama, skor in objek_coco)

    # COCO sering tertukar antara cow dan sheep untuk kambing/sapi, jadi bedakan unggas vs mamalia ternak di sini
    if ada_ayam and not ada_mamalia_ternak and spesies != "ayam":
        return "ayam"
    if ada_mamalia_ternak and not ada_ayam and spesies == "ayam":
        return "sapi atau kambing"
    return None

def praproses(isi: bytes):

    try:
        gambar = Image.open(io.BytesIO(isi))
    except Image.DecompressionBombError:
        raise ValueError("Resolusi gambar terlalu besar (maksimal 40 MP).")
    except (UnidentifiedImageError, OSError):
        raise ValueError("Berkas bukan gambar yang valid.")

    if gambar.format not in FORMAT_DIIZINKAN:
        raise ValueError("Berkas bukan gambar JPG atau PNG yang valid.")

    lebar_asli, tinggi_asli = gambar.size
    if lebar_asli < 16 or tinggi_asli < 16:
        raise ValueError("Resolusi gambar terlalu kecil (minimal 16x16 piksel).")
    if lebar_asli > MAKS_SISI or tinggi_asli > MAKS_SISI or lebar_asli * tinggi_asli > MAKS_PIKSEL:
        raise ValueError("Resolusi gambar terlalu besar (maksimal 40 MP atau 10.000 px per sisi).")

    try:
        gambar.load()
    except Image.DecompressionBombError:
        raise ValueError("Resolusi gambar terlalu besar (maksimal 40 MP).")
    except (UnidentifiedImageError, OSError):
        raise ValueError("Berkas bukan gambar yang valid.")

    rgb = gambar.convert("RGB")
    kecil = rgb.resize(UKURAN_MODEL)

    stat = ImageStat.Stat(kecil)
    kecerahan = sum(stat.mean) / 3.0
    kontras = sum(stat.stddev) / 3.0

    if kecerahan > 245 and kontras < 2.0:
        raise ValueError("Foto tampak kosong/polos. Unggah foto ternak yang jelas.")

    info = {
        "lebar_asli": lebar_asli,
        "tinggi_asli": tinggi_asli,
        "ukuran_model": list(UKURAN_MODEL),
        "kecerahan": round(kecerahan, 1),
        "kontras": round(kontras, 1),
    }
    return rgb, info

def dummy_prediksi(spesies: str, rgb: Image.Image, info: dict):

    kecil = rgb.resize(UKURAN_MODEL)
    seed = kecil.tobytes()
    daftar = PENYAKIT_DUMMY[spesies]

    def acak(tanda: bytes, minimum: float, maksimum: float) -> float:
        angka = int.from_bytes(hashlib.sha256(seed + tanda).digest()[:6], "big")
        return minimum + (angka / 0xFFFFFFFFFFFF) * (maksimum - minimum)

    penyakit = daftar[int(acak(b"|idx", 0, 1000)) % len(daftar)]
    if acak(b"|yakin", 0, 1) < 0.20:
        confidence = acak(b"|rendah", 0.42, 0.68)
    else:
        confidence = acak(b"|tinggi", 0.74, 0.97)
    return penyakit, confidence, [], "dummy-v1"

def siapkan_gambar_gemini(rgb: Image.Image) -> str:

    kecil = rgb.copy()
    kecil.thumbnail((768, 768))
    buf = io.BytesIO()
    kecil.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode("ascii")

def baca_json_gemini(teks: str) -> dict:

    teks = (teks or "").strip()
    if teks.startswith("```"):
        teks = teks.strip("`").strip()
        if teks.lower().startswith("json"):
            teks = teks[4:]
    awal, akhir = teks.find("{"), teks.rfind("}")
    if awal != -1 and akhir > awal:
        teks = teks[awal : akhir + 1]
    return json.loads(teks)

def pendapat_gemini(rgb: Image.Image, spesies: str, penyakit: str, confidence: float):

    if not KUNCI_GEMINI:
        return None

    perintah = (
        "Anda asisten kesehatan ternak untuk peternak Indonesia. "
        f"Pengguna memilih jenis ternak \"{spesies}\" (pilihan valid hanya: sapi, kambing, ayam). "
        f"Model klasifikasi kami menyebut kemungkinan \"{penyakit}\" dengan keyakinan {round(confidence * 100)}%. "
        "Pertama, identifikasi objek pada foto secara objektif (jangan menganggap foto pasti sesuai pilihan pengguna). "
        "Catatan khusus: jika pilihan adalah ayam, foto kotoran/feses ayam di alas kandang juga dianggap valid untuk ayam. "
        "Jika foto adalah bagian tubuh dekat seperti hidung/mulut/kulit sapi, tetap identifikasi sebagai sapi, bukan kambing. "
        "Kedua, nilai apakah hasil klasifikasi masuk akal menggunakan bahasa Indonesia sederhana. "
        "Balas HANYA satu objek JSON dengan kunci: "
        "spesies_terdeteksi (pilih tepat satu: sapi, kambing, ayam, hewan_lain, bukan_ternak), "
        "spesies_sesuai (true jika foto sesuai pilihan pengguna, false jika berbeda spesies atau bukan ternak), "
        "kesan (teks singkat), sejalan (true atau false), "
        "keyakinan (rendah, sedang, atau tinggi), "
        "penjelasan (2 sampai 3 kalimat), saran (paling banyak 3 kalimat singkat)."
    )

    muatan = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": perintah},
                    {"inline_data": {"mime_type": "image/jpeg", "data": siapkan_gambar_gemini(rgb)}},
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 512,
            "responseMimeType": "application/json",
        },
    }

    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"{MODEL_GEMINI}:generateContent?key={KUNCI_GEMINI}"
    )
    permintaan = urllib.request.Request(
        url,
        data=json.dumps(muatan).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    mulai = time.perf_counter()
    try:
        with urllib.request.urlopen(permintaan, timeout=BATAS_WAKTU_GEMINI) as jawab:
            isi = json.loads(jawab.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"[ai-service] Gemini menolak permintaan: HTTP {e.code}")
        return None
    except Exception as e:
        print(f"[ai-service] Gemini tidak dapat dihubungi: {type(e).__name__}")
        return None

    try:
        bagian = isi["candidates"][0]["content"]["parts"]
        teks = "".join(p.get("text", "") for p in bagian)
        data = baca_json_gemini(teks)
    except Exception:
        print("[ai-service] jawaban Gemini tidak dapat dibaca")
        return None

    penjelasan = str(data.get("penjelasan") or "").strip()
    if not penjelasan:
        return None

    sejalan = data.get("sejalan")
    if isinstance(sejalan, str):
        sejalan = sejalan.strip().lower() in {"true", "ya", "yes", "1"}
    else:
        sejalan = bool(sejalan)

    saran = data.get("saran") or []
    if isinstance(saran, str):
        saran = [saran]

    spesies_terdeteksi = str(data.get("spesies_terdeteksi") or "").strip().lower()
    spesies_sesuai = data.get("spesies_sesuai")
    if isinstance(spesies_sesuai, str):
        spesies_sesuai = spesies_sesuai.strip().lower() in {"true", "ya", "yes", "1"}
    elif spesies_sesuai is None:
        spesies_sesuai = True
    else:
        spesies_sesuai = bool(spesies_sesuai)

    return {
        "sumber": f"gemini ({MODEL_GEMINI})",
        "spesies_terdeteksi": spesies_terdeteksi,
        "spesies_sesuai": spesies_sesuai,
        "kesan": str(data.get("kesan") or "").strip()[:120],
        "sejalan": sejalan,
        "keyakinan": str(data.get("keyakinan") or "").strip()[:20],
        "penjelasan": penjelasan[:600],
        "saran": [str(s).strip()[:200] for s in saran if str(s).strip()][:3],
        "durasi_ms": round((time.perf_counter() - mulai) * 1000, 1),
    }

@app.get("/health")
def health():
    model_aktif = {
        sp: {
            "model": m.nama,
            "kelas": m.kelas,
            "akurasi_uji": METADATA.get(sp, {}).get("akurasi_uji"),
        }
        for sp, m in MODEL.items()
    }
    return jsonify(
        status="ok",
        mode="nyata" if MODEL else "dummy",
        embedder=siapkan_embedder_aktif(),
        model=model_aktif,
        gemini="aktif" if KUNCI_GEMINI else "tidak diset",
        gemini_model=MODEL_GEMINI if KUNCI_GEMINI else None,
        pemeriksa_makanan="aktif" if LABELS_IMAGENET and BERKAS_EMBEDDER.exists() else "tidak aktif",
        pemeriksa_objek="aktif" if BERKAS_DETEKTOR.exists() else "tidak aktif",
        pemeriksa_bangunan="aktif" if LABELS_IMAGENET else "tidak aktif",
        pemeriksa_hewan="aktif" if LABEL_HEWAN_BUKAN_TERNAK and BERKAS_DETEKTOR.exists() else "tidak aktif",
        verifikator_spesies="aktif" if MODEL_SPESIES is not None else "tidak aktif",
        ambang_tidak_dikenali=AMBANG_TIDAK_DIKENAL,
        ambang_margin=AMBANG_MARGIN,
        ambang_margin_sapi=AMBANG_MARGIN_SPESIES["sapi"],
        ambang_kemiripan_spesies=AMBANG_KEMIRIPAN_SPESIES,
        ambang_kemiripan_kambing=AMBANG_KEMIRIPAN_PER_SPESIES["kambing"],
        ambang_makanan=AMBANG_MAKANAN,
        ambang_makanan_total=AMBANG_MAKANAN_TOTAL,
        ambang_bangunan=AMBANG_BANGUNAN,
        ambang_bangunan_total=AMBANG_BANGUNAN_TOTAL,
        spesies=list(PENYAKIT_DUMMY.keys()),
    )

def siapkan_embedder_aktif() -> str:
    if not MODEL:
        return "tidak dipakai (mode dummy)"
    return "efficientnet_lite0.tflite" if BERKAS_EMBEDDER.exists() else "hilang"

def balas_tidak_dikenali(
    pesan: str,
    spesies: str,
    info: dict,
    model_nama: str,
    mulai: float,
    fitur_visual: list[str] | None = None,
    confidence: float = 0,
    margin: float | None = None,
    peringkat: list[dict] | None = None,
):
    durasi = round((time.perf_counter() - mulai) * 1000, 1)
    return jsonify(
        status="tidak_dikenali",
        pesan=pesan,
        spesies=spesies,
        penyakit="Tidak dapat dikenali",
        confidence=confidence,
        margin=margin,
        fitur_visual=fitur_visual if fitur_visual is not None else [pesan],
        kualitas_foto=info,
        peringkat=peringkat if peringkat is not None else [],
        peringatan=True,
        model=model_nama,
        pendapat_kedua=None,
        durasi_ms=durasi,
    )

@app.post("/predict")
def predict():
    mulai = time.perf_counter()

    spesies = (request.form.get("spesies") or "").strip().lower()
    if spesies not in PENYAKIT_DUMMY:
        return jsonify(error="Spesies tidak dikenal. Pilih sapi, kambing, atau ayam."), 400

    berkas = request.files.get("gambar")
    if berkas is None or berkas.filename == "":
        return jsonify(error="Berkas gambar wajib dikirim dengan nama field 'gambar'."), 400

    ekstensi = berkas.filename.rsplit(".", 1)[-1].lower() if "." in berkas.filename else ""
    if ekstensi not in EKSTENSI_DIIZINKAN:
        return jsonify(error="Format berkas harus JPG atau PNG."), 400

    isi = berkas.read()
    if not isi:
        return jsonify(error="Berkas gambar kosong."), 400

    try:
        rgb, info = praproses(isi)
    except ValueError as e:
        return jsonify(error=str(e)), 400

    model = MODEL.get(spesies)
    embedder = ambil_embedder() if (model or MODEL_SPESIES) else None
    embedding = None
    if embedder is not None:
        import mediapipe as mp

        gambar = potong_bingkai_gelap(rgb)
        hasil = embedder.embed(
            mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(gambar))
        )
        embedding = np.asarray(hasil.embeddings[0].embedding, dtype=np.float32)

    pred_sp, prob_pred, prob_spesies, sim_spesies = (None, 0.0, {}, {})
    if MODEL_SPESIES is not None and embedding is not None:
        pred_sp, prob_pred, prob_spesies, sim_spesies = MODEL_SPESIES.evaluasi(embedding)

    sim_terpilih = sim_spesies.get(spesies, 0.0)
    cocok_dataset_kuat = pred_sp == spesies and sim_terpilih >= 0.35

    objek_coco = deteksi_coco(rgb)
    kategori_imagenet = klasifikasi_imagenet(rgb)

    alasan_objek = deteksi_objek_bukan_ternak(rgb, objek_coco, cocok_dataset=cocok_dataset_kuat)
    if alasan_objek == "manusia":
        return balas_tidak_dikenali(
            "Foto terdeteksi manusia, bukan ternak. Unggah foto sapi, kambing, atau ayam.",
            spesies, info, "pemeriksa-objek", mulai,
            ["Foto terdeteksi manusia, bukan ternak"],
        )
    if alasan_objek == "objek":
        return balas_tidak_dikenali(
            "Foto terdeteksi objek selain ternak. Ambil foto sapi, kambing, atau ayam yang jelas.",
            spesies, info, "pemeriksa-objek", mulai,
            ["Foto terdeteksi objek, bukan ternak"],
        )

    ada_makanan_coco = any(nama in OBJEK_MAKANAN_COCO and skor >= 0.40 for nama, skor in objek_coco)
    ada_ternak_coco = any(nama in HEWAN_TERNAK_COCO and skor >= 0.25 for nama, skor in objek_coco)
    if deteksi_makanan(rgb, kategori_imagenet) and not ada_ternak_coco:
        pengecualian_ayam = spesies == "ayam" and pred_sp == "ayam" and sim_terpilih >= 0.45 and not ada_makanan_coco
        if not pengecualian_ayam:
            return balas_tidak_dikenali(
                "Foto terdeteksi makanan atau objek, bukan ternak. Ambil foto bagian tubuh ternak yang jelas.",
                spesies, info, "pemeriksa-makanan", mulai,
                ["Foto terdeteksi makanan atau objek, bukan ternak"],
            )

    if deteksi_bangunan(rgb, kategori_imagenet) and not ada_ternak_coco and not cocok_dataset_kuat:
        return balas_tidak_dikenali(
            "Foto terdeteksi bangunan atau lingkungan, bukan ternak. Ambil foto bagian tubuh ternak yang jelas.",
            spesies, info, "pemeriksa-bangunan", mulai,
            ["Foto terdeteksi bangunan atau lingkungan, bukan ternak"],
        )

    if deteksi_hewan_bukan_ternak(rgb, kategori_imagenet, objek_coco, cocok_dataset=cocok_dataset_kuat, spesies=spesies):
        return balas_tidak_dikenali(
            "Foto terdeteksi hewan selain ternak. Hanya sapi, kambing, dan ayam yang dapat dipindai.",
            spesies, info, "pemeriksa-hewan", mulai,
            ["Foto terdeteksi hewan selain ternak"],
        )

    spesies_coco = cek_ketidaksesuaian_coco(spesies, objek_coco)
    if spesies_coco:
        return balas_tidak_dikenali(
            f"Foto terdeteksi sebagai {spesies_coco}, bukan {spesies}. Pilih jenis ternak {spesies_coco} atau unggah foto {spesies}.",
            spesies, info, "pemeriksa-spesies-coco", mulai,
            [f"Foto terdeteksi sebagai {spesies_coco}, bukan {spesies}"],
        )

    if MODEL_SPESIES is not None and pred_sp is not None:
        sim_pred = sim_spesies.get(pred_sp, 0.0)
        sp_lain = max((k for k in sim_spesies if k != spesies), key=lambda k: sim_spesies[k], default=None)
        sim_lain = sim_spesies.get(sp_lain, 0.0) if sp_lain else 0.0

        def coco_kuat(ambang: float) -> bool:
            if spesies == "sapi":
                return any(n == "cow" and s >= ambang for n, s in objek_coco)
            if spesies == "kambing":
                return any(n in ("sheep", "horse") and s >= ambang for n, s in objek_coco)
            if spesies == "ayam":
                return any(n == "bird" and s >= ambang for n, s in objek_coco)
            return False

        # Deteksi COCO yang sangat kuat (mis. bird 0.90 untuk ayam) lebih dipercaya
        # daripada model spesies yang bisa keliru pada foto close-up.
        if pred_sp != spesies and prob_pred >= AMBANG_BEDA_SPESIES and not coco_kuat(0.65):
            return balas_tidak_dikenali(
                f"Foto lebih sesuai dengan {pred_sp}, bukan {spesies}. Pilih jenis ternak {pred_sp} atau unggah foto {spesies}.",
                spesies, info, "verifikator-spesies", mulai,
                [f"Foto terdeteksi lebih mirip {pred_sp} ({round(prob_pred * 100)}%), bukan {spesies}"],
            )

        # Prototipe hanya dipakai saat model spesies masih ragu. Kambing sering
        # berdekatan dengan prototipe sapi, jadi jangan langsung menolak.
        if (
            sp_lain
            and prob_pred < 0.50
            and sim_lain >= sim_terpilih + 0.30
            and sim_lain >= 0.55
        ):
            return balas_tidak_dikenali(
                f"Foto lebih mendekati ciri visual {sp_lain} pada dataset, bukan {spesies}. Pilih jenis ternak {sp_lain} atau unggah foto {spesies}.",
                spesies, info, "verifikator-prototipe", mulai,
                [f"Ciri visual lebih dekat ke {sp_lain}, bukan {spesies}"],
            )

        if (
            spesies == "kambing"
            and any(n == "cow" and s >= 0.65 for n, s in objek_coco)
            and (prob_spesies.get("sapi", 0.0) >= 0.25 or sim_spesies.get("sapi", 0.0) >= sim_terpilih - 0.03)
        ):
            return balas_tidak_dikenali(
                "Foto terdeteksi sebagai sapi, bukan kambing. Pilih jenis ternak sapi atau unggah foto kambing.",
                spesies, info, "verifikator-sapi-coco", mulai,
                ["Foto terdeteksi sebagai sapi, bukan kambing"],
            )

        coco_sesuai = coco_kuat(0.45)
        ambang_kemiripan = AMBANG_KEMIRIPAN_PER_SPESIES.get(spesies, AMBANG_KEMIRIPAN_SPESIES)
        if sim_terpilih < ambang_kemiripan and not coco_sesuai:
            return balas_tidak_dikenali(
                f"Foto tidak sesuai dengan ciri ternak {spesies} pada dataset. Pastikan foto jelas menampilkan sapi, kambing, atau ayam.",
                spesies, info, "verifikator-dataset", mulai,
                [f"Foto di luar pola visual dataset {spesies}"],
            )

    fitur_visual: list[str] = []

    if model and embedding is not None:
        penyakit, confidence, peringkat = model.prediksi(embedding)
        nama_model = model.nama
        fitur_visual = list(CIRI_KELAS.get(penyakit, []))
    else:
        penyakit, confidence, peringkat, nama_model = dummy_prediksi(spesies, rgb, info)
        fitur_visual = list(CIRI_KELAS.get(penyakit, []))

    if info["kecerahan"] < 60:
        fitur_visual.append("Catatan foto: pencahayaan terlalu gelap")
        confidence *= 0.72
    if info["kontras"] < 18:
        fitur_visual.append("Catatan foto: kurang tajam / kontras rendah")
        confidence *= 0.82

    confidence = round(min(max(confidence, 0.05), 0.99), 4)

    margin = None
    if len(peringkat) >= 2:
        margin = round(float(peringkat[0]["peluang"]) - float(peringkat[1]["peluang"]), 4)

    tidak_dikenali = confidence < AMBANG_TIDAK_DIKENAL
    ambang_margin = AMBANG_MARGIN_SPESIES.get(spesies, AMBANG_MARGIN)
    if margin is not None and margin < ambang_margin:
        tidak_dikenali = True

    if tidak_dikenali:
        catatan_foto = [f for f in fitur_visual if f.startswith("Catatan foto:")]
        return balas_tidak_dikenali(
            "Foto tidak terlihat seperti ternak atau terlalu gelap/buram. Ambil ulang foto bagian tubuh ternak yang jelas.",
            spesies, info, nama_model, mulai,
            catatan_foto + ["Foto tidak menunjukkan ciri ternak yang jelas"],
            confidence=confidence, margin=margin, peringkat=peringkat,
        )

    pendapat = None
    if KUNCI_GEMINI and (time.perf_counter() - mulai) < 3.0:
        pelaksana = ThreadPoolExecutor(max_workers=1)
        tugas = pelaksana.submit(pendapat_gemini, rgb, spesies, penyakit, confidence)
        try:
            pendapat = tugas.result(timeout=BATAS_TOTAL_PENDAPAT)
        except FutureTimeout:
            pendapat = None
            print("[ai-service] pendapat kedua dilewati karena melebihi batas waktu")
        except Exception:
            pendapat = None
        finally:
            pelaksana.shutdown(wait=False)

    if pendapat:
        sp_gemini = pendapat.pop("spesies_terdeteksi", "")
        sesuai_gemini = pendapat.pop("spesies_sesuai", True)
        if not sesuai_gemini or (sp_gemini in ("sapi", "kambing", "ayam") and sp_gemini != spesies) or sp_gemini in ("hewan_lain", "bukan_ternak"):
            if sp_gemini in ("sapi", "kambing", "ayam") and sp_gemini != spesies:
                pesan = f"Foto terdeteksi sebagai {sp_gemini}, bukan {spesies}. Pilih jenis ternak {sp_gemini} atau unggah foto {spesies}."
            else:
                pesan = "Foto bukan ternak sapi, kambing, atau ayam yang valid. Unggah foto ternak yang sesuai."
            return balas_tidak_dikenali(
                pesan, spesies, info, "verifikator-gemini", mulai,
                [pendapat.get("kesan") or pesan],
            )

    durasi = round((time.perf_counter() - mulai) * 1000, 1)

    return jsonify(
        spesies=spesies,
        penyakit=penyakit,
        confidence=confidence,
        margin=margin,
        fitur_visual=fitur_visual,
        kualitas_foto=info,
        peringkat=peringkat,
        peringatan=confidence < AMBANG_PERINGATAN,
        model=nama_model,
        pendapat_kedua=pendapat,
        durasi_ms=durasi,
    )

@app.errorhandler(RequestEntityTooLarge)
def terlalu_besar(_):
    return jsonify(error="Ukuran gambar melebihi 5 MB."), 413

@app.errorhandler(404)
def tidak_ditemukan(_):
    return jsonify(error="Endpoint tidak ditemukan."), 404

@app.errorhandler(405)
def metode_salah(_):
    return jsonify(error="Metode HTTP tidak diizinkan."), 405

siapkan_model()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    if MODEL:
        print(f"[ai-service] model NYATA aktif: {', '.join(sorted(MODEL))}")
        for sp, m in sorted(MODEL.items()):
            akurasi = METADATA.get(sp, {}).get("akurasi_uji")
            tambahan = f", akurasi uji {akurasi * 100:.1f}%" if akurasi else ""
            print(f"[ai-service]   {sp:8} -> {', '.join(m.kelas)}{tambahan}")
    else:
        print("[ai-service] berkas model belum ada -> mode DUMMY")
    if KUNCI_GEMINI:
        print(f"[ai-service] pendapat kedua Gemini aktif ({MODEL_GEMINI})")
    else:
        print("[ai-service] pendapat kedua Gemini tidak aktif (kunci belum diset)")
    print(f"[ai-service] berjalan di http://localhost:{port}")
    app.run(host="127.0.0.1", port=port, debug=False)
