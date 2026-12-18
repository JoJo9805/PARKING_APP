import React, { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Lot, Slot, Transaction } from "../types";
import { adminApi } from "../api/adminApi";
import { ConfirmModal } from "../components/CommonModals";

interface Props {
  lot: Lot | null;
  slots: Slot[];
  transactions: Transaction[];
  isLoading: boolean;
  onSuccess?: (msg: string) => void;
  onError?: (msg: string) => void;
  onAfterReset?: () => Promise<unknown> | void;
}

export function RealtimeMonitorTab({ lot, slots, onSuccess, onError, onAfterReset }: Props) {
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const handleResetLot = async () => {
    setIsResetting(true);
    try {
      const res = await adminApi.resetLot(lot?.id || "lot_live_01");
      await onAfterReset?.();
      setConfirmResetOpen(false);
      onSuccess?.(
        `Đã reset ${res.resetSlots} ô đỗ về trống (đóng ${res.closedSessions} phiên, hủy ${res.cancelledReservations} đặt chỗ).`
      );
    } catch (err: any) {
      onError?.(err.message || "Lỗi khi reset bãi đỗ.");
    } finally {
      setIsResetting(false);
    }
  };
  // Thống kê 4 ô (ưu tiên trạng thái cảm biến có vật thể -> Đang đỗ)
  const occupiedCount = slots.filter((s) => s.status === "occupied" || s.sensorOccupied).length;
  const reservedCount = slots.filter((s) => !s.sensorOccupied && s.status === "reserved").length;
  const availableCount = slots.filter((s) => !s.sensorOccupied && s.status === "available").length;

  return (
    <div className="space-y-6">
      {/* 3 Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Tổng Số Ô Đỗ</p>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-3xl font-black text-slate-800">{slots.length || lot?.totalSlots || 4}</span>
          </div>
          <p className="text-xs text-slate-400 mt-2">Bãi: {lot?.name || "Bãi Đỗ Mô Phỏng"}</p>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className={`text-xs font-semibold uppercase tracking-wider ${availableCount === 0 ? "text-rose-600" : "text-emerald-600"}`}>
            Chỗ Còn Trống
          </p>
          <div className="flex items-baseline justify-between mt-2">
            <span className={`text-3xl font-black ${availableCount === 0 ? "text-rose-600" : "text-emerald-600"}`}>
              {availableCount}
            </span>
            <span
              className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                availableCount === 0 ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"
              }`}
            >
              {availableCount === 0 ? "Đầy" : "Sẵn sàng"}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-2">Khớp cảm biến hồng ngoại & cọc</p>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-600">Xe Đang Đỗ</p>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-3xl font-black text-blue-600">{occupiedCount}</span>
          </div>
          <p className="text-xs text-slate-400 mt-2">
            {occupiedCount > 0 ? "Đang có xe tại bãi" : "Chưa có xe"} ({reservedCount} ô giữ chỗ)
          </p>
        </div>
      </div>

      {/* Sơ đồ 4 slot Live */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-slate-100 gap-4">
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-lg font-bold text-slate-800">Mặt Bằng 4 Slot Bãi Live ({lot?.id || "lot_live_01"})</h3>
              <span className="flex h-2.5 w-2.5 relative">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Dữ liệu đồng bộ thời gian thực từ Web Giả lập Bãi đỗ (cảm biến IR &amp; cổng vào/ra)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-medium">
            <span className="flex items-center">
              <span className="w-3 h-3 bg-emerald-500 rounded mr-1.5 shadow-sm"></span> Trống (Available)
            </span>
            <span className="flex items-center">
              <span className="w-3 h-3 bg-blue-500 rounded mr-1.5 shadow-sm"></span> Đang đỗ (Occupied)
            </span>
            <span className="flex items-center">
              <span className="w-3 h-3 bg-amber-500 rounded mr-1.5 shadow-sm"></span> Đã giữ chỗ (Reserved)
            </span>
            <button
              type="button"
              onClick={() => setConfirmResetOpen(true)}
              disabled={isResetting}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold transition disabled:opacity-50"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isResetting ? "animate-spin" : ""}`} />
              <span>Reset tất cả ô về trống</span>
            </button>
          </div>
        </div>

        {/* 4 ô đỗ chia 2 khu A & B */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 max-w-4xl mx-auto py-8">
          {slots.map((s) => {
            const isOccupied = s.status === "occupied" || Boolean(s.sensorOccupied);
            const isReserved = !isOccupied && s.status === "reserved";
            const isAvailable = !isOccupied && !isReserved;

            return (
              <div
                key={s.id}
                className={`relative p-7 rounded-2xl border-2 transition-all shadow-sm flex flex-col items-center justify-center min-h-[220px] ${
                  isAvailable
                    ? "border-emerald-300 bg-emerald-50/40 text-emerald-950"
                    : isOccupied
                    ? "border-blue-300 bg-blue-50/50 text-blue-950"
                    : "border-amber-300 bg-amber-50/50 text-amber-950"
                }`}
              >

                <div className="text-center">
                  <span className="text-4xl font-black tracking-tight">{s.id}</span>
                  <p className="text-xs uppercase tracking-wider font-bold text-slate-500 mt-1">Khu {s.zone}</p>
                </div>

                <div className="mt-5 text-center w-full">
                  {isAvailable && (
                    <span className="inline-block bg-emerald-600 text-white text-xs font-bold px-4 py-1.5 rounded-full shadow-sm">
                      SẴN SÀNG ĐÓN XE
                    </span>
                  )}

                  {isOccupied && (
                    <div>
                      <span className="inline-block bg-blue-600 text-white text-xs font-bold px-4 py-1.5 rounded-full shadow-sm">
                        XE ĐANG ĐỖ
                      </span>
                      {s.plate && (
                        <p className="font-mono font-bold text-base mt-2.5 text-blue-900 bg-white/70 py-1 px-3 rounded-lg border border-blue-200">
                          {s.plate}
                        </p>
                      )}
                      {s.sessionId && (
                        <p className="text-[11px] text-slate-500 mt-1 font-mono">Phiên: #{s.sessionId.slice(-6)}</p>
                      )}
                    </div>
                  )}

                  {isReserved && (
                    <div>
                      <span className="inline-block bg-amber-500 text-white text-xs font-bold px-4 py-1.5 rounded-full shadow-sm">
                        ĐÃ ĐƯỢC GIỮ CHỖ
                      </span>
                      <p className="text-xs text-amber-900 font-semibold mt-2">Giữ chỗ miễn phí (Tối đa 15p)</p>
                      {s.reservationId && (
                        <p className="text-[11px] text-slate-500 mt-0.5 font-mono">Mã giữ chỗ: #{s.reservationId.slice(-6)}</p>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-3 border-t border-slate-200/50 w-full flex items-center justify-center text-[11px] text-slate-500">
                  <span>Cảm biến: {s.sensorOccupied ? "Có vật thể (Đang đỗ)" : "Trống"}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <ConfirmModal
        isOpen={confirmResetOpen}
        title="Reset toàn bộ bãi đỗ về trống?"
        message="Thao tác này sẽ đưa tất cả các ô về trạng thái trống (available), tắt cảm biến ô đỗ, đóng các phiên đỗ/đặt chỗ đang hoạt động và đóng 2 barie."
        confirmText="Reset Tất Cả Ô Trống"
        cancelText="Hủy"
        isDestructive
        isLoading={isResetting}
        onConfirm={handleResetLot}
        onClose={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}

