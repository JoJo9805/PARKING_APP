import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Car,
  CheckCircle2,
  Cpu,
  DoorClosed,
  DoorOpen,
  ExternalLink,
  LogIn,
  LogOut as LogOutIcon,
  Monitor,
  Radio,
  RotateCcw,
  Terminal,
  Undo2,
} from "lucide-react";
import {
  useDeviceCommands,
  useGateEvents,
  useLot,
  useReservations,
  useSessions,
  useSlots,
} from "../hooks/useParkingData";
import { toMillis } from "../utils/time";
import { Reservation, Session, Slot } from "../types";
import {
  ackDeviceCommand,
  backoutExitGate,
  normalizePlate,
  resetParkingLotSensors,
  SIM_DEVICE_ID,
  SIM_LOT_ID,
  simulateGateIn,
  simulateGateOut,
  syncVirtualDeviceState,
  toggleSlotSensor,
} from "../services/simulatorService";
import { ConfirmModal } from "../components/CommonModals";

interface Props {
  embedded?: boolean;
}

interface SimulatorLog {
  id: string;
  time: string;
  level: "info" | "success" | "warn" | "error";
  message: string;
}

const SAMPLE_PLATES = ["51F-123.45", "30A-999.88", "29B-456.78"];

const FSM_BADGE_STYLE: Record<string, string> = {
  IDLE: "bg-slate-800 text-slate-300 border-slate-700",
  OPEN_WAIT: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  WAIT_MANUAL: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  BLOCKED: "bg-rose-500/20 text-rose-300 border-rose-500/40",
  DENIED: "bg-rose-500/20 text-rose-300 border-rose-500/40",
};

function formatPad16(text: string): string {
  return (text || "").slice(0, 16).padEnd(16, " ");
}

