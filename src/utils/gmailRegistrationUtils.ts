/**
 * Validação oficial de registo para NOVOS utilizadores com Gmail obrigatório,
 * normalização canónica anti-duplicação, validação de nome pessoal,
 * controlo de frequência de reenvio e helpers de separação conta antiga vs nova.
 *
 * PROTEÇÃO DE CONTAS EXISTENTES:
 * - Contas antigas (sem `emailVerificationRequired === true`) NUNCA são bloqueadas.
 * - O login continua exclusivamente por telefone angolano (+244) e palavra-passe.
 */

import type { User } from '../types';
import { OFFICIAL_APP_URL } from '../config/domain';
import { OFFICIAL_ADMIN_EMAIL, isSyntheticPhoneAuthEmail } from './phoneAuthUtils';
import { computeSha256Hex } from './securityUtils';

export const GMAIL_DOMAIN = '@gmail.com';
export const RESERVATION_TTL_HOURS = 72;
export const RESERVATION_TTL_MS = RESERVATION_TTL_HOURS * 60 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const RESEND_MAX_PER_HOUR = 5;
export const RESEND_WINDOW_MS = 60 * 60 * 1000;

export interface StrictGmailValidationResult {
  valid: boolean;
  normalizedEmail: string;
  canonicalEmail: string;
  errorCode?:
    | 'EMAIL_REQUIRED'
    | 'EMAIL_INVALID_FORMAT'
    | 'EMAIL_SYNTHETIC_FORBIDDEN'
    | 'EMAIL_NON_GMAIL_FORBIDDEN'
    | 'EMAIL_PLUS_ALIAS_FORBIDDEN'
    | 'EMAIL_LOCAL_PART_INVALID';
  errorMessage?: string;
}

export interface FullNameValidationResult {
  valid: boolean;
  normalizedName: string;
  errorCode?:
    | 'NAME_REQUIRED'
    | 'NAME_TOO_SHORT'
    | 'NAME_TOO_LONG'
    | 'NAME_MIN_WORDS'
    | 'NAME_CONTAINS_URL'
    | 'NAME_CONTAINS_EMAIL'
    | 'NAME_CONTAINS_PHONE_OR_DIGITS'
    | 'NAME_INVALID_CHARS'
    | 'NAME_TOO_MANY_WORDS'
    | 'NAME_CONTAINS_PROMO_OR_AD'
    | 'NAME_CONTAINS_PROFANITY';
  errorMessage?: string;
}

export interface ResendCooldownState {
  lastSentAtMs: number | null;
  sentTimestampsMs: number[];
}

export interface ResendCooldownResult {
  allowed: boolean;
  retryAfterSeconds: number;
  reason?: 'COOLDOWN_60S' | 'HOURLY_LIMIT_REACHED';
  nextState: ResendCooldownState;
}

/**
 * Normalização canónica de Gmail para unicidade anti-duplicação:
 * - trim + lowercase
 * - normaliza domínio legado @googlemail.com -> @gmail.com
 * - remove sufixos de alias "+..." (para deteção de duplicados em contas legadas)
 * - remove todos os pontos (.) da parte local antes de @gmail.com
 * Ex.: "Joao.Alberto.23@GMAIL.COM" -> "joaoalberto23@gmail.com"
 *      "Joao.Alberto.23+promo@googlemail.com" -> "joaoalberto23@gmail.com"
 */
export function canonicalizeGmailForUniqueness(rawEmail: string | undefined | null): string {
  const trimmed = String(rawEmail || '').trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return trimmed;
  const rawLocal = trimmed.slice(0, atIndex);
  const rawDomain = trimmed.slice(atIndex);
  if (rawDomain !== GMAIL_DOMAIN && rawDomain !== '@googlemail.com') return trimmed;
  const plusIndex = rawLocal.indexOf('+');
  const baseLocal = plusIndex >= 0 ? rawLocal.slice(0, plusIndex) : rawLocal;
  return `${baseLocal.replace(/\./g, '')}${GMAIL_DOMAIN}`;
}

/**
 * Identifica se um e-mail real (não sintético) pertence à família Gmail (@gmail.com ou @googlemail.com).
 */
export function isGmailLikeAddress(rawEmail: string | undefined | null): boolean {
  const trimmed = String(rawEmail || '').trim().toLowerCase();
  if (!trimmed || isSyntheticPhoneAuthEmail(trimmed)) return false;
  return trimmed.endsWith(GMAIL_DOMAIN) || trimmed.endsWith('@googlemail.com');
}

/**
 * Verifica se o endereço Gmail (ou qualquer variante de pontos/maiúsculas) corresponde ao Gmail oficial do Super Admin.
 */
