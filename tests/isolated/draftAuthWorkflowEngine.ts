/**
 * FASE C2 — MOTOR EXPERIMENTAL ISOLADO DE AUTENTICAÇÃO, REGISTO ATÓMICO,
 * CONFIRMAÇÃO MULTI-DISPOSITIVO, CONTAS ÓRFÃS E RECUPERAÇÃO (DRAFT).
 *
 * Executa 100% em memória com injeção de falhas e controlo de relógio.
 * ZERO ligação ao Firebase de produção "tuned-xray-hxctm".
 */

import {
  AccountRoleChoice,
  ResendCooldownState,
  checkVerificationResendAllowance,
  computeEmailIndexIdDraft,
  computePhoneIndexIdDraft,
  normalizeAngolaPhoneDraft,
  validatePersonalFullName,
  validateStrictGmail
} from './draftRegistrationValidation';
import {
  DraftFirestoreRulesSimulator,
  SimAuthContext,
  SimBatchOp,
  simTimestamp
} from './draftRulesEvaluator';

export interface SimAuthUserRecord {
  uid: string;
  email: string;
  password: string;
  emailVerified: boolean;
  createdAtMs: number;
}

export interface SimActionCodeRecord {
  oobCode: string;
  uid: string;
  mode: 'verifyEmail' | 'resetPassword';
  expiresAtMs: number;
  used: boolean;
}

export interface FaultInjectionConfig {
  failAuthCreate?: boolean;
  failBatchWrite?: boolean;
  failDeleteUserAttempts?: number; // nº de falhas antes de suceder (ex.: 99 = falha permanente -> conta órfã)
  failSendVerificationEmail?: boolean;
}

export interface SimulatedFirebaseBackend {
  rulesDb: DraftFirestoreRulesSimulator;
  authUsersByUid: Map<string, SimAuthUserRecord>;
  authUidByEmail: Map<string, string>;
  actionCodes: Map<string, SimActionCodeRecord>;
  currentSessionUid: string | null;
  faults: FaultInjectionConfig;
  sentEmailsLog: Array<{ to: string; type: 'verifyEmail' | 'resetPassword'; oobCode: string; sentAtMs: number }>;
  uidCounter: number;
}

export function createIsolatedBackend(initialNowMs = Date.parse('2026-12-01T12:00:00.000Z')): SimulatedFirebaseBackend {
  return {
    rulesDb: new DraftFirestoreRulesSimulator(initialNowMs),
    authUsersByUid: new Map(),
    authUidByEmail: new Map(),
    actionCodes: new Map(),
    currentSessionUid: null,
    faults: {},
    sentEmailsLog: [],
    uidCounter: 1
  };
}

export function getAuthContext(backend: SimulatedFirebaseBackend, uid: string | null): SimAuthContext | null {
  if (!uid) return null;
  const rec = backend.authUsersByUid.get(uid);
  if (!rec) return null;
  return {
    uid: rec.uid,
    email: rec.email,
    emailVerified: rec.emailVerified
  };
}

export interface RegisterNewAccountInput {
  fullName: string;
  phone: string;
  gmail: string;
  password: string;
  accountType: AccountRoleChoice;
}

