/**
 * Motor partilhado de autenticação segura via Cloudflare Worker (e espelho local Express)
 * usando exclusivamente WebCrypto (RS256) + Firestore REST API + Firebase Identity Toolkit REST API.
 *
 * REGRAS DE SEGURANÇA:
 * - Zero Firebase Admin SDK no frontend ou no bundle do Worker.
 * - Zero segredos hardcoded: exige variáveis de ambiente/segredos configurados no servidor.
 * - Nunca devolve authEmail, Gmail, UID ou verificationState em respostas de login/recuperação.
 * - Emite Firebase Custom Token curto (5 min) contendo apenas `uid` (sem claims reservados),
 *   preservando integralmente UID original, palavra-passe, emailVerified e providerData.
 */

export const DEFAULT_FIREBASE_PROJECT_ID = 'tuned-xray-hxctm';
export const DEFAULT_FIRESTORE_DATABASE_ID = 'ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e';
export const OFFICIAL_RECOVERY_CONTINUE_URL = 'https://jsmartservices.com/?recoveryReset=1';

const PHONE_AUTH_DOMAIN = 'phone.jsmartservices.com';
const OFFICIAL_ADMIN_EMAIL = 'jfigueiredo790@gmail.com';
const OFFICIAL_ADMIN_PHONES_CANONICAL = new Set<string>(['244956011985', '244924835279']);

const ANGOLA_PHONE_STRICT_REGEX = /^\+244[0-9]{9}$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OAUTH2_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const IDENTITY_TOOLKIT_AUDIENCE = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

export const GENERIC_LOGIN_FAILURE_MESSAGE =
  'Número de telefone ou palavra-passe incorretos. Verifique os seus dados ou utilize "Esqueci a palavra-passe".';

export const GENERIC_PHONE_RECOVERY_MESSAGE =
  'Se existir uma conta com e-mail associada a este número de telefone, enviámos uma ligação segura de redefinição de palavra-passe. Caso a sua conta utilize apenas telefone, utilize o formulário de recuperação assistida.';

export const GENERIC_RATE_LIMIT_MESSAGE =
  'Demasiadas tentativas seguidas. Por segurança, aguarde alguns minutos antes de tentar novamente.';

export const WORKER_NOT_CONFIGURED_MESSAGE =
  'Autenticação segura no servidor ainda não configurada (credenciais em falta).';

export interface RateLimitKVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface WorkerFirebaseAuthEnv {
  // Opção 1 (Sem chave JSON permanente): Proxy HMAC-SHA256 para Google Cloud Run com ADC nativo
  CLOUD_RUN_AUTH_URL?: string;
  CLOUD_RUN_PROXY_SECRET?: string;
  // Opção 2 (Fallback alternativo direto no Worker): Conta de serviço via Cloudflare Secrets
  FIREBASE_SERVICE_ACCOUNT_EMAIL?: string;
  FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  FIREBASE_WEB_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_DATABASE_ID?: string;
  STRICT_WORKER_AUTH_ONLY?: string;
  AUTH_RATE_LIMIT_KV?: RateLimitKVStore;
}

export type WorkerAuthBackendMode = 'cloud_run_adc' | 'direct_service_account' | 'unconfigured';

export function isStrictWorkerAuthOnly(env: WorkerFirebaseAuthEnv): boolean {
  return (env.STRICT_WORKER_AUTH_ONLY || '').trim().toLowerCase() === 'true';
}