export function isOfficialAdminGmail(rawEmail: string | undefined | null): boolean {
  if (!rawEmail) return false;
  const canonicalInput = canonicalizeGmailForUniqueness(rawEmail);
  const canonicalAdmin = canonicalizeGmailForUniqueness(OFFICIAL_ADMIN_EMAIL);
  return Boolean(canonicalInput && canonicalAdmin && canonicalInput === canonicalAdmin);
}

export interface LegacyEmailUniquenessIndexPayload {
  uid: string;
  verificationState: 'legacy' | 'verified';
  updatedAt: string;
}

/**
 * Constrói o payload sem PII para indexação não destrutiva de contas antigas com Gmail em email_uniqueness_index.
 * Protege contas antigas contra novos registos com variantes de pontos/maiúsculas do mesmo Gmail.
 */
export function buildLegacyEmailUniquenessIndexPayload(params: {
  uid: string;
  emailVerified: boolean;
  nowIso: string;
}): LegacyEmailUniquenessIndexPayload {
  return {
    uid: params.uid,
    verificationState: params.emailVerified ? 'verified' : 'legacy',
    updatedAt: params.nowIso
  };
}

/**
 * Validação estrita de Gmail obrigatório para NOVAS contas:
 * - Apenas domínio @gmail.com (rejeita @googlemail.com, @yahoo.com, @hotmail.com, @outlook.com, sintéticos, etc.)
 * - Rejeita aliases com '+' (ex.: joao+teste@gmail.com)
 * - Parte local 6–30 caracteres [a-z0-9.], sem ponto inicial/final/consecutivo
 */
export function validateStrictGmail(rawEmail: string | undefined | null): StrictGmailValidationResult {
  const normalized = String(rawEmail || '').trim().toLowerCase();
  if (!normalized) {
    return {
      valid: false,
      normalizedEmail: '',
      canonicalEmail: '',
      errorCode: 'EMAIL_REQUIRED',
      errorMessage: 'O endereço Gmail (@gmail.com) é obrigatório para novas contas.'
    };
  }

  if (isSyntheticPhoneAuthEmail(normalized)) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_SYNTHETIC_FORBIDDEN',
      errorMessage: 'Endereços internos não são permitidos. Utilize o seu Gmail real (@gmail.com).'
    };
  }

  if (/\s/.test(normalized) || (normalized.match(/@/g) || []).length !== 1) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_INVALID_FORMAT',
      errorMessage: 'Formato de e-mail inválido. Exemplo aceite: joaoalberto23@gmail.com.'
    };
  }

  const [localPart, domainPart] = normalized.split('@');
  if (domainPart !== 'gmail.com') {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_NON_GMAIL_FORBIDDEN',
      errorMessage: 'Apenas endereços terminados em @gmail.com são aceites para novos registos.'
    };
  }

  if (localPart.includes('+')) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_PLUS_ALIAS_FORBIDDEN',
      errorMessage: 'Aliases com o símbolo "+" não são permitidos. Utilize o seu Gmail principal.'
    };
  }

  if (
    localPart.length < 6 ||
    localPart.length > 30 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !/^[a-z0-9.]+$/.test(localPart)
  ) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_LOCAL_PART_INVALID',
      errorMessage: 'O nome de utilizador do Gmail deve ter entre 6 e 30 caracteres válidos (letras, números e pontos simples).'
    };
  }

  const canonicalEmail = canonicalizeGmailForUniqueness(normalized);
  const canonicalLocal = canonicalEmail.split('@')[0];
  if (canonicalLocal.length < 6) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      errorCode: 'EMAIL_LOCAL_PART_INVALID',
      errorMessage: 'O endereço Gmail introduzido é demasiado curto após normalização.'
    };
  }

  return {
    valid: true,
    normalizedEmail: normalized,
    canonicalEmail
  };
}

/**
 * Calcula o ID determinístico SHA-256 para email_uniqueness_index: "em_<64-hex>".
 * Funciona no navegador (WebCrypto) e em Node/Vitest sem expor o Gmail em texto claro.
 */
export async function computeEmailIndexId(rawOrCanonicalGmail: string): Promise<string | null> {
  const canonical = canonicalizeGmailForUniqueness(rawOrCanonicalGmail);
  if (!canonical || !canonical.endsWith(GMAIL_DOMAIN)) return null;
  const localPart = canonical.slice(0, canonical.indexOf('@'));
  if (!localPart) return null;
  const digest = await computeSha256Hex(`jsmart-gmail-v1:${canonical}`);
  if (!digest) return null;
  return `em_${digest}`;
}

