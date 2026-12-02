import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_FIREBASE_PROJECT_ID,
  DEFAULT_FIRESTORE_DATABASE_ID,
  GENERIC_LOGIN_FAILURE_MESSAGE,
  GENERIC_PHONE_RECOVERY_MESSAGE,
  OFFICIAL_RECOVERY_CONTINUE_URL,
  __resetWorkerAuthCachesForTests,
  buildOrderedCandidateAuthEmails,
  computePhoneIndexIdServer,
  computeProgressiveLockoutSeconds,
  handleWorkerPhoneLogin,
  handleWorkerPhoneRecovery,
  isWorkerAuthConfigured,
  mintFirebaseCustomToken,
  normalizeAngolaPhoneServer,
  phoneDigitsToSyntheticEmail,
  type RateLimitKVStore,
  type WorkerFirebaseAuthEnv
} from './src/utils/workerFirebaseAuth';
import workerEntry from './src/worker';
import { computePhoneIndexId } from './src/utils/phoneAuthUtils';

interface EphemeralRsaPair {
  privateKeyPem: string;
  publicKey: CryptoKey;
}

function arrayBufferToPem(buffer: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  const lines = base64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function base64UrlToUint8Array(segment: string): Uint8Array {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeJwtParts(jwt: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signatureBytes: Uint8Array;
} {
  const parts = jwt.split('.');
  expect(parts.length).toBe(3);
  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[1])));
  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signatureBytes: base64UrlToUint8Array(parts[2])
  };
}

function createMockKVStore(): RateLimitKVStore & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string): Promise<string | null> {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key: string, value: string): Promise<void> {
      store.set(key, value);
    }
  };
}

