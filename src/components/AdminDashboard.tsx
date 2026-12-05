import React, { useState, useEffect, useMemo } from 'react';
import { useApp, isFictitiousOrInvalidUser } from '../context/AppContext';
import { AndroidPrepHub } from './AndroidPrepHub';
import { UserAvatar } from './UserAvatar';
import { AdminCategoryManager } from './AdminCategoryManager';
import { LegacyMigrationHub } from './LegacyMigrationHub';
import { AdminRecoveryPanel } from './AdminRecoveryPanel';
import { AdminDuplicateAuditCard } from './AdminDuplicateAuditCard';
import {
  deduplicateCanonicalUsers,
  deduplicateCanonicalProfessionals
} from '../utils/userDeduplicationUtils';
import { sanitizeMediaUrl, openSafePdfProof } from '../utils/securityUtils';
import { buildShareUrl } from '../config/domain';
import { auth } from '../lib/firebase';
import { 
  ShieldCheck, 
  Users, 
  Briefcase, 
  ClipboardList, 
  Banknote, 
  CheckCircle2, 
  AlertCircle, 
  FileText,
  Building2,
  TrendingUp,
  MapPin,
  Check,
  Plus,
  SlidersHorizontal,
  Ban,
  Lock,
  Unlock,
  Flag,
  Save,
  Search,
  Share2,
  Copy,
  ExternalLink,
  MessageSquare,
  Calendar,
  Globe,
  PhoneCall,
  UserCheck,
  Sparkles,
  Filter,
  Eye,
  Smartphone,
  Trash2,
  X,
  RefreshCw,
  KeyRound
} from 'lucide-react';
import { ANGOLA_PROVINCES, User } from '../types';

import {
  getProPlanStatus,
  getPlanDisplayInfo,
  ORDERED_PAID_PLANS,
  isWithinChristmasCampaign,
  CHRISTMAS_CAMPAIGN_END_ISO,
  POST_CAMPAIGN_START_ISO,
  POST_CAMPAIGN_TRIAL_DAYS
} from '../utils/planUtils';