export interface RegisterNewAccountResult {
  ok: boolean;
  uid?: string;
  status?: 'PENDING_EMAIL_VERIFICATION';
  verificationOobCode?: string;
  batchReadCalls?: number;
  rolledBackAuthUser?: boolean;
  orphanDetected?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Registo atómico de NOVA conta com Gmail obrigatório:
 * 1. Valida nome pessoal, telefone +244, Gmail estrito (@gmail.com) e palavra-passe.
 * 2. Cria utilizador no Firebase Auth com o Gmail real.
 * 3. Executa writeBatch() atómico (phone_login_index + email_uniqueness_index + users/{uid} + professionals/{uid} se aplicável).
 *    NÃO cria professionals_public/{uid} antes da confirmação do Gmail!
 *    Se um índice já existir com reserva > 72h não confirmada, tenta update (reclamação segura).
 * 4. Em QUALQUER falha no writeBatch(), faz rollback com deleteUser() (até 2 retries) + signOut().
 *    ZERO .catch() silencioso!
 * 5. Envia link de verificação de Gmail (oobCode válido por 24h).
 */
export async function registerNewAccountWithAtomicBatch(
  backend: SimulatedFirebaseBackend,
  input: RegisterNewAccountInput
): Promise<RegisterNewAccountResult> {
  const nameCheck = validatePersonalFullName(input.fullName);
  if (!nameCheck.valid) {
    return { ok: false, errorCode: nameCheck.errorCode, errorMessage: nameCheck.errorMessage };
  }

  const phoneCheck = normalizeAngolaPhoneDraft(input.phone);
  if (!phoneCheck.valid) {
    return { ok: false, errorCode: phoneCheck.errorCode, errorMessage: phoneCheck.errorMessage };
  }

  const gmailCheck = validateStrictGmail(input.gmail);
  if (!gmailCheck.valid) {
    return { ok: false, errorCode: gmailCheck.errorCode, errorMessage: gmailCheck.errorMessage };
  }

  if (!input.password || input.password.length < 6) {
    return {
      ok: false,
      errorCode: 'WEAK_PASSWORD',
      errorMessage: 'A palavra-passe deve ter pelo menos 6 caracteres.'
    };
  }

  if (backend.faults.failAuthCreate) {
    return {
      ok: false,
      errorCode: 'NETWORK_AUTH_CREATE_FAILED',
      errorMessage: 'Falha de rede ao criar conta de autenticação. Tente novamente.'
    };
  }

  // Firebase Auth verifica unicidade literal do e-mail de Auth
  if (backend.authUidByEmail.has(gmailCheck.normalizedEmail)) {
    // Verifica se o e-mail pertence a uma reserva pendente expirada (>72h) ou ativa
    return {
      ok: false,
      errorCode: 'AUTH_EMAIL_ALREADY_IN_USE',
      errorMessage: 'Este endereço Gmail já está associado a uma conta ou reserva ativa.'
    };
  }

  // Simula latência assíncrona mínima para permitir testes reais de concorrência Promise.all
  await Promise.resolve();

  const uid = `uid_new_${backend.uidCounter++}`;
  const nowMs = backend.rulesDb.nowMs;
  const authRecord: SimAuthUserRecord = {
    uid,
    email: gmailCheck.normalizedEmail,
    password: input.password,
    emailVerified: false,
    createdAtMs: nowMs
  };

  backend.authUsersByUid.set(uid, authRecord);
  backend.authUidByEmail.set(gmailCheck.normalizedEmail, uid);
  backend.currentSessionUid = uid;

  // Decide create vs update (reclaim >72h) no phone_login_index e email_uniqueness_index
  // NOTA: Em produção, o cliente tenta blind create primeiro; se receber ALREADY_EXISTS/PERMISSION_DENIED,
  // tenta blind update que as Firestore Rules só autorizam se isExpiredPendingIndex(existing()) for true!
  const buildBatchOps = (phoneOp: 'create' | 'update', emailOp: 'create' | 'update'): SimBatchOp[] => {
    const serverTs = simTimestamp(backend.rulesDb.nowMs);
    const isoNow = new Date(backend.rulesDb.nowMs).toISOString();

    const ops: SimBatchOp[] = [
      {
        collection: 'phone_login_index',
        docId: phoneCheck.phoneIndexId,
        op: phoneOp,
        incoming: {
          uid,
          authMode: 'verified_gmail',
          authEmail: gmailCheck.normalizedEmail,
          hasRealEmail: true,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: serverTs,
          updatedAt: isoNow
        }
      },
      {
        collection: 'email_uniqueness_index',
        docId: gmailCheck.emailIndexId,
        op: emailOp,
        incoming: {
          uid,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: serverTs,
          updatedAt: isoNow
        }
      },
      {
        collection: 'users',
        docId: uid,
        op: 'create',
        incoming: {
          id: uid,
          name: nameCheck.normalizedName,
          phone: phoneCheck.e164,
          phoneE164: phoneCheck.e164,
          email: gmailCheck.normalizedEmail,
          emailCanonical: gmailCheck.canonicalEmail,
          role: input.accountType === 'profissional' ? 'profissional' : 'cliente',
          accountType: input.accountType,
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: serverTs,
          createdAt: isoNow
        }
      }
    ];

    if (input.accountType === 'profissional' || input.accountType === 'duplo') {
      ops.push({
        collection: 'professionals',
        docId: uid,
        op: 'create',
        incoming: {
          id: uid,
          name: nameCheck.normalizedName,
          phone: phoneCheck.e164,
          phoneE164: phoneCheck.e164,
          email: gmailCheck.normalizedEmail,
          emailCanonical: gmailCheck.canonicalEmail,
          role: 'profissional',
          accountType: input.accountType,
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: serverTs,
          createdAt: isoNow
        }
      });
    }

    return ops;
  };

  const authCtx = getAuthContext(backend, uid);

  const attemptBatchWithLazyReclaim = () => {
    if (backend.faults.failBatchWrite) {
      return {
        allowed: false,
        totalReadCalls: 0,
        maxSingleDocReadCalls: 0,
        reason: 'NETWORK_BATCH_WRITE_FAILED'
      };
    }

    // 1. Tenta blind create nos dois índices (0 get() nas rules!)
    const firstTry = backend.rulesDb.executeBatch(authCtx, buildBatchOps('create', 'create'));
    if (firstTry.allowed) return firstTry;

    // 2. Se colidiu por ALREADY_EXISTS, tenta reclamação condicional (>72h) via update
    // (o cliente NÃO lê email_uniqueness_index; as rules decidem server-side se expirou!)
    const combos: Array<['create' | 'update', 'create' | 'update']> = [
      ['update', 'create'],
      ['create', 'update'],
      ['update', 'update']
    ];
    for (const [pOp, eOp] of combos) {
      const retry = backend.rulesDb.executeBatch(authCtx, buildBatchOps(pOp, eOp));
      if (retry.allowed) return retry;
    }

    return firstTry;
  };

  // Outro yield assíncrono para stress-test de corrida simultânea entre duas chamadas Promise.all
  await Promise.resolve();

  const batchResult = attemptBatchWithLazyReclaim();

  if (!batchResult.allowed) {
    // Rollback obrigatório do utilizador recém-criado no Auth (até 2 retries)
    let deleteSucceeded = false;
    let remainingFaults = backend.faults.failDeleteUserAttempts ?? 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (remainingFaults > 0) {
        remainingFaults -= 1;
        continue;
      }
      backend.authUsersByUid.delete(uid);
      if (backend.authUidByEmail.get(gmailCheck.normalizedEmail) === uid) {
        backend.authUidByEmail.delete(gmailCheck.normalizedEmail);
      }
      deleteSucceeded = true;
      break;
    }

    // Nunca deixar sessão pendurada após rollback
    if (backend.currentSessionUid === uid) {
      backend.currentSessionUid = null;
    }

    return {
      ok: false,
      rolledBackAuthUser: deleteSucceeded,
      orphanDetected: !deleteSucceeded,
      errorCode: batchResult.reason.includes('phone_login_index')
        ? 'PHONE_ALREADY_REGISTERED'
        : batchResult.reason.includes('email_uniqueness_index')
          ? 'GMAIL_ALREADY_REGISTERED'
          : batchResult.reason,
      errorMessage: !deleteSucceeded
        ? 'Falha na gravação e na limpeza imediata; conta marcada para limpeza órfã segura.'
        : 'Não foi possível concluir o registo porque o telefone ou Gmail já está reservado ou em uso.'
    };
  }

