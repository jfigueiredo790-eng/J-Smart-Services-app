import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const DEFAULT_FIREBASE_PROJECT_ID = 'tuned-xray-hxctm';
export const DEFAULT_FIRESTORE_DATABASE_ID = 'ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e';
export const OFFICIAL_RECOVERY_CONTINUE_URL = 'https://jsmartservices.com/?recoveryReset=1';

const PHONE_AUTH_DOMAIN = 'phone.jsmartservices.com';
const OFFICIAL_ADMIN_EMAIL = 'jfigueiredo790@gmail.com';
const OFFICIAL_ADMIN_PHONES_CANONICAL = new Set<string>(['244956011985', '244924835279']);

const ANGOLA_PHONE_STRICT_REGEX = /^\+244[0-9]{9}$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_TIMESTAMP_SKEW_SECONDS = 60;
const REPLAY_CACHE_TTL_MS = 120_000;

export const GENERIC_LOGIN_FAILURE_MESSAGE =
  'Número de telefone ou palavra-passe incorretos. Verifique os seus dados ou utilize "Esqueci a palavra-passe".';

export const GENERIC_PHONE_RECOVERY_MESSAGE =
  'Se existir uma conta com e-mail associada a este número de telefone, enviámos uma ligação segura de redefinição de palavra-passe. Caso a sua conta utilize apenas telefone, utilize o formulário de recuperação assistida.';

export interface CloudRunPhoneIndexDoc {
  exists: boolean;
  uid?: string;
  authEmail?: string;
  authMode?: string;
  verificationState?: string;
}

export interface CloudRunAuthDeps {
  readPhoneIndex: (phoneIndexId: string) => Promise<CloudRunPhoneIndexDoc>;
  createCustomToken: (uid: string) => Promise<string>;
  webApiKey: string;
  fetchFn?: typeof fetch;
}

export interface CloudRunHandlerResponse {
  status: number;
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
}

const replayNonces = new Map<string, number>();

export function __resetCloudRunReplayCacheForTests(): void {
  replayNonces.clear();
}

const MAX_REPLAY_CACHE_ENTRIES = 5000;