const PROMO_SPAM_PATTERNS: RegExp[] = [
  /\b(promo[cç][aã]o|desconto|barato|gr[aá]tis|oportunidade|ligue|whatsapp|zap|telef|contacto|vende-se|aluga-se|servi[cç]os?\s+baratos?|fa[cç]o\s+todo|chama\s+no)\b/i,
  /\b(eletricista|canalizador|pintor|pedreiro|t[eé]cnico)\s+(barato|24h|urgente|luanda)\b/i,
  /[!?]{2,}/,
  /\.{2,}/
];

const PROFANITY_PATTERNS: RegExp[] = [
  /\b(merda|caralho|porra|puta|fdp|idiota|burro|cabr[aã]o|ot[aá]rio|fuck|shit|bitch)\b/i
];

const URL_PATTERN = /(https?:\/\/|www\.|\.(com|ao|net|org|pt|br|io|co)\b)/i;

/**
 * Validação de nome completo pessoal:
 * - Aceita nomes simples com apelido (mín. 2 palavras), compostos, acentos, hífen e apóstrofo
 * - Permite homónimos (pessoas diferentes com o mesmo nome)
 * - Rejeita URLs, e-mails, números/telefones, anúncios, frases longas, símbolos inválidos e palavrões
 */
export function validatePersonalFullName(rawName: string | undefined | null): FullNameValidationResult {
  const normalized = String(rawName || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return {
      valid: false,
      normalizedName: '',
      errorCode: 'NAME_REQUIRED',
      errorMessage: 'Por favor preencha o seu Nome Completo.'
    };
  }

  if (normalized.length < 4) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_TOO_SHORT',
      errorMessage: 'Introduza o seu nome completo (nome e apelido).'
    };
  }

  if (normalized.length > 80) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_TOO_LONG',
      errorMessage: 'O nome completo não pode exceder 80 caracteres.'
    };
  }

  if (normalized.includes('@')) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_CONTAINS_EMAIL',
      errorMessage: 'O nome não pode conter endereços de e-mail ou "@".'
    };
  }

  if (URL_PATTERN.test(normalized)) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_CONTAINS_URL',
      errorMessage: 'O nome não pode conter links ou endereços web.'
    };
  }

  if (/\d/.test(normalized)) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_CONTAINS_PHONE_OR_DIGITS',
      errorMessage: 'O nome pessoal não pode conter números ou contactos telefónicos.'
    };
  }

  if (!/^[\p{L}\s'\-]+$/u.test(normalized)) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_INVALID_CHARS',
      errorMessage: 'O nome contém símbolos inválidos. Utilize apenas letras do seu nome pessoal.'
    };
  }

  const words = normalized.split(' ').filter(Boolean);
  if (words.length < 2) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_MIN_WORDS',
      errorMessage: 'Indique pelo menos o primeiro nome e o apelido.'
    };
  }

  if (words.length > 7) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_TOO_MANY_WORDS',
      errorMessage: 'O nome parece uma frase. Introduza apenas o seu nome completo pessoal.'
    };
  }

  for (const word of words) {
    if (!/\p{L}/u.test(word) || /(.)\1{3,}/i.test(word)) {
      return {
        valid: false,
        normalizedName: normalized,
        errorCode: 'NAME_INVALID_CHARS',
        errorMessage: 'O nome contém termos inválidos ou caracteres repetidos.'
      };
    }
  }

  if (PROFANITY_PATTERNS.some((rx) => rx.test(normalized))) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_CONTAINS_PROFANITY',
      errorMessage: 'O nome contém linguagem imprópria.'
    };
  }

  if (PROMO_SPAM_PATTERNS.some((rx) => rx.test(normalized))) {
    return {
      valid: false,
      normalizedName: normalized,
      errorCode: 'NAME_CONTAINS_PROMO_OR_AD',
      errorMessage: 'Introduza o seu nome pessoal e não anúncios ou descrições comerciais.'
    };
  }

  return {
    valid: true,
    normalizedName: normalized
  };
}

/**
 * Separação inequívoca entre conta antiga e nova conta pendente:
 * - Contas antigas (sem `emailVerificationRequired === true`) devolvem SEMPRE `false`.
 * - Novas contas já confirmadas no Firebase Auth (`fbEmailVerified === true`) devolvem `false`.
 */
export function isNewAccountPendingEmailVerification(
  userDoc: Partial<User> | null | undefined,
  fbEmailVerified: boolean
): boolean {
  if (!userDoc) return false;
  if (userDoc.emailVerificationRequired !== true) return false;
  if (fbEmailVerified) return false;
  return userDoc.emailVerified !== true || userDoc.accountActivationStatus === 'PENDING_EMAIL_VERIFICATION';
}