  // Gera e "envia" o link de verificação (oobCode válido por 24h)
  if (backend.faults.failSendVerificationEmail) {
    return {
      ok: true,
      uid,
      status: 'PENDING_EMAIL_VERIFICATION',
      batchReadCalls: batchResult.totalReadCalls,
      errorCode: 'VERIFICATION_EMAIL_SEND_DEFERRED',
      errorMessage: 'Conta reservada, mas o envio imediato falhou. Utilize o botão Reenviar link.'
    };
  }

  const oobCode = issueActionCode(backend, uid, 'verifyEmail', 24 * 60 * 60 * 1000);

  return {
    ok: true,
    uid,
    status: 'PENDING_EMAIL_VERIFICATION',
    verificationOobCode: oobCode,
    batchReadCalls: batchResult.totalReadCalls
  };
}

export function issueActionCode(
  backend: SimulatedFirebaseBackend,
  uid: string,
  mode: 'verifyEmail' | 'resetPassword',
  ttlMs: number
): string {
  const user = backend.authUsersByUid.get(uid);
  if (!user) throw new Error(`Auth user ${uid} not found`);
  const oobCode = `${mode}_${uid}_${backend.rulesDb.nowMs}_${backend.sentEmailsLog.length + 1}`;
  backend.actionCodes.set(oobCode, {
    oobCode,
    uid,
    mode,
    expiresAtMs: backend.rulesDb.nowMs + ttlMs,
    used: false
  });
  backend.sentEmailsLog.push({
    to: user.email,
    type: mode,
    oobCode,
    sentAtMs: backend.rulesDb.nowMs
  });
  return oobCode;
}

