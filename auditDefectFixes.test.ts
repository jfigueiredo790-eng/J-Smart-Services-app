import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  buildEmailVerificationActionCodeSettings,
  buildPasswordResetContinueUrl,
  stripProtectedVerificationFieldsFromProfileUpdate,
  buildPhoneIndexPayloadForProfileChange,
  resolveVerificationModalStep,
} from './src/utils/gmailRegistrationUtils';

const readWorkspaceFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

describe('Final Audit Defect Fixes — Regression & Security Verification Suite', () => {
  describe('Defect 1: Password Reset Continue URL & Fallback Handling', () => {
    it('builds valid continue URLs without duplicate slashes for both password reset and email verification', () => {
      const resetUrl = buildPasswordResetContinueUrl();
      expect(resetUrl).toBe('https://jsmartservices.com/?recoveryReset=1');
      expect(resetUrl).not.toContain('com//');
      expect(() => new URL(resetUrl)).not.toThrow();

      const verifySettings = buildEmailVerificationActionCodeSettings();
      expect(verifySettings.url).toBe('https://jsmartservices.com/?emailVerifiedReturn=1');
      expect(verifySettings.url).not.toContain('com//');
      expect(() => new URL(verifySettings.url)).not.toThrow();
    });

    it('wires buildPasswordResetContinueUrl, continue-URI fallback, anti-enumeration, and honest error reporting in AppContext', () => {
      const appContext = readWorkspaceFile('src/context/AppContext.tsx');
      const startIdx = appContext.indexOf('const requestGmailPasswordResetAsync');
      const endIdx = appContext.indexOf('const logoutPendingVerificationAsync');
      expect(startIdx).toBeGreaterThan(-1);
      expect(endIdx).toBeGreaterThan(startIdx);
      const resetBlock = appContext.slice(startIdx, endIdx);

      // Must NOT contain the old double-slash concatenation bug
      expect(resetBlock).not.toContain("split('?')[0]}/?recoveryReset=1");
      expect(resetBlock).toContain('buildPasswordResetContinueUrl()');

      // Must handle continue-uri errors by retrying sendPasswordResetEmail without ActionCodeSettings
      expect(resetBlock).toContain("code === 'auth/invalid-continue-uri'");
      expect(resetBlock).toContain("code === 'auth/unauthorized-continue-uri'");
      expect(resetBlock).toContain('await sendPasswordResetEmail(auth, check.normalizedEmail)');

      // Anti-enumeration preserved ONLY for user-not-found/invalid-email; real errors return success: false
      expect(resetBlock).toContain("code === 'auth/user-not-found' || code === 'auth/invalid-email'");
      expect(resetBlock).toContain("code === 'auth/too-many-requests'");
      expect(resetBlock).toContain("code === 'auth/network-request-failed'");
      expect(resetBlock).toContain('return handleResetError(fallbackErr)');
    });
  });

  describe('Defect 2: Legacy Accounts & Secondary Admin Retrocompatibility in firestore.rules', () => {
    const rules = readWorkspaceFile('firestore.rules');

    it('supports legacy professionals having professionals/{uid} without users/{uid}', () => {
      const legacyFnStart = rules.indexOf('function isLegacyAccountWithoutPendingEmailVerification()');
      const legacyFnEnd = rules.indexOf('function isExpiredPendingIndex(idxData)');
      expect(legacyFnStart).toBeGreaterThan(-1);
      expect(legacyFnEnd).toBeGreaterThan(legacyFnStart);
      const legacyFn = rules.slice(legacyFnStart, legacyFnEnd);

      expect(legacyFn).toContain('/databases/$(database)/documents/users/$(request.auth.uid)');
      expect(legacyFn).toContain('/databases/$(database)/documents/professionals/$(request.auth.uid)');
      // Must handle pro-only legacy document when users/{uid} does not exist
      expect(legacyFn).toContain('!exists(userPath) &&\n        exists(proPath)');

      const entitlementStart = rules.indexOf('function hasActiveProEntitlement()');
      const entitlementEnd = rules.indexOf('function isValidNewAccountVerificationCreateFields(data)');
      const entitlementFn = rules.slice(entitlementStart, entitlementEnd);
      expect(entitlementFn).toContain('exists(proPath)');
      expect(entitlementFn).toContain('exists(userPath)');
    });

    it('never blocks secondary admins without users/{uid} on protected operational collections', () => {
      // Every operational collection must place isAdmin() OUTSIDE isLegacyOrVerifiedAccount()
      const collectionsToCheck = [
        'match /trial_claims/{claimId}',
        'match /service_requests/{requestId}',
        'match /chat_messages/{messageId}',
        'match /reviews/{reviewId}',
        'match /posts/{postId}',
        'match /work_feed_posts/{postId}',
        'match /reports/{reportId}',
        'match /support_tickets/{ticketId}',
      ];

      for (const marker of collectionsToCheck) {
        const idx = rules.indexOf(marker);
        expect(idx).toBeGreaterThan(-1);
        const nextMatchIdx = rules.indexOf('\n    match /', idx + marker.length);
        const block = rules.slice(idx, nextMatchIdx > idx ? nextMatchIdx : idx + 1200);
        // Must NOT contain the old buggy pattern where isLegacyOrVerifiedAccount() wrapped isAdmin()
        expect(block).not.toMatch(/isLegacyOrVerifiedAccount\(\)\s*&&\s*\([^)]*\|\|\s*isAdmin\(\)/);
        expect(block).not.toMatch(/allow\s+(create|update|delete|get|list):[^;]*isLegacyOrVerifiedAccount\(\)\s*&&\s*[^;]*isValid[A-Za-z]+\([^)]*\)\s*&&\s*\([\s\S]*?isAdmin\(\)\s*\)\s*;/);
        expect(block).toContain('isAdmin()');
      }
    });

    it('allows legacy accounts to transition verified: false/absent -> true while blocking pending new accounts and deleteField bypasses', () => {
      const fnStart = rules.indexOf('function isValidVerificationFieldTransition(data, prev)');
      const fnEnd = rules.indexOf('function isPendingActivationTrialRevocation(data, prev)');
      const fn = rules.slice(fnStart, fnEnd);

      // Hardened against deleteField() bypass on emailVerificationRequired, pendingCreatedServerTimestamp, emailCanonical
      expect(fn).toContain("isNewVerificationAccount\n        ? ('emailVerificationRequired' in data && data.emailVerificationRequired == true)");
      expect(fn).toContain("('pendingCreatedServerTimestamp' in data && data.pendingCreatedServerTimestamp == prev.pendingCreatedServerTimestamp)");
      expect(fn).toContain("('emailCanonical' in data && data.emailCanonical == prev.emailCanonical)");

      // Legacy non-blocked accounts can set verified == true (Client -> Dual)
      expect(fn).toContain("(!isNewVerificationAccount && data.verified == true && !('blocked' in prev && prev.blocked == true))");
      // New accounts require server-verified token
      expect(fn).toContain('(data.verified == true && request.auth.token.email_verified == true)');
    });
  });

  describe('Defect 3: Profile Edit Protection, Verified Gmail Lock & Atomic Phone Change', () => {
    it('strips protected verification fields and verified Gmail for non-admins, while preserving admin authority', () => {
      const maliciousPayload = {
        name: 'João Alberto',
        city: 'Luanda',
        email: 'hacker@gmail.com',
        emailVerificationRequired: false,
        emailVerified: true,
        accountActivationStatus: 'ACTIVE',
        emailCanonical: 'hacker@gmail.com',
        emailHash: 'em_fake',
        pendingCreatedServerTimestamp: 'fake',
        authIdentifierType: 'legacy_email',
        verified: true,
      };

      const cleanedVerifiedUser = stripProtectedVerificationFieldsFromProfileUpdate(maliciousPayload, {
        isAdminActor: false,
        isVerifiedGmailAccount: true,
      });

      expect(cleanedVerifiedUser.name).toBe('João Alberto');
      expect(cleanedVerifiedUser.city).toBe('Luanda');
      expect(cleanedVerifiedUser.email).toBeUndefined();
      expect(cleanedVerifiedUser.emailVerificationRequired).toBeUndefined();
      expect(cleanedVerifiedUser.emailVerified).toBeUndefined();
      expect(cleanedVerifiedUser.accountActivationStatus).toBeUndefined();
      expect(cleanedVerifiedUser.emailCanonical).toBeUndefined();
      expect(cleanedVerifiedUser.emailHash).toBeUndefined();
      expect(cleanedVerifiedUser.pendingCreatedServerTimestamp).toBeUndefined();
      expect(cleanedVerifiedUser.authIdentifierType).toBeUndefined();
      expect(cleanedVerifiedUser.verified).toBeUndefined();

      // Legacy user (not verified_gmail) can still update optional display email while verification flags stay stripped
      const cleanedLegacyUser = stripProtectedVerificationFieldsFromProfileUpdate(maliciousPayload, {
        isAdminActor: false,
        isVerifiedGmailAccount: false,
      });
      expect(cleanedLegacyUser.email).toBe('hacker@gmail.com');
      expect(cleanedLegacyUser.emailVerificationRequired).toBeUndefined();
      expect(cleanedLegacyUser.verified).toBeUndefined();

      // Admin keeps full control
      const cleanedAdmin = stripProtectedVerificationFieldsFromProfileUpdate(maliciousPayload, {
        isAdminActor: true,
        isVerifiedGmailAccount: true,
      });
      expect(cleanedAdmin.email).toBe('hacker@gmail.com');
      expect(cleanedAdmin.verified).toBe(true);
    });

    it('preserves authMode: verified_gmail on phone change and never downgrades to legacy_email', () => {
      const verifiedPayload = buildPhoneIndexPayloadForProfileChange({
        uid: 'uid_new_1',
        fbEmail: 'joaoalberto23@gmail.com',
        publicEmail: 'joaoalberto23@gmail.com',
        isVerifiedGmailAccount: true,
        nowIso: '2026-12-02T10:00:00.000Z',
      });
      expect(verifiedPayload).toEqual({
        uid: 'uid_new_1',
        authMode: 'verified_gmail',
        authEmail: 'joaoalberto23@gmail.com',
        hasRealEmail: true,
        verificationState: 'verified',
        updatedAt: '2026-12-02T10:00:00.000Z',
      });

      const legacySyntheticPayload = buildPhoneIndexPayloadForProfileChange({
        uid: 'uid_legacy_synth',
        fbEmail: '244923111222@phone.jsmartservices.com',
        publicEmail: '',
        isVerifiedGmailAccount: false,
        nowIso: '2026-12-02T10:00:00.000Z',
      });
      expect(legacySyntheticPayload.authMode).toBe('phone_synthetic');
      expect(legacySyntheticPayload.verificationState).toBe('legacy');
      expect(legacySyntheticPayload.hasRealEmail).toBe(false);

      const legacyRealEmailPayload = buildPhoneIndexPayloadForProfileChange({
        uid: 'uid_legacy_email',
        fbEmail: 'maria.antiga@yahoo.com',
        publicEmail: 'maria.antiga@yahoo.com',
        isVerifiedGmailAccount: false,
        nowIso: '2026-12-02T10:00:00.000Z',
      });
      expect(legacyRealEmailPayload.authMode).toBe('legacy_email');
      expect(legacyRealEmailPayload.verificationState).toBe('legacy');
      expect(legacyRealEmailPayload.hasRealEmail).toBe(true);
    });

    it('enforces verified Gmail read-only UI, omits unchanged phone, uses atomic phone batch + rollback, and locks phone_login_index rules', () => {
      const profileView = readWorkspaceFile('src/components/ProfileView.tsx');
      expect(profileView).toContain('isVerifiedGmailAccount');
      expect(profileView).toContain('readOnly={currentUser.emailVerificationRequired === true && currentUser.role !== \'admin\'}');
      expect(profileView).toContain('Gmail verificado');
      expect(profileView).toContain('phoneChanged');

      const appContext = readWorkspaceFile('src/context/AppContext.tsx');
      const updateStart = appContext.indexOf('const updateUserProfile =');
      const updateEnd = appContext.indexOf('const changeProPlan =');
      const updateBlock = appContext.slice(updateStart, updateEnd);
      expect(updateBlock).toContain('stripProtectedVerificationFieldsFromProfileUpdate');
      expect(updateBlock).toContain('buildPhoneIndexPayloadForProfileChange');
      expect(updateBlock).toContain('const phoneBatch = writeBatch(db)');
      expect(updateBlock).toContain("phoneBatch.delete(doc(db, 'phone_login_index', oldIdxId))");
      expect(updateBlock).toContain('revertPhoneLocally()');

      const rules = readWorkspaceFile('firestore.rules');
      expect(rules).toContain("data.authMode == 'verified_gmail' &&\n            'verificationState' in data &&\n            data.verificationState == 'verified' &&\n            request.auth.token.email_verified == true");
      expect(rules).toContain("(!('authMode' in prev) || prev.authMode != 'verified_gmail' || data.authMode == 'verified_gmail')");
      expect(rules).toContain('(isLegacyOrVerifiedAccount() && existing().uid == request.auth.uid)');
    });
  });

  describe('Defect 5: Same-Device vs Cross-Device Verification Race Condition', () => {
    it('always waits for authLoading === false before deciding flow', () => {
      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: true,
          oobCode: null,
          isPostHostedReturn: true,
          isLoggedIn: false,
          hasFirebaseCurrentUser: false,
        })
      ).toBe('wait_auth_loading');

      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: true,
          oobCode: 'code_123',
          isPostHostedReturn: false,
          isLoggedIn: false,
          hasFirebaseCurrentUser: false,
        })
      ).toBe('wait_auth_loading');
    });

    it('cleanly separates already-activated same device, pending same device, oobCode, and cross-device without session', () => {
      // Same device where onAuthStateChanged already completed activation
      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: false,
          oobCode: null,
          isPostHostedReturn: true,
          isLoggedIn: true,
          hasFirebaseCurrentUser: true,
        })
      ).toBe('already_activated_same_device');

      // Same device with active Firebase session needing finalization
      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: false,
          oobCode: null,
          isPostHostedReturn: true,
          isLoggedIn: false,
          hasFirebaseCurrentUser: true,
        })
      ).toBe('finalize_same_device_session');

      // Other device without Firebase session -> prompts phone+password login
      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: false,
          oobCode: null,
          isPostHostedReturn: true,
          isLoggedIn: false,
          hasFirebaseCurrentUser: false,
        })
      ).toBe('prompt_phone_login_other_device');

      // In-app oobCode flow (works with or without session)
      expect(
        resolveVerificationModalStep({
          isOpen: true,
          authLoading: false,
          oobCode: 'oob_xyz',
          isPostHostedReturn: false,
          isLoggedIn: false,
          hasFirebaseCurrentUser: false,
        })
      ).toBe('apply_oob_code');
    });

    it('wires resolveVerificationModalStep and flow deduplication in EmailVerificationActionModal', () => {
      const modalCode = readWorkspaceFile('src/components/EmailVerificationActionModal.tsx');
      expect(modalCode).toContain('resolveVerificationModalStep');
      expect(modalCode).toContain('processedFlowKeyRef');
      expect(modalCode).toContain("decision === 'wait_auth_loading'");
      expect(modalCode).toContain("decision === 'already_activated_same_device'");
      expect(modalCode).toContain("decision === 'finalize_same_device_session'");
      expect(modalCode).toContain("decision === 'prompt_phone_login_other_device'");
    });
  });

  describe('Defect 6: Christmas Campaign Window Turnaround (31/01/2027 -> 01/02/2027)', () => {
    it('allows publishing professionals_public using server-persisted christmasCampaignEligible after window closes without letting users forge it', () => {
      const rules = readWorkspaceFile('firestore.rules');
      expect(rules).toContain('function hasPersistedChristmasEligibility(proId)');
      expect(rules).toContain('function isValidPublicProCreate(data, proId)');
      expect(rules).toContain('isChristmasCampaignWindow() || hasPersistedChristmasEligibility(proId)');
      expect(rules).toContain('isOwner(proId) && isLegacyOrVerifiedAccount() && isValidPublicProCreate(incoming(), proId)');

      // Creating a brand-new user/pro AFTER 01/02/2027 still requires isChristmasCampaignWindow()
      const userCreateStart = rules.indexOf('function isValidUserCreate(data, userId)');
      const userCreateEnd = rules.indexOf('function isValidClientToDualActivation');
      const userCreateFn = rules.slice(userCreateStart, userCreateEnd);
      expect(userCreateFn).toContain('(data.christmasCampaignEligible == false || isChristmasCampaignWindow())');
      expect(userCreateFn).not.toContain('hasPersistedChristmasEligibility');
    });
  });

  describe('Defect 7: Anti-Duplicate Free Trial Check & Server-Side Revocation Guard', () => {
    it('checks trial_claims before atomic activation batch and revokes duplicate trial without extending', () => {
      const appContext = readWorkspaceFile('src/context/AppContext.tsx');
      const fnStart = appContext.indexOf('const finalizeVerifiedAccountActivationIfNeeded');
      const fnEnd = appContext.indexOf('const checkAndFinalizeEmailVerificationAsync');
      const fn = appContext.slice(fnStart, fnEnd);

      // Checks trial_claims BEFORE writeBatch(db)
      const trialReadPos = fn.indexOf("getDoc(doc(db, 'trial_claims', claimId))");
      const batchCreatePos = fn.indexOf('const batch = writeBatch(db)');
      expect(trialReadPos).toBeGreaterThan(-1);
      expect(batchCreatePos).toBeGreaterThan(trialReadPos);

      expect(fn).toContain('alreadyUsedTrial = true');
      expect(fn).toContain('shouldRevokeDuplicateTrial');
      expect(fn).toContain('trialDurationDays: 0');
      expect(fn).toContain('freeTrialConsumed: true');
      expect(fn).toContain("subscriptionStatus: 'EXPIRED'");
      expect(fn).toContain('if (claim.alreadyExists) continue;');
    });

    it('restricts isPendingActivationTrialRevocation in firestore.rules strictly to revoking (never extending) during verified activation', () => {
      const rules = readWorkspaceFile('firestore.rules');
      const fnStart = rules.indexOf('function isPendingActivationTrialRevocation(data, prev)');
      const fnEnd = rules.indexOf('function isValidUserCreate(data, userId)');
      const fn = rules.slice(fnStart, fnEnd);

      expect(fn).toContain("prev.accountActivationStatus == 'PENDING_EMAIL_VERIFICATION'");
      expect(fn).toContain("data.accountActivationStatus == 'ACTIVE'");
      expect(fn).toContain('request.auth.token.email_verified == true');
      expect(fn).toContain('data.trialDurationDays == 0');
      expect(fn).toContain('data.freeTrialConsumed == true');
      expect(fn).toContain("data.subscriptionStatus == 'EXPIRED'");
      // Never allows extending trialDurationDays to 14
      expect(fn).not.toContain('data.trialDurationDays == 14');
    });
  });
});
