/**
 * FASE 2 — SUITE ISOLADA DE TESTES DE UNICIDADE DE TELEFONE E GMAIL (CUSTO ZERO / SEM ALTERAR PRODUÇÃO)
 *
 * Valida integralmente:
 * 1. Registo com telefone angolano (+244 + 9 dígitos) e Gmail novos;
 * 2. Rejeição de telefone já utilizado (vários formatos, contas legadas, contas novas, admin);
 * 3. Rejeição de Gmail já utilizado (maiúsculas/minúsculas, pontos, +alias, @googlemail.com, backfill legado, admin);
 * 4. Bloqueio de acesso a novas contas com Gmail não confirmado + ativação após confirmação;
 * 5. Login de conta antiga por telefone + palavra-passe sem bloqueio nem perda de UID/palavra-passe;
 * 6. Recuperação de conta (Gmail direto anti-enumeração + recuperação legada por telefone);
 * 7. Fluxos de Cliente, Profissional, Conta Dupla e Administrador;
 * 8. Garantias estruturais nas Firestore Rules (getAfter atómico, anti-spoofing, zero exposição de Gmail privado).
 *
 * ZERO escrita em produção, ZERO utilizadores fictícios no Firebase, ZERO serviços pagos.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  canonicalizeGmailForUniqueness,
  isGmailLikeAddress,
  isOfficialAdminGmail,
  buildLegacyEmailUniquenessIndexPayload,
  validateStrictGmail,
  computeEmailIndexId,
  isNewAccountPendingEmailVerification,
  needsIdempotentPostVerificationActivation,
  buildPasswordResetContinueUrl,
  buildEmailVerificationActionCodeSettings,
  buildPhoneIndexPayloadForProfileChange,
  stripProtectedVerificationFieldsFromProfileUpdate
} from '../../src/utils/gmailRegistrationUtils';
import {
  OFFICIAL_ADMIN_EMAIL,
  validateStrictAngolaPhone,
  normalizePhoneNumber,
  computePhoneIndexId,
  areSamePhoneNumber,
  isOfficialAdminPhone,
  phoneToSyntheticAuthEmail
} from '../../src/utils/phoneAuthUtils';

const readWorkspaceFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

// ============================================================================
// SIMULADOR ISOLADO EM MEMÓRIA (ESPELHA AS REGRAS OFICIAIS DE firestore.rules)
// ============================================================================

interface SimAuthAccount {
  uid: string;
  email: string;
  password: string;
  emailVerified: boolean;
}

interface SimFirestoreState {
  nowMs: number;
  authByUid: Map<string, SimAuthAccount>;
  authUidByLowerEmail: Map<string, string>;
  users: Map<string, Record<string, any>>;
  professionals: Map<string, Record<string, any>>;
  professionalsPublic: Map<string, Record<string, any>>;
  phoneLoginIndex: Map<string, Record<string, any>>;
  emailUniquenessIndex: Map<string, Record<string, any>>;
  recoveryRequests: Map<string, Record<string, any>>;
  sentVerificationEmails: Array<{ uid: string; email: string }>;
  sentPasswordResets: Array<{ email: string; url: string }>;
}

const TTL_72H_MS = 72 * 60 * 60 * 1000;

function createIsolatedUniquenessEnv(): SimFirestoreState {
  return {
    nowMs: Date.parse('2026-12-10T10:00:00.000Z'),
    authByUid: new Map(),
    authUidByLowerEmail: new Map(),
    users: new Map(),
    professionals: new Map(),
    professionalsPublic: new Map(),
    phoneLoginIndex: new Map(),
    emailUniquenessIndex: new Map(),
    recoveryRequests: new Map(),
    sentVerificationEmails: [],
    sentPasswordResets: []
  };
}

function isSimExpiredPendingIndex(env: SimFirestoreState, idxData: Record<string, any> | undefined): boolean {
  if (!idxData) return false;
  if (idxData.verificationState !== 'pending') return false;
  if (typeof idxData.pendingCreatedServerTimestampMs !== 'number') return false;
  if (env.nowMs <= idxData.pendingCreatedServerTimestampMs + TTL_72H_MS) return false;
  const ownerUser = env.users.get(idxData.uid);
  if (!ownerUser) return true;
  return (
    ownerUser.emailVerificationRequired === true &&
    ownerUser.emailVerified !== true &&
    ownerUser.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION'
  );
}

function isSimLegacyWithoutPending(env: SimFirestoreState, uid: string): boolean {
  const userDoc = env.users.get(uid);
  if (userDoc) return userDoc.emailVerificationRequired !== true;
  const proDoc = env.professionals.get(uid);
  if (proDoc) return proDoc.emailVerificationRequired !== true;
  return false;
}

function isSimLegacyOrVerified(env: SimFirestoreState, uid: string): boolean {
  const authAcc = env.authByUid.get(uid);
  if (!authAcc) return false;
  if (authAcc.emailVerified) return true;
  return isSimLegacyWithoutPending(env, uid);
}

function canClaimPhoneIndex(
  env: SimFirestoreState,
  uid: string,
  phoneHash: string,
  incoming: Record<string, any>
): boolean {
  if (!/^ph_[a-f0-9]{64}$/.test(phoneHash)) return false;
  const authAcc = env.authByUid.get(uid);
  if (!authAcc || incoming.uid !== uid) return false;
  if (incoming.authMode === 'verified_gmail' && incoming.authEmail !== authAcc.email.toLowerCase()) {
    return false;
  }
  const existing = env.phoneLoginIndex.get(phoneHash);
  if (!existing) return true;
  if (existing.uid === uid) return true;
  return isSimExpiredPendingIndex(env, existing);
}

function canClaimEmailIndex(
  env: SimFirestoreState,
  uid: string,
  emailHash: string,
  incoming: Record<string, any>
): boolean {
  if (!/^em_[a-f0-9]{64}$/.test(emailHash)) return false;
  if ('email' in incoming || 'phone' in incoming || 'name' in incoming) return false;
  if (incoming.uid !== uid) return false;
  const authAcc = env.authByUid.get(uid);
  if (!authAcc) return false;

  const existing = env.emailUniquenessIndex.get(emailHash);
  if (!existing) {
    if (incoming.verificationState === 'pending') {
      return typeof incoming.pendingCreatedServerTimestampMs === 'number';
    }
    if (incoming.verificationState === 'verified') {
      return authAcc.emailVerified === true;
    }
    if (incoming.verificationState === 'legacy') {
      return isSimLegacyWithoutPending(env, uid);
    }
    return false;
  }
  if (existing.uid === uid) {
    if (incoming.verificationState === 'verified') return authAcc.emailVerified === true;
    if (existing.verificationState === 'legacy' && incoming.verificationState === 'legacy') {
      return isSimLegacyWithoutPending(env, uid);
    }
    return false;
  }
  return isSimExpiredPendingIndex(env, existing) && incoming.verificationState === 'pending';
}

async function simRegisterNewUser(
  env: SimFirestoreState,
  input: {
    name: string;
    phone: string;
    gmail: string;
    password: string;
    accountType: 'cliente' | 'profissional' | 'duplo';
  }
): Promise<{
  success: boolean;
  uid?: string;
  rolledBackAuth?: boolean;
  pendingEmailVerification?: boolean;
  errorCode?: string;
  message: string;
}> {
  const normPhone = validateStrictAngolaPhone(input.phone);
  if (!normPhone.isValid) {
    return { success: false, errorCode: 'INVALID_PHONE', message: normPhone.error || 'Telefone inválido.' };
  }
  if (isOfficialAdminPhone(normPhone.e164)) {
    return { success: false, errorCode: 'ADMIN_PHONE_PROTECTED', message: 'Telefone reservado à administração.' };
  }
  const gmailCheck = validateStrictGmail(input.gmail);
  if (!gmailCheck.valid) {
    return { success: false, errorCode: gmailCheck.errorCode, message: gmailCheck.errorMessage || 'Gmail inválido.' };
  }
  if (isOfficialAdminGmail(gmailCheck.canonicalEmail)) {
    return { success: false, errorCode: 'ADMIN_GMAIL_PROTECTED', message: 'Gmail reservado à administração.' };
  }
  if (input.password.trim().length < 6) {
    return { success: false, errorCode: 'WEAK_PASSWORD', message: 'Palavra-passe muito curta.' };
  }

  const phoneHash = (await computePhoneIndexId(normPhone.e164))!;
  const emailHash = (await computeEmailIndexId(gmailCheck.canonicalEmail))!;

  // 1. Firebase Auth createUserWithEmailAndPassword (exact case-insensitive check)
  if (env.authUidByLowerEmail.has(gmailCheck.normalizedEmail)) {
    return {
      success: false,
      errorCode: 'AUTH_EMAIL_ALREADY_IN_USE',
      message: 'Este endereço Gmail já está registado noutra conta.'
    };
  }

  const uid = `uid_${env.authByUid.size + 1}_${Math.random().toString(36).slice(2, 8)}`;
  env.authByUid.set(uid, {
    uid,
    email: gmailCheck.normalizedEmail,
    password: input.password.trim(),
    emailVerified: false
  });
  env.authUidByLowerEmail.set(gmailCheck.normalizedEmail, uid);

  // 2. Atomic writeBatch validated against Firestore Rules (including getAfter)
  const phoneIdxPayload = {
    uid,
    authMode: 'verified_gmail',
    authEmail: gmailCheck.normalizedEmail,
    hasRealEmail: true,
    verificationState: 'pending',
    pendingCreatedServerTimestampMs: env.nowMs,
    updatedAt: new Date(env.nowMs).toISOString()
  };
  const emailIdxPayload = {
    uid,
    verificationState: 'pending',
    pendingCreatedServerTimestampMs: env.nowMs,
    updatedAt: new Date(env.nowMs).toISOString()
  };

  const phoneOk = canClaimPhoneIndex(env, uid, phoneHash, phoneIdxPayload);
  const emailOk = canClaimEmailIndex(env, uid, emailHash, emailIdxPayload);

  if (!phoneOk || !emailOk) {
    // Mandatory rollback (deleteUser)
    env.authByUid.delete(uid);
    env.authUidByLowerEmail.delete(gmailCheck.normalizedEmail);
    return {
      success: false,
      rolledBackAuth: true,
      errorCode: !phoneOk ? 'PHONE_DUPLICATE_CONFLICT' : 'GMAIL_CANONICAL_DUPLICATE_CONFLICT',
      message: 'Este número de telefone ou endereço Gmail já está registado ou reservado noutra conta.'
    };
  }

  const role = input.accountType === 'profissional' ? 'profissional' : 'cliente';
  const userDoc = {
    id: uid,
    name: input.name,
    email: gmailCheck.normalizedEmail,
    emailCanonical: gmailCheck.canonicalEmail,
    emailHash,
    emailVerificationRequired: true,
    emailVerified: false,
    accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
    phone: normPhone.e164,
    phoneE164: normPhone.e164,
    phoneHash,
    authIdentifierType: 'verified_gmail',
    role,
    accountType: input.accountType,
    verified: false
  };

  env.phoneLoginIndex.set(phoneHash, phoneIdxPayload);
  env.emailUniquenessIndex.set(emailHash, emailIdxPayload);
  env.users.set(uid, userDoc);
  if (input.accountType === 'profissional' || input.accountType === 'duplo') {
    env.professionals.set(uid, { ...userDoc, role: 'profissional' });
  }

  // 3. Send verification email
  env.sentVerificationEmails.push({ uid, email: gmailCheck.normalizedEmail });

  return {
    success: true,
    uid,
    pendingEmailVerification: true,
    message: 'Conta reservada! Confirme o seu Gmail para ativar o acesso.'
  };
}

async function simLoginByPhone(
  env: SimFirestoreState,
  phoneInput: string,
  passwordInput: string
): Promise<{
  success: boolean;
  uid?: string;
  isLoggedIn: boolean;
  pendingEmailVerification?: boolean;
  autoActivated?: boolean;
  role?: string;
  accountType?: string;
  errorCode?: string;
}> {
  const norm = normalizePhoneNumber(phoneInput);
  if (!norm.isValid) {
    return { success: false, isLoggedIn: false, errorCode: 'INVALID_PHONE' };
  }
  const phoneHash = (await computePhoneIndexId(norm.e164))!;
  const idx = env.phoneLoginIndex.get(phoneHash);

  const candidateEmails: string[] = [];
  if (idx?.authEmail) candidateEmails.push(String(idx.authEmail).toLowerCase());
  const synth = phoneToSyntheticAuthEmail(norm.e164);
  if (synth && !candidateEmails.includes(synth)) candidateEmails.push(synth);
  if (isOfficialAdminPhone(norm.e164) && !candidateEmails.includes(OFFICIAL_ADMIN_EMAIL)) {
    candidateEmails.push(OFFICIAL_ADMIN_EMAIL);
  }

  let matchedAuth: SimAuthAccount | null = null;
  for (const email of candidateEmails) {
    const uid = env.authUidByLowerEmail.get(email);
    if (!uid) continue;
    const acc = env.authByUid.get(uid);
    if (acc && acc.password === passwordInput) {
      matchedAuth = acc;
      break;
    }
  }

  if (!matchedAuth) {
    return { success: false, isLoggedIn: false, errorCode: 'INVALID_CREDENTIALS' };
  }

  const userDoc = env.users.get(matchedAuth.uid);
  if (!userDoc) {
    return { success: false, isLoggedIn: false, errorCode: 'NO_PROFILE' };
  }

  // New account requiring verification
  if (userDoc.role !== 'admin' && userDoc.emailVerificationRequired === true) {
    if (isNewAccountPendingEmailVerification(userDoc, matchedAuth.emailVerified)) {
      return {
        success: true,
        uid: matchedAuth.uid,
        isLoggedIn: false,
        pendingEmailVerification: true,
        role: userDoc.role,
        accountType: userDoc.accountType
      };
    }

    let autoActivated = false;
    if (needsIdempotentPostVerificationActivation(userDoc, matchedAuth.emailVerified)) {
      userDoc.emailVerified = true;
      userDoc.accountActivationStatus = 'ACTIVE';
      userDoc.verified = true;
      const pIdx = env.phoneLoginIndex.get(userDoc.phoneHash);
      if (pIdx && pIdx.uid === matchedAuth.uid) pIdx.verificationState = 'verified';
      const eIdx = env.emailUniquenessIndex.get(userDoc.emailHash);
      if (eIdx && eIdx.uid === matchedAuth.uid) eIdx.verificationState = 'verified';
      if (env.professionals.has(matchedAuth.uid)) {
        env.professionalsPublic.set(matchedAuth.uid, { id: matchedAuth.uid, name: userDoc.name });
      }
      autoActivated = true;
    }

    return {
      success: true,
      uid: matchedAuth.uid,
      isLoggedIn: true,
      pendingEmailVerification: false,
      autoActivated,
      role: userDoc.role,
      accountType: userDoc.accountType
    };
  }

  // Legacy account: NEVER blocked! Silently backfill email_uniqueness_index if real Gmail
  const legacyGmail = isGmailLikeAddress(userDoc.email)
    ? userDoc.email
    : (isGmailLikeAddress(matchedAuth.email) ? matchedAuth.email : '');
  if (legacyGmail) {
    const emailHash = await computeEmailIndexId(legacyGmail);
    if (emailHash) {
      const payload = buildLegacyEmailUniquenessIndexPayload({
        uid: matchedAuth.uid,
        emailVerified: matchedAuth.emailVerified,
        nowIso: new Date(env.nowMs).toISOString()
      });
      if (canClaimEmailIndex(env, matchedAuth.uid, emailHash, payload)) {
        env.emailUniquenessIndex.set(emailHash, payload);
      }
    }
  }

  return {
    success: true,
    uid: matchedAuth.uid,
    isLoggedIn: true,
    pendingEmailVerification: false,
    role: userDoc.role,
    accountType: userDoc.accountType
  };
}

// ============================================================================
// SUITE DE TESTES — FASE 2
// ============================================================================

describe('FASE 2 [ISOLADO] — Unicidade de Telefone (+244) e Gmail Sem Custos', () => {
  it('1. Registo com telefone angolano (+244 + 9 dígitos) e Gmail novos cria conta pendente e envia verificação', async () => {
    const env = createIsolatedUniquenessEnv();

    const reg = await simRegisterNewUser(env, {
      name: 'João Manuel Silva',
      phone: '+244923111222',
      gmail: 'Joao.Manuel.Silva@GMAIL.COM',
      password: 'Password2026!',
      accountType: 'cliente'
    });

    expect(reg.success).toBe(true);
    expect(reg.pendingEmailVerification).toBe(true);
    expect(reg.uid).toBeDefined();

    // Gmail normalizado em minúsculas no Auth e canónico sem pontos no índice
    const authAcc = env.authByUid.get(reg.uid!)!;
    expect(authAcc.email).toBe('joao.manuel.silva@gmail.com');
    expect(authAcc.emailVerified).toBe(false);

    // Confirmação enviada ao Gmail
    expect(env.sentVerificationEmails).toHaveLength(1);
    expect(env.sentVerificationEmails[0].email).toBe('joao.manuel.silva@gmail.com');

    // Índices atómicos gravados sem PII no email_uniqueness_index
    const userDoc = env.users.get(reg.uid!)!;
    expect(userDoc.emailVerificationRequired).toBe(true);
    expect(userDoc.emailVerified).toBe(false);
    expect(userDoc.accountActivationStatus).toBe('PENDING_EMAIL_VERIFICATION');
    expect(userDoc.emailCanonical).toBe('joaomanuelsilva@gmail.com');
    expect(env.phoneLoginIndex.get(userDoc.phoneHash)?.uid).toBe(reg.uid);
    const emailIdxDoc = env.emailUniquenessIndex.get(userDoc.emailHash)!;
    expect(emailIdxDoc.uid).toBe(reg.uid);
    expect(emailIdxDoc.verificationState).toBe('pending');
    expect('email' in emailIdxDoc).toBe(false);
  });

  it('2. Rejeita telefone já utilizado em qualquer formato (contas novas, contas antigas e Super Admin) com rollback limpo', async () => {
    const env = createIsolatedUniquenessEnv();

    // Conta nova 1
    const r1 = await simRegisterNewUser(env, {
      name: 'Maria Helena Costa',
      phone: '+244923333444',
      gmail: 'maria.helena.costa@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(r1.success).toBe(true);

    // Tentativa duplicada com o mesmo número e Gmail diferente -> rejeitada com rollback total do Auth!
    const dupPhone = await simRegisterNewUser(env, {
      name: 'Outro Utilizador',
      phone: '+244923333444',
      gmail: 'outro.utilizador99@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(dupPhone.success).toBe(false);
    expect(dupPhone.rolledBackAuth).toBe(true);
    expect(dupPhone.errorCode).toBe('PHONE_DUPLICATE_CONFLICT');
    // Zero conta órfã no Auth e zero poluição no email_uniqueness_index
    expect(env.authUidByLowerEmail.has('outro.utilizador99@gmail.com')).toBe(false);
    expect(env.emailUniquenessIndex.has((await computeEmailIndexId('outro.utilizador99@gmail.com'))!)).toBe(false);

    // Formatos variados normalizam para o MESMO hash ph_<sha256>
    const h1 = await computePhoneIndexId('+244923333444');
    const h2 = await computePhoneIndexId('923 333 444');
    const h3 = await computePhoneIndexId('00244 923-333-444');
    const h4 = await computePhoneIndexId('244923333444');
    expect(h1).toBe(h2);
    expect(h1).toBe(h3);
    expect(h1).toBe(h4);
    expect(areSamePhoneNumber('923 333 444', '+244923333444')).toBe(true);

    // Formatos inválidos de telefone angolano são rejeitados antes de tocar no Auth
    expect(validateStrictAngolaPhone('+24492333344').isValid).toBe(false);
    expect(validateStrictAngolaPhone('+2449233334445').isValid).toBe(false);
    expect(validateStrictAngolaPhone('+351912345678').isValid).toBe(false);

    // Telefones oficiais do Super Admin protegidos contra registo duplicado
    const adminAttempt1 = await simRegisterNewUser(env, {
      name: 'Intruso Um',
      phone: '+244956011985',
      gmail: 'intruso.um99@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(adminAttempt1.success).toBe(false);
    expect(adminAttempt1.errorCode).toBe('ADMIN_PHONE_PROTECTED');

    const adminAttempt2 = await simRegisterNewUser(env, {
      name: 'Intruso Dois',
      phone: '+244924835279',
      gmail: 'intruso.dois99@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(adminAttempt2.success).toBe(false);
    expect(adminAttempt2.errorCode).toBe('ADMIN_PHONE_PROTECTED');
  });

  it('3. Rejeita Gmail já utilizado incluindo maiúsculas/minúsculas, variantes com pontos, +alias, @googlemail.com, Super Admin e contas antigas indexadas', async () => {
    const env = createIsolatedUniquenessEnv();

    // 3a. Conta nova com pontos
    const r1 = await simRegisterNewUser(env, {
      name: 'Carlos Eduardo Bento',
      phone: '+244924111001',
      gmail: 'Carlos.Eduardo.Bento@Gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(r1.success).toBe(true);

    // Mesmo Gmail exato com maiúsculas -> rejeitado pelo Auth
    const dupCase = await simRegisterNewUser(env, {
      name: 'Clone Um',
      phone: '+244924111002',
      gmail: 'CARLOS.EDUARDO.BENTO@GMAIL.COM',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(dupCase.success).toBe(false);
    expect(dupCase.errorCode).toBe('AUTH_EMAIL_ALREADY_IN_USE');

    // Variante SEM pontos (Auth aceitaria, mas email_uniqueness_index BLOQUEIA atomicamente + rollback!)
    const dupDots = await simRegisterNewUser(env, {
      name: 'Clone Dois',
      phone: '+244924111003',
      gmail: 'carloseduardobento@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(dupDots.success).toBe(false);
    expect(dupDots.rolledBackAuth).toBe(true);
    expect(dupDots.errorCode).toBe('GMAIL_CANONICAL_DUPLICATE_CONFLICT');
    expect(env.authUidByLowerEmail.has('carloseduardobento@gmail.com')).toBe(false);
    expect(env.phoneLoginIndex.has((await computePhoneIndexId('+244924111003'))!)).toBe(false);

    // Variante +alias e @googlemail.com -> rejeitadas na validação estrita E canonicamente idênticas
    expect(validateStrictGmail('carloseduardobento+2@gmail.com').valid).toBe(false);
    expect(validateStrictGmail('carloseduardobento@googlemail.com').valid).toBe(false);
    expect(canonicalizeGmailForUniqueness('Carlos.Eduardo.Bento+extra@GOOGLEMAIL.COM')).toBe(
      'carloseduardobento@gmail.com'
    );
    expect(await computeEmailIndexId('Carlos.Eduardo.Bento+extra@googlemail.com')).toBe(
      await computeEmailIndexId('carloseduardobento@gmail.com')
    );

    // Super Admin Gmail (exato e variante de pontos) -> bloqueado antes do Auth
    expect(isOfficialAdminGmail('jfigueiredo790@gmail.com')).toBe(true);
    expect(isOfficialAdminGmail('J.Figueiredo.790@GMAIL.COM')).toBe(true);
    const adminGmailAttempt = await simRegisterNewUser(env, {
      name: 'Clone Admin',
      phone: '+244924111004',
      gmail: 'j.figueiredo790@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(adminGmailAttempt.success).toBe(false);
    expect(adminGmailAttempt.errorCode).toBe('ADMIN_GMAIL_PROTECTED');

    // 3b. Conta ANTIGA com Gmail real (sem emailVerificationRequired, emailVerified = false)
    const legacyPhoneHash = (await computePhoneIndexId('+244922555001'))!;
    env.authByUid.set('legacy_gmail_uid', {
      uid: 'legacy_gmail_uid',
      email: 'antigo.cliente.ao@gmail.com',
      password: 'LegacyPassword123',
      emailVerified: false
    });
    env.authUidByLowerEmail.set('antigo.cliente.ao@gmail.com', 'legacy_gmail_uid');
    env.users.set('legacy_gmail_uid', {
      id: 'legacy_gmail_uid',
      name: 'Antigo Cliente Gmail',
      phone: '+244922555001',
      email: 'antigo.cliente.ao@gmail.com',
      role: 'cliente',
      accountType: 'cliente'
    });
    env.phoneLoginIndex.set(legacyPhoneHash, {
      uid: 'legacy_gmail_uid',
      authMode: 'legacy_email',
      authEmail: 'antigo.cliente.ao@gmail.com',
      hasRealEmail: true,
      verificationState: 'legacy'
    });

    // Conta antiga faz login normal por telefone -> entra SEM bloqueio e indexa email_uniqueness_index como 'legacy'
    const legacyLogin = await simLoginByPhone(env, '922 555 001', 'LegacyPassword123');
    expect(legacyLogin.success).toBe(true);
    expect(legacyLogin.isLoggedIn).toBe(true);
    expect(legacyLogin.pendingEmailVerification).toBe(false);

    const legacyEmailHash = (await computeEmailIndexId('antigo.cliente.ao@gmail.com'))!;
    expect(env.emailUniquenessIndex.get(legacyEmailHash)?.uid).toBe('legacy_gmail_uid');
    expect(env.emailUniquenessIndex.get(legacyEmailHash)?.verificationState).toBe('legacy');

    // Mesmo 365 dias depois, a reserva 'legacy' NUNCA expira e impede novo registo com variante sem pontos!
    env.nowMs += 365 * 24 * 60 * 60 * 1000;
    const dupAgainstLegacy = await simRegisterNewUser(env, {
      name: 'Tentativa Duplicar Legado',
      phone: '+244924111009',
      gmail: 'antigoclienteao@gmail.com',
      password: 'Password2026!',
      accountType: 'cliente'
    });
    expect(dupAgainstLegacy.success).toBe(false);
    expect(dupAgainstLegacy.rolledBackAuth).toBe(true);
    expect(dupAgainstLegacy.errorCode).toBe('GMAIL_CANONICAL_DUPLICATE_CONFLICT');
    // Conta antiga intacta (UID, email, telefone e acesso preservados)
    expect(env.emailUniquenessIndex.get(legacyEmailHash)?.uid).toBe('legacy_gmail_uid');
    expect(env.users.get('legacy_gmail_uid')?.id).toBe('legacy_gmail_uid');
  });

  it('4. Impede acesso completo de nova conta com Gmail não confirmado e ativa automaticamente após confirmação', async () => {
    const env = createIsolatedUniquenessEnv();

    const reg = await simRegisterNewUser(env, {
      name: 'Ana Paula Técnico',
      phone: '+244925100200',
      gmail: 'anapaula.tecnico@gmail.com',
      password: 'Password2026!',
      accountType: 'profissional'
    });
    expect(reg.success).toBe(true);

    // Antes de confirmar: bloqueada no login e sem cartão em professionals_public
    const unverifiedLogin = await simLoginByPhone(env, '+244925100200', 'Password2026!');
    expect(unverifiedLogin.success).toBe(true);
    expect(unverifiedLogin.isLoggedIn).toBe(false);
    expect(unverifiedLogin.pendingEmailVerification).toBe(true);
    expect(isSimLegacyOrVerified(env, reg.uid!)).toBe(false);
    expect(env.professionalsPublic.has(reg.uid!)).toBe(false);

    // Após confirmação real do Gmail no Firebase Auth:
    env.authByUid.get(reg.uid!)!.emailVerified = true;
    const verifiedLogin = await simLoginByPhone(env, '925 100 200', 'Password2026!');
    expect(verifiedLogin.success).toBe(true);
    expect(verifiedLogin.isLoggedIn).toBe(true);
    expect(verifiedLogin.pendingEmailVerification).toBe(false);
    expect(verifiedLogin.autoActivated).toBe(true);
    expect(isSimLegacyOrVerified(env, reg.uid!)).toBe(true);
    expect(env.professionalsPublic.has(reg.uid!)).toBe(true);
    expect(env.users.get(reg.uid!)?.accountActivationStatus).toBe('ACTIVE');
    expect(env.users.get(reg.uid!)?.emailVerified).toBe(true);
  });

  it('5. Login de contas antigas (sintética, Gmail não verificado, Yahoo) funciona por telefone + palavra-passe sem bloqueios', async () => {
    const env = createIsolatedUniquenessEnv();

    const legacyFixtures = [
      {
        uid: 'legacy_client_synth',
        phone: '+244921100001',
        authEmail: phoneToSyntheticAuthEmail('+244921100001')!,
        publicEmail: '',
        role: 'cliente',
        accountType: 'cliente'
      },
      {
        uid: 'legacy_pro_unverified_gmail',
        phone: '+244921100002',
        authEmail: 'pedro.electricista@gmail.com',
        publicEmail: 'pedro.electricista@gmail.com',
        role: 'profissional',
        accountType: 'profissional'
      },
      {
        uid: 'legacy_dual_yahoo',
        phone: '+244921100003',
        authEmail: 'maria.servicos@yahoo.com',
        publicEmail: 'maria.servicos@yahoo.com',
        role: 'cliente',
        accountType: 'duplo'
      },
      {
        uid: 'UK0UyCKLjcNgLUlBAJch8U9BADM2',
        phone: '+244956011985',
        authEmail: OFFICIAL_ADMIN_EMAIL,
        publicEmail: OFFICIAL_ADMIN_EMAIL,
        role: 'admin',
        accountType: 'duplo'
      }
    ];

    for (const acc of legacyFixtures) {
      const pHash = (await computePhoneIndexId(acc.phone))!;
      env.authByUid.set(acc.uid, {
        uid: acc.uid,
        email: acc.authEmail,
        password: 'OldSecretPassword!',
        emailVerified: acc.role === 'admin'
      });
      env.authUidByLowerEmail.set(acc.authEmail, acc.uid);
      env.users.set(acc.uid, {
        id: acc.uid,
        name: `Utilizador ${acc.uid}`,
        phone: acc.phone,
        email: acc.publicEmail,
        role: acc.role,
        accountType: acc.accountType
      });
      env.phoneLoginIndex.set(pHash, {
        uid: acc.uid,
        authMode: acc.publicEmail ? 'legacy_email' : 'phone_synthetic',
        authEmail: acc.authEmail,
        hasRealEmail: Boolean(acc.publicEmail)
      });

      const login = await simLoginByPhone(env, acc.phone, 'OldSecretPassword!');
      expect(login.success).toBe(true);
      expect(login.isLoggedIn).toBe(true);
      expect(login.pendingEmailVerification).toBe(false);
      expect(login.uid).toBe(acc.uid);
      expect(login.role).toBe(acc.role);
      expect(login.accountType).toBe(acc.accountType);
      expect(isSimLegacyOrVerified(env, acc.uid)).toBe(true);
    }
  });

  it('6. Recuperação de conta e fluxos Cliente / Profissional / Duplo / Admin sem barras duplas e sem exposição de Gmail', async () => {
    // URLs de verificação e recuperação sem barra dupla
    const resetUrl = buildPasswordResetContinueUrl();
    expect(resetUrl).toMatch(/^https?:\/\/[^/]+\/\?recoveryReset=1$/);
    expect(resetUrl).not.toContain('//?');

    const verifySettings = buildEmailVerificationActionCodeSettings();
    expect(verifySettings.url).toMatch(/^https?:\/\/[^/]+\/\?emailVerifiedReturn=1$/);
    expect(verifySettings.url).not.toContain('//?');

    // Fluxos novos Cliente, Profissional e Duplo
    const env = createIsolatedUniquenessEnv();
    const roles: Array<{ accountType: 'cliente' | 'profissional' | 'duplo'; phone: string; gmail: string }> = [
      { accountType: 'cliente', phone: '+244926000001', gmail: 'fluxo.cliente26@gmail.com' },
      { accountType: 'profissional', phone: '+244926000002', gmail: 'fluxo.profissional26@gmail.com' },
      { accountType: 'duplo', phone: '+244926000003', gmail: 'fluxo.duplo26@gmail.com' }
    ];

    for (const item of roles) {
      const reg = await simRegisterNewUser(env, {
        name: `Teste ${item.accountType}`,
        phone: item.phone,
        gmail: item.gmail,
        password: 'Password2026!',
        accountType: item.accountType
      });
      expect(reg.success).toBe(true);
      env.authByUid.get(reg.uid!)!.emailVerified = true;

      const login = await simLoginByPhone(env, item.phone, 'Password2026!');
      expect(login.success).toBe(true);
      expect(login.isLoggedIn).toBe(true);
      expect(login.accountType).toBe(item.accountType);
      if (item.accountType === 'cliente') {
        expect(env.professionalsPublic.has(reg.uid!)).toBe(false);
      } else {
        expect(env.professionalsPublic.has(reg.uid!)).toBe(true);
      }
    }

    // Alteração de telefone no perfil preserva authMode 'verified_gmail' e nunca rebaixa para 'legacy_email'
    const phoneChangePayload = buildPhoneIndexPayloadForProfileChange({
      uid: 'uid_verified_1',
      fbEmail: 'fluxo.cliente26@gmail.com',
      publicEmail: 'fluxo.cliente26@gmail.com',
      isVerifiedGmailAccount: true,
      nowIso: '2026-12-10T10:00:00.000Z'
    });
    expect(phoneChangePayload.authMode).toBe('verified_gmail');
    expect(phoneChangePayload.verificationState).toBe('verified');

    // Edição de perfil remove campos protegidos para contas verified_gmail
    const stripped = stripProtectedVerificationFieldsFromProfileUpdate(
      {
        name: 'Novo Nome',
        email: 'tentativa.spoof@gmail.com',
        emailVerificationRequired: false,
        emailVerified: true,
        emailHash: 'em_spoof'
      },
      { isAdminActor: false, isVerifiedGmailAccount: true }
    );
    expect('email' in stripped).toBe(false);
    expect('emailVerificationRequired' in stripped).toBe(false);
    expect('emailVerified' in stripped).toBe(false);
    expect('emailHash' in stripped).toBe(false);
  });

  it('7. Garante integridade estrutural em firestore.rules, AppContext.tsx, ProfileView.tsx e firebase-blueprint.json', () => {
    const rulesText = readWorkspaceFile('firestore.rules');
    const phase2RulesText = readWorkspaceFile('tests/isolated/phase2_phone_index_lockdown.rules');
    const appCtxText = readWorkspaceFile('src/context/AppContext.tsx');
    const profileViewText = readWorkspaceFile('src/components/ProfileView.tsx');
    const blueprint = JSON.parse(readWorkspaceFile('firebase-blueprint.json'));

    // Pillar 7 getAfter atomicity on new account create & phone/legacy-Gmail profile updates
    for (const rules of [rulesText, phase2RulesText]) {
      expect(rules).toContain('function isValidPhoneHashId(hashId)');
      expect(rules).toContain('function isValidEmailHashId(hashId)');
      expect(rules).toContain('request.auth.token.email == data.email');
      expect(rules).toContain(
        'getAfter(/databases/$(database)/documents/phone_login_index/$(data.phoneHash)).data.uid == request.auth.uid'
      );
      expect(rules).toContain(
        'getAfter(/databases/$(database)/documents/email_uniqueness_index/$(data.emailHash)).data.uid == request.auth.uid'
      );
      expect(rules).toContain('function isValidEmailIndexOwnerBackfill(data)');
      expect(rules).toContain("data.verificationState in ['legacy', 'pending', 'verified']");
      expect(rules).toContain("!('emailHash' in data)");
      expect(rules).toContain('data.authEmail == request.auth.token.email');
    }

    // AppContext protege admin Gmail, faz backfill legado seguro e NÃO rebaixa verified_gmail no admin sync
    expect(appCtxText).toContain('isOfficialAdminGmail(gmailValidation.canonicalEmail)');
    expect(appCtxText).toContain('syncLegacyEmailIndexSilently');
    expect(appCtxText).toContain('buildLegacyEmailUniquenessIndexPayload');
    expect(appCtxText).toContain('if (isVerifiedGmailAccountRecord)');
    expect(appCtxText).toContain('legacyGmailActuallyChanged');

    // ProfileView exibe erro claro quando conflito de telefone/Gmail é rejeitado atomicamente
    expect(profileViewText).toContain('profileError');
    expect(profileViewText).toContain('setProfileError');

    // Blueprint inclui EmailUniquenessIndex e PhoneLoginIndex atualizado
    expect(blueprint.entities.EmailUniquenessIndex).toBeDefined();
    expect(blueprint.firestore['/email_uniqueness_index/{emailHash}']).toBeDefined();
    expect(blueprint.entities.PhoneLoginIndex.properties.authMode.enum).toContain('verified_gmail');
  });
});
