import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { AiringCalendarModal } from './components/AiringCalendarModal';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OnboardingGuideModal } from './components/OnboardingGuideModal';
import { ProfileSwitcherModal } from './components/ProfileSwitcherModal';
import { Sidebar } from './components/Sidebar';
import { StreamExtractorModal } from './components/StreamExtractorModal';
import { SurpriseMeModal } from './components/SurpriseMeModal';
import { TopBar } from './components/TopBar';
import { UpdateModal } from './components/UpdateModal';
import { VideoPlayer } from './components/VideoPlayer';
import { WatchStatsModal } from './components/WatchStatsModal';
import { AppProvider, useApp } from './context/AppContext';
import { WatchTogetherProvider } from './context/WatchTogetherContext';
import { DetailsPage } from './pages/DetailsPage';
import { DownloadsPage } from './pages/DownloadsPage';
import { ExtensionsPage } from './pages/ExtensionsPage';
import { GuidePage } from './pages/GuidePage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { WatchTogetherPage } from './pages/WatchTogetherPage';

function ToastOverlay() {
  const { toasts, dismissToast } = useApp();
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-50 flex max-w-sm flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md ${
            t.tone === 'error'
              ? 'border-red-500/30 bg-[#1B1216]/95 text-red-200'
              : t.tone === 'success'
              ? 'border-emerald-500/30 bg-[#111A16]/95 text-emerald-200'
              : 'border-white/10 bg-[var(--bg-control)]/95 text-white'
          }`}
        >
          {t.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          ) : t.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-[var(--accent-brand)]" />
          )}
          <span className="flex-1">{t.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="rounded p-0.5 opacity-60 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

function AppShell() {
  const {
    activeTab,
    selectedMedia,
    canGoBack,
    goBack,
    resumeTarget,
    closeResumeModal,
    activePlayback,
    startPlayback,
    closePlayback,
    uiLayout,
  } = useApp();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activePlayback) return;
      if (e.altKey && e.key === 'ArrowLeft' && canGoBack) {
        e.preventDefault();
        goBack();
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (activePlayback) return;
      if (e.button === 3 && canGoBack) {
        e.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [activePlayback, canGoBack, goBack]);

  const renderMainView = () => {
    if (selectedMedia) {
      return (
        <DetailsPage
          key={`${selectedMedia.apiName}::${selectedMedia.url}`}
          apiName={selectedMedia.apiName}
          url={selectedMedia.url}
        />
      );
    }

    switch (activeTab) {
      case 'home':
        return <HomePage />;
      case 'search':
        return <SearchPage />;
      case 'library':
        return <LibraryPage />;
      case 'watch_together':
        return <WatchTogetherPage />;
      case 'extensions':
        return <ExtensionsPage />;
      case 'downloads':
        return <DownloadsPage />;
      case 'guide':
        return <GuidePage />;
      case 'settings':
        return <SettingsPage />;
    }
  };

  return (
    <div
      data-layout={uiLayout}
      className="flex h-screen w-screen overflow-hidden bg-[var(--bg-stage)] text-[var(--text-primary)]"
    >
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar />
        <main className="min-h-0 flex-1 overflow-hidden bg-[var(--bg-stage)]">
          {renderMainView()}
        </main>
      </div>

      {resumeTarget && (
        <StreamExtractorModal
          apiName={resumeTarget.apiName}
          mediaUrl={resumeTarget.mediaUrl}
          title={resumeTarget.title}
          posterUrl={resumeTarget.posterUrl}
          episodeData={resumeTarget.episodeData}
          episodeName={resumeTarget.episodeName}
          season={resumeTarget.season}
          episode={resumeTarget.episode}
          episodes={resumeTarget.episodes}
          currentEpisodeIndex={resumeTarget.currentEpisodeIndex}
          startSecs={resumeTarget.startSecs}
          tvType={resumeTarget.tvType}
          externalIds={resumeTarget.externalIds}
          onClose={closeResumeModal}
        />
      )}

      {activePlayback && (
        <VideoPlayer
          session={activePlayback}
          onClose={closePlayback}
          onSessionChange={startPlayback}
        />
      )}

      <CommandPalette />
      <ProfileSwitcherModal />
      <SurpriseMeModal />
      <AiringCalendarModal />
      <WatchStatsModal />
      <OnboardingGuideModal />
      <UpdateModal />
      <ToastOverlay />
    </div>
  );
}

export function App() {
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toUpperCase();
      if (
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) &&
          e.shiftKey &&
          (key === 'I' || key === 'J' || key === 'C')) ||
        ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'U')
      ) {
        e.preventDefault();
      }
    };

    window.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  return (
    <ErrorBoundary>
      <AppProvider>
        <WatchTogetherProvider>
          <AppShell />
        </WatchTogetherProvider>
      </AppProvider>
    </ErrorBoundary>
  );
}

export default App;
