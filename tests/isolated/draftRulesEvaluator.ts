/**
 * FASE C2 — SIMULADOR LOCAL DAS REGRAS DRAFT E AUDITOR DE ORÇAMENTO get()/exists()
 *
 * NOTA TRANSPARENTE DE ISOLAMENTO:
 * Este simulador reproduz localmente a semântica de tests/isolated/DRAFT_firestore.rules
 * em memória (com contagem exata de chamadas get()/exists() por operação e por writeBatch).
 * NÃO substitui testes reais no Firebase Firestore Emulator (que exige Java) nem num
 * projeto Firebase de testes dedicado — essa distinção é explicitada nos relatórios.
 */

import { RESERVATION_TTL_MS } from './draftRegistrationValidation';

export interface SimAuthContext {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export interface SimTimestamp {
  __type: 'timestamp';
  ms: number;
}

export function simTimestamp(ms: number): SimTimestamp {
  return { __type: 'timestamp', ms };
}

export function isSimTimestamp(val: unknown): val is SimTimestamp {
  return typeof val === 'object' && val !== null && (val as SimTimestamp).__type === 'timestamp';
}

export type SimDocData = Record<string, unknown>;

export interface SimRuleEvalResult {
  allowed: boolean;
  reason: string;
  readCallsCount: number; // contagem de get()/exists() executados na avaliação
}

export type SimOperation = 'get' | 'list' | 'create' | 'update' | 'delete';

export interface SimBatchOp {
  collection: string;
  docId: string;
  op: 'create' | 'update' | 'delete';
  incoming?: SimDocData;
}

export interface SimBatchEvalResult {
  allowed: boolean;
  totalReadCalls: number;
  maxSingleDocReadCalls: number;
  failedOpIndex?: number;
  reason: string;
}

export class DraftFirestoreRulesSimulator {
  private collections: Map<string, Map<string, SimDocData>> = new Map();
  public nowMs: number;

  constructor(initialNowMs = Date.parse('2026-12-01T12:00:00.000Z')) {
    this.nowMs = initialNowMs;
  }

  public advanceTimeMs(deltaMs: number): void {
    this.nowMs += deltaMs;
  }

  public seedDoc(collection: string, docId: string, data: SimDocData): void {
    if (!this.collections.has(collection)) {
      this.collections.set(collection, new Map());
    }
    this.collections.get(collection)!.set(docId, structuredClone(data));
  }

  public getRawDoc(collection: string, docId: string): SimDocData | undefined {
    const doc = this.collections.get(collection)?.get(docId);
    return doc ? structuredClone(doc) : undefined;
  }

  public deleteRawDoc(collection: string, docId: string): void {
    this.collections.get(collection)?.delete(docId);
  }

  public evaluate(
    auth: SimAuthContext | null,
    collection: string,
    docId: string,
    op: SimOperation,
    incomingRaw?: SimDocData
  ): SimRuleEvalResult {
    let readCalls = 0;
    const readCache = new Set<string>();

    const trackedExists = (col: string, id: string): boolean => {
      const key = `exists:${col}/${id}`;
      if (!readCache.has(key)) {
        readCache.add(key);
        readCalls += 1;
      }
      return Boolean(this.collections.get(col)?.has(id));
    };

    const trackedGet = (col: string, id: string): SimDocData | undefined => {
      const key = `get:${col}/${id}`;
      if (!readCache.has(key)) {
        readCache.add(key);
        readCalls += 1;
      }
      return this.collections.get(col)?.get(id);
    };

    const isValidId = (id: string) =>
      typeof id === 'string' && id.length > 0 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);

    const isSignedIn = () => auth !== null;
    const isOwner = (id: string) => isSignedIn() && auth!.uid === id;

    const isAdmin = (): boolean => {
      if (!auth) return false;
      if (auth.email === 'jfigueiredo790@gmail.com' && auth.emailVerified) return true;
      if (trackedExists('admins', auth.uid)) return true;
      if (trackedExists('administradores', auth.uid)) return true;
      if (trackedExists('users', auth.uid)) {
        const u = trackedGet('users', auth.uid);
        if (u?.role === 'admin') return true;
      }
      return false;
    };

