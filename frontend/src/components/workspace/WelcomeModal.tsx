'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import gsap from 'gsap';
import { ArrowLeft, ArrowRight, ExternalLink, X } from 'lucide-react';

interface WelcomeModalProps {
  userName?: string;
  workspaceName?: string;
  workspaceSlug?: string;
  canInvite?: boolean;
  onDismiss: () => void;
  onInviteTeam: () => void;
}

interface TourStep {
  num: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  image: string;
  getRouteLabel: (slug?: string) => string;
}

const TOUR_STEPS: TourStep[] = [
  {
    num: '01',
    eyebrow: '01 · Côté client',
    title: 'Un guichet public sans création de compte',
    subtitle:
      'Partagez ce lien direct : vos clients décrivent leur demande et joignent leurs pièces depuis leur navigateur, sans rien installer.',
    image: '/images/tour-step1-guichet.png',
    getRouteLabel: (slug) =>
      slug ? `zalisk.com/entreprises/${slug}` : 'zalisk.com/entreprises/votre-entreprise',
  },
  {
    num: '02',
    eyebrow: '02 · Boîte partagée',
    title: 'Messages clients et notes internes réunis',
    subtitle:
      'Chaque demande arrive dans Conversations. Échangez en interne entre collègues et répondez sans exposer vos numéros perso.',
    image: '/images/tour-step2-conversations.png',
    getRouteLabel: () => '/app/conversations',
  },
  {
    num: '03',
    eyebrow: '03 · En équipe',
    title: 'Vos conseillers et leurs compétences au clair',
    subtitle:
      'Invitez votre équipe, suivez les disponibilités en direct et orientez chaque demande vers le bon interlocuteur.',
    image: '/images/tour-step3-agents.png',
    getRouteLabel: () => '/app/agents',
  },
];

/**
 * First-run Welcome & Visual Feature Tour modal displayed once per user/workspace inside /app.
 * Stage 0 presents the asymmetrical angled trapezoid breakout (Style 2) with team artwork,
 * followed by a 3-step visual tour of Zalisk's real priority interfaces.
 */
