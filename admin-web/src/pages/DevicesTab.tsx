import React, { useState } from "react";
import { Device, DeviceCommand, Lot } from "../types";
import {
  CheckCircle2,
  DoorClosed,
  DoorOpen,
  Radio,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import { ConfirmModal } from "../components/CommonModals";
import { adminApi } from "../api/adminApi";
import { toDate } from "../utils/time";

interface Props {
  lot: Lot | null;
  devices: Device[];
  commands: DeviceCommand[];
  isLoading: boolean;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
  onOpenSimulator?: () => void;
}

export function DevicesTab({ lot, commands, onSuccess, onError, onOpenSimulator }: Props) {
  const [confirmGate, setConfirmGate] = useState<{
    direction: "in" | "out";
    action: "OPEN_GATE" | "CLOSE_GATE";
  } | null>(null);
  const [isSending, setIsSending] = useState(false);

  const deviceId = lot?.deviceId || "WEB_SIM_01";
  const isGateOnline = lot?.deviceOnline ?? false;
  const isBarrierInOpen = lot?.barrierInOpen ?? Boolean(lot?.barrierOpen);
  const isBarrierOutOpen = lot?.barrierOutOpen ?? false;

  const handleToggleBarrier = async () => {
    if (!confirmGate) return;

    setIsSending(true);
    try {
      const res = await adminApi.openGate(deviceId, confirmGate.direction, confirmGate.action);
      const actionLabel = confirmGate.action === "CLOSE_GATE" ? "đóng" : "mở";
      const gateLabel = confirmGate.direction === "out" ? "Cổng RA" : "Cổng VÀO";
      onSuccess(
        `Đã tạo lệnh ${actionLabel} barie ${gateLabel} thành công (Mã lệnh: #${res.commandId.slice(-6)}). Web Giả lập sẽ thực thi ngay.`
      );
      setConfirmGate(null);
    } catch (err: any) {
      onError(err.message || "Lỗi khi gửi lệnh điều khiển barie.");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Khối Điều Khiển Barie */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-slate-100 gap-4">
          <div>
            <h3 className="font-bold text-slate-800 text-lg flex items-center space-x-2">
              <DoorOpen className="w-5 h-5 text-emerald-600" />
              <span>Điều Khiển Barie Khẩn Cấp (deviceCommands)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Phát lệnh mở/đóng barie qua Parking API ➔ Web Giả lập Bãi đỗ
            </p>
          </div>

          <div className="flex items-center space-x-2 text-xs font-mono bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-lg text-slate-600">
            <span>Trạm đích:</span>
            <span className="font-bold text-emerald-700">{deviceId}</span>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Cổng VÀO */}
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-bold text-slate-800 text-sm">Barie Cổng VÀO</h4>
                <p className="text-[11px] text-slate-500 font-mono">
                  Trạng thái cổng: {lot?.gateInState || "IDLE"}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                  isBarrierInOpen
                    ? "bg-amber-50 text-amber-800 border-amber-200"
                    : "bg-white text-slate-700 border-slate-200"
                }`}
              >
                {isBarrierInOpen ? "ĐANG MỞ" : "ĐANG ĐÓNG"}
              </span>
            </div>

            {isBarrierInOpen ? (
              <button
                type="button"
                onClick={() => setConfirmGate({ direction: "in", action: "CLOSE_GATE" })}
                className="w-full flex items-center justify-center space-x-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-3 rounded-xl font-bold shadow-md shadow-rose-600/20 transition active:scale-[0.98]"
              >
                <DoorClosed className="w-5 h-5" />
                <span>Đóng Barie Cổng VÀO</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmGate({ direction: "in", action: "OPEN_GATE" })}
                className="w-full flex items-center justify-center space-x-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-xl font-bold shadow-md shadow-emerald-600/20 transition active:scale-[0.98]"
              >
                <DoorOpen className="w-5 h-5" />
                <span>Mở Barie Cổng VÀO</span>
              </button>
            )}
          </div>

          {/* Cổng RA */}
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-bold text-slate-800 text-sm">Barie Cổng RA</h4>
                <p className="text-[11px] text-slate-500 font-mono">
                  Trạng thái cổng: {lot?.gateOutState || "IDLE"}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                  isBarrierOutOpen
                    ? "bg-amber-50 text-amber-800 border-amber-200"
                    : "bg-white text-slate-700 border-slate-200"
                }`}
              >
                {isBarrierOutOpen ? "ĐANG MỞ" : "ĐANG ĐÓNG"}
              </span>
            </div>

            {isBarrierOutOpen ? (
              <button
                type="button"
                onClick={() => setConfirmGate({ direction: "out", action: "CLOSE_GATE" })}
                className="w-full flex items-center justify-center space-x-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-3 rounded-xl font-bold shadow-md shadow-rose-600/20 transition active:scale-[0.98]"
              >
                <DoorClosed className="w-5 h-5" />
                <span>Đóng Barie Cổng RA</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmGate({ direction: "out", action: "OPEN_GATE" })}
                className="w-full flex items-center justify-center space-x-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-xl font-bold shadow-md shadow-emerald-600/20 transition active:scale-[0.98]"
              >
                <DoorOpen className="w-5 h-5" />
                <span>Mở Barie Cổng RA</span>
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-900 text-xs flex items-center space-x-2">
          <ShieldAlert className="w-4 h-4 flex-shrink-0 text-amber-600" />
          <span>
            Lưu ý: Khi mở tab Web Giả lập Bãi đỗ, lệnh mở barie sẽ được thực thi tự động và tự động đóng lại sau 4 giây.
          </span>
        </div>
      </div>

      {/* Trạng Thái Web Giả lập Bãi đỗ */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-3 bg-emerald-50 rounded-xl text-emerald-700">
              <Radio className="w-6 h-6" />
            </div>
            <div>
              <h4 className="font-bold text-slate-800 text-sm">Web Giả lập Bãi đỗ (Virtual Station)</h4>
              <p className="text-xs text-slate-500 font-mono">{deviceId}</p>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <span
              className={`flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-bold ${
                isGateOnline ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
              }`}
            >
              {isGateOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span>{isGateOnline ? "Online" : "Chưa mở Simulator"}</span>
            </span>

            {onOpenSimulator && (
              <button
                type="button"
                onClick={onOpenSimulator}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
              >
                Mở Web Giả lập Bãi đỗ
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-600">
          <div className="flex justify-between">
            <span>Vai trò:</span>
            <span className="font-medium">Giả lập 2 cổng vào/ra, 4 cảm biến ô đỗ, LCD &amp; OLED</span>
          </div>
          <div className="flex justify-between">
            <span>Giao thức đồng bộ:</span>
            <span className="font-mono text-slate-700">REST API (/api/v1/*)</span>
          </div>
        </div>
      </div>

      {/* Nhật ký lệnh điều khiển gần đây */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h4 className="font-bold text-slate-800 text-base">Lệnh Điều Khiển Gần Đây (deviceCommands)</h4>
            <p className="text-xs text-slate-500 mt-0.5">Theo dõi thời gian thực vòng đời lệnh gửi tới Web Giả lập</p>
          </div>
          <span className="text-xs text-slate-400 font-mono">{commands.length} lệnh</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50/80 text-slate-600 uppercase font-semibold border-b border-slate-200">
              <tr>
                <th className="py-3 px-4">Mã Lệnh</th>
                <th className="py-3 px-4">Trạm Giả Lập</th>
                <th className="py-3 px-4">Thao Tác</th>
                <th className="py-3 px-4">Hướng</th>
                <th className="py-3 px-4">Trạng Thái</th>
                <th className="py-3 px-4">Thời Gian</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {commands.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    Chưa có lệnh điều khiển nào được phát đi.
                  </td>
                </tr>
              ) : (
                commands.map((cmd) => {
                  const status = cmd.status || "pending";
                  const createdAt = toDate(cmd.createdAt);
                  const timeStr = createdAt
                    ? createdAt.toLocaleTimeString("vi-VN")
                    : "-";

                  return (
                    <tr key={cmd.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-3 px-4 font-mono font-bold text-slate-700">
                        {cmd.id.slice(0, 10)}...
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">{cmd.deviceId}</td>
                      <td className="py-3 px-4 font-bold text-slate-800">{cmd.action}</td>
                      <td className="py-3 px-4 uppercase font-semibold">
                        {cmd.payload?.direction || "in"}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                            status === "executed"
                              ? "bg-emerald-100 text-emerald-800"
                              : status === "sent"
                              ? "bg-sky-100 text-sky-800"
                              : status === "failed"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-amber-100 text-amber-800 animate-pulse"
                          }`}
                        >
                          {status === "pending" && <RefreshCw className="w-3 h-3 animate-spin" />}
                          {status === "executed" && <CheckCircle2 className="w-3 h-3" />}
                          {status === "failed" && <XCircle className="w-3 h-3" />}
                          <span>
                            {status === "executed"
                              ? "Đã thực thi"
                              : status === "sent"
                              ? "Đang thực thi"
                              : status === "failed"
                              ? "Thất bại"
                              : "Đang chờ Simulator"}
                          </span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500 font-mono">{timeStr}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal xác nhận mở/đóng cổng */}
      <ConfirmModal
        isOpen={!!confirmGate}
        title={
          confirmGate?.action === "CLOSE_GATE"
            ? `Xác nhận đóng Barie ${confirmGate?.direction === "out" ? "Cổng RA" : "Cổng VÀO"}?`
            : `Xác nhận mở Barie ${confirmGate?.direction === "out" ? "Cổng RA" : "Cổng VÀO"}?`
        }
        message={
          confirmGate?.action === "CLOSE_GATE"
            ? `Bạn có chắc chắn muốn gửi lệnh ĐÓNG Barie ${confirmGate?.direction === "out" ? "Cổng RA" : "Cổng VÀO"} tới ${deviceId}?`
            : `Bạn có chắc chắn muốn gửi lệnh MỞ Barie ${confirmGate?.direction === "out" ? "Cổng RA" : "Cổng VÀO"} tới ${deviceId}? Thanh chắn trên Web Giả lập sẽ được nâng lên ngay.`
        }
        confirmText={confirmGate?.action === "CLOSE_GATE" ? "Đóng Barie Ngay" : "Mở Barie Ngay"}
        cancelText="Đóng"
        isLoading={isSending}
        onConfirm={handleToggleBarrier}
        onClose={() => setConfirmGate(null)}
      />
    </div>
  );
}