    const isLegacyOrVerifiedAccount = (): boolean => {
      if (!auth) return false;
      if (auth.emailVerified) return true; // 0 get()!
      if (!trackedExists('users', auth.uid)) return false;
      const u = trackedGet('users', auth.uid);
      return !(u && u.emailVerificationRequired === true);
    };

    const isExpiredPendingIndex = (idxData: SimDocData | undefined): boolean => {
      if (!idxData) return false;
      if (idxData.verificationState !== 'pending') return false;
      if (!isSimTimestamp(idxData.pendingCreatedServerTimestamp)) return false;
      if (!(this.nowMs > idxData.pendingCreatedServerTimestamp.ms + RESERVATION_TTL_MS)) {
        return false;
      }
      const ownerUid = String(idxData.uid || '');
      if (!ownerUid) return false;
      if (!trackedExists('users', ownerUid)) return true;
      const ownerDoc = trackedGet('users', ownerUid);
      if (!ownerDoc) return true;
      return (
        ownerDoc.emailVerificationRequired === true &&
        ownerDoc.emailVerified !== true &&
        (!('accountActivationStatus' in ownerDoc) ||
          ownerDoc.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION')
      );
    };

    const hasNoSecrets = (data: SimDocData) =>
      !('password' in data) && !('passwordHash' in data) && !('adminPin' in data) && !('otpCode' in data);

    const isValidAngolaPhone = (phone: unknown) =>
      typeof phone === 'string' && /^\+244[0-9]{9}$/.test(phone);

    const isValidGmailAddress = (email: unknown) =>
      typeof email === 'string' &&
      email.length >= 16 &&
      email.length <= 200 &&
      /^[a-z0-9.]{6,30}@gmail\.com$/.test(email);

    const existing = this.collections.get(collection)?.get(docId);
    const incoming = incomingRaw ?? {};

    const result = (allowed: boolean, reason: string): SimRuleEvalResult => ({
      allowed,
      reason,
      readCallsCount: readCalls
    });

    if (op !== 'list' && !isValidId(docId)) {
      return result(false, 'INVALID_DOC_ID');
    }

    // --- users & professionals ---
    if (collection === 'users' || collection === 'professionals') {
      if (op === 'get') {
        return result(isOwner(docId) || isAdmin(), 'USER_GET');
      }
      if (op === 'list') {
        return result(
          (isSignedIn() && existing?.id === auth!.uid) || isAdmin(),
          'USER_LIST'
        );
      }
      if (op === 'create') {
        const validNewVerification =
          !('emailVerificationRequired' in incoming) ||
          incoming.emailVerificationRequired === false ||
          (incoming.emailVerificationRequired === true &&
            isValidGmailAddress(incoming.email) &&
            (!('emailCanonical' in incoming) || isValidGmailAddress(incoming.emailCanonical)) &&
            (!('emailVerified' in incoming) ||
              incoming.emailVerified === false ||
              auth?.emailVerified === true) &&
            (!('accountActivationStatus' in incoming) ||
              incoming.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION' ||
              (incoming.accountActivationStatus === 'ACTIVE' && auth?.emailVerified === true)) &&
            (!('verified' in incoming) || incoming.verified === false || auth?.emailVerified === true) &&
            (!('pendingCreatedServerTimestamp' in incoming) ||
              (isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
                incoming.pendingCreatedServerTimestamp.ms === this.nowMs)));

        const validUserCreate =
          hasNoSecrets(incoming) &&
          typeof incoming.name === 'string' &&
          incoming.name.length > 0 &&
          incoming.name.length <= 120 &&
          isValidAngolaPhone(incoming.phone) &&
          validNewVerification;

        return result((isOwner(docId) && validUserCreate) || isAdmin(), 'USER_CREATE');
      }
      if (op === 'update') {
        if (!existing) return result(false, 'MISSING_EXISTING');
        const reqUnchanged =
          !('emailVerificationRequired' in incoming) ||
          incoming.emailVerificationRequired === existing.emailVerificationRequired;
        const tsUnchanged =
          !('pendingCreatedServerTimestamp' in incoming) ||
          (isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
            isSimTimestamp(existing.pendingCreatedServerTimestamp) &&
            incoming.pendingCreatedServerTimestamp.ms === existing.pendingCreatedServerTimestamp.ms);
        const canonicalUnchanged =
          !('emailCanonical' in incoming) || incoming.emailCanonical === existing.emailCanonical;
        const emailVerifiedValid =
          !('emailVerified' in incoming) ||
          incoming.emailVerified === existing.emailVerified ||
          (incoming.emailVerified === true && auth?.emailVerified === true);
        const activationStatusValid =
          !('accountActivationStatus' in incoming) ||
          incoming.accountActivationStatus === existing.accountActivationStatus ||
          (existing.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION' &&
            incoming.accountActivationStatus === 'ACTIVE' &&
            auth?.emailVerified === true);
        const verifiedFlagValid =
          !('verified' in incoming) ||
          incoming.verified === existing.verified ||
          (incoming.verified === true && auth?.emailVerified === true);

        const validTransition =
          hasNoSecrets(incoming) &&
          reqUnchanged &&
          tsUnchanged &&
          canonicalUnchanged &&
          emailVerifiedValid &&
          activationStatusValid &&
          verifiedFlagValid;

        return result((isOwner(docId) && validTransition) || isAdmin(), 'USER_UPDATE');
      }
      if (op === 'delete') {
        return result(isAdmin(), 'USER_DELETE');
      }
    }

    // --- email_uniqueness_index ---
    if (collection === 'email_uniqueness_index') {
      const validHash = /^em_[a-f0-9]{16,64}$/.test(docId);
      if (op === 'get') {
        return result(
          validHash && ((isSignedIn() && existing !== undefined && existing.uid === auth!.uid) || isAdmin()),
          'EMAIL_INDEX_GET'
        );
      }
      if (op === 'list') {
        return result(isAdmin(), 'EMAIL_INDEX_LIST');
      }
      const allowedKeys = new Set(['uid', 'verificationState', 'pendingCreatedServerTimestamp', 'updatedAt']);
      const validSchema =
        hasNoSecrets(incoming) &&
        !('email' in incoming) &&
        !('phone' in incoming) &&
        !('name' in incoming) &&
        Object.keys(incoming).every((k) => allowedKeys.has(k)) &&
        typeof incoming.uid === 'string' &&
        incoming.uid.length > 0 &&
        (incoming.verificationState === 'pending' || incoming.verificationState === 'verified') &&
        isSimTimestamp(incoming.pendingCreatedServerTimestamp);

      if (op === 'create') {
        const validCreate =
          validSchema &&
          incoming.uid === auth?.uid &&
          incoming.verificationState === 'pending' &&
          isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
          incoming.pendingCreatedServerTimestamp.ms === this.nowMs;
        return result(validHash && ((isSignedIn() && validCreate) || (isAdmin() && validSchema)), 'EMAIL_INDEX_CREATE');
      }
      if (op === 'update') {
        const ownerVerify =
          validSchema &&
          existing?.uid === auth?.uid &&
          incoming.uid === auth?.uid &&
          incoming.verificationState === 'verified' &&
          auth?.emailVerified === true &&
          isSimTimestamp(existing?.pendingCreatedServerTimestamp) &&
          isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
          incoming.pendingCreatedServerTimestamp.ms === existing.pendingCreatedServerTimestamp.ms;

        const reclaimExpired =
          isSignedIn() &&
          isExpiredPendingIndex(existing) &&
          validSchema &&
          incoming.uid === auth?.uid &&
          incoming.verificationState === 'pending' &&
          isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
          incoming.pendingCreatedServerTimestamp.ms === this.nowMs;

        return result(
          validHash && (ownerVerify || reclaimExpired || (isAdmin() && validSchema)),
          'EMAIL_INDEX_UPDATE'
        );
      }
      return result(isAdmin(), 'EMAIL_INDEX_DELETE');
    }

    // --- phone_login_index ---
    if (collection === 'phone_login_index') {
      const validHash = /^ph_[a-f0-9]{16,64}$/.test(docId);
      if (op === 'get') {
        return result(validHash, 'PHONE_INDEX_GET');
      }
      if (op === 'list') {
        return result(isAdmin(), 'PHONE_INDEX_LIST');
      }
      const allowedKeys = new Set([
        'uid',
        'authMode',
        'authEmail',
        'hasRealEmail',
        'verificationState',
        'pendingCreatedServerTimestamp',
        'updatedAt'
      ]);
      const validSchema =
        hasNoSecrets(incoming) &&
        !('phone' in incoming) &&
        !('phoneE164' in incoming) &&
        !('name' in incoming) &&
        Object.keys(incoming).every((k) => allowedKeys.has(k)) &&
        typeof incoming.uid === 'string' &&
        incoming.uid.length > 0 &&
        ['phone_synthetic', 'legacy_email', 'verified_gmail'].includes(String(incoming.authMode));

      const validPhoneCreate =
        validSchema &&
        incoming.uid === auth?.uid &&
        ((incoming.authMode === 'verified_gmail' &&
          incoming.verificationState === 'pending' &&
          isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
          incoming.pendingCreatedServerTimestamp.ms === this.nowMs) ||
          (['phone_synthetic', 'legacy_email'].includes(String(incoming.authMode)) &&
            (!('verificationState' in incoming) || incoming.verificationState === 'legacy')));

      if (op === 'create') {
        return result(
          validHash && ((isSignedIn() && validPhoneCreate) || (isAdmin() && validSchema)),
          'PHONE_INDEX_CREATE'
        );
      }
      if (op === 'update') {
        const ownerUpdate =
          validSchema &&
          existing?.uid === auth?.uid &&
          incoming.uid === auth?.uid &&
          (existing?.verificationState !== 'verified' || incoming.verificationState === 'verified') &&
          (existing?.verificationState !== 'legacy' ||
            !('verificationState' in incoming) ||
            incoming.verificationState === 'legacy' ||
            incoming.verificationState === 'verified') &&
          (incoming.verificationState !== 'verified' ||
            existing?.verificationState === 'verified' ||
            auth?.emailVerified === true) &&
          (!('pendingCreatedServerTimestamp' in incoming) ||
            (isSimTimestamp(incoming.pendingCreatedServerTimestamp) &&
              isSimTimestamp(existing?.pendingCreatedServerTimestamp) &&
              incoming.pendingCreatedServerTimestamp.ms === existing.pendingCreatedServerTimestamp.ms));

        const reclaimExpired =
          isSignedIn() && isExpiredPendingIndex(existing) && validPhoneCreate;

        return result(
          validHash && (ownerUpdate || reclaimExpired || (isAdmin() && validSchema)),
          'PHONE_INDEX_UPDATE'
        );
      }
      return result(isAdmin(), 'PHONE_INDEX_DELETE');
    }

    // --- Public/Catalog collections (reads kept on isSignedIn; writes gated by isLegacyOrVerifiedAccount or isAdmin) ---
    if (collection === 'professionals_public') {
      if (op === 'get' || op === 'list') {
        return result(isSignedIn(), 'CATALOG_READ');
      }
      const noPii =
        !('email' in incoming) &&
        !('emailCanonical' in incoming) &&
        !('phone' in incoming) &&
        !('phoneE164' in incoming) &&
        typeof incoming.name === 'string' &&
        incoming.name.length > 0;
      if (op === 'create' || op === 'update') {
        return result((isOwner(docId) && isLegacyOrVerifiedAccount() && noPii) || isAdmin(), 'PUBLIC_PRO_WRITE');
      }
      return result(isAdmin(), 'PUBLIC_PRO_DELETE');
    }

    if (collection === 'categories' || collection === 'servicos' || collection === 'platform_settings') {
      if (op === 'get' || op === 'list') return result(isSignedIn(), 'CATALOG_READ');
      return result(isAdmin(), 'CATALOG_ADMIN_WRITE');
    }

    if (collection === 'reviews') {
      if (op === 'get' || op === 'list') return result(isSignedIn(), 'REVIEWS_READ');
      if (op === 'create') {
        return result(
          isLegacyOrVerifiedAccount() &&
            incoming.clientId === auth?.uid &&
            typeof incoming.rating === 'number' &&
            incoming.rating >= 1 &&
            incoming.rating <= 5,
          'REVIEWS_CREATE'
        );
      }
      return result(isAdmin(), 'REVIEWS_ADMIN');
    }

    if (collection === 'posts' || collection === 'work_feed_posts') {
      if (op === 'get' || op === 'list') return result(isSignedIn(), 'FEED_READ');
      if (op === 'create' || op === 'update' || op === 'delete') {
        return result(isLegacyOrVerifiedAccount() || isAdmin(), 'FEED_WRITE');
      }
    }

    // --- account_recovery_requests (100% preserved for legacy recovery) ---
    if (collection === 'account_recovery_requests') {
      if (op === 'create') {
        const validRecId = /^rec_[a-zA-Z0-9_-]{8,64}$/.test(docId);
        const validBody =
          hasNoSecrets(incoming) &&
          incoming.id === docId &&
          incoming.status === 'pendente' &&
          ['phone', 'email', 'both'].includes(String(incoming.identifierType)) &&
          ('submittedPhone' in incoming || 'submittedEmail' in incoming) &&
          (!('submittedPhone' in incoming) || isValidAngolaPhone(incoming.submittedPhone));
        return result(validRecId && validBody, 'LEGACY_RECOVERY_CREATE');
      }
      return result(isAdmin(), 'LEGACY_RECOVERY_ADMIN');
    }

    // --- Protected functional/private collections (BOTH read & write require isLegacyOrVerifiedAccount) ---
    if (
      collection === 'service_requests' ||
      collection === 'chat_messages' ||
      collection === 'conversations' ||
      collection === 'wallet_transactions' ||
      collection === 'reports' ||
      collection === 'support_tickets' ||
      collection === 'app_notifications' ||
      collection === 'trial_claims'
    ) {
      return result(isLegacyOrVerifiedAccount() || isAdmin(), 'PROTECTED_FUNCTIONAL_ACCESS');
    }

    return result(false, 'DEFAULT_DENY');
  }

