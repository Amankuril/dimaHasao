/**
 * Gate scanner for a laptop or webcam: point the camera at a festival pass.
 *
 * Same flow as the admin app's camera scanner. Each read is looked up first
 * (that changes nothing); a pass with one person left is admitted at once, a
 * group asks how many with all of them preselected, and a refusal shows why.
 * The verdict stays up long enough to read, then the camera is live again.
 *
 * A code just read is ignored for a few seconds — the camera decodes a pass
 * held in front of it several times a second, and the second read would
 * otherwise come back "already used" over the first one's green.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import QrScanner from 'qr-scanner';
import { Check, Loader2, Minus, Plus, X } from 'lucide-react';
import festivalService from '../../../services/festivalService';

const SAME_CODE_QUIET_MS = 4000;
const ACCEPTED_SHOW_MS = 1800;
const REFUSED_SHOW_MS = 3000;

const passLine = (b) => [b?.ticketCategoryName, b?.attendee?.name, b?.festivalName].filter(Boolean).join(' · ');

const beep = (ok) => {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    osc.frequency.value = ok ? 880 : 220;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.35));
    osc.onended = () => ctx.close();
  } catch {
    // Sound is a nicety.
  }
};

export default function GateScanner({ open, onClose }) {
  const videoRef = useRef(null);
  const scannerRef = useRef(null);
  const phaseRef = useRef('scanning');
  const lastRead = useRef({ code: '', at: 0 });
  const resumeTimer = useRef(null);

  // scanning | checking | choose | result
  const [phase, setPhase] = useState('scanning');
  const [cameraError, setCameraError] = useState('');
  const [pass, setPass] = useState(null);
  const [count, setCount] = useState(1);
  const [result, setResult] = useState(null);

  const go = useCallback((next) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const resume = useCallback(() => {
    clearTimeout(resumeTimer.current);
    setResult(null);
    setPass(null);
    go('scanning');
  }, [go]);

  const show = useCallback((verdict) => {
    setResult(verdict);
    go('result');
    beep(verdict.ok);
    clearTimeout(resumeTimer.current);
    resumeTimer.current = setTimeout(resume, verdict.ok ? ACCEPTED_SHOW_MS : REFUSED_SHOW_MS);
  }, [go, resume]);

  const admit = useCallback(async (code, howMany) => {
    go('checking');
    try {
      const res = await festivalService.verifyFestivalPass(code, howMany);
      show({ ok: true, message: res.message, booking: res.booking });
    } catch (error) {
      show({ ok: false, message: error.message || 'Could not check this pass in', booking: error.booking });
    }
  }, [go, show]);

  const onRead = useCallback(async (data) => {
    if (phaseRef.current !== 'scanning' || !data) return;
    const code = String(data).trim();
    const now = Date.now();
    if (code === lastRead.current.code && now - lastRead.current.at < SAME_CODE_QUIET_MS) return;
    lastRead.current = { code, at: now };

    go('checking');
    try {
      const { booking } = await festivalService.lookupFestivalPass(code);
      if ((booking?.remaining || 0) > 1) {
        setPass(booking);
        setCount(booking.remaining);
        go('choose');
      } else {
        await admit(booking?.qrCode || code, 1);
      }
    } catch (error) {
      show({ ok: false, message: error.message || 'Could not read this pass', booking: error.booking });
    }
  }, [go, admit, show]);

  // The latest handler without restarting the camera when it changes.
  const onReadRef = useRef(onRead);
  useEffect(() => { onReadRef.current = onRead; }, [onRead]);

  useEffect(() => {
    if (!open || !videoRef.current) return undefined;
    const scanner = new QrScanner(videoRef.current, (r) => onReadRef.current(r.data), {
      returnDetailedScanResult: true,
      preferredCamera: 'environment',
      highlightScanRegion: true,
      maxScansPerSecond: 8,
    });
    scannerRef.current = scanner;
    scanner.start().catch((err) => {
      setCameraError(
        String(err).includes('NotAllowed') || String(err).includes('Permission')
          ? 'Camera access was blocked. Allow it in the browser’s address bar and reopen the scanner.'
          : 'No camera could be started. Use the code box, or a USB barcode scanner.',
      );
    });
    return () => {
      scanner.stop();
      scanner.destroy();
      scannerRef.current = null;
      lastRead.current = { code: '', at: 0 };
      setCameraError('');
      resume();
    };
  }, [open, resume]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[1000] bg-black/80 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Scan festival pass">
      <div className="bg-white rounded-2xl w-full max-w-lg overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-100">
          <h3 className="font-medium text-neutral-900 text-sm">Scan festival pass</h3>
          <button type="button" onClick={onClose} className="p-2 -mr-2 text-neutral-500 hover:text-neutral-800" aria-label="Close scanner">
            <X size={18} />
          </button>
        </div>

        <div className="relative bg-black aspect-[4/3]">
          <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
          {cameraError && (
            <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white">{cameraError}</div>
          )}
          {phase === 'checking' && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/40 text-white text-sm gap-2">
              <Loader2 size={18} className="animate-spin" /> Checking…
            </div>
          )}
          {phase === 'result' && result && (
            <button
              type="button"
              onClick={resume}
              className={`absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-white text-center ${result.ok ? 'bg-emerald-700/95' : 'bg-red-700/95'}`}
            >
              <span className="w-16 h-16 rounded-full bg-white/20 flex items-center justify-center">
                {result.ok ? <Check size={36} /> : <X size={36} />}
              </span>
              <span className="text-2xl font-semibold">{result.ok ? 'Accepted' : 'Refused'}</span>
              <span className="text-base">{result.message}</span>
              {result.booking && <span className="text-sm text-white/90">{passLine(result.booking)}</span>}
              <span className="text-xs text-white/70 mt-2">Click to scan the next pass</span>
            </button>
          )}
          {phase === 'choose' && pass && (
            <div className="absolute inset-0 bg-white flex flex-col items-center justify-center gap-3 p-6 text-center">
              <span className="text-lg font-semibold text-neutral-900">Admit how many?</span>
              <span className="text-sm text-neutral-600">{passLine(pass)}</span>
              <span className="text-sm text-neutral-600">{pass.remaining} of {pass.ticketCount} still to come in</span>
              <div className="flex items-center gap-5 my-2">
                <button type="button" disabled={count <= 1} onClick={() => setCount((n) => Math.max(1, n - 1))}
                  className="w-12 h-12 rounded-full border border-neutral-300 flex items-center justify-center disabled:opacity-35" aria-label="One fewer">
                  <Minus size={18} />
                </button>
                <span className="text-3xl font-semibold w-12">{count}</span>
                <button type="button" disabled={count >= pass.remaining} onClick={() => setCount((n) => Math.min(pass.remaining, n + 1))}
                  className="w-12 h-12 rounded-full border border-neutral-300 flex items-center justify-center disabled:opacity-35" aria-label="One more">
                  <Plus size={18} />
                </button>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => { lastRead.current = { code: '', at: 0 }; resume(); }}
                  className="px-5 py-2.5 border border-neutral-300 rounded-xl text-sm font-medium text-neutral-700">
                  Cancel
                </button>
                <button type="button" onClick={() => admit(pass.qrCode, count)}
                  className="px-5 py-2.5 bg-[#0a4d2b] text-white rounded-xl font-medium text-sm hover:bg-[#06381e]">
                  Admit {count}
                </button>
              </div>
            </div>
          )}
        </div>
        <p className="px-4 py-3 text-xs text-neutral-500">Hold the pass QR up to the camera. It checks in by itself.</p>
      </div>
    </div>
  );
}
