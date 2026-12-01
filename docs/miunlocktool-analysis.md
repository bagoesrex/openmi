# Analisis Referensi `miunlocktool` untuk OpenMi v2

Dokumen ini merangkum pola protokol dari referensi **`docs/miunlocktool/`** (*Xiaomi Unlock Tool* oleh AsInsideOut) yang diadopsi ke **OpenMi v2**, serta batasannya.

---

## 1. Struktur Referensi `docs/miunlocktool/`

- `sourcecode/pc/res/api_handler.py`: Client HTTP/1.1 keep-alive ke `sgp-api.buy.mi.com/bbs/api/global`, header `okhttp/4.12.0`, `versionCode=500411`, `versionName=5.4.11`, rotasi `deviceId` 40-hex SHA-1, dan payload `{"is_retry":true}`.
- `sourcecode/pc/res/xiaomi_auth.py`: Alur QR SSO `account.xiaomi.com/longPolling/loginUrl` (`sid=18n_bbs_global`), `clientSign` SHA-1/Base64, dan ekstraksi `new_bbs_serviceToken`.
- `sourcecode/android/.../XiaomiApiService.kt` & `ApplyScheduler.kt`: Parser defensif (BOM, JSON ganda, fallback regex), `resolveStatus()` via `user/bl-switch/state`, konfirmasi `100003`, serta aturan agar `apply_result=3` tidak menghentikan sisa tembakan dalam satu wave.
- `sourcecode/android/.../SntpClient`: SNTP UDP port 123.

---

## 2. Perbedaan Kunci OpenMi v2 vs `miunlocktool`

| Aspek | `miunlocktool` | OpenMi v2 |
|---|---|---|
| **Target Lingkungan** | Desktop PC / Android pengguna (RTT tinggi ~150–400ms) | **VPS daemon 24/7 + Dashboard Vercel** |
| **Offset Timing** | Preset statis `58.7..59.8` | **`adaptive`** terpusat di `60.000 - oneWayMs` + opsi `legacy_asia` & `custom` |
| **Hot Path & I/O** | Logging langsung ke UI/logcat | **Zero-I/O Hot Path**; flush transaksi SQLite + SSE setelah wave selesai |
| **Multi-Akun & Observabilitas** | Fokus 1 akun per sesi | **Multi-akun paralel**, `execution_runs` per-shot telemetry, dan ekspor **Debug Report** Markdown |
| **Scope Non-API** | Mencakup HyperOS 1 ADB bypass & USB-OTG Fastboot (`ahaUnlock`) | **Di luar scope v2** (fokus 100% pada otomasi klaim kuota global API) |