export interface AuthHandlerResponse {
  status: number;
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export interface RateLimitState {
  failures: number;
  windowStartMs: number;
  lockUntilMs: number;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
  cacheKey: string;
}

const memoryRateStore = new Map<string, { value: string; expiresAtMs: number }>();
const memoryReplayStore = new Map<string, number>();
let cachedOAuthToken: CachedAccessToken | null = null;
let cachedCryptoKey: { pemFingerprint: string; key: CryptoKey } | null = null;

/** Limpa caches em memória (utilizado apenas em testes unitários). */
export function __resetWorkerAuthCachesForTests(): void {
  memoryRateStore.clear();
  memoryReplayStore.clear();
  cachedOAuthToken = null;
  cachedCryptoKey = null;
}

function getDefaultMemoryStore(): RateLimitKVStore {
  return {
    async get(key: string): Promise<string | null> {
      const entry = memoryRateStore.get(key);
      if (!entry) return null;
      if (Date.now() > entry.expiresAtMs) {
        memoryRateStore.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
      const ttlMs = (options?.expirationTtl ?? 900) * 1000;
      memoryRateStore.set(key, { value, expiresAtMs: Date.now() + ttlMs });
    }
  };
}

export function normalizeAngolaPhoneServer(raw: unknown): {
  isValid: boolean;
  e164: string;
  digits: string;
  national9: string;
} {
  if (typeof raw !== 'string') {
    return { isValid: false, e164: '', digits: '', national9: '' };
  }
  const trimmed = raw.trim();
  if (ANGOLA_PHONE_STRICT_REGEX.test(trimmed)) {
    const national9 = trimmed.slice(4);
    return { isValid: true, e164: trimmed, digits: `244${national9}`, national9 };
  }
  if (/[a-zA-Z@]/.test(trimmed)) {
    return { isValid: false, e164: '', digits: '', national9: '' };
  }
  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 9) {
    return { isValid: true, e164: `+244${digits}`, digits: `244${digits}`, national9: digits };
  }
  if (digits.length === 12 && digits.startsWith('244')) {
    const national9 = digits.slice(3);
    return { isValid: true, e164: `+${digits}`, digits, national9 };
  }
  return { isValid: false, e164: '', digits: '', national9: '' };
}

export async function sha256HexWebCrypto(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computePhoneIndexIdServer(normalizedDigits: string): Promise<string> {
  const hex = await sha256HexWebCrypto(`jsmart-phone-login-v1:${normalizedDigits}`);
  return `ph_${hex}`;
}

export function phoneDigitsToSyntheticEmail(normalizedDigits: string): string {
  return `u_${normalizedDigits}@${PHONE_AUTH_DOMAIN}`;
}

export function isSyntheticAuthEmailServer(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${PHONE_AUTH_DOMAIN}`);
}

export function isSafeCloudRunAuthUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 256) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    // Bloqueia endereços locais/privados (SSRF) e permite apenas domínios oficiais Cloud Run / Cloud Functions
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ) {
      return false;
    }
    return host.endsWith('.run.app') || host.endsWith('.cloudfunctions.net');
  } catch {
    return false;
  }
}

export function isCloudRunProxyConfigured(env: WorkerFirebaseAuthEnv): boolean {
  const secret = (env.CLOUD_RUN_PROXY_SECRET || '').trim();
  return Boolean(isSafeCloudRunAuthUrl(env.CLOUD_RUN_AUTH_URL) && secret.length >= 16);
}

export function isDirectServiceAccountConfigured(env: WorkerFirebaseAuthEnv): boolean {
  const email = (env.FIREBASE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const privateKey = (env.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  const webApiKey = (env.FIREBASE_WEB_API_KEY || '').trim();
  return Boolean(
    email &&
    email.includes('@') &&
    privateKey &&
    privateKey.includes('PRIVATE KEY') &&
    webApiKey
  );
}

export function getWorkerAuthBackendMode(env: WorkerFirebaseAuthEnv): WorkerAuthBackendMode {
  if (isCloudRunProxyConfigured(env)) return 'cloud_run_adc';
  if (isDirectServiceAccountConfigured(env)) return 'direct_service_account';
  return 'unconfigured';
}

export function isWorkerAuthConfigured(env: WorkerFirebaseAuthEnv): boolean {
  return getWorkerAuthBackendMode(env) !== 'unconfigured';
}

export async function signCloudRunProxyRequest(params: {
  secret: string;
  timestamp: string;
  requestId: string;
  rawBody: string;
}): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(params.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    enc.encode(`${params.timestamp}.${params.requestId}.${params.rawBody}`)
  );
  return Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function forwardSignedRequestToCloudRun(params: {
  path: '/internal/v1/auth/login' | '/internal/v1/auth/recovery/by-phone';
  payload: Record<string, unknown>;
  requestId: string;
  env: WorkerFirebaseAuthEnv;
  fetchFn: typeof fetch;
  nowMs: number;
}): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const baseUrl = (params.env.CLOUD_RUN_AUTH_URL || '').trim().replace(/\/+$/, '');
  const secret = (params.env.CLOUD_RUN_PROXY_SECRET || '').trim();
  const rawBody = JSON.stringify(params.payload);
  const timestamp = String(Math.floor(params.nowMs / 1000));
  const signature = await signCloudRunProxyRequest({
    secret,
    timestamp,
    requestId: params.requestId,
    rawBody
  });

  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(10_000)
      : undefined;

  const resp = await params.fetchFn(`${baseUrl}${params.path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-JSmart-Timestamp': timestamp,
      'X-JSmart-Request-Id': params.requestId,
      'X-JSmart-Signature': signature
    },
    body: rawBody,
    ...(signal ? { signal } : {})
  });

