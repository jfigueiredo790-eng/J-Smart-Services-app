import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  DEFAULT_FIREBASE_PROJECT_ID,
  DEFAULT_FIRESTORE_DATABASE_ID,
  type CloudRunPhoneIndexDoc
} from './authCore.js';

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;

/**
 * Inicializa o Firebase Admin SDK usando EXCLUSIVAMENTE Application Default Credentials (ADC)
 * nativas do Google Cloud Run — ZERO ficheiros de chave privada JSON.
 *
 * IMPORTANTE:
 * - Passa `projectId` em `initializeApp({ projectId })` (singleton protegido).
 * - Passa o ID da base de dados nomeada como 2.º argumento em `getFirestore(app, databaseId)`.
 */
export function getFirebaseAdminAdc(): { app: App; db: Firestore } {
  const projectId = (process.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const databaseId = (process.env.FIREBASE_DATABASE_ID || DEFAULT_FIRESTORE_DATABASE_ID).trim();

  if (!cachedApp) {
    cachedApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  }
  if (!cachedDb) {
    cachedDb =
      databaseId && databaseId !== '(default)'
        ? getFirestore(cachedApp, databaseId)
        : getFirestore(cachedApp);
  }
  return { app: cachedApp, db: cachedDb };
}

/**
 * Leitura estritamente só de leitura de `phone_login_index/{ph_<sha256>}` via ADC.
 * Nunca escreve, cria, modifica nem elimina qualquer documento ou conta real.
 */
export async function readPhoneIndexViaAdc(phoneIndexId: string): Promise<CloudRunPhoneIndexDoc> {
  const { db } = getFirebaseAdminAdc();
  const snap = await db.collection('phone_login_index').doc(phoneIndexId).get();
  if (!snap.exists) {
    return { exists: false };
  }
  const data = (snap.data() || {}) as Record<string, unknown>;
  return {
    exists: true,
    uid: typeof data.uid === 'string' ? data.uid : undefined,
    authEmail: typeof data.authEmail === 'string' ? data.authEmail.trim().toLowerCase() : undefined,
    authMode: typeof data.authMode === 'string' ? data.authMode : undefined,
    verificationState: typeof data.verificationState === 'string' ? data.verificationState : undefined
  };
}

/**
 * Emite um Firebase Custom Token apenas com o `uid` original (sem claims adicionais/reservados)
 * usando ADC + IAM Credentials API (`signBlob`) nativa do Cloud Run — sem chave JSON permanente.
 */
export async function mintCustomTokenViaAdc(uid: string): Promise<string> {
  const { app } = getFirebaseAdminAdc();
  return getAuth(app).createCustomToken(uid);
}
