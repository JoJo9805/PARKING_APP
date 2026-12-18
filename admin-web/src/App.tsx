import React, { useState } from "react";
import {
  LayoutDashboard,
  Camera,
  Car,
  CalendarCheck,
  Settings,
  Cpu,
  LogOut,
  Wifi,
  WifiOff,
  CheckCircle2,
  AlertTriangle,
  X,
  Radio,
  ExternalLink,
} from "lucide-react";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { AdminGuard } from "./auth/AdminGuard";
import {
  useLot,
  useSlots,
  useGateEvents,
  useSessions,
  useReservations,
  useDevices,
  useDeviceCommands,
  useTransactions,
} from "./hooks/useParkingData";
import { RealtimeMonitorTab } from "./pages/RealtimeMonitorTab";
import { GateEventsTab } from "./pages/GateEventsTab";
import { SessionsTab } from "./pages/SessionsTab";
import { ReservationsTab } from "./pages/ReservationsTab";
import { PricingConfigTab } from "./pages/PricingConfigTab";
import { DevicesTab } from "./pages/DevicesTab";
import { SimulatorPage } from "./pages/SimulatorPage";
import { ManualGateModal } from "./components/ManualGateModal";

type Tab =
  | "realtime"
  | "simulator"
  | "gate-events"
  | "sessions"
  | "reservations"
  | "pricing"
  | "devices";