  const data = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: resp.ok, status: resp.status, data };
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToPkcs8ArrayBuffer(rawPem: string): ArrayBuffer {
  const normalizedPem = rawPem.replace(/\\n/g, '\n').trim();
  const base64Body = normalizedPem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(base64Body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function importServiceAccountPrivateKey(rawPem: string): Promise<CryptoKey> {
  const fingerprint = await sha256HexWebCrypto(rawPem);
  if (cachedCryptoKey && cachedCryptoKey.pemFingerprint === fingerprint) {
    return cachedCryptoKey.key;
  }
  const keyData = pemToPkcs8ArrayBuffer(rawPem);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  cachedCryptoKey = { pemFingerprint: fingerprint, key: cryptoKey };
  return cryptoKey;
}

export async function signJwtRs256(
  payload: Record<string, unknown>,
  rawPrivateKeyPem: string
): Promise<string> {
  const headerSegment = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const payloadSegment = base64UrlEncodeJson(payload);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const cryptoKey = await importServiceAccountPrivateKey(rawPrivateKeyPem);
  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const signatureSegment = base64UrlEncodeBytes(new Uint8Array(signatureBuffer));
  return `${signingInput}.${signatureSegment}`;
}

/**
 * Emite um Firebase Custom Token curto (5 minutos) apenas com `uid` (sem claims extras/reservados),
 * preservando integralmente UID original, email, email_verified e providerData no Firebase Auth.
 */
export async function mintFirebaseCustomToken(params: {
  uid: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
  nowSeconds?: number;
}): Promise<string> {
  const cleanUid = (params.uid || '').trim();
  if (!cleanUid || cleanUid.length > 128 || /\s/.test(cleanUid)) {
    throw new Error('INVALID_CUSTOM_TOKEN_UID');
  }
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + 300; // 5 minutos (máximo Firebase = 3600s)
  return signJwtRs256(
    {
      iss: params.serviceAccountEmail,
      sub: params.serviceAccountEmail,
      aud: IDENTITY_TOOLKIT_AUDIENCE,
      iat,
      exp,
      uid: cleanUid
    },
    params.privateKeyPem
  );
}

async function getGoogleFirestoreAccessToken(
  env: WorkerFirebaseAuthEnv,
  fetchFn: typeof fetch
): Promise<string> {
  const saEmail = (env.FIREBASE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (env.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  const nowMs = Date.now();
  const keyFingerprint = await sha256HexWebCrypto(saKey);
  const cacheKey = `${saEmail}:${keyFingerprint}`;

  if (cachedOAuthToken && cachedOAuthToken.cacheKey === cacheKey && cachedOAuthToken.expiresAtMs > nowMs + 60_000) {
    return cachedOAuthToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const assertion = await signJwtRs256(
    {
      iss: saEmail,
      sub: saEmail,
      aud: OAUTH2_TOKEN_URL,
      scope: FIRESTORE_SCOPE,
      iat: nowSec,
      exp: nowSec + 3600
    },
    saKey
  );

  const formBody = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion
  });

  const resp = await fetchFn(OAUTH2_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody.toString()
  });

  if (!resp.ok) {
    throw new Error(`OAUTH2_TOKEN_EXCHANGE_FAILED:${resp.status}`);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data?.access_token) {
    throw new Error('OAUTH2_TOKEN_MISSING');
  }

  const ttlMs = Math.max(300, Math.min(3500, Number(data.expires_in) || 3000)) * 1000;
  cachedOAuthToken = {
    accessToken: data.access_token,
    expiresAtMs: nowMs + ttlMs,
    cacheKey
  };
  return data.access_token;
}

export interface ServerPhoneIndexDoc {
  exists: boolean;
  uid?: string;
  authEmail?: string;
  authMode?: string;
  verificationState?: string;
}

/**
 * Consulta privadamente `phone_login_index/{phoneHash}` via Cloud Firestore REST API
 * na base de dados nomeada `ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e`.
 */
export async function fetchPhoneLoginIndexDocServer(params: {
  phoneIndexId: string;
  env: WorkerFirebaseAuthEnv;
  fetchFn: typeof fetch;
}): Promise<ServerPhoneIndexDoc> {
  const projectId = (params.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const databaseId = (params.env.FIREBASE_DATABASE_ID || DEFAULT_FIRESTORE_DATABASE_ID).trim();
  const accessToken = await getGoogleFirestoreAccessToken(params.env, params.fetchFn);

  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/phone_login_index/${encodeURIComponent(params.phoneIndexId)}`;

  const resp = await params.fetchFn(docUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });

  if (resp.status === 404) {
    return { exists: false };
  }
  if (!resp.ok) {
    throw new Error(`FIRESTORE_REST_READ_FAILED:${resp.status}`);
  }

  const json = (await resp.json()) as {
    fields?: Record<string, { stringValue?: string }>;
  };
  const fields = json?.fields || {};
  return {
    exists: true,
    uid: fields.uid?.stringValue,
    authEmail: fields.authEmail?.stringValue?.trim().toLowerCase(),
    authMode: fields.authMode?.stringValue,
    verificationState: fields.verificationState?.stringValue
  };
}

export function buildOrderedCandidateAuthEmails(params: {
  normalizedDigits: string;
  indexDoc: ServerPhoneIndexDoc;
  legacyEmail?: string;
}): string[] {
  const candidates: string[] = [];
  const add = (candidate?: string | null) => {
    const clean = (candidate || '').trim().toLowerCase();
    if (clean && clean.length <= 200 && SIMPLE_EMAIL_REGEX.test(clean) && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  if (params.legacyEmail && !isSyntheticAuthEmailServer(params.legacyEmail)) {
    add(params.legacyEmail);
  }
  if (params.indexDoc.exists && params.indexDoc.authEmail) {
    add(params.indexDoc.authEmail);
  }
  add(phoneDigitsToSyntheticEmail(params.normalizedDigits));
  if (OFFICIAL_ADMIN_PHONES_CANONICAL.has(params.normalizedDigits)) {
    add(OFFICIAL_ADMIN_EMAIL);
  }
  return candidates;
}

interface IdentityToolkitSignInResult {
  ok: boolean;
  uid?: string;
  errorCode?: string;
}

async function verifyPasswordWithIdentityToolkit(params: {
  email: string;
  password: string;
  webApiKey: string;
  fetchFn: typeof fetch;
}): Promise<IdentityToolkitSignInResult> {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(params.webApiKey)}`;
  const resp = await params.fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: params.email,
      password: params.password,
      returnSecureToken: true
    })
  });

  const data = (await resp.json().catch(() => null)) as {
    localId?: string;
    error?: { message?: string };
  } | null;

  if (resp.ok && data?.localId) {
    return { ok: true, uid: data.localId };
  }

  const rawErr = (data?.error?.message || '').split(':')[0].trim();
  return { ok: false, errorCode: rawErr || `HTTP_${resp.status}` };
}

