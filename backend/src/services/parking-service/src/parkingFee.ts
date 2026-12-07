export interface ParkingFee {
  fee: number;
  amountCharged: number;
  depositRefund: number;
}

export function calculateParkingFee(
  durationMin: number,
  graceMinutes: number,
  blockMinutes: number,
  pricePerBlock: number,
  depositApplied: number
): ParkingFee {
  const fee = durationMin <= graceMinutes
    ? 0
    : Math.ceil(Math.max(1, durationMin - graceMinutes) / blockMinutes) * pricePerBlock;
  return {
    fee,
    amountCharged: Math.max(0, fee - depositApplied),
    depositRefund: Math.max(0, depositApplied - fee),
  };
}
