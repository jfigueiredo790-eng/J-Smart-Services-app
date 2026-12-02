/**
 * FASE C2 — MÓDULO EXPERIMENTAL ISOLADO (DRAFT)
 * Validação de registo, normalização canónica de Gmail, validação de nome pessoal,
 * normalização de telefone angolano (+244) e controlo de cooldown/quota de reenvio.
 *
 * ISOLAMENTO: Este ficheiro existe APENAS em tests/isolated/ e NÃO altera nenhum ficheiro oficial.
 */

import { createHash } from 'crypto';

export type AccountRoleChoice = 'cliente' | 'profissional' | 'duplo';

export interface GmailValidationResult {
  valid: boolean;
  normalizedEmail: string;
  canonicalEmail: string;
  emailIndexId: string;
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

export interface AngolaPhoneValidationResult {
  valid: boolean;
  e164: string;
  local9Digits: string;
  phoneIndexId: string;
  errorCode?: 'PHONE_REQUIRED' | 'PHONE_INVALID_ANGOLA';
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

export const SYNTHETIC_PHONE_DOMAIN = '@phone.jsmartservices.com';
export const GMAIL_DOMAIN = '@gmail.com';
export const RESERVATION_TTL_HOURS = 72;
export const RESERVATION_TTL_MS = RESERVATION_TTL_HOURS * 60 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const RESEND_MAX_PER_HOUR = 5;
export const RESEND_WINDOW_MS = 60 * 60 * 1000;

/**
 * Normaliza telefone angolano para formato E.164 estrito (+244XXXXXXXXX).
 * Compatível com src/utils/phoneAuthUtils.ts sem alterar o ficheiro oficial.
 */
export function normalizeAngolaPhoneDraft(raw: string): AngolaPhoneValidationResult {
  const input = String(raw || '').trim();
  if (!input) {
    return {
      valid: false,
      e164: '',
      local9Digits: '',
      phoneIndexId: '',
      errorCode: 'PHONE_REQUIRED',
      errorMessage: 'O número de telefone angolano (+244) é obrigatório.'
    };
  }

  let digits = input.replace(/\D/g, '');
  if (digits.startsWith('00244')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('244') && digits.length === 12) {
    digits = digits.slice(3);
  }

  // Números móveis/fixos angolanos: 9 dígitos (tipicamente iniciados por 9 ou 2)
  if (!/^[92]\d{8}$/.test(digits)) {
    return {
      valid: false,
      e164: '',
      local9Digits: '',
      phoneIndexId: '',
      errorCode: 'PHONE_INVALID_ANGOLA',
      errorMessage: 'Introduza um número angolano válido (+244 seguido de 9 dígitos).'
    };
  }

  const e164 = `+244${digits}`;
  return {
    valid: true,
    e164,
    local9Digits: digits,
    phoneIndexId: computePhoneIndexIdDraft(e164)
  };
}

/**
 * Hash determinístico para phone_login_index (ph_<sha256>).
 */
export function computePhoneIndexIdDraft(phoneE164: string): string {
  const normalized = String(phoneE164 || '').trim();
  const digest = createHash('sha256').update(`jsmart-phone-v1:${normalized}`).digest('hex');
  return `ph_${digest.slice(0, 40)}`;
}

/**
 * Hash determinístico para email_uniqueness_index (em_<sha256>) usando Gmail canónico.
 */
export function computeEmailIndexIdDraft(canonicalGmail: string): string {
  const normalized = String(canonicalGmail || '').trim().toLowerCase();
  const digest = createHash('sha256').update(`jsmart-gmail-v1:${normalized}`).digest('hex');
  return `em_${digest.slice(0, 40)}`;
}

/**
 * Normalização canónica de Gmail para unicidade anti-duplicação:
 * - trim + lowercase
 * - remove todos os pontos (.) da parte local antes de @gmail.com
 * Ex.: "Joao.Alberto.23@GMAIL.COM" -> "joaoalberto23@gmail.com"
 */
export function canonicalizeGmailForUniqueness(rawEmail: string): string {
  const trimmed = String(rawEmail || '').trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return trimmed;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex);
  if (domain !== GMAIL_DOMAIN) return trimmed;
  return `${local.replace(/\./g, '')}${GMAIL_DOMAIN}`;
}

/**
 * Validação estrita de Gmail obrigatório para NOVAS contas:
 * - Obrigatório e com formato válido
 * - Apenas domínio @gmail.com (rejeita @googlemail.com, @yahoo.com, @hotmail.com, @outlook.com, sintéticos, etc.)
 * - Rejeita aliases com '+' (ex.: joao+teste@gmail.com)
 * - Parte local entre 6 e 30 caracteres [a-z0-9.], sem ponto inicial, ponto final ou pontos consecutivos (..)
 * - Produz canonicalEmail sem pontos e emailIndexId determinístico
 */
export function validateStrictGmail(rawEmail: string): GmailValidationResult {
  const normalized = String(rawEmail || '').trim().toLowerCase();
  if (!normalized) {
    return {
      valid: false,
      normalizedEmail: '',
      canonicalEmail: '',
      emailIndexId: '',
      errorCode: 'EMAIL_REQUIRED',
      errorMessage: 'O endereço Gmail (@gmail.com) é obrigatório.'
    };
  }

  if (normalized.endsWith(SYNTHETIC_PHONE_DOMAIN)) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      emailIndexId: '',
      errorCode: 'EMAIL_SYNTHETIC_FORBIDDEN',
      errorMessage: 'Endereços internos não são permitidos. Utilize o seu Gmail real (@gmail.com).'
    };
  }

  if (/\s/.test(normalized) || (normalized.match(/@/g) || []).length !== 1) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      emailIndexId: '',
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
      emailIndexId: '',
      errorCode: 'EMAIL_NON_GMAIL_FORBIDDEN',
      errorMessage: 'Apenas endereços terminados em @gmail.com são aceites para novos registos.'
    };
  }

  if (localPart.includes('+')) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      emailIndexId: '',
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
      emailIndexId: '',
      errorCode: 'EMAIL_LOCAL_PART_INVALID',
      errorMessage: 'O nome de utilizador do Gmail deve ter entre 6 e 30 caracteres válidos (letras, números e pontos simples).'
    };
  }

  const canonicalEmail = canonicalizeGmailForUniqueness(normalized);
  // Mesmo sem pontos, a parte local canónica tem de manter pelo menos 6 caracteres reais
  const canonicalLocal = canonicalEmail.split('@')[0];
  if (canonicalLocal.length < 6) {
    return {
      valid: false,
      normalizedEmail: normalized,
      canonicalEmail: '',
      emailIndexId: '',
      errorCode: 'EMAIL_LOCAL_PART_INVALID',
      errorMessage: 'O Gmail introduzido é demasiado curto após normalização.'
    };
  }

  return {
    valid: true,
    normalizedEmail: normalized,
    canonicalEmail,
    emailIndexId: computeEmailIndexIdDraft(canonicalEmail)
  };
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
 * - Aceita nomes simples com apelido (mín. 2 palavras) e nomes compostos com acentos, hífen e apóstrofo
 * - Permite nomes repetidos entre pessoas diferentes (NÃO há bloqueio de unicidade de nome)
 * - Rejeita URLs, e-mails, números de telefone/sequências numéricas, anúncios, frases longas, símbolos inválidos e palavrões
 */
export function validatePersonalFullName(rawName: string): FullNameValidationResult {
  const normalized = String(rawName || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return {
      valid: false,
      normalizedName: '',
      errorCode: 'NAME_REQUIRED',
      errorMessage: 'O nome completo é obrigatório.'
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

  // Permite apenas letras Unicode (incluindo acentos portugueses), espaços, hífen e apóstrofo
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
    // Rejeita palavras compostas só por pontuação ou letras repetidas abusivamente (ex: "aaaaaa")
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
 * Controla cooldown de 60 segundos e quota máxima de 5 reenvios por hora.
 */
export function checkVerificationResendAllowance(
  state: ResendCooldownState,
  nowMs: number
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
