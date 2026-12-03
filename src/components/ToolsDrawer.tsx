import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Code2,
  Globe,
  GraduationCap,
  Terminal,
  Trophy,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import { DESIGN_TOKENS } from '../design-tokens';
import type {
  ChatContextAttachment,
  StreamDoneUsage,
  StudyBrainChatFileRef,
} from '../lib/chatApi';
import type { UserProfileRequestPayload } from '../lib/profileClient';
import type {
  IndexedPdfDocument,
  IndexedStudyUploadResult,
  PdfIndexingProgress,
  PdfStudySlot,
} from '../lib/pdfStudyEngine';
import type { ChatMessageItem } from './ChatThread';
import { CodeforcesCoachTab } from './CodeforcesCoachTab';
import { CodeLabTab } from './CodeLabTab';
import { GitHubReaderTab } from './GitHubReaderTab';
import { StudyBrainTab } from './StudyBrainTab';
import { StudySuiteTab } from './StudySuiteTab';
import { WebReaderTab } from './WebReaderTab';
import { WellnessTab } from './WellnessTab';

export type ToolTabId =
  | 'codeforces'
  | 'github'
  | 'web'
  | 'lab'
  | 'study_brain'
  | 'study_suite'
  | 'wellness';

interface ToolsDrawerProps {
  open: boolean;
  onClose: () => void;
  activeTab?: ToolTabId;
  onSelectTab?: (tab: ToolTabId) => void;
  messages: readonly ChatMessageItem[];
  onSendDiagnostic: (prompt: string) => void;
  onStudyFileInNexCore: (prompt: string, attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onFixWeakSpotsInChat?: (prompt: string) => void;
  onQuotaUpdate?: (usage: StreamDoneUsage) => void;
  studyBrainFiles?: readonly StudyBrainChatFileRef[];
  isAdmin?: boolean;
  userProfile?: UserProfileRequestPayload;
  onStudyBrainFilesChange?: (files: StudyBrainChatFileRef[]) => void;
  autoSearchStudyBrain?: boolean;
  onToggleAutoSearchStudyBrain?: (enabled: boolean) => void;
  answerOnlyFromNotes?: boolean;
  onToggleAnswerOnlyFromNotes?: (enabled: boolean) => void;
  examMode?: boolean;
  onToggleExamMode?: (enabled: boolean) => void;
  banglaSimple?: boolean;
  onToggleBanglaSimple?: (enabled: boolean) => void;
  attachments: readonly ChatContextAttachment[];
  maxAttachments: number;
  onAttachContext: (attachment: Omit<ChatContextAttachment, 'id'>) => void;
  questionPaper?: IndexedPdfDocument | null;
  referenceBooks?: readonly IndexedPdfDocument[];
  pdfIndexingProgress?: PdfIndexingProgress | null;
  pdfIndexingError?: string | null;
  onClearPdfError?: () => void;
  onUploadStudyPdf?: (file: File, slot: PdfStudySlot) => Promise<IndexedStudyUploadResult | null | void>;
  onSolveFromBook?: () => void;
  onRequireSignIn: () => void;
}

const TOOL_TABS: Array<{
  id: ToolTabId;
  label: string;
  icon: typeof Trophy;
  available: boolean;
  hint?: string;
}> = [
  { id: 'codeforces', label: 'Codeforces', icon: Trophy, available: true },
  { id: 'github', label: 'GitHub', icon: Code2, available: true },
  { id: 'web', label: 'Web Reader', icon: Globe, available: true },
  { id: 'lab', label: 'Code Lab', icon: Terminal, available: true },
  { id: 'study_brain', label: 'Study Brain', icon: Brain, available: true },
  { id: 'study_suite', label: 'Study Suite', icon: GraduationCap, available: true },
];

function DrawerBody({
  activeTab,
  onSelectTab,
  onClose,
  messages,
  onSendDiagnostic,
  onStudyFileInNexCore,
  onFixWeakSpotsInChat,
  onQuotaUpdate,
  studyBrainFiles,
  isAdmin,
  userProfile,
  onStudyBrainFilesChange,
  autoSearchStudyBrain,
  onToggleAutoSearchStudyBrain,
  answerOnlyFromNotes,
  onToggleAnswerOnlyFromNotes,
  examMode,
  onToggleExamMode,
  banglaSimple,
  onToggleBanglaSimple,
  attachments,
  maxAttachments,
  onAttachContext,
  questionPaper,
  referenceBooks,
  pdfIndexingProgress,
  pdfIndexingError,
  onClearPdfError,
  onUploadStudyPdf,
  onSolveFromBook,
  onRequireSignIn,
}: {
  activeTab: ToolTabId;
  onSelectTab: (tab: ToolTabId) => void;
  onClose: () => void;
  messages: readonly ChatMessageItem[];
  onSendDiagnostic: (prompt: string) => void;
  onStudyFileInNexCore: (prompt: string, attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onFixWeakSpotsInChat?: (prompt: string) => void;
  onQuotaUpdate?: (usage: StreamDoneUsage) => void;
  studyBrainFiles?: readonly StudyBrainChatFileRef[];
  isAdmin?: boolean;
  userProfile?: UserProfileRequestPayload;
  onStudyBrainFilesChange?: (files: StudyBrainChatFileRef[]) => void;
  autoSearchStudyBrain?: boolean;
  onToggleAutoSearchStudyBrain?: (enabled: boolean) => void;
  answerOnlyFromNotes?: boolean;
  onToggleAnswerOnlyFromNotes?: (enabled: boolean) => void;
  examMode?: boolean;
  onToggleExamMode?: (enabled: boolean) => void;
  banglaSimple?: boolean;
  onToggleBanglaSimple?: (enabled: boolean) => void;
  attachments: readonly ChatContextAttachment[];
  maxAttachments: number;
  onAttachContext: (attachment: Omit<ChatContextAttachment, 'id'>) => void;
  questionPaper?: IndexedPdfDocument | null;
  referenceBooks?: readonly IndexedPdfDocument[];
  pdfIndexingProgress?: PdfIndexingProgress | null;
  pdfIndexingError?: string | null;
  onClearPdfError?: () => void;
  onUploadStudyPdf?: (file: File, slot: PdfStudySlot) => Promise<IndexedStudyUploadResult | null | void>;
  onSolveFromBook?: () => void;
  onRequireSignIn: () => void;
}) {
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollControls = useCallback(() => {
    const el = tabListRef.current;
    if (!el) return;
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScrollLeft - el.scrollLeft > 2);
  }, []);

  useEffect(() => {
    const el = tabListRef.current;
    if (!el) return;

    updateScrollControls();
    const rafId = window.requestAnimationFrame(updateScrollControls);
    const settleTimer = window.setTimeout(updateScrollControls, 280);

    const handleScroll = () => updateScrollControls();
    const handleWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
      }
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    el.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', updateScrollControls);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateScrollControls);
      resizeObserver.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      el.removeEventListener('scroll', handleScroll);
      el.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', updateScrollControls);
      resizeObserver?.disconnect();
    };
  }, [updateScrollControls]);

  useEffect(() => {
    const el = tabListRef.current;
    if (!el) return;
    const activeButton = el.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    if (activeButton) {
      activeButton.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
    const timer = window.setTimeout(updateScrollControls, 220);
    return () => window.clearTimeout(timer);
  }, [activeTab, updateScrollControls]);

  const scrollTabsBy = useCallback((delta: number) => {
    const el = tabListRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--flux-border)] flex items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
            Workspace Tools
          </h2>
          <p className="text-[11px] text-[var(--flux-ink-muted)]">
            Specialist diagnostics &amp; practice utilities
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Tools drawer"
          className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Modular Tab Switcher with Left/Right Sliding Controls + Cyber Neon Scrollbar */}
      <div
        className="relative border-b border-[var(--flux-border)] flex items-center shrink-0"
        onPointerDownCapture={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => scrollTabsBy(-160)}
          disabled={!canScrollLeft}
          aria-label="Scroll tools left"
          title="Scroll tools left"
          className={`shrink-0 z-10 w-7 h-7 ml-1.5 mr-0.5 rounded-lg inline-flex items-center justify-center border transition-all duration-150 flux-focus-ring ${
            canScrollLeft
              ? 'border-[var(--flux-border)] bg-[var(--flux-surface-solid)] text-[var(--flux-ink-secondary)] hover:border-cyan-400/60 hover:text-cyan-600 dark:hover:text-[#00f0ff] hover:shadow-[0_0_12px_-2px_rgba(0,240,255,0.55)] cursor-pointer'
              : 'border-transparent bg-transparent text-[var(--flux-ink-muted)]/30 cursor-default'
          }`}
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="relative flex-1 min-w-0">
          {/* Left soft edge-fade gradient */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 left-0 w-6 z-[5] bg-gradient-to-r from-[#f8fbff] dark:from-[#0b1020] to-transparent transition-opacity duration-150 ${
              canScrollLeft ? 'opacity-100' : 'opacity-0'
            }`}
          />

          <div
            ref={tabListRef}
            role="tablist"
            aria-label="Syntrax AI tools"
            className="px-1.5 pt-2 pb-2.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto scroll-smooth touch-pan-x flux-tools-scrollbar"
          >
            {TOOL_TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  disabled={!tab.available}
                  title={tab.hint ?? tab.label}
                  onClick={() => tab.available && onSelectTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap shrink-0 flux-focus-ring ${
                    selected
                      ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                      : tab.available
                        ? 'border-transparent text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] cursor-pointer'
                        : 'border-transparent text-[var(--flux-ink-muted)] opacity-50 cursor-not-allowed'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Right soft edge-fade gradient */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 right-0 w-6 z-[5] bg-gradient-to-l from-[#f8fbff] dark:from-[#0b1020] to-transparent transition-opacity duration-150 ${
              canScrollRight ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </div>

        <button
          type="button"
          onClick={() => scrollTabsBy(160)}
          disabled={!canScrollRight}
          aria-label="Scroll tools right"
          title="Scroll tools right"
          className={`shrink-0 z-10 w-7 h-7 ml-0.5 mr-1.5 rounded-lg inline-flex items-center justify-center border transition-all duration-150 flux-focus-ring ${
            canScrollRight
              ? 'border-[var(--flux-border)] bg-[var(--flux-surface-solid)] text-[var(--flux-ink-secondary)] hover:border-cyan-400/60 hover:text-cyan-600 dark:hover:text-[#00f0ff] hover:shadow-[0_0_12px_-2px_rgba(0,240,255,0.55)] cursor-pointer'
              : 'border-transparent bg-transparent text-[var(--flux-ink-muted)]/30 cursor-default'
          }`}
        >
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Active Tab Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {activeTab === 'codeforces' && (
          <CodeforcesCoachTab
            onSendDiagnostic={onSendDiagnostic}
            onRequireSignIn={onRequireSignIn}
          />
        )}
        {activeTab === 'github' && (
          <GitHubReaderTab
            attachments={attachments}
            maxAttachments={maxAttachments}
            onAttachContext={onAttachContext}
            onRequireSignIn={onRequireSignIn}
          />
        )}
        {activeTab === 'web' && (
          <WebReaderTab
            attachments={attachments}
            maxAttachments={maxAttachments}
            onAttachContext={onAttachContext}
            onRequireSignIn={onRequireSignIn}
          />
        )}
        {activeTab === 'lab' && (
          <CodeLabTab
            messages={messages}
            onSendDryRunPrompt={onSendDiagnostic}
          />
        )}
        {activeTab === 'study_brain' && (
          <StudyBrainTab
            attachments={attachments}
            maxAttachments={maxAttachments}
            onAttachContext={onAttachContext}
            onStudyFileInNexCore={onStudyFileInNexCore}
            onStudyBrainFilesChange={onStudyBrainFilesChange}
            autoSearchStudyBrain={autoSearchStudyBrain}
            onToggleAutoSearchStudyBrain={onToggleAutoSearchStudyBrain}
            answerOnlyFromNotes={answerOnlyFromNotes}
            onToggleAnswerOnlyFromNotes={onToggleAnswerOnlyFromNotes}
            questionPaper={questionPaper}
            referenceBooks={referenceBooks}
            pdfIndexingProgress={pdfIndexingProgress}
            pdfIndexingError={pdfIndexingError}
            onClearPdfError={onClearPdfError}
            onUploadStudyPdf={onUploadStudyPdf}
            onSolveFromBook={onSolveFromBook}
            onRequireSignIn={onRequireSignIn}
          />
        )}
        {activeTab === 'study_suite' && (
          <StudySuiteTab
            studyBrainFiles={studyBrainFiles ?? []}
            questionPaper={questionPaper ?? null}
            referenceBooks={referenceBooks ?? []}
            isAdmin={Boolean(isAdmin)}
            userProfile={userProfile}
            examMode={Boolean(examMode)}
            onToggleExamMode={onToggleExamMode}
            banglaSimple={Boolean(banglaSimple)}
            onToggleBanglaSimple={onToggleBanglaSimple}
            onFixWeakSpotsInChat={(prompt) => onFixWeakSpotsInChat?.(prompt)}
            onQuotaUpdate={onQuotaUpdate}
            onRequireSignIn={onRequireSignIn}
          />
        )}
        {activeTab === 'wellness' && <WellnessTab />}
      </div>
    </div>
  );
}

export function ToolsDrawer({
  open,
  onClose,
  activeTab: controlledActiveTab,
  onSelectTab: controlledOnSelectTab,
  messages,
  onSendDiagnostic,
  onStudyFileInNexCore,
  onFixWeakSpotsInChat,
  onQuotaUpdate,
  studyBrainFiles,
  isAdmin,
  userProfile,
  onStudyBrainFilesChange,
  autoSearchStudyBrain,
  onToggleAutoSearchStudyBrain,
  answerOnlyFromNotes,
  onToggleAnswerOnlyFromNotes,
  examMode,
  onToggleExamMode,
  banglaSimple,
  onToggleBanglaSimple,
  attachments,
  maxAttachments,
  onAttachContext,
  questionPaper,
  referenceBooks,
  pdfIndexingProgress,
  pdfIndexingError,
  onClearPdfError,
  onUploadStudyPdf,
  onSolveFromBook,
  onRequireSignIn,
}: ToolsDrawerProps) {
  const [internalActiveTab, setInternalActiveTab] = useState<ToolTabId>('codeforces');
  const activeTab = controlledActiveTab ?? internalActiveTab;
  const handleSelectTab = controlledOnSelectTab ?? setInternalActiveTab;

  function handleMobileDragEnd(_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) {
    if (info.offset.y > 110 || info.velocity.y > 450) {
      onClose();
    }
  }

  return (
    <>
      {/* Desktop Collapsible Right-Side Panel (>= 768px) */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.aside
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 440, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            aria-label="Workspace Tools Panel"
            className="hidden md:flex md:flex-col h-full shrink-0 overflow-hidden flux-glass border-y-0 border-r-0 z-20 lg:!w-[500px]"
          >
            <div className="w-[440px] lg:w-[500px] h-full flex flex-col min-h-0">
              <DrawerBody
                activeTab={activeTab}
                onSelectTab={handleSelectTab}
                onClose={onClose}
                messages={messages}
                onSendDiagnostic={onSendDiagnostic}
                onStudyFileInNexCore={onStudyFileInNexCore}
                onFixWeakSpotsInChat={onFixWeakSpotsInChat}
                onQuotaUpdate={onQuotaUpdate}
                studyBrainFiles={studyBrainFiles}
                isAdmin={isAdmin}
                userProfile={userProfile}
                onStudyBrainFilesChange={onStudyBrainFilesChange}
                autoSearchStudyBrain={autoSearchStudyBrain}
                onToggleAutoSearchStudyBrain={onToggleAutoSearchStudyBrain}
                answerOnlyFromNotes={answerOnlyFromNotes}
                onToggleAnswerOnlyFromNotes={onToggleAnswerOnlyFromNotes}
                examMode={examMode}
                onToggleExamMode={onToggleExamMode}
                banglaSimple={banglaSimple}
                onToggleBanglaSimple={onToggleBanglaSimple}
                attachments={attachments}
                maxAttachments={maxAttachments}
                onAttachContext={onAttachContext}
                questionPaper={questionPaper}
                referenceBooks={referenceBooks}
                pdfIndexingProgress={pdfIndexingProgress}
                pdfIndexingError={pdfIndexingError}
                onClearPdfError={onClearPdfError}
                onUploadStudyPdf={onUploadStudyPdf}
                onSolveFromBook={onSolveFromBook}
                onRequireSignIn={onRequireSignIn}
              />
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Mobile Drag-to-Close Bottom Sheet (< 768px) */}
      <AnimatePresence>
        {open && (
          <div
            className="fixed inset-0 z-40 md:hidden flex items-end"
            role="dialog"
            aria-modal="true"
            aria-label="Workspace Tools"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={onClose}
              className="absolute inset-0 bg-slate-950/65 backdrop-blur-sm"
            />

            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.26, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.05, bottom: 0.45 }}
              onDragEnd={handleMobileDragEnd}
              className="relative w-full sm:w-[440px] sm:ml-auto h-[86dvh] max-h-[86dvh] rounded-t-3xl flux-glass-elevated border-x-0 border-b-0 shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Drag Handle */}
              <div className="pt-2.5 pb-1 flex justify-center shrink-0 cursor-grab active:cursor-grabbing">
                <div className="w-10 h-1 rounded-full bg-[var(--flux-border-strong)]" />
              </div>

              <div className="flex-1 min-h-0">
                <DrawerBody
                  activeTab={activeTab}
                  onSelectTab={handleSelectTab}
                  onClose={onClose}
                  messages={messages}
                  onSendDiagnostic={(prompt) => {
                    onClose();
                    onSendDiagnostic(prompt);
                  }}
                  onStudyFileInNexCore={(prompt, att) => {
                    onClose();
                    onStudyFileInNexCore(prompt, att);
                  }}
                  onFixWeakSpotsInChat={(prompt) => {
                    onClose();
                    onFixWeakSpotsInChat?.(prompt);
                  }}
                  onQuotaUpdate={onQuotaUpdate}
                  studyBrainFiles={studyBrainFiles}
                  isAdmin={isAdmin}
                  userProfile={userProfile}
                  onStudyBrainFilesChange={onStudyBrainFilesChange}
                  autoSearchStudyBrain={autoSearchStudyBrain}
                  onToggleAutoSearchStudyBrain={onToggleAutoSearchStudyBrain}
                  answerOnlyFromNotes={answerOnlyFromNotes}
                  onToggleAnswerOnlyFromNotes={onToggleAnswerOnlyFromNotes}
                  examMode={examMode}
                  onToggleExamMode={onToggleExamMode}
                  banglaSimple={banglaSimple}
                  onToggleBanglaSimple={onToggleBanglaSimple}
                  attachments={attachments}
                  maxAttachments={maxAttachments}
                  onAttachContext={onAttachContext}
                  questionPaper={questionPaper}
                  referenceBooks={referenceBooks}
                  pdfIndexingProgress={pdfIndexingProgress}
                  pdfIndexingError={pdfIndexingError}
                  onClearPdfError={onClearPdfError}
                  onUploadStudyPdf={onUploadStudyPdf}
                  onSolveFromBook={() => {
                    onClose();
                    onSolveFromBook?.();
                  }}
                  onRequireSignIn={onRequireSignIn}
                />
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
