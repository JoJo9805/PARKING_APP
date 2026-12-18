import { describe, expect, it } from "vitest";
import { calculateParkingFee } from "./parkingFee.js";

describe("calculateParkingFee", () => {
  it("does not charge for stays within the grace period", () => {
    expect(calculateParkingFee(15, 15, 60, 5_000, 0)).toEqual({
      fee: 0,
      amountCharged: 0,
      depositRefund: 0,
    });
  });

  it("rounds chargeable time up to full blocks", () => {
    expect(calculateParkingFee(76, 15, 60, 5_000, 0).fee).toBe(10_000);
  });

  it("applies deposits and returns any excess", () => {
    expect(calculateParkingFee(75, 15, 60, 5_000, 7_000)).toEqual({
      fee: 5_000,
      amountCharged: 0,
      depositRefund: 2_000,
    });
  });

  it("charges one full block for a 1-minute stay when grace period is 0", () => {
    expect(calculateParkingFee(1, 0, 60, 20_000, 0)).toEqual({
      fee: 20_000,
      amountCharged: 20_000,
      depositRefund: 0,
    });
  });
});
