# OpenMi v2 — Panduan Autentikasi Akun Xiaomi (Global)

OpenMi v2 mendukung dua alur otentikasi resmi untuk endpoint Global (`sgp-api.buy.mi.com/bbs/api/global`): **QR SSO (utama)** dan **Manual Token**. Tidak diperlukan skrip capture browser lokal.

---

## 1. Metode Utama: Headless QR SSO di Dashboard

1. Klik **+ Add Account** (atau **Edit / Refresh QR** pada kartu akun) di dashboard.
2. Pada tab **QR Login**, OpenMi v2 memanggil:
   `GET https://account.xiaomi.com/longPolling/loginUrl?sid=18n_bbs_global&_json=false&callback=https%3A%2F%2Fsgp-api.buy.mi.com%2Fbbs%2Fapi%2Fglobal%2Fuser%2Flogin-back`
3. Pindai QR code menggunakan **Setelan -> Akun Xiaomi -> Pemindai QR** atau kamera/scanner bawaan di HP Xiaomi Anda, lalu ketuk **Setujui / Authorize**.
4. Backend OpenMi v2 mengelola `SimpleCookieJar` terisolasi per sesi, memantau long-polling (`70016` -> `87001` -> `0`), menghitung `clientSign = encodeURIComponent(sha1("nonce=...&ssecurity").base64)`, mengikuti redirect hanya ke domain HTTPS `xiaomi.com` / `mi.com`, dan mengekstrak `new_bbs_serviceToken` + `cUserId`.
5. Setelah status `SUCCESS`, pilih *Timing Mode* (rekomendasi VPS: `adaptive`) lalu simpan atau refresh token akun.

---

## 2. Metode Alternatif: Manual Token

Gunakan tab **Manual Token** jika Anda sudah memiliki cookie dari DevTools atau HTTP sniffer (seperti Reqable):

| Field | Wajib | Keterangan |
|---|---|---|
| `label` | Ya | Nama pengenal akun di dashboard |
| `serviceToken` | Ya | Nilai cookie `new_bbs_serviceToken` (atau `serviceToken` dari `sgp-api.buy.mi.com`) |
| `cUserId` | Tidak | Opsional (`null` jika hanya menempelkan token) |
| `proxyUrl` | Tidak | Proxy HTTP/HTTPS (`http://...` atau `https://...`); `socks5://` ditolak |
| `timingMode` | Ya | `adaptive` (default), `legacy_asia`, atau `custom` |

### Normalisasi Token Otomatis
Backend otomatis melakukan trim whitespace dan URL-encoding untuk karakter `+`, `/`, `=` pada `serviceToken` (tanpa double-encode jika sudah berbentuk `%2B` / `%2F`) serta menyertakan `versionCode=500411;versionName=5.4.11;deviceId=<40-hex-SHA1>;` di header `Cookie`.

---

## 3. Verifikasi & Status Akun

Klik **Test Status** pada kartu akun (`POST /api/accounts/:id/test`). Hasil dipetakan secara konsisten:
- **`READY`**: `is_pass=4, button_state=1` — Siap ikut burst pada `00:00:00.000 GMT+8`.
- **`APPROVED`**: `is_pass=1` — Sudah memiliki izin unlock (tenggat `deadlineFormat`).
- **`BLOCKED`**: `is_pass=4, button_state=2` — Sedang cooldown hingga `deadlineFormat`.
- **`TOO_NEW`**: `is_pass=4, button_state=3` — Usia akun <30 hari (otomatis di-skip saat pre-check `T-30s`).
- **`EXPIRED`**: `code=100004` / `10004` — Sesi habis (`sessionValid = 0`), perlu refresh via QR atau token baru.