export interface ConfirmEmailResult {
  ok: boolean;
  uid?: string;
  activatedImmediately: boolean;
  needsPhoneLogin: boolean;
  errorCode?: 'AUTH_INVALID_ACTION_CODE' | 'AUTH_EXPIRED_ACTION_CODE';
  errorMessage?: string;
}

/**
 * Confirmação de Gmail a partir de QUALQUER dispositivo (mesmo dispositivo autenticado
 * OU outro dispositivo sem sessão autenticada: currentSessionUid === null).
 *
 * - Executa applyActionCode(oobCode) (opera no Firebase Auth sem exigir sessão).
 * - Se existir sessão ativa correspondente ao mesmo uid (Dispositivo A), ativa imediatamente.
 * - Se não existir sessão ativa (Dispositivo B), marca emailVerified=true no Auth e devolve
 *   needsPhoneLogin: true para o utilizador entrar com telefone + palavra-passe e disparar
 *   a ativação idempotente no primeiro login.
 */
export function confirmEmailOnAnyDevice(
  backend: SimulatedFirebaseBackend,
  oobCode: string,
  deviceSessionUid: string | null
): ConfirmEmailResult {
  const codeRec = backend.actionCodes.get(oobCode);
  if (!codeRec || codeRec.mode !== 'verifyEmail' || codeRec.used) {
    return {
      ok: false,
      activatedImmediately: false,
      needsPhoneLogin: false,
      errorCode: 'AUTH_INVALID_ACTION_CODE',
      errorMessage: 'Este link de confirmação já foi utilizado ou é inválido.'
    };
  }

  if (backend.rulesDb.nowMs > codeRec.expiresAtMs) {
    return {
      ok: false,
      activatedImmediately: false,
      needsPhoneLogin: false,
      errorCode: 'AUTH_EXPIRED_ACTION_CODE',
      errorMessage: 'Este link de confirmação expirou. Inicie sessão com o seu telefone e solicite um novo link.'
    };
  }

  const authUser = backend.authUsersByUid.get(codeRec.uid);
  if (!authUser) {
    return {
      ok: false,
      activatedImmediately: false,
      needsPhoneLogin: false,
      errorCode: 'AUTH_INVALID_ACTION_CODE',
      errorMessage: 'Conta associada ao link não encontrada.'
    };
  }

  // applyActionCode: consome o oobCode e marca emailVerified=true no Firebase Auth
  codeRec.used = true;
  authUser.emailVerified = true;

  // Se o link foi aberto no mesmo dispositivo com a sessão desse utilizador autenticada:
  if (deviceSessionUid === codeRec.uid) {
    const activation = finalizeVerifiedAccountActivationIfNeeded(backend, codeRec.uid);
    return {
      ok: activation.ok,
      uid: codeRec.uid,
      activatedImmediately: activation.ok,
      needsPhoneLogin: false
    };
  }

  // Dispositivo B sem sessão autenticada (ou outra sessão): Gmail confirmado no Auth;
  // Firestore será ativado de forma idempotente no próximo login por telefone ou no reload do Dispositivo A.
  return {
    ok: true,
    uid: codeRec.uid,
    activatedImmediately: false,
    needsPhoneLogin: true
  };
}