function createMockFetch(config: {
  firestoreDocs?: Record<string, { uid: string; authEmail?: string; authMode: string; verificationState?: string }>;
  authAccounts?: Record<string, { uid: string; password: string; disabled?: boolean; providerDisabled?: boolean; tooManyAttempts?: boolean }>;
  sendOobErrorOnce?: string;
  firestoreErrorStatus?: number;
}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  let oobErrorFired = false;

  const fetchMock: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    let parsedBody: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    calls.push({ url, method, body: parsedBody });

    // 1. Google OAuth2 Service Account Token Exchange
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-google-access-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 2. Cloud Firestore REST API (named database)
    if (url.startsWith('https://firestore.googleapis.com/v1/projects/')) {
      if (config.firestoreErrorStatus) {
        return new Response(JSON.stringify({ error: { message: 'Mock Firestore Error' } }), {
          status: config.firestoreErrorStatus,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const match = url.match(/\/documents\/phone_login_index\/([^/?]+)$/);
      const docId = match ? decodeURIComponent(match[1]) : '';
      const doc = config.firestoreDocs?.[docId];
      if (!doc) {
        return new Response(JSON.stringify({ error: { code: 404, message: 'NOT_FOUND' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const fields: Record<string, { stringValue: string }> = {
        uid: { stringValue: doc.uid },
        authMode: { stringValue: doc.authMode }
      };
      if (doc.authEmail) fields.authEmail = { stringValue: doc.authEmail };
      if (doc.verificationState) fields.verificationState = { stringValue: doc.verificationState };
      return new Response(JSON.stringify({ name: url, fields }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 3. Firebase Identity Toolkit: accounts:signInWithPassword
    if (url.includes('identitytoolkit.googleapis.com/v1/accounts:signInWithPassword')) {
      const payload = (parsedBody || {}) as { email?: string; password?: string };
      const emailKey = (payload.email || '').toLowerCase();
      const account = config.authAccounts?.[emailKey];
      if (!account) {
        return new Response(JSON.stringify({ error: { message: 'EMAIL_NOT_FOUND' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (account.providerDisabled) {
        return new Response(JSON.stringify({ error: { message: 'OPERATION_NOT_ALLOWED' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (account.disabled) {
        return new Response(JSON.stringify({ error: { message: 'USER_DISABLED' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (account.tooManyAttempts) {
        return new Response(JSON.stringify({ error: { message: 'TOO_MANY_ATTEMPTS_TRY_LATER' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (account.password !== payload.password) {
        return new Response(JSON.stringify({ error: { message: 'INVALID_PASSWORD' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          localId: account.uid,
          email: emailKey,
          idToken: 'mock-id-token',
          refreshToken: 'mock-refresh-token'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 4. Firebase Identity Toolkit: accounts:sendOobCode
    if (url.includes('identitytoolkit.googleapis.com/v1/accounts:sendOobCode')) {
      if (config.sendOobErrorOnce && !oobErrorFired) {
        oobErrorFired = true;
        return new Response(JSON.stringify({ error: { message: config.sendOobErrorOnce } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ email: ((parsedBody as { email?: string })?.email) || '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response('Not Found', { status: 404 });
  };

  return { fetchMock, calls };
}

describe('Cloudflare Worker Secure Auth — Motor WebCrypto + Firestore REST + Identity Toolkit (Unitário/Mockado)', () => {
  let rsaPair: EphemeralRsaPair;
  let mockKv: ReturnType<typeof createMockKVStore>;
  let baseEnv: WorkerFirebaseAuthEnv;

  beforeAll(async () => {
    // Gera par RSA-2048 efémero apenas em memória para validar assinatura RS256 sem quaisquer chaves reais ou fixas
    const generated = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256'
      },
      true,
      ['sign', 'verify']
    );
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', generated.privateKey);
    rsaPair = {
      privateKeyPem: arrayBufferToPem(pkcs8, 'PRIVATE KEY'),
      publicKey: generated.publicKey
    };
  });

  beforeEach(() => {
    __resetWorkerAuthCachesForTests();
    mockKv = createMockKVStore();
    baseEnv = {
      FIREBASE_SERVICE_ACCOUNT_EMAIL: 'jsmart-auth-worker@tuned-xray-hxctm.iam.gserviceaccount.com',
      FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: rsaPair.privateKeyPem,
      FIREBASE_WEB_API_KEY: 'ephemeral-unit-test-api-key',
      FIREBASE_PROJECT_ID: DEFAULT_FIREBASE_PROJECT_ID,
      FIREBASE_DATABASE_ID: DEFAULT_FIRESTORE_DATABASE_ID,
      AUTH_RATE_LIMIT_KV: mockKv
    };
  });

  it('normaliza telefones angolanos e gera ph_<sha256> idêntico ao cliente (phoneAuth.ts)', async () => {
    const parsedA = normalizeAngolaPhoneServer('+244 923 456 789');
    const parsedB = normalizeAngolaPhoneServer('923456789');
    const parsedC = normalizeAngolaPhoneServer('00244923456789');

    expect(parsedA).toEqual({ isValid: true, e164: '+244923456789', digits: '244923456789', national9: '923456789' });
    expect(parsedB).toEqual(parsedA);
    expect(parsedC).toEqual(parsedA);
    expect(normalizeAngolaPhoneServer('user@gmail.com').isValid).toBe(false);
    expect(normalizeAngolaPhoneServer('+351912345678').isValid).toBe(false);

    const serverHash = await computePhoneIndexIdServer(parsedA.digits);
    const clientHash = await computePhoneIndexId(parsedA.e164);
    expect(serverHash).toBe(clientHash);
    expect(serverHash).toMatch(/^ph_[a-f0-9]{64}$/);
  });

  it('emite Custom Token RS256 criptograficamente válido, TTL=300s e APENAS uid (sem claims extras ou reservados)', async () => {
    const nowSec = 1_800_000_000;
    const token = await mintFirebaseCustomToken({
      uid: 'uid_preserved_original_999',
      serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
      privateKeyPem: rsaPair.privateKeyPem,
      nowSeconds: nowSec
    });

    const { header, payload, signingInput, signatureBytes } = decodeJwtParts(token);
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload).toEqual({
      iss: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL,
      sub: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL,
      aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
      iat: nowSec,
      exp: nowSec + 300,
      uid: 'uid_preserved_original_999'
    });
    expect('claims' in payload).toBe(false);
    expect('email' in payload).toBe(false);
    expect('email_verified' in payload).toBe(false);

    const signatureValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      rsaPair.publicKey,
      signatureBytes,
      new TextEncoder().encode(signingInput)
    );
    expect(signatureValid).toBe(true);
  });

  it('falha fechado com 503 WORKER_AUTH_NOT_CONFIGURED quando faltam segredos', async () => {
    expect(isWorkerAuthConfigured({})).toBe(false);
    const loginRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923000111', password: 'password123' },
      clientIp: '198.51.100.10',
      env: {}
    });
    expect(loginRes.status).toBe(503);
    expect(loginRes.body.code).toBe('WORKER_AUTH_NOT_CONFIGURED');

    const recRes = await handleWorkerPhoneRecovery({
      body: { phone: '+244923000111' },
      clientIp: '198.51.100.10',
      env: {}
    });
    expect(recRes.status).toBe(503);
    expect(recRes.body.code).toBe('WORKER_AUTH_NOT_CONFIGURED');
  });

  it('consulta exatamente a base de dados nomeada ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e', async () => {
    const phId = await computePhoneIndexIdServer('244923111222');
    const { fetchMock, calls } = createMockFetch({
      firestoreDocs: {
        [phId]: {
          uid: 'uid_legacy_synth',
          authEmail: phoneDigitsToSyntheticEmail('244923111222'),
          authMode: 'phone_synthetic',
          verificationState: 'legacy'
        }
      },
      authAccounts: {
        [phoneDigitsToSyntheticEmail('244923111222')]: {
          uid: 'uid_legacy_synth',
          password: 'secret-password'
        }
      }
    });

    const res = await handleWorkerPhoneLogin({
      body: { phone: '+244923111222', password: 'secret-password' },
      clientIp: '198.51.100.11',
      env: baseEnv,
      fetchFn: fetchMock
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body).sort()).toEqual(['customToken', 'success']);

    const firestoreCall = calls.find((c) => c.url.includes('firestore.googleapis.com'));
    expect(firestoreCall?.url).toBe(
      `https://firestore.googleapis.com/v1/projects/${DEFAULT_FIREBASE_PROJECT_ID}/databases/${DEFAULT_FIRESTORE_DATABASE_ID}/documents/phone_login_index/${phId}`
    );

    const decoded = decodeJwtParts(String(res.body.customToken));
    expect(decoded.payload.uid).toBe('uid_legacy_synth');
  });

  it('suporta todos os tipos de conta sem alterar UID nem expor authEmail (antiga sintética, antiga Gmail, antiga não indexada, Super Admin, nova verificada e nova pendente)', async () => {
    const scenarios = [
      {
        label: 'antiga sintética',
        phone: '+244911000001',
        digits: '244911000001',
        expectedUid: 'uid_old_synth',
        indexDoc: { uid: 'uid_old_synth', authEmail: 'u_244911000001@phone.jsmartservices.com', authMode: 'phone_synthetic', verificationState: 'legacy' },
        authEmail: 'u_244911000001@phone.jsmartservices.com',
        legacyEmail: undefined
      },
      {
        label: 'antiga Gmail indexada',
        phone: '+244911000002',
        digits: '244911000002',
        expectedUid: 'uid_old_gmail',
        indexDoc: { uid: 'uid_old_gmail', authEmail: 'old.client@gmail.com', authMode: 'legacy_email', verificationState: 'legacy' },
        authEmail: 'old.client@gmail.com',
        legacyEmail: undefined
      },
      {
        label: 'antiga não indexada com legacyEmail',
        phone: '+244911000003',
        digits: '244911000003',
        expectedUid: 'uid_old_unindexed',
        indexDoc: null,
        authEmail: 'legacy.unindexed@gmail.com',
        legacyEmail: 'legacy.unindexed@gmail.com'
      },
      {
        label: 'Super Admin oficial',
        phone: '+244956011985',
        digits: '244956011985',
        expectedUid: 'uid_super_admin',
        indexDoc: null,
        authEmail: 'jfigueiredo790@gmail.com',
        legacyEmail: undefined
      },
      {
        label: 'nova conta Gmail verificada',
        phone: '+244911000005',
        digits: '244911000005',
        expectedUid: 'uid_new_verified',
        indexDoc: { uid: 'uid_new_verified', authEmail: 'new.verified@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' },
        authEmail: 'new.verified@gmail.com',
        legacyEmail: undefined
      },
      {
        label: 'nova conta Gmail pendente',
        phone: '+244911000006',
        digits: '244911000006',
        expectedUid: 'uid_new_pending',
        indexDoc: { uid: 'uid_new_pending', authEmail: 'new.pending@gmail.com', authMode: 'verified_gmail', verificationState: 'pending' },
        authEmail: 'new.pending@gmail.com',
        legacyEmail: undefined
      }
    ];

    for (const s of scenarios) {
      const phId = await computePhoneIndexIdServer(s.digits);
      const { fetchMock } = createMockFetch({
        firestoreDocs: s.indexDoc ? { [phId]: s.indexDoc } : {},
        authAccounts: {
          [s.authEmail]: { uid: s.expectedUid, password: 'ValidPassword123' }
        }
      });

      const res = await handleWorkerPhoneLogin({
        body: { phone: s.phone, password: 'ValidPassword123', ...(s.legacyEmail ? { legacyEmail: s.legacyEmail } : {}) },
        clientIp: '198.51.100.20',
        env: baseEnv,
        fetchFn: fetchMock
      });

      expect(res.status, s.label).toBe(200);
      expect(res.body.success, s.label).toBe(true);
      expect(Object.keys(res.body).sort(), s.label).toEqual(['customToken', 'success']);
      // Nunca devolve Gmail/UID/authMode/verificationState em texto claro na resposta JSON
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(s.authEmail);
      expect(serialized).not.toContain('verificationState');
      expect(serialized).not.toContain('authMode');

      const decoded = decodeJwtParts(String(res.body.customToken));
      expect(decoded.payload.uid, s.label).toBe(s.expectedUid);
    }
  });

  it('garante anti-enumeração absoluta: resposta HTTP 401 e mensagem idênticas para palavra-passe errada ou telefone inexistente', async () => {
    const phId = await computePhoneIndexIdServer('244923999000');
    const { fetchMock } = createMockFetch({
      firestoreDocs: {
        [phId]: { uid: 'uid_existing', authEmail: 'private.real@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' }
      },
      authAccounts: {
        'private.real@gmail.com': { uid: 'uid_existing', password: 'CorrectPassword123' }
      }
    });

    const wrongPassRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923999000', password: 'WrongPassword999' },
      clientIp: '198.51.100.31',
      env: baseEnv,
      fetchFn: fetchMock
    });

    const nonexistentPhoneRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923999888', password: 'WrongPassword999' },
      clientIp: '198.51.100.32',
      env: baseEnv,
      fetchFn: fetchMock
    });

    expect(wrongPassRes.status).toBe(401);
    expect(nonexistentPhoneRes.status).toBe(401);
    expect(wrongPassRes.body).toEqual(nonexistentPhoneRes.body);
    expect(wrongPassRes.body).toEqual({
      success: false,
      code: 'INVALID_CREDENTIALS',
      message: GENERIC_LOGIN_FAILURE_MESSAGE
    });
    expect(JSON.stringify(wrongPassRes.body)).not.toContain('private.real@gmail.com');
  });

  it('trata corretamente USER_DISABLED (403) e OPERATION_NOT_ALLOWED (503 providerDisabled)', async () => {
    const phDisabled = await computePhoneIndexIdServer('244923777001');
    const { fetchMock: fetchDisabled } = createMockFetch({
      firestoreDocs: {
        [phDisabled]: { uid: 'uid_dis', authEmail: 'disabled@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' }
      },
      authAccounts: {
        'disabled@gmail.com': { uid: 'uid_dis', password: 'Password123', disabled: true }
      }
    });
    const resDisabled = await handleWorkerPhoneLogin({
      body: { phone: '+244923777001', password: 'Password123' },
      clientIp: '198.51.100.40',
      env: baseEnv,
      fetchFn: fetchDisabled
    });
    expect(resDisabled.status).toBe(403);
    expect(resDisabled.body.code).toBe('USER_DISABLED');

    const phOp = await computePhoneIndexIdServer('244923777002');
    const { fetchMock: fetchOp } = createMockFetch({
      firestoreDocs: {
        [phOp]: { uid: 'uid_op', authEmail: 'op@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' }
      },
      authAccounts: {
        'op@gmail.com': { uid: 'uid_op', password: 'Password123', providerDisabled: true }
      }
    });
    const resOp = await handleWorkerPhoneLogin({
      body: { phone: '+244923777002', password: 'Password123' },
      clientIp: '198.51.100.41',
      env: baseEnv,
      fetchFn: fetchOp
    });
    expect(resOp.status).toBe(503);
    expect(resOp.body.providerDisabled).toBe(true);
  });

  it('executa recuperação de palavra-passe por telefone no servidor sem expor Gmail e com fallback de continueUrl', async () => {
    const phReal = await computePhoneIndexIdServer('244923555111');
    const phSynth = await computePhoneIndexIdServer('244923555222');
    const { fetchMock, calls } = createMockFetch({
      firestoreDocs: {
        [phReal]: { uid: 'uid_rec_real', authEmail: 'secret.owner@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' },
        [phSynth]: { uid: 'uid_rec_synth', authEmail: 'u_244923555222@phone.jsmartservices.com', authMode: 'phone_synthetic', verificationState: 'legacy' }
      },
      sendOobErrorOnce: 'INVALID_CONTINUE_URI'
    });

    const realRes = await handleWorkerPhoneRecovery({
      body: { phone: '+244923555111' },
      clientIp: '198.51.100.50',
      env: baseEnv,
      fetchFn: fetchMock
    });

    const synthRes = await handleWorkerPhoneRecovery({
      body: { phone: '+244923555222' },
      clientIp: '198.51.100.51',
      env: baseEnv,
      fetchFn: fetchMock
    });

    const missingRes = await handleWorkerPhoneRecovery({
      body: { phone: '+244923555999' },
      clientIp: '198.51.100.52',
      env: baseEnv,
      fetchFn: fetchMock
    });

    // Todas devolvem exatamente a mesma resposta anti-enumeração e nunca expõem Gmail
    expect(realRes.status).toBe(200);
    expect(synthRes.status).toBe(200);
    expect(missingRes.status).toBe(200);
    expect(realRes.body).toEqual({ success: true, message: GENERIC_PHONE_RECOVERY_MESSAGE });
    expect(synthRes.body).toEqual(realRes.body);
    expect(missingRes.body).toEqual(realRes.body);
    expect(JSON.stringify(realRes.body)).not.toContain('secret.owner@gmail.com');

    // Verifica que sendOobCode foi tentado com OFFICIAL_RECOVERY_CONTINUE_URL e depois com fallback sem continueUrl
    const oobCalls = calls.filter((c) => c.url.includes('accounts:sendOobCode'));
    expect(oobCalls.length).toBe(2);
    expect((oobCalls[0].body as Record<string, unknown>).email).toBe('secret.owner@gmail.com');
    expect((oobCalls[0].body as Record<string, unknown>).continueUrl).toBe(OFFICIAL_RECOVERY_CONTINUE_URL);
    expect((oobCalls[1].body as Record<string, unknown>).email).toBe('secret.owner@gmail.com');
    expect('continueUrl' in (oobCalls[1].body as Record<string, unknown>)).toBe(false);
  });

  it('aplica bloqueio progressivo por telefone e IP em KV (5->120s, 8->600s, 12+->1800s), reset em sucesso e proteção contra replay nonce', async () => {
    expect(computeProgressiveLockoutSeconds(4)).toBe(0);
    expect(computeProgressiveLockoutSeconds(5)).toBe(120);
    expect(computeProgressiveLockoutSeconds(8)).toBe(600);
    expect(computeProgressiveLockoutSeconds(12)).toBe(1800);

    const phId = await computePhoneIndexIdServer('244923666777');
    const { fetchMock } = createMockFetch({
      firestoreDocs: {
        [phId]: { uid: 'uid_rl', authEmail: 'rl.owner@gmail.com', authMode: 'verified_gmail', verificationState: 'verified' }
      },
      authAccounts: {
        'rl.owner@gmail.com': { uid: 'uid_rl', password: 'RealPassword123' }
      }
    });

    const t0 = 1_800_000_000_000;
    // 5 falhas seguidas devem acionar bloqueio de 120s na 6.ª tentativa
    for (let i = 0; i < 5; i += 1) {
      const failRes = await handleWorkerPhoneLogin({
        body: { phone: '+244923666777', password: 'WrongPassword' },
        clientIp: '198.51.100.60',
        env: baseEnv,
        fetchFn: fetchMock,
        nowMs: t0 + i * 1000
      });
      expect(failRes.status).toBe(401);
    }

    const lockedRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923666777', password: 'RealPassword123' },
      clientIp: '198.51.100.60',
      env: baseEnv,
      fetchFn: fetchMock,
      nowMs: t0 + 10_000
    });
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.body.code).toBe('RATE_LIMITED');
    expect(lockedRes.retryAfterSeconds).toBeGreaterThan(100);

    // Após expirar o bloqueio de 120s, login correto passa e limpa falhas
    const afterUnlockRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923666777', password: 'RealPassword123' },
      clientIp: '198.51.100.60',
      requestId: 'req-unique-nonce-0001',
      env: baseEnv,
      fetchFn: fetchMock,
      nowMs: t0 + 130_000
    });
    expect(afterUnlockRes.status).toBe(200);

    // Replay com o mesmo X-Request-Id é bloqueado com 409 DUPLICATE_REQUEST
    const replayRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923666777', password: 'RealPassword123' },
      clientIp: '198.51.100.60',
      requestId: 'req-unique-nonce-0001',
      env: baseEnv,
      fetchFn: fetchMock,
      nowMs: t0 + 131_000
    });
    expect(replayRes.status).toBe(409);
    expect(replayRes.body.code).toBe('DUPLICATE_REQUEST');
  });

  it('enforça CORS estrito, Content-Type application/json, limite 4 KB e Cache-Control: no-store no Cloudflare Worker', async () => {
    const mockAssets = { fetch: async () => new Response('ok') };
    const workerEnv = { ...baseEnv, ASSETS: mockAssets };

    // Origem externa maliciosa -> 403
    const badOriginReq = new Request('https://jsmartservices.com/api/v1/auth/login', {
      method: 'POST',
      headers: {
        Origin: 'https://evil-phishing.example',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ phone: '+244923000111', password: 'Password123' })
    });
    const badOriginRes = await workerEntry.fetch(badOriginReq, workerEnv);
    expect(badOriginRes.status).toBe(403);
    expect(badOriginRes.headers.get('cache-control')).toBe('no-store');
    expect(badOriginRes.headers.get('pragma')).toBe('no-cache');

    // Content-Type inválido -> 415
    const badTypeReq = new Request('https://jsmartservices.com/api/v1/auth/login', {
      method: 'POST',
      headers: {
        Origin: 'https://jsmartservices.com',
        'Content-Type': 'text/plain'
      },
      body: 'phone=+244923000111'
    });
    const badTypeRes = await workerEntry.fetch(badTypeReq, workerEnv);
    expect(badTypeRes.status).toBe(415);

    // Payload > 4 KB -> 413
    const hugeReq = new Request('https://jsmartservices.com/api/v1/auth/login', {
      method: 'POST',
      headers: {
        Origin: 'https://jsmartservices.com',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ phone: '+244923000111', password: 'a'.repeat(5000) })
    });
    const hugeRes = await workerEntry.fetch(hugeReq, workerEnv);
    expect(hugeRes.status).toBe(413);

    // Origem oficial sem credenciais -> 503 com no-store + CORS exato
    const unconfiguredReq = new Request('https://jsmartservices.com/api/v1/auth/login', {
      method: 'POST',
      headers: {
        Origin: 'https://jsmartservices.com',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ phone: '+244923000111', password: 'Password123' })
    });
    const unconfiguredRes = await workerEntry.fetch(unconfiguredReq, { ASSETS: mockAssets });
    expect(unconfiguredRes.status).toBe(503);
    expect(unconfiguredRes.headers.get('cache-control')).toBe('no-store');
    expect(unconfiguredRes.headers.get('access-control-allow-origin')).toBe('https://jsmartservices.com');
  });

  it('valida ordenação de candidatos sem duplicação e inclusão de Super Admin oficial', () => {
    const candidates = buildOrderedCandidateAuthEmails({
      normalizedDigits: '244956011985',
      indexDoc: { exists: false },
      legacyEmail: 'extra@gmail.com'
    });
    expect(candidates).toEqual([
      'extra@gmail.com',
      'u_244956011985@phone.jsmartservices.com',
      'jfigueiredo790@gmail.com'
    ]);
  });
  it('rejeita Custom Token inválido, adulterado, expirado ou com UID inválido e valida tratamento seguro no frontend', async () => {
    // 1. UID inválido (vazio, >128 chars ou com espaços) é rejeitado antes de assinar
    await expect(
      mintFirebaseCustomToken({
        uid: '',
        serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
        privateKeyPem: rsaPair.privateKeyPem
      })
    ).rejects.toThrow('INVALID_CUSTOM_TOKEN_UID');

    await expect(
      mintFirebaseCustomToken({
        uid: 'u'.repeat(129),
        serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
        privateKeyPem: rsaPair.privateKeyPem
      })
    ).rejects.toThrow('INVALID_CUSTOM_TOKEN_UID');

    await expect(
      mintFirebaseCustomToken({
        uid: 'uid with spaces',
        serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
        privateKeyPem: rsaPair.privateKeyPem
      })
    ).rejects.toThrow('INVALID_CUSTOM_TOKEN_UID');

    // 2. Token com assinatura adulterada falha verificação criptográfica RS256
    const validToken = await mintFirebaseCustomToken({
      uid: 'uid_tamper_check',
      serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
      privateKeyPem: rsaPair.privateKeyPem,
      nowSeconds: 1_800_000_000
    });
    const parts = validToken.split('.');
    const tamperedPayload = btoa(JSON.stringify({
      iss: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL,
      sub: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL,
      aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
      iat: 1_800_000_000,
      exp: 1_800_000_300,
      uid: 'uid_admin_hijack_attempt'
    })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const tamperedInput = `${parts[0]}.${tamperedPayload}`;
    const tamperedValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      rsaPair.publicKey,
      base64UrlToUint8Array(parts[2]),
      new TextEncoder().encode(tamperedInput)
    );
    expect(tamperedValid).toBe(false);

    // 3. Token expirado (exp < now) tem janela máxima estrita de 300s (5 minutos)
    const pastSec = 1_700_000_000;
    const expiredToken = await mintFirebaseCustomToken({
      uid: 'uid_expired_check',
      serviceAccountEmail: baseEnv.FIREBASE_SERVICE_ACCOUNT_EMAIL!,
      privateKeyPem: rsaPair.privateKeyPem,
      nowSeconds: pastSec
    });
    const decodedExpired = decodeJwtParts(expiredToken);
    expect(Number(decodedExpired.payload.exp) - Number(decodedExpired.payload.iat)).toBe(300);
    expect(Number(decodedExpired.payload.exp)).toBeLessThan(Math.floor(Date.now() / 1000));
  });

  it('protege o Super Admin mesmo quando phone_login_index contém mapeamento sintético desatualizado', async () => {
    const phAdmin = await computePhoneIndexIdServer('244956011985');
    const { fetchMock } = createMockFetch({
      firestoreDocs: {
        [phAdmin]: {
          uid: 'uid_stale_synthetic',
          authEmail: 'u_244956011985@phone.jsmartservices.com',
          authMode: 'phone_synthetic',
          verificationState: 'legacy'
        }
      },
      authAccounts: {
        'u_244956011985@phone.jsmartservices.com': {
          uid: 'uid_stale_synthetic',
          password: 'OldUnusedPassword'
        },
        'jfigueiredo790@gmail.com': {
          uid: 'UK0UyCKLjcNgLUlBAJch8U9BADM2',
          password: 'RealAdminPassword123'
        }
      }
    });

    const res = await handleWorkerPhoneLogin({
      body: { phone: '+244956011985', password: 'RealAdminPassword123' },
      clientIp: '198.51.100.77',
      env: baseEnv,
      fetchFn: fetchMock
    });

    expect(res.status).toBe(200);
    const decoded = decodeJwtParts(String(res.body.customToken));
    expect(decoded.payload.uid).toBe('UK0UyCKLjcNgLUlBAJch8U9BADM2');
  });

  it('suporta perfis Cliente, Profissional, Conta Dupla e Administrador Secundário preservando UID original', async () => {
    const roleAccounts = [
      { role: 'cliente', phone: '+244921100001', digits: '244921100001', uid: 'uid_client_001', email: 'u_244921100001@phone.jsmartservices.com', mode: 'phone_synthetic' },
      { role: 'profissional', phone: '+244921100002', digits: '244921100002', uid: 'uid_pro_002', email: 'pro.luanda@gmail.com', mode: 'verified_gmail' },
      { role: 'duplo', phone: '+244921100003', digits: '244921100003', uid: 'uid_dual_003', email: 'duplo.angola@gmail.com', mode: 'legacy_email' },
      { role: 'admin_secundario', phone: '+244921100004', digits: '244921100004', uid: 'uid_admin_sec_004', email: 'admin.sec@gmail.com', mode: 'legacy_email' }
    ];

    for (const acc of roleAccounts) {
      const phId = await computePhoneIndexIdServer(acc.digits);
      const { fetchMock } = createMockFetch({
        firestoreDocs: {
          [phId]: { uid: acc.uid, authEmail: acc.email, authMode: acc.mode, verificationState: acc.mode === 'verified_gmail' ? 'verified' : 'legacy' }
        },
        authAccounts: {
          [acc.email]: { uid: acc.uid, password: 'RolePassword2026' }
        }
      });

      const res = await handleWorkerPhoneLogin({
        body: { phone: acc.phone, password: 'RolePassword2026' },
        clientIp: '198.51.100.88',
        env: baseEnv,
        fetchFn: fetchMock
      });

      expect(res.status, acc.role).toBe(200);
      const decoded = decodeJwtParts(String(res.body.customToken));
      expect(decoded.payload.uid, acc.role).toBe(acc.uid);
    }
  });

  it('ativa modo estrito da Fase E (STRICT_WORKER_AUTH_ONLY=true) bloqueando fallback antigo e devolve HTTP 405 em métodos não-POST', async () => {
    const strictLoginRes = await handleWorkerPhoneLogin({
      body: { phone: '+244923000111', password: 'Password123' },
      clientIp: '198.51.100.90',
      env: { STRICT_WORKER_AUTH_ONLY: 'true' }
    });
    expect(strictLoginRes.status).toBe(503);
    expect(strictLoginRes.body.code).toBe('WORKER_AUTH_STRICT_UNAVAILABLE');

    const strictRecRes = await handleWorkerPhoneRecovery({
      body: { phone: '+244923000111' },
      clientIp: '198.51.100.90',
      env: { STRICT_WORKER_AUTH_ONLY: 'true' }
    });
    expect(strictRecRes.status).toBe(503);
    expect(strictRecRes.body.code).toBe('WORKER_AUTH_STRICT_UNAVAILABLE');

    const mockAssets = { fetch: async () => new Response('ok') };
    const getLoginRes = await workerEntry.fetch(
      new Request('https://jsmartservices.com/api/v1/auth/login', { method: 'GET' }),
      { ...baseEnv, ASSETS: mockAssets }
    );
    expect(getLoginRes.status).toBe(405);
    expect(getLoginRes.headers.get('allow')).toBe('POST, OPTIONS');

    const getRecRes = await workerEntry.fetch(
      new Request('https://jsmartservices.com/api/v1/auth/recovery/by-phone', { method: 'GET' }),
      { ...baseEnv, ASSETS: mockAssets }
    );
    expect(getRecRes.status).toBe(405);

    const cfgRes = await workerEntry.fetch(
      new Request('https://jsmartservices.com/api/v1/config', { method: 'GET' }),
      { ...baseEnv, STRICT_WORKER_AUTH_ONLY: 'true', ASSETS: mockAssets }
    );
    const cfgJson = (await cfgRes.json()) as Record<string, unknown>;
    expect(cfgJson.workerAuthConfigured).toBe(true);
    expect(cfgJson.strictWorkerAuthOnly).toBe(true);
    expect(JSON.stringify(cfgJson)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(cfgJson)).not.toContain('ephemeral-unit-test-api-key');
  });
});

describe('Integração Frontend, Servidor Local, Android WebView, Recuperação Legada e Firestore Rules (Auditoria Estrutural)', () => {
  const rootDir = resolve(__dirname);
  const appContextSrc = readFileSync(resolve(rootDir, 'src/context/AppContext.tsx'), 'utf8');
  const authModalSrc = readFileSync(resolve(rootDir, 'src/components/AuthModal.tsx'), 'utf8');
  const recoveryModalSrc = readFileSync(resolve(rootDir, 'src/components/AccountRecoveryModal.tsx'), 'utf8');
  const workerSrc = readFileSync(resolve(rootDir, 'src/worker.ts'), 'utf8');
  const serverSrc = readFileSync(resolve(rootDir, 'server.ts'), 'utf8');
  const wranglerSrc = readFileSync(resolve(rootDir, 'wrangler.json'), 'utf8');
  const androidMainSrc = readFileSync(
    resolve(rootDir, 'android/app/src/main/java/com/jsmartservices/app/MainActivity.kt'),
    'utf8'
  );
  const currentRulesSrc = readFileSync(resolve(rootDir, 'firestore.rules'), 'utf8');
  const phase2RulesSrc = readFileSync(resolve(rootDir, 'tests/isolated/phase2_phone_index_lockdown.rules'), 'utf8');

  it('AppContext usa POST /api/v1/auth/login + signInWithCustomToken com tratamento explícito de token inválido/expirado e modo estrito Fase E', () => {
    expect(appContextSrc).toContain('signInWithCustomToken');
    expect(appContextSrc).toContain("'/api/v1/auth/login'");
    expect(appContextSrc).toContain("'/api/v1/auth/recovery/by-phone'");
    expect(appContextSrc).toContain('WORKER_AUTH_NOT_CONFIGURED');
    expect(appContextSrc).toContain('VITE_STRICT_WORKER_AUTH_ONLY');
    expect(appContextSrc).toContain('auth/invalid-custom-token');
    expect(appContextSrc).toContain('auth/custom-token-mismatch');
    expect(appContextSrc).not.toContain('FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY');
    expect(appContextSrc).not.toContain('BEGIN PRIVATE KEY');
  });

  it('updateUserProfile removeu getDoc de terceiros em newIdxId mantendo escrita atómica + leitura exclusiva do índice próprio', () => {
    const updateIdx = appContextSrc.indexOf('const updateUserProfile =');
    const updateEnd = appContextSrc.indexOf('const changeProPlan =', updateIdx);
    const updateSlice = appContextSrc.slice(updateIdx, updateEnd > updateIdx ? updateEnd : updateIdx + 25000);
    expect(updateSlice).not.toContain('getDoc(newIdxRef)');
    expect(updateSlice).toContain('buildPhoneIndexPayloadForProfileChange');
    expect(updateSlice).toContain('phoneBatch');
    expect(updateSlice).toContain('revertPhoneLocally()');
  });

  it('AuthModal permite toggle manual para legacyEmail e AccountRecoveryModal preserva integralmente a recuperação de contas antigas sem Gmail', () => {
    expect(authModalSrc).toContain('showLegacyLinkHelper');
    expect(authModalSrc).toContain('Associar ao telefone');
    expect(recoveryModalSrc).toContain('submitAccountRecoveryRequestAsync');
    expect(recoveryModalSrc).toContain('admin_legacy');
    expect(recoveryModalSrc).toContain('gmail_direct');
  });

  it('Android WebView (MainActivity.kt) permanece 100% compatível com o domínio oficial e endpoints same-origin', () => {
    expect(androidMainSrc).toContain('private val appUrl = "https://jsmartservices.com"');
    expect(androidMainSrc).toContain('settings.javaScriptEnabled = true');
    expect(androidMainSrc).toContain('settings.domStorageEnabled = true');
    expect(androidMainSrc).toContain('cookieManager.setAcceptCookie(true)');
    expect(androidMainSrc).toContain('host == "jsmartservices.com"');
  });

  it('Worker e Express espelham ambos os endpoints seguros e wrangler.json não contém segredos nem KV IDs fictícios', () => {
    expect(workerSrc).toContain('/api/v1/auth/login');
    expect(workerSrc).toContain('/api/v1/auth/recovery/by-phone');
    expect(workerSrc).toContain('STRICT_WORKER_AUTH_ONLY');
    expect(serverSrc).toContain('/api/v1/auth/login');
    expect(serverSrc).toContain('/api/v1/auth/recovery/by-phone');
    expect(serverSrc).toContain('STRICT_WORKER_AUTH_ONLY');

    expect(wranglerSrc).toContain(DEFAULT_FIREBASE_PROJECT_ID);
    expect(wranglerSrc).toContain(DEFAULT_FIRESTORE_DATABASE_ID);
    expect(wranglerSrc).toContain('"STRICT_WORKER_AUTH_ONLY": "false"');
    expect(wranglerSrc).not.toContain('PRIVATE KEY');
    expect(wranglerSrc).not.toContain('FIREBASE_WEB_API_KEY');
    expect(wranglerSrc).not.toContain('kv_namespaces');
  });

  it('firestore.rules mantém transição segura enquanto phase2_phone_index_lockdown.rules fecha allow get a proprietário + admin sem alterar outras coleções', () => {
    // Atual (transição segura antes das credenciais estarem configuradas em Cloudflare)
    expect(currentRulesSrc).toContain(
      "allow get: if isValidId(phoneHash) && phoneHash.matches('^ph_[a-f0-9]{16,64}$');"
    );

    // Fase 2 (pronta a substituir firestore.rules APÓS validar credenciais e login via Worker)
    expect(phase2RulesSrc).toContain(
      "(isSignedIn() && resource != null && resource.data.uid == request.auth.uid) ||"
    );
    expect(phase2RulesSrc).toContain('allow list: if isAdmin();');

    // Confirma que todas as restantes coleções (users, professionals, service_requests, etc.) estão preservadas
    for (const col of [
      'match /users/{userId}',
      'match /professionals/{proId}',
      'match /email_uniqueness_index/{emailHash}',
      'match /account_recovery_requests/{requestId}',
      'match /service_requests/{requestId}',
      'match /wallet_transactions/{txId}'
    ]) {
      expect(phase2RulesSrc).toContain(col);
    }
  });
});