export function SimulatorPage({ embedded = false }: Props) {
  const { lot, refetch: refetchLot } = useLot(SIM_LOT_ID);
  const { slots, refetch: refetchSlots } = useSlots(SIM_LOT_ID);
  const { sessions, refetch: refetchSessions } = useSessions(50);
  const { reservations, refetch: refetchReservations } = useReservations(50);
  const { events, refetch: refetchEvents } = useGateEvents(SIM_LOT_ID, 15);
  const { commands, refetch: refetchCommands } = useDeviceCommands(100);

  const [barrierInOpen, setBarrierInOpen] = useState(false);
  const [barrierOutOpen, setBarrierOutOpen] = useState(false);
  const [gateInState, setGateInState] = useState("IDLE");
  const [gateOutState, setGateOutState] = useState("IDLE");
  const [lcdLines, setLcdLines] = useState<[string, string]>([
    "SMART PARKING",
    "SAN SANG DON XE",
  ]);

  const [inPlate, setInPlate] = useState("51F-123.45");
  const [outPlate, setOutPlate] = useState("");
  const [inImageUrl, setInImageUrl] = useState("");
  const [outImageUrl, setOutImageUrl] = useState("");
  const [isBusyIn, setIsBusyIn] = useState(false);
  const [isBusyOut, setIsBusyOut] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [logs, setLogs] = useState<SimulatorLog[]>([]);

  const refreshAll = useCallback(
    () =>
      Promise.allSettled([
        refetchLot(),
        refetchSlots(),
        refetchSessions(),
        refetchReservations(),
        refetchEvents(),
        refetchCommands(),
      ]),
    [refetchLot, refetchSlots, refetchSessions, refetchReservations, refetchEvents, refetchCommands]
  );

  const processedCmdIdsRef = useRef<Set<string>>(new Set());
  const barrierTimersRef = useRef<{ in?: ReturnType<typeof setTimeout>; out?: ReturnType<typeof setTimeout> }>({});
  const stateRef = useRef({ barrierInOpen, barrierOutOpen, gateInState, gateOutState });
  stateRef.current = { barrierInOpen, barrierOutOpen, gateInState, gateOutState };

  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === "active"),
    [sessions]
  );

  const activeReservations = useMemo(() => {
    const now = Date.now();
    return reservations.filter((r) => {
      if (r.status !== "active") return false;
      const expMs = toMillis(r.expiresAt);
      return !expMs || expMs > now;
    });
  }, [reservations]);

  const waitingExitSessions = useMemo(
    () => activeSessions.filter((s) => s.waitingAtExitGate === true),
    [activeSessions]
  );

  const appendLog = useCallback(
    (level: SimulatorLog["level"], message: string) => {
      const time = new Date().toLocaleTimeString("vi-VN", { hour12: false });
      const entry: SimulatorLog = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        time,
        level,
        message,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 20));
    },
    []
  );

  const clearGateTimer = useCallback((dir: "in" | "out") => {
    const t = barrierTimersRef.current[dir];
    if (t) {
      clearTimeout(t);
      delete barrierTimersRef.current[dir];
    }
  }, []);

  const closeBarrier = useCallback(
    async (dir: "in" | "out", nextState = "IDLE", reasonLog?: string) => {
      clearGateTimer(dir);
      if (dir === "in") {
        setBarrierInOpen(false);
        setGateInState(nextState);
        await syncVirtualDeviceState({
          online: true,
          barrierInOpen: false,
          gateInState: nextState,
        });
      } else {
        setBarrierOutOpen(false);
        setGateOutState(nextState);
        await syncVirtualDeviceState({
          online: true,
          barrierOutOpen: false,
          gateOutState: nextState,
        });
      }
      if (reasonLog) appendLog("info", reasonLog);
    },
    [appendLog, clearGateTimer]
  );

  const openBarrierTemporarily = useCallback(
    async (dir: "in" | "out", lcd: [string, string], durationMs = 4000) => {
      clearGateTimer(dir);
      setLcdLines(lcd);
      if (dir === "in") {
        setBarrierInOpen(true);
        setGateInState("OPEN_WAIT");
        await syncVirtualDeviceState({
          online: true,
          barrierInOpen: true,
          gateInState: "OPEN_WAIT",
        });
      } else {
        setBarrierOutOpen(true);
        setGateOutState("OPEN_WAIT");
        await syncVirtualDeviceState({
          online: true,
          barrierOutOpen: true,
          gateOutState: "OPEN_WAIT",
        });
      }

      barrierTimersRef.current[dir] = setTimeout(() => {
        closeBarrier(
          dir,
          "IDLE",
          `Tự động hạ barie Cổng ${dir === "in" ? "VÀO" : "RA"} sau khi xe đi qua.`
        ).catch(() => {});
      }, durationMs);
    },
    [clearGateTimer, closeBarrier]
  );

  // Heartbeat giữ trạm giả lập WEB_SIM_01 luôn Online
  useEffect(() => {
    syncVirtualDeviceState({
      online: true,
      barrierInOpen: stateRef.current.barrierInOpen,
      barrierOutOpen: stateRef.current.barrierOutOpen,
      gateInState: stateRef.current.gateInState,
      gateOutState: stateRef.current.gateOutState,
    }).catch(() => {});
    appendLog("success", `Khởi động Virtual ${SIM_DEVICE_ID} Online cho bãi ${SIM_LOT_ID}.`);

    const interval = setInterval(() => {
      syncVirtualDeviceState({
        online: true,
        barrierInOpen: stateRef.current.barrierInOpen,
        barrierOutOpen: stateRef.current.barrierOutOpen,
        gateInState: stateRef.current.gateInState,
        gateOutState: stateRef.current.gateOutState,
      }).catch(() => {});
    }, 15000);

    return () => {
      clearInterval(interval);
      clearGateTimer("in");
      clearGateTimer("out");
    };
  }, [appendLog, clearGateTimer]);

  // Poll device commands for requests from the Admin API and Android app.
  useEffect(() => {
    commands
      .filter(command => command.deviceId === SIM_DEVICE_ID && command.status === "pending")
      .forEach(command => {
        if (processedCmdIdsRef.current.has(command.id)) return;
        processedCmdIdsRef.current.add(command.id);
        const payload = command.payload || {};
        const dir: "in" | "out" = payload.direction === "out" ? "out" : "in";
        const action = String(command.action || "OPEN_GATE").toUpperCase();
        const plateInfo = payload.plate ? String(payload.plate) : "";
        const reason = payload.reason ? String(payload.reason) : "";

        ackDeviceCommand(command.id, "sent").catch(error => {
          console.warn("Unable to acknowledge device command:", error);
        });

        if (action === "CLOSE_GATE") {
          setLcdLines([
            dir === "in" ? "DONG CONG VAO" : "DONG CONG RA",
            plateInfo || "HE THONG SAN SANG",
          ]);
          closeBarrier(
            dir,
            "IDLE",
            `Nhận lệnh CLOSE_GATE (${dir.toUpperCase()}) từ API (#${command.id.slice(-5)}).`
          )
            .then(() => ackDeviceCommand(command.id, "executed"))
            .then(() => refreshAll())
            .catch(error => console.error("Unable to close simulator barrier:", error));
        } else {
          const line1 = dir === "out"
            ? "TAM BIET <<"
            : payload.assignedSlot
              ? `MOI VAO -> O ${payload.assignedSlot}`
              : "MOI VAO BAI";
          const line2 = plateInfo ||
            (reason === "app_exit_request_auto_open" ? "APP DA XAC NHAN" : "MO CONG TU XA");
          appendLog(
            "success",
            `Nhận lệnh ${action} Cổng ${dir === "out" ? "RA" : "VÀO"}${
              reason === "app_exit_request_auto_open" ? " (Tự động mở từ App Android!)" : ""
            }${plateInfo ? ` • Biển ${plateInfo}` : ""}`
          );
          openBarrierTemporarily(dir, [line1, line2], 4000)
            .then(() => ackDeviceCommand(command.id, "executed"))
            .then(() => refreshAll())
            .catch(error => console.error("Unable to open simulator barrier:", error));
        }
      });
  }, [commands, appendLog, closeBarrier, openBarrierTemporarily, refreshAll]);

  // Đồng bộ trạng thái Cổng RA nếu hết chờ xác nhận trên session
  useEffect(() => {
    if (gateOutState === "BLOCKED" && waitingExitSessions.length === 0 && !barrierOutOpen) {
      setGateOutState("IDLE");
      syncVirtualDeviceState({ gateOutState: "IDLE" }).catch(() => {});
    }
  }, [barrierOutOpen, gateOutState, waitingExitSessions.length]);

  const handleToggleSlot = async (slot: Slot) => {
    const nextOccupied = !slot.sensorOccupied;
    try {
      await toggleSlotSensor(slot, nextOccupied);
      appendLog(
        nextOccupied ? "warn" : "info",
        `Cảm biến ô ${slot.id}: ${nextOccupied ? "CÓ XE ĐỖ (sensorOccupied=true)" : "XE RỜI Ô (sensorOccupied=false)"}`
      );
      setLcdLines([
        `O ${slot.id}: ${nextOccupied ? "DA DO XE" : "DA TRONG"}`,
        `CON TRONG: ${Math.max(0, (lot?.availableSlots ?? slots.filter((s) => !s.sensorOccupied && s.status === "available").length) + (nextOccupied ? -1 : 1))} O`,
      ]);
      void refreshAll();
    } catch (err: any) {
      appendLog("error", `Lỗi bật/tắt cảm biến ${slot.id}: ${err.message}`);
    }
  };

  const handleTriggerGateIn = async (forceUnrecognized = false) => {
    setIsBusyIn(true);
    try {
      const targetPlate = forceUnrecognized ? "" : inPlate.trim();
      const imageUrl = inImageUrl.trim();

      const res = await simulateGateIn({
        plateRaw: targetPlate,
        imageUrl,
        slots,
        reservations,
      });

      setLcdLines(res.lcd);

      if (res.outcome === "ALLOWED") {
        appendLog(
          "success",
          `Cổng VÀO: Xe ${res.plateNormalized} hợp lệ${
            res.assignedSlotId ? ` (Khớp đặt chỗ ô ${res.assignedSlotId})` : ""
          } → Mở barie Cổng VÀO.`
        );
        await openBarrierTemporarily("in", res.lcd, 4000);
      } else if (res.outcome === "WAIT_MANUAL") {
        setGateInState("WAIT_MANUAL");
        await syncVirtualDeviceState({ barrierInOpen: false, gateInState: "WAIT_MANUAL" });
        appendLog(
          "warn",
          "Cổng VÀO: Không đọc được biển số → Đã gửi pending_manual lên Admin Dashboard để duyệt tay."
        );
      } else {
        setGateInState("DENIED");
        await syncVirtualDeviceState({ barrierInOpen: false, gateInState: "DENIED" });
        appendLog("error", `Cổng VÀO từ chối xe ${res.plateNormalized}: Bãi đã đầy.`);
      }
      setInImageUrl("");
      void refreshAll();
    } catch (err: any) {
      appendLog("error", `Lỗi giả lập Cổng VÀO: ${err.message}`);
    } finally {
      setIsBusyIn(false);
    }
  };

  const handleTriggerGateOut = async (overridePlate?: string) => {
    setIsBusyOut(true);
    try {
      const targetPlate = overridePlate !== undefined ? overridePlate : outPlate.trim();
      const imageUrl = outImageUrl.trim();

      const res = await simulateGateOut({
        plateRaw: targetPlate,
        imageUrl,
        activeSessions,
      });

      setLcdLines(res.lcd);

      if (res.outcome === "ALLOWED") {
        appendLog(
          "success",
          `Cổng RA: Xe ${normalizePlate(targetPlate)} đã có yêu cầu ra hợp lệ → Đóng phiên & Mở barie Cổng RA.`
        );
        await openBarrierTemporarily("out", res.lcd, 4000);
      } else if (res.outcome === "BLOCKED_NO_EXIT_REQ") {
        setGateOutState("BLOCKED");
        await syncVirtualDeviceState({ barrierOutOpen: false, gateOutState: "BLOCKED" });
        appendLog(
          "warn",
          `Cổng RA chặn xe ${normalizePlate(targetPlate)}: Chưa gửi yêu cầu ra trên App Android! (Hãy bấm Gửi yêu cầu ra trên App để tự mở cổng).`
        );
      } else {
        setGateOutState("WAIT_MANUAL");
        await syncVirtualDeviceState({ barrierOutOpen: false, gateOutState: "WAIT_MANUAL" });
        appendLog(
          "warn",
          `Cổng RA: ${
            targetPlate ? `Biển ${normalizePlate(targetPlate)} không có trong bãi (PLATE_NOT_IN_LOT)` : "Không đọc được biển"
          } → Đã bật chờ duyệt trên Admin Dashboard.`
        );
      }
      setOutImageUrl("");
      void refreshAll();
    } catch (err: any) {
      appendLog("error", `Lỗi giả lập Cổng RA: ${err.message}`);
    } finally {
      setIsBusyOut(false);
    }
  };

  const handleBackoutExit = async () => {
    try {
      const cleared = await backoutExitGate(activeSessions);
      await closeBarrier(
        "out",
        "IDLE",
        `Xe đã lùi khỏi Cổng RA (đã xóa cờ waitingAtExitGate trên ${cleared} phiên).`
      );
      setLcdLines(["SMART PARKING", "XE DA LUI CONG RA"]);
      void refreshAll();
    } catch (err: any) {
      appendLog("error", `Lỗi khi lùi xe khỏi Cổng RA: ${err.message}`);
    }
  };

  const handleResetAll = async () => {
    setIsResetting(true);
    try {
      clearGateTimer("in");
      clearGateTimer("out");
      setBarrierInOpen(false);
      setBarrierOutOpen(false);
      setGateInState("IDLE");
      setGateOutState("IDLE");
      const res = await resetParkingLotSensors();
      setLcdLines(["SMART PARKING", "TAT CA O DA TRONG"]);
      appendLog(
        "info",
        `Đã reset ${res.resetSlots} ô đỗ về trống (đóng ${res.closedSessions} phiên, hủy ${res.cancelledReservations} đặt chỗ) & đưa 2 barie về IDLE.`
      );
      setConfirmResetOpen(false);
      void refreshAll();
    } catch (err: any) {
      appendLog("error", `Lỗi reset bãi đỗ: ${err.message}`);
    } finally {
      setIsResetting(false);
    }
  };

  const zoneASlots = useMemo(() => slots.filter((s) => s.zone === "A"), [slots]);
  const zoneBSlots = useMemo(() => slots.filter((s) => s.zone === "B"), [slots]);
  const zoneAFree = zoneASlots.filter((s) => s.status === "available" && !s.sensorOccupied).length;
  const zoneBFree = zoneBSlots.filter((s) => s.status === "available" && !s.sensorOccupied).length;
  const totalFree = lot?.availableSlots ?? zoneAFree + zoneBFree;
  const totalCapacity = lot?.totalSlots ?? (slots.length || 4);

  const renderSlotTile = (slot: Slot) => {
    const isOccupied = slot.status === "occupied" || Boolean(slot.sensorOccupied);
    const isReserved = !isOccupied && slot.status === "reserved";
    const linkedSession = activeSessions.find(
      (s) => s.assignedSlotId === slot.id || s.actualSlotId === slot.id || (slot.sessionId && s.id === slot.sessionId)
    );
    const linkedReservation = activeReservations.find(
      (r) => r.slotId === slot.id || (slot.reservationId && r.id === slot.reservationId)
    );
    const plateText =
      slot.plate || linkedSession?.plateDisplay || linkedSession?.plate || linkedReservation?.plateDisplay || linkedReservation?.plate || "";

    return (
      <button
        key={slot.id}
        type="button"
        onClick={() => handleToggleSlot(slot)}
        className={`group relative flex flex-col justify-between rounded-2xl border-2 p-4 text-left transition-all cursor-pointer min-h-[138px] ${
          isOccupied
            ? "bg-blue-950/60 border-blue-500/80 hover:bg-blue-900/60 shadow-lg shadow-blue-900/30"
            : isReserved
            ? "bg-amber-950/40 border-amber-500/80 hover:bg-amber-900/50 shadow-lg shadow-amber-900/20"
            : "bg-emerald-950/35 border-emerald-500/60 hover:bg-emerald-900/40 shadow-lg shadow-emerald-950/30"
        }`}
        title="Click để giả lập xe đỗ vào hoặc rời khỏi ô"
      >
        <div className="flex items-center justify-between w-full">
          <div>
            <span className="text-2xl font-black tracking-tight text-white">{slot.id}</span>
            <span className="ml-2 text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-900/80 text-slate-300 border border-slate-700">
              Khu {slot.zone}
            </span>
          </div>
          <span
            className={`w-3 h-3 rounded-full ${
              slot.sensorOccupied
                ? "bg-blue-400 shadow-[0_0_10px_#60a5fa]"
                : isReserved
                ? "bg-amber-400 shadow-[0_0_10px_#fbbf24]"
                : "bg-emerald-400 shadow-[0_0_10px_#34d399]"
            }`}
          />
        </div>

        <div className="my-2 flex items-center space-x-2">
          <Car
            className={`w-6 h-6 ${
              isOccupied
                ? "text-blue-300"
                : isReserved
                ? "text-amber-300"
                : "text-emerald-400/50"
            }`}
          />
          <div>
            <p
              className={`text-xs font-extrabold uppercase tracking-wide ${
                isOccupied
                  ? "text-blue-200"
                  : isReserved
                  ? "text-amber-200"
                  : "text-emerald-300"
              }`}
            >
              {isOccupied ? "CÓ XE ĐỖ" : isReserved ? "ĐÃ GIỮ CHỖ" : "TRỐNG"}
            </p>
            {plateText && (
              <p className="text-xs font-mono font-bold text-white bg-slate-900/80 px-2 py-0.5 rounded mt-1 border border-slate-700">
                {plateText}
              </p>
            )}
          </div>
        </div>

        <div className="text-[11px] text-slate-400 flex items-center justify-between border-t border-white/10 pt-2">
          <span>IR: {slot.sensorOccupied ? "1 (Có vật thể)" : "0 (Trống)"}</span>
          <span className="text-slate-300 font-semibold group-hover:underline">
            {slot.sensorOccupied ? "Rời ô" : "Đỗ vào"}
          </span>
        </div>
      </button>
    );
  };

  return (
    <div
      className={
        embedded
          ? "bg-slate-950 text-slate-100 rounded-3xl border border-slate-800 shadow-2xl overflow-hidden font-sans antialiased"
          : "min-h-screen bg-slate-950 text-slate-100 font-sans antialiased"
      }
    >
      {/* Top Bar */}
      <header
        className={
          embedded
            ? "border-b border-slate-800 bg-slate-900/90 px-6 py-4"
            : "border-b border-slate-800 bg-slate-900/90 backdrop-blur px-6 py-4 sticky top-0 z-20"
        }
      >
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400">
              <Radio className="w-6 h-6 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center space-x-2.5">
                <h1 className="text-lg font-extrabold tracking-tight text-white">
                  Mô hình Bãi đỗ Ảo (Web Parking Simulator)
                </h1>
                <span className="inline-flex items-center space-x-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  <span>{SIM_DEVICE_ID} Online</span>
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Đồng bộ trực tiếp qua Parking API ({SIM_LOT_ID})
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={() => setConfirmResetOpen(true)}
              disabled={isResetting}
              className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-xs font-bold text-rose-200 transition disabled:opacity-50"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isResetting ? "animate-spin" : ""}`} />
              <span>Reset Tất Cả Ô Trống</span>
            </button>

            {embedded ? (
              <button
                type="button"
                onClick={() => window.open(`${window.location.pathname}?sim=1`, "_blank")}
                className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white shadow-lg shadow-emerald-600/20 transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Mở cửa sổ riêng</span>
              </button>
            ) : (
              <a
                href={window.location.pathname}
                className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white shadow-lg shadow-emerald-600/20 transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Mở Admin Dashboard</span>
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {/* Khu vực trên: Sơ đồ 2D + Màn hình LCD/OLED */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Sơ đồ 2D Bãi Đỗ */}
          <section className="lg:col-span-8 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-800">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
                  Sơ Đồ Mô Hình Bãi Đỗ 2D Tương Tác
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Click trực tiếp vào 4 ô để bật/tắt cảm biến IR • Barie tự mở khi nhận lệnh từ Web/App
                </p>
              </div>
              <div className="text-xs font-mono font-bold px-3 py-1 rounded-lg bg-slate-800 border border-slate-700 text-emerald-300">
                Trống: {totalFree}/{totalCapacity} ô
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-stretch">
              {/* Cổng VÀO */}
              <div className="md:col-span-3 bg-slate-950/80 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
                      CỔNG VÀO
                    </span>
                    <span
                      className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                        FSM_BADGE_STYLE[gateInState] || FSM_BADGE_STYLE.IDLE
                      }`}
                    >
                      {gateInState}
                    </span>
                  </div>

                  {/* Thanh Barie động */}
                  <div className="my-5 flex flex-col items-center">
                    <div className="relative w-28 h-20 flex items-end justify-start pl-3 pb-2 bg-slate-900/70 rounded-xl border border-slate-800 overflow-hidden">
                      <div className="w-4 h-10 bg-slate-700 rounded-t border border-slate-600 flex items-center justify-center">
                        <span className={`w-2 h-2 rounded-full ${barrierInOpen ? "bg-emerald-400" : "bg-rose-400"}`} />
                      </div>
                      <div
                        className={`origin-bottom-left h-2 w-20 rounded-full transition-transform duration-500 ml-0.5 mb-8 ${
                          barrierInOpen
                            ? "-rotate-[70deg] bg-gradient-to-r from-emerald-400 to-emerald-300 shadow-[0_0_12px_rgba(52,211,153,0.6)]"
                            : "rotate-0 bg-gradient-to-r from-rose-500 via-white to-rose-500"
                        }`}
                      />
                    </div>
                    <div className="mt-2 flex items-center space-x-1.5 text-xs font-bold">
                      {barrierInOpen ? (
                        <DoorOpen className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <DoorClosed className="w-4 h-4 text-slate-400" />
                      )}
                      <span className={barrierInOpen ? "text-emerald-300" : "text-slate-400"}>
                        {barrierInOpen ? "BARIE ĐANG MỞ" : "BARIE ĐANG ĐÓNG"}
                      </span>
                    </div>
                  </div>
                </div>

                {barrierInOpen && (
                  <button
                    type="button"
                    onClick={() =>
                      closeBarrier("in", "IDLE", "Xác nhận xe đã qua Cổng VÀO → Đóng barie.")
                    }
                    className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition"
                  >
                    Xe đã qua Cổng VÀO
                  </button>
                )}
              </div>

              {/* 4 Ô đỗ A1, A2, B1, B2 */}
              <div className="md:col-span-6 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  {zoneASlots.map(renderSlotTile)}
                </div>
                <div className="flex items-center justify-center py-1">
                  <div className="w-full border-t border-dashed border-slate-700 relative text-center">
                    <span className="bg-slate-900 px-3 text-[10px] font-mono uppercase tracking-widest text-slate-500 -top-2 relative">
                      LÀN DI CHUYỂN TRUNG TÂM
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {zoneBSlots.map(renderSlotTile)}
                </div>
              </div>

              {/* Cổng RA */}
              <div className="md:col-span-3 bg-slate-950/80 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black uppercase tracking-wider text-sky-400">
                      CỔNG RA
                    </span>
                    <span
                      className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                        FSM_BADGE_STYLE[gateOutState] || FSM_BADGE_STYLE.IDLE
                      }`}
                    >
                      {gateOutState}
                    </span>
                  </div>

                  {/* Thanh Barie động */}
                  <div className="my-5 flex flex-col items-center">
                    <div className="relative w-28 h-20 flex items-end justify-start pl-3 pb-2 bg-slate-900/70 rounded-xl border border-slate-800 overflow-hidden">
                      <div className="w-4 h-10 bg-slate-700 rounded-t border border-slate-600 flex items-center justify-center">
                        <span className={`w-2 h-2 rounded-full ${barrierOutOpen ? "bg-emerald-400" : "bg-rose-400"}`} />
                      </div>
                      <div
                        className={`origin-bottom-left h-2 w-20 rounded-full transition-transform duration-500 ml-0.5 mb-8 ${
                          barrierOutOpen
                            ? "-rotate-[70deg] bg-gradient-to-r from-emerald-400 to-emerald-300 shadow-[0_0_12px_rgba(52,211,153,0.6)]"
                            : "rotate-0 bg-gradient-to-r from-rose-500 via-white to-rose-500"
                        }`}
                      />
                    </div>
                    <div className="mt-2 flex items-center space-x-1.5 text-xs font-bold">
                      {barrierOutOpen ? (
                        <DoorOpen className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <DoorClosed className="w-4 h-4 text-slate-400" />
                      )}
                      <span className={barrierOutOpen ? "text-emerald-300" : "text-slate-400"}>
                        {barrierOutOpen ? "BARIE ĐANG MỞ" : "BARIE ĐANG ĐÓNG"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  {barrierOutOpen && (
                    <button
                      type="button"
                      onClick={() =>
                        closeBarrier("out", "IDLE", "Xác nhận xe đã qua Cổng RA → Đóng barie.")
                      }
                      className="w-full py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
                    >
                      Xe đã qua Cổng RA
                    </button>
                  )}

                  {(gateOutState === "BLOCKED" || waitingExitSessions.length > 0) && (
                    <button
                      type="button"
                      onClick={handleBackoutExit}
                      className="w-full py-2 px-3 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-xs font-bold flex items-center justify-center space-x-1.5 transition"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Xe lùi khỏi Cổng RA</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Màn hình LCD 16x2 & OLED SH1106 Ảo */}
          <aside className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col justify-between space-y-5">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200 flex items-center space-x-2">
                <Monitor className="w-4 h-4 text-emerald-400" />
                <span>Màn Hình Hiển Thị Cổng &amp; Bãi Đỗ</span>
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Mô phỏng màn hình LCD cổng &amp; OLED chỉ dẫn bãi đỗ ảo (LCD / OLED)
              </p>

              {/* LCD 16x2 */}
              <div className="mt-4">
                <span className="text-[11px] font-mono uppercase text-slate-400">
                  LCD 16×2 (Cổng Kiểm Soát)
                </span>
                <div className="mt-1.5 bg-[#0f291e] border-4 border-slate-700 rounded-xl p-4 shadow-inner font-mono text-base sm:text-lg font-bold tracking-widest text-[#7dff9e] leading-relaxed select-text">
                  <div className="whitespace-pre overflow-hidden">{formatPad16(lcdLines[0])}</div>
                  <div className="whitespace-pre overflow-hidden">{formatPad16(lcdLines[1])}</div>
                </div>
              </div>

              {/* OLED 128x64 */}
              <div className="mt-4">
                <span className="text-[11px] font-mono uppercase text-slate-400">
                  OLED 128×64 (Trạng Thái Ô Đỗ)
                </span>
                <div className="mt-1.5 bg-black border-4 border-slate-700 rounded-xl p-4 font-mono text-xs text-cyan-300 space-y-2 shadow-inner">
                  <div className="flex justify-between border-b border-cyan-900/60 pb-1 font-bold">
                    <span>SMART PARKING</span>
                    <span>FREE: {totalFree}/{totalCapacity}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="bg-cyan-950/40 rounded p-2 border border-cyan-900/50">
                      <p className="text-[10px] text-cyan-400">KHU A (Trống {zoneAFree})</p>
                      <p className="font-bold text-white mt-0.5">
                        {zoneASlots
                          .map((s) => `${s.id}:${s.sensorOccupied ? "X" : s.status === "reserved" ? "R" : "O"}`)
                          .join("  ")}
                      </p>
                    </div>
                    <div className="bg-cyan-950/40 rounded p-2 border border-cyan-900/50">
                      <p className="text-[10px] text-cyan-400">KHU B (Trống {zoneBFree})</p>
                      <p className="font-bold text-white mt-0.5">
                        {zoneBSlots
                          .map((s) => `${s.id}:${s.sensorOccupied ? "X" : s.status === "reserved" ? "R" : "O"}`)
                          .join("  ")}
                      </p>
                    </div>
                  </div>
                  <p className="text-[10px] text-cyan-500/80 pt-1">
                    Chú thích: O = Trống • X = Có xe • R = Giữ chỗ
                  </p>
                </div>
              </div>
            </div>

            {waitingExitSessions.length > 0 && (
              <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs text-rose-200 space-y-1">
                <div className="flex items-center space-x-1.5 font-bold text-rose-300">
                  <AlertTriangle className="w-4 h-4" />
                  <span>Đang chờ chủ xe xác nhận trên App!</span>
                </div>
                <p className="text-[11px] text-rose-200/90">
                  Xe {waitingExitSessions.map((s) => s.plateDisplay || s.plate).join(", ")} đang dừng ở Cổng RA.
                  Hãy bấm <b>Gửi yêu cầu ra</b> trên App Android — barie Cổng RA sẽ tự động mở!
                </p>
              </div>
            )}
          </aside>
        </div>

        {/* Khu vực giữa: Bảng điều khiển Giả lập Xe VÀO / Xe RA */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Cổng VÀO */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center space-x-2">
                <LogIn className="w-5 h-5 text-emerald-400" />
                <h3 className="font-bold text-base text-white">Giả lập Xe Tới Cổng VÀO</h3>
              </div>
              <span className="text-[11px] text-slate-400 font-mono">direction: "in"</span>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Biển số xe vào bãi
                </label>
                <input
                  type="text"
                  value={inPlate}
                  onChange={(e) => setInPlate(e.target.value)}
                  placeholder="VD: 51F-123.45"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono font-bold text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* Quick-pick đặt chỗ & biển mẫu */}
              <div>
                <span className="block text-[11px] text-slate-400 mb-1.5">
                  Chọn nhanh biển số (Đặt chỗ active / Biển mẫu):
                </span>
                <div className="flex flex-wrap gap-2">
                  {activeReservations.map((r: Reservation) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setInPlate(r.plateDisplay || r.plate)}
                      className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30 transition"
                    >
                      {r.plateDisplay || r.plate} • Đặt ô {r.slotId}
                    </button>
                  ))}
                  {SAMPLE_PLATES.map((plate) => (
                    <button
                      key={plate}
                      type="button"
                      onClick={() => setInPlate(plate)}
                      className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 transition"
                    >
                      {plate}
                    </button>
                  ))}
                </div>
              </div>

              {/* URL ảnh tùy chọn */}
              <div>
                <input
                  type="url"
                  value={inImageUrl}
                  onChange={(e) => setInImageUrl(e.target.value)}
                  placeholder="URL ảnh xe vào (tùy chọn, có thể để trống)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isBusyIn}
                  onClick={() => handleTriggerGateIn(false)}
                  className="flex-1 min-w-[180px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center space-x-2 transition disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" />
                  <span>{isBusyIn ? "Đang gửi..." : "Cho xe tới Cổng VÀO"}</span>
                </button>

                <button
                  type="button"
                  disabled={isBusyIn}
                  onClick={() => handleTriggerGateIn(true)}
                  className="py-2.5 px-3.5 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 text-xs font-bold transition disabled:opacity-50"
                  title="Tạo sự kiện lỗi biển số để test popup ManualGateModal trên Admin Dashboard"
                >
                  Không đọc được biển (Duyệt tay)
                </button>
              </div>
            </div>
          </section>

          {/* Cổng RA */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center space-x-2">
                <LogOutIcon className="w-5 h-5 text-sky-400" />
                <h3 className="font-bold text-base text-white">Giả lập Xe Tới Cổng RA</h3>
              </div>
              <span className="text-[11px] text-slate-400 font-mono">direction: "out"</span>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Biển số xe ra bãi
                </label>
                <input
                  type="text"
                  value={outPlate}
                  onChange={(e) => setOutPlate(e.target.value)}
                  placeholder="Chọn xe đang đỗ bên dưới hoặc nhập biển..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono font-bold text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              {/* Quick-pick active sessions */}
              <div>
                <span className="block text-[11px] text-slate-400 mb-1.5">
                  Xe đang đỗ trong bãi ({activeSessions.length}):
                </span>
                {activeSessions.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">
                    Hiện chưa có xe nào có phiên đỗ active. Hãy cho xe vào ở Cổng VÀO trước.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {activeSessions.map((s: Session) => {
                      const nowMs = Date.now();
                      const expMs = toMillis(s.exitRequestExpiresAt);
                      const hasValidReq = s.exitRequested === true && (!expMs || expMs > nowMs);

                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setOutPlate(s.plateDisplay || s.plate)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-bold border transition flex items-center space-x-1.5 ${
                            s.waitingAtExitGate
                              ? "bg-rose-500/20 text-rose-200 border-rose-500/50 hover:bg-rose-500/30"
                              : hasValidReq
                              ? "bg-emerald-500/20 text-emerald-200 border-emerald-500/50 hover:bg-emerald-500/30"
                              : "bg-amber-500/15 text-amber-200 border-amber-500/40 hover:bg-amber-500/25"
                          }`}
                        >
                          <span>{s.plateDisplay || s.plate}</span>
                          <span className="text-[10px] font-sans font-semibold px-1.5 py-0.5 rounded bg-black/30">
                            {s.waitingAtExitGate
                              ? "Đang chờ ở Cổng RA"
                              : hasValidReq
                              ? "Đã yêu cầu ra ✓"
                              : "Chưa yêu cầu ra"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* URL ảnh tùy chọn */}
              <div>
                <input
                  type="url"
                  value={outImageUrl}
                  onChange={(e) => setOutImageUrl(e.target.value)}
                  placeholder="URL ảnh xe ra (tùy chọn, có thể để trống)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isBusyOut || !outPlate.trim()}
                  onClick={() => handleTriggerGateOut()}
                  className="flex-1 min-w-[180px] py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center justify-center space-x-2 transition disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" />
                  <span>{isBusyOut ? "Đang gửi..." : "Cho xe tới Cổng RA"}</span>
                </button>

                <button
                  type="button"
                  disabled={isBusyOut}
                  onClick={() => handleTriggerGateOut("99Z-999.99")}
                  className="py-2.5 px-3.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-xs font-bold transition disabled:opacity-50"
                  title="Giả lập quét nhầm biển số không nằm trong bãi để test popup PLATE_NOT_IN_LOT"
                >
                  Quét nhầm biển lạ
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Khu vực dưới: Nhật ký tín hiệu Web Giả lập + GateEvents gần nhất */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center space-x-2">
                <Terminal className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Nhật ký tín hiệu Web Giả lập</h3>
              </div>
              <button
                type="button"
                onClick={() => setLogs([])}
                className="text-[11px] text-slate-400 hover:text-slate-200"
              >
                Xóa log
              </button>
            </div>
            <div className="mt-3 space-y-2 max-h-60 overflow-y-auto font-mono text-xs">
              {logs.length === 0 ? (
                <p className="text-slate-500 py-4 text-center">Chưa có tín hiệu nào.</p>
              ) : (
                logs.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-start space-x-2.5 py-1.5 px-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80"
                  >
                    <span className="text-slate-500 flex-shrink-0">[{log.time}]</span>
                    <span
                      className={
                        log.level === "success"
                          ? "text-emerald-300"
                          : log.level === "warn"
                          ? "text-amber-300"
                          : log.level === "error"
                          ? "text-rose-300"
                          : "text-slate-300"
                      }
                    >
                      {log.message}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center space-x-2">
                <Monitor className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-bold text-white">Trạng thái GateEvents gần nhất</h3>
              </div>
              <span className="text-[11px] font-mono text-slate-400">{events.length} sự kiện</span>
            </div>
            <div className="mt-3 space-y-2 max-h-60 overflow-y-auto text-xs">
              {events.slice(0, 6).map((ev) => (
                <div
                  key={ev.id}
                  className="flex items-center justify-between py-2 px-3 rounded-lg bg-slate-950/70 border border-slate-800"
                >
                  <div className="flex items-center space-x-2">
                    <span
                      className={`px-2 py-0.5 rounded font-mono font-bold text-[10px] uppercase ${
                        String(ev.direction).toLowerCase() === "out"
                          ? "bg-sky-500/20 text-sky-300"
                          : "bg-emerald-500/20 text-emerald-300"
                      }`}
                    >
                      {String(ev.direction).toUpperCase()}
                    </span>
                    <span className="font-mono font-bold text-white">
                      {ev.plateDisplay || ev.plateNormalized || "(Không rõ biển)"}
                    </span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    {ev.status === "processed" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <span className="text-[11px] text-slate-300 font-mono">
                      {ev.denyReason || ev.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </main>

      <ConfirmModal
        isOpen={confirmResetOpen}
        title="Reset toàn bộ bãi đỗ về trống?"
        message="Thao tác này sẽ đưa tất cả ô đỗ về trạng thái trống (available), đặt cảm biến IR về 0, đóng các phiên đỗ/đặt chỗ đang hoạt động và đóng 2 barie."
        confirmText="Reset Tất Cả Ô Trống"
        cancelText="Hủy"
        isDestructive
        isLoading={isResetting}
        onConfirm={handleResetAll}
        onClose={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}