export interface ActivationResult {
  ok: boolean;
  alreadyActive: boolean;
  publishedPublicPro: boolean;
  batchReadCalls: number;
  errorCode?: string;
}

/**
 * Ativação idempotente de conta recém-confirmada.
 * Chamada no Dispositivo A (botão "Já confirmei" / reload), no Dispositivo B (primeiro login por telefone)
 * ou em onAuthStateChanged após refresh do token.
 */
export function finalizeVerifiedAccountActivationIfNeeded(
  backend: SimulatedFirebaseBackend,
  uid: string
): ActivationResult {
  const authCtx = getAuthContext(backend, uid);
  if (!authCtx || !authCtx.emailVerified) {
    return {
      ok: false,
      alreadyActive: false,
      publishedPublicPro: false,
      batchReadCalls: 0,
      errorCode: 'EMAIL_NOT_VERIFIED_IN_AUTH'
    };
  }

  const userDoc = backend.rulesDb.getRawDoc('users', uid);
  if (!userDoc) {
    return {
      ok: false,
      alreadyActive: false,
      publishedPublicPro: false,
      batchReadCalls: 0,
      errorCode: 'USER_PROFILE_NOT_FOUND'
    };
  }

  // Contas legadas ou já ativas: no-op idempotente
  if (userDoc.emailVerificationRequired !== true || userDoc.accountActivationStatus === 'ACTIVE') {
    return {
      ok: true,
      alreadyActive: true,
      publishedPublicPro: Boolean(backend.rulesDb.getRawDoc('professionals_public', uid)),
      batchReadCalls: 0
    };
  }

  const isoNow = new Date(backend.rulesDb.nowMs).toISOString();
  const phoneIndexId = computePhoneIndexIdDraft(String(userDoc.phone));
  const emailIndexId = computeEmailIndexIdDraft(String(userDoc.emailCanonical || userDoc.email));

  const existingPhoneIdx = backend.rulesDb.getRawDoc('phone_login_index', phoneIndexId);
  const existingEmailIdx = backend.rulesDb.getRawDoc('email_uniqueness_index', emailIndexId);

  const ops: SimBatchOp[] = [
    {
      collection: 'users',
      docId: uid,
      op: 'update',
      incoming: {
        ...userDoc,
        emailVerified: true,
        accountActivationStatus: 'ACTIVE',
        verified: true,
        updatedAt: isoNow
      }
    }
  ];

  if (existingPhoneIdx && existingPhoneIdx.uid === uid) {
    ops.push({
      collection: 'phone_login_index',
      docId: phoneIndexId,
      op: 'update',
      incoming: {
        ...existingPhoneIdx,
        verificationState: 'verified',
        updatedAt: isoNow
      }
    });
  }

  if (existingEmailIdx && existingEmailIdx.uid === uid) {
    ops.push({
      collection: 'email_uniqueness_index',
      docId: emailIndexId,
      op: 'update',
      incoming: {
        ...existingEmailIdx,
        verificationState: 'verified',
        updatedAt: isoNow
      }
    });
  }

  let willPublishPublicPro = false;
  const existingPrivatePro = backend.rulesDb.getRawDoc('professionals', uid);
  if (existingPrivatePro) {
    ops.push({
      collection: 'professionals',
      docId: uid,
      op: 'update',
      incoming: {
        ...existingPrivatePro,
        emailVerified: true,
        accountActivationStatus: 'ACTIVE',
        verified: true,
        updatedAt: isoNow
      }
    });

    if (!backend.rulesDb.getRawDoc('professionals_public', uid)) {
      willPublishPublicPro = true;
      ops.push({
        collection: 'professionals_public',
        docId: uid,
        op: 'create',
        incoming: {
          id: uid,
          name: existingPrivatePro.name,
          role: 'profissional',
          accountType: existingPrivatePro.accountType,
          verified: true,
          status: 'disponivel',
          categories: []
        }
      });
    }
  }

  const res = backend.rulesDb.executeBatch(authCtx, ops);
  if (!res.allowed) {
    return {
      ok: false,
      alreadyActive: false,
      publishedPublicPro: false,
      batchReadCalls: res.totalReadCalls,
      errorCode: res.reason
    };
  }

  return {
    ok: true,
    alreadyActive: false,
    publishedPublicPro: willPublishPublicPro || Boolean(backend.rulesDb.getRawDoc('professionals_public', uid)),
    batchReadCalls: res.totalReadCalls
  };
}