function DashboardContent() {
  const { user, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<Tab>("realtime");

  // Thông báo Toast
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const [locallyHandledIds, setLocallyHandledIds] = useState<string[]>([]);

  const showSuccess = (msg: string) => setToast({ message: msg, type: "success" });
  const showError = (msg: string) => setToast({ message: msg, type: "error" });

  // Hooks dữ liệu realtime
  const { lot, loading: loadingLot, updateConfig, refetch: refetchLot } = useLot("lot_live_01");
  const { slots, loading: loadingSlots, refetch: refetchSlots } = useSlots("lot_live_01");
  const { events, loading: loadingEvents, refetch: refetchEvents } = useGateEvents("lot_live_01", 50);
  const { sessions, loading: loadingSessions, refetch: refetchSessions } = useSessions(50);
  const { reservations, loading: loadingReservations, refetch: refetchReservations } = useReservations(50);
  const { devices, loading: loadingDevices, refetch: refetchDevices } = useDevices();
  const { commands, loading: loadingCommands, refetch: refetchCommands } = useDeviceCommands(20);
  const { transactions, loading: loadingTransactions } = useTransactions(100);

  const refreshAllData = () =>
    Promise.allSettled([
      refetchLot(),
      refetchSlots(),
      refetchEvents(),
      refetchSessions(),
      refetchReservations(),
      refetchDevices(),
      refetchCommands(),
    ]);

  const isGateOnline = lot?.deviceOnline ?? false;
  const activeSessions = sessions.filter((s) => s.status === "active");
  const pendingManualEvents = events.filter(
    (ev) =>
      !locallyHandledIds.includes(ev.id) &&
      (ev.status === "pending_manual" ||
        (ev.status === "pending" && !ev.plateNormalized && ev.decision !== "denied"))
  );
  const currentPendingEvent = pendingManualEvents[0] || null;

  return (
    <div className="flex h-screen bg-slate-50 font-sans antialiased text-slate-900">
      {/* Sidebar Navigation */}
      <aside className="w-64 bg-slate-900 text-white flex flex-col flex-shrink-0 select-none">
        <div className="p-6 border-b border-slate-800">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-emerald-500 rounded-xl shadow-lg shadow-emerald-500/20">
              <Car className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="font-bold text-lg leading-tight tracking-tight">IoT Parking</h1>
              <p className="text-xs text-slate-400 font-medium">Bảng Điều Khiển Admin</p>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
          {[
            { id: "realtime", label: "1. Giám sát Realtime", icon: LayoutDashboard },
            { id: "simulator", label: "2. Web Giả lập Bãi đỗ", icon: Radio },
            { id: "gate-events", label: "3. Sự kiện & Biển số", icon: Camera },
            { id: "sessions", label: "4. Quản lý Phiên đỗ", icon: Car },
            { id: "reservations", label: "5. Đặt chỗ & Giữ chỗ", icon: CalendarCheck },
            { id: "pricing", label: "6. Cấu hình Bãi & Giá", icon: Settings },
            { id: "devices", label: "7. Điều khiển Cổng & Barie", icon: Cpu },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id as Tab)}
                className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl text-xs font-semibold transition ${
                  active
                    ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Trạng thái trạm giả lập & mở tab riêng */}
        <div className="p-4 border-t border-slate-800 space-y-3 text-xs text-slate-400">
          <button
            type="button"
            onClick={() => window.open(`${window.location.pathname}?sim=1`, "_blank")}
            className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-bold transition"
          >
            <span className="flex items-center space-x-2">
              <Radio className="w-4 h-4" />
              <span>Mở Giả lập ở tab mới</span>
            </span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span>Bãi Live:</span>
              <span className="text-emerald-400 font-mono font-bold">lot_live_01</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Trạm Giả lập:</span>
              <span className={`flex items-center font-medium ${isGateOnline ? "text-emerald-400" : "text-rose-400"}`}>
                <span className={`w-2 h-2 rounded-full inline-block mr-1.5 ${isGateOnline ? "bg-emerald-500" : "bg-rose-500"}`}></span>
                {lot?.deviceId || "WEB_SIM_01"}
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="h-16 bg-white border-b border-slate-200/80 px-8 flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-lg font-bold text-slate-800">
              {activeTab === "realtime" && "Phân hệ 1: Giám Sát Trực Quan Thời Gian Thực"}
              {activeTab === "simulator" && "Phân hệ 2: Web Giả Lập Bãi Đỗ (2D & Cổng Vào/Ra)"}
              {activeTab === "gate-events" && "Phân hệ 3: Sự Kiện Cổng & Đối Soát Biển Số"}
              {activeTab === "sessions" && "Phân hệ 4: Quản Lý Phiên Đỗ Xe"}
              {activeTab === "reservations" && "Phân hệ 5: Quản Lý Đặt Chỗ & Giữ Chỗ"}
              {activeTab === "pricing" && "Phân hệ 6: Cấu Hình Bãi Đỗ & Bảng Giá Block"}
              {activeTab === "devices" && "Phân hệ 7: Điều Khiển Cổng & Trạm Giả Lập"}
            </h2>
          </div>

          <div className="flex items-center space-x-4">
            {/* Trạng thái trạm giả lập */}
            <div
              className={`flex items-center space-x-1.5 text-xs font-bold px-3 py-1.5 rounded-full border ${
                isGateOnline
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-rose-50 text-rose-700 border-rose-200"
              }`}
            >
              {isGateOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span>{isGateOnline ? "Trạm Giả lập Sẵn Sàng" : "Trạm Giả lập Chưa Mở"}</span>
            </div>

            {/* Tài khoản Admin & Đăng xuất */}
            <div className="flex items-center space-x-3 pl-3 border-l border-slate-200">
              <div className="text-right">
                <p className="text-xs font-bold text-slate-800 leading-tight">
                  {user?.displayName || "Admin"}
                </p>
                <p className="text-[11px] text-slate-400 font-mono">{user?.email}</p>
              </div>

              <button
                type="button"
                onClick={() => signOut()}
                className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                title="Đăng xuất"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Toast thông báo */}
        {toast && (
          <div
            className={`px-8 py-2.5 text-xs font-semibold flex items-center justify-between border-b transition ${
              toast.type === "success"
                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                : "bg-rose-50 text-rose-800 border-rose-200"
            }`}
          >
            <div className="flex items-center space-x-2">
              {toast.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-600" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              onClick={() => setToast(null)}
              className="text-slate-500 hover:text-slate-800 font-bold p-1"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Tab Body */}
        <div className="flex-1 p-8 overflow-y-auto">
          {activeTab === "realtime" && (
            <RealtimeMonitorTab
              lot={lot}
              slots={slots}
              transactions={transactions}
              isLoading={loadingSlots || loadingLot}
              onSuccess={showSuccess}
              onError={showError}
              onAfterReset={refreshAllData}
            />
          )}

          {activeTab === "simulator" && <SimulatorPage embedded />}

          {activeTab === "gate-events" && (
            <GateEventsTab
              events={events}
              sessions={sessions}
              isLoading={loadingEvents}
              onSuccess={showSuccess}
              onError={showError}
            />
          )}

          {activeTab === "sessions" && (
            <SessionsTab
              sessions={sessions}
              isLoading={loadingSessions}
              onSuccess={showSuccess}
              onError={showError}
            />
          )}

          {activeTab === "reservations" && (
            <ReservationsTab
              reservations={reservations}
              lot={lot}
              slots={slots}
              isLoading={loadingReservations}
              onSuccess={showSuccess}
              onError={showError}
            />
          )}

          {activeTab === "pricing" && (
            <PricingConfigTab
              lot={lot}
              isLoading={loadingLot}
              onUpdate={updateConfig}
              onSuccess={showSuccess}
              onError={showError}
            />
          )}

          {activeTab === "devices" && (
            <DevicesTab
              lot={lot}
              devices={devices}
              commands={commands}
              isLoading={loadingCommands}
              onSuccess={showSuccess}
              onError={showError}
              onOpenSimulator={() => setActiveTab("simulator")}
            />
          )}
        </div>
      </main>

      {/* Popup toàn cục tự động hiện khi xe vào/ra không quét được biển số */}
      <ManualGateModal
        event={currentPendingEvent}
        activeSessions={activeSessions}
        pendingCount={pendingManualEvents.length}
        onClose={() => {
          if (currentPendingEvent) {
            setLocallyHandledIds((prev) =>
              prev.includes(currentPendingEvent.id) ? prev : [...prev, currentPendingEvent.id]
            );
          }
        }}
        onSuccess={showSuccess}
        onError={showError}
      />
    </div>
  );
}

export default function App() {
  const isSimulatorWindow =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("sim") === "1";

  return (
    <AuthProvider>
      <AdminGuard>
        {isSimulatorWindow ? <SimulatorPage /> : <DashboardContent />}
      </AdminGuard>
    </AuthProvider>
  );
}