function pruneReplayCache(nowMs: number): void {
  if (replayNonces.size < 500) return;
  for (const [key, exp] of replayNonces.entries()) {
    if (exp <= nowMs) replayNonces.delete(key);
  }
  if (replayNonces.size >= MAX_REPLAY_CACHE_ENTRIES) {
    const excess = replayNonces.size - MAX_REPLAY_CACHE_ENTRIES + 1;
    let removed = 0;
    for (const key of replayNonces.keys()) {
      replayNonces.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function computeHmacSignatureHex(params: {
  secret: string;
  timestamp: string;
  requestId: string;
  rawBody: string;
}): string {
  return createHmac('sha256', params.secret)
    .update(`${params.timestamp}.${params.requestId}.${params.rawBody}`)
    .digest('hex');
}

export function verifyCloudRunProxyRequest(params: {
  proxySecret: string;
  timestampHeader?: string;
  requestIdHeader?: string;
  signatureHeader?: string;
  rawBody: string;
  nowMs?: number;
}): { ok: true } | { ok: false; code: string } {
  const secret = (params.proxySecret || '').trim();
  if (!secret || secret.length < 16) {
    return { ok: false, code: 'PROXY_SECRET_NOT_CONFIGURED' };
  }

  const tsStr = (params.timestampHeader || '').trim();
  const reqId = (params.requestIdHeader || '').trim();
  const providedSig = (params.signatureHeader || '').trim().toLowerCase();

  if (!tsStr || !/^\d{9,12}$/.test(tsStr)) {
    return { ok: false, code: 'INVALID_TIMESTAMP' };
  }
  if (!reqId || reqId.length < 8 || reqId.length > 128) {
    return { ok: false, code: 'INVALID_REQUEST_ID' };
  }
  if (!providedSig || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return { ok: false, code: 'INVALID_SIGNATURE_FORMAT' };
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const tsSec = Number(tsStr);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > MAX_TIMESTAMP_SKEW_SECONDS) {
    return { ok: false, code: 'TIMESTAMP_OUT_OF_WINDOW' };
  }

  const expectedSig = computeHmacSignatureHex({
    secret,
    timestamp: tsStr,
    requestId: reqId,
    rawBody: params.rawBody
  });

  const a = Buffer.from(providedSig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, code: 'SIGNATURE_MISMATCH' };
  }

  pruneReplayCache(nowMs);
  const existingExp = replayNonces.get(reqId);
  if (existingExp && existingExp > nowMs) {
    return { ok: false, code: 'REPLAY_DETECTED' };
  }
  replayNonces.set(reqId, nowMs + REPLAY_CACHE_TTL_MS);

  return { ok: true };
}

export function normalizeAngolaPhoneCloudRun(raw: unknown): {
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

export function computePhoneIndexIdCloudRun(normalizedDigits: string): string {
  const hex = createHash('sha256')
    .update(`jsmart-phone-login-v1:${normalizedDigits}`)
    .digest('hex');
  return `ph_${hex}`;
}

export function phoneDigitsToSyntheticEmailCloudRun(normalizedDigits: string): string {
  return `u_${normalizedDigits}@${PHONE_AUTH_DOMAIN}`;
}

export function isSyntheticAuthEmailCloudRun(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${PHONE_AUTH_DOMAIN}`);
}

export function buildOrderedCandidateEmailsCloudRun(params: {
  normalizedDigits: string;
  indexDoc: CloudRunPhoneIndexDoc;
  legacyEmail?: string;
}): string[] {
  const candidates: string[] = [];
  const add = (candidate?: string | null) => {
    const clean = (candidate || '').trim().toLowerCase();
    if (clean && clean.length <= 200 && SIMPLE_EMAIL_REGEX.test(clean) && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  if (params.legacyEmail && !isSyntheticAuthEmailCloudRun(params.legacyEmail)) {
    add(params.legacyEmail);
  }
  if (params.indexDoc.exists && params.indexDoc.authEmail) {
    add(params.indexDoc.authEmail);
  }
  add(phoneDigitsToSyntheticEmailCloudRun(params.normalizedDigits));
  if (OFFICIAL_ADMIN_PHONES_CANONICAL.has(params.normalizedDigits)) {
    add(OFFICIAL_ADMIN_EMAIL);
  }
  return candidates;
}

function createTimeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

async function verifyPasswordIdentityToolkit(params: {
  email: string;
  password: string;
  webApiKey: string;
  fetchFn: typeof fetch;
}): Promise<{ ok: boolean; uid?: string; errorCode?: string }> {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(params.webApiKey)}`;
  try {
    const signal = createTimeoutSignal(10_000);
    const resp = await params.fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: params.email,
        password: params.password,
        returnSecureToken: true
      }),
      ...(signal ? { signal } : {})
    });

    const data = (await resp.json().catch(() => null)) as {
      localId?: string;
      error?: { message?: string };
    } | null;

    if (resp.ok && data?.localId) {
      return { ok: true, uid: data.localId };
    }
    const errorCode = (data?.error?.message || '').split(':')[0].trim();
    return { ok: false, errorCode: errorCode || `HTTP_${resp.status}` };
  } catch {
    return { ok: false, errorCode: 'UPSTREAM_NETWORK_ERROR' };
  }
}

async function sendOobPasswordReset(params: {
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

  try {
    const signal = createTimeoutSignal(10_000);
    const resp = await params.fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {})
    });

    if (resp.ok) return { ok: true };
    const data = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
    const errorCode = (data?.error?.message || '').split(':')[0].trim();
    return { ok: false, errorCode: errorCode || `HTTP_${resp.status}` };
  } catch {
    return { ok: false, errorCode: 'UPSTREAM_NETWORK_ERROR' };
  }
}