/**
 * Verifica se uma nova conta confirmou o Gmail no Auth mas ainda precisa de executar
 * a ativação idempotente no Firestore (ex.: confirmou noutro dispositivo e fez login agora).
 */
export function needsIdempotentPostVerificationActivation(
  userDoc: Partial<User> | null | undefined,
  fbEmailVerified: boolean
): boolean {
  if (!userDoc) return false;
  if (userDoc.emailVerificationRequired !== true) return false;
  if (!fbEmailVerified) return false;
  return userDoc.accountActivationStatus !== 'ACTIVE' || userDoc.emailVerified !== true;
}

/**
 * Deteção segura de conta órfã resultante de dupla falha (Auth criou utilizador,
 * writeBatch falhou E deleteUser() falhou por queda de rede).
 * NUNCA identifica contas verificadas, contas legadas sintéticas ou conta oficial admin.
 */
export function isOrphanIncompleteRegistrationCandidate(params: {
  fbEmail?: string | null;
  fbEmailVerified: boolean;
  hasUserDoc: boolean;
  hasProDoc: boolean;
  isAdmin: boolean;
}): boolean {
  if (params.hasUserDoc || params.hasProDoc || params.isAdmin) return false;
  if (params.fbEmailVerified) return false;
  const emailLower = (params.fbEmail || '').trim().toLowerCase();
  if (!emailLower) return false;
  if (isSyntheticPhoneAuthEmail(emailLower)) return false;
  if (emailLower === OFFICIAL_ADMIN_EMAIL) return false;
  return emailLower.endsWith(GMAIL_DOMAIN);
}

/**
 * Controlo de frequência para reenvio do link de confirmação (cooldown 60s + máx. 5/hora).
 */
export function checkVerificationResendAllowance(
  state: ResendCooldownState,
  nowMs: number = Date.now()
): ResendCooldownResult {
  const recentWindow = state.sentTimestampsMs.filter((ts) => nowMs - ts < RESEND_WINDOW_MS);

  if (state.lastSentAtMs !== null && nowMs - state.lastSentAtMs < RESEND_COOLDOWN_MS) {
    const remainingMs = RESEND_COOLDOWN_MS - (nowMs - state.lastSentAtMs);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(remainingMs / 1000),
      reason: 'COOLDOWN_60S',
      nextState: {
        lastSentAtMs: state.lastSentAtMs,
        sentTimestampsMs: recentWindow
      }
    };
  }

  if (recentWindow.length >= RESEND_MAX_PER_HOUR) {
    const oldest = Math.min(...recentWindow);
    const remainingMs = Math.max(1000, RESEND_WINDOW_MS - (nowMs - oldest));
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(remainingMs / 1000),
      reason: 'HOURLY_LIMIT_REACHED',
      nextState: {
        lastSentAtMs: state.lastSentAtMs,
        sentTimestampsMs: recentWindow
      }
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    nextState: {
      lastSentAtMs: nowMs,
      sentTimestampsMs: [...recentWindow, nowMs]
    }
  };
}

const RESEND_STORAGE_PREFIX = 'jsmart_verify_resend_v1:';

export function loadResendCooldownState(uid: string): ResendCooldownState {
  if (typeof window === 'undefined' || !uid) {
    return { lastSentAtMs: null, sentTimestampsMs: [] };
  }
  try {
    const raw = window.localStorage.getItem(`${RESEND_STORAGE_PREFIX}${uid}`);
    if (!raw) return { lastSentAtMs: null, sentTimestampsMs: [] };
    const parsed = JSON.parse(raw);
    const lastSentAtMs = typeof parsed?.lastSentAtMs === 'number' ? parsed.lastSentAtMs : null;
    const sentTimestampsMs = Array.isArray(parsed?.sentTimestampsMs)
      ? parsed.sentTimestampsMs.filter((n: unknown): n is number => typeof n === 'number' && Number.isFinite(n))
      : [];
    return { lastSentAtMs, sentTimestampsMs };
  } catch {
    return { lastSentAtMs: null, sentTimestampsMs: [] };
  }
}

export function saveResendCooldownState(uid: string, state: ResendCooldownState): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(`${RESEND_STORAGE_PREFIX}${uid}`, JSON.stringify(state));
  } catch {
    // ignore storage quota restrictions
  }
}

function resolveAppBaseOrigin(): string {
  const rawBase =
    typeof window !== 'undefined' &&
    window.location?.origin &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
      ? window.location.origin
      : OFFICIAL_APP_URL;

  return rawBase.replace(/\/+$/, '');
}

