import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_FIREBASE_PROJECT_ID,
  DEFAULT_FIRESTORE_DATABASE_ID,
  GENERIC_LOGIN_FAILURE_MESSAGE,
  GENERIC_PHONE_RECOVERY_MESSAGE,
  OFFICIAL_RECOVERY_CONTINUE_URL,
  __resetWorkerAuthCachesForTests,
  getWorkerAuthBackendMode,
  handleWorkerPhoneLogin,
  handleWorkerPhoneRecovery,
  isCloudRunProxyConfigured,
  isSafeCloudRunAuthUrl,
  signCloudRunProxyRequest,
  type RateLimitKVStore,
  type WorkerFirebaseAuthEnv
} from './src/utils/workerFirebaseAuth';
import workerEntry from './src/worker';
import {
  __resetCloudRunReplayCacheForTests,
  computePhoneIndexIdCloudRun,
  handleCloudRunPhoneLogin,
  handleCloudRunPhoneRecovery,
  verifyCloudRunProxyRequest,
  type CloudRunPhoneIndexDoc
} from './cloud-run-auth/src/authCore';

function createMockKv(): RateLimitKVStore {
  const map = new Map<string, string>();
  return {
    async get(k) {
      return map.has(k) ? map.get(k)! : null;
    },
    async put(k, v) {
      map.set(k, v);
    }
  };
}

