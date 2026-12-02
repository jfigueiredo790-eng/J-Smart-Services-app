import express, { type NextFunction, type Request, type Response } from 'express';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_FIREBASE_PROJECT_ID,
  DEFAULT_FIRESTORE_DATABASE_ID,
  handleCloudRunPhoneLogin,
  handleCloudRunPhoneRecovery,
  verifyCloudRunProxyRequest,
  type CloudRunAuthDeps
} from './authCore.js';
import { mintCustomTokenViaAdc, readPhoneIndexViaAdc } from './firebaseAdmin.js';

const MAX_BODY_BYTES = 4096;

function setStrictNoCacheHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

export interface CloudRunRuntimeConfig {
  projectId: string;
  databaseId: string;
  webApiKey: string;
  proxySecret: string;
}

function getDefaultRuntimeConfig(): CloudRunRuntimeConfig {
  return {
    projectId: (process.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim(),
    databaseId: (process.env.FIREBASE_DATABASE_ID || DEFAULT_FIRESTORE_DATABASE_ID).trim(),
    webApiKey: (process.env.FIREBASE_WEB_API_KEY || '').trim(),
    proxySecret: (process.env.CLOUD_RUN_PROXY_SECRET || '').trim()
  };
}

export function createCloudRunAuthApp(options?: {
  getConfig?: () => CloudRunRuntimeConfig;
  deps?: Partial<CloudRunAuthDeps>;
}) {
  const getRuntimeConfig = options?.getConfig ?? getDefaultRuntimeConfig;
  const app = express();
  app.disable('x-powered-by');

  // Captura o corpo raw (limite rígido 4 KB) para validação criptográfica HMAC-SHA256
  app.use(
    express.text({
      type: 'application/json',
      limit: `${MAX_BODY_BYTES}b`
    })
  );

  // Middleware de erro JSON estrito (ex.: payload > 4 KB -> 413 sem vazar HTML ou stack trace)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      next();
      return;
    }
    setStrictNoCacheHeaders(res);
    const e = err as { status?: number; statusCode?: number; type?: string };
    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({ success: false, message: 'Pedido demasiado grande.' });
      return;
    }
    res.status(400).json({ success: false, message: 'Corpo de pedido inválido.' });
  });

  app.get('/healthz', (_req: Request, res: Response) => {
    const cfg = getRuntimeConfig();
    setStrictNoCacheHeaders(res);
    res.status(200).json({
      status: 'ok',
      service: 'jsmart-cloud-run-auth',
      authMode: 'cloud_run_adc',
      projectId: cfg.projectId,
      databaseConfigured: Boolean(cfg.databaseId),
      configured: Boolean(cfg.webApiKey && cfg.proxySecret.length >= 16)
    });
  });

  function authenticateWorkerProxy(req: Request, res: Response): { ok: true; body: unknown } | { ok: false } {
    const contentType = (req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      res.status(415).json({ success: false, message: 'Content-Type inválido. Utilize application/json.' });
      return { ok: false };
    }

    const rawBody = typeof req.body === 'string' ? req.body : '';
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
      res.status(413).json({ success: false, message: 'Pedido demasiado grande.' });
      return { ok: false };
    }

    const cfg = getRuntimeConfig();
    const verification = verifyCloudRunProxyRequest({
      proxySecret: cfg.proxySecret,
      timestampHeader: req.header('x-jsmart-timestamp') || undefined,
      requestIdHeader: req.header('x-jsmart-request-id') || undefined,
      signatureHeader: req.header('x-jsmart-signature') || undefined,
      rawBody
    });

    if ('code' in verification) {
      const status = verification.code === 'REPLAY_DETECTED' ? 409 : 401;
      res.status(status).json({
        success: false,
        code: 'UNAUTHORIZED_PROXY_CALL',
        message: 'Pedido não autorizado.'
      });
      return { ok: false };
    }

    try {
      const parsed = rawBody ? JSON.parse(rawBody) : {};
      return { ok: true, body: parsed };
    } catch {
      res.status(400).json({ success: false, message: 'Corpo JSON inválido.' });
      return { ok: false };
    }
  }

  app.all('/internal/v1/auth/login', async (req: Request, res: Response) => {
    setStrictNoCacheHeaders(res);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ success: false, message: 'Método não permitido.' });
      return;
    }

    const authCheck = authenticateWorkerProxy(req, res);
    if (!authCheck.ok) return;

    try {
      const cfg = getRuntimeConfig();
      const result = await handleCloudRunPhoneLogin(authCheck.body, {
        readPhoneIndex: options?.deps?.readPhoneIndex ?? readPhoneIndexViaAdc,
        createCustomToken: options?.deps?.createCustomToken ?? mintCustomTokenViaAdc,
        webApiKey: options?.deps?.webApiKey ?? cfg.webApiKey,
        fetchFn: options?.deps?.fetchFn
      });

      if (result.retryAfterSeconds) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
      }
      res.status(result.status).json(result.body);
    } catch {
      res.status(503).json({
        success: false,
        code: 'AUTH_BACKEND_TEMPORARILY_UNAVAILABLE',
        message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.'
      });
    }
  });

  app.all('/internal/v1/auth/recovery/by-phone', async (req: Request, res: Response) => {
    setStrictNoCacheHeaders(res);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ success: false, message: 'Método não permitido.' });
      return;
    }

    const authCheck = authenticateWorkerProxy(req, res);
    if (!authCheck.ok) return;

    try {
      const cfg = getRuntimeConfig();
      const result = await handleCloudRunPhoneRecovery(authCheck.body, {
        readPhoneIndex: options?.deps?.readPhoneIndex ?? readPhoneIndexViaAdc,
        createCustomToken: options?.deps?.createCustomToken ?? mintCustomTokenViaAdc,
        webApiKey: options?.deps?.webApiKey ?? cfg.webApiKey,
        fetchFn: options?.deps?.fetchFn
      });

      if (result.retryAfterSeconds) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
      }
      res.status(result.status).json(result.body);
    } catch {
      res.status(503).json({
        success: false,
        code: 'RECOVERY_BACKEND_UNAVAILABLE',
        message: 'Não foi possível processar o pedido de recuperação neste momento. Tente novamente em instantes.'
      });
    }
  });

  app.use((_req: Request, res: Response) => {
    setStrictNoCacheHeaders(res);
    res.status(404).json({ success: false, message: 'Rota não encontrada.' });
  });

  return app;
}

const isDirectEntrypoint =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  const app = createCloudRunAuthApp();
  const PORT = Number(process.env.PORT) || 8080;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`jsmart-cloud-run-auth listening on port ${PORT} (ADC mode)`);
  });

  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
  });
}
