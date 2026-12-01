# OpenMi v2 — Xiaomi Global & Internal API Reference

Spesifikasi teknis protokol Xiaomi Community **Global-only** dan REST/SSE API internal backend OpenMi v2.

---

## 1. Xiaomi Global API (`sgp-api.buy.mi.com`)

- **Base URL**: `https://sgp-api.buy.mi.com/bbs/api/global`
- **Headers**:
  ```http
  User-Agent: okhttp/4.12.0
  Accept-Encoding: gzip, deflate, br
  Content-Type: application/json; charset=utf-8
  Connection: keep-alive
  Cookie: new_bbs_serviceToken=<normalizedToken>;versionCode=500411;versionName=5.4.11;deviceId=<40-hex-SHA1>;
  ```
- **Normalisasi Token**: `serviceToken` di-trim lalu karakter `+`, `/`, `=` di-URL-encode (`encodeURIComponent`) tanpa double-encode jika sudah mengandung `%`.
- **Rotasi `deviceId`**: Setiap shot burst membangkitkan 40-karakter hex uppercase SHA-1 acak.

### Endpoint Xiaomi
1. `GET /bl-switch/value` — Cek switch global & digunakan untuk TLS pre-warm + HTTP RTT probing.
2. `GET /user/bl-switch/state` — Cek kelayakan akun & `resolveStatus()` pasca-burst:
   - `code === 100004 || code === 10004` -> `EXPIRED`
   - `is_pass === 1` -> `APPROVED` (dengan `deadline_format`)
   - `is_pass === 4 && button_state === 1` -> `READY`
   - `is_pass === 4 && button_state === 2` -> `BLOCKED`
   - `is_pass === 4 && button_state === 3` -> `TOO_NEW` (<30 hari)
3. `POST /apply/bl-auth` — Body pre-baked `{"is_retry":true}` untuk burst wave (`{"is_retry":false}` untuk single-shot manual awal).

### Evaluasi Kode `apply_result` & Response Ambigu
| Kondisi / Kode | Status / Arti | Aksi State Machine |
|---|---|---|
| `code === 0 && apply_result === 1` | `SUCCESS` | Abort sisa wave, panggil `checkUserState` untuk konfirmasi deadline. |
| `code === 100003` | `PROVISIONAL_100003` | Verifikasi via `resolveStatus()`; abort hanya jika terkonfirmasi `APPROVED`. |
| Body kosong / unparseable (HTTP 200) | `AMBIGUOUS` | Tidak crash JSON; verifikasi via `resolveStatus()`. |
| `code === 100004 \| 10004` | `EXPIRED` | Tandai `sessionValid = 0`, abort sisa wave. |
| `apply_result === 2 \| 4` atau `code === 100001` | `BLOCKED` | Abort sisa wave untuk akun ini. |
| `apply_result === 3` | `QUOTA_EXHAUSTED` | **Jangan abort sisa wave!** Tembakan berikutnya di jendela burst masih bisa masuk saat `00:00:00.000 GMT+8`. |
| `apply_result === 5 \| 7` | `TRANSIENT` | Lanjutkan sisa wave (atau 1x retry di mode single-shot). |
| `apply_result === 6` | `RATE_LIMITED` | Abort sisa wave untuk mencegah eskalasi limit IP. |

---

## 2. OpenMi v2 Internal API (ElysiaJS)

Semua endpoint `/api/*` kecuali `GET /api/health` dan `POST /api/auth/login` wajib menyertakan header `Authorization: Bearer <JWT>`.

### Health & Auth
- `GET /api/health` — Status layanan publik (`{ status: "ok", version: 2 }`).
- `POST /api/auth/login` — Body `{ password }`, mengembalikan `{ token }`.
- `GET /api/auth/verify` — Verifikasi token JWT aktif.

### System Telemetry
- `GET /api/system/status` — Mengembalikan `calibratedNowMs`, `ntpOffsetMs`, `ntpSource`, `warmRttMedianMs`, `oneWayMs`, `nextTargetMs`, `armedAccountsCount`.
- `POST /api/system/probe` — Menjalankan sinkronisasi SNTP/HTTP + RTT probe langsung ke `sgp-api.buy.mi.com`.

### Accounts & Execution Triggers
- `GET /api/accounts`, `POST /api/accounts`, `PUT /api/accounts/:id`, `DELETE /api/accounts/:id`
  - `proxyUrl` hanya menerima skema `http://` atau `https://` (menolak `socks5://`).
  - `timingMode`: `adaptive` (default) | `legacy_asia` | `custom` (array angka `[55..61]`, maks 10).
- `POST /api/accounts/:id/test` — Memanggil `checkUserState` dan memperbarui `accountStatus`, `deadlineFormat`, `sessionValid`.
- `POST /api/accounts/:id/test-burst` — Dry-run aman terhadap `GET /user/bl-switch/state` (interval relatif di-anchor ke `now + 500ms`) dan menyimpan laporan `DRY_RUN` ke `execution_runs`.
- `POST /api/accounts/:id/apply-now` — Eksekusi manual (`{ mode?: "single" | "burst" }`, default `"single"` dengan `is_retry: false` + 1x retry pada `5|7`), menyimpan `MANUAL_APPLY` ke `execution_runs`.

### Headless QR SSO
- `POST /api/accounts/qr/session` — Membuka sesi QR SSO (`sid=18n_bbs_global`).
- `GET /api/accounts/qr/session/:sessionId/status` — Polling status (`WAITING`, `SCANNED`, `SUCCESS`, `EXPIRED`, `ERROR`).
- `DELETE /api/accounts/qr/session/:sessionId` — Membatalkan sesi QR aktif.

### Logs & Real-Condition Run Diagnostics
- `GET /api/logs`, `DELETE /api/logs`
- `GET /api/logs/stream` — SSE stream (`Authorization: Bearer <JWT>`, header `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, keepalive `: ping\n\n` tiap 15 detik).
- `GET /api/runs`, `DELETE /api/runs`
- `GET /api/runs/:id/report` — Mengembalikan `{ run, markdown }` berisi laporan run ter-redact (tanpa token penuh) siap salin untuk analisis debugging.
