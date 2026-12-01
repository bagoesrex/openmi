import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2, QrCode, RefreshCw, X } from "lucide-react";
import { api } from "../lib/api";
import type { PublicAccount, QrStatusResponse, TimingMode } from "../lib/types";

interface AccountModalProps {
  token: string;
  editingAccount: PublicAccount | null;
  onClose: () => void;
  onSaved: () => void;
}

export function AccountModal({
  token,
  editingAccount,
  onClose,
  onSaved,
}: AccountModalProps) {
  const [tab, setTab] = useState<"qr" | "manual">(editingAccount ? "manual" : "qr");
  const [label, setLabel] = useState(editingAccount?.label ?? "");
  const [cUserId, setCUserId] = useState(editingAccount?.cUserId ?? "");
  const [serviceToken, setServiceToken] = useState("");
  const [proxyUrl, setProxyUrl] = useState(editingAccount?.proxyUrl ?? "");
  const [timingMode, setTimingMode] = useState<TimingMode>(
    editingAccount?.timingMode ?? "adaptive"
  );
  const [customInput, setCustomInput] = useState(
    editingAccount?.customTimings?.join(", ") ?? "59.93, 59.98, 60.01, 60.05, 60.11"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // QR session state
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatusResponse["status"] | "IDLE">("IDLE");
  const [qrError, setQrError] = useState<string | null>(null);
  const activeSessionRef = useRef<string | null>(null);

  const cancelActiveQr = () => {
    if (activeSessionRef.current) {
      const sid = activeSessionRef.current;
      activeSessionRef.current = null;
      void api.cancelQrSession(token, sid).catch(() => null);
    }
  };

  useEffect(() => {
    return () => {
      cancelActiveQr();
    };
  }, []);

  const startQrSession = async () => {
    cancelActiveQr();
    setQrError(null);
    setQrStatus("WAITING");
    setQrUrl(null);
    try {
      const session = await api.createQrSession(token);
      activeSessionRef.current = session.sessionId;
      setQrUrl(session.qrUrl);
    } catch (err) {
      setQrStatus("ERROR");
      setQrError(err instanceof Error ? err.message : "Failed to load Xiaomi QR");
    }
  };

  useEffect(() => {
    if (tab !== "qr") return;
    if (qrStatus === "IDLE") {
      void startQrSession();
    }
  }, [tab]);

  useEffect(() => {
    if (tab !== "qr" || !activeSessionRef.current) return;
    if (qrStatus !== "WAITING" && qrStatus !== "SCANNED") return;

    const timer = setInterval(async () => {
      const sid = activeSessionRef.current;
      if (!sid) return;
      try {
        const res = await api.getQrStatus(token, sid);
        setQrStatus(res.status);
        if (res.status === "SUCCESS" && res.serviceToken) {
          activeSessionRef.current = null;
          setServiceToken(res.serviceToken);
          if (res.cUserId) setCUserId(res.cUserId);
          if (!label.trim()) {
            setLabel(res.cUserId ? `Xiaomi ${res.cUserId.slice(-4)}` : "Xiaomi Account");
          }
          setTab("manual");
        } else if (res.status === "ERROR" || res.status === "EXPIRED") {
          activeSessionRef.current = null;
          setQrError(res.error ?? `QR session ${res.status.toLowerCase()}`);
        }
      } catch {
        // transient poll glitch
      }
    }, 1500);

    return () => clearInterval(timer);
  }, [tab, qrStatus, token, label]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!label.trim()) {
      setError("Account label is required");
      return;
    }
    if (!editingAccount && !serviceToken.trim()) {
      setError("serviceToken is required for new accounts");
      return;
    }

    let customTimings: number[] | null = null;
    if (timingMode === "custom") {
      const parsed = customInput
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
      if (parsed.length === 0) {
        setError("Enter comma-separated seconds between 55.0 and 61.0");
        return;
      }
      customTimings = parsed;
    }

    setSaving(true);
    try {
      if (editingAccount) {
        await api.updateAccount(token, editingAccount.id, {
          label: label.trim(),
          cUserId: cUserId.trim() || null,
          serviceToken: serviceToken.trim() || undefined,
          proxyUrl: proxyUrl.trim() || null,
          timingMode,
          customTimings,
        });
      } else {
        await api.createAccount(token, {
          label: label.trim(),
          cUserId: cUserId.trim() || null,
          serviceToken: serviceToken.trim(),
          proxyUrl: proxyUrl.trim() || null,
          timingMode,
          customTimings,
        });
      }
      cancelActiveQr();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save account");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            {editingAccount ? `Edit / Refresh: ${editingAccount.label}` : "Add Xiaomi Account"}
          </h2>
          <button
            type="button"
            onClick={() => {
              cancelActiveQr();
              onClose();
            }}
            className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 flex gap-2 border-b border-slate-200 bg-slate-50">
          <button
            type="button"
            onClick={() => setTab("qr")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px cursor-pointer ${
              tab === "qr"
                ? "border-orange-600 text-orange-600"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            QR Login (SSO)
          </button>
          <button
            type="button"
            onClick={() => setTab("manual")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px cursor-pointer ${
              tab === "manual"
                ? "border-orange-600 text-orange-600"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            Manual Token & Settings
          </button>
        </div>

        {tab === "qr" ? (
          <div className="p-6 flex flex-col items-center text-center gap-4">
            <p className="text-xs text-slate-600 max-w-sm">
              Scan with Xiaomi Settings &rarr; Xiaomi Account QR Scanner, then tap{" "}
              <strong>Authorize</strong>. Extracted credentials populate the form automatically.
            </p>

            <div className="w-48 h-48 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden">
              {qrUrl ? (
                <img src={qrUrl} alt="Xiaomi SSO QR" className="w-full h-full object-contain p-2" />
              ) : (
                <Loader2 className="w-6 h-6 text-slate-400 animate-spin" />
              )}
            </div>

            <div className="text-xs font-medium">
              {qrStatus === "WAITING" && (
                <span className="text-slate-600">Waiting for QR scan...</span>
              )}
              {qrStatus === "SCANNED" && (
                <span className="text-orange-600">Scanned! Confirm authorization on phone...</span>
              )}
              {qrStatus === "SUCCESS" && (
                <span className="text-emerald-600">Token captured! Review settings and save.</span>
              )}
              {(qrStatus === "ERROR" || qrStatus === "EXPIRED") && (
                <span className="text-red-600">{qrError}</span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void startQrSession()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh QR Code
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Account Label *
                </label>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Main Global"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  cUserId (optional)
                </label>
                <input
                  type="text"
                  value={cUserId}
                  onChange={(e) => setCUserId(e.target.value)}
                  placeholder="Auto from QR or blank"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-orange-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                new_bbs_serviceToken {editingAccount ? "(leave blank to keep existing)" : "*"}
              </label>
              <textarea
                rows={3}
                value={serviceToken}
                onChange={(e) => setServiceToken(e.target.value)}
                placeholder={
                  editingAccount
                    ? `Current: ${editingAccount.serviceTokenMasked}`
                    : "Paste raw or URL-encoded new_bbs_serviceToken"
                }
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-orange-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Timing Profile
                </label>
                <select
                  value={timingMode}
                  onChange={(e) => setTimingMode(e.target.value as TimingMode)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-orange-500"
                >
                  <option value="adaptive">Adaptive (VPS Recommended)</option>
                  <option value="legacy_asia">Legacy Asia (58.8–59.9s)</option>
                  <option value="custom">Custom Offsets</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  HTTP/HTTPS Proxy (optional)
                </label>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="http://user:pass@host:port"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-orange-500"
                />
              </div>
            </div>

            {timingMode === "custom" && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Custom Second Offsets (55.0–61.0, max 10, comma-separated)
                </label>
                <input
                  type="text"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-orange-500"
                />
              </div>
            )}

            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  cancelActiveQr();
                  onClose();
                }}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50 cursor-pointer"
              >
                {saving ? "Saving..." : editingAccount ? "Save Changes" : "Create Account"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