async function sendPasswordResetViaIdentityToolkit(params: {
  email: string;
  webApiKey: string;
  continueUrl?: string;
  fetchFn: typeof fetch;
}): Promise<{ ok: boolean; errorCode?: string }> {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(params.webApiKey)}`;
  const payload: Record<string, unknown> = {
    requestType: 'PASSWORD_RESET',
    email: params.email
  };
  if (params.continueUrl) {
    payload.continueUrl = params.continueUrl;
  }

  const resp = await params.fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (resp.ok) return { ok: true };
  const data = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
  const errorCode = (data?.error?.message || '').split(':')[0].trim();
  return { ok: false, errorCode: errorCode || `HTTP_${resp.status}` };
}

/**
 * Calcula o bloqueio progressivo (segundos) com base nas falhas acumuladas na janela de 15 min:
 * - 5..7 falhas -> 120s (2 min)
 * - 8..11 falhas -> 600s (10 min)
 * - 12+ falhas -> 1800s (30 min)
 */
export function computeProgressiveLockoutSeconds(failures: number): number {
  if (failures >= 12) return 1800;
  if (failures >= 8) return 600;
  if (failures >= 5) return 120;
  return 0;
}

const LOGIN_RATE_WINDOW_MS = 15 * 60_000;
const IP_BURST_MAX_ATTEMPTS = 20;
const RECOVERY_WINDOW_MS = 15 * 60_000;
const RECOVERY_MAX_ATTEMPTS = 5;
const REPLAY_TTL_MS = 60_000;

async function readRateState(store: RateLimitKVStore, key: string, nowMs: number, windowMs: number): Promise<RateLimitState> {
  try {
    const raw = await store.get(key);
    if (!raw) return { failures: 0, windowStartMs: nowMs, lockUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<RateLimitState>;
    const windowStartMs = typeof parsed.windowStartMs === 'number' ? parsed.windowStartMs : nowMs;
    const lockUntilMs = typeof parsed.lockUntilMs === 'number' ? parsed.lockUntilMs : 0;
    const failures = typeof parsed.failures === 'number' ? parsed.failures : 0;
    if (nowMs - windowStartMs > windowMs && nowMs > lockUntilMs) {
      return { failures: 0, windowStartMs: nowMs, lockUntilMs: 0 };
    }
    return { failures, windowStartMs, lockUntilMs };
  } catch {
    return { failures: 0, windowStartMs: nowMs, lockUntilMs: 0 };
  }
}

async function writeRateState(store: RateLimitKVStore, key: string, state: RateLimitState, ttlSeconds: number): Promise<void> {
  try {
    await store.put(key, JSON.stringify(state), { expirationTtl: Math.max(60, ttlSeconds) });
  } catch {
    // Nunca interrompe fluxo legítimo por falha transitória de escrita de KV
  }
}

async function checkAndMarkReplayNonce(store: RateLimitKVStore, requestId: string | undefined, nowMs: number): Promise<boolean> {
  const cleanId = (requestId || '').trim();
  if (!cleanId || cleanId.length < 8 || cleanId.length > 128) return true; // nonce opcional
  const key = `replay:${cleanId}`;
  try {
    const existing = await store.get(key);
    if (existing) return false;
    await store.put(key, String(nowMs), { expirationTtl: Math.ceil(REPLAY_TTL_MS / 1000) });
  } catch {
    if (memoryReplayStore.has(key) && (memoryReplayStore.get(key) || 0) > nowMs) {
      return false;
    }
    memoryReplayStore.set(key, nowMs + REPLAY_TTL_MS);
  }
  return true;
}

export async function handleWorkerPhoneLogin(params: {
  body: unknown;
  clientIp: string;
  requestId?: string;
  env: WorkerFirebaseAuthEnv;
  fetchFn?: typeof fetch;
  nowMs?: number;
}): Promise<AuthHandlerResponse> {
  const fetchFn = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();

  if (!isWorkerAuthConfigured(params.env)) {
    const strictMode = isStrictWorkerAuthOnly(params.env);
    return {
      status: 503,
      body: {
        success: false,
        code: strictMode ? 'WORKER_AUTH_STRICT_UNAVAILABLE' : 'WORKER_AUTH_NOT_CONFIGURED',
        message: strictMode
          ? 'Serviço de autenticação segura temporariamente indisponível. Tente novamente em instantes.'
          : WORKER_NOT_CONFIGURED_MESSAGE
      }
    };
  }

  const store = params.env.AUTH_RATE_LIMIT_KV ?? getDefaultMemoryStore();

  const replayOk = await checkAndMarkReplayNonce(store, params.requestId, nowMs);
  if (!replayOk) {
    return {
      status: 409,
      body: {
        success: false,
        code: 'DUPLICATE_REQUEST',
        message: 'Pedido duplicado detetado. Aguarde um instante e tente novamente.'
      }
    };
  }

  const rawBody = (params.body && typeof params.body === 'object' ? params.body : {}) as Record<string, unknown>;
  const parsedPhone = normalizeAngolaPhoneServer(rawBody.phone);
  const password = typeof rawBody.password === 'string' ? rawBody.password.trim() : '';
  const legacyEmail = typeof rawBody.legacyEmail === 'string' ? rawBody.legacyEmail.trim().toLowerCase() : undefined;

  if (!parsedPhone.isValid) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Introduza um número de telefone válido de Angola.'
      }
    };
  }

  if (!password || password.length < 6 || password.length > 128) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Palavra-passe inválida. Introduza a palavra-passe (mínimo 6 caracteres) da sua conta.'
      }
    };
  }

  const [ipHash, phoneIndexId] = await Promise.all([
    sha256HexWebCrypto(`ip:${params.clientIp || 'unknown'}`),
    computePhoneIndexIdServer(parsedPhone.digits)
  ]);

  const ipKey = `rl:login:ip:${ipHash}`;
  const phoneKey = `rl:login:ph:${phoneIndexId}`;

  const [ipState, phoneState] = await Promise.all([
    readRateState(store, ipKey, nowMs, LOGIN_RATE_WINDOW_MS),
    readRateState(store, phoneKey, nowMs, LOGIN_RATE_WINDOW_MS)
  ]);

  if (ipState.lockUntilMs > nowMs || phoneState.lockUntilMs > nowMs) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((Math.max(ipState.lockUntilMs, phoneState.lockUntilMs) - nowMs) / 1000)
    );
    return {
      status: 429,
      retryAfterSeconds,
      body: {
        success: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
        message: GENERIC_RATE_LIMIT_MESSAGE
      }
    };
  }

  // 0. Modo prioritário (Alternativa 1 — Sem chave JSON permanente):
  //    Encaminha pedido assinado via HMAC-SHA256 para o microserviço Google Cloud Run com ADC nativo.
  if (isCloudRunProxyConfigured(params.env)) {
    const proxyRequestId =
      (params.requestId && params.requestId.trim().length >= 8 ? params.requestId.trim() : null) ||
      `cr_${nowMs}_${await sha256HexWebCrypto(`${phoneIndexId}:${nowMs}:${Math.random()}`).then((h) => h.slice(0, 16))}`;
    try {
      const upstream = await forwardSignedRequestToCloudRun({
        path: '/internal/v1/auth/login',
        payload: {
          phone: parsedPhone.e164,
          password,
          ...(legacyEmail ? { legacyEmail } : {})
        },
        requestId: proxyRequestId,
        env: params.env,
        fetchFn,
        nowMs
      });

      if (upstream.ok && upstream.data?.success === true && typeof upstream.data?.customToken === 'string') {
        await writeRateState(store, phoneKey, { failures: 0, windowStartMs: nowMs, lockUntilMs: 0 }, 60);
        return {
          status: 200,
          body: {
            success: true,
            customToken: upstream.data.customToken
          }
        };
      }

      if (upstream.data?.providerDisabled === true) {
        return {
          status: 503,
          body: {
            success: false,
            providerDisabled: true,
            message: 'O início de sessão por telefone e palavra-passe está temporariamente desativado na configuração do Firebase Authentication.'
          }
        };
      }

      if (upstream.status === 403 && upstream.data?.code === 'USER_DISABLED') {
        return {
          status: 403,
          body: {
            success: false,
            code: 'USER_DISABLED',
            message: 'Esta conta foi desativada. Contacte o suporte da J Smart Services (+244 956 011 985).'
          }
        };
      }

      if (upstream.status === 401 || upstream.status === 429) {
        const nextPhoneFailures = phoneState.failures + 1;
        const phoneLockSec = computeProgressiveLockoutSeconds(nextPhoneFailures);
        const nextPhoneState: RateLimitState = {
          failures: nextPhoneFailures,
          windowStartMs: phoneState.windowStartMs,
          lockUntilMs: phoneLockSec > 0 ? nowMs + phoneLockSec * 1000 : 0
        };
        const nextIpFailures = ipState.failures + 1;
        const ipLockSec =
          nextIpFailures >= IP_BURST_MAX_ATTEMPTS
            ? 900
            : computeProgressiveLockoutSeconds(Math.floor(nextIpFailures / 2));
        const nextIpState: RateLimitState = {
          failures: nextIpFailures,
          windowStartMs: ipState.windowStartMs,
          lockUntilMs: ipLockSec > 0 ? nowMs + ipLockSec * 1000 : 0
        };
        await Promise.all([
          writeRateState(store, phoneKey, nextPhoneState, Math.max(900, phoneLockSec + 60)),
          writeRateState(store, ipKey, nextIpState, Math.max(900, ipLockSec + 60))
        ]);

        if (upstream.status === 429) {
          return {
            status: 429,
            retryAfterSeconds: 300,
            body: {
              success: false,
              code: 'TOO_MANY_ATTEMPTS',
              retryAfterSeconds: 300,
              message: GENERIC_RATE_LIMIT_MESSAGE
            }
          };
        }

        return {
          status: 401,
          body: {
            success: false,
            code: 'INVALID_CREDENTIALS',
            message: GENERIC_LOGIN_FAILURE_MESSAGE
          }
        };
      }

      return {
        status: 503,
        body: {
          success: false,
          code: 'AUTH_BACKEND_TEMPORARILY_UNAVAILABLE',
          message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.'
        }
      };
    } catch {
      return {
        status: 503,
        body: {
          success: false,
          code: 'AUTH_BACKEND_TEMPORARILY_UNAVAILABLE',
          message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.'
        }
      };
    }
  }

  // 1. Consulta privada do phone_login_index no Firestore REST API (nunca exposta ao cliente)
  let indexDoc: ServerPhoneIndexDoc = { exists: false };
  try {
    indexDoc = await fetchPhoneLoginIndexDocServer({
      phoneIndexId,
      env: params.env,
      fetchFn
    });
  } catch {
    return {
      status: 503,
      body: {
        success: false,
        code: 'AUTH_BACKEND_TEMPORARILY_UNAVAILABLE',
        message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.'
      }
    };
  }

  // 2. Resolução de candidatos compatível com todas as contas (antigas, novas, duplas, admins)
  const candidates = buildOrderedCandidateAuthEmails({
    normalizedDigits: parsedPhone.digits,
    indexDoc,
    legacyEmail
  });

  const webApiKey = (params.env.FIREBASE_WEB_API_KEY || '').trim();
  let verifiedUid: string | null = null;
  let userDisabled = false;
  let firebaseTooManyAttempts = false;
  let providerDisabled = false;

  for (let i = 0; i < candidates.length; i += 1) {
    const result = await verifyPasswordWithIdentityToolkit({
      email: candidates[i],
      password,
      webApiKey,
      fetchFn
    });

    if (result.ok && result.uid) {
      verifiedUid = result.uid;
      break;
    }

    if (result.errorCode === 'USER_DISABLED') {
      userDisabled = true;
      break;
    }
    if (result.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
      firebaseTooManyAttempts = true;
      break;
    }
    if (result.errorCode === 'OPERATION_NOT_ALLOWED') {
      providerDisabled = true;
      break;
    }
    // Se já temos mapeamento no índice (para contas não Super Admin) e a palavra-passe falhou explicitamente,
    // evita tentativas redundantes contra sintético. Telefones oficiais de Super Admin testam sempre OFFICIAL_ADMIN_EMAIL.
    if (
      indexDoc.exists &&
      indexDoc.authEmail &&
      i === 0 &&
      !legacyEmail &&
      !OFFICIAL_ADMIN_PHONES_CANONICAL.has(parsedPhone.digits) &&
      result.errorCode === 'INVALID_PASSWORD'
    ) {
      break;
    }
  }

  if (providerDisabled) {
    return {
      status: 503,
      body: {
        success: false,
        providerDisabled: true,
        message: 'O início de sessão por telefone e palavra-passe está temporariamente desativado na configuração do Firebase Authentication.'
      }
    };
  }

  if (userDisabled) {
    return {
      status: 403,
      body: {
        success: false,
        code: 'USER_DISABLED',
        message: 'Esta conta foi desativada. Contacte o suporte da J Smart Services (+244 956 011 985).'
      }
    };
  }

  if (!verifiedUid) {
    const nextPhoneFailures = phoneState.failures + 1;
    const phoneLockSec = computeProgressiveLockoutSeconds(nextPhoneFailures);
    const nextPhoneState: RateLimitState = {
      failures: nextPhoneFailures,
      windowStartMs: phoneState.windowStartMs,
      lockUntilMs: phoneLockSec > 0 ? nowMs + phoneLockSec * 1000 : 0
    };

    const nextIpFailures = ipState.failures + 1;
    const ipLockSec =
      nextIpFailures >= IP_BURST_MAX_ATTEMPTS
        ? 900
        : computeProgressiveLockoutSeconds(Math.floor(nextIpFailures / 2));
    const nextIpState: RateLimitState = {
      failures: nextIpFailures,
      windowStartMs: ipState.windowStartMs,
      lockUntilMs: ipLockSec > 0 ? nowMs + ipLockSec * 1000 : 0
    };

    await Promise.all([
      writeRateState(store, phoneKey, nextPhoneState, Math.max(900, phoneLockSec + 60)),
      writeRateState(store, ipKey, nextIpState, Math.max(900, ipLockSec + 60))
    ]);

    if (firebaseTooManyAttempts) {
      return {
        status: 429,
        retryAfterSeconds: 300,
        body: {
          success: false,
          code: 'TOO_MANY_ATTEMPTS',
          retryAfterSeconds: 300,
          message: GENERIC_RATE_LIMIT_MESSAGE
        }
      };
    }

    // Anti-enumeração absoluta: mesma resposta HTTP 401 e mesma mensagem quer o número exista ou não
    return {
      status: 401,
      body: {
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: GENERIC_LOGIN_FAILURE_MESSAGE
      }
    };
  }

  // Sucesso: limpa contador de falhas do telefone e emite Custom Token curto apenas com `uid`
  await writeRateState(store, phoneKey, { failures: 0, windowStartMs: nowMs, lockUntilMs: 0 }, 60);

  try {
    const customToken = await mintFirebaseCustomToken({
      uid: verifiedUid,
      serviceAccountEmail: (params.env.FIREBASE_SERVICE_ACCOUNT_EMAIL || '').trim(),
      privateKeyPem: (params.env.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim(),
      nowSeconds: Math.floor(nowMs / 1000)
    });

    return {
      status: 200,
      body: {
        success: true,
        customToken
      }
    };
  } catch {
    return {
      status: 500,
      body: {
        success: false,
        code: 'TOKEN_MINT_FAILED',
        message: 'Não foi possível concluir a autenticação segura neste momento. Tente novamente em instantes.'
      }
    };
  }
}

export async function handleWorkerPhoneRecovery(params: {
  body: unknown;
  clientIp: string;
  requestId?: string;
  env: WorkerFirebaseAuthEnv;
  fetchFn?: typeof fetch;
  nowMs?: number;
}): Promise<AuthHandlerResponse> {
  const fetchFn = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();

  if (!isWorkerAuthConfigured(params.env)) {
    const strictMode = isStrictWorkerAuthOnly(params.env);
    return {
      status: 503,
      body: {
        success: false,
        code: strictMode ? 'WORKER_AUTH_STRICT_UNAVAILABLE' : 'WORKER_AUTH_NOT_CONFIGURED',
        message: strictMode
          ? 'Serviço de recuperação segura temporariamente indisponível. Tente novamente em instantes.'
          : WORKER_NOT_CONFIGURED_MESSAGE
      }
    };
  }

  const store = params.env.AUTH_RATE_LIMIT_KV ?? getDefaultMemoryStore();
  const replayOk = await checkAndMarkReplayNonce(store, params.requestId, nowMs);
  if (!replayOk) {
    return {
      status: 409,
      body: {
        success: false,
        code: 'DUPLICATE_REQUEST',
        message: 'Pedido duplicado detetado. Aguarde um instante e tente novamente.'
      }
    };
  }

  const rawBody = (params.body && typeof params.body === 'object' ? params.body : {}) as Record<string, unknown>;
  const parsedPhone = normalizeAngolaPhoneServer(rawBody.phone);
  if (!parsedPhone.isValid) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Introduza um número de telefone válido de Angola.'
      }
    };
  }

  const [ipHash, phoneIndexId] = await Promise.all([
    sha256HexWebCrypto(`ip:${params.clientIp || 'unknown'}`),
    computePhoneIndexIdServer(parsedPhone.digits)
  ]);

  const ipKey = `rl:rec:ip:${ipHash}`;
  const phoneKey = `rl:rec:ph:${phoneIndexId}`;
  const [ipState, phoneState] = await Promise.all([
    readRateState(store, ipKey, nowMs, RECOVERY_WINDOW_MS),
    readRateState(store, phoneKey, nowMs, RECOVERY_WINDOW_MS)
  ]);

  if (ipState.failures >= RECOVERY_MAX_ATTEMPTS || phoneState.failures >= RECOVERY_MAX_ATTEMPTS) {
    return {
      status: 429,
      retryAfterSeconds: 900,
      body: {
        success: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds: 900,
        message: 'Demasiadas tentativas de recuperação. Por segurança, aguarde 15 minutos antes de tentar novamente.'
      }
    };
  }

  await Promise.all([
    writeRateState(store, ipKey, { failures: ipState.failures + 1, windowStartMs: ipState.windowStartMs, lockUntilMs: 0 }, 900),
    writeRateState(store, phoneKey, { failures: phoneState.failures + 1, windowStartMs: phoneState.windowStartMs, lockUntilMs: 0 }, 900)
  ]);

  // Modo prioritário (Alternativa 1 — Cloud Run + ADC sem chave JSON permanente)
  if (isCloudRunProxyConfigured(params.env)) {
    const proxyRequestId =
      (params.requestId && params.requestId.trim().length >= 8 ? params.requestId.trim() : null) ||
      `cr_rec_${nowMs}_${await sha256HexWebCrypto(`${phoneIndexId}:${nowMs}:${Math.random()}`).then((h) => h.slice(0, 16))}`;
    try {
      const upstream = await forwardSignedRequestToCloudRun({
        path: '/internal/v1/auth/recovery/by-phone',
        payload: { phone: parsedPhone.e164 },
        requestId: proxyRequestId,
        env: params.env,
        fetchFn,
        nowMs
      });

      if (!upstream.ok && upstream.status >= 500) {
        return {
          status: 503,
          body: {
            success: false,
            code: 'RECOVERY_BACKEND_UNAVAILABLE',
            message: 'Não foi possível processar o pedido de recuperação neste momento. Tente novamente em instantes.'
          }
        };
      }

      // Resposta SEMPRE genérica e idêntica (nunca expõe Gmail nem estado da conta)
      return {
        status: 200,
        body: {
          success: true,
          message: GENERIC_PHONE_RECOVERY_MESSAGE
        }
      };
    } catch {
      return {
        status: 503,
        body: {
          success: false,
          code: 'RECOVERY_BACKEND_UNAVAILABLE',
          message: 'Não foi possível processar o pedido de recuperação neste momento. Tente novamente em instantes.'
        }
      };
    }
  }

  let targetRealEmail: string | null = null;
  if (OFFICIAL_ADMIN_PHONES_CANONICAL.has(parsedPhone.digits)) {
    targetRealEmail = OFFICIAL_ADMIN_EMAIL;
  } else {
    try {
      const indexDoc = await fetchPhoneLoginIndexDocServer({
        phoneIndexId,
        env: params.env,
        fetchFn
      });
      if (indexDoc.exists && indexDoc.authEmail && !isSyntheticAuthEmailServer(indexDoc.authEmail)) {
        targetRealEmail = indexDoc.authEmail;
      }
    } catch {
      return {
        status: 503,
        body: {
          success: false,
          code: 'RECOVERY_BACKEND_UNAVAILABLE',
          message: 'Não foi possível processar o pedido de recuperação neste momento. Tente novamente em instantes.'
        }
      };
    }
  }

  if (targetRealEmail) {
    const webApiKey = (params.env.FIREBASE_WEB_API_KEY || '').trim();
    const firstTry = await sendPasswordResetViaIdentityToolkit({
      email: targetRealEmail,
      webApiKey,
      continueUrl: OFFICIAL_RECOVERY_CONTINUE_URL,
      fetchFn
    });
    if (
      !firstTry.ok &&
      (firstTry.errorCode === 'INVALID_CONTINUE_URI' ||
        firstTry.errorCode === 'UNAUTHORIZED_DOMAIN' ||
        firstTry.errorCode === 'MISSING_CONTINUE_URI')
    ) {
      await sendPasswordResetViaIdentityToolkit({
        email: targetRealEmail,
        webApiKey,
        fetchFn
      });
    }
  }

  // Resposta SEMPRE genérica e idêntica (nunca expõe Gmail nem se o telefone existe ou tem e-mail)
  return {
    status: 200,
    body: {
      success: true,
      message: GENERIC_PHONE_RECOVERY_MESSAGE
    }
  };
}