  /**
   * Simula avaliação e commit atómico de um writeBatch(), verificando também os limites
   * oficiais do Firestore: máx. 10 get()/exists() por documento e máx. 20 no batch inteiro.
   */
  public executeBatch(auth: SimAuthContext | null, ops: SimBatchOp[]): SimBatchEvalResult {
    let totalReadCalls = 0;
    let maxSingleDocReadCalls = 0;

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      const existing = this.collections.get(op.collection)?.get(op.docId);

      // Conflito de create quando documento já existe
      if (op.op === 'create' && existing !== undefined) {
        return {
          allowed: false,
          totalReadCalls,
          maxSingleDocReadCalls,
          failedOpIndex: i,
          reason: `ALREADY_EXISTS:${op.collection}/${op.docId}`
        };
      }
      if (op.op === 'update' && existing === undefined) {
        return {
          allowed: false,
          totalReadCalls,
          maxSingleDocReadCalls,
          failedOpIndex: i,
          reason: `NOT_FOUND:${op.collection}/${op.docId}`
        };
      }

      const evalRes = this.evaluate(auth, op.collection, op.docId, op.op, op.incoming);
      totalReadCalls += evalRes.readCallsCount;
      maxSingleDocReadCalls = Math.max(maxSingleDocReadCalls, evalRes.readCallsCount);

      if (!evalRes.allowed) {
        return {
          allowed: false,
          totalReadCalls,
          maxSingleDocReadCalls,
          failedOpIndex: i,
          reason: `PERMISSION_DENIED:${op.collection}/${op.docId}:${evalRes.reason}`
        };
      }
    }

    if (maxSingleDocReadCalls > 10 || totalReadCalls > 20) {
      return {
        allowed: false,
        totalReadCalls,
        maxSingleDocReadCalls,
        reason: `FIRESTORE_RULES_READ_LIMIT_EXCEEDED(single=${maxSingleDocReadCalls},batch=${totalReadCalls})`
      };
    }

    // Commit atómico: só grava após todas as operações passarem
    for (const op of ops) {
      if (op.op === 'delete') {
        this.deleteRawDoc(op.collection, op.docId);
      } else if (op.incoming) {
        this.seedDoc(op.collection, op.docId, op.incoming);
      }
    }

    return {
      allowed: true,
      totalReadCalls,
      maxSingleDocReadCalls,
      reason: 'COMMITTED'
    };
  }
}
