import fs from 'node:fs';
import path from 'node:path';
import { type App, applicationDefault, cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { type Auth, getAuth } from 'firebase-admin/auth';
import { type Firestore, getFirestore } from 'firebase-admin/firestore';

const DEFAULT_PROJECT_ID = 'siskor-ski';
const EMULATOR_PROJECT_ID = 'siskor-ski-emulator';
const DEFAULT_DATABASE_ID = '(default)';

interface AppletFirebaseConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

function readAppletFirebaseConfig(): AppletFirebaseConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as AppletFirebaseConfig;
    }
    return {};
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Gagal membaca firebase-applet-config.json: ${message}`);
  }
}

function isLocalEmulatorHost(value: string | undefined): boolean {
  if (!value) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/.test(value.trim());
}

export function resolveTargetConfig(): { projectId: string; databaseId: string; emulator: boolean } {
  const fileConfig = readAppletFirebaseConfig();
  const emulator = process.env.FIREBASE_EMULATOR_MODE === 'true';
  // Never inherit the production applet's named database when running local emulators.
  const databaseId = emulator
    ? DEFAULT_DATABASE_ID
    : fileConfig.firestoreDatabaseId?.trim() || DEFAULT_DATABASE_ID;

  if (emulator) {
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || EMULATOR_PROJECT_ID;
    if (projectId !== EMULATOR_PROJECT_ID) {
      throw new Error('Mode emulator hanya boleh memakai projectId siskor-ski-emulator.');
    }
    if (!isLocalEmulatorHost(process.env.FIREBASE_AUTH_EMULATOR_HOST) ||
        !isLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST)) {
      throw new Error('Mode emulator wajib memakai Auth dan Firestore emulator pada localhost.');
    }
    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
      throw new Error('Credential service account dilarang pada mode emulator.');
    }
    return { projectId, databaseId, emulator: true };
  }

  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const projectId = envProjectId || fileConfig.projectId?.trim() || DEFAULT_PROJECT_ID;
  if (projectId !== DEFAULT_PROJECT_ID) {
    throw new Error(
      `Konfigurasi projectId Firebase tidak sesuai target (${projectId} !== ${DEFAULT_PROJECT_ID}).`
    );
  }
  return { projectId, databaseId, emulator: false };
}

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedApp) {
    return cachedApp;
  }

  try {
    const { projectId, emulator } = resolveTargetConfig();
    if (getApps().length > 0) {
      const existing = getApp();
      const existingProjectId = existing.options.projectId;
      if (existingProjectId && existingProjectId !== projectId) {
        throw new Error(
          `Firebase Admin sudah terinisialisasi dengan projectId berbeda (${existingProjectId}).`
        );
      }
      cachedApp = existing;
      return cachedApp;
    }

    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    const credential = emulator
      ? undefined
      : serviceAccountJson
        ? cert(JSON.parse(serviceAccountJson))
        : applicationDefault();

    cachedApp = initializeApp({
      ...(credential ? { credential } : {}),
      projectId,
    });
    return cachedApp;
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unknown initialization error';
    throw new Error(`Gagal menginisialisasi Firebase Admin SDK: ${detail}`);
  }
}

export function getAdminAuth(): Auth {
  if (cachedAuth) {
    return cachedAuth;
  }
  cachedAuth = getAuth(getFirebaseAdminApp());
  return cachedAuth;
}

export function getAdminFirestore(): Firestore {
  if (cachedDb) {
    return cachedDb;
  }
  const { databaseId } = resolveTargetConfig();
  const app = getFirebaseAdminApp();
  cachedDb = getFirestore(app, databaseId);
  try {
    cachedDb.settings({ ignoreUndefinedProperties: true });
  } catch (_e) {
    // ignore if already initialized with settings
  }
  return cachedDb;
}

export function getFirebaseTargetInfo(): { projectId: string; databaseId: string; emulator: boolean } {
  return resolveTargetConfig();
}