export interface OrphanDetectionResult {
  isOrphan: boolean;
  isLoggedIn: boolean;
  cleanedUp: boolean;
  reason: string;
}

/**
 * Deteção e limpeza segura de conta órfã (dupla falha: Auth criou utilizador,
 * writeBatch falhou E deleteUser() também falhou por queda de rede).
 * Regra absoluta: NUNCA apaga contas legadas nem contas verificadas!
 */
export function detectAndCleanOrphanIncompleteRegistration(
  backend: SimulatedFirebaseBackend,
  uid: string
): OrphanDetectionResult {
  const authRec = backend.authUsersByUid.get(uid);
  if (!authRec) {
    return { isOrphan: false, isLoggedIn: false, cleanedUp: false, reason: 'NO_AUTH_RECORD' };
  }

  const userDoc = backend.rulesDb.getRawDoc('users', uid);
  const proDoc = backend.rulesDb.getRawDoc('professionals', uid);

  // Conta tem perfil no Firestore -> legítima (legada, pendente normal ou ativa)
  if (userDoc || proDoc) {
    return { isOrphan: false, isLoggedIn: true, cleanedUp: false, reason: 'PROFILE_EXISTS' };
  }

  // Conta verificada ou de domínio sintético legado sem doc -> NÃO apagar automaticamente (proteção anti-falso-positivo)
  if (authRec.emailVerified || authRec.email.endsWith('@phone.jsmartservices.com')) {
    return {
      isOrphan: false,
      isLoggedIn: false,
      cleanedUp: false,
      reason: 'PROTECTED_VERIFIED_OR_SYNTHETIC_ACCOUNT'
    };
  }

  // Órfã confirmada: !emailVerified + ausência total de users/{uid} e professionals/{uid}
  backend.authUsersByUid.delete(uid);
  if (backend.authUidByEmail.get(authRec.email) === uid) {
    backend.authUidByEmail.delete(authRec.email);
  }
  if (backend.currentSessionUid === uid) {
    backend.currentSessionUid = null;
  }

  return {
    isOrphan: true,
    isLoggedIn: false,
    cleanedUp: true,
    reason: 'ORPHAN_INCOMPLETE_REGISTRATION_CLEANED'
  };
}

