import * as admin from "firebase-admin";

// Khởi tạo Firebase Admin SDK
admin.initializeApp();

// 1. Callable Functions (Client Android & Admin Web)
export { getServerTime } from "./callable/system";
export { addVehicle, removeVehicle } from "./callable/vehicle";
export { topUpWallet } from "./callable/wallet";
export {
  createReservation,
  cancelReservation,
  extendReservation,
} from "./callable/reservation";
export {
  extendPlannedDuration,
  requestExit,
  cancelExitRequest,
} from "./callable/session";
export {
  adminCorrectPlate,
  adminDismissGateEvent,
  adminOpenGate,
  adminCloseSession,
  adminAdjustBalance,
  adminRefundDeposit,
  adminCreateReservation,
  adminCancelReservation,
} from "./callable/admin";

// 2. Firestore Triggers
export { onGateEventCreated } from "./triggers/onGateEvent";
export { onSlotUpdated } from "./triggers/onSlotUpdate";
export { onOutboxCreated } from "./triggers/onOutboxCreated";

// 3. Scheduled Cronjobs
export { reservationCron } from "./scheduled/reservationCron";
export { reminderCron } from "./scheduled/reminderCron";
export { mockLotsCron } from "./scheduled/mockLotsCron";
export { outboxCron } from "./scheduled/outboxCron";
export { reservationReconciliationCron } from "./scheduled/reservationReconciliationCron";

