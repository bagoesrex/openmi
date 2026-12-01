import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { AccountCard } from "./components/AccountCard";
import { AccountModal } from "./components/AccountModal";
import { ConsoleTabs } from "./components/ConsoleTabs";
import { LoginScreen } from "./components/LoginScreen";
import { TopBar } from "./components/TopBar";
import { useAuth } from "./hooks/useAuth";
import { useSSE } from "./hooks/useSSE";
import { api } from "./lib/api";
import type {
  ExecutionLog,
  ExecutionRun,
  PublicAccount,
  SystemTelemetry,
} from "./lib/types";

function upsertRun(prev: ExecutionRun[], run: ExecutionRun): ExecutionRun[] {
  return [run, ...prev.filter((r) => r.id !== run.id)].slice(0, 30);
}

export function App() {
  const { token, checking, login, logout } = useAuth();
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [accounts, setAccounts] = useState<PublicAccount[]>([]);
  const [logs, setLogs] = useState<ExecutionLog[]>([]);
  const [runs, setRuns] = useState<ExecutionRun[]>([]);
  const [probing, setProbing] = useState(false);
  const [busyById, setBusyById] = useState<Record<string, string>>({});
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<PublicAccount | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    if (!token) return;
    try {
      const [sys, accs, lg, rn] = await Promise.all([
        api.getSystemStatus(token),
        api.getAccounts(token),
        api.getLogs(token),
        api.getRuns(token),
      ]);
      setTelemetry(sys);
      setAccounts(accs);
      setLogs(lg);
      setRuns(rn);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to load dashboard data");
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      void refreshAll();
    }
  }, [token, refreshAll]);

  const handleSseLog = useCallback((log: ExecutionLog) => {
    setLogs((prev) => (prev.some((l) => l.id === log.id) ? prev : [log, ...prev].slice(0, 150)));
    if (
      log.action === "RUN_DONE" ||
      log.action === "DRY_RUN_DONE" ||
      log.action === "MANUAL_APPLY" ||
      log.action === "PRE_CHECK_SKIP"
    ) {
      if (token) {
        void api.getRuns(token).then(setRuns).catch(() => null);
        void api.getAccounts(token).then(setAccounts).catch(() => null);
      }
    }
  }, [token]);

  const sseStatus = useSSE(token, handleSseLog, logout);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Verifying session...
      </div>
    );
  }

  if (!token) {
    return <LoginScreen onLogin={login} />;
  }

  const handleProbe = async () => {
    setProbing(true);
    setBannerError(null);
    try {
      const next = await api.probeSystem(token);
      setTelemetry(next);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const withBusy = async (id: string, kind: string, fn: () => Promise<void>) => {
    setBusyById((prev) => ({ ...prev, [id]: kind }));
    setBannerError(null);
    try {
      await fn();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusyById((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar
        telemetry={telemetry}
        sseStatus={sseStatus}
        probing={probing}
        onProbe={() => void handleProbe()}
        onLogout={logout}
      />

      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {bannerError && (
          <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-4 py-2.5 flex items-center justify-between">
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Accounts ({accounts.length})
              </h2>
              <p className="text-xs text-slate-500">
                Armed for nightly 00:00:00 GMT+8 burst:{" "}
                <strong>{telemetry?.armedAccountsCount ?? 0}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add Account
            </button>
          </div>

          {accounts.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-500">
              No Xiaomi accounts configured yet. Click <strong>Add Account</strong> to scan QR SSO
              or paste a manual token.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {accounts.map((acc) => (
                <AccountCard
                  key={acc.id}
                  account={acc}
                  oneWayMs={telemetry?.oneWayMs ?? 5}
                  busyAction={busyById[acc.id] ?? null}
                  onTest={(id) =>
                    void withBusy(id, "test", async () => {
                      const updated = await api.testAccount(token, id);
                      setAccounts((prev) => prev.map((a) => (a.id === id ? updated : a)));
                    })
                  }
                  onDryRun={(id) =>
                    void withBusy(id, "dry-run", async () => {
                      const run = await api.testBurst(token, id);
                      setRuns((prev) => upsertRun(prev, run));
                    })
                  }
                  onApplyNow={(id) =>
                    void withBusy(id, "apply", async () => {
                      const run = await api.applyNow(token, id, "single");
                      setRuns((prev) => upsertRun(prev, run));
                      await refreshAll();
                    })
                  }
                  onToggleAuto={(item) =>
                    void withBusy(item.id, "toggle", async () => {
                      const updated = await api.updateAccount(token, item.id, {
                        autoApplyEnabled: item.autoApplyEnabled === 1 ? 0 : 1,
                      });
                      setAccounts((prev) => prev.map((a) => (a.id === item.id ? updated : a)));
                      const sys = await api.getSystemStatus(token);
                      setTelemetry(sys);
                    })
                  }
                  onEdit={(item) => {
                    setEditingAccount(item);
                    setModalOpen(true);
                  }}
                  onDelete={(id) =>
                    void withBusy(id, "delete", async () => {
                      await api.deleteAccount(token, id);
                      setAccounts((prev) => prev.filter((a) => a.id !== id));
                    })
                  }
                />
              ))}
            </div>
          )}
        </section>

        <ConsoleTabs
          token={token}
          accounts={accounts}
          logs={logs}
          runs={runs}
          onClearLogs={() =>
            void api.clearLogs(token).then(() => setLogs([])).catch(() => null)
          }
          onClearRuns={() =>
            void api.clearRuns(token).then(() => setRuns([])).catch(() => null)
          }
        />
      </main>

      {modalOpen && (
        <AccountModal
          token={token}
          editingAccount={editingAccount}
          onClose={() => setModalOpen(false)}
          onSaved={() => {
            setModalOpen(false);
            void refreshAll();
          }}
        />
      )}
    </div>
  );
}

export default App;