export interface PhoneLoginResult {
  ok: boolean;
  uid?: string;
  accountKind?: 'legacy_client' | 'legacy_pro' | 'legacy_dual' | 'legacy_admin' | 'new_pending' | 'new_verified';
  isLoggedIn: boolean;
  requiresEmailVerificationScreen: boolean;
  autoActivatedOnLogin: boolean;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Login EXCLUSIVAMENTE por telefone angolano (+244) + palavra-passe.
 * Nunca aceita e-mail como identificador de início de sessão.
 */
export function loginWithPhoneOnly(
  backend: SimulatedFirebaseBackend,
  phoneInput: string,
  password: string
): PhoneLoginResult {
  if (phoneInput.includes('@')) {
    return {
      ok: false,
      isLoggedIn: false,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false,
      errorCode: 'EMAIL_LOGIN_FORBIDDEN',
      errorMessage: 'O início de sessão deve ser feito apenas com o seu número de telefone (+244) e palavra-passe.'
    };
  }

  const phoneCheck = normalizeAngolaPhoneDraft(phoneInput);
  if (!phoneCheck.valid) {
    return {
      ok: false,
      isLoggedIn: false,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false,
      errorCode: phoneCheck.errorCode,
      errorMessage: phoneCheck.errorMessage
    };
  }

  const phoneIdx = backend.rulesDb.getRawDoc('phone_login_index', phoneCheck.phoneIndexId);
  if (!phoneIdx || typeof phoneIdx.authEmail !== 'string') {
    return {
      ok: false,
      isLoggedIn: false,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false,
      errorCode: 'INVALID_CREDENTIALS',
      errorMessage: 'Telefone ou palavra-passe incorretos.'
    };
  }

  const authUid = backend.authUidByEmail.get(phoneIdx.authEmail);
  const authRec = authUid ? backend.authUsersByUid.get(authUid) : undefined;
  if (!authRec || authRec.password !== password) {
    return {
      ok: false,
      isLoggedIn: false,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false,
      errorCode: 'INVALID_CREDENTIALS',
      errorMessage: 'Telefone ou palavra-passe incorretos.'
    };
  }

  backend.currentSessionUid = authRec.uid;
  const userDoc = backend.rulesDb.getRawDoc('users', authRec.uid);

  if (!userDoc) {
    const orphanCheck = detectAndCleanOrphanIncompleteRegistration(backend, authRec.uid);
    return {
      ok: false,
      isLoggedIn: false,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false,
      errorCode: orphanCheck.isOrphan ? 'INCOMPLETE_REGISTRATION_RESET' : 'PROFILE_MISSING',
      errorMessage: 'O registo anterior foi interrompido. Pode criar a sua conta novamente.'
    };
  }

  // Conta legada (sem emailVerificationRequired === true): entra diretamente SEM bloqueios!
  if (userDoc.emailVerificationRequired !== true) {
    const kind =
      userDoc.role === 'admin'
        ? 'legacy_admin'
        : userDoc.accountType === 'duplo'
          ? 'legacy_dual'
          : userDoc.role === 'profissional'
            ? 'legacy_pro'
            : 'legacy_client';

    return {
      ok: true,
      uid: authRec.uid,
      accountKind: kind,
      isLoggedIn: true,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: false
    };
  }

  // Nova conta com Gmail confirmado no Auth (ex.: confirmou no Dispositivo B): ativa de forma idempotente!
  if (authRec.emailVerified) {
    const wasPending = userDoc.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION';
    const act = finalizeVerifiedAccountActivationIfNeeded(backend, authRec.uid);
    return {
      ok: act.ok,
      uid: authRec.uid,
      accountKind: 'new_verified',
      isLoggedIn: act.ok,
      requiresEmailVerificationScreen: false,
      autoActivatedOnLogin: wasPending && act.ok
    };
  }

  // Nova conta ainda sem Gmail confirmado -> encaminhada para tela de confirmação pendente
  return {
    ok: true,
    uid: authRec.uid,
    accountKind: 'new_pending',
    isLoggedIn: false,
    requiresEmailVerificationScreen: true,
    autoActivatedOnLogin: false
  };
}

export interface GmailRecoveryRequestResult {
  ok: true;
  publicMessage: string; // Mensagem SEMPRE idêntica (anti-enumeração)
  internalDispatchedOobCode?: string; // Exposto apenas para verificação nos testes isolados
}

/**
 * Recuperação de palavra-passe via Gmail (sendPasswordResetEmail) com proteção anti-enumeração:
 * devolve sempre a mesma mensagem pública quer o Gmail exista ou não.
 */
export function requestPasswordRecoveryViaGmail(
  backend: SimulatedFirebaseBackend,
  rawGmail: string
): GmailRecoveryRequestResult {
  const publicMessage =
    'Se existir uma conta associada a este Gmail, enviámos um link para redefinir a palavra-passe. Após redefinir, entre com o seu número de telefone (+244) e a nova palavra-passe.';

  const check = validateStrictGmail(rawGmail);
  if (!check.valid) {
    // Ainda devolve resposta neutra ou erro de formato de Gmail no formulário
    return { ok: true, publicMessage };
  }

  const uid = backend.authUidByEmail.get(check.normalizedEmail);
  if (!uid) {
    return { ok: true, publicMessage };
  }

  const oobCode = issueActionCode(backend, uid, 'resetPassword', 60 * 60 * 1000);
  return {
    ok: true,
    publicMessage,
    internalDispatchedOobCode: oobCode
  };
}

export function confirmPasswordResetWithOobCode(
  backend: SimulatedFirebaseBackend,
  oobCode: string,
  newPassword: string
): { ok: boolean; errorCode?: string } {
  const rec = backend.actionCodes.get(oobCode);
  if (!rec || rec.mode !== 'resetPassword' || rec.used) {
    return { ok: false, errorCode: 'AUTH_INVALID_ACTION_CODE' };
  }
  if (backend.rulesDb.nowMs > rec.expiresAtMs) {
    return { ok: false, errorCode: 'AUTH_EXPIRED_ACTION_CODE' };
  }
  if (!newPassword || newPassword.length < 6) {
    return { ok: false, errorCode: 'WEAK_PASSWORD' };
  }

  const authUser = backend.authUsersByUid.get(rec.uid);
  if (!authUser) return { ok: false, errorCode: 'USER_NOT_FOUND' };

  rec.used = true;
  authUser.password = newPassword;
  return { ok: true };
}

/**
 * Recuperação administrativa para contas antigas sem Gmail real (account_recovery_requests).
 * Mantém compatibilidade 100% com o fluxo de produção atual.
 */
export function submitLegacyAdminRecoveryRequest(
  backend: SimulatedFirebaseBackend,
  phoneInput: string
): { ok: boolean; requestId?: string; errorCode?: string } {
  const phoneCheck = normalizeAngolaPhoneDraft(phoneInput);
  if (!phoneCheck.valid) {
    return { ok: false, errorCode: phoneCheck.errorCode };
  }

  const requestId = `rec_${backend.rulesDb.nowMs}_${backend.uidCounter++}`;
  const isoNow = new Date(backend.rulesDb.nowMs).toISOString();
  const payload = {
    id: requestId,
    submittedPhone: phoneCheck.e164,
    identifierType: 'phone',
    status: 'pendente',
    createdAt: isoNow,
    updatedAt: isoNow
  };

  // Submetido sem sessão autenticada (auth = null), tal como no ecrã de login
  const evalRes = backend.rulesDb.evaluate(null, 'account_recovery_requests', requestId, 'create', payload);
  if (!evalRes.allowed) {
    return { ok: false, errorCode: evalRes.reason };
  }

  backend.rulesDb.seedDoc('account_recovery_requests', requestId, payload);
  return { ok: true, requestId };
}

/**
 * Contrato corrigido para ligação AuthModal -> AccountRecoveryModal
 * (resolve o defeito identificado na Fase A onde AuthModal omitia `isOpen`,
 * passava `initialType` em vez de `initialMode` e `onSuccessReturnToLogin` em vez de `onReturnToLogin`).
 */
export interface FixedAccountRecoveryModalProps {
  isOpen: boolean;
  initialMode: 'phone' | 'email';
  initialPhone: string;
  onClose: () => void;
  onReturnToLogin: () => void;
}

export function buildFixedAccountRecoveryModalProps(params: {
  showRecoveryModal: boolean;
  preferredMode: 'phone' | 'email';
  phoneInput: string;
  onClose: () => void;
  onReturnToLogin: () => void;
}): FixedAccountRecoveryModalProps {
  return {
    isOpen: params.showRecoveryModal,
    initialMode: params.preferredMode,
    initialPhone: params.phoneInput,
    onClose: params.onClose,
    onReturnToLogin: params.onReturnToLogin
  };
}

export function resendVerificationLinkWithCooldown(
  backend: SimulatedFirebaseBackend,
  uid: string,
  cooldownState: ResendCooldownState
): {
  allowed: boolean;
  oobCode?: string;
  retryAfterSeconds: number;
  reason?: string;
  nextState: ResendCooldownState;
} {
  const check = checkVerificationResendAllowance(cooldownState, backend.rulesDb.nowMs);
  if (!check.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: check.retryAfterSeconds,
      reason: check.reason,
      nextState: check.nextState
    };
  }
  const oobCode = issueActionCode(backend, uid, 'verifyEmail', 24 * 60 * 60 * 1000);
  return {
    allowed: true,
    oobCode,
    retryAfterSeconds: 0,
    nextState: check.nextState
  };
}