/**
 * Configura o URL de retorno do link de verificação do Firebase Auth (sem barras duplicadas).
 */
export function buildEmailVerificationActionCodeSettings(): { url: string; handleCodeInApp: boolean } {
  return {
    url: `${resolveAppBaseOrigin()}/?emailVerifiedReturn=1`,
    handleCodeInApp: true
  };
}

/**
 * Constrói o URL de retorno oficial para recuperação de palavra-passe via Gmail
 * garantindo formato válido sem barra dupla ("https://jsmartservices.com/?recoveryReset=1").
 */
export function buildPasswordResetContinueUrl(): string {
  return `${resolveAppBaseOrigin()}/?recoveryReset=1`;
}

/**
 * Remove campos sensíveis de verificação e metadados imutáveis de autenticação
 * de qualquer edição de perfil feita por utilizadores não administradores.
 */
export function stripProtectedVerificationFieldsFromProfileUpdate<T extends Record<string, any>>(
  updates: T,
  options: { isAdminActor: boolean; isVerifiedGmailAccount: boolean }
): T {
  const clean = { ...updates };
  if (options.isAdminActor) return clean;

  delete (clean as any).emailVerificationRequired;
  delete (clean as any).emailVerified;
  delete (clean as any).accountActivationStatus;
  delete (clean as any).emailCanonical;
  delete (clean as any).emailHash;
  delete (clean as any).pendingCreatedServerTimestamp;
  delete (clean as any).authIdentifierType;
  delete (clean as any).verified;

  // Para novas contas com Gmail verificado, impede dessincronização entre Firestore e Firebase Auth
  if (options.isVerifiedGmailAccount) {
    delete (clean as any).email;
  }

  return clean;
}

export interface PhoneIndexPayloadForProfileChange {
  uid: string;
  authMode: 'phone_synthetic' | 'legacy_email' | 'verified_gmail';
  authEmail: string;
  hasRealEmail: boolean;
  verificationState: 'legacy' | 'verified';
  updatedAt: string;
}

/**
 * Constrói o payload correto para phone_login_index quando um utilizador altera o seu número de telefone
 * no perfil, preservando estritamente `authMode: 'verified_gmail'` sem nunca o converter em `'legacy_email'`.
 */
export function buildPhoneIndexPayloadForProfileChange(params: {
  uid: string;
  fbEmail: string;
  publicEmail?: string;
  isVerifiedGmailAccount: boolean;
  nowIso: string;
}): PhoneIndexPayloadForProfileChange {
  const emailLower = params.fbEmail.trim().toLowerCase();
  const isSynth = isSyntheticPhoneAuthEmail(emailLower);

  if (params.isVerifiedGmailAccount) {
    return {
      uid: params.uid,
      authMode: 'verified_gmail',
      authEmail: emailLower,
      hasRealEmail: true,
      verificationState: 'verified',
      updatedAt: params.nowIso
    };
  }

  return {
    uid: params.uid,
    authMode: isSynth ? 'phone_synthetic' : 'legacy_email',
    authEmail: emailLower,
    hasRealEmail: !isSynth || Boolean(params.publicEmail),
    verificationState: 'legacy',
    updatedAt: params.nowIso
  };
}

export type VerificationModalStepDecision =
  | 'wait_auth_loading'
  | 'apply_oob_code'
  | 'already_activated_same_device'
  | 'finalize_same_device_session'
  | 'prompt_phone_login_other_device'
  | 'idle';

/**
 * Decide deterministicamente o próximo passo do EmailVerificationActionModal,
 * aguardando SEMPRE `authLoading === false` para eliminar corridas no mesmo dispositivo.
 */
export function resolveVerificationModalStep(params: {
  isOpen: boolean;
  authLoading: boolean;
  oobCode: string | null;
  isPostHostedReturn: boolean;
  isLoggedIn: boolean;
  hasFirebaseCurrentUser: boolean;
}): VerificationModalStepDecision {
  if (!params.isOpen) return 'idle';
  if (params.authLoading) return 'wait_auth_loading';
  if (params.oobCode) return 'apply_oob_code';
  if (params.isPostHostedReturn) {
    if (params.isLoggedIn) return 'already_activated_same_device';
    if (params.hasFirebaseCurrentUser) return 'finalize_same_device_session';
    return 'prompt_phone_login_other_device';
  }
  return 'idle';
}

export function maskGmailForDisplay(email?: string | null): string {
  const clean = String(email || '').trim().toLowerCase();
  const [local, domain] = clean.split('@');
  if (!local || !domain) return clean;
  if (local.length <= 3) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(2, local.length - 4)))}${local.slice(-2)}@${domain}`;
}
