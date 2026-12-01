import { describe, it, expect } from 'vitest';
import {
  shouldShowSessionLoadingScreen,
  shouldShowAuthModal,
  hasExplicitNavigationTarget,
  resolvePostAuthDefaultTab,
  resolveRestoredUserRole
} from './src/utils/authSessionUtils';

describe('J Smart Services - Session Initialization & authLoading Guard', () => {
  describe('Pre-confirmation loading gate (prevents temporary AuthModal flash on refresh)', () => {
    it('shows the discrete loading screen and NEVER shows AuthModal while authLoading is true (even if isLoggedIn starts false)', () => {
      expect(
        shouldShowSessionLoadingScreen({
          authLoading: true,
          hasResetPasswordFlow: false
        })
      ).toBe(true);

      expect(
        shouldShowAuthModal({
          authLoading: true,
          isLoggedIn: false,
          showAuthModal: false,
          hasResetPasswordFlow: false
        })
      ).toBe(false);

      expect(
        shouldShowAuthModal({
          authLoading: true,
          isLoggedIn: false,
          showAuthModal: true,
          hasResetPasswordFlow: false
        })
      ).toBe(false);
    });

    it('hides both loading screen and AuthModal once Firebase confirms an authenticated session', () => {
      expect(
        shouldShowSessionLoadingScreen({
          authLoading: false,
          hasResetPasswordFlow: false
        })
      ).toBe(false);

      expect(
        shouldShowAuthModal({
          authLoading: false,
          isLoggedIn: true,
          showAuthModal: false,
          hasResetPasswordFlow: false
        })
      ).toBe(false);
    });

    it('shows AuthModal ONLY after authLoading finishes and confirms no authenticated session exists', () => {
      expect(
        shouldShowSessionLoadingScreen({
          authLoading: false,
          hasResetPasswordFlow: false
        })
      ).toBe(false);

      expect(
        shouldShowAuthModal({
          authLoading: false,
          isLoggedIn: false,
          showAuthModal: false,
          hasResetPasswordFlow: false
        })
      ).toBe(true);
    });

    it('never interferes with password recovery reset links', () => {
      expect(
        shouldShowSessionLoadingScreen({
          authLoading: true,
          hasResetPasswordFlow: true
        })
      ).toBe(false);

      expect(
        shouldShowAuthModal({
          authLoading: false,
          isLoggedIn: false,
          showAuthModal: false,
          hasResetPasswordFlow: true
        })
      ).toBe(false);
    });
  });

  describe('Direct dashboard routing on restored session', () => {
    it('routes confirmed client directly to home panel', () => {
      expect(resolvePostAuthDefaultTab('cliente', false)).toBe('home');
    });

    it('routes confirmed professional directly to pro_dashboard', () => {
      expect(resolvePostAuthDefaultTab('profissional', false)).toBe('pro_dashboard');
    });

    it('routes confirmed admin directly to admin dashboard', () => {
      expect(resolvePostAuthDefaultTab('admin', false)).toBe('admin');
    });

    it('preserves explicit deep-link targets without overriding navigation', () => {
      expect(hasExplicitNavigationTarget('?tab=feed', '')).toBe(true);
      expect(hasExplicitNavigationTarget('?post=abc123', '')).toBe(true);
      expect(hasExplicitNavigationTarget('?pro=pro-1', '')).toBe(true);
      expect(hasExplicitNavigationTarget('?category=eletricidade', '')).toBe(true);
      expect(hasExplicitNavigationTarget('?admin=true', '')).toBe(true);
      expect(hasExplicitNavigationTarget('', '#admin')).toBe(true);
      expect(hasExplicitNavigationTarget('?mode=resetPassword&oobCode=xyz', '')).toBe(true);
      expect(hasExplicitNavigationTarget('', '')).toBe(false);
      expect(hasExplicitNavigationTarget('?login=true', '')).toBe(false);

      expect(resolvePostAuthDefaultTab('profissional', true)).toBeNull();
      expect(resolvePostAuthDefaultTab('admin', true)).toBeNull();
    });
  });

  describe('Role preservation during session restoration', () => {
    it('always resolves verified admin as admin', () => {
      expect(
        resolveRestoredUserRole({
          verifiedAdmin: true,
          firestoreRole: 'cliente',
          uid: 'admin-uid'
        })
      ).toBe('admin');
    });

    it('preserves last active mode on dual accounts (cliente/profissional) when UID matches', () => {
      expect(
        resolveRestoredUserRole({
          verifiedAdmin: false,
          firestoreRole: 'profissional',
          accountType: 'duplo',
          previousUserId: 'dual-uid-1',
          previousRole: 'cliente',
          uid: 'dual-uid-1'
        })
      ).toBe('cliente');

      expect(
        resolveRestoredUserRole({
          verifiedAdmin: false,
          firestoreRole: 'cliente',
          accountType: 'duplo',
          previousUserId: 'dual-uid-1',
          previousRole: 'profissional',
          uid: 'dual-uid-1'
        })
      ).toBe('profissional');
    });

    it('ignores stale cached role from a different UID', () => {
      expect(
        resolveRestoredUserRole({
          verifiedAdmin: false,
          firestoreRole: 'profissional',
          accountType: 'duplo',
          previousUserId: 'other-uid',
          previousRole: 'cliente',
          uid: 'dual-uid-1'
        })
      ).toBe('profissional');
    });
  });
});
