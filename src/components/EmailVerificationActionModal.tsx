import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { auth } from '../lib/firebase';
import { resolveVerificationModalStep } from '../utils/gmailRegistrationUtils';
import { BrandLogo } from './BrandLogo';
import { CheckCircle2, AlertCircle, Phone, Loader2, X } from 'lucide-react';

interface EmailVerificationActionModalProps {
  isOpen: boolean;
  oobCode: string | null;
  isPostHostedReturn?: boolean;
  onClose: () => void;
  onGoToPhoneLogin: () => void;
}

export const EmailVerificationActionModal: React.FC<EmailVerificationActionModalProps> = ({
  isOpen,
  oobCode,
  isPostHostedReturn = false,
  onClose,
  onGoToPhoneLogin
}) => {
  const {
    authLoading,
    isLoggedIn,
    confirmEmailVerificationCodeAsync,
    checkAndFinalizeEmailVerificationAsync
  } = useApp();

  const [status, setStatus] = useState<'verifying' | 'success_activated' | 'success_needs_login' | 'error'>('verifying');
  const [message, setMessage] = useState('A verificar a sua sessão e o link de confirmação de Gmail...');
  const processedFlowKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      processedFlowKeyRef.current = null;
      return;
    }

    const decision = resolveVerificationModalStep({
      isOpen,
      authLoading,
      oobCode,
      isPostHostedReturn,
      isLoggedIn,
      hasFirebaseCurrentUser: Boolean(auth.currentUser)
    });

    if (decision === 'wait_auth_loading') {
      setStatus('verifying');
      setMessage('A verificar a sua sessão antes de concluir a confirmação do Gmail...');
      return;
    }

    if (decision === 'idle') return;

    const flowKey = oobCode ? `oob:${oobCode}` : `hosted:${isPostHostedReturn ? '1' : '0'}`;
    if (processedFlowKeyRef.current === flowKey) {
      return;
    }
    processedFlowKeyRef.current = flowKey;

    let cancelled = false;

    const run = async () => {
      if (decision === 'already_activated_same_device') {
        setStatus('success_activated');
        setMessage('Gmail confirmado com sucesso! A sua conta já está ativa neste dispositivo.');
        return;
      }

      if (decision === 'prompt_phone_login_other_device') {
        setStatus('success_needs_login');
        setMessage(
          'O seu Gmail foi confirmado! Inicie sessão com o seu número de telefone (+244) e palavra-passe para ativar e abrir a sua conta.'
        );
        return;
      }

      setStatus('verifying');

      if (decision === 'apply_oob_code' && oobCode) {
        const res = await confirmEmailVerificationCodeAsync(oobCode);
        if (cancelled) return;
        if (res.success) {
          setStatus(res.needsPhoneLogin ? 'success_needs_login' : 'success_activated');
          setMessage(res.message);
        } else {
          setStatus('error');
          setMessage(res.message);
        }
        return;
      }

      if (decision === 'finalize_same_device_session') {
        const res = await checkAndFinalizeEmailVerificationAsync();
        if (cancelled) return;
        if (res.success) {
          setStatus('success_activated');
          setMessage(res.message);
        } else {
          setStatus('error');
          setMessage(res.message);
        }
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    authLoading,
    oobCode,
    isPostHostedReturn,
    isLoggedIn,
    confirmEmailVerificationCodeAsync,
    checkAndFinalizeEmailVerificationAsync
  ]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-emerald-950 p-6 text-white relative text-center space-y-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de confirmação"
            className="absolute top-4 right-4 text-slate-400 hover:text-white bg-white/10 p-1.5 rounded-full transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="flex justify-center">
            <BrandLogo size="sm" />
          </div>
          <h2 className="text-base font-extrabold">Confirmação de Gmail</h2>
        </div>

        <div className="p-6 text-center space-y-5">
          {status === 'verifying' && (
            <div className="space-y-3 py-4">
              <Loader2 className="w-10 h-10 text-emerald-600 animate-spin mx-auto" />
              <p className="text-sm font-bold text-slate-800">{message}</p>
            </div>
          )}

          {(status === 'success_activated' || status === 'success_needs_login') && (
            <>
              <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div className="space-y-2">
                <h3 className="text-base font-extrabold text-slate-900">
                  {status === 'success_activated' ? 'Conta Ativada com Sucesso!' : 'Gmail Confirmado com Sucesso!'}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">{message}</p>
              </div>
              {status === 'success_activated' ? (
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs transition-all shadow-md"
                >
                  Abrir o meu Painel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onGoToPhoneLogin}
                  className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs transition-all shadow-md flex items-center justify-center gap-2"
                >
                  <Phone className="w-4 h-4" />
                  <span>Entrar com Telefone (+244) e Palavra-passe</span>
                </button>
              )}
            </>
          )}

          {status === 'error' && (
            <>
              <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
                <AlertCircle className="w-8 h-8" />
              </div>
              <div className="space-y-2">
                <h3 className="text-base font-extrabold text-slate-900">Link Expirado ou Já Utilizado</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{message}</p>
              </div>
              <button
                type="button"
                onClick={onGoToPhoneLogin}
                className="w-full py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs transition-all shadow-md flex items-center justify-center gap-2"
              >
                <Phone className="w-4 h-4" />
                <span>Entrar com Telefone (+244) para continuar</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
