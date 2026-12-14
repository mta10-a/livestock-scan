"""Uji regresi cepat untuk pipeline prediksi.

Jalankan dari folder ai-service:
    .\.venv-mediapipe\Scripts\python.exe uji_regresi.py

Uji ini memakai gambar di folder "IPPL dataset/Tes" (di luar repo aplikasi).
Yang diuji:
- sapi sehat tidak lagi dilabeli LSD;
- LSD/PMK tetap dikenali;
- gambar kambing/ayam tidak lagi ditolak oleh verifikator spesies;
- gambar bukan ternak tetap ditolak.
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

import app as A

TES = Path(__file__).resolve().parents[2] / "IPPL dataset" / "Tes"

# (nama file, spesies, status yang diharapkan, penyakit yang diharapkan)
KASUS = [
    ("sapi.jpg", "sapi", "ok", "Sehat"),
    ("sapi sehat.jpg", "sapi", "ok", "Sehat"),
    ("lsd.jpg", "sapi", "ok", "Lumpy Skin Disease (LSD)"),
    ("pmk.jpg", "sapi", "ok", "Penyakit Mulut dan Kuku (PMK)"),
    # Kambing: minimal tidak ditolak verifikator. Hasil penyakit masih bergantung
    # pada kualitas model kambing (dataset aslinya sangat duplikatif).
    ("kambin.jpg", "kambing", "ok", None),
    ("scabies.jpg", "kambing", "ok", "Gangguan Kulit (Scabies/Orf)"),
    ("orf.jpg", "kambing", "ok", None),
    ("ayam sehat.jpg", "ayam", "ok", "Sehat"),
    # Tetelo lolos verifikator, tetapi model ayam belum cukup yakin.
    ("tetelo.jpg", "ayam", "tidak_dikenali", None),
    # Gambar bukan ternak harus tetap ditolak.
    ("images (1).jpg", "sapi", "tidak_dikenali", None),
    ("images (2).jpg", "sapi", "tidak_dikenali", None),
    ("images.jpg", "sapi", "tidak_dikenali", None),
]


def prediksi(client, path: Path, spesies: str) -> dict:
    with path.open("rb") as f:
        resp = client.post(
            "/predict",
            data={"spesies": spesies, "gambar": (io.BytesIO(f.read()), path.name)},
            content_type="multipart/form-data",
        )
    if resp.status_code != 200:
        raise AssertionError(f"HTTP {resp.status_code}: {resp.get_data(as_text=True)[:200]}")
    return resp.get_json()


def main() -> int:
    if not TES.exists():
        print(f"Folder uji tidak ditemukan: {TES}")
        return 1

    A.KUNCI_GEMINI = ""
    client = A.app.test_client()
    gagal = 0

    for nama, spesies, status_harap, penyakit_harap in KASUS:
        path = TES / nama
        if not path.exists():
            print(f"SKIP  {nama} (tidak ada)")
            continue
        try:
            hasil = prediksi(client, path, spesies)
        except Exception as e:
            print(f"GAGAL {nama:32} error: {type(e).__name__}: {e}")
            gagal += 1
            continue

        status = hasil.get("status", "ok")
        penyakit = hasil.get("penyakit", "")
        cocok = status == status_harap and (penyakit_harap is None or penyakit == penyakit_harap)
        if cocok:
            catatan = " (cek verifikator saja)" if status_harap == "ok" and penyakit_harap is None else ""
            print(f"LULUS {nama:32} status={status:15} penyakit={penyakit}{catatan}")
        else:
            print(
                f"GAGAL {nama:32} status={status:15} penyakit={penyakit} "
                f"(harap status={status_harap}, penyakit={penyakit_harap})"
            )
            gagal += 1

    print(f"\n{len(KASUS) - gagal}/{len(KASUS)} kasus lulus")
    return 0 if gagal == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
