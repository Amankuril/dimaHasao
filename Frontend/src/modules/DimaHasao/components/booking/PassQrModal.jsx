import { useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';

/*
 * A festival pass as the gate scans it.
 *
 * The QR encodes the bare pass code — the same text printed under it — so a
 * gate that cannot scan can still type it. White-backed so it reads in dark
 * mode; medium error correction tolerates a cracked screen or a thumb.
 */
export default function PassQrModal({ pass, onClose }) {
  const open = Boolean(pass?.qrCode);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const admitted = pass.admittedCount || 0;
  const used = pass.status === 'Used' || admitted >= pass.ticketCount;

  return (
    <div
      className="fixed inset-0 z-[1000] bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Festival pass QR"
    >
      <div className="bg-white rounded-2xl w-full max-w-sm p-5 text-center" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm font-bold text-gray-900">{pass.festivalName}</p>
        <p className="text-xs text-gray-500 mt-0.5">
          {pass.ticketCount} × {pass.ticketCategory}
          {pass.dates ? ` · ${pass.dates}` : ''}
        </p>
        <div className={`mx-auto my-4 bg-white p-3 rounded-xl border border-gray-100 inline-block ${used ? 'opacity-25' : ''}`}>
          <QRCodeSVG value={pass.qrCode} size={240} level="M" marginSize={2} bgColor="#FFFFFF" fgColor="#000000" />
        </div>
        <p className="font-mono text-sm font-semibold text-gray-900 break-all select-all">{pass.qrCode}</p>
        {used ? (
          <p className="text-sm font-semibold text-red-700 mt-2">This pass has been used</p>
        ) : admitted > 0 ? (
          <p className="text-sm text-gray-600 mt-2">
            {admitted} of {pass.ticketCount} already let in
          </p>
        ) : (
          <p className="text-xs text-gray-500 mt-2">Show this at the gate. Turn your screen brightness up.</p>
        )}
        <button
          type="button"
          onClick={onClose}
          className="mt-4 w-full bg-[#06381e] text-white text-sm font-semibold py-2.5 rounded-xl hover:bg-emerald-900"
        >
          Close
        </button>
      </div>
    </div>
  );
}
