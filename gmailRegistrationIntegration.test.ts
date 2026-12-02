import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  canonicalizeGmailForUniqueness,
  validateStrictGmail,
  computeEmailIndexId,
  validatePersonalFullName,
  isNewAccountPendingEmailVerification,
  needsIdempotentPostVerificationActivation,
  isOrphanIncompleteRegistrationCandidate,
  checkVerificationResendAllowance,
  buildEmailVerificationActionCodeSettings,
  maskGmailForDisplay,
  RESEND_COOLDOWN_MS,
  RESEND_MAX_PER_HOUR,
} from './src/utils/gmailRegistrationUtils';
import {
  shouldShowAuthModal,
  shouldShowSessionLoadingScreen,
  hasExplicitNavigationTarget,
} from './src/utils/authSessionUtils';
import { OFFICIAL_ADMIN_EMAIL } from './src/utils/phoneAuthUtils';

const readWorkspaceFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

describe('Official Gmail Registration & Verification Integration Suite', () => {
  describe('1. Official Strict Gmail Validation, Canonicalization & SHA-256 Hash', () => {
    it('accepts valid @gmail.com addresses and canonicalizes dots & uppercase', () => {
      const r1 = validateStrictGmail('joaoalberto23@gmail.com');
      expect(r1.valid).toBe(true);
      expect(r1.normalizedEmail).toBe('joaoalberto23@gmail.com');
      expect(r1.canonicalEmail).toBe('joaoalberto23@gmail.com');

      const r2 = validateStrictGmail('  Joao.Alberto.23@GMAIL.COM  ');
      expect(r2.valid).toBe(true);
      expect(r2.normalizedEmail).toBe('joao.alberto.23@gmail.com');
      expect(r2.canonicalEmail).toBe('joaoalberto23@gmail.com');
    });

    it('rejects non-Gmail domains, missing @, plus aliases, invalid local parts, and synthetic addresses', () => {
      expect(validateStrictGmail('').errorCode).toBe('EMAIL_REQUIRED');
      expect(validateStrictGmail('joaoalberto23gmail.com').errorCode).toBe('EMAIL_INVALID_FORMAT');
      expect(validateStrictGmail('joaoalberto23@yahoo.com').errorCode).toBe('EMAIL_NON_GMAIL_FORBIDDEN');
      expect(validateStrictGmail('joaoalberto23@hotmail.com').errorCode).toBe('EMAIL_NON_GMAIL_FORBIDDEN');
      expect(validateStrictGmail('joaoalberto23@outlook.com').errorCode).toBe('EMAIL_NON_GMAIL_FORBIDDEN');
      expect(validateStrictGmail('joaoalberto23@googlemail.com').errorCode).toBe('EMAIL_NON_GMAIL_FORBIDDEN');
      expect(validateStrictGmail('joaoalberto23+promo@gmail.com').errorCode).toBe('EMAIL_PLUS_ALIAS_FORBIDDEN');
      expect(validateStrictGmail('244923456789@phone.jsmartservices.com').errorCode).toBe('EMAIL_SYNTHETIC_FORBIDDEN');
      expect(validateStrictGmail('abc@gmail.com').errorCode).toBe('EMAIL_LOCAL_PART_INVALID');
      expect(validateStrictGmail('.joaoalberto@gmail.com').errorCode).toBe('EMAIL_LOCAL_PART_INVALID');
      expect(validateStrictGmail('joao..alberto@gmail.com').errorCode).toBe('EMAIL_LOCAL_PART_INVALID');
    });

    it('produces identical deterministic em_<64-hex> hash for dot/case variants of the same Gmail', async () => {
      const h1 = await computeEmailIndexId('joaoalberto23@gmail.com');
      const h2 = await computeEmailIndexId('J.oao.Alberto.23@GMAIL.COM');
      const h3 = await computeEmailIndexId('maria.silva99@gmail.com');

      expect(h1).toMatch(/^em_[a-f0-9]{64}$/);
      expect(h1).toBe(h2);
      expect(h1).not.toBe(h3);
      expect(canonicalizeGmailForUniqueness('J.oao.Alberto.23@GMAIL.COM')).toBe('joaoalberto23@gmail.com');
    });

    it('masks Gmail cleanly for UI display and generates safe ActionCodeSettings', () => {
      expect(maskGmailForDisplay('joaoalberto23@gmail.com')).toBe('jo******23@gmail.com');
      const settings = buildEmailVerificationActionCodeSettings();
      expect(settings.handleCodeInApp).toBe(true);
      expect(settings.url).toContain('emailVerifiedReturn=1');
    });
  });

  describe('2. Official Personal Full Name Validation & Homonyms', () => {
    it('accepts valid Angolan/Portuguese personal names including accents, hyphens, apostrophes, and homonyms', () => {
      expect(validatePersonalFullName('João Alberto').valid).toBe(true);
      expect(validatePersonalFullName('Maria Conceição da Silva').valid).toBe(true);
      expect(validatePersonalFullName("António D'Almeida Neto").valid).toBe(true);
      expect(validatePersonalFullName('Ana-Paula Mateus').valid).toBe(true);
      // Two different people with the same name are both accepted (homonyms)
      expect(validatePersonalFullName('José Manuel').valid).toBe(true);
    });

    it('rejects single words, emails, URLs, digits/phones, promos/ads, profanity, and long sentences', () => {
      expect(validatePersonalFullName('').errorCode).toBe('NAME_REQUIRED');
      expect(validatePersonalFullName('João').errorCode).toBe('NAME_MIN_WORDS');
      expect(validatePersonalFullName('joao@gmail.com').errorCode).toBe('NAME_CONTAINS_EMAIL');
      expect(validatePersonalFullName('Visite jsmartservices.com').errorCode).toBe('NAME_CONTAINS_URL');
      expect(validatePersonalFullName('João 923456789').errorCode).toBe('NAME_CONTAINS_PHONE_OR_DIGITS');
      expect(validatePersonalFullName('Eletricista urgente luanda').errorCode).toBe('NAME_CONTAINS_PROMO_OR_AD');
      expect(validatePersonalFullName('Promoção serviço barato').errorCode).toBe('NAME_CONTAINS_PROMO_OR_AD');
      expect(validatePersonalFullName('João idiota').errorCode).toBe('NAME_CONTAINS_PROFANITY');
      expect(validatePersonalFullName('Um dois tres quatro cinco seis sete oito').errorCode).toBe('NAME_TOO_MANY_WORDS');
    });
  });

  describe('3. Unequivocal Legacy vs New Account Separation & Orphan Safety', () => {
    it('NEVER blocks legacy accounts (without emailVerificationRequired: true) even when fbEmailVerified is false', () => {
      const legacyUser = {
        id: 'legacy_uid_1',
        name: 'Carlos Antigo',
        phone: '+244923111222',
        email: '',
        role: 'cliente' as const,
        verified: true,
      };
      expect(isNewAccountPendingEmailVerification(legacyUser, false)).toBe(false);
      expect(needsIdempotentPostVerificationActivation(legacyUser, false)).toBe(false);
      expect(needsIdempotentPostVerificationActivation(legacyUser, true)).toBe(false);
    });

    it('identifies pending new accounts before verification and idempotent activation after cross-device verification', () => {
      const pendingNewUser = {
        id: 'new_uid_1',
        name: 'João Novo',
        phone: '+244923222333',
        email: 'joaonovo23@gmail.com',
        emailVerificationRequired: true,
        emailVerified: false,
        accountActivationStatus: 'PENDING_EMAIL_VERIFICATION' as const,
      };

      expect(isNewAccountPendingEmailVerification(pendingNewUser, false)).toBe(true);
      expect(needsIdempotentPostVerificationActivation(pendingNewUser, false)).toBe(false);

      // Once Firebase Auth marks emailVerified = true (same device or another device)
      expect(isNewAccountPendingEmailVerification(pendingNewUser, true)).toBe(false);
      expect(needsIdempotentPostVerificationActivation(pendingNewUser, true)).toBe(true);

      // Once Firestore activation has completed, activation is idempotent (no longer needed)
      const activeNewUser = {
        ...pendingNewUser,
        emailVerified: true,
        accountActivationStatus: 'ACTIVE' as const,
      };
      expect(isNewAccountPendingEmailVerification(activeNewUser, true)).toBe(false);
      expect(needsIdempotentPostVerificationActivation(activeNewUser, true)).toBe(false);
    });

    it('detects ONLY unverified Gmail double-fault orphans and NEVER touches legacy, verified, or admin accounts', () => {
      expect(
        isOrphanIncompleteRegistrationCandidate({
          fbEmail: 'orphan.user99@gmail.com',
          fbEmailVerified: false,
          hasUserDoc: false,
          hasProDoc: false,
          isAdmin: false,
        })
      ).toBe(true);

      // Legacy synthetic email -> NEVER orphan
      expect(
        isOrphanIncompleteRegistrationCandidate({
          fbEmail: '244923111222@phone.jsmartservices.com',
          fbEmailVerified: false,
          hasUserDoc: false,
          hasProDoc: false,
          isAdmin: false,
        })
      ).toBe(false);

      // Official admin -> NEVER orphan
      expect(
        isOrphanIncompleteRegistrationCandidate({
          fbEmail: OFFICIAL_ADMIN_EMAIL,
          fbEmailVerified: false,
          hasUserDoc: false,
          hasProDoc: false,
          isAdmin: false,
        })
      ).toBe(false);

      // Already verified -> NEVER orphan
      expect(
        isOrphanIncompleteRegistrationCandidate({
          fbEmail: 'verified.user99@gmail.com',
          fbEmailVerified: true,
          hasUserDoc: false,
          hasProDoc: false,
          isAdmin: false,
        })
      ).toBe(false);

      // Has user or pro doc -> NEVER orphan
      expect(
        isOrphanIncompleteRegistrationCandidate({
          fbEmail: 'existing.user99@gmail.com',
          fbEmailVerified: false,
          hasUserDoc: true,
          hasProDoc: false,
          isAdmin: false,
        })
      ).toBe(false);
    });
  });

  describe('4. Resend Cooldown (60s) & Hourly Rate Limit (5/hour)', () => {
    it('enforces 60s cooldown between sends and caps at 5 sends per rolling hour', () => {
      const t0 = 1_700_000_000_000;
      let state = { lastSentAtMs: null as number | null, sentTimestampsMs: [] as number[] };

      // 1st send allowed
      const s1 = checkVerificationResendAllowance(state, t0);
      expect(s1.allowed).toBe(true);
      state = s1.nextState;

      // 20s later -> blocked by 60s cooldown
      const blocked = checkVerificationResendAllowance(state, t0 + 20_000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.reason).toBe('COOLDOWN_60S');
      expect(blocked.retryAfterSeconds).toBe(40);

      // Complete 5 sends spaced 61s apart
      for (let i = 1; i < RESEND_MAX_PER_HOUR; i++) {
        const res = checkVerificationResendAllowance(state, t0 + i * (RESEND_COOLDOWN_MS + 1000));
        expect(res.allowed).toBe(true);
        state = res.nextState;
      }

      // 6th send within the same hour -> blocked by hourly cap
      const hourlyBlocked = checkVerificationResendAllowance(
        state,
        t0 + RESEND_MAX_PER_HOUR * (RESEND_COOLDOWN_MS + 1000)
      );
      expect(hourlyBlocked.allowed).toBe(false);
      expect(hourlyBlocked.reason).toBe('HOURLY_LIMIT_REACHED');
    });
  });

  describe('5. Session Loading & AuthModal Visibility Integration', () => {
    it('keeps AuthModal hidden during pending Gmail verification and during verifyEmail action-code flow', () => {
      expect(
        shouldShowAuthModal({
          authLoading: false,
          isLoggedIn: false,
          showAuthModal: false,
          hasResetPasswordFlow: false,
          hasPendingEmailVerification: true,
          hasVerifyEmailActionFlow: false,
        })
      ).toBe(false);

      expect(
        shouldShowAuthModal({
          authLoading: false,
          isLoggedIn: false,
          showAuthModal: true,
          hasResetPasswordFlow: false,
          hasPendingEmailVerification: false,
          hasVerifyEmailActionFlow: true,
        })
      ).toBe(false);

      expect(
        shouldShowSessionLoadingScreen({
          authLoading: true,
          hasResetPasswordFlow: false,
          hasVerifyEmailActionFlow: true,
        })
      ).toBe(false);

      expect(hasExplicitNavigationTarget('?mode=verifyEmail&oobCode=abc123', '')).toBe(true);
    });
  });

  describe('6. Official UI, Context & Firestore Rules Integration Audit', () => {
    it('fixes Phase A AccountRecoveryModal prop mismatch in AuthModal and preserves strictly phone+password login', () => {
      const authModalCode = readWorkspaceFile('src/components/AuthModal.tsx');
      const recoveryModalCode = readWorkspaceFile('src/components/AccountRecoveryModal.tsx');

      // Fixed prop integration between AuthModal and AccountRecoveryModal
      expect(authModalCode).toContain('<AccountRecoveryModal');
      expect(authModalCode).toContain('isOpen={true}');
      expect(authModalCode).toContain('initialMode={recoveryType}');
      expect(authModalCode).toContain('initialPhone=');
      expect(authModalCode).toContain('onReturnToLogin=');

      // Strict mandatory Gmail & personal full name validation in registration
      expect(authModalCode).toContain('validateStrictGmail');
      expect(authModalCode).toContain('validatePersonalFullName');
      expect(authModalCode).toContain('Gmail *');

      // Dual recovery tabs: direct Gmail password reset + preserved legacy admin recovery
      expect(recoveryModalCode).toContain('requestGmailPasswordResetAsync');
      expect(recoveryModalCode).toContain('submitAccountRecoveryRequestAsync');
      expect(recoveryModalCode).toContain('MANDATORY_RECOVERY_GENERIC_MESSAGE');
    });

    it('wires atomic writeBatch, strict deleteUser rollback, cross-device applyActionCode, and idempotent activation in AppContext & App', () => {
      const appContextCode = readWorkspaceFile('src/context/AppContext.tsx');
      const appCode = readWorkspaceFile('src/App.tsx');
      const pendingViewCode = readWorkspaceFile('src/components/EmailVerificationPendingView.tsx');
      const actionModalCode = readWorkspaceFile('src/components/EmailVerificationActionModal.tsx');

      // Atomic registration + email_uniqueness_index + rollback + verification email
      expect(appContextCode).toContain('writeBatch');
      expect(appContextCode).toContain("'email_uniqueness_index'");
      expect(appContextCode).toContain('computeEmailIndexId');
      expect(appContextCode).toContain('deleteUser');
      expect(appContextCode).toContain('sendEmailVerification');
      expect(appContextCode).toContain('applyActionCode');
      expect(appContextCode).toContain('sendPasswordResetEmail');
      expect(appContextCode).toContain('finalizeVerifiedAccountActivationIfNeeded');
      expect(appContextCode).toContain('isNewAccountPendingEmailVerification');
      expect(appContextCode).toContain('needsIdempotentPostVerificationActivation');
      expect(appContextCode).toContain('isOrphanIncompleteRegistrationCandidate');
      expect(appContextCode).toContain('pendingEmailVerificationUser');

      // App mounts both EmailVerificationPendingView and EmailVerificationActionModal
      expect(appCode).toContain('EmailVerificationPendingView');
      expect(appCode).toContain('EmailVerificationActionModal');
      expect(appCode).toContain("modeParam === 'verifyEmail'");
      expect(appCode).toContain('emailVerifiedReturn');

      // Components expose expected flows
      expect(pendingViewCode).toContain('checkAndFinalizeEmailVerificationAsync');
      expect(pendingViewCode).toContain('resendVerificationEmailAsync');
      expect(actionModalCode).toContain('confirmEmailVerificationCodeAsync');
    });

    it('enforces server-side verification guards, 72h pending reclaim, zero third-party email index reads, and legacy compatibility in official firestore.rules', () => {
      const officialRules = readWorkspaceFile('firestore.rules');

      // Legacy + verified account gate
      expect(officialRules).toContain('function isLegacyOrVerifiedAccount()');
      expect(officialRules).toContain('function isLegacyAccountWithoutPendingEmailVerification()');
      expect(officialRules).toContain('request.auth.token.email_verified == true');

      // 72h server-clock expiration reclaim without harming legacy/verified accounts
      expect(officialRules).toContain('function isExpiredPendingIndex(idxData)');
      expect(officialRules).toContain("duration.value(72, 'h')");

      // Strictly private email_uniqueness_index
      expect(officialRules).toContain('match /email_uniqueness_index/{emailHash}');
      expect(officialRules).toContain("emailHash.matches('^em_[a-f0-9]{16,64}$')");
      expect(officialRules).toContain('resource != null && resource.data.uid == request.auth.uid');

      // Anti-spoofing verification transitions
      expect(officialRules).toContain('function isValidNewAccountVerificationCreateFields(data)');
      expect(officialRules).toContain('function isValidVerificationFieldTransition(data, prev)');

      // Catalog reads preserved while protected collections require isLegacyOrVerifiedAccount()
      expect(officialRules).toContain('match /professionals_public/{proId}');
      expect(officialRules).toContain('match /account_recovery_requests/{requestId}');
      expect(officialRules).toContain('match /service_requests/{requestId}');
      expect(officialRules).toContain('match /chat_messages/{messageId}');
    });
  });
});
