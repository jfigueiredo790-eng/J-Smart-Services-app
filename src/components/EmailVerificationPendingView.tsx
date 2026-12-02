import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { BrandLogo } from './BrandLogo';
import { maskGmailForDisplay } from '../utils/gmailRegistrationUtils';
import {
  MailCheck,
  RefreshCw,
  Send,
  LogOut,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Phone,
  Clock
} from 'lucide-react';

export const EmailVerificationPendingView: React.FC = () => {
  const {
    pendingEmailVerificationUser,
    checkAndFinalizeEmailVerificationAsync,
    resendVerificationEmailAsync,
    logoutPendingVerificationAsync
  } = useApp();

  const [isChecking, setIsChecking] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [feedbackError, setFeedbackError] = useState('');
  const [feedbackSuccess, setFeedbackSuccess] = useState('');

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  if (!pendingEmailVerificationUser) return null;

  const maskedGmail = maskGmailForDisplay(pendingEmailVerificationUser.email);

  const handleCheckConfirmed = async () => {
    setFeedbackError('');
    setFeedbackSuccess('');
    setIsChecking(true);
    try {
      const res = await checkAndFinalizeEmailVerificationAsync();
      if (res.success) {
        setFeedbackSuccess(res.message);
      } else {
        setFeedbackError(res.message);
      }
    } finally {
      setIsChecking(false);
    }
  };

  const handleResend = async () => {
    setFeedbackError('');
    setFeedbackSuccess('');
    setIsResending(true);
    try {
      const res = await resendVerificationEmailAsync();
      if (res.retryAfterSeconds && res.retryAfterSeconds > 0) {
        setCooldownSeconds(res.retryAfterSeconds);
      }
      if (res.success) {
        setCooldownSeconds(60);
        setFeedbackSuccess(res.message);
      } else {
        setFeedbackError(res.message);
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleLogout = async () => {
    setFeedbackError('');
    await logoutPendingVerificationAsync();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Header */}
        <div className="bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 p-6 text-white text-center space-y-3">
          <div className="flex justify-center">
            <BrandLogo size="sm" />
          </div>
          <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300">
            <MailCheck className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold leading-tight">Confirme o seu Gmail</h1>
            <p className="text-xs text-slate-300 mt-1">
              Falta apenas um passo para ativar a sua conta na J Smart Services Angola.
            </p>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 font-semibold">Gmail enviado:</span>
              <span className="font-extrabold text-slate-900 break-all text-right">{maskedGmail}</span>
            </div>
            {pendingEmailVerificationUser.phone && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                <span className="text-slate-500 font-semibold flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-emerald-600" />
                  Telefone de acesso:
                </span>
                <span className="font-extrabold text-emerald-800">{pendingEmailVerificationUser.phone}</span>
              </div>
            )}
          </div>

          <div className="bg-emerald-50/80 border border-emerald-200 rounded-2xl p-3.5 text-xs text-emerald-950 space-y-1.5 leading-relaxed">
            <p className="font-bold flex items-center gap-1.5 text-emerald-800">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Como confirmar:</span>
            </p>
            <p>
              1. Abra o seu Gmail e toque no link de confirmação enviado pela J Smart Services (verifique também{' '}
              <strong>Spam</strong> ou <strong>Promoções</strong>).
            </p>
            <p>
              2. Pode abrir o link neste telemóvel ou noutro dispositivo. Depois, volte aqui e toque em{' '}
              <strong>&ldquo;Já confirmei o meu Gmail&rdquo;</strong> ou inicie sessão normalmente com o seu{' '}
              <strong>telefone (+244) e palavra-passe</strong>.
            </p>
          </div>

          <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 rounded-xl p-3 border border-slate-100">
            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span>
              A reserva do seu número e Gmail mantém-se protegida durante <strong>72 horas</strong> enquanto aguarda a confirmação.
            </span>
          </div>

          {feedbackError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-3 text-xs font-semibold flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{feedbackError}</span>
            </div>
          )}

          {feedbackSuccess && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl p-3 text-xs font-semibold flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{feedbackSuccess}</span>
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={handleCheckConfirmed}
              disabled={isChecking}
              className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-extrabold text-xs transition-all shadow-md shadow-emerald-600/20 flex items-center justify-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${isChecking ? 'animate-spin' : ''}`} />
              <span>{isChecking ? 'A verificar confirmação...' : 'Já confirmei o meu Gmail'}</span>
            </button>

            <button
              type="button"
              onClick={handleResend}
              disabled={isResending || cooldownSeconds > 0}
              className="w-full py-3 px-4 rounded-2xl bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 font-bold text-xs transition-all flex items-center justify-center gap-2"
            >
              <Send className="w-3.5 h-3.5 text-emerald-700" />
              <span>
                {isResending
                  ? 'A reenviar link...'
                  : cooldownSeconds > 0
                    ? `Aguarde ${cooldownSeconds}s para reenviar`
                    : 'Reenviar link de confirmação'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="w-full py-2.5 text-xs font-bold text-slate-500 hover:text-slate-800 flex items-center justify-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sair e voltar ao início de sessão</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