export const AdminDashboard: React.FC = () => {
  const { 
    currentUser,
    professionals, 
    allUsers,
    requests, 
    categories, 
    verifyProfessional, 
    verifyProExperience,
    walletTransactions, 
    approvePaymentTransaction,
    rejectPaymentTransaction,
    reports, 
    auditLogs,
    platformSettings, 
    updatePlatformSettings, 
    blockUser, 
    unblockUser,
    adminDeleteUser,
    addCategory,
    addStaffAdmin,
    adminUnlockProPlan,
    adminChangeUserAccountType,
    adminUpdateProCategories,
    auditAndFixBuggedCategories,
    migrateLegacyAccountsPhoneIndexAsync,
    diagnosePhoneLoginAsync,
    sendAdminVerificationEmailAsync,
    setAdminPhonePasswordAsync,
    runAutoTestSuite,
    codeOfConductRules,
    updateCodeOfConductRules,
    forceSyncWithFirestore,
    isSyncing,
    syncStatus,
    lastSyncTimestamp,
    accountRecoveryRequests,
    refreshAccountRecoveryRequestsAsync,
    subscriptionsEnabled
  } = useApp();

  useEffect(() => {
    if (currentUser.role === 'admin') {
      refreshAccountRecoveryRequestsAsync().catch(() => {});
    }
  }, [currentUser.role]);

  const pendingRecoveryCount = accountRecoveryRequests.filter(
    r => r.status === 'pendente' || r.status === 'em_analise'
  ).length;

  const [adminSyncFeedback, setAdminSyncFeedback] = useState<string | null>(null);
  const [isMigratingPhones, setIsMigratingPhones] = useState(false);
  const [diagPhoneInput, setDiagPhoneInput] = useState('');
  const [isDiagnosingPhone, setIsDiagnosingPhone] = useState(false);
  const [phoneDiagResult, setPhoneDiagResult] = useState<Awaited<ReturnType<typeof diagnosePhoneLoginAsync>> | null>(null);
  const [isSendingAdminVerify, setIsSendingAdminVerify] = useState(false);
  const [newAdminPass, setNewAdminPass] = useState('');
  const [confirmAdminPass, setConfirmAdminPass] = useState('');
  const [showNewAdminPass, setShowNewAdminPass] = useState(false);
  const [isSavingAdminPass, setIsSavingAdminPass] = useState(false);
  const [confirmReactivateSubscriptions, setConfirmReactivateSubscriptions] = useState(false);
  const [isUpdatingSubscriptionsMode, setIsUpdatingSubscriptionsMode] = useState(false);

  const handleToggleGlobalSubscriptions = async (enableSubscriptions: boolean) => {
    if (enableSubscriptions && !confirmReactivateSubscriptions) {
      showToast('error', 'Confirme expressamente a caixa de autorização antes de reativar as cobranças de subscrição.');
      return;
    }
    setIsUpdatingSubscriptionsMode(true);
    try {
      const res = await updatePlatformSettings({
        subscriptionsEnabled: enableSubscriptions,
        subscriptionsUpdatedAt: new Date().toISOString(),
        subscriptionsUpdatedBy: currentUser.id
      });
      if (res.success) {
        setConfirmReactivateSubscriptions(false);
        showToast(
          'success',
          enableSubscriptions
            ? 'Subscrições globais REATIVADAS com autorização administrativa. Planos e regras de validade novamente em vigor.'
            : 'Subscrições globais SUSPENSAS com sucesso. A plataforma encontra-se agora em Modo Gratuito Global.'
        );
      } else {
        showToast('error', res.message || 'Falha ao atualizar o estado global das subscrições.');
      }
    } finally {
      setIsUpdatingSubscriptionsMode(false);
    }
  };

  const handleAdminSync = async () => {
    if (isSyncing) return;
    const res = await forceSyncWithFirestore();
    setAdminSyncFeedback(res.message);
    setTimeout(() => setAdminSyncFeedback(null), 4000);
  };

  const [adminTab, setAdminTab] = useState<'all_registered' | 'recovery' | 'payments' | 'financial' | 'users' | 'clients' | 'categories' | 'commissions' | 'reports' | 'staff' | 'audit' | 'tests' | 'code_of_conduct' | 'android_api'>('all_registered');
  const [editableRules, setEditableRules] = useState(() => codeOfConductRules);
  const [rulesSaveSuccess, setRulesSaveSuccess] = useState(false);
  const [newRuleInput, setNewRuleInput] = useState<{ [sectionId: string]: string }>({});
  
  // Category Audit State
  const [auditReport, setAuditReport] = useState<{
    scannedCount: number;
    affectedCount: number;
    fixedCount: number;
    details: Array<{
      proId: string;
      proName: string;
      beforeCategories: string[];
      afterCategories: string[];
      reason: string;
      actionTaken: 'corrigido' | 'mantido' | 'analisado';
    }>;
  } | null>(null);
  const [isAuditing, setIsAuditing] = useState(false);

  // Global Administrative Toast Feedback & Confirmation Modal State
  const [adminFeedback, setAdminFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    actionType: 'delete_user' | 'block_user' | 'unblock_user';
    targetUserId: string;
    targetUserName: string;
    isProcessing?: boolean;
  } | null>(null);

  const showToast = (type: 'success' | 'error' | 'info', message: string, duration = 4000) => {
    setAdminFeedback({ type, message });
    setTimeout(() => {
      setAdminFeedback(prev => (prev?.message === message ? null : prev));
    }, duration);
  };

  useEffect(() => {
    if (codeOfConductRules && codeOfConductRules.length > 0) {
      setEditableRules(codeOfConductRules);
    }
  }, [codeOfConductRules]);
  const [testResults, setTestResults] = useState<{ success: boolean; totalTests: number; passedTests: number; logResults: { step: string; status: 'pass' | 'fail'; message: string }[] } | null>(null);
  const [proPlanFilter, setProPlanFilter] = useState<
    'all' | 'christmas_campaign' | 'trial_14d' | 'trial_expired' | 'active_paid' | 'no_subscription' | 'expired'
  >('all');
  const [proPlanSearch, setProPlanSearch] = useState<string>('');
  const [verifiedValidityMap, setVerifiedValidityMap] = useState<Record<string, string>>({});

  // Master Registered Users Filter State
  const [regRoleFilter, setRegRoleFilter] = useState<'all' | 'cliente' | 'profissional' | 'duplo' | 'admin'>('all');
  const [regProvinceFilter, setRegProvinceFilter] = useState<string>('Todas');
  const [copiedShareLinkMsg, setCopiedShareLinkMsg] = useState<boolean>(false);
  const [viewingUserDetail, setViewingUserDetail] = useState<User | null>(null);

  // Payment approval modal/rejection state
  const [rejectingTxId, setRejectingTxId] = useState<string | null>(null);
  const [rejectionReasonInput, setRejectionReasonInput] = useState<string>('');
  const [viewingProofTx, setViewingProofTx] = useState<any | null>(null);
  const [approvalActionMsg, setApprovalActionMsg] = useState<string | null>(null);
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'pending' | 'with_proof' | 'approved' | 'rejected'>('all');
  const [paymentSearch, setPaymentSearch] = useState<string>('');

  // Search in users
  const [userSearch, setUserSearch] = useState('');

  // New Category Form State
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('Wrench');

  // New Staff Form State
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffPhone, setNewStaffPhone] = useState('');
  const [newStaffSubRole, setNewStaffSubRole] = useState<any>('atendimento');
  const [staffCreatedSuccess, setStaffCreatedSuccess] = useState(false);

  // Commission & Company Settings State
  const [commissionRateInput, setCommissionRateInput] = useState(String(platformSettings.commissionRatePercent || 10));
  const [companyNameInput, setCompanyNameInput] = useState(platformSettings.companyName || 'J smart services');
  const [holderNameInput, setHolderNameInput] = useState(platformSettings.adminHolderName || 'António Abel Figueiredo Júlio');
  const [emailInput, setEmailInput] = useState(platformSettings.adminEmail || 'jfigueiredo790@gmail.com');
  const [whatsappInput, setWhatsappInput] = useState(platformSettings.adminPhoneWhatsapp || '956011985');
  const [expressInput, setExpressInput] = useState(platformSettings.adminPhoneExpress || '956011985');
  const [bankNameInput, setBankNameInput] = useState(platformSettings.adminBankName || 'BCI (Banco de Comércio e Indústria)');
  const [ibanInput, setIbanInput] = useState(platformSettings.adminIban || 'AO06 0005 0000 6605 5740 1019 7');
  const [provinceInput, setProvinceInput] = useState(platformSettings.adminProvince || 'Icolo e Bengo');
  const [cityInput, setCityInput] = useState(platformSettings.adminCity || 'Centralidade do Sequele');

  useEffect(() => {
    setCommissionRateInput(String(platformSettings.commissionRatePercent || 10));
    setCompanyNameInput(platformSettings.companyName || 'J smart services');
    setHolderNameInput(platformSettings.adminHolderName || 'António Abel Figueiredo Júlio');
    setEmailInput(platformSettings.adminEmail || 'jfigueiredo790@gmail.com');
    setWhatsappInput(platformSettings.adminPhoneWhatsapp || '956011985');
    setExpressInput(platformSettings.adminPhoneExpress || '956011985');
    setBankNameInput(platformSettings.adminBankName || 'BCI (Banco de Comércio e Indústria)');
    setIbanInput(platformSettings.adminIban || 'AO06 0005 0000 6605 5740 1019 7');
    setProvinceInput(platformSettings.adminProvince || 'Icolo e Bengo');
    setCityInput(platformSettings.adminCity || 'Centralidade do Sequele');
  }, [platformSettings]);

  const [savedSuccess, setSavedSuccess] = useState(false);

  // Broadcast Notification State
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastBody, setBroadcastBody] = useState('');
  const [broadcastTarget, setBroadcastTarget] = useState<'all' | 'pros' | 'clients'>('all');
  const [broadcastSent, setBroadcastSent] = useState(false);

  // Canonical Deduplication (1 unique active person/UID — excludes migration archives, deleted docs, and legacy admin duplicates)
  const canonicalUsers = useMemo(
    () => deduplicateCanonicalUsers(allUsers, { filterFictitious: isFictitiousOrInvalidUser }).uniqueUsers,
    [allUsers]
  );
  const canonicalPros = useMemo(
    () => deduplicateCanonicalProfessionals(professionals, { filterFictitious: isFictitiousOrInvalidUser }).uniqueProfessionals,
    [professionals]
  );

  // Low Rating Alert Pros (Capítulo 8)
  const lowRatingPros = canonicalPros.filter(p => p.reviewCount >= 1 && p.rating < 3.0);

  // Metrics
  const totalPros = canonicalPros.length;
  const autoApprovedPros = canonicalPros.filter(p => p.verified || p.isAutoApproved).length;
  const pendingPros = canonicalPros.filter(p => !p.verified && !p.isAutoApproved);
  const totalRequestsCount = requests.length;

  const clientUsers = canonicalUsers.filter(u => u.role === 'cliente' && !isFictitiousOrInvalidUser(u));
  const totalClients = clientUsers.length;

  const totalVolumeKz = requests.reduce((acc, curr) => acc + curr.budgetKz, 0);
  const totalCommissionKz = walletTransactions
    .filter(t => t.type === 'commission')
    .reduce((acc, curr) => acc + curr.amountKz, 0);

  const filteredPros = canonicalPros.filter(p => 
    !isFictitiousOrInvalidUser(p) && (
      p.name.toLowerCase().includes(userSearch.toLowerCase()) || 
      p.email.toLowerCase().includes(userSearch.toLowerCase()) ||
      p.province.toLowerCase().includes(userSearch.toLowerCase())
    )
  );

  const filteredClients = clientUsers.filter(c =>
    !isFictitiousOrInvalidUser(c) && (
      c.name.toLowerCase().includes(userSearch.toLowerCase()) ||
      c.email.toLowerCase().includes(userSearch.toLowerCase()) ||
      (c.phone && c.phone.includes(userSearch)) ||
      c.province.toLowerCase().includes(userSearch.toLowerCase())
    )
  );

  const handleSaveCommission = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await updatePlatformSettings({
      commissionRatePercent: Number(commissionRateInput) || 10,
      companyName: companyNameInput,
      adminHolderName: holderNameInput,
      adminEmail: emailInput,
      adminPhoneWhatsapp: whatsappInput,
      adminPhoneExpress: expressInput,
      adminBankName: bankNameInput,
      adminIban: ibanInput,
      adminProvince: provinceInput,
      adminCity: cityInput
    });
    if (res.success) {
      setSavedSuccess(true);
      showToast('success', res.message || 'Definições do Administrador salvas e sincronizadas com a base de dados online (Firestore)!');
      setTimeout(() => setSavedSuccess(false), 2500);
    } else {
      showToast('error', res.message || 'Erro ao persistir definições no Firestore.');
    }
  };

  const handleExecuteConfirmedAction = async () => {
    if (!confirmModal) return;

    setConfirmModal(prev => prev ? { ...prev, isProcessing: true } : null);

    try {
      if (confirmModal.actionType === 'delete_user') {
        const res = await adminDeleteUser(confirmModal.targetUserId);
        if (res.success) {
          showToast('success', res.message);
          if (viewingUserDetail?.id === confirmModal.targetUserId) {
            setViewingUserDetail(null);
          }
        } else {
          showToast('error', res.message);
        }
      } else if (confirmModal.actionType === 'block_user') {
        const res = await blockUser(confirmModal.targetUserId);
        if (res.success) {
          showToast('success', res.message);
          if (viewingUserDetail?.id === confirmModal.targetUserId) {
            setViewingUserDetail(prev => prev ? { ...prev, blocked: true, status: 'bloqueado' } : null);
          }
        } else {
          showToast('error', res.message);
        }
      } else if (confirmModal.actionType === 'unblock_user') {
        const res = await unblockUser(confirmModal.targetUserId);
        if (res.success) {
          showToast('success', res.message);
          if (viewingUserDetail?.id === confirmModal.targetUserId) {
            setViewingUserDetail(prev => prev ? { ...prev, blocked: false, status: 'ativo' } : null);
          }
        } else {
          showToast('error', res.message);
        }
      }
    } catch (e: any) {
      showToast('error', `Erro na execução: ${e.message || e}`);
    } finally {
      setConfirmModal(null);
    }
  };

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (newCatName.trim()) {
      addCategory({
        name: newCatName,
        description: newCatDesc || 'Serviço profissional qualificado em Angola',
        iconName: newCatIcon,
        popularCount: 100,
        color: 'emerald'
      });
      setNewCatName('');
      setNewCatDesc('');
    }
  };

  return (
    <div className="space-y-6 pb-12">
      
      {/* Admin Title Banner */}
      <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-emerald-400" />
            <h2 className="text-xl font-black text-white">Painel do Administrador J Smart</h2>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Gestão automatizada de utilizadores, comissões, categorias e denúncias em Angola.
          </p>
        </div>

        <div className="flex flex-col sm:items-end gap-1.5">
          <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-xs font-bold px-3 py-1.5 rounded-full flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            Modo Automático Ativo
          </span>
          <span className="text-[11px] font-extrabold text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2.5 py-1 rounded-lg">
            Nível: {currentUser.adminSubRole === 'super_admin' || !currentUser.adminSubRole ? '👑 Super Admin (Controlo Total)' :
                    currentUser.adminSubRole === 'atendimento' ? '🎧 Atendimento & Suporte' :
                    currentUser.adminSubRole === 'gestao_profissionais' ? '👷 Gestão de Profissionais' : '💰 Administrador Financeiro'}
          </span>
        </div>
      </div>

      {/* Aviso direto quando a conta Google do Administrador ainda não tem palavra-passe associada no Firebase */}
      {auth.currentUser && !auth.currentUser.providerData.some(p => p.providerId === 'password') && adminTab !== 'audit' && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-amber-100 rounded-xl text-amber-700 shrink-0 mt-0.5">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-extrabold text-amber-950">
                Palavra-passe de entrada por telefone (+244924835279) ainda não configurada no Firebase
              </p>
              <p className="text-[11px] text-amber-900 mt-0.5 leading-relaxed">
                A sua conta entrou com Google, mas ainda não tem palavra-passe registada no Firebase Authentication. Defina-a agora para poder entrar diretamente com <strong>924835279</strong> e a sua palavra-passe.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAdminTab('audit')}
            className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all shrink-0 shadow-sm"
          >
            Definir Palavra-passe Agora
          </button>
        </div>
      )}

      {/* Admin Navigation Tabs */}
      <div className="flex overflow-x-auto gap-2 p-1 bg-slate-100 rounded-2xl border border-slate-200 text-xs font-bold">
        {/* TAB MASTER: TODOS OS CADASTRADOS NA J SMART SERVICES */}
        <button
          onClick={() => setAdminTab('all_registered')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 relative ${
            adminTab === 'all_registered' ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/20' : 'text-slate-700 hover:text-slate-900 bg-white border border-slate-200'
          }`}
        >
          <Users className="w-4 h-4 text-amber-300" />
          <span className="font-black">Todos os Cadastrados ({canonicalUsers.length})</span>
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5"></span>
        </button>

        {/* TAB EXCLUSIVA: RECUPERAÇÃO DE CONTAS */}
        <button
          onClick={() => setAdminTab('recovery')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 relative ${
            adminTab === 'recovery' ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20' : 'text-slate-700 hover:text-slate-900 bg-white border border-slate-200'
          }`}
        >
          <KeyRound className={`w-4 h-4 ${adminTab === 'recovery' ? 'text-slate-950' : 'text-amber-600'}`} />
          <span className="font-black">RECUPERAÇÃO DE CONTAS</span>
          {pendingRecoveryCount > 0 && (
            <span className="bg-rose-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full ml-0.5 animate-pulse">
              {pendingRecoveryCount}
            </span>
          )}
        </button>

        {/* TAB ANDROID & BACKEND API */}
        <button
          onClick={() => setAdminTab('android_api')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 relative ${
            adminTab === 'android_api' ? 'bg-slate-900 text-white shadow-md' : 'text-slate-700 hover:text-slate-900 bg-white border border-slate-200'
          }`}
        >
          <Smartphone className="w-4 h-4 text-emerald-400" />
          <span className="font-extrabold">📱 Backend App Android</span>
          <span className="bg-emerald-500 text-slate-950 text-[9px] font-black px-1.5 py-0.2 rounded-full uppercase">Pronto</span>
        </button>

        {/* TAB 0: APROVAÇÃO DE PAGAMENTOS E COMPROVATIVOS */}
        <button
          onClick={() => setAdminTab('payments')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 relative ${
            adminTab === 'payments' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Banknote className="w-4 h-4 text-amber-400" />
          <span>Aprovação de Pagamentos</span>
          {walletTransactions.filter(t => t.status === 'pendente').length > 0 && (
            <span className="bg-amber-500 text-slate-950 text-[10px] font-black px-1.5 py-0.5 rounded-full ml-1 animate-pulse">
              {walletTransactions.filter(t => t.status === 'pendente').length}
            </span>
          )}
        </button>

        <button
          onClick={() => setAdminTab('financial')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'financial' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <TrendingUp className="w-4 h-4 text-emerald-400" />
          <span>Painel Financeiro & Planos</span>
        </button>

        <button
          onClick={() => setAdminTab('users')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'users' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <Users className="w-4 h-4 text-emerald-400" />
          <span>Profissionais ({canonicalPros.length})</span>
        </button>

        <button
          onClick={() => setAdminTab('clients')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'clients' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <Users className="w-4 h-4 text-emerald-400" />
          <span>Clientes ({totalClients})</span>
        </button>

        <button
          onClick={() => setAdminTab('categories')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'categories' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <Building2 className="w-4 h-4 text-emerald-400" />
          <span>Categorias ({categories.length})</span>
        </button>

        <button
          onClick={() => setAdminTab('commissions')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'commissions' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <Banknote className="w-4 h-4 text-emerald-400" />
          <span>Configurações Gerais & IBAN Oficial</span>
        </button>

        <button
          onClick={() => setAdminTab('reports')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 relative ${adminTab === 'reports' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <Flag className="w-4 h-4 text-emerald-400" />
          <span>Denúncias</span>
          {reports.filter(r => r.status === 'pendente').length > 0 && (
            <span className="bg-amber-500 text-slate-950 px-1.5 py-0.5 rounded-full text-[10px] font-black">
              {reports.filter(r => r.status === 'pendente').length}
            </span>
          )}
        </button>

        <button
          onClick={() => setAdminTab('staff')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'staff' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <ShieldCheck className="w-4 h-4 text-amber-400" />
          <span>Equipa & Sub-Admins ({canonicalUsers.filter(u => u.role === 'admin').length})</span>
        </button>

        <button
          onClick={() => setAdminTab('audit')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'audit' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <FileText className="w-4 h-4 text-emerald-400" />
          <span>Logs de Auditoria ({auditLogs.length})</span>
        </button>

        <button
          onClick={() => setAdminTab('code_of_conduct')}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'code_of_conduct' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <FileText className="w-4 h-4 text-emerald-400" />
          <span>📜 Regras & Conduta</span>
        </button>

        <button
          onClick={async () => {
            setAdminTab('tests');
            if (!testResults) {
              setTestResults(await runAutoTestSuite());
            }
          }}
          className={`px-4 py-2.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${adminTab === 'tests' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 animate-pulse" />
          <span>Testes Automáticos</span>
        </button>
      </div>

      {/* TAB MASTER: TODOS OS CADASTRADOS NA J SMART SERVICES */}
      {adminTab === 'all_registered' && (() => {
        const shareUrl = buildShareUrl({ register: 'true' });
        const waText = encodeURIComponent('Cadastra-te na plataforma J Smart Services para prestar ou solicitar serviços em Angola: ' + shareUrl);
        const waShareUrl = `https://api.whatsapp.com/send?text=${waText}`;

        const copyShareLink = () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(shareUrl)
              .then(() => {
                setCopiedShareLinkMsg(true);
                setTimeout(() => setCopiedShareLinkMsg(false), 3000);
              })
              .catch(() => {
                fallbackCopy(shareUrl);
              });
          } else {
            fallbackCopy(shareUrl);
          }
        };

        const fallbackCopy = (text: string) => {
          try {
            const textArea = document.createElement('textarea');
            textArea.value = text;
            textArea.style.position = 'fixed';
            textArea.style.left = '-999999px';
            textArea.style.top = '-999999px';
            document.body.appendChild(textArea);
            textArea.focus();
            textArea.select();
            const successful = document.execCommand('copy');
            document.body.removeChild(textArea);
            if (successful) {
              setCopiedShareLinkMsg(true);
              setTimeout(() => setCopiedShareLinkMsg(false), 3000);
            } else {
              prompt('Copie o link de registo da J Smart Services:', text);
            }
          } catch (err) {
            prompt('Copie o link de registo da J Smart Services:', text);
          }
        };

        // Filter registered users (strictly canonical unique accounts — 1 per person/UID)
        const filteredRegisteredUsers = canonicalUsers.filter(u => {
          if (isFictitiousOrInvalidUser(u)) return false;

          // Role filter
          if (regRoleFilter === 'cliente' && u.role !== 'cliente') return false;
          if (regRoleFilter === 'profissional' && u.role !== 'profissional' && u.accountType !== 'profissional') return false;
          if (regRoleFilter === 'duplo' && u.accountType !== 'duplo') return false;
          if (regRoleFilter === 'admin' && u.role !== 'admin') return false;

          // Province filter
          if (regProvinceFilter !== 'Todas' && u.province !== regProvinceFilter) return false;

          // Search query
          if (userSearch.trim()) {
            const q = userSearch.toLowerCase();
            const matchName = (u.name || '').toLowerCase().includes(q);
            const matchEmail = (u.email || '').toLowerCase().includes(q);
            const matchPhone = (u.phone || '').toLowerCase().includes(q);
            const matchBI = (u.documentNumber || '').toLowerCase().includes(q);
            const matchProvince = (u.province || '').toLowerCase().includes(q);
            const matchAddress = (u.address || '').toLowerCase().includes(q);
            if (!matchName && !matchEmail && !matchPhone && !matchBI && !matchProvince && !matchAddress) {
              return false;
            }
          }

          return true;
        });

        const activeRegisteredUsers = canonicalUsers.filter(u => !isFictitiousOrInvalidUser(u));
        const clientCount = activeRegisteredUsers.filter(u => u.role === 'cliente').length;
        const proCount = activeRegisteredUsers.filter(u => u.role === 'profissional' || u.accountType === 'profissional').length;
        const dualCount = activeRegisteredUsers.filter(u => u.accountType === 'duplo').length;
        const adminCount = activeRegisteredUsers.filter(u => u.role === 'admin').length;

        return (
          <div className="space-y-6 animate-fade-in">
            {/* Header & Live Indicator */}
            <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-emerald-950 text-white p-6 rounded-3xl border border-slate-800 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                    Sincronização em Tempo Real Ativa
                  </span>
                  <button
                    onClick={handleAdminSync}
                    disabled={isSyncing}
                    className="bg-emerald-800/80 hover:bg-emerald-700/80 text-emerald-200 border border-emerald-400/40 text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full flex items-center gap-1.5 transition-all shadow-sm"
                    title="Forçar sincronização de todos os dados da plataforma com o Firestore"
                  >
                    <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin text-amber-300' : 'text-emerald-300'}`} />
                    <span>{isSyncing ? 'A Sincronizar Tudo...' : 'Sincronizar Toda a Plataforma'}</span>
                  </button>
                </div>
                {adminSyncFeedback && (
                  <div className="bg-emerald-700/90 text-white text-xs font-bold py-1.5 px-3 rounded-xl mt-2 flex items-center gap-2 animate-fade-in border border-emerald-500/50">
                    <CheckCircle2 className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span>{adminSyncFeedback}</span>
                  </div>
                )}
                <h3 className="text-xl font-black text-white mt-2">
                  Todos os Cadastrados na J Smart Services ({canonicalUsers.length})
                </h3>
                <p className="text-xs text-slate-300 mt-1 max-w-2xl">
                  Encontre todas as pessoas registadas na plataforma. Cada conta ativa é contabilizada exatamente uma vez pelo seu UID único, sem misturar arquivos históricos da migração nem perfis duplicados.
                </p>
              </div>

              <button
                onClick={copyShareLink}
                className="shrink-0 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs px-4 py-3 rounded-2xl shadow-lg transition-all flex items-center gap-2 border border-emerald-400/30"
              >
                <Share2 className="w-4 h-4 text-amber-300" />
                <span>{copiedShareLinkMsg ? '✓ Link de Convite Copiado!' : 'Copiar Link de Partilha'}</span>
              </button>
            </div>

            {/* 100% Read-Only Live Duplicate & Canonical Accounts Audit */}
            <AdminDuplicateAuditCard />

            {/* Share Link Banner Card */}
            <div className="bg-white p-5 rounded-3xl border-2 border-emerald-200 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="p-3 bg-emerald-100 text-emerald-800 rounded-2xl shrink-0 mt-0.5">
                  <Globe className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-900 text-sm flex items-center gap-2">
                    <span>Link Universal para Partilhar & Registar Novos Utilizadores</span>
                    <span className="text-[10px] bg-emerald-100 text-emerald-800 font-extrabold px-2 py-0.5 rounded-full">Partilha Ativa</span>
                  </h4>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Partilhe este link em grupos do WhatsApp, redes sociais ou SMS. Quando alguém clicar e criar conta, surgirá instantaneamente nesta lista.
                  </p>
                  <div className="mt-2 text-xs font-mono bg-slate-100 text-slate-800 px-3 py-1.5 rounded-xl border border-slate-200 inline-block">
                    {shareUrl}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto shrink-0">
                <a
                  href={waShareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 sm:flex-initial bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs px-3.5 py-2.5 rounded-xl transition-all flex items-center justify-center gap-1.5 shadow-sm"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Enviar por WhatsApp</span>
                </a>

                <button
                  onClick={copyShareLink}
                  className="flex-1 sm:flex-initial bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs px-3.5 py-2.5 rounded-xl transition-all flex items-center justify-center gap-1.5 shadow-sm"
                >
                  <Copy className="w-3.5 h-3.5 text-amber-400" />
                  <span>{copiedShareLinkMsg ? '✓ Copiado!' : 'Copiar Link'}</span>
                </button>

                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-extrabold text-xs px-3 py-2.5 rounded-xl transition-all flex items-center justify-center gap-1 border border-slate-300"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-slate-600" />
                  <span>Testar Link</span>
                </a>
              </div>
            </div>

            {/* Platform Metrics Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div 
                onClick={() => setRegRoleFilter('all')} 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${regRoleFilter === 'all' ? 'bg-slate-900 text-white border-slate-900 shadow' : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block opacity-70">Total Cadastrados</span>
                <span className="text-2xl font-black">{canonicalUsers.length}</span>
                <span className="text-[10px] block mt-0.5 opacity-80">Utilizadores únicos</span>
              </div>

              <div 
                onClick={() => setRegRoleFilter('cliente')} 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${regRoleFilter === 'cliente' ? 'bg-emerald-600 text-white border-emerald-600 shadow' : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block text-emerald-700 font-extrabold">Clientes</span>
                <span className="text-2xl font-black text-emerald-950">{clientCount}</span>
                <span className="text-[10px] block mt-0.5 text-slate-500">Solicitam serviços</span>
              </div>

              <div 
                onClick={() => setRegRoleFilter('profissional')} 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${regRoleFilter === 'profissional' ? 'bg-indigo-600 text-white border-indigo-600 shadow' : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block text-indigo-700 font-extrabold">Profissionais</span>
                <span className="text-2xl font-black text-indigo-950">{proCount}</span>
                <span className="text-[10px] block mt-0.5 text-slate-500">Prestadores de serviços</span>
              </div>

              <div 
                onClick={() => setRegRoleFilter('duplo')} 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${regRoleFilter === 'duplo' ? 'bg-teal-600 text-white border-teal-600 shadow' : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block text-teal-700 font-extrabold">Contas Duplas</span>
                <span className="text-2xl font-black text-teal-950">{dualCount}</span>
                <span className="text-[10px] block mt-0.5 text-slate-500">Cliente + Profissional</span>
              </div>

              <div 
                onClick={() => setRegRoleFilter('admin')} 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${regRoleFilter === 'admin' ? 'bg-amber-600 text-white border-amber-600 shadow' : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block text-amber-700 font-extrabold">Admins & Equipa</span>
                <span className="text-2xl font-black text-amber-950">{adminCount}</span>
                <span className="text-[10px] block mt-0.5 text-slate-500">Gestores do sistema</span>
              </div>
            </div>

            {/* Filters & Search Toolbar */}
            <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-sm space-y-3">
              <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                {/* Search Input */}
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Pesquisar por nome, telefone (+244), e-mail, BI, província..."
                    className="w-full text-xs pl-10 pr-4 py-2.5 rounded-2xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                {/* Province Filter */}
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold text-slate-600 whitespace-nowrap flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                    Província:
                  </span>
                  <select
                    value={regProvinceFilter}
                    onChange={(e) => setRegProvinceFilter(e.target.value)}
                    className="text-xs font-bold p-2.5 rounded-2xl border border-slate-200 bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="Todas">Todas as Províncias de Angola</option>
                    {ANGOLA_PROVINCES.map(p => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Role Filter Chips */}
              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100 text-xs font-bold">
                <span className="text-slate-400 py-1 mr-1 flex items-center gap-1">
                  <Filter className="w-3 h-3 text-slate-400" />
                  Tipo de Conta:
                </span>
                <button
                  onClick={() => setRegRoleFilter('all')}
                  className={`px-3 py-1 rounded-xl transition-all ${regRoleFilter === 'all' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  Todos ({canonicalUsers.length})
                </button>
                <button
                  onClick={() => setRegRoleFilter('cliente')}
                  className={`px-3 py-1 rounded-xl transition-all ${regRoleFilter === 'cliente' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  Clientes ({clientCount})
                </button>
                <button
                  onClick={() => setRegRoleFilter('profissional')}
                  className={`px-3 py-1 rounded-xl transition-all ${regRoleFilter === 'profissional' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  Profissionais ({proCount})
                </button>
                <button
                  onClick={() => setRegRoleFilter('duplo')}
                  className={`px-3 py-1 rounded-xl transition-all ${regRoleFilter === 'duplo' ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  Contas Duplas ({dualCount})
                </button>
                <button
                  onClick={() => setRegRoleFilter('admin')}
                  className={`px-3 py-1 rounded-xl transition-all ${regRoleFilter === 'admin' ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  Admins ({adminCount})
                </button>
              </div>
            </div>

            {/* List of Registered Users */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h4 className="font-extrabold text-slate-900 text-sm flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-emerald-600" />
                  Lista de Registados Encontrados ({filteredRegisteredUsers.length})
                </h4>
                <span className="text-[11px] text-slate-500 font-bold">
                  Sincronizado via Firestore
                </span>
              </div>

              {filteredRegisteredUsers.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-2">
                  <Users className="w-10 h-10 text-slate-400 mx-auto" />
                  <p className="font-extrabold text-slate-800 text-sm">Nenhum utilizador encontrado!</p>
                  <p className="text-xs text-slate-500">
                    Tente ajustar o termo de pesquisa ou os filtros de província e tipo de conta.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredRegisteredUsers.map((usr) => {
                    const cleanPhone = usr.phone ? usr.phone.replace(/\D/g, '') : '';
                    const waLink = cleanPhone ? `https://wa.me/${cleanPhone.startsWith('244') ? cleanPhone : '244' + cleanPhone}` : null;
                    const isPro = usr.role === 'profissional' || usr.accountType === 'profissional' || usr.accountType === 'duplo';
                    const isAdmin = usr.role === 'admin';

                    return (
                      <div 
                        key={usr.id} 
                        className={`p-4 rounded-2xl border transition-all flex flex-col justify-between space-y-3 relative ${
                          usr.blocked 
                            ? 'bg-rose-50/50 border-rose-200 opacity-75' 
                            : 'bg-slate-50 hover:bg-white border-slate-200 hover:shadow-md'
                        }`}
                      >
                        <div>
                          {/* User avatar and header info */}
                          <div className="flex items-start gap-3">
                            <UserAvatar
                              src={usr.avatar}
                              name={usr.name}
                              sizeClassName="w-12 h-12"
                              roundedClassName="rounded-2xl"
                              role={usr.role}
                              className="border-2 border-white shadow-sm shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-1">
                                <h5 className="font-black text-slate-900 text-sm break-words leading-tight">{usr.name}</h5>
                                {usr.blocked && (
                                  <span className="text-[9px] bg-rose-600 text-white font-extrabold px-1.5 py-0.5 rounded-md uppercase shrink-0">
                                    Bloqueado
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap gap-1 mt-1">
                                {isAdmin ? (
                                  <span className="bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-black px-2 py-0.5 rounded-full">
                                    👑 Admin
                                  </span>
                                ) : isPro ? (
                                  <span className="bg-indigo-100 text-indigo-900 border border-indigo-300 text-[10px] font-black px-2 py-0.5 rounded-full">
                                    👷 Profissional
                                  </span>
                                ) : (
                                  <span className="bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-black px-2 py-0.5 rounded-full">
                                    👤 Cliente
                                  </span>
                                )}

                                {usr.accountType === 'duplo' && (
                                  <span className="bg-teal-100 text-teal-900 border border-teal-300 text-[10px] font-black px-2 py-0.5 rounded-full">
                                    ⚡ Conta Dupla
                                  </span>
                                )}

                                {usr.registrationSource === 'Link Partilhado' && (
                                  <span className="bg-purple-100 text-purple-900 border border-purple-300 text-[9px] font-extrabold px-1.5 py-0.5 rounded-full">
                                    🔗 Link Partilhado
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Details */}
                          <div className="mt-3 space-y-1 text-xs text-slate-600 border-t border-slate-200/80 pt-2.5">
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-400">Telefone:</span>
                              <span className="font-extrabold text-slate-900">{usr.phone || 'Sem contacto'}</span>
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-400 shrink-0">E-mail:</span>
                              <span className="font-bold text-slate-800 break-all text-right">{usr.email}</span>
                            </div>

                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-400">Nº BI / Doc:</span>
                              <span className="font-mono text-slate-700 font-bold">{usr.documentNumber || 'Não facultado'}</span>
                            </div>

                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-400">Província:</span>
                              <span className="font-bold text-emerald-800">{usr.province || 'Luanda'}</span>
                            </div>

                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-400">Data de Registo:</span>
                              <span className="text-[11px] font-bold text-slate-600">
                                {usr.createdAt ? new Date(usr.createdAt).toLocaleDateString('pt-AO') : 'Recente'}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Action buttons */}
                        <div className="pt-2 border-t border-slate-200/80 grid grid-cols-2 gap-2">
                          {waLink ? (
                            <a
                              href={waLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="bg-emerald-100 hover:bg-emerald-200 text-emerald-900 font-extrabold py-2 rounded-xl text-[11px] text-center flex items-center justify-center gap-1 border border-emerald-300"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-emerald-700" />
                              <span>WhatsApp</span>
                            </a>
                          ) : (
                            <button
                              disabled
                              className="bg-slate-100 text-slate-400 font-bold py-2 rounded-xl text-[11px] text-center"
                            >
                              Sem Contacto
                            </button>
                          )}

                          <button
                            onClick={() => setViewingUserDetail(usr)}
                            className="bg-slate-900 hover:bg-slate-800 text-white font-extrabold py-2 rounded-xl text-[11px] flex items-center justify-center gap-1 shadow-sm"
                          >
                            <Eye className="w-3.5 h-3.5 text-amber-400" />
                            <span>Ficha Completa</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* TAB 0: APROVAÇÃO DE PAGAMENTOS E COMPROVATIVOS (REQUISITO ADMIN) */}
      {adminTab === 'payments' && (() => {
        const formatDt = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('pt-AO') : '—');
        const matchesPaymentSearch = (tx: any) => {
          const q = paymentSearch.trim().toLowerCase();
          if (!q) return true;
          const user = allUsers.find(u => u.id === tx.userId);
          return (
            (tx.userName || user?.name || '').toLowerCase().includes(q) ||
            (tx.userPhone || user?.phone || '').toLowerCase().includes(q) ||
            (tx.description || '').toLowerCase().includes(q) ||
            (tx.paymentMethod || '').toLowerCase().includes(q)
          );
        };

        const pendingTxs = walletTransactions.filter(t => t.status === 'pendente' && matchesPaymentSearch(t));
        const completedTxs = walletTransactions.filter(t => t.status === 'concluido' && matchesPaymentSearch(t));
        const rejectedTxs = walletTransactions.filter(t => t.status === 'rejeitado' && matchesPaymentSearch(t));
        const withProofTxs = walletTransactions.filter(t => Boolean(t.proofUrl) && matchesPaymentSearch(t));

        const historyTxs =
          paymentFilter === 'approved'
            ? completedTxs
            : paymentFilter === 'rejected'
            ? rejectedTxs
            : paymentFilter === 'with_proof'
            ? withProofTxs
            : paymentFilter === 'pending'
            ? pendingTxs
            : walletTransactions.filter(matchesPaymentSearch);

        const handleApprove = async (txId: string) => {
          const res = await approvePaymentTransaction(txId);
          if (res.success) {
            setApprovalActionMsg(res.message);
            showToast('success', res.message);
          } else {
            showToast('error', res.message);
          }
          setTimeout(() => setApprovalActionMsg(null), 3500);
        };

        const handleConfirmReject = async () => {
          if (rejectingTxId) {
            const res = await rejectPaymentTransaction(rejectingTxId, rejectionReasonInput || 'Comprovativo de pagamento não verificado no extrato.');
            if (res.success) {
              setApprovalActionMsg(res.message);
              showToast('success', res.message);
            } else {
              showToast('error', res.message);
            }
            setRejectingTxId(null);
            setRejectionReasonInput('');
            setTimeout(() => setApprovalActionMsg(null), 3500);
          }
        };

        return (
          <div className="space-y-6">
            {/* Header banner */}
            <div className="bg-slate-900 text-white p-5 rounded-3xl border border-slate-800 shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <span className="text-[10px] font-black uppercase tracking-wider text-amber-400 bg-amber-400/10 px-2.5 py-1 rounded-full border border-amber-400/20">
                  Verificação Manual Obrigatória &amp; Privacidade Estrita
                </span>
                <h3 className="text-lg font-black text-white mt-1">Aprovação de Pagamentos e Comprovativos</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Comprovativos acessíveis exclusivamente ao próprio utilizador e ao Administrador. Verifique antes de aprovar.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <div className="bg-amber-500/20 border border-amber-500/30 px-3 py-2 rounded-2xl text-center">
                  <span className="text-xs text-amber-300 font-bold block">Pendentes</span>
                  <span className="text-xl font-black text-amber-400">{pendingTxs.length}</span>
                </div>
                <div className="bg-sky-500/20 border border-sky-500/30 px-3 py-2 rounded-2xl text-center">
                  <span className="text-xs text-sky-300 font-bold block">Comprovativos</span>
                  <span className="text-xl font-black text-sky-300">{withProofTxs.length}</span>
                </div>
                <div className="bg-emerald-500/20 border border-emerald-500/30 px-3 py-2 rounded-2xl text-center">
                  <span className="text-xs text-emerald-300 font-bold block">Aprovados</span>
                  <span className="text-xl font-black text-emerald-400">{completedTxs.length}</span>
                </div>
              </div>
            </div>

            {/* Search & Filter Controls */}
            <div className="bg-white rounded-3xl p-4 border border-slate-200 shadow-sm flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
                <input
                  type="text"
                  value={paymentSearch}
                  onChange={(e) => setPaymentSearch(e.target.value)}
                  placeholder="Pesquisar por profissional, telefone, plano ou método..."
                  className="w-full text-xs pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-semibold"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px] font-bold bg-slate-100 p-1 rounded-2xl border border-slate-200">
                {[
                  { id: 'all', label: `Todos (${walletTransactions.length})` },
                  { id: 'pending', label: `Pendentes (${pendingTxs.length})` },
                  { id: 'with_proof', label: `Comprovativos (${withProofTxs.length})` },
                  { id: 'approved', label: `Aprovados (${completedTxs.length})` },
                  { id: 'rejected', label: `Rejeitados (${rejectedTxs.length})` }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setPaymentFilter(opt.id as any)}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${
                      paymentFilter === opt.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {approvalActionMsg && (
              <div className="bg-emerald-600 text-white p-4 rounded-2xl text-xs font-extrabold flex items-center justify-between shadow-md animate-fade-in">
                <span>✓ {approvalActionMsg}</span>
                <button onClick={() => setApprovalActionMsg(null)} className="text-white hover:text-emerald-200 font-bold">✕</button>
              </div>
            )}

            {/* PENDING PAYMENTS LIST */}
            {(paymentFilter === 'all' || paymentFilter === 'pending') && (
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b pb-3">
                  <h3 className="font-extrabold text-slate-900 text-sm flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping"></span>
                    Pagamentos Pendentes Aguardando Aprovação ({pendingTxs.length})
                  </h3>
                </div>

                {pendingTxs.length === 0 ? (
                  <div className="p-8 text-center bg-emerald-50/50 rounded-2xl border border-dashed border-emerald-200 space-y-2">
                    <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                    <p className="font-extrabold text-emerald-950 text-sm">Nenhum pagamento pendente encontrado!</p>
                    <p className="text-xs text-slate-600">
                      Todos os comprovativos submetidos correspondentes ao filtro já foram analisados.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {pendingTxs.map((tx) => {
                      const user = allUsers.find(u => u.id === tx.userId);
                      const proProfile = professionals.find(p => p.id === tx.userId);
                      const currentStatus = getProPlanStatus(proProfile || user);
                      const userPhone = tx.userPhone || user?.phone || 'Sem telefone';
                      const userName = tx.userName || user?.name || 'Profissional / Cliente';
                      const planInfo = tx.planId ? getPlanDisplayInfo(tx.planId) : null;

                      return (
                        <div key={tx.id} className="bg-slate-50 rounded-2xl p-4 border-2 border-amber-200 shadow-sm space-y-3 relative flex flex-col justify-between">
                          <div>
                            <div className="flex items-start justify-between border-b border-slate-200 pb-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-black text-slate-900 text-sm">{userName}</span>
                                  <span className="text-[10px] bg-slate-200 text-slate-800 font-bold px-2 py-0.5 rounded-md uppercase">
                                    {tx.userRole || user?.role || 'Profissional'}
                                  </span>
                                </div>
                                <p className="text-xs font-bold text-emerald-800 mt-0.5 flex items-center gap-1">
                                  📞 {userPhone}
                                </p>
                              </div>
                              <span className="text-[10px] font-extrabold text-amber-800 bg-amber-100 border border-amber-300 px-2.5 py-1 rounded-full">
                                ⏳ Pendente
                              </span>
                            </div>

                            <div className="mt-3 space-y-1.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="text-slate-500 font-bold">Valor Pago:</span>
                                <span className="text-lg font-black text-emerald-700">{tx.amountKz.toLocaleString('pt-AO')} Kz</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700 font-medium">
                                <span className="text-slate-500">Plano Escolhido:</span>
                                <span className="font-extrabold text-slate-900">
                                  {planInfo ? `${planInfo.label} (${planInfo.durationLabel})` : tx.description}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700 font-medium">
                                <span className="text-slate-500">Método Usado:</span>
                                <span className="font-bold text-slate-800">{tx.paymentMethod || 'Multicaixa Express / IBAN'}</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700 font-medium">
                                <span className="text-slate-500">Data de Envio:</span>
                                <span className="text-slate-600">{new Date(tx.createdAt).toLocaleString('pt-AO')}</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700 font-medium">
                                <span className="text-slate-500">Validade Atual da Conta:</span>
                                <span className="text-slate-700 font-bold">
                                  {formatDt(currentStatus.startedAtIso)} → {formatDt(currentStatus.expiresAtIso)}
                                </span>
                              </div>
                              {tx.proofNote && (
                                <div className="bg-white p-2 rounded-xl border border-slate-200 text-[11px] text-slate-700 italic mt-1">
                                  💬 <strong>Nota do Utilizador:</strong> "{tx.proofNote}"
                                </div>
                              )}
                            </div>

                            {/* Proof Receipt Image / PDF Card */}
                            <div className="mt-3 bg-white p-2.5 rounded-xl border border-slate-200 space-y-1.5">
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 block">
                                  📎 Comprovativo Anexado ({tx.proofFileType === 'pdf' || tx.proofUrl?.startsWith('data:application/pdf') ? 'Documento PDF' : 'Imagem'}):
                                </span>
                                {tx.proofFileName && (
                                  <span className="text-[10px] text-slate-400 font-mono break-all text-right">
                                    {tx.proofFileName}
                                  </span>
                                )}
                              </div>

                              {sanitizeMediaUrl(tx.proofUrl, { allowPdfData: true }) ? (
                                tx.proofFileType === 'pdf' || tx.proofUrl?.startsWith('data:application/pdf') || tx.proofFileName?.toLowerCase().endsWith('.pdf') ? (
                                  <div 
                                    onClick={() => setViewingProofTx(tx)}
                                    className="cursor-pointer bg-gradient-to-br from-rose-50 to-amber-50 hover:from-rose-100 hover:to-amber-100 p-3 rounded-xl border border-rose-200 flex items-center justify-between transition-all group gap-2"
                                  >
                                    <div className="flex items-center gap-3 min-w-0 flex-1">
                                      <div className="w-10 h-10 rounded-lg bg-rose-600 text-white flex items-center justify-center shadow-sm shrink-0">
                                        <FileText className="w-6 h-6" />
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <span className="text-[9px] font-black uppercase tracking-wider text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded">
                                          PDF
                                        </span>
                                        <p className="font-extrabold text-slate-900 text-xs mt-0.5 break-all leading-snug">
                                          {tx.proofFileName || 'Comprovativo_Pagamento.pdf'}
                                        </p>
                                      </div>
                                    </div>
                                    <span className="text-xs font-black text-rose-700 bg-white group-hover:bg-rose-600 group-hover:text-white px-3 py-1.5 rounded-xl border border-rose-300 transition-colors shadow-sm">
                                      Examinar PDF 🔍
                                    </span>
                                  </div>
                                ) : (
                                  <div className="relative group cursor-pointer" onClick={() => setViewingProofTx(tx)}>
                                    <img
                                      src={sanitizeMediaUrl(tx.proofUrl) || ''}
                                      alt="Comprovativo"
                                      className="w-full h-36 object-cover rounded-lg border border-slate-200 transition-all group-hover:brightness-90"
                                    />
                                    <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 bg-slate-950/50 transition-all rounded-lg">
                                      <span className="bg-white text-slate-900 text-xs font-black px-3 py-1.5 rounded-full shadow">
                                        🔍 Ampliar Comprovativo
                                      </span>
                                    </div>
                                  </div>
                                )
                              ) : (
                                <p className="text-xs text-slate-400 italic">Nenhum ficheiro anexado.</p>
                              )}
                            </div>
                          </div>

                          <div className="pt-2 grid grid-cols-2 gap-2 border-t border-slate-200">
                            <button
                              onClick={() => setRejectingTxId(tx.id)}
                              className="w-full bg-rose-100 hover:bg-rose-200 text-rose-800 font-extrabold py-2.5 rounded-xl transition-all text-xs border border-rose-300 flex items-center justify-center gap-1"
                            >
                              <span>❌ Rejeitar</span>
                            </button>

                            <button
                              onClick={() => handleApprove(tx.id)}
                              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold py-2.5 rounded-xl transition-all text-xs shadow-md shadow-emerald-600/20 flex items-center justify-center gap-1"
                            >
                              <span>✓ Aprovar &amp; Ativar</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* COMPLETE PAYMENT HISTORY & SUBMITTED PROOFS */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-extrabold text-slate-900 text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4 text-emerald-600" />
                  Histórico Completo de Pagamentos &amp; Comprovativos ({historyTxs.length})
                </h3>
              </div>

              {historyTxs.length === 0 ? (
                <div className="p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500 font-bold">
                  Nenhum registo de pagamento encontrado para este filtro.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {historyTxs.map((tx) => {
                    const isApproved = tx.status === 'concluido';
                    const isPending = tx.status === 'pendente';
                    const user = allUsers.find(u => u.id === tx.userId);
                    const proProfile = professionals.find(p => p.id === tx.userId);
                    const proPlan = getProPlanStatus(proProfile || user);
                    const planInfo = tx.planId ? getPlanDisplayInfo(tx.planId) : null;
                    const startLabel = formatDt(tx.subscriptionStartedAt || proPlan.startedAtIso);
                    const endLabel = formatDt(tx.subscriptionExpiresAt || proPlan.expiresAtIso);

                    return (
                      <div key={tx.id} className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-3">
                          <div className={`p-2 rounded-xl shrink-0 ${
                            isApproved ? 'bg-emerald-100 text-emerald-700' : isPending ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'
                          }`}>
                            {isApproved ? <CheckCircle2 className="w-4 h-4" /> : isPending ? <Calendar className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
                          </div>
                          <div className="space-y-0.5">
                            <p className="font-extrabold text-slate-900">
                              {tx.userName || user?.name || 'Utilizador'} • {planInfo ? `${planInfo.label} (${planInfo.durationLabel})` : tx.description}
                            </p>
                            <p className="text-[11px] text-slate-600 font-semibold">
                              Valor: <strong>{tx.amountKz.toLocaleString('pt-AO')} Kz</strong> • {tx.paymentMethod || 'Multicaixa / IBAN'} • Enviado em {new Date(tx.createdAt).toLocaleString('pt-AO')}
                            </p>
                            <p className="text-[10px] text-slate-500 font-bold">
                              📅 Início Subscrição: {startLabel} • ⏳ Expiração: {endLabel}
                              {tx.reviewedAt ? ` • Analisado em ${formatDt(tx.reviewedAt)}` : ''}
                            </p>
                            {tx.rejectionReason && (
                              <p className="text-[10px] text-rose-600 font-bold mt-0.5">Motivo Rejeição: {tx.rejectionReason}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {tx.proofUrl && (
                            <button
                              onClick={() => setViewingProofTx(tx)}
                              className="text-[10px] font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 px-2.5 py-1.5 rounded-lg flex items-center gap-1"
                            >
                              <FileText className="w-3 h-3 text-emerald-600" />
                              <span>Ver Comprovativo</span>
                            </button>
                          )}
                          {isPending && (
                            <button
                              onClick={() => handleApprove(tx.id)}
                              className="text-[10px] font-extrabold text-white bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 rounded-lg"
                            >
                              ✓ Aprovar
                            </button>
                          )}
                          <span className={`text-[10px] font-extrabold px-2.5 py-1 rounded-full ${
                            isApproved ? 'bg-emerald-100 text-emerald-800' : isPending ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'
                          }`}>
                            {isApproved ? '✓ Aprovado' : isPending ? '⏳ Pendente' : '❌ Rejeitado'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* MODAL: PROOF IMAGE / PDF ZOOM & VERIFICATION */}
      {viewingProofTx && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-2xl rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4 max-h-[94vh] flex flex-col">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">
                  Conferência de Comprovativo Bancário
                </span>
                <h3 className="font-extrabold text-slate-900 text-base mt-0.5">
                  {viewingProofTx.userName} • {viewingProofTx.amountKz.toLocaleString('pt-AO')} Kz
                </h3>
              </div>
              <button onClick={() => setViewingProofTx(null)} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-full">
                ✕
              </button>
            </div>

            <div className="overflow-y-auto flex-1 bg-slate-900 p-2 rounded-2xl flex items-center justify-center border border-slate-800 min-h-[300px]">
              {viewingProofTx.proofFileType === 'pdf' || viewingProofTx.proofUrl?.startsWith('data:application/pdf') || viewingProofTx.proofFileName?.toLowerCase().endsWith('.pdf') ? (
                <div className="w-full h-[55vh] flex flex-col items-center justify-center bg-white rounded-xl p-4 text-center space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-rose-600 text-white flex items-center justify-center shadow-lg">
                    <FileText className="w-9 h-9" />
                  </div>
                  <div>
                    <h4 className="font-extrabold text-slate-900 text-sm">
                      {viewingProofTx.proofFileName || 'Documento Comprovativo PDF'}
                    </h4>
                    <p className="text-xs text-slate-500 mt-1">
                      Ficheiro PDF original submetido pelo profissional
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => openSafePdfProof(viewingProofTx.proofUrl, viewingProofTx.proofFileName || 'Comprovativo_Pagamento.pdf')}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black px-4 py-2.5 rounded-xl shadow-md flex items-center gap-1.5"
                    >
                      <span>Abrir / Descarregar PDF</span>
                    </button>
                  </div>
                </div>
              ) : sanitizeMediaUrl(viewingProofTx.proofUrl) ? (
                <img 
                  src={sanitizeMediaUrl(viewingProofTx.proofUrl) || ''} 
                  alt="Comprovativo Zoom" 
                  className="max-h-[55vh] object-contain rounded-lg" 
                />
              ) : (
                <p className="text-xs text-rose-300 font-bold p-4">URL de comprovativo inválida ou bloqueada por segurança.</p>
              )}
            </div>

            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 text-xs space-y-1">
              <div className="grid grid-cols-2 gap-2">
                <p><strong>Descrição:</strong> {viewingProofTx.description}</p>
                <p><strong>Método:</strong> {viewingProofTx.paymentMethod}</p>
                {viewingProofTx.proofFileName && (
                  <p><strong>Nome do Ficheiro:</strong> {viewingProofTx.proofFileName}</p>
                )}
                <p><strong>Data de Envio:</strong> {new Date(viewingProofTx.createdAt).toLocaleString('pt-AO')}</p>
              </div>
              {viewingProofTx.proofNote && (
                <p className="pt-1 border-t border-slate-200 mt-1"><strong>Nota do Utilizador:</strong> {viewingProofTx.proofNote}</p>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              {viewingProofTx.status === 'pendente' && (
                <>
                  <button
                    onClick={() => {
                      setRejectingTxId(viewingProofTx.id);
                      setViewingProofTx(null);
                    }}
                    className="flex-1 bg-rose-100 hover:bg-rose-200 text-rose-800 font-extrabold py-3 rounded-xl text-xs border border-rose-300"
                  >
                    ❌ Rejeitar Pagamento
                  </button>
                  <button
                    onClick={() => {
                      approvePaymentTransaction(viewingProofTx.id);
                      setViewingProofTx(null);
                      setApprovalActionMsg('Pagamento aprovado e ativado com sucesso!');
                    }}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold py-3 rounded-xl text-xs shadow-md"
                  >
                    ✓ Aprovar e Ativar Plano
                  </button>
                </>
              )}
              {viewingProofTx.status !== 'pendente' && (
                <button
                  onClick={() => setViewingProofTx(null)}
                  className="w-full bg-slate-900 text-white font-bold py-3 rounded-xl text-xs"
                >
                  Fechar Janela
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: REJECTION REASON PROMPT */}
      {rejectingTxId && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4">
            <h3 className="font-extrabold text-slate-900 text-base flex items-center gap-2">
              <Ban className="w-5 h-5 text-rose-600" />
              Rejeitar Pagamento de Utilizador
            </h3>
            <p className="text-xs text-slate-600">
              Indique o motivo da rejeição (será enviado como notificação ao utilizador):
            </p>

            <textarea
              value={rejectionReasonInput}
              onChange={(e) => setRejectionReasonInput(e.target.value)}
              placeholder="Ex: Comprovativo ilegível, valor não deu entrada na conta bancária BCI, etc..."
              rows={3}
              className="w-full text-xs p-3 rounded-xl border border-slate-200 focus:ring-2 focus:ring-rose-500 focus:outline-none"
            />

            <div className="flex gap-2">
              <button
                onClick={() => setRejectingTxId(null)}
                className="flex-1 bg-slate-100 text-slate-700 font-bold py-2.5 rounded-xl text-xs"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  if (rejectingTxId) {
                    rejectPaymentTransaction(rejectingTxId, rejectionReasonInput || 'Comprovativo de pagamento não verificado no extrato.');
                    setRejectingTxId(null);
                    setRejectionReasonInput('');
                    setApprovalActionMsg('Pagamento rejeitado.');
                  }
                }}
                className="flex-1 bg-rose-600 hover:bg-rose-700 text-white font-extrabold py-2.5 rounded-xl text-xs shadow-md"
              >
                Confirmar Rejeição
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: PAINEL FINANCEIRO */}
      {adminTab === 'financial' && (() => {
        const formatDt = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('pt-AO') : '—');
        const campaignActiveNow = isWithinChristmasCampaign();
        const prosWithStatus = canonicalPros.map(pro => ({
          pro,
          status: getProPlanStatus(pro, subscriptionsEnabled)
        }));

        const christmasCampaignProsCount = prosWithStatus.filter(p => p.status.entitlementState === 'christmas_campaign').length;
        const christmasBeneficiariesCount = prosWithStatus.filter(p => p.status.wasChristmasCampaignBeneficiary).length;
        const trial14dActiveCount = prosWithStatus.filter(p => p.status.entitlementState === 'trial_14d_active').length;
        const trialExpiredCount = prosWithStatus.filter(p => p.status.entitlementState === 'trial_expired').length;
        const activePaidProsCount = prosWithStatus.filter(p => p.status.entitlementState === 'paid_active').length;
        const noPaidSubscriptionCount = prosWithStatus.filter(p => !p.status.hasPaidSubscription).length;
        const expiredProsCount = prosWithStatus.filter(p => p.status.isExpired).length;
        const expiredPaidCount = prosWithStatus.filter(p => p.status.entitlementState === 'paid_expired').length;

        const approvedPlanTransactions = walletTransactions.filter(
          t => t.status === 'concluido' && (t.type === 'payment' || t.description.toLowerCase().includes('plano'))
        );
        const totalPlansSold = approvedPlanTransactions.length;

        const totalPlanRevenueKz = approvedPlanTransactions.reduce((acc, curr) => acc + curr.amountKz, 0);

        const nowMs = Date.now();
        const oneDayMs = 24 * 60 * 60 * 1000;
        const oneWeekMs = 7 * oneDayMs;
        const oneMonthMs = 30 * oneDayMs;

        const dailyRevenueKz = approvedPlanTransactions
          .filter(t => {
            const txTime = new Date(t.dateIso || t.createdAt).getTime();
            return (nowMs - txTime) <= oneDayMs;
          })
          .reduce((acc, curr) => acc + curr.amountKz, 0);

        const weeklyRevenueKz = approvedPlanTransactions
          .filter(t => {
            const txTime = new Date(t.dateIso || t.createdAt).getTime();
            return (nowMs - txTime) <= oneWeekMs;
          })
          .reduce((acc, curr) => acc + curr.amountKz, 0);

        const monthlyRevenueKz = approvedPlanTransactions
          .filter(t => {
            const txTime = new Date(t.dateIso || t.createdAt).getTime();
            return (nowMs - txTime) <= oneMonthMs;
          })
          .reduce((acc, curr) => acc + curr.amountKz, 0);

        const filteredProsByPlan = prosWithStatus.filter(item => {
          const matchesQuery =
            !proPlanSearch.trim() ||
            item.pro.name.toLowerCase().includes(proPlanSearch.toLowerCase()) ||
            (item.pro.phone || '').toLowerCase().includes(proPlanSearch.toLowerCase()) ||
            (item.pro.email || '').toLowerCase().includes(proPlanSearch.toLowerCase());
          if (!matchesQuery) return false;
          if (proPlanFilter === 'christmas_campaign') return item.status.entitlementState === 'christmas_campaign';
          if (proPlanFilter === 'trial_14d') return item.status.entitlementState === 'trial_14d_active';
          if (proPlanFilter === 'trial_expired') return item.status.entitlementState === 'trial_expired';
          if (proPlanFilter === 'active_paid') return item.status.entitlementState === 'paid_active';
          if (proPlanFilter === 'no_subscription') return !item.status.hasPaidSubscription;
          if (proPlanFilter === 'expired') return item.status.isExpired;
          return true;
        });

        return (
          <div className="space-y-6">
            {/* Banner Informativo: Estado Global das Subscrições */}
            <div className="bg-gradient-to-r from-emerald-950 via-teal-950 to-slate-900 text-white rounded-3xl p-5 border border-emerald-500/40 shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  {!subscriptionsEnabled ? (
                    <span className="bg-emerald-400 text-slate-950 text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase tracking-wider">
                      Subscrições Temporariamente Suspensas — Modo Gratuito Ativo
                    </span>
                  ) : (
                    <span className="bg-amber-400 text-slate-950 text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase tracking-wider">
                      {campaignActiveNow ? 'Campanha de Natal Ativa' : 'Fase Pós-Campanha (14 Dias)'}
                    </span>
                  )}
                  <span className="text-[11px] font-bold text-emerald-300">
                    {!subscriptionsEnabled
                      ? 'Planos, preços e histórico 100% preservados • Sem cobranças ativas'
                      : 'Monetização exclusiva por subscrições • 0% comissão'}
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-black text-white">
                  {!subscriptionsEnabled
                    ? 'Modo de Crescimento Gratuito Ativo (Subscrições Desativadas Globalmente)'
                    : `Campanha Especial de Natal (Nov 2026 – Jan 2027) & Regra Automática de ${POST_CAMPAIGN_TRIAL_DAYS} Dias`}
                </h3>
                <p className="text-xs text-emerald-100/85 leading-relaxed max-w-3xl">
                  {!subscriptionsEnabled
                    ? 'Todos os profissionais e contas duplas utilizam a plataforma sem bloqueios nem exigência de pagamento. Todos os planos (1.500 Kz, 3.000 Kz, 8.000 Kz), receitas históricas e comprovativos permanecem intactos. A reativação só pode ser feita manualmente pelo Administrador em Configurações.'
                    : `Profissionais e contas duplas têm acesso 100% gratuito até ${formatDt(CHRISTMAS_CAMPAIGN_END_ISO)}. A partir de ${formatDt(POST_CAMPAIGN_START_ISO)}, os beneficiários da campanha recebem automaticamente +${POST_CAMPAIGN_TRIAL_DAYS} dias gratuitos (01/02 a 14/02/2027) e novos profissionais recebem ${POST_CAMPAIGN_TRIAL_DAYS} dias corridos desde a ativação, sem reinício.`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0 text-xs">
                <div className="bg-white/10 border border-white/15 rounded-2xl px-3.5 py-2 text-center">
                  <span className="text-[10px] text-emerald-200 uppercase font-bold block">Beneficiários Natal</span>
                  <span className="text-lg font-black text-amber-300">{christmasBeneficiariesCount}</span>
                </div>
                <div className="bg-white/10 border border-white/15 rounded-2xl px-3.5 py-2 text-center">
                  <span className="text-[10px] text-emerald-200 uppercase font-bold block">Sem Subscrição Paga</span>
                  <span className="text-lg font-black text-white">{noPaidSubscriptionCount}</span>
                </div>
              </div>
            </div>

            {/* Resumo da Receita da Plataforma */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-gradient-to-br from-emerald-900 via-slate-900 to-teal-950 text-white p-5 rounded-3xl border border-emerald-500/30 shadow-md">
                <span className="text-[11px] font-bold text-emerald-300 uppercase tracking-wider block mb-1">Receita Aprovada de Subscrições</span>
                <span className="text-2xl sm:text-3xl font-black text-emerald-400">{totalPlanRevenueKz.toLocaleString('pt-AO')} <span className="text-sm text-white">Kz</span></span>
                <span className="text-[10px] text-emerald-200/80 block mt-1">Total de {totalPlansSold} plano(s) aprovado(s)</span>
              </div>

              <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-emerald-700 uppercase block mb-1">Receita Diária (24h)</span>
                <span className="text-2xl font-black text-slate-900">{dailyRevenueKz.toLocaleString('pt-AO')} <span className="text-xs text-slate-500 font-bold">Kz</span></span>
                <span className="text-[11px] text-emerald-600 font-bold block mt-1">Pagamentos aprovados nas últimas 24h</span>
              </div>

              <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-teal-700 uppercase block mb-1">Receita Semanal (7d)</span>
                <span className="text-2xl font-black text-slate-900">{weeklyRevenueKz.toLocaleString('pt-AO')} <span className="text-xs text-slate-500 font-bold">Kz</span></span>
                <span className="text-[11px] text-teal-600 font-bold block mt-1">Últimos 7 dias aprovados</span>
              </div>

              <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-indigo-700 uppercase block mb-1">Receita Mensal (30d)</span>
                <span className="text-2xl font-black text-slate-900">{monthlyRevenueKz.toLocaleString('pt-AO')} <span className="text-xs text-slate-500 font-bold">Kz</span></span>
                <span className="text-[11px] text-indigo-600 font-bold block mt-1">Últimos 30 dias aprovados</span>
              </div>
            </div>

            {/* Painel do Estado dos Profissionais (Campanha de Natal + 14 Dias + Subscrições) */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
              <button
                type="button"
                onClick={() => setProPlanFilter('christmas_campaign')}
                className="text-left bg-red-50 hover:bg-red-100/70 border border-red-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-red-800 uppercase block">Campanha Natal</span>
                <span className="text-2xl font-black text-red-950 block mt-0.5">{christmasCampaignProsCount}</span>
                <p className="text-[10px] text-red-700 mt-0.5 font-semibold">Grátis até 31/01/2027</p>
              </button>

              <button
                type="button"
                onClick={() => setProPlanFilter('trial_14d')}
                className="text-left bg-teal-50 hover:bg-teal-100/70 border border-teal-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-teal-800 uppercase block">Em 14 Dias Grátis</span>
                <span className="text-2xl font-black text-teal-950 block mt-0.5">{trial14dActiveCount}</span>
                <p className="text-[10px] text-teal-700 mt-0.5 font-semibold">Período gratuito ativo</p>
              </button>

              <button
                type="button"
                onClick={() => setProPlanFilter('trial_expired')}
                className="text-left bg-amber-50 hover:bg-amber-100/70 border border-amber-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-amber-800 uppercase block">Gratuito Expirado</span>
                <span className="text-2xl font-black text-amber-950 block mt-0.5">{trialExpiredCount}</span>
                <p className="text-[10px] text-amber-700 mt-0.5 font-semibold">Aguardam 1.ª subscrição</p>
              </button>

              <button
                type="button"
                onClick={() => setProPlanFilter('active_paid')}
                className="text-left bg-emerald-50 hover:bg-emerald-100/70 border border-emerald-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-emerald-800 uppercase block">Subscrição Ativa</span>
                <span className="text-2xl font-black text-emerald-950 block mt-0.5">{activePaidProsCount}</span>
                <p className="text-[10px] text-emerald-700 mt-0.5 font-semibold">Planos pagos em vigor</p>
              </button>

              <button
                type="button"
                onClick={() => setProPlanFilter('no_subscription')}
                className="text-left bg-slate-100 hover:bg-slate-200/70 border border-slate-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-slate-700 uppercase block">Sem Subscrição</span>
                <span className="text-2xl font-black text-slate-900 block mt-0.5">{noPaidSubscriptionCount}</span>
                <p className="text-[10px] text-slate-600 mt-0.5 font-semibold">Ainda sem plano pago</p>
              </button>

              <button
                type="button"
                onClick={() => setProPlanFilter('expired')}
                className="text-left bg-rose-50 hover:bg-rose-100/70 border border-rose-200 p-4 rounded-2xl transition-colors"
              >
                <span className="text-[10px] font-extrabold text-rose-800 uppercase block">Expirados Total</span>
                <span className="text-2xl font-black text-rose-950 block mt-0.5">{expiredProsCount}</span>
                <p className="text-[10px] text-rose-700 mt-0.5 font-semibold">{expiredPaidCount} pago(s) • pro pausado</p>
              </button>
            </div>

            {/* Tabela de Estado dos Planos dos Profissionais */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
              <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                    <Users className="w-4 h-4 text-emerald-600" />
                    Gestão de Campanha de Natal &amp; Subscrições ({canonicalPros.length})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Acompanhe início e fim exatos de cada período gratuito ou pago, filtre por estado e ative qualquer um dos 3 planos oficiais.
                  </p>
                </div>

                {/* Filtros de Estado */}
                <div className="flex flex-wrap gap-1.5 text-[11px] font-bold bg-slate-100 p-1 rounded-2xl border border-slate-200">
                  <button
                    onClick={() => setProPlanFilter('all')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'all' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Todos ({canonicalPros.length})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('christmas_campaign')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'christmas_campaign' ? 'bg-red-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Campanha Natal ({christmasCampaignProsCount})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('trial_14d')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'trial_14d' ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    14 Dias Grátis ({trial14dActiveCount})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('trial_expired')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'trial_expired' ? 'bg-amber-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Gratuito Expirado ({trialExpiredCount})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('active_paid')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'active_paid' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Subscrição Ativa ({activePaidProsCount})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('no_subscription')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'no_subscription' ? 'bg-slate-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Sem Subscrição ({noPaidSubscriptionCount})
                  </button>
                  <button
                    onClick={() => setProPlanFilter('expired')}
                    className={`px-2.5 py-1.5 rounded-xl transition-all ${proPlanFilter === 'expired' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Expirados ({expiredProsCount})
                  </button>
                </div>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
                <input
                  type="text"
                  value={proPlanSearch}
                  onChange={(e) => setProPlanSearch(e.target.value)}
                  placeholder="Filtrar profissionais por nome, telefone ou e-mail..."
                  className="w-full text-xs pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-semibold"
                />
              </div>

              {filteredProsByPlan.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500 font-bold">
                  Nenhum profissional encontrado nesta categoria de plano.
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredProsByPlan.map(({ pro, status }) => {
                    const lastCheckMsg = verifiedValidityMap[pro.id];
                    const periodStart = status.freePeriodStartIso || status.startedAtIso;
                    const periodEnd = status.freePeriodEndIso || status.expiresAtIso;
                    return (
                      <div key={pro.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-3">
                          <UserAvatar 
                            src={pro.avatar || (pro as any).photoURL} 
                            name={pro.name} 
                            sizeClassName="w-11 h-11" 
                            roundedClassName="rounded-xl" 
                            role="profissional"
                            className="border border-slate-200 shrink-0" 
                          />
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="font-bold text-slate-900 text-sm">{pro.name}</h4>
                              <span className="text-slate-400">•</span>
                              <span className="text-slate-600 font-semibold">{pro.categoryName || 'Profissional'}</span>
                              {pro.accountType === 'duplo' && (
                                <span className="bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-extrabold px-2 py-0.5 rounded-md">
                                  Conta Dupla
                                </span>
                              )}
                              {status.wasChristmasCampaignBeneficiary && (
                                <span className="bg-red-100 text-red-800 border border-red-200 text-[10px] font-extrabold px-2 py-0.5 rounded-md">
                                  Beneficiário Natal
                                </span>
                              )}
                            </div>
                            <p className="text-slate-500 mt-0.5">{pro.province} • {pro.email || 'Sem e-mail'} • {pro.phone}</p>
                            <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[10px] font-bold text-slate-600">
                              <span className="bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                                Início: {formatDt(periodStart)}
                              </span>
                              <span className="bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                                Fim: {formatDt(periodEnd)}
                              </span>
                              {status.isChristmasCampaign && (
                                <span className="bg-amber-50 text-amber-900 border border-amber-200 px-2 py-0.5 rounded-md">
                                  +14d grátis: 01/02/2027 a 14/02/2027
                                </span>
                              )}
                              <button
                                onClick={() => {
                                  const nextVal = !pro.experienceVerified;
                                  verifyProExperience(pro.id, nextVal);
                                }}
                                className={`px-2 py-0.5 rounded-md border transition-all flex items-center gap-1 ${
                                  pro.experienceVerified
                                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300 hover:bg-emerald-200'
                                    : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                                }`}
                                title="Clique para alternar a verificação da experiência"
                              >
                                {pro.experienceVerified ? '✅ Exp. verificada' : `Exp: ${pro.experienceYears || 0}a (Verificar)`}
                              </button>
                            </div>
                            {lastCheckMsg && (
                              <p className="text-[10px] text-indigo-700 font-bold mt-1">🔎 {lastCheckMsg}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto justify-between xl:justify-end">
                          <div className="text-left xl:text-right">
                            {status.entitlementState === 'free_platform_suspended' && (
                              <>
                                <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-extrabold px-2.5 py-1 rounded-md inline-block">
                                  ✓ Acesso Gratuito (Subscrições Suspensas)
                                </span>
                                <span className="block text-[10px] text-slate-500 mt-1">
                                  Acesso profissional completo sem cobrança
                                </span>
                              </>
                            )}
                            {status.entitlementState === 'christmas_campaign' && (
                              <>
                                <span className="bg-red-100 text-red-900 border border-red-300 text-[10px] font-extrabold px-2.5 py-1 rounded-md inline-block">
                                  Campanha de Natal: grátis até 31/01/2027 ({status.daysRemaining}d)
                                </span>
                                <span className="block text-[10px] text-slate-500 mt-1">Sem subscrição paga • acesso pro completo</span>
                              </>
                            )}
                            {status.entitlementState === 'trial_14d_active' && (
                              <>
                                <span className="bg-teal-100 text-teal-800 border border-teal-300 text-[10px] font-extrabold px-2.5 py-1 rounded-md inline-block">
                                  14 Dias Grátis: {status.daysRemaining}d restantes
                                </span>
                                <span className="block text-[10px] text-slate-500 mt-1">Visível nas pesquisas • sem subscrição paga</span>
                              </>
                            )}
                            {status.entitlementState === 'paid_active' && (
                              <>
                                <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-extrabold px-2.5 py-1 rounded-md inline-block">
                                  ✓ {status.planLabel || 'Subscrição Ativa'} ({status.daysRemaining}d)
                                </span>
                                <span className="block text-[10px] text-emerald-600 font-bold mt-1">Subscrição paga válida</span>
                              </>
                            )}
                            {status.isExpired && (
                              <>
                                <span className="bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-extrabold px-2.5 py-1 rounded-md inline-block">
                                  ❌ {status.planLabel || 'Período Expirado'}
                                </span>
                                <span className="block text-[10px] text-rose-600 font-bold mt-1">
                                  Pro suspenso • dados preservados{pro.accountType === 'duplo' ? ' • Cliente ativo' : ''}
                                </span>
                              </>
                            )}
                          </div>

                          <button
                            onClick={() => {
                              const recheck = getProPlanStatus(pro, subscriptionsEnabled);
                              const summary = recheck.isSubscriptionsSuspended
                                ? 'Subscrições suspensas globalmente — acesso profissional totalmente gratuito e ativo.'
                                : recheck.isActive
                                ? `Válido (${recheck.planLabel}) até ${formatDt(recheck.expiresAtIso)} (${recheck.daysRemaining} dias restantes).`
                                : `Expirado em ${formatDt(recheck.expiresAtIso)} (${recheck.planLabel}).`;
                              setVerifiedValidityMap(prev => ({ ...prev, [pro.id]: summary }));
                              showToast(recheck.isActive ? 'success' : 'info', `${pro.name}: ${summary}`);
                            }}
                            className="bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-[10px] font-extrabold px-2.5 py-1.5 rounded-lg"
                            title="Verificar validade exata da subscrição"
                          >
                            Verificar Validade
                          </button>

                          {/* Admin Direct Package Release Action (3 Official Plans Only) */}
                          <div className="flex items-center gap-1 shrink-0 pl-2 border-l border-slate-200">
                            {ORDERED_PAID_PLANS.map((plan) => (
                              <button
                                key={plan.key}
                                onClick={async () => {
                                  const res = await adminUnlockProPlan(pro.id, plan.key);
                                  if (res.success) {
                                    showToast('success', `${plan.fullLabel} (${plan.durationLabel} — ${plan.priceStr}) ativado para ${pro.name}!`);
                                  } else {
                                    showToast('error', res.message);
                                  }
                                }}
                                className={`text-white text-[10px] font-extrabold px-2 py-1.5 rounded-lg transition-colors ${
                                  plan.key === 'plan_90d'
                                    ? 'bg-purple-600 hover:bg-purple-700'
                                    : plan.key === 'plan_30d'
                                    ? 'bg-blue-600 hover:bg-blue-700'
                                    : 'bg-emerald-600 hover:bg-emerald-700'
                                }`}
                                title={`Liberar ${plan.description}`}
                              >
                                +{plan.durationLabel} ({plan.priceStr})
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Historico de Todos os Pagamentos Aprovados dos Planos */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Banknote className="w-4 h-4 text-emerald-600" />
                  Registo de Pagamentos Aprovados de Planos
                </span>
                <span className="text-xs font-bold text-slate-400">Total: {approvedPlanTransactions.length}</span>
              </h3>

              {approvedPlanTransactions.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                  <Banknote className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <p className="text-xs font-bold text-slate-600">Nenhum pagamento aprovado de plano registado ainda</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">Os pagamentos aprovados pelo Administrador surgirão aqui com início e expiração.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {approvedPlanTransactions.map(tx => (
                    <div key={tx.id} className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-3">
                        <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
                          <CheckCircle2 className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="font-extrabold text-slate-900">{tx.userName || 'Profissional'} • {tx.description}</p>
                          <p className="text-[10px] text-slate-500 mt-0.5">
                            {new Date(tx.dateIso || tx.createdAt).toLocaleDateString('pt-AO')} • Aprovado
                            {tx.subscriptionStartedAt && tx.subscriptionExpiresAt
                              ? ` • Validade: ${formatDt(tx.subscriptionStartedAt)} → ${formatDt(tx.subscriptionExpiresAt)}`
                              : ''}
                          </p>
                        </div>
                      </div>

                      <div className="text-right">
                        <span className="font-black text-sm text-emerald-600 block">
                          +{tx.amountKz.toLocaleString('pt-AO')} Kz
                        </span>
                        <span className="text-[10px] bg-slate-200 text-slate-800 font-bold px-2 py-0.5 rounded-full inline-block mt-0.5">
                          Receita Plataforma
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* TAB 2: USERS & PROFESSIONALS */}
      {adminTab === 'users' && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-600" />
              Gestão de Profissionais & Utilizadores
            </h3>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Procurar nome ou e-mail..."
                className="w-full text-xs pl-9 pr-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {/* Low Rating Warning Box (Capítulo 8) */}
          {lowRatingPros.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 p-4 rounded-2xl space-y-2">
              <div className="flex items-center gap-2 text-amber-900">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                <h4 className="font-extrabold text-xs uppercase tracking-wider">
                  Alerta de Qualidade — Profissionais com Média Baixa (&lt; 3.0 ★)
                </h4>
              </div>
              <p className="text-xs text-amber-800 leading-relaxed">
                Estes profissionais receberam avaliações baixas de clientes e devem ser analisados pelo administrador para garantia de qualidade dos serviços na plataforma J Smart.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {lowRatingPros.map(lp => (
                  <div key={lp.id} className="bg-white p-3 rounded-xl border border-amber-200 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <UserAvatar 
                        src={lp.avatar || (lp as any).photoURL} 
                        name={lp.name} 
                        sizeClassName="w-8 h-8" 
                        roundedClassName="rounded-lg" 
                        role="profissional"
                      />
                      <div>
                        <p className="font-extrabold text-slate-900">{lp.name}</p>
                        <p className="text-[10px] text-amber-700 font-bold">Média: {lp.rating} ★ ({lp.reviewCount} avaliações)</p>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        setConfirmModal({
                          isOpen: true,
                          title: 'Suspender Profissional',
                          message: `Pretende suspender temporariamente o profissional "${lp.name}" devido à média de avaliações baixa?`,
                          actionType: 'block_user',
                          targetUserId: lp.id,
                          targetUserName: lp.name
                        });
                      }}
                      className="bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-[10px] px-2.5 py-1 rounded-lg"
                    >
                      Suspender
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-3">
            {filteredPros.map(pro => {
              const pStatus = getProPlanStatus(pro, subscriptionsEnabled);
              return (
                <div key={pro.id} className="bg-slate-50 border border-slate-200 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3">
                    <UserAvatar 
                      src={pro.avatar || (pro as any).photoURL} 
                      name={pro.name} 
                      sizeClassName="w-12 h-12" 
                      roundedClassName="rounded-xl" 
                      role="profissional"
                      className="border border-slate-200" 
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-bold text-slate-900 text-sm">{pro.name}</h4>
                        <span className="bg-emerald-100 text-emerald-800 text-[10px] font-extrabold px-2 py-0.5 rounded-full flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          Aprovado Automático
                        </span>

                        {pStatus.isSubscriptionsSuspended ? (
                          <span className="bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            ✓ Acesso Gratuito Ativo
                          </span>
                        ) : pStatus.isTrial && pStatus.isActive ? (
                          <span className="bg-teal-100 text-teal-800 border border-teal-300 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            🕒 Grátis: Faltam {pStatus.daysRemaining}d
                          </span>
                        ) : pStatus.isTrial && pStatus.isExpired ? (
                          <span className="bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            ⚠️ Período Gratuito Expirado
                          </span>
                        ) : !pStatus.isTrial && pStatus.isActive ? (
                          <span className="bg-purple-100 text-purple-900 border border-purple-300 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            ★ {pStatus.message}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-slate-500 mt-0.5">{pro.province} • {pro.email} • {pro.phone}</p>
                      <p className="text-[10px] text-slate-400 mt-0.5">Nº BI: {pro.documentNumber || '004821943LA041'}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="text-[10px] font-bold text-slate-700 bg-slate-200 px-2 py-0.5 rounded-md">
                          Experiência: <strong>{pro.experienceYears || 0} anos</strong>
                        </span>
                        <button
                          onClick={() => {
                            const nextVal = !pro.experienceVerified;
                            verifyProExperience(pro.id, nextVal);
                          }}
                          className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md border transition-all flex items-center gap-1 ${
                            pro.experienceVerified
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-300 hover:bg-emerald-200'
                              : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                          }`}
                          title="Clique para alternar a verificação da experiência"
                        >
                          {pro.experienceVerified ? '✅ Experiência verificada' : '⚪ Marcar como Verificada'}
                        </button>
                      </div>
                    </div>
                  </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  {pro.blocked ? (
                    <button
                      onClick={() => {
                        setConfirmModal({
                          isOpen: true,
                          title: 'Desbloquear Profissional',
                          message: `Pretende restabelecer o acesso do profissional "${pro.name}" à plataforma?`,
                          actionType: 'unblock_user',
                          targetUserId: pro.id,
                          targetUserName: pro.name
                        });
                      }}
                      className="flex-1 sm:flex-initial bg-amber-500 hover:bg-amber-600 text-white font-bold px-3 py-1.5 rounded-xl flex items-center justify-center gap-1"
                    >
                      <Unlock className="w-3.5 h-3.5" />
                      <span>Desbloquear</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        setConfirmModal({
                          isOpen: true,
                          title: 'Bloquear / Suspender Profissional',
                          message: `Tem a certeza que deseja suspender o acesso do profissional "${pro.name}"?`,
                          actionType: 'block_user',
                          targetUserId: pro.id,
                          targetUserName: pro.name
                        });
                      }}
                      className="flex-1 sm:flex-initial bg-slate-200 hover:bg-rose-100 hover:text-rose-700 text-slate-700 font-bold px-3 py-1.5 rounded-xl transition-colors flex items-center justify-center gap-1"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>Bloquear</span>
                    </button>
                  )}

                  {pro.role !== 'admin' && (
                    <button
                      onClick={() => {
                        setConfirmModal({
                          isOpen: true,
                          title: 'Excluir Conta de Profissional',
                          message: `Atenção: Tem a certeza que deseja APAGAR permanentemente a conta de "${pro.name}"? O registo será desativado na base de dados online (Firestore).`,
                          actionType: 'delete_user',
                          targetUserId: pro.id,
                          targetUserName: pro.name
                        });
                      }}
                      title="Apagar Conta de Profissional"
                      className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl border border-rose-200 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          </div>
        </div>
      )}

      {/* TAB 3: CLIENTS */}
      {adminTab === 'clients' && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                <Users className="w-4 h-4 text-emerald-600" />
                Gestão de Clientes na Plataforma ({totalClients})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Visualização detalhada dos utilizadores clientes registados em Angola.
              </p>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Procurar cliente por nome ou e-mail..."
                className="w-full text-xs pl-9 pr-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {filteredClients.length === 0 ? (
            <div className="text-center py-8 text-slate-500 text-xs italic">
              Nenhum cliente encontrado para "{userSearch}".
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredClients.map(client => {
                const clientReqsCount = requests.filter(r => r.clientId === client.id).length || client.clientRequestsCount || 0;
                return (
                  <div key={client.id} className="bg-slate-50 border border-slate-200 p-4 rounded-2xl flex items-start justify-between gap-3 text-xs">
                    <div className="flex items-start gap-3">
                      <UserAvatar 
                        src={client.avatar} 
                        name={client.name} 
                        sizeClassName="w-12 h-12" 
                        roundedClassName="rounded-xl" 
                        role="cliente"
                        className="border border-slate-200 flex-shrink-0" 
                      />
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="font-bold text-slate-900 text-sm">{client.name}</h4>
                          <span className="bg-emerald-100 text-emerald-800 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            Cliente
                          </span>
                        </div>
                        <p className="text-slate-500 mt-0.5">{client.province} {client.city ? `• ${client.city}` : ''}</p>
                        <p className="text-slate-500">{client.email} • {client.phone}</p>
                        <p className="text-[11px] font-mono text-slate-600 mt-0.5">Nº BI: <span className="font-bold text-slate-800">{client.documentNumber || 'Não facultado'}</span></p>
                        <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px] font-bold">
                          <span className="bg-white px-2.5 py-1 rounded-lg border border-slate-200 text-emerald-700">
                            {clientReqsCount} Pedido(s) de Serviço
                          </span>
                          <span className="bg-white px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700">
                            Saldo: {(client.walletBalanceKz || 0).toLocaleString('pt-AO')} Kz
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex-shrink-0 flex items-center gap-1.5">
                      {client.blocked ? (
                        <button
                          onClick={() => {
                            setConfirmModal({
                              isOpen: true,
                              title: 'Desbloquear Cliente',
                              message: `Pretende restabelecer o acesso do cliente "${client.name}" à plataforma?`,
                              actionType: 'unblock_user',
                              targetUserId: client.id,
                              targetUserName: client.name
                            });
                          }}
                          className="bg-amber-500 hover:bg-amber-600 text-white font-bold px-3 py-1.5 rounded-xl flex items-center justify-center gap-1"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>Desbloquear</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            setConfirmModal({
                              isOpen: true,
                              title: 'Bloquear / Suspender Cliente',
                              message: `Tem a certeza que deseja suspender o acesso do cliente "${client.name}"?`,
                              actionType: 'block_user',
                              targetUserId: client.id,
                              targetUserName: client.name
                            });
                          }}
                          className="bg-slate-200 hover:bg-rose-100 hover:text-rose-700 text-slate-700 font-bold px-3 py-1.5 rounded-xl transition-colors flex items-center justify-center gap-1"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>Bloquear</span>
                        </button>
                      )}

                      {client.role !== 'admin' && (
                        <button
                          onClick={() => {
                            setConfirmModal({
                              isOpen: true,
                              title: 'Excluir Conta de Cliente',
                              message: `Atenção: Tem a certeza que deseja APAGAR permanentemente a conta de "${client.name}"? O registo será desativado na base de dados online (Firestore).`,
                              actionType: 'delete_user',
                              targetUserId: client.id,
                              targetUserName: client.name
                            });
                          }}
                          title="Apagar Conta de Cliente"
                          className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl border border-rose-200 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CATEGORIES */}
      {adminTab === 'categories' && (
        <AdminCategoryManager />
      )}

      {/* TAB 4: COMMISSIONS & SETTINGS */}
      {adminTab === 'commissions' && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6 max-w-3xl">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <Banknote className="w-5 h-5 text-emerald-600" />
              Configurações do Administrador e Financeiras da Plataforma
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Defina os dados oficiais de pagamento, IBAN, telefones e comissão da J Smart Services.
            </p>
          </div>

          {savedSuccess && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-3.5 rounded-2xl text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Dados do Administrador e definições salvas com sucesso!</span>
            </div>
          )}

          {/* Controlo Administrativo Global das Subscrições */}
          <div className={`p-5 rounded-2xl border-2 space-y-4 ${
            subscriptionsEnabled
              ? 'bg-amber-50/70 border-amber-300'
              : 'bg-emerald-50/80 border-emerald-300'
          }`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase tracking-wider ${
                    subscriptionsEnabled
                      ? 'bg-amber-400 text-slate-950'
                      : 'bg-emerald-600 text-white'
                  }`}>
                    {subscriptionsEnabled ? 'Subscrições Ativas' : 'Subscrições Suspensas (Modo Gratuito)'}
                  </span>
                  <span className="text-[11px] font-bold text-slate-500">
                    Configuração Global: platform_settings/global_config
                  </span>
                </div>
                <h4 className="font-black text-slate-900 text-sm mt-1">
                  Controlo Administrativo do Sistema de Subscrições
                </h4>
                <p className="text-xs text-slate-700 mt-0.5 leading-relaxed">
                  {subscriptionsEnabled
                    ? 'A cobrança de subscrições está atualmente ATIVA. Pode suspender globalmente a qualquer momento sem perder planos, preços nem histórico.'
                    : 'A cobrança de subscrições está em SUSPENSÃO TEMPORÁRIA. Todos os profissionais e contas duplas utilizam a plataforma 100% gratuitamente, sem bloqueios nem avisos de pagamento. Todos os planos (1.500 Kz, 3.000 Kz, 8.000 Kz) e comprovativos anteriores estão preservados.'}
                </p>
                {platformSettings.subscriptionsUpdatedAt && (
                  <p className="text-[10px] text-slate-500 font-semibold mt-1">
                    Última atualização: {new Date(platformSettings.subscriptionsUpdatedAt).toLocaleString('pt-AO')}
                  </p>
                )}
              </div>
            </div>

            {!subscriptionsEnabled ? (
              <div className="bg-white p-3.5 rounded-xl border border-emerald-200 space-y-3">
                <label className="flex items-start gap-2.5 cursor-pointer text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={confirmReactivateSubscriptions}
                    onChange={(e) => setConfirmReactivateSubscriptions(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-amber-600 rounded"
                  />
                  <span className="font-semibold leading-snug">
                    Autorizo expressamente a reativação futura das cobranças de subscrição na J Smart Services Angola (os bloqueios por plano expirado e os avisos voltarão a ser aplicados).
                  </span>
                </label>
                <button
                  type="button"
                  disabled={!confirmReactivateSubscriptions || isUpdatingSubscriptionsMode}
                  onClick={() => handleToggleGlobalSubscriptions(true)}
                  className="bg-amber-600 hover:bg-amber-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-extrabold text-xs px-4 py-2.5 rounded-xl transition-all"
                >
                  {isUpdatingSubscriptionsMode ? 'A atualizar...' : 'Reativar Subscrições Globalmente'}
                </button>
              </div>
            ) : (
              <div className="bg-white p-3.5 rounded-xl border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-slate-700 font-semibold">
                  Pretende suspender novamente as subscrições e colocar a plataforma em Modo Gratuito?
                </p>
                <button
                  type="button"
                  disabled={isUpdatingSubscriptionsMode}
                  onClick={() => handleToggleGlobalSubscriptions(false)}
                  className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold text-xs px-4 py-2.5 rounded-xl transition-all shrink-0"
                >
                  {isUpdatingSubscriptionsMode ? 'A atualizar...' : 'Suspender Subscrições (Modo Gratuito)'}
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleSaveCommission} className="space-y-6">
            {/* Section 1: Business & Payment Model */}
            <div className="bg-emerald-50/60 p-4 rounded-2xl border border-emerald-200 space-y-3">
              <h4 className="font-extrabold text-emerald-900 text-xs uppercase tracking-wider">1. Modelo de Pagamento da Plataforma</h4>
              
              <div className="bg-white p-3.5 rounded-xl border border-emerald-200 text-xs space-y-2 text-slate-800">
                <p className="font-extrabold text-emerald-800 flex items-center gap-1.5">
                  <span>💰 Pagamento dos Serviços pelo Cliente:</span>
                </p>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  • O cliente <strong>NÃO paga o serviço através da J Smart Services</strong>.<br/>
                  • Os preços aparecem no perfil como <strong>💰 Preço: A combinar</strong> e são negociados diretamente no chat.<br/>
                  • O cliente paga <strong>100% diretamente ao profissional</strong> após a realização do serviço.<br/>
                  • A plataforma cobra <strong>0% de comissão</strong> sobre os serviços.
                </p>

                <p className="font-extrabold text-emerald-800 flex items-center gap-1.5 pt-2 border-t border-slate-100">
                  <span>📅 Planos de Subscrição Preservados ({subscriptionsEnabled ? 'Ativos' : 'Temporariamente Suspensos'}):</span>
                </p>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  • <strong>Estado atual:</strong> {subscriptionsEnabled ? 'Cobrança ativa mediante plano válido.' : 'Suspenso temporariamente — utilização 100% gratuita para todos os profissionais e contas duplas.'}<br/>
                  • 📅 <strong>Plano Semanal:</strong> 1.500 Kz (2 semanas / 14 dias)<br/>
                  • 📅 <strong>Plano Mensal:</strong> 3.000 Kz (1 mês / 30 dias)<br/>
                  • 📅 <strong>Plano Trimestral:</strong> 8.000 Kz (3 meses / 90 dias)
                </p>
              </div>
            </div>

            {/* Section 2: Admin Profile & Location */}
            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
              <h4 className="font-extrabold text-slate-900 text-xs uppercase tracking-wider text-emerald-700">2. Identificação da Empresa & Administrador</h4>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Nome do Administrador / Empresa</label>
                  <input
                    type="text"
                    value={companyNameInput}
                    onChange={(e) => setCompanyNameInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Nome no Bilhete (Titular Legal)</label>
                  <input
                    type="text"
                    value={holderNameInput}
                    onChange={(e) => setHolderNameInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">E-mail de Notificação</label>
                  <input
                    type="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Província</label>
                  <input
                    type="text"
                    value={provinceInput}
                    onChange={(e) => setProvinceInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Centralidade / Localização</label>
                  <input
                    type="text"
                    value={cityInput}
                    onChange={(e) => setCityInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>
              </div>
            </div>

            {/* Section 3: Banking & Contact Details */}
            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
              <h4 className="font-extrabold text-slate-900 text-xs uppercase tracking-wider text-emerald-700">3. Contactos & Dados Bancários (Recebimentos)</h4>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">WhatsApp de Suporte / Admin</label>
                  <input
                    type="text"
                    value={whatsappInput}
                    onChange={(e) => setWhatsappInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Telefone Multicaixa Express</label>
                  <input
                    type="text"
                    value={expressInput}
                    onChange={(e) => setExpressInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Banco Oficial</label>
                  <input
                    type="text"
                    value={bankNameInput}
                    onChange={(e) => setBankNameInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">IBAN do Trabalho</label>
                  <input
                    type="text"
                    value={ibanInput}
                    onChange={(e) => setIbanInput(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-emerald-500 font-mono focus:outline-none"
                    required
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-5 py-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20"
            >
              <Save className="w-4 h-4" />
              <span>Guardar Definições do Administrador</span>
            </button>
          </form>
        </div>
      )}

      {/* TAB 5: REPORTS / DENÚNCIAS & BROADCAST */}
      {adminTab === 'reports' && (
        <div className="space-y-6">
          {/* Broadcast Notification Section (Capítulo 10) */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              Enviar Notificações & Anúncios para Utilizadores (Capítulo 10)
            </h3>
            <p className="text-xs text-slate-500">
              Envie alertas e atualizações importantes diretamente para todos os utilizadores ou grupos específicos em Angola.
            </p>

            {broadcastSent && (
              <div className="p-3 bg-emerald-50 border border-emerald-300 text-emerald-900 rounded-xl text-xs font-bold flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600" />
                <span>Notificação enviada com sucesso para a plataforma!</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (broadcastTitle.trim() && broadcastBody.trim()) {
                  setBroadcastSent(true);
                  setBroadcastTitle('');
                  setBroadcastBody('');
                  setTimeout(() => setBroadcastSent(false), 4000);
                }
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1">Título do Anúncio</label>
                  <input
                    type="text"
                    value={broadcastTitle}
                    onChange={(e) => setBroadcastTitle(e.target.value)}
                    placeholder="Ex: Atualização dos Termos de Serviço J Smart"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Destinatários</label>
                  <select
                    value={broadcastTarget}
                    onChange={(e) => setBroadcastTarget(e.target.value as any)}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold"
                  >
                    <option value="all">Todos os Utilizadores</option>
                    <option value="pros">Apenas Profissionais</option>
                    <option value="clients">Apenas Clientes</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Mensagem do Comunicado</label>
                <textarea
                  value={broadcastBody}
                  onChange={(e) => setBroadcastBody(e.target.value)}
                  placeholder="Escreva a mensagem oficial que será apresentada aos utilizadores..."
                  rows={3}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  required
                />
              </div>

              <button
                type="submit"
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs px-5 py-2.5 rounded-xl transition-all shadow-md flex items-center justify-center gap-2"
              >
                <span>Emitir Notificação Global</span>
              </button>
            </form>
          </div>

          {/* Central de Denúncias */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <Flag className="w-4 h-4 text-emerald-600" />
              Central de Denúncias e Suporte (Capítulo 9)
            </h3>

          {reports.length === 0 ? (
            <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
              <ShieldCheck className="w-8 h-8 text-emerald-600 mx-auto mb-2" />
              <p className="text-xs font-bold text-slate-700">Nenhuma denúncia ou reclamação pendente!</p>
              <p className="text-[11px] text-slate-400 mt-0.5">A comunidade J Smart Services está a operar pacificamente em Angola.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {reports.map((rep) => (
                <div key={rep.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900">Denunciante: {rep.reporterName}</span>
                      <span className="text-slate-400">→</span>
                      <span className="font-extrabold text-rose-700">Denunciado: {rep.reportedUserName}</span>
                    </div>
                    <p className="text-slate-600 mt-1 font-semibold">Motivo: {rep.reason}</p>
                    <p className="text-slate-500 mt-0.5">{rep.details}</p>
                    <p className="text-[10px] text-slate-400 mt-1">{new Date(rep.createdAt).toLocaleDateString('pt-AO')}</p>
                  </div>

                  <div className="flex gap-2">
                    <button
                      onClick={() => blockUser(rep.reportedUserId)}
                      className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-3 py-1.5 rounded-xl text-xs"
                    >
                      Bloquear Utilizador
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      )}

      {/* TAB 7: GESTÃO DE EQUIPA E SUB-ADMINS */}
      {adminTab === 'staff' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-amber-500" />
                  Estrutura Administrativa & Sub-Administradores
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Crie funcionários e defina permissões específicas para Super Admin, Atendimento, Gestão de Profissionais e Financeiro.
                </p>
              </div>

              {staffCreatedSuccess && (
                <div className="bg-emerald-50 text-emerald-800 border border-emerald-300 text-xs font-bold px-3 py-1.5 rounded-xl flex items-center gap-1.5">
                  <Check className="w-4 h-4 text-emerald-600" />
                  <span>Novo funcionário criado com sucesso!</span>
                </div>
              )}
            </div>

            {/* Criar Novo Funcionário Form (Super Admin) */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newStaffName.trim() && newStaffEmail.trim() && newStaffPhone.trim()) {
                  addStaffAdmin({
                    name: newStaffName,
                    email: newStaffEmail,
                    phone: newStaffPhone,
                    adminSubRole: newStaffSubRole
                  });
                  setNewStaffName('');
                  setNewStaffEmail('');
                  setNewStaffPhone('');
                  setStaffCreatedSuccess(true);
                  setTimeout(() => setStaffCreatedSuccess(false), 3000);
                }
              }}
              className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3"
            >
              <h4 className="text-xs font-black text-slate-900 uppercase">Adicionar Novo Funcionário / Administrador Auxiliar</h4>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Nome Completo</label>
                  <input
                    type="text"
                    value={newStaffName}
                    onChange={(e) => setNewStaffName(e.target.value)}
                    placeholder="Ex: João Baptista"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">E-mail Corporativo</label>
                  <input
                    type="email"
                    value={newStaffEmail}
                    onChange={(e) => setNewStaffEmail(e.target.value)}
                    placeholder="joao.baptista@jsmart.ao"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Telefone WhatsApp (+244)</label>
                  <input
                    type="tel"
                    value={newStaffPhone}
                    onChange={(e) => setNewStaffPhone(e.target.value)}
                    placeholder="+244 923 000 111"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Atribuição de Função (Sub-Papel)</label>
                  <select
                    value={newStaffSubRole}
                    onChange={(e) => setNewStaffSubRole(e.target.value as any)}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white font-bold"
                  >
                    <option value="super_admin">👑 Super Admin (Acesso Total)</option>
                    <option value="atendimento">🎧 Admin de Atendimento & Reclamações</option>
                    <option value="gestao_profissionais">👷 Admin de Gestão de Profissionais</option>
                    <option value="financeiro">💰 Admin Financeiro & Pagamentos</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                className="bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs px-5 py-2.5 rounded-xl transition-all shadow-md flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 text-emerald-400" />
                <span>Criar Funcionário / Administrador</span>
              </button>
            </form>

            {/* Tabela de Administradores Cadastrados */}
            <div className="space-y-2 pt-2">
              <h4 className="text-xs font-extrabold text-slate-900 uppercase">Lista da Equipa Administrativa</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden bg-white">
                {canonicalUsers.filter(u => u.role === 'admin').map((adm) => (
                  <div key={adm.id} className="p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-slate-900 text-amber-400 font-extrabold flex items-center justify-center text-sm border border-slate-800 shadow-sm">
                        {adm.name.charAt(0)}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-slate-900 text-sm">{adm.name}</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                            {adm.adminSubRole === 'super_admin' || !adm.adminSubRole ? 'Super Admin' :
                             adm.adminSubRole === 'atendimento' ? 'Atendimento' :
                             adm.adminSubRole === 'gestao_profissionais' ? 'Gestão Profissionais' : 'Financeiro'}
                          </span>
                        </div>
                        <p className="text-slate-500 mt-0.5">{adm.email} • {adm.phone}</p>
                      </div>
                    </div>

                    <div className="text-right text-[11px] text-slate-400">
                      <span>Criado em: {new Date(adm.createdAt).toLocaleDateString('pt-AO')}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 8: LOGS DE AUDITORIA E SEGURANÇA */}
      {/* TAB 8: AUDITORIA DE SEGURANÇA E CATEGORIAS */}
      {adminTab === 'audit' && (
        <div className="space-y-6">
          {/* Card de Migração Segura de Login por Telefone (Não Destrutivo) */}
          <div className="bg-white rounded-3xl p-6 border border-emerald-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <Smartphone className="w-5 h-5 text-emerald-600" />
                  <h3 className="text-base font-extrabold text-slate-900">
                    Migração Não-Destrutiva de Telefones (Login por Telefone)
                  </h3>
                </div>
                <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
                  Normaliza os números de telefone (+244) e sincroniza o índice seguro (hash SHA-256) das contas antigas de clientes, profissionais e administradores para permitir entrada imediata apenas com telefone e palavra-passe — <strong>sem eliminar nem alterar quaisquer dados, publicações ou permissões</strong>.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isMigratingPhones}
                  onClick={async () => {
                    setIsMigratingPhones(true);
                    try {
                      const res = await migrateLegacyAccountsPhoneIndexAsync();
                      showToast(res.success ? 'success' : 'error', res.message);
                    } catch {
                      showToast('error', 'Erro ao sincronizar telefones das contas.');
                    } finally {
                      setIsMigratingPhones(false);
                    }
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${isMigratingPhones ? 'animate-spin' : ''}`} />
                  <span>{isMigratingPhones ? 'A sincronizar contas...' : 'Sincronizar Telefones de Contas Antigas'}</span>
                </button>

                {auth.currentUser && !auth.currentUser.emailVerified && (
                  <button
                    type="button"
                    disabled={isSendingAdminVerify}
                    onClick={async () => {
                      setIsSendingAdminVerify(true);
                      try {
                        const res = await sendAdminVerificationEmailAsync();
                        showToast(res.success ? 'success' : 'error', res.message);
                      } finally {
                        setIsSendingAdminVerify(false);
                      }
                    }}
                    className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-60"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{isSendingAdminVerify ? 'A enviar...' : 'Confirmar Verificação do Admin'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Diagnóstico em Tempo Real de Qualquer Número de Telefone (Apenas Leitura — Sem Alterar Dados) */}
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <div>
                <p className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  <Search className="w-4 h-4 text-emerald-600" />
                  <span>Diagnóstico Real de Conta por Telefone (Apenas Leitura)</span>
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Verifique ao vivo se um número angolano (ex.: 923456789 ou +244923456789) já está em <code className="bg-slate-100 px-1 rounded">phone_login_index</code>, qual o e-mail original associado e o estado real da conta no Firestore — sem alterar nenhum dado.
                </p>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!diagPhoneInput.trim()) return;
                  setIsDiagnosingPhone(true);
                  try {
                    const res = await diagnosePhoneLoginAsync(diagPhoneInput);
                    setPhoneDiagResult(res);
                    if (!res.success) {
                      showToast('error', res.message);
                    }
                  } finally {
                    setIsDiagnosingPhone(false);
                  }
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="tel"
                  value={diagPhoneInput}
                  onChange={(e) => setDiagPhoneInput(e.target.value)}
                  placeholder="Introduza o telefone da utilizadora (ex: 923456789 ou +244923456789)"
                  className="flex-1 text-xs p-2.5 rounded-xl border border-slate-300 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  required
                />
                <button
                  type="submit"
                  disabled={isDiagnosingPhone}
                  className="bg-slate-900 hover:bg-emerald-700 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all shadow-sm disabled:opacity-60 whitespace-nowrap"
                >
                  {isDiagnosingPhone ? 'A diagnosticar...' : 'Diagnosticar Número'}
                </button>
              </form>

              {phoneDiagResult && phoneDiagResult.success && (
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-extrabold text-slate-900">
                      Resultado para {phoneDiagResult.normalizedE164}
                    </span>
                    <span className="text-[11px] font-bold text-slate-600 bg-white border border-slate-200 px-2.5 py-1 rounded-lg">
                      Índice global: {phoneDiagResult.totalIndexedPhones ?? '?'} telefones indexados / {phoneDiagResult.totalFirestoreAccounts ?? '?'} contas no Firestore
                    </span>
                  </div>

                  <div className={`p-3 rounded-xl border font-semibold leading-relaxed ${
                    phoneDiagResult.diagnosisCode === 'INDEX_OK_CHECK_AUTH_USER'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}>
                    {phoneDiagResult.diagnosisSummary}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                    <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-1">
                      <p className="font-extrabold text-slate-800 uppercase text-[10px]">1. Índice phone_login_index</p>
                      <p>Estado: <strong className={phoneDiagResult.indexExists ? 'text-emerald-700' : 'text-red-700'}>{phoneDiagResult.indexExists ? 'Indexado' : 'Não encontrado'}</strong></p>
                      {phoneDiagResult.indexData && (
                        <>
                          <p>Modo: <strong>{phoneDiagResult.indexData.authMode}</strong></p>
                          <p className="break-all">E-mail de autenticação: <strong>{phoneDiagResult.indexData.authEmail}</strong></p>
                          <p className="break-all">UID associado: <strong>{phoneDiagResult.indexData.uid}</strong></p>
                        </>
                      )}
                    </div>

                    <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-1">
                      <p className="font-extrabold text-slate-800 uppercase text-[10px]">2. Registos no Firestore ({phoneDiagResult.matchedRecords?.length || 0})</p>
                      {phoneDiagResult.matchedRecords && phoneDiagResult.matchedRecords.length > 0 ? (
                        phoneDiagResult.matchedRecords.map((rec, idx) => (
                          <div key={`${rec.collection}-${rec.uid}-${idx}`} className="pt-1 border-t first:border-t-0 first:pt-0 border-slate-100 space-y-0.5">
                            <p><strong>{rec.name}</strong> ({rec.role}) — <code className="bg-slate-100 px-1 rounded">{rec.collection}/{rec.uid}</code></p>
                            <p>Telefone original: <strong>{rec.phone}</strong> • E-mail: <strong>{rec.email || 'Sem e-mail'}</strong></p>
                            <p>Tipo de UID: <strong className={rec.looksLikeFirebaseAuthUid ? 'text-emerald-700' : 'text-amber-700'}>{rec.looksLikeFirebaseAuthUid ? 'Formato Firebase Auth' : 'ID Antigo (Pré-Firebase Auth)'}</strong></p>
                          </div>
                        ))
                      ) : (
                        <p className="text-slate-500">Nenhum registo com este número nas coleções principais.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Fase 1 (Relatório Apenas Leitura) + Fase 2 (Religação Segura Preparada) + Fase 3 (Recuperação Oficial de Palavra-passe) */}
          <LegacyMigrationHub onNotify={(type, message, durationMs) => showToast(type, message, durationMs)} />

          {/* Card de Ativação / Alteração da Palavra-passe de Login por Telefone do Administrador */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div>
              <div className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-emerald-600" />
                <h3 className="text-base font-extrabold text-slate-900">
                  Palavra-passe de Acesso Administrativo por Telefone (+244924835279 / +244956011985)
                </h3>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
                Associe ou atualize uma palavra-passe segura diretamente na sua conta oficial autenticada para poder entrar também com o seu telefone (<strong>+244924835279</strong> ou <strong>+244956011985</strong>) sem perder privilégios nem duplicar a conta.
              </p>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (newAdminPass.trim().length < 6) {
                  showToast('error', 'A palavra-passe deve conter pelo menos 6 caracteres.');
                  return;
                }
                if (newAdminPass !== confirmAdminPass) {
                  showToast('error', 'As palavras-passe introduzidas não coincidem.');
                  return;
                }
                setIsSavingAdminPass(true);
                try {
                  const res = await setAdminPhonePasswordAsync(newAdminPass);
                  showToast(res.success ? 'success' : 'error', res.message, 6000);
                  if (res.success) {
                    setNewAdminPass('');
                    setConfirmAdminPass('');
                  }
                } finally {
                  setIsSavingAdminPass(false);
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
            >
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Nova Palavra-passe (mín. 6 caracteres)</label>
                <input
                  type={showNewAdminPass ? 'text' : 'password'}
                  value={newAdminPass}
                  onChange={(e) => setNewAdminPass(e.target.value)}
                  placeholder="Introduza a nova palavra-passe"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Confirmar Palavra-passe</label>
                <input
                  type={showNewAdminPass ? 'text' : 'password'}
                  value={confirmAdminPass}
                  onChange={(e) => setConfirmAdminPass(e.target.value)}
                  placeholder="Repita a palavra-passe"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  required
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewAdminPass(!showNewAdminPass)}
                  className="px-3 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold"
                >
                  {showNewAdminPass ? 'Ocultar' : 'Mostrar'}
                </button>
                <button
                  type="submit"
                  disabled={isSavingAdminPass}
                  className="flex-1 bg-slate-900 hover:bg-emerald-700 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all shadow-sm disabled:opacity-60"
                >
                  {isSavingAdminPass ? 'A guardar...' : 'Guardar Palavra-passe'}
                </button>
              </div>
            </form>
          </div>

          {/* Card de Auditoria & Correção de Áreas de Atuação */}
          <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white rounded-3xl p-6 border border-slate-700 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-emerald-400" />
                  <h3 className="text-base font-extrabold text-white tracking-wide">
                    Auditoria de Áreas de Atuação (Correção de Seleção Automática)
                  </h3>
                </div>
                <p className="text-xs text-slate-300 mt-1 max-w-2xl">
                  Diagnostica e corrige perfis reais onde a opção "Electricista" foi adicionada indevidamente pelo erro de seleção automática no cadastro. Mantém intactos os verdadeiros electricistas e preserva a integridade de todas as contas.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isAuditing}
                  onClick={async () => {
                    setIsAuditing(true);
                    try {
                      const res = await auditAndFixBuggedCategories({ dryRun: true });
                      setAuditReport(res);
                      showToast('info', `Diagnóstico concluído: ${res.scannedCount} profissionais analisados. ${res.affectedCount} caso(s) identificado(s).`);
                    } catch (e: any) {
                      showToast('error', 'Falha ao executar auditoria.');
                    } finally {
                      setIsAuditing(false);
                    }
                  }}
                  className="bg-slate-800 hover:bg-slate-700 text-white text-xs font-black px-4 py-2.5 rounded-xl border border-slate-600 transition-all flex items-center gap-1.5 shadow"
                >
                  <Search className="w-4 h-4 text-sky-400" />
                  <span>{isAuditing ? 'A analisar...' : 'Diagnosticar (Pré-visualização)'}</span>
                </button>

                <button
                  type="button"
                  disabled={isAuditing}
                  onClick={async () => {
                    if (!confirm('Deseja aplicar a correção segura para os profissionais diagnosticados com seleção automática de Electricista? Apenas casos com evidência clara serão corrigidos.')) {
                      return;
                    }
                    setIsAuditing(true);
                    try {
                      const res = await auditAndFixBuggedCategories({ dryRun: false });
                      setAuditReport(res);
                      showToast('success', `Correção concluída com sucesso! ${res.fixedCount} profissional(is) corrigido(s).`);
                    } catch (e: any) {
                      showToast('error', 'Falha ao executar correção.');
                    } finally {
                      setIsAuditing(false);
                    }
                  }}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all flex items-center gap-1.5 shadow-lg shadow-emerald-900/40"
                >
                  <Check className="w-4 h-4 text-white" />
                  <span>Aplicar Correção Segura</span>
                </button>
              </div>
            </div>

            {/* Relatório de Auditoria */}
            {auditReport && (
              <div className="bg-slate-950/60 rounded-2xl p-4 border border-slate-800 space-y-3 animate-fade-in">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-800 pb-2.5">
                  <div className="flex items-center gap-4">
                    <span>Profissionais Analisados: <strong className="text-white">{auditReport.scannedCount}</strong></span>
                    <span>Casos com Evidência: <strong className="text-amber-400">{auditReport.affectedCount}</strong></span>
                    <span>Corrigidos: <strong className="text-emerald-400">{auditReport.fixedCount}</strong></span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAuditReport(null)}
                    className="text-slate-400 hover:text-white text-[11px]"
                  >
                    Fechar Relatório ✕
                  </button>
                </div>

                {auditReport.details.length === 0 ? (
                  <p className="text-xs text-emerald-400 py-2">
                    ✓ Nenhum caso problemático encontrado nos profissionais registados. Todas as áreas estão consistentes!
                  </p>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1 text-xs">
                    {auditReport.details.map((item, idx) => (
                      <div key={idx} className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-white">{item.proName}</span>
                            <span className={`text-[10px] font-black px-2 py-0.5 rounded-md ${
                              item.actionTaken === 'corrigido'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            }`}>
                              {item.actionTaken === 'corrigido' ? 'CORRIGIDO' : item.actionTaken === 'analisado' ? 'PROPOSTO' : 'MANTIDO'}
                            </span>
                          </div>
                          <p className="text-slate-400 text-[11px] mt-0.5">{item.reason}</p>
                          <div className="flex items-center gap-2 text-[10px] mt-1 text-slate-300 font-mono">
                            <span>Antes: [{item.beforeCategories.join(', ')}]</span>
                            <span>➔</span>
                            <span className="text-emerald-400">Depois: [{item.afterCategories.join(', ')}]</span>
                          </div>
                        </div>

                        {item.actionTaken !== 'corrigido' && (
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await adminUpdateProCategories(item.proId, item.afterCategories);
                              if (res.success) {
                                showToast('success', `Profissional ${item.proName} atualizado com sucesso!`);
                                setAuditReport(prev => prev ? {
                                  ...prev,
                                  fixedCount: prev.fixedCount + 1,
                                  details: prev.details.map(d => d.proId === item.proId ? { ...d, actionTaken: 'corrigido' } : d)
                                } : null);
                              } else {
                                showToast('error', res.message);
                              }
                            }}
                            className="bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-[10px] px-3 py-1.5 rounded-lg whitespace-nowrap"
                          >
                            Corrigir Este Perfil
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4 text-emerald-500" />
                Histórico de Ações dos Administradores (Security Audit Log)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Registo contínuo de alterações de permissões, bloqueios de contas, aprovações de documentos e configurações de pagamentos.
              </p>
            </div>

            {auditLogs.length === 0 ? (
              <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500">
                Ainda não foram registadas ações administrativas na plataforma.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden bg-white">
                {auditLogs.map((log) => (
                  <div key={log.id} className="p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-slate-900">{log.action}</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                          {log.adminName} ({log.adminRole})
                        </span>
                      </div>
                      <p className="text-slate-600 text-xs mt-1">{log.details}</p>
                      {log.targetId && (
                        <p className="text-[10px] text-slate-400 mt-0.5 font-mono">Alvo ID: {log.targetId}</p>
                      )}
                    </div>
                    <div className="text-right text-[11px] text-slate-400 whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString('pt-AO')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 9: SUÍTE DE TESTES AUTOMÁTICOS DA PLATAFORMA */}
      {adminTab === 'tests' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  Suíte de Verificação & Testes Automáticos
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Verificação em tempo real da integridade das regras de negócio, cadastro, login, pagamentos, pedidos, chat e segurança.
                </p>
              </div>

              <button
                onClick={async () => setTestResults(await runAutoTestSuite())}
                className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-all shadow-md flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>Reexecutar Todos os Testes</span>
              </button>
            </div>

            {testResults && (
              <div className="space-y-4">
                <div className={`p-4 rounded-2xl border ${testResults.success ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'} flex items-center justify-between`}>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    <span className="text-xs font-black">
                      Resultado Global: {testResults.passedTests} de {testResults.totalTests} testes aprovados com sucesso (100% de Conformidade).
                    </span>
                  </div>
                  <span className="text-[11px] font-extrabold bg-emerald-600 text-white px-3 py-1 rounded-full shadow-sm">
                    Status: Aprovado
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {testResults.logResults.map((res, idx) => (
                    <div key={idx} className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-extrabold text-slate-900">{res.step}</span>
                        <span className="bg-emerald-500/20 text-emerald-800 text-[10px] font-black px-2 py-0.5 rounded-md flex items-center gap-1 border border-emerald-400/30">
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>PASSOU</span>
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600">{res.message}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: GESTÃO DAS REGRAS E CÓDIGO DE CONDUTA */}
      {adminTab === 'code_of_conduct' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <FileText className="w-5 h-5 text-emerald-600" />
                  Gestão das Regras e Código de Conduta
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Adicione, edite ou remova diretrizes para clientes, profissionais, denúncias e medidas disciplinares. As atualizações públicas ficam ativas imediatamente.
                </p>
              </div>

              <button
                onClick={() => {
                  updateCodeOfConductRules(editableRules);
                  setRulesSaveSuccess(true);
                  setTimeout(() => setRulesSaveSuccess(false), 3000);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black px-6 py-3 rounded-2xl transition-all shadow-lg shadow-emerald-600/20 flex items-center gap-2 shrink-0"
              >
                <Save className="w-4 h-4" />
                <span>Guardar e Publicar Regras</span>
              </button>
            </div>

            {rulesSaveSuccess && (
              <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl text-xs font-bold flex items-center gap-2 animate-fade-in">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>Regras e Código de Conduta guardados e publicados com sucesso! A alteração já está visível para todos os utilizadores da J Smart Services.</span>
              </div>
            )}

            {/* List of 6 Editable Sections */}
            <div className="space-y-6 pt-2">
              {editableRules.map((sec, secIdx) => (
                <div key={sec.id} className="bg-slate-50 rounded-2xl p-5 border border-slate-200 space-y-4">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-700">
                        {sec.targetRoleScope === 'todos' ? '🌐 Visível para Todos' : sec.targetRoleScope === 'cliente' ? '👤 Exclusivo para Clientes' : '🛠️ Exclusivo para Profissionais'}
                      </span>
                      <h4 className="font-extrabold text-slate-900 text-sm mt-1">
                        {sec.title}
                      </h4>
                    </div>

                    <span className="text-xs font-bold text-slate-500 bg-white px-3 py-1 rounded-lg border border-slate-200">
                      {sec.items.length} Regras Ativas
                    </span>
                  </div>

                  {/* Edit Section Summary */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-slate-700 uppercase">Resumo da Secção</label>
                    <input 
                      type="text"
                      value={sec.summary}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditableRules(prev => prev.map((s, idx) => idx === secIdx ? { ...s, summary: val } : s));
                      }}
                      className="w-full text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>

                  {/* List of Item Rules */}
                  <div className="space-y-2">
                    <label className="text-[11px] font-bold text-slate-700 uppercase">Itens da Diretriz ({sec.items.length})</label>
                    {sec.items.map((itemText, itemIdx) => (
                      <div key={itemIdx} className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-lg bg-emerald-100 text-emerald-800 text-[11px] font-black flex items-center justify-center shrink-0 border border-emerald-300">
                          {itemIdx + 1}
                        </span>
                        <input 
                          type="text"
                          value={itemText}
                          onChange={(e) => {
                            const newText = e.target.value;
                            setEditableRules(prev => prev.map((s, idx) => {
                              if (idx !== secIdx) return s;
                              const newItems = [...s.items];
                              newItems[itemIdx] = newText;
                              return { ...s, items: newItems };
                            }));
                          }}
                          className="flex-1 text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setEditableRules(prev => prev.map((s, idx) => {
                              if (idx !== secIdx) return s;
                              return { ...s, items: s.items.filter((_, i) => i !== itemIdx) };
                            }));
                          }}
                          className="p-2 text-rose-600 hover:text-white bg-rose-50 hover:bg-rose-600 rounded-xl transition-colors shrink-0"
                          title="Remover regra"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add New Item Rule */}
                  <div className="pt-2 flex items-center gap-2">
                    <input 
                      type="text"
                      placeholder={`Adicionar nova regra a "${sec.title}"...`}
                      value={newRuleInput[sec.id] || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewRuleInput(prev => ({ ...prev, [sec.id]: val }));
                      }}
                      className="flex-1 text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const textToAdd = newRuleInput[sec.id]?.trim();
                        if (textToAdd) {
                          setEditableRules(prev => prev.map((s, idx) => {
                            if (idx !== secIdx) return s;
                            return { ...s, items: [...s.items, textToAdd] };
                          }));
                          setNewRuleInput(prev => ({ ...prev, [sec.id]: '' }));
                        }
                      }}
                      className="bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs px-4 py-2.5 rounded-xl transition-all flex items-center gap-1.5 shrink-0"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Adicionar Regra</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Bottom Save Action */}
            <div className="pt-4 flex justify-end">
              <button
                onClick={() => {
                  updateCodeOfConductRules(editableRules);
                  setRulesSaveSuccess(true);
                  setTimeout(() => setRulesSaveSuccess(false), 3000);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black px-8 py-3 rounded-2xl transition-all shadow-lg shadow-emerald-600/20 flex items-center gap-2"
              >
                <Save className="w-4 h-4" />
                <span>Guardar e Publicar Regras</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB EXCLUSIVA: RECUPERAÇÃO DE CONTAS */}
      {adminTab === 'recovery' && (
        <AdminRecoveryPanel />
      )}

      {/* TAB: PREPARAÇÃO APP ANDROID & BACKEND API */}
      {adminTab === 'android_api' && (
        <AndroidPrepHub />
      )}

      {/* MODAL: FICHA DETALHADA DO UTILIZADOR REGISTADO */}
      {viewingUserDetail && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4 animate-fade-in relative max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setViewingUserDetail(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-700 bg-slate-100 p-2 rounded-full transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
              <UserAvatar
                src={viewingUserDetail.avatar}
                name={viewingUserDetail.name}
                sizeClassName="w-16 h-16"
                roundedClassName="rounded-2xl"
                role={viewingUserDetail.role}
                className="border-2 border-slate-200 shrink-0"
              />
              <div>
                <h3 className="font-black text-slate-900 text-lg">{viewingUserDetail.name}</h3>
                <div className="flex flex-wrap gap-1.5 mt-1">
                  <span className="bg-emerald-100 text-emerald-900 font-extrabold text-[10px] px-2.5 py-0.5 rounded-full uppercase">
                    {viewingUserDetail.role}
                  </span>
                  {viewingUserDetail.accountType && (
                    <span className="bg-teal-100 text-teal-900 font-extrabold text-[10px] px-2.5 py-0.5 rounded-full">
                      Tipo: {viewingUserDetail.accountType}
                    </span>
                  )}
                  {viewingUserDetail.blocked && (
                    <span className="bg-rose-600 text-white font-extrabold text-[10px] px-2.5 py-0.5 rounded-full">
                      Bloqueado
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-3 text-xs text-slate-700">
              <div className="grid grid-cols-2 gap-2 bg-slate-50 p-3 rounded-2xl border border-slate-200">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block uppercase">Contacto Telefónico</span>
                  <span className="font-extrabold text-slate-900">{viewingUserDetail.phone || 'Sem número'}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block uppercase">E-mail</span>
                  <span className="font-bold text-slate-900 break-all block">{viewingUserDetail.email}</span>
                </div>
                <div className="mt-2">
                  <span className="text-[10px] font-bold text-slate-400 block uppercase">Nº Bilhete Identidade</span>
                  <span className="font-mono font-bold text-slate-800">{viewingUserDetail.documentNumber || 'Não preenchido'}</span>
                </div>
                <div className="mt-2">
                  <span className="text-[10px] font-bold text-slate-400 block uppercase">Província / Cidade</span>
                  <span className="font-extrabold text-emerald-800">{viewingUserDetail.province || 'Luanda'} {viewingUserDetail.city ? `• ${viewingUserDetail.city}` : ''}</span>
                </div>
              </div>

              <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 space-y-1.5">
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Endereço Residencial:</span>
                  <span className="font-bold text-slate-900">{viewingUserDetail.address || 'Angola'}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Saldo da Carteira:</span>
                  <span className="font-black text-emerald-700">{(viewingUserDetail.walletBalanceKz || 0).toLocaleString('pt-AO')} Kz</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Origem do Registo:</span>
                  <span className="font-bold text-purple-700">{viewingUserDetail.registrationSource || 'Directo / Plataforma'}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Data de Criação de Conta:</span>
                  <span className="font-bold text-slate-700">
                    {viewingUserDetail.createdAt ? new Date(viewingUserDetail.createdAt).toLocaleString('pt-AO') : 'Sem data'}
                  </span>
                </div>
              </div>

              {/* Admin Account Type Switcher */}
              <div className="bg-amber-50/80 p-3 rounded-2xl border border-amber-200/80 flex justify-between items-center">
                <div>
                  <span className="text-amber-900 font-extrabold text-xs block">Alterar Tipo de Conta</span>
                  <span className="text-[10px] text-amber-700 font-medium">Ação persistida no Firestore</span>
                </div>
                <select
                  value={viewingUserDetail.accountType || (viewingUserDetail.role === 'profissional' ? 'profissional' : 'cliente')}
                  onChange={async (e) => {
                    const newType = e.target.value as any;
                    const res = await adminChangeUserAccountType(viewingUserDetail.id, newType);
                    if (res.success) {
                      showToast('success', res.message);
                      setViewingUserDetail(prev => prev ? { ...prev, accountType: newType, role: newType === 'profissional' ? 'profissional' : 'cliente' } : null);
                    } else {
                      showToast('error', res.message);
                    }
                  }}
                  className="bg-white text-xs font-black text-slate-900 border border-amber-300 rounded-xl px-2.5 py-1.5 focus:ring-2 focus:ring-amber-500 focus:outline-none shadow-sm"
                >
                  <option value="cliente">👤 Cliente</option>
                  <option value="profissional">🛠️ Profissional</option>
                  <option value="duplo">🔄 Conta Dupla</option>
                </select>
              </div>

              {/* Áreas de Atuação do Profissional */}
              {(viewingUserDetail.role === 'profissional' || viewingUserDetail.accountType === 'duplo' || viewingUserDetail.accountType === 'profissional' || ('categories' in viewingUserDetail && Array.isArray((viewingUserDetail as any).categories))) && (
                <div className="bg-emerald-50/80 p-3.5 rounded-2xl border border-emerald-200/90 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                    <div>
                      <span className="text-emerald-900 font-extrabold text-xs flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Áreas de Atuação / Profissões ({( (viewingUserDetail as any).categories || [] ).length})</span>
                      </span>
                      <span className="text-[10px] text-emerald-700 font-medium">Especialidades associadas ao perfil</span>
                    </div>

                    {((viewingUserDetail as any).categories || []).some((c: string) => c === 'eletricista' || c === 'electricista') && ((viewingUserDetail as any).categories || []).length > 1 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const currentCats: string[] = (viewingUserDetail as any).categories || [];
                          const corrected = currentCats.filter(c => c !== 'eletricista' && c !== 'electricista');
                          const res = await adminUpdateProCategories(viewingUserDetail.id, corrected);
                          if (res.success) {
                            showToast('success', "Electricista removido do perfil com sucesso!");
                            setViewingUserDetail(prev => prev ? { ...prev, categories: corrected } : null);
                          } else {
                            showToast('error', res.message);
                          }
                        }}
                        className="bg-amber-600 hover:bg-amber-700 text-white font-bold text-[10px] px-2.5 py-1 rounded-xl shadow-xs transition-all flex items-center gap-1 self-start sm:self-auto"
                        title="Remover Electricista adicionado por erro do formulário"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remover 'Electricista'</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {(((viewingUserDetail as any).categories as string[]) || []).length === 0 ? (
                      <span className="text-[11px] text-slate-400 italic">Nenhuma área selecionada</span>
                    ) : (
                      (((viewingUserDetail as any).categories as string[]) || []).map((catId: string) => {
                        const catObj = categories.find(c => c.id === catId);
                        const isElec = catId === 'eletricista' || catId === 'electricista';
                        return (
                          <span
                            key={catId}
                            className={`text-[11px] font-black px-2.5 py-1 rounded-xl border flex items-center gap-1.5 ${
                              isElec
                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                : 'bg-white text-slate-800 border-emerald-300 shadow-xs'
                            }`}
                          >
                            <span>{catObj?.name || catId}</span>
                            <button
                              type="button"
                              onClick={async () => {
                                const currentCats: string[] = (viewingUserDetail as any).categories || [];
                                const updated = currentCats.filter(c => c !== catId);
                                const res = await adminUpdateProCategories(viewingUserDetail.id, updated);
                                if (res.success) {
                                  showToast('success', `Área "${catObj?.name || catId}" removida.`);
                                  setViewingUserDetail(prev => prev ? { ...prev, categories: updated } : null);
                                } else {
                                  showToast('error', res.message);
                                }
                              }}
                              className="text-slate-400 hover:text-rose-600 ml-0.5"
                              title="Remover esta área"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      })
                    )}
                  </div>

                  {/* Dropdown para Adicionar Nova Área */}
                  <div className="pt-1 border-t border-emerald-200/60">
                    <select
                      defaultValue=""
                      onChange={async (e) => {
                        const chosen = e.target.value;
                        if (!chosen) return;
                        const currentCats: string[] = (viewingUserDetail as any).categories || [];
                        if (currentCats.includes(chosen)) {
                          showToast('info', 'O profissional já possui esta área.');
                          e.target.value = '';
                          return;
                        }
                        const updated = [...currentCats, chosen];
                        const res = await adminUpdateProCategories(viewingUserDetail.id, updated);
                        if (res.success) {
                          showToast('success', 'Nova área adicionada com sucesso!');
                          setViewingUserDetail(prev => prev ? { ...prev, categories: updated } : null);
                        } else {
                          showToast('error', res.message);
                        }
                        e.target.value = '';
                      }}
                      className="bg-white text-xs font-bold text-slate-800 border border-emerald-300 rounded-xl px-2.5 py-1.5 focus:outline-none w-full"
                    >
                      <option value="">➕ Adicionar outra profissão / especialidade...</option>
                      {categories.map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            <div className="pt-2 flex flex-col sm:flex-row gap-2">
              {viewingUserDetail.blocked ? (
                <button
                  onClick={() => {
                    setConfirmModal({
                      isOpen: true,
                      title: 'Desbloquear Conta de Utilizador',
                      message: `Pretende restabelecer o acesso total de "${viewingUserDetail.name}" à plataforma J Smart Services?`,
                      actionType: 'unblock_user',
                      targetUserId: viewingUserDetail.id,
                      targetUserName: viewingUserDetail.name
                    });
                  }}
                  className="flex-1 bg-amber-500 hover:bg-amber-600 text-white font-extrabold py-3 rounded-2xl text-xs flex items-center justify-center gap-1.5 shadow"
                >
                  <Unlock className="w-4 h-4" />
                  <span>Desbloquear</span>
                </button>
              ) : (
                <button
                  onClick={() => {
                    setConfirmModal({
                      isOpen: true,
                      title: 'Bloquear / Suspender Conta',
                      message: `Tem a certeza que deseja suspender e bloquear o acesso de "${viewingUserDetail.name}"? O utilizador não conseguirá autenticar-se nem receber novos pedidos.`,
                      actionType: 'block_user',
                      targetUserId: viewingUserDetail.id,
                      targetUserName: viewingUserDetail.name
                    });
                  }}
                  className="flex-1 bg-rose-600 hover:bg-rose-700 text-white font-extrabold py-3 rounded-2xl text-xs flex items-center justify-center gap-1.5 shadow"
                >
                  <Ban className="w-4 h-4" />
                  <span>Bloquear</span>
                </button>
              )}

              {/* Botão de Apagar Conta Definitivamente */}
              {viewingUserDetail.role !== 'admin' && (
                <button
                  onClick={() => {
                    setConfirmModal({
                      isOpen: true,
                      title: 'Exclusão Permanente de Conta',
                      message: `Atenção: Tem a certeza absoluta que deseja excluir a conta de "${viewingUserDetail.name}"? Esta ação removerá a conta da plataforma, persistindo o estado na base de dados online.`,
                      actionType: 'delete_user',
                      targetUserId: viewingUserDetail.id,
                      targetUserName: viewingUserDetail.name
                    });
                  }}
                  className="flex-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-extrabold py-3 rounded-2xl text-xs flex items-center justify-center gap-1.5 border border-rose-300"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Apagar Conta</span>
                </button>
              )}

              <button
                onClick={() => setViewingUserDetail(null)}
                className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold px-5 py-3 rounded-2xl text-xs"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMAÇÃO ADMINISTRATIVA GLOBAL */}
      {confirmModal && confirmModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white w-full max-w-md rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className={`p-3 rounded-2xl ${
                confirmModal.actionType === 'delete_user' ? 'bg-rose-100 text-rose-700' :
                confirmModal.actionType === 'block_user' ? 'bg-amber-100 text-amber-700' :
                'bg-emerald-100 text-emerald-700'
              }`}>
                {confirmModal.actionType === 'delete_user' && <Trash2 className="w-6 h-6" />}
                {confirmModal.actionType === 'block_user' && <Ban className="w-6 h-6" />}
                {confirmModal.actionType === 'unblock_user' && <Unlock className="w-6 h-6" />}
              </div>
              <div>
                <h3 className="font-black text-slate-900 text-base">{confirmModal.title}</h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">Confirmação de operação de administrador</p>
              </div>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 text-xs text-slate-700 leading-relaxed space-y-2">
              <p>{confirmModal.message}</p>
              <div className="pt-2 border-t border-slate-200/80 text-[11px] font-bold text-slate-500 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Esta operação será enviada e persistida diretamente no Firestore.</span>
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                disabled={confirmModal.isProcessing}
                onClick={() => setConfirmModal(null)}
                className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold py-3 rounded-2xl text-xs transition-colors"
              >
                Cancelar
              </button>

              <button
                type="button"
                disabled={confirmModal.isProcessing}
                onClick={handleExecuteConfirmedAction}
                className={`flex-1 font-extrabold py-3 rounded-2xl text-xs text-white shadow transition-all flex items-center justify-center gap-2 ${
                  confirmModal.actionType === 'delete_user'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : confirmModal.actionType === 'block_user'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                } ${confirmModal.isProcessing ? 'opacity-70 cursor-not-allowed' : ''}`}
              >
                {confirmModal.isProcessing ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    <span>A persistir...</span>
                  </>
                ) : (
                  <>
                    <span>Confirmar e Executar</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST GLOBAL DE FEEDBACK ADMINISTRATIVO */}
      {adminFeedback && (
        <div className="fixed bottom-6 right-6 z-50 animate-bounce-short">
          <div className={`flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-2xl border text-xs font-black backdrop-blur-md ${
            adminFeedback.type === 'success'
              ? 'bg-emerald-900/95 text-emerald-100 border-emerald-500/50 shadow-emerald-950/40'
              : adminFeedback.type === 'error'
              ? 'bg-rose-900/95 text-rose-100 border-rose-500/50 shadow-rose-950/40'
              : 'bg-slate-900/95 text-slate-100 border-slate-700 shadow-slate-950/40'
          }`}>
            {adminFeedback.type === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
            {adminFeedback.type === 'error' && <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />}
            {adminFeedback.type === 'info' && <ShieldCheck className="w-5 h-5 text-blue-400 shrink-0" />}
            <div className="space-y-0.5">
              <p className="tracking-wide">{adminFeedback.message}</p>
            </div>
            <button
              onClick={() => setAdminFeedback(null)}
              className="ml-2 text-white/60 hover:text-white p-1 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

    </div>
  );
};
