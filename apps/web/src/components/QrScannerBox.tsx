import { Html5Qrcode } from "html5-qrcode";
import { Camera, CameraOff, QrCode } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

interface QrScannerBoxProps {
  onScan: (qrToken: string) => void;
  disabled?: boolean;
  autoStartCamera?: boolean;
}

export function QrScannerBox({
  onScan,
  disabled = false,
  autoStartCamera = false,
}: QrScannerBoxProps) {
  const readerId = `qr-reader-${useId().replaceAll(":", "")}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const emitDeduped = (code: string) => {
    const trimmed = code.trim();
    if (!trimmed || disabled) return;
    const now = Date.now();
    if (
      lastScanRef.current.code === trimmed &&
      now - lastScanRef.current.at < 2500
    ) {
      return;
    }
    lastScanRef.current = { code: trimmed, at: now };
    onScan(trimmed);
  };

  const startCamera = async () => {
    setCameraError(null);
    try {
      const instance = new Html5Qrcode(readerId);
      scannerRef.current = instance;
      await instance.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => emitDeduped(decodedText),
        () => {},
      );
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : "Camera unavailable — use USB QR scanner or paste code below.",
      );
      setCameraActive(false);
    }
  };

  const stopCamera = async () => {
    try {
      if (scannerRef.current?.isScanning) {
        await scannerRef.current.stop();
      }
      await scannerRef.current?.clear();
    } catch {
      // ignore cleanup errors
    } finally {
      scannerRef.current = null;
      setCameraActive(false);
    }
  };

  useEffect(() => {
    if (autoStartCamera) {
      void startCamera();
    }
    return () => {
      void stopCamera();
    };
  }, []);

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-300">
            <QrCode className="h-4 w-4 text-orange-400" />
            Camera / USB 2D Scanner
          </div>
          {cameraActive ? (
            <button
              type="button"
              onClick={() => void stopCamera()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <CameraOff className="h-4 w-4" />
              Stop Camera
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startCamera()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-orange-400"
            >
              <Camera className="h-4 w-4" />
              Start Camera
            </button>
          )}
        </div>

        <div
          id={readerId}
          className="mx-auto min-h-[220px] max-w-sm overflow-hidden rounded-xl bg-slate-950"
        />

        {cameraError && (
          <p className="mt-2 text-center text-xs text-amber-300">
            {cameraError}
          </p>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          emitDeduped(manualCode);
          setManualCode("");
          inputRef.current?.focus();
        }}
        className="flex gap-2"
      >
        <input
          ref={inputRef}
          type="text"
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          placeholder="USB scanner input or paste Pickup QR token (pk_...)"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={disabled || !manualCode.trim()}
          className="rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
        >
          Verify QR
        </button>
      </form>
    </div>
  );
}
