import type { UserRole } from '../types';

export type AuthLandingTab = 'home' | 'pro_dashboard' | 'admin';

export interface AuthModalVisibilityInput {
  authLoading: boolean;
  isLoggedIn: boolean;
  showAuthModal: boolean;
  hasResetPasswordFlow: boolean;
  hasPendingEmailVerification?: boolean;
  hasVerifyEmailActionFlow?: boolean;
}

export interface SessionLoadingScreenInput {
  authLoading: boolean;
  hasResetPasswordFlow: boolean;
  hasVerifyEmailActionFlow?: boolean;
}

/**
 * Determines whether the discrete session-verification splash screen should be rendered.
 * Blocks both the login modal and any premature guest/dashboard flash until Firebase Auth
 * confirms the current session state via `onAuthStateChanged`.
 */
export function shouldShowSessionLoadingScreen({
  authLoading,
  hasResetPasswordFlow,
  hasVerifyEmailActionFlow = false
}: SessionLoadingScreenInput): boolean {
  return authLoading && !hasResetPasswordFlow && !hasVerifyEmailActionFlow;
}

/**
 * Determines whether the AuthModal should be displayed.
 * Guarantees the login screen NEVER appears while Firebase Auth is still checking persistence,
 * while a new account is awaiting Gmail confirmation, or during an action-code flow.
 */
export function shouldShowAuthModal({
  authLoading,
  isLoggedIn,
  showAuthModal,
  hasResetPasswordFlow,
  hasPendingEmailVerification = false,
  hasVerifyEmailActionFlow = false
}: AuthModalVisibilityInput): boolean {
  if (authLoading || hasResetPasswordFlow || hasPendingEmailVerification || hasVerifyEmailActionFlow) {
    return false;
  }
  return !isLoggedIn || showAuthModal;
}

/**
 * Detects whether the current URL explicitly targets a specific view or deep link
 * so initial session restoration does not override intentional navigation.
 */
export function hasExplicitNavigationTarget(search: string, hash: string): boolean {
  const params = new URLSearchParams(search || '');
  const normalizedHash = (hash || '').toLowerCase();

  if ((params.get('mode') === 'resetPassword' || params.get('mode') === 'verifyEmail') && params.get('oobCode')) {
    return true;
  }
  if (params.get('recoveryReset') === '1') return true;
  if (params.get('admin') === 'true' || params.get('page') === 'admin' || normalizedHash.includes('admin')) {
    return true;
  }
  if (params.get('post') || params.get('tab') || params.get('category') || params.get('pro')) {
    return true;
  }
  return false;
}

/**
 * Resolves the default panel for an authenticated user after initial Firebase Auth restoration.
 * Returns `null` when an explicit URL target/deep link should take precedence.
 */
export function resolvePostAuthDefaultTab(
  role: UserRole | undefined,
  hasExplicitUrlTarget: boolean
): AuthLandingTab | null {
  if (hasExplicitUrlTarget) {
    return null;
  }
  if (role === 'admin') {
    return 'admin';
  }
  if (role === 'profissional') {
    return 'pro_dashboard';
  }
  return 'home';
}

/**
 * Resolves the effective active role when restoring a Firebase session, preserving the
 * user's last active mode on dual accounts (`accountType === 'duplo'`).
 */
export function resolveRestoredUserRole(params: {
  verifiedAdmin: boolean;
  firestoreRole: UserRole | undefined;
  accountType?: string;
  previousUserId?: string;
  previousRole?: UserRole;
  uid: string;
}): UserRole {
  const { verifiedAdmin, firestoreRole, accountType, previousUserId, previousRole, uid } = params;
  if (verifiedAdmin || firestoreRole === 'admin') {
    return 'admin';
  }
  if (
    accountType === 'duplo' &&
    previousUserId === uid &&
    (previousRole === 'cliente' || previousRole === 'profissional')
  ) {
    return previousRole;
  }
  return firestoreRole || 'cliente';
}