describe('Alternativa 1 — Google Cloud Run (ADC sem chave JSON) + Proxy HMAC Cloudflare Worker (Isolado/Mockado)', () => {
  const TEST_PROXY_SECRET = 'ephemeral_unit_test_hmac_secret_64_chars_0123456789abcdef012345';
  const TEST_CLOUD_RUN_URL = 'https://jsmart-auth-unit-test-ew.a.run.app';
  const TEST_WEB_API_KEY = 'ephemeral-unit-test-web-api-key';

  let mockKv: RateLimitKVStore;
  let proxyEnv: WorkerFirebaseAuthEnv;

  beforeEach(() => {
    __resetWorkerAuthCachesForTests();
    __resetCloudRunReplayCacheForTests();
    mockKv = createMockKv();
    proxyEnv = {
      CLOUD_RUN_AUTH_URL: TEST_CLOUD_RUN_URL,
      CLOUD_RUN_PROXY_SECRET: TEST_PROXY_SECRET,
      AUTH_RATE_LIMIT_KV: mockKv
    };
  });

  it('valida estritamente CLOUD_RUN_AUTH_URL (anti-SSRF: apenas HTTPS *.run.app ou *.cloudfunctions.net)', () => {
    expect(isSafeCloudRunAuthUrl('https://jsmart-auth-abc123-ew.a.run.app')).toBe(true);
    expect(isSafeCloudRunAuthUrl('https://europe-west1-tuned-xray-hxctm.cloudfunctions.net')).toBe(true);

    expect(isSafeCloudRunAuthUrl('http://jsmart-auth-abc123-ew.a.run.app')).toBe(false);
    expect(isSafeCloudRunAuthUrl('https://localhost:8080')).toBe(false);
    expect(isSafeCloudRunAuthUrl('https://127.0.0.1:8080')).toBe(false);
    expect(isSafeCloudRunAuthUrl('https://169.254.169.254/computeMetadata')).toBe(false);
    expect(isSafeCloudRunAuthUrl('https://evil.example.com')).toBe(false);
    expect(isSafeCloudRunAuthUrl('https://user:pass@jsmart-auth-ew.a.run.app')).toBe(false);
    expect(isSafeCloudRunAuthUrl('')).toBe(false);

    expect(isCloudRunProxyConfigured(proxyEnv)).toBe(true);
    expect(getWorkerAuthBackendMode(proxyEnv)).toBe('cloud_run_adc');
    expect(getWorkerAuthBackendMode({})).toBe('unconfigured');
  });

  it('interoperabilidade criptográfica HMAC-SHA256 Worker -> Cloud Run (rejeita adulteração, segredo errado, timestamp expirado e replay)', async () => {
    const rawBody = JSON.stringify({ phone: '+244923111222', password: 'Password123' });
    const nowMs = 1_800_000_000_000;
    const ts = String(Math.floor(nowMs / 1000));
    const reqId = 'req-hmac-check-0001';

    const sig = await signCloudRunProxyRequest({
      secret: TEST_PROXY_SECRET,
      timestamp: ts,
      requestId: reqId,
      rawBody
    });

    // 1. Assinatura válida passa
    expect(
      verifyCloudRunProxyRequest({
        proxySecret: TEST_PROXY_SECRET,
        timestampHeader: ts,
        requestIdHeader: reqId,
        signatureHeader: sig,
        rawBody,
        nowMs
      })
    ).toEqual({ ok: true });

    // 2. Replay imediato com o mesmo requestId falha
    expect(
      verifyCloudRunProxyRequest({
        proxySecret: TEST_PROXY_SECRET,
        timestampHeader: ts,
        requestIdHeader: reqId,
        signatureHeader: sig,
        rawBody,
        nowMs: nowMs + 1000
      })
    ).toEqual({ ok: false, code: 'REPLAY_DETECTED' });

    // 3. Corpo adulterado falha verificação HMAC
    expect(
      verifyCloudRunProxyRequest({
        proxySecret: TEST_PROXY_SECRET,
        timestampHeader: ts,
        requestIdHeader: 'req-hmac-check-0002',
        signatureHeader: sig,
        rawBody: JSON.stringify({ phone: '+244923111222', password: 'HijackedPassword' }),
        nowMs
      })
    ).toEqual({ ok: false, code: 'SIGNATURE_MISMATCH' });

    // 4. Timestamp fora da janela ±60s falha
    expect(
      verifyCloudRunProxyRequest({
        proxySecret: TEST_PROXY_SECRET,
        timestampHeader: String(Math.floor(nowMs / 1000) - 120),
        requestIdHeader: 'req-hmac-check-0003',
        signatureHeader: sig,
        rawBody,
        nowMs
      })
    ).toEqual({ ok: false, code: 'TIMESTAMP_OUT_OF_WINDOW' });

    // 5. Segredo incorreto falha
    expect(
      verifyCloudRunProxyRequest({
        proxySecret: 'wrong_secret_value_at_least_16_chars_long',
        timestampHeader: ts,
        requestIdHeader: 'req-hmac-check-0004',
        signatureHeader: sig,
        rawBody,
        nowMs
      })
    ).toEqual({ ok: false, code: 'SIGNATURE_MISMATCH' });
  });

  it('executa fluxo ponta-a-ponta mockado Worker -> HMAC -> Cloud Run ADC para todos os tipos de conta sem expor Gmail/UID e aplicando KV rate limit', async () => {
    const indexStore: Record<string, CloudRunPhoneIndexDoc> = {
      [computePhoneIndexIdCloudRun('244920000001')]: {
        exists: true,
        uid: 'uid_cr_legacy_synth',
        authEmail: 'u_244920000001@phone.jsmartservices.com',
        authMode: 'phone_synthetic',
        verificationState: 'legacy'
      },
      [computePhoneIndexIdCloudRun('244920000002')]: {
        exists: true,
        uid: 'uid_cr_pro_gmail',
        authEmail: 'pro.verified@gmail.com',
        authMode: 'verified_gmail',
        verificationState: 'verified'
      },
      [computePhoneIndexIdCloudRun('244956011985')]: {
        exists: true,
        uid: 'uid_stale_admin_synth',
        authEmail: 'u_244956011985@phone.jsmartservices.com',
        authMode: 'phone_synthetic',
        verificationState: 'legacy'
      }
    };

    const authAccounts: Record<string, { uid: string; password: string; disabled?: boolean }> = {
      'u_244920000001@phone.jsmartservices.com': { uid: 'uid_cr_legacy_synth', password: 'Password123' },
      'pro.verified@gmail.com': { uid: 'uid_cr_pro_gmail', password: 'Password123' },
      'legacy.unindexed@gmail.com': { uid: 'uid_cr_legacy_unindexed', password: 'Password123' },
      'jfigueiredo790@gmail.com': { uid: 'UK0UyCKLjcNgLUlBAJch8U9BADM2', password: 'AdminPassword123' },
      'disabled.user@gmail.com': { uid: 'uid_disabled', password: 'Password123', disabled: true }
    };
    indexStore[computePhoneIndexIdCloudRun('244920000009')] = {
      exists: true,
      uid: 'uid_disabled',
      authEmail: 'disabled.user@gmail.com',
      authMode: 'verified_gmail',
      verificationState: 'verified'
    };

    const oobCalls: Array<{ email?: string; continueUrl?: string }> = [];

    const mockIdentityFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, string>;

      if (url.includes('accounts:signInWithPassword')) {
        const acc = authAccounts[(body.email || '').toLowerCase()];
        if (!acc) {
          return new Response(JSON.stringify({ error: { message: 'EMAIL_NOT_FOUND' } }), { status: 400 });
        }
        if (acc.disabled) {
          return new Response(JSON.stringify({ error: { message: 'USER_DISABLED' } }), { status: 400 });
        }
        if (acc.password !== body.password) {
          return new Response(JSON.stringify({ error: { message: 'INVALID_PASSWORD' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ localId: acc.uid, idToken: 'mock-id', refreshToken: 'mock-ref' }), {
          status: 200
        });
      }

      if (url.includes('accounts:sendOobCode')) {
        oobCalls.push({ email: body.email, continueUrl: body.continueUrl });
        if (body.continueUrl && oobCalls.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'INVALID_CONTINUE_URI' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ email: body.email }), { status: 200 });
      }

      return new Response('Not Found', { status: 404 });
    };

    const mintedUids: string[] = [];
    const nowMs = 1_800_000_000_000;

    // Simula o salto HTTPS Cloudflare Worker -> Google Cloud Run
    const bridgeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url.startsWith(TEST_CLOUD_RUN_URL)).toBe(true);

      const headers = new Headers(init?.headers);
      const rawBody = String(init?.body || '');

      const hmacCheck = verifyCloudRunProxyRequest({
        proxySecret: TEST_PROXY_SECRET,
        timestampHeader: headers.get('x-jsmart-timestamp') || undefined,
        requestIdHeader: headers.get('x-jsmart-request-id') || undefined,
        signatureHeader: headers.get('x-jsmart-signature') || undefined,
        rawBody,
        nowMs
      });
      if (!hmacCheck.ok) {
        return new Response(JSON.stringify({ success: false, code: 'UNAUTHORIZED_PROXY_CALL' }), { status: 401 });
      }

      const deps = {
        readPhoneIndex: async (id: string) => indexStore[id] || { exists: false },
        createCustomToken: async (uid: string) => {
          mintedUids.push(uid);
          return `adc-custom-token-for:${uid}`;
        },
        webApiKey: TEST_WEB_API_KEY,
        fetchFn: mockIdentityFetch
      };

      const parsed = JSON.parse(rawBody);
      const handlerRes = url.endsWith('/internal/v1/auth/login')
        ? await handleCloudRunPhoneLogin(parsed, deps)
        : await handleCloudRunPhoneRecovery(parsed, deps);

      return new Response(JSON.stringify(handlerRes.body), {
        status: handlerRes.status,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    // 1. Conta antiga sem Gmail (sintética)
    const rSynth = await handleWorkerPhoneLogin({
      body: { phone: '+244920000001', password: 'Password123' },
      clientIp: '198.51.100.1',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rSynth.status).toBe(200);
    expect(rSynth.body).toEqual({ success: true, customToken: 'adc-custom-token-for:uid_cr_legacy_synth' });

    // 2. Conta profissional com Gmail verificado (zero exposição de Gmail)
    const rPro = await handleWorkerPhoneLogin({
      body: { phone: '+244920000002', password: 'Password123' },
      clientIp: '198.51.100.2',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rPro.status).toBe(200);
    expect(rPro.body).toEqual({ success: true, customToken: 'adc-custom-token-for:uid_cr_pro_gmail' });
    expect(JSON.stringify(rPro.body)).not.toContain('pro.verified@gmail.com');

    // 3. Conta antiga não indexada via legacyEmail
    const rLegacy = await handleWorkerPhoneLogin({
      body: { phone: '+244920000003', password: 'Password123', legacyEmail: 'legacy.unindexed@gmail.com' },
      clientIp: '198.51.100.3',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rLegacy.status).toBe(200);
    expect(rLegacy.body).toEqual({ success: true, customToken: 'adc-custom-token-for:uid_cr_legacy_unindexed' });

    // 4. Super Admin protegido contra índice sintético desatualizado
    const rAdmin = await handleWorkerPhoneLogin({
      body: { phone: '+244956011985', password: 'AdminPassword123' },
      clientIp: '198.51.100.4',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rAdmin.status).toBe(200);
    expect(rAdmin.body).toEqual({ success: true, customToken: 'adc-custom-token-for:UK0UyCKLjcNgLUlBAJch8U9BADM2' });

    // 5. Conta desativada -> 403 USER_DISABLED
    const rDisabled = await handleWorkerPhoneLogin({
      body: { phone: '+244920000009', password: 'Password123' },
      clientIp: '198.51.100.5',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rDisabled.status).toBe(403);
    expect(rDisabled.body.code).toBe('USER_DISABLED');

    // 6. Anti-enumeração absoluta: senha errada vs telefone inexistente devolvem 401 idêntico
    const rWrongPass = await handleWorkerPhoneLogin({
      body: { phone: '+244920000002', password: 'WrongPassword99' },
      clientIp: '198.51.100.6',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    const rMissing = await handleWorkerPhoneLogin({
      body: { phone: '+244920999999', password: 'WrongPassword99' },
      clientIp: '198.51.100.7',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rWrongPass.status).toBe(401);
    expect(rMissing.status).toBe(401);
    expect(rWrongPass.body).toEqual({
      success: false,
      code: 'INVALID_CREDENTIALS',
      message: GENERIC_LOGIN_FAILURE_MESSAGE
    });
    expect(rWrongPass.body).toEqual(rMissing.body);

    // 7. Bloqueio progressivo KV após 5 falhas no mesmo telefone
    for (let i = 0; i < 4; i += 1) {
      const f = await handleWorkerPhoneLogin({
        body: { phone: '+244920000002', password: 'WrongPassword99' },
        clientIp: '198.51.100.6',
        env: proxyEnv,
        fetchFn: bridgeFetch,
        nowMs: nowMs + (i + 1) * 100
      });
      expect(f.status).toBe(401);
    }
    const rLocked = await handleWorkerPhoneLogin({
      body: { phone: '+244920000002', password: 'Password123' },
      clientIp: '198.51.100.6',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs: nowMs + 2000
    });
    expect(rLocked.status).toBe(429);
    expect(rLocked.body.code).toBe('RATE_LIMITED');

    // 8. Recuperação por telefone via Cloud Run ADC sem expor Gmail + fallback continueUrl
    const rRec = await handleWorkerPhoneRecovery({
      body: { phone: '+244920000002' },
      clientIp: '198.51.100.8',
      env: proxyEnv,
      fetchFn: bridgeFetch,
      nowMs
    });
    expect(rRec.status).toBe(200);
    expect(rRec.body).toEqual({ success: true, message: GENERIC_PHONE_RECOVERY_MESSAGE });
    expect(JSON.stringify(rRec.body)).not.toContain('pro.verified@gmail.com');
    expect(oobCalls).toEqual([
      { email: 'pro.verified@gmail.com', continueUrl: OFFICIAL_RECOVERY_CONTINUE_URL },
      { email: 'pro.verified@gmail.com', continueUrl: undefined }
    ]);

    expect(mintedUids).toEqual([
      'uid_cr_legacy_synth',
      'uid_cr_pro_gmail',
      'uid_cr_legacy_unindexed',
      'UK0UyCKLjcNgLUlBAJch8U9BADM2'
    ]);
  });

  it('endpoint /api/v1/config indica workerAuthBackend=cloud_run_adc sem nunca expor URL nem segredo', async () => {
    const mockAssets = { fetch: async () => new Response('ok') };
    const resp = await workerEntry.fetch(
      new Request('https://jsmartservices.com/api/v1/config', { method: 'GET' }),
      { ...proxyEnv, ASSETS: mockAssets }
    );
    const json = (await resp.json()) as Record<string, unknown>;
    expect(json.workerAuthConfigured).toBe(true);
    expect(json.workerAuthBackend).toBe('cloud_run_adc');
    expect(json.strictWorkerAuthOnly).toBe(false);
    expect(JSON.stringify(json)).not.toContain(TEST_CLOUD_RUN_URL);
    expect(JSON.stringify(json)).not.toContain(TEST_PROXY_SECRET);
  });

  it('auditoria estrutural: cloud-run-auth usa ADC puro (zero chave JSON), base nomeada correta, container non-root e regras de transição intactas', () => {
    const rootDir = resolve(__dirname);
    const adminSrc = readFileSync(resolve(rootDir, 'cloud-run-auth/src/firebaseAdmin.ts'), 'utf8');
    const indexSrc = readFileSync(resolve(rootDir, 'cloud-run-auth/src/index.ts'), 'utf8');
    const dockerSrc = readFileSync(resolve(rootDir, 'cloud-run-auth/Dockerfile'), 'utf8');
    const wranglerSrc = readFileSync(resolve(rootDir, 'wrangler.json'), 'utf8');
    const rulesSrc = readFileSync(resolve(rootDir, 'firestore.rules'), 'utf8');

    // ADC puro sem chaves JSON nem cert()
    expect(adminSrc).toContain('initializeApp({ projectId })');
    expect(adminSrc).toContain('getFirestore(cachedApp, databaseId)');
    expect(adminSrc).toContain('createCustomToken(uid)');
    expect(adminSrc).not.toContain('cert(');
    expect(adminSrc).not.toContain('PRIVATE KEY');

    // Hardening HTTP no Cloud Run
    expect(indexSrc).toContain("app.disable('x-powered-by')");
    expect(indexSrc).toContain('verifyCloudRunProxyRequest');
    expect(indexSrc).toContain('DEFAULT_FIREBASE_PROJECT_ID');
    expect(indexSrc).toContain('DEFAULT_FIRESTORE_DATABASE_ID');

    // Container não-root
    expect(dockerSrc).toContain('USER node');

    // Sem efeitos em produção: wrangler.json mantém STRICT_WORKER_AUTH_ONLY=false e firestore.rules em transição
    expect(wranglerSrc).toContain(DEFAULT_FIREBASE_PROJECT_ID);
    expect(wranglerSrc).toContain(DEFAULT_FIRESTORE_DATABASE_ID);
    expect(wranglerSrc).toContain('"STRICT_WORKER_AUTH_ONLY": "false"');
    expect(wranglerSrc).not.toContain('CLOUD_RUN_PROXY_SECRET');
    expect(rulesSrc).toContain("allow get: if isValidId(phoneHash) && phoneHash.matches('^ph_[a-f0-9]{16,64}$');");
  });

  it('servidor HTTP real do Cloud Run (Express): valida /healthz, 405, 415, 413 JSON, 401, 409 replay, 200 HMAC e 503 de rede upstream', async () => {
    const { createCloudRunAuthApp } = await import('./cloud-run-auth/src/index');

    let simulateNetworkDown = false;
    const app = createCloudRunAuthApp({
      getConfig: () => ({
        projectId: DEFAULT_FIREBASE_PROJECT_ID,
        databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
        webApiKey: TEST_WEB_API_KEY,
        proxySecret: TEST_PROXY_SECRET
      }),
      deps: {
        readPhoneIndex: async (id) =>
          id === computePhoneIndexIdCloudRun('244921112233')
            ? {
                exists: true,
                uid: 'uid_http_test_pro',
                authEmail: 'http.test.pro@gmail.com',
                authMode: 'verified_gmail',
                verificationState: 'verified'
              }
            : { exists: false },
        createCustomToken: async (uid) => `http-adc-token:${uid}`,
        fetchFn: async () => {
          if (simulateNetworkDown) {
            throw new Error('ECONNRESET');
          }
          return new Response(
            JSON.stringify({ localId: 'uid_http_test_pro', idToken: 'mock-id', refreshToken: 'mock-ref' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }
    });

    const server = await new Promise<import('node:http').Server>((resolveServer) => {
      const s = app.listen(0, '127.0.0.1', () => resolveServer(s));
    });

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Invalid server address');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // 1. /healthz
      const healthRes = await fetch(`${baseUrl}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('cache-control')).toBe('no-store');
      expect(healthRes.headers.get('x-powered-by')).toBeNull();
      const healthJson = (await healthRes.json()) as Record<string, unknown>;
      expect(healthJson).toEqual({
        status: 'ok',
        service: 'jsmart-cloud-run-auth',
        authMode: 'cloud_run_adc',
        projectId: DEFAULT_FIREBASE_PROJECT_ID,
        databaseConfigured: true,
        configured: true
      });

      // 2. GET -> 405 Method Not Allowed
      const methodRes = await fetch(`${baseUrl}/internal/v1/auth/login`, { method: 'GET' });
      expect(methodRes.status).toBe(405);
      expect(methodRes.headers.get('allow')).toBe('POST');

      // 3. Content-Type inválido -> 415
      const ctRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'plain'
      });
      expect(ctRes.status).toBe(415);

      // 4. Payload > 4 KB -> 413 JSON estrito (sem HTML)
      const bigBody = JSON.stringify({ phone: '+244921112233', password: 'x'.repeat(5000) });
      const bigRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bigBody
      });
      expect(bigRes.status).toBe(413);
      expect(bigRes.headers.get('cache-control')).toBe('no-store');
      expect(bigRes.headers.get('content-type') || '').toContain('application/json');

      // 5. Chamada sem assinatura HMAC -> 401
      const unauthRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+244921112233', password: 'Password123' })
      });
      expect(unauthRes.status).toBe(401);

      // 6. Chamada HMAC assinada válida -> 200 Custom Token
      const validBody = JSON.stringify({ phone: '+244921112233', password: 'Password123' });
      const ts = String(Math.floor(Date.now() / 1000));
      const reqId = 'http-live-hmac-0001';
      const sig = await signCloudRunProxyRequest({
        secret: TEST_PROXY_SECRET,
        timestamp: ts,
        requestId: reqId,
        rawBody: validBody
      });
      const okRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-JSmart-Timestamp': ts,
          'X-JSmart-Request-Id': reqId,
          'X-JSmart-Signature': sig
        },
        body: validBody
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('cache-control')).toBe('no-store');
      const okJson = (await okRes.json()) as Record<string, unknown>;
      expect(okJson).toEqual({ success: true, customToken: 'http-adc-token:uid_http_test_pro' });
      expect(JSON.stringify(okJson)).not.toContain('http.test.pro@gmail.com');

      // 7. Replay com mesmo X-JSmart-Request-Id -> 409
      const replayRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-JSmart-Timestamp': ts,
          'X-JSmart-Request-Id': reqId,
          'X-JSmart-Signature': sig
        },
        body: validBody
      });
      expect(replayRes.status).toBe(409);

      // 8. Falha transitória de rede no Identity Toolkit -> 503 (nunca 401 nem hang do Express 4)
      simulateNetworkDown = true;
      const reqIdNet = 'http-live-hmac-0002';
      const sigNet = await signCloudRunProxyRequest({
        secret: TEST_PROXY_SECRET,
        timestamp: ts,
        requestId: reqIdNet,
        rawBody: validBody
      });
      const netErrRes = await fetch(`${baseUrl}/internal/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-JSmart-Timestamp': ts,
          'X-JSmart-Request-Id': reqIdNet,
          'X-JSmart-Signature': sigNet
        },
        body: validBody
      });
      expect(netErrRes.status).toBe(503);
      const netErrJson = (await netErrRes.json()) as Record<string, unknown>;
      expect(netErrJson.code).toBe('AUTH_BACKEND_TEMPORARILY_UNAVAILABLE');
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
