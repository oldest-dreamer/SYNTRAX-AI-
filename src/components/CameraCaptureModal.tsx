import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Loader2,
  RefreshCw,
  SwitchCamera,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { DESIGN_TOKENS } from '../design-tokens';
import type { ChatImageAttachment } from '../lib/chatApi';

export interface CameraCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (image: ChatImageAttachment) => void;
}

const MAX_CAPTURE_DIMENSION_PX = 1280;
const CAPTURE_JPEG_QUALITY = 0.82;

export function CameraCaptureModal({ open, onClose, onCapture }: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const stopAllTracks = useCallback(() => {
    const active = streamRef.current;
    if (active) {
      for (const track of active.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsReady(false);
  }, []);

  const startCamera = useCallback(
    async (requestedFacing: 'environment' | 'user') => {
      stopAllTracks();
      setIsStarting(true);
      setErrorMsg(null);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setIsStarting(false);
        setErrorMsg(
          'Camera capture is not supported in this browser or context. You can still upload a photo directly from your device.'
        );
        return;
      }

      try {
        // Strictly video-only: NEVER request audio or microphone permissions
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: requestedFacing } },
            audio: false,
          });
        } catch (idealErr) {
          // Fallback to any available camera if the requested facingMode is unavailable
          const name = idealErr instanceof Error ? idealErr.name : '';
          if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
            stream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false,
            });
          } else {
            throw idealErr;
          }
        }

        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setIsReady(true);

        if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoInputs = devices.filter((d) => d.kind === 'videoinput');
            setHasMultipleCameras(videoInputs.length > 1);
          } catch {
            setHasMultipleCameras(false);
          }
        }
      } catch (err) {
        stopAllTracks();
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          setErrorMsg(
            'Camera permission was denied. Allow camera access in your browser site settings and click Retry, or use "Upload Photo" instead.'
          );
        } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          setErrorMsg(
            'No camera device was detected. Connect a camera or use "Upload Photo" from the + menu.'
          );
        } else {
          setErrorMsg(
            'Could not access the camera right now. Make sure no other app is using it, then click Retry.'
          );
        }
      } finally {
        setIsStarting(false);
      }
    },
    [stopAllTracks]
  );

  useEffect(() => {
    if (!open) {
      stopAllTracks();
      return;
    }
    void startCamera(facingMode);
    return () => {
      stopAllTracks();
    };
  }, [facingMode, open, startCamera, stopAllTracks]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopAllTracks();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open, stopAllTracks]);

  function handleClose() {
    stopAllTracks();
    onClose();
  }

  function handleCapture() {
    const video = videoRef.current;
    if (!video || !isReady || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }

    const naturalW = video.videoWidth;
    const naturalH = video.videoHeight;
    const scale = Math.min(1, MAX_CAPTURE_DIMENSION_PX / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setErrorMsg('Could not capture photo from camera canvas.');
      return;
    }

    ctx.drawImage(video, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', CAPTURE_JPEG_QUALITY);
    const prefix = 'data:image/jpeg;base64,';
    if (!dataUrl.startsWith(prefix)) {
      setErrorMsg('Failed to encode captured photo.');
      return;
    }

    const base64Data = dataUrl.slice(prefix.length);
    const approxBytes = Math.round((base64Data.length * 3) / 4);
    const timestamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');

    stopAllTracks();
    onCapture({
      id: `cam_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: `camera-${timestamp}.jpg`,
      mimeType: 'image/jpeg',
      base64Data,
      previewUrl: dataUrl,
      sizeBytes: approxBytes,
    });
    onClose();
  }

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="flux-camera-modal-title"
        >
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={handleClose}
            className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm"
          />

          {/* Modal Surface */}
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative w-full max-w-xl flux-glass-elevated rounded-3xl shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-[var(--flux-border)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-8 h-8 rounded-xl flex items-center justify-center border shrink-0"
                  style={{
                    backgroundColor: 'var(--flux-accent-tint)',
                    borderColor: 'var(--flux-accent-border)',
                    color: 'var(--flux-accent-ink)',
                  }}
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2
                    id="flux-camera-modal-title"
                    className="text-sm sm:text-base font-semibold text-[var(--flux-ink-primary)] truncate"
                  >
                    Take Photo
                  </h2>
                  <p className="text-[11px] text-[var(--flux-ink-muted)] truncate">
                    Snap a problem, notebook page, or whiteboard (video-only, no microphone)
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleClose}
                aria-label="Close camera"
                className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* Live Preview Viewport */}
            <div className="relative bg-slate-950 aspect-[4/3] w-full flex items-center justify-center overflow-hidden">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${isReady && !errorMsg ? 'opacity-100' : 'opacity-0'}`}
              />

              {isStarting && !errorMsg && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-200 text-xs">
                  <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
                  <span>Starting camera…</span>
                </div>
              )}

              {errorMsg && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center gap-3 bg-slate-950/90">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/35 text-amber-300 flex items-center justify-center">
                    <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <p className="text-xs sm:text-sm text-slate-200 max-w-sm leading-relaxed">
                    {errorMsg}
                  </p>
                  <button
                    type="button"
                    onClick={() => void startCamera(facingMode)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/15 text-white border border-white/15 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Retry Camera</span>
                  </button>
                </div>
              )}
            </div>

            {/* Footer Controls */}
            <div className="px-5 py-3.5 border-t border-[var(--flux-border)] flex items-center justify-between gap-3">
              <div>
                {hasMultipleCameras && (
                  <button
                    type="button"
                    onClick={() =>
                      setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
                    }
                    disabled={isStarting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-45"
                  >
                    <SwitchCamera className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Flip Camera</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-3.5 py-2 rounded-xl text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCapture}
                  disabled={!isReady || Boolean(errorMsg)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  <span>Capture</span>
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
