import { statSync } from "node:fs";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getMessaging } from "firebase-admin/messaging";

const projectId = process.env.FIREBASE_PROJECT_ID;

if (!projectId) {
  throw new Error("FIREBASE_PROJECT_ID must be configured.");
}

function hasValidCredentialsFile(filePath: string | undefined): boolean {
  if (!filePath) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const useEmulatorWithoutCredentials =
  !hasValidCredentialsFile(process.env.GOOGLE_APPLICATION_CREDENTIALS) &&
  Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);

if (useEmulatorWithoutCredentials) {
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
}

const app = getApps()[0] ?? initializeApp(
  useEmulatorWithoutCredentials
    ? { projectId }
    : { credential: applicationDefault(), projectId }
);

export const firebaseAuth = getAuth(app);
export const firebaseMessaging = getMessaging(app);