export const WelcomeModal: React.FC<WelcomeModalProps> = ({
  userName,
  workspaceName,
  workspaceSlug,
  canInvite = true,
  onDismiss,
  onInviteTeam,
}) => {
  const [step, setStep] = useState(0); // 0 = Welcome Breakout, 1..3 = UI Captures

  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageContentRef = useRef<HTMLDivElement>(null);
  const backPlateRef = useRef<SVGSVGElement>(null);
  const cutoutRef = useRef<HTMLImageElement>(null);
  const sealRef = useRef<HTMLDivElement>(null);
  const calloutRef = useRef<HTMLDivElement>(null);

  const cleanUserName = userName?.trim();
  const cleanWorkspaceName = workspaceName?.trim();
  const cleanSlug = workspaceSlug?.trim();
  const totalStages = TOUR_STEPS.length + 1;

  // Keyboard navigation: Escape closes, Left/Right arrows move between stages
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDismiss();
      } else if (e.key === 'ArrowRight') {
        setStep((prev) => Math.min(TOUR_STEPS.length, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        setStep((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onDismiss]);

  // Entrance choreography (respects prefers-reduced-motion)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const ctx = gsap.context(() => {
      if (backdropRef.current) {
        gsap.fromTo(backdropRef.current, { opacity: 0 }, { opacity: 1, duration: 0.22, ease: 'power2.out' });
      }
      if (dialogRef.current) {
        gsap.fromTo(
          dialogRef.current,
          { opacity: 0, y: 14, scale: 0.965 },
          { opacity: 1, y: 0, scale: 1, duration: 0.3, ease: 'power3.out' }
        );
      }
    });

    return () => ctx.revert();
  }, []);

  // Stage transition + Style 2 Trapezoid spatial stagger & subtle desktop parallax
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const ctx = gsap.context(() => {
      if (stageContentRef.current) {
        gsap.fromTo(
          stageContentRef.current,
          { opacity: 0, y: 8 },
          { opacity: 1, y: 0, duration: 0.22, ease: 'power2.out' }
        );
      }

      if (step === 0) {
        const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
        if (backPlateRef.current) {
          tl.fromTo(backPlateRef.current, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.28 }, 0.04);
        }
        if (cutoutRef.current) {
          tl.fromTo(cutoutRef.current, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.34 }, 0.08);
        }
        if (calloutRef.current) {
          tl.fromTo(calloutRef.current, { opacity: 0, x: -10 }, { opacity: 1, x: 0, duration: 0.26 }, 0.16);
        }
        if (sealRef.current) {
          tl.fromTo(sealRef.current, { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.26 }, 0.18);
        }
      }
    });

    // Subtle spatial depth response on desktop only for Style 2 breakout
    const handlePointerMove = (e: MouseEvent) => {
      if (step !== 0 || window.innerWidth < 768 || !dialogRef.current) return;
      const rect = dialogRef.current.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;

      if (cutoutRef.current) {
        gsap.to(cutoutRef.current, {
          x: nx * 5,
          y: ny * 3,
          duration: 0.55,
          ease: 'power2.out',
          overwrite: 'auto',
        });
      }
      if (backPlateRef.current) {
        gsap.to(backPlateRef.current, {
          x: -nx * 4,
          y: -ny * 2.5,
          duration: 0.75,
          ease: 'power2.out',
          overwrite: 'auto',
        });
      }
    };

    const node = dialogRef.current;
    if (step === 0 && node) {
      node.addEventListener('mousemove', handlePointerMove);
    }

    return () => {
      if (node) node.removeEventListener('mousemove', handlePointerMove);
      ctx.revert();
    };
  }, [step]);

  const activeTour = step > 0 ? TOUR_STEPS[step - 1] : null;
  const isLastStep = step === TOUR_STEPS.length;

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#0D1B3D]/35 backdrop-blur-[3px]"
      onClick={onDismiss}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="zalisk-welcome-modal-title"
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full ${
          step === 0 ? 'max-w-[400px] sm:max-w-[660px]' : 'max-w-[400px] sm:max-w-[780px]'
        } max-h-[92dvh] overflow-y-auto bg-white rounded-2xl shadow-[0_28px_72px_-16px_rgba(13,27,61,0.34)] border border-[#E5E4DF] transition-[max-width] duration-200 ease-out`}
      >
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Fermer la fenêtre de bienvenue"
          className="absolute top-3.5 right-3.5 z-30 w-8 h-8 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EF] flex items-center justify-center transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {step === 0 ? (
          /* ================================================================
             STAGE 0 — WELCOME CONSERVED + STYLE 2 TRAPEZOID BREAKOUT
             ================================================================ */
          <div ref={stageContentRef} className="px-5 pt-7 pb-6 sm:px-10 sm:pt-8 sm:pb-7 text-center space-y-3">
            {cleanWorkspaceName && (
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-emerald-800">
                {cleanWorkspaceName}
              </p>
            )}

            <h2
              id="zalisk-welcome-modal-title"
              className="text-2xl sm:text-[1.85rem] font-bold text-[#0D1B3D] tracking-[-0.025em] leading-[1.15] break-words"
            >
              {cleanUserName ? `Bienvenue, ${cleanUserName}` : 'Bienvenue sur Zalisk'}
            </h2>

            <p className="text-[13px] sm:text-sm text-slate-600 max-w-[440px] mx-auto leading-relaxed">
              {cleanWorkspaceName
                ? `L’espace de ${cleanWorkspaceName} est prêt. Découvrez en 3 écrans réels comment vos clients vous contactent et comment votre équipe répond.`
                : 'Votre espace est prêt. Découvrez en 3 écrans réels comment vos clients vous contactent et comment votre équipe répond.'}
            </p>

            {/* Style 2: Angled Trapezoid Architectural Plate + Seamless Breakout */}
            <div className="relative mx-auto w-[300px] h-[152px] sm:w-[490px] sm:h-[208px] mt-4 sm:mt-5 flex items-end justify-center">
              <svg
                ref={backPlateRef}
                viewBox="0 0 490 170"
                className="w-full h-[126px] sm:h-[168px] absolute bottom-0 inset-x-0 pointer-events-none"
                fill="none"
                aria-hidden="true"
              >
                {/* Offset Midnight Navy asymmetrical shadow plate */}
                <path
                  d="M 32 42 L 460 12 C 474 11 482 20 480 34 L 468 142 C 466 156 456 164 442 164 L 42 164 C 28 164 18 156 20 142 L 22 56 C 22 47 26 43 32 42 Z"
                  fill="#0D1B3D"
                  transform="translate(8, 6)"
                  opacity="0.96"
                />
                {/* Crisp cream-paper angled foreground trapezoid */}
                <path
                  d="M 28 36 L 454 6 C 468 5 476 14 474 28 L 462 136 C 460 150 450 158 436 158 L 38 158 C 24 158 14 150 16 136 L 18 50 C 18 41 22 37 28 36 Z"
                  fill="#F4F3EF"
                  stroke="#E5E4DF"
                  strokeWidth="1.5"
                />
              </svg>

              {/* Transparent PNG team cropped cleanly inside lower curve while breaking out above sloped edge */}
              <div className="relative z-10 w-[284px] h-[146px] sm:w-[454px] sm:h-[198px] flex items-end justify-center overflow-hidden rounded-b-[22px] pb-[9px] sm:pb-[11px] pointer-events-none">
                <img
                  ref={cutoutRef}
                  src="/images/welcome-team-3d-cutout.png"
                  alt="Équipe de conseillers Zalisk"
                  className="w-[274px] sm:w-[445px] h-auto object-contain object-bottom select-none drop-shadow-[0_12px_20px_rgba(13,27,61,0.18)]"
                />
              </div>

              {/* Glassy restrained product callout straddling left border */}
              <div
                ref={calloutRef}
                className="hidden sm:flex items-center px-3 py-1.5 rounded-xl bg-white/92 backdrop-blur-md border border-[#E5E4DF] shadow-[0_10px_24px_-8px_rgba(13,27,61,0.2)] absolute top-14 -left-7 z-20"
              >
                <span className="text-[11px] font-semibold text-[#0D1B3D] whitespace-nowrap">
                  Lien public direct
                </span>
              </div>

              {/* Brand seal medallion on lower-right corner */}
              <div
                ref={sealRef}
                aria-hidden="true"
                className="hidden sm:flex w-10 h-10 rounded-full bg-emerald-500 text-white font-black text-sm items-center justify-center shadow-[0_10px_22px_-6px_rgba(34,197,94,0.5)] border-2 border-white absolute bottom-2 -right-3 z-20"
              >
                Z
              </div>
            </div>

            {/* Welcome Actions */}
            <div className="pt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="h-10 px-5 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white font-semibold text-xs sm:text-sm inline-flex items-center gap-2 transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/35 focus-visible:ring-offset-2 cursor-pointer"
              >
                <span>Découvrir les interfaces clés</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onDismiss}
                className="h-10 px-4 rounded-lg bg-white hover:bg-[#FAFAF8] text-[#0D1B3D] border border-[#E5E4DF] font-medium text-xs sm:text-sm inline-flex items-center justify-center transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/25 focus-visible:ring-offset-2 cursor-pointer"
              >
                Accéder directement
              </button>
            </div>
          </div>
        ) : (
          /* ================================================================
             STAGES 1..3 — REAL PRIORITY UI CAPTURES IN ASYMMETRICAL FRAME
             ================================================================ */
          activeTour && (
            <>
              <div ref={stageContentRef}>
                {/* Asymmetrical Architectural Frame around Real UI Screenshot */}
                <div className="px-4 pt-5 sm:px-7 sm:pt-6">
                  <div className="relative">
                    {/* Offset Midnight Navy plate matching Style 2 asymmetry */}
                    <div
                      aria-hidden="true"
                      className="hidden sm:block absolute inset-0 bg-[#0D1B3D] rounded-tl-[28px] rounded-tr-[14px] rounded-br-[32px] rounded-bl-[14px] translate-x-2 translate-y-2 pointer-events-none"
                    />

                    <div className="relative rounded-tl-[24px] rounded-tr-[12px] rounded-br-[28px] rounded-bl-[12px] overflow-hidden border border-[#E5E4DF] bg-[#FAFAF8] shadow-sm">
                      <div className="h-7 bg-[#F4F3EF] border-b border-[#E5E4DF] px-3.5 flex items-center justify-between">
                        <div className="flex items-center gap-1.5" aria-hidden="true">
                          <span className="w-2 h-2 rounded-full bg-slate-300" />
                          <span className="w-2 h-2 rounded-full bg-slate-300" />
                          <span className="w-2 h-2 rounded-full bg-slate-300" />
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 truncate px-2">
                          {activeTour.getRouteLabel(cleanSlug)}
                        </span>
                        <span className="w-8 shrink-0" />
                      </div>
                      <img
                        src={activeTour.image}
                        alt={activeTour.title}
                        className="w-full h-48 sm:h-[325px] object-cover object-top block bg-white select-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Concise Copy */}
                <div className="px-6 pt-5 pb-4 sm:px-8 sm:pt-6 text-left space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-emerald-800">
                    {activeTour.eyebrow}
                  </p>
                  <h2
                    id="zalisk-welcome-modal-title"
                    className="text-xl sm:text-2xl font-bold text-[#0D1B3D] tracking-[-0.025em] leading-[1.15]"
                  >
                    {activeTour.title}
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-2xl">
                    {activeTour.subtitle}
                  </p>
                </div>
              </div>

              {/* Footer Tour Controls */}
              <div className="px-5 py-3.5 sm:px-8 sm:py-4 bg-[#FAFAF8] border-t border-[#E5E4DF] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  {Array.from({ length: totalStages }).map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setStep(idx)}
                      aria-label={`Aller à l'étape ${idx + 1}`}
                      className={`h-2 rounded-full transition-all cursor-pointer ${
                        idx === step ? 'w-6 bg-[#0D1B3D]' : 'w-2 bg-slate-300 hover:bg-slate-400'
                      }`}
                    />
                  ))}
                  <span className="ml-2 font-mono text-[11px] text-slate-500 tabular-nums">
                    {step + 1}/{totalStages}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isLastStep && (
                    <button
                      type="button"
                      onClick={onDismiss}
                      className="px-3 h-9 rounded-lg text-xs font-medium text-slate-500 hover:text-[#0D1B3D] hover:bg-[#F4F3EF] transition-colors cursor-pointer"
                    >
                      Passer
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setStep((prev) => Math.max(0, prev - 1))}
                    className="px-3.5 h-9 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F4F3EF] text-[#0D1B3D] text-xs font-medium inline-flex items-center gap-1.5 transition-colors active:scale-[0.98] cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Précédent</span>
                  </button>

                  {isLastStep ? (
                    <>
                      {cleanSlug ? (
                        <Link
                          href={`/entreprises/${cleanSlug}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 h-9 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F4F3EF] text-[#0D1B3D] text-xs font-medium inline-flex items-center gap-1.5 transition-colors active:scale-[0.98]"
                        >
                          <span>Voir mon guichet</span>
                          <ExternalLink className="w-3 h-3 text-slate-400" />
                        </Link>
                      ) : (
                        canInvite && (
                          <button
                            type="button"
                            onClick={onInviteTeam}
                            className="px-3.5 h-9 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F4F3EF] text-[#0D1B3D] text-xs font-medium transition-colors active:scale-[0.98] cursor-pointer"
                          >
                            Inviter un conseiller
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        onClick={onDismiss}
                        className="px-5 h-9 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold transition-colors active:scale-[0.98] cursor-pointer"
                      >
                        Commencer
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setStep((prev) => Math.min(TOUR_STEPS.length, prev + 1))}
                      className="px-4 h-9 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors active:scale-[0.98] cursor-pointer"
                    >
                      <span>Suivant</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
};

export default WelcomeModal;
