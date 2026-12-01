# OpenMi v2 — Arsitektur & Rencana Automasi VPS

Dokumen ini menjelaskan desain mesin penjadwalan presisi dan diagnostik kondisi nyata OpenMi v2 untuk eksekusi kuota bootloader unlock Global pada pukul **00:00:00.000 GMT+8** (**23:00:00.000 WIB** / **16:00:00.000 UTC**).

---

## 1. Perbaikan Kunci dari v1 (`legacy/`)

1. **Loop anti-drift**: Tidur dalam potongan `<= 30 detik` berbasis jam terkalibrasi (bukan `setTimeout` 24 jam).
2. **Kalibrasi SNTP + HTTP multi-sampel**: SNTP UDP (`time.google.com`, `time.cloudflare.com`, `pool.ntp.org`) mengambil median offset dari balasan RTT terendah, dengan fallback 5-sampel `cloudflare.com/cdn-cgi/trace`.
3. **Adaptasi RTT VPS (`sgp-api.buy.mi.com`)**: Mengukur `warmRttMedianMs` & `oneWayMs` agar shot pada VPS berlatensi rendah (5–30ms) tidak mendarat terlalu dini sebelum `00:00:00.000 GMT+8`.
4. **Pre-check `T-30s` non-destruktif**: Akun tetap di-arm jika terjadi error jaringan/parse saat pre-check; hanya akun yang terkonfirmasi `EXPIRED`, `APPROVED`, `BLOCKED`, atau `TOO_NEW` yang di-exclude.
5. **Zero-I/O Hot Path**: Tidak ada penulisan SQLite atau SSE selama jendela tembak; seluruh telemetri disimpan di array memori dan di-flush dalam satu transaksi setelah wave selesai.

---

## 2. Alur Staging Malam Hari

| Waktu | Tahap | Detail Teknis |
|---|---|---|
| **Loop <=30s** | **Countdown** | Memeriksa `getCalibratedNow()` sampai `T-65s`. |
| **`T-60s`** | **Time Sync** | Memaksa kalibrasi ulang `ntp.sync()`. |
| **`T-45s`** | **Latency Probe** | Mengukur `GET /bl-switch/value` beruntun untuk menghitung `warmRttMedianMs` dan `oneWayMs`. |
| **`T-30s`** | **Parallel Pre-Check** | `GET /user/bl-switch/state` (timeout 3s). Error jaringan tidak menggugurkan akun; `TOO_NEW`/`BLOCKED`/`APPROVED`/`EXPIRED` di-skip. |
| **`T-15s`** | **TLS Pre-Warm** | `GET /bl-switch/value` paralel per proxy/direct untuk menghangatkan socket keep-alive. |
| **`T-5s`** | **Burst Arm & Fire** | Menjadwalkan tembakan paralel; `<=8ms` terakhir memakai precision spin-check agar jitter ~0–1ms. |
| **Post-Burst** | **Resolve & Flush** | Menjalankan `resolveStatus()` bila `100003` atau response ambigu, menulis `execution_runs` + `execution_logs` (1 transaksi SQLite), dan broadcast SSE. |

---

## 3. Profil Timing Burst

Semua offset dihitung dalam detik relatif terhadap menit `59` sebelum `T_midnight` (`60.000s = 00:00:00.000 GMT+8`):
- **`adaptive` (Default VPS)**: `anchorSec = 60.000 - (oneWayMs / 1000)` dengan spread 5 tembakan `[-0.060, -0.015, +0.015, +0.055, +0.120]`.
- **`legacy_asia`**: `[58.800, 59.100, 59.300, 59.500, 59.700, 59.900]`.
- **`custom`**: Array angka terurut di `[55.000, 61.000]` (maks 10 shot).

---

## 4. Diagnostik Kondisi Nyata (`execution_runs`)

Setiap run (`SCHEDULED`, `DRY_RUN`, `MANUAL_APPLY`) mencatat metadata kalibrasi, setiap shot (`scheduledAtMs`, `firedAtMs`, `jitterMs`, `durationMs`, `estServerArrivalMs`, `httpStatus`, `apiCode`, `applyResult`, `rawBodySnippet`), `finalVerdict`, dan `diagnosisHint`. Endpoint `GET /api/runs/:id/report` menghasilkan laporan Markdown ter-redact untuk analisis cepat.
