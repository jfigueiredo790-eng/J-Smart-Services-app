import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  GLOBAL_SUBSCRIPTIONS_ACTIVE,
  areSubscriptionsEnabled,
  getProPlanStatus,
  validateProAction,
  validateClientAction,
  PLAN_PRICES,
  ORDERED_PAID_PLANS
} from '../../src/utils/planUtils';
import { isNotificationForUser } from '../../src/utils/notificationUtils';
import { calculateFeedScore, rankWorkFeedPosts } from '../../src/utils/feedAlgorithm';
import type { AppNotification, ProfessionalProfile, User, WorkFeedPost } from '../../src/types';

const FUTURE_POST_CAMPAIGN_MS = new Date('2027-06-15T12:00:00.000Z').getTime();

describe('Suspensão Temporária Global das Subscrições — J Smart Services', () => {
  it('1. Desativa globalmente a cobrança de subscrições por defeito (strict opt-in === true)', () => {
    expect(GLOBAL_SUBSCRIPTIONS_ACTIVE).toBe(false);
    expect(areSubscriptionsEnabled(undefined)).toBe(false);
    expect(areSubscriptionsEnabled(null)).toBe(false);
    expect(areSubscriptionsEnabled({})).toBe(false);
    expect(areSubscriptionsEnabled({ subscriptionsEnabled: false })).toBe(false);
    expect(areSubscriptionsEnabled({ subscriptionsEnabled: true })).toBe(true);
  });

  it('2. Remove bloqueios por subscrição expirada, ausência de plano ou trial consumido para profissionais e contas duplas', () => {
    const expiredPro: Partial<ProfessionalProfile> = {
      id: 'pro-exp-1',
      name: 'Carlos Eletricista',
      role: 'profissional',
      accountType: 'profissional',
      subscriptionPlan: 'free_trial',
      trialStartDate: '2026-01-01T00:00:00.000Z',
      trialEndsAt: '2026-01-15T00:00:00.000Z',
      trialDurationDays: 0,
      blocked: false
    };

    const expiredDual: Partial<ProfessionalProfile> = {
      id: 'duplo-exp-1',
      name: 'Ana Contabilista',
      role: 'profissional',
      accountType: 'duplo',
      subscriptionPlan: 'plan_30d',
      planStartedAt: '2026-01-01T00:00:00.000Z',
      planExpiresAt: '2026-01-31T00:00:00.000Z',
      blocked: false
    };

    const noPlanPro: Partial<ProfessionalProfile> = {
      id: 'pro-no-plan',
      name: 'Mateus Pedreiro',
      role: 'profissional',
      accountType: 'profissional',
      blocked: false
    };

    for (const account of [expiredPro, expiredDual, noPlanPro]) {
      const status = getProPlanStatus(account, false, FUTURE_POST_CAMPAIGN_MS);
      const action = validateProAction(account, FUTURE_POST_CAMPAIGN_MS, false);

      expect(status.entitlementState).toBe('free_platform_suspended');
      expect(status.isSubscriptionsSuspended).toBe(true);
      expect(status.isActive).toBe(true);
      expect(status.isExpired).toBe(false);
      expect(status.alertStage).toBe('normal');
      expect(action.allowed).toBe(true);
      expect(action.reason).toBeUndefined();
    }

    // Cliente e Conta Dupla em modo Cliente continuam 100% operacionais
    expect(validateClientAction(expiredDual).allowed).toBe(true);
  });

  it('3. Mantém rigorosamente ativos os bloqueios administrativos (blocked / isDeleted)', () => {
    const blockedPro: Partial<ProfessionalProfile> = {
      id: 'pro-blocked',
      role: 'profissional',
      accountType: 'profissional',
      blocked: true
    };
    const deletedPro: Partial<ProfessionalProfile> = {
      id: 'pro-deleted',
      role: 'profissional',
      accountType: 'profissional',
      isDeleted: true
    };

    const blockedStatus = getProPlanStatus(blockedPro, false, FUTURE_POST_CAMPAIGN_MS);
    const blockedAction = validateProAction(blockedPro, FUTURE_POST_CAMPAIGN_MS, false);
    const deletedAction = validateProAction(deletedPro, FUTURE_POST_CAMPAIGN_MS, false);

    expect(blockedStatus.isActive).toBe(false);
    expect(blockedStatus.isBlocked).toBe(true);
    expect(blockedAction.allowed).toBe(false);
    expect(blockedAction.reason).toBe('blocked');
    expect(deletedAction.allowed).toBe(false);
    expect(deletedAction.reason).toBe('deleted');
  });

  it('4. Oculta notificações de expiração e cobrança de subscrição quando suspensas, sem apagar notificações normais', () => {
    const proUser: User = {
      id: 'pro-notif-1',
      name: 'João Técnico',
      email: 'joao@gmail.com',
      phone: '+244923111222',
      role: 'profissional',
      accountType: 'profissional',
      province: 'Luanda',
      avatar: '',
      verified: true,
      createdAt: '2026-06-01T00:00:00.000Z'
    };

    const trialWarning: AppNotification = {
      id: 'n-trial',
      userId: 'pro-notif-1',
      targetRoleScope: 'profissional',
      title: '🔔 Lembrete do Período Gratuito',
      message: 'Faltam 3 dias para renovar o seu plano.',
      type: 'trial_aviso',
      read: false,
      createdAt: '2027-02-10T10:00:00.000Z'
    };

    const planExpired: AppNotification = {
      id: 'n-expired',
      userId: 'pro-notif-1',
      targetRoleScope: 'profissional',
      title: '⏰ A sua subscrição profissional expirou',
      message: 'Escolha um plano de subscrição para reativar.',
      type: 'plano_expira',
      read: false,
      createdAt: '2027-02-16T10:00:00.000Z'
    };

    const newRequestNotif: AppNotification = {
      id: 'n-req',
      userId: 'pro-notif-1',
      targetRoleScope: 'profissional',
      title: '🔔 Novo Pedido em Luanda',
      message: 'Reparação de ar condicionado disponível.',
      type: 'pedido_novo',
      read: false,
      createdAt: '2027-02-16T12:00:00.000Z'
    };

    // Suspensas: avisos de subscrição ocultados, pedidos normais visíveis
    expect(isNotificationForUser(trialWarning, proUser, { subscriptionsEnabled: false })).toBe(false);
    expect(isNotificationForUser(planExpired, proUser, { subscriptionsEnabled: false })).toBe(false);
    expect(isNotificationForUser(newRequestNotif, proUser, { subscriptionsEnabled: false })).toBe(true);

    // Quando reativadas pelo Admin: voltam a aparecer normalmente
    expect(isNotificationForUser(trialWarning, proUser, { subscriptionsEnabled: true })).toBe(true);
    expect(isNotificationForUser(planExpired, proUser, { subscriptionsEnabled: true })).toBe(true);
  });

  it('5. Feed de trabalhos não penaliza profissionais sem subscrição paga quando suspensas', () => {
    const proPaid: ProfessionalProfile = {
      id: 'pro-paid',
      name: 'Pro Pago',
      email: 'pago@gmail.com',
      phone: '+244923000001',
      role: 'profissional',
      accountType: 'profissional',
      province: 'Luanda',
      avatar: '',
      verified: true,
      categories: ['eletrica'],
      bio: 'Eletricista',
      experienceYears: 5,
      hourlyRateKz: 10000,
      rating: 4.8,
      reviewCount: 10,
      completedJobs: 15,
      documentsVerified: true,
      portfolioImages: [],
      status: 'disponivel',
      address: 'Talatona, Luanda',
      subscriptionPlan: 'plan_90d',
      planExpiresAt: '2029-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z'
    };

    const proFree: ProfessionalProfile = {
      ...proPaid,
      id: 'pro-free',
      name: 'Pro Sem Plano',
      email: 'free@gmail.com',
      phone: '+244923000002',
      subscriptionPlan: 'free_trial',
      planExpiresAt: undefined,
      trialEndsAt: '2026-01-15T00:00:00.000Z'
    };

    const nowIso = new Date().toISOString();
    const postPaid: WorkFeedPost = {
      id: 'post-paid',
      professionalId: proPaid.id,
      professionalName: proPaid.name,
      professionalAvatar: '',
      professionalVerified: true,
      professionalCategories: ['eletrica'],
      mediaUrl: 'https://example.com/1.jpg',
      mediaType: 'image',
      description: 'Instalação elétrica residencial completa em Luanda',
      categoryName: 'Elétrica',
      likesCount: 3,
      likedBy: ['c1', 'c2', 'c3'],
      createdAt: nowIso
    };
    const postFree: WorkFeedPost = {
      ...postPaid,
      id: 'post-free',
      professionalId: proFree.id,
      professionalName: proFree.name
    };

    const allPros = [proPaid, proFree];
    const scorePaidSuspended = calculateFeedScore({
      post: postPaid,
      currentUser: null,
      professionals: allPros,
      subscriptionsEnabled: false
    });
    const scoreFreeSuspended = calculateFeedScore({
      post: postFree,
      currentUser: null,
      professionals: allPros,
      subscriptionsEnabled: false
    });
    expect(scoreFreeSuspended).toBe(scorePaidSuspended);

    const ranked = rankWorkFeedPosts([postFree, postPaid], null, allPros, 'Todas', false);
    expect(ranked).toHaveLength(2);
  });

  it('6. Preserva integralmente os 3 planos oficiais e preços (1.500 / 3.000 / 8.000 Kz) e permite reativação futura', () => {
    expect(ORDERED_PAID_PLANS).toHaveLength(3);
    expect(PLAN_PRICES.plan_14d).toMatchObject({ days: 14, priceKz: 1500 });
    expect(PLAN_PRICES.plan_30d).toMatchObject({ days: 30, priceKz: 3000 });
    expect(PLAN_PRICES.plan_90d).toMatchObject({ days: 90, priceKz: 8000 });

    const expiredPro: Partial<ProfessionalProfile> = {
      id: 'pro-reactivate-check',
      role: 'profissional',
      accountType: 'profissional',
      subscriptionPlan: 'free_trial',
      trialStartDate: '2027-02-01T00:00:00.000Z',
      trialEndsAt: '2027-02-15T00:00:00.000Z',
      trialDurationDays: 14,
      blocked: false
    };

    // Suspensas -> permitido
    expect(validateProAction(expiredPro, FUTURE_POST_CAMPAIGN_MS, false).allowed).toBe(true);
    // Reativadas pelo Admin -> motor original volta a bloquear expirados
    const reactivated = validateProAction(expiredPro, FUTURE_POST_CAMPAIGN_MS, true);
    expect(reactivated.allowed).toBe(false);
    expect(reactivated.reason).toBe('expired');
  });

  it('7. Auditoria estrutural de firestore.rules: remove bloqueios de subscrição quando suspensas e mantém proteção de contas bloqueadas e controlo exclusivo Admin', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

    // Helper global existe e usa opt-in estrito == true em platform_settings/global_config
    expect(rules).toContain('function isSubscriptionsEnabled()');
    expect(rules).toContain('/databases/$(database)/documents/platform_settings/global_config');
    expect(rules).toContain("get(cfgPath).data.subscriptionsEnabled == true");

    // hasActiveProEntitlementForDoc verifica blocked/isDeleted ANTES de !isSubscriptionsEnabled()
    const fnMatch = rules.match(/function hasActiveProEntitlementForDoc\(uData\)\s*\{[\s\S]*?\n\s*\}/);
    expect(fnMatch).not.toBeNull();
    const fnBody = fnMatch![0];
    const blockedIdx = fnBody.indexOf("uData.blocked == true");
    const deletedIdx = fnBody.indexOf("uData.isDeleted == true");
    const suspendedIdx = fnBody.indexOf('!isSubscriptionsEnabled()');
    expect(blockedIdx).toBeGreaterThan(-1);
    expect(deletedIdx).toBeGreaterThan(-1);
    expect(suspendedIdx).toBeGreaterThan(blockedIdx);
    expect(suspendedIdx).toBeGreaterThan(deletedIdx);

    // Apenas Admin pode escrever em platform_settings (incluindo subscriptionsEnabled)
    const settingsBlock = rules.match(/match \/platform_settings\/\{settingId\}[\s\S]*?\}/);
    expect(settingsBlock).not.toBeNull();
    expect(settingsBlock![0]).toContain('allow create, update: if isValidId(settingId) && isAdmin()');
  });
});