export async function handleCloudRunPhoneLogin(
  body: unknown,
  deps: CloudRunAuthDeps
): Promise<CloudRunHandlerResponse> {
  const fetchFn = deps.fetchFn ?? fetch;
  const webApiKey = (deps.webApiKey || '').trim();
  if (!webApiKey) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'CLOUD_RUN_NOT_CONFIGURED',
        message: 'Serviço de autenticação temporariamente indisponível.'
      }
    };
  }

  const rawBody = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const parsedPhone = normalizeAngolaPhoneCloudRun(rawBody.phone);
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

  const phoneIndexId = computePhoneIndexIdCloudRun(parsedPhone.digits);
  let indexDoc: CloudRunPhoneIndexDoc = { exists: false };
  try {
    indexDoc = await deps.readPhoneIndex(phoneIndexId);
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

  const candidates = buildOrderedCandidateEmailsCloudRun({
    normalizedDigits: parsedPhone.digits,
    indexDoc,
    legacyEmail
  });

  let verifiedUid: string | null = null;
  let userDisabled = false;
  let firebaseTooManyAttempts = false;
  let providerDisabled = false;
  let upstreamNetworkFailures = 0;

  for (let i = 0; i < candidates.length; i += 1) {
    const result = await verifyPasswordIdentityToolkit({
      email: candidates[i],
      password,
      webApiKey,
      fetchFn
    });

    if (result.ok && result.uid) {
      verifiedUid = result.uid;
      break;
    }

    if (result.errorCode === 'UPSTREAM_NETWORK_ERROR') {
      upstreamNetworkFailures += 1;
      continue;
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
    if (upstreamNetworkFailures > 0 && upstreamNetworkFailures === candidates.length) {
      return {
        status: 503,
        body: {
          success: false,
          code: 'AUTH_BACKEND_TEMPORARILY_UNAVAILABLE',
          message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.'
        }
      };
    }

    if (firebaseTooManyAttempts) {
      return {
        status: 429,
        retryAfterSeconds: 300,
        body: {
          success: false,
          code: 'TOO_MANY_ATTEMPTS',
          retryAfterSeconds: 300,
          message: 'Demasiadas tentativas seguidas. Por segurança, aguarde alguns minutos antes de tentar novamente.'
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

  const cleanUid = verifiedUid.trim();
  if (!cleanUid || cleanUid.length > 128 || /\s/.test(cleanUid)) {
    return {
      status: 500,
      body: {
        success: false,
        code: 'TOKEN_MINT_FAILED',
        message: 'Não foi possível concluir a autenticação segura neste momento. Tente novamente em instantes.'
      }
    };
  }

  try {
    const customToken = await deps.createCustomToken(cleanUid);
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

export async function handleCloudRunPhoneRecovery(
  body: unknown,
  deps: CloudRunAuthDeps
): Promise<CloudRunHandlerResponse> {
  const fetchFn = deps.fetchFn ?? fetch;
  const webApiKey = (deps.webApiKey || '').trim();
  if (!webApiKey) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'CLOUD_RUN_NOT_CONFIGURED',
        message: 'Serviço de recuperação temporariamente indisponível.'
      }
    };
  }

  const rawBody = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const parsedPhone = normalizeAngolaPhoneCloudRun(rawBody.phone);
  if (!parsedPhone.isValid) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Introduza um número de telefone válido de Angola.'
      }
    };
  }

  let targetRealEmail: string | null = null;
  if (OFFICIAL_ADMIN_PHONES_CANONICAL.has(parsedPhone.digits)) {
    targetRealEmail = OFFICIAL_ADMIN_EMAIL;
  } else {
    try {
      const phoneIndexId = computePhoneIndexIdCloudRun(parsedPhone.digits);
      const indexDoc = await deps.readPhoneIndex(phoneIndexId);
      if (indexDoc.exists && indexDoc.authEmail && !isSyntheticAuthEmailCloudRun(indexDoc.authEmail)) {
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
    const firstTry = await sendOobPasswordReset({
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
      await sendOobPasswordReset({
        email: targetRealEmail,
        webApiKey,
        fetchFn
      });
    }
  }

  // Resposta SEMPRE uniforme anti-enumeração: nunca revela Gmail nem existência de conta
  return {
    status: 200,
    body: {
      success: true,
      message: GENERIC_PHONE_RECOVERY_MESSAGE
    }
  };
}
