import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Flashlight, Keyboard, Volume2, VolumeX, CheckCircle2, AlertTriangle } from 'lucide-react';
import { scanBarcodeFromCanvas } from '../../utils/smartCadastroEngine';

interface InventoryProScannerProps {
  onCodeDetected: (code: string, format: string) => void;
  continuous?: boolean;
  cooldownMs?: number;
  placeholder?: string;
}

function playSuccessBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1480, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
  } catch {}
}

export const InventoryProScanner: React.FC<InventoryProScannerProps> = ({
  onCodeDetected,
  continuous = true,
  cooldownMs = 1800,
  placeholder = 'Bipe com leitor Bluetooth ou digite código / nome...'
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastReadRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const scanningBusyRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [cameraError, setCameraError] = useState('');
  const [flashGreen, setFlashGreen] = useState(false);
  const [manualInput, setManualInput] = useState('');

  const stopCamera = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  const triggerDetection = (code: string, format: string) => {
    const now = Date.now();
    // Proteção contra leituras duplicadas involuntárias
    if (lastReadRef.current.code === code && now - lastReadRef.current.at < cooldownMs) {
      return;
    }
    lastReadRef.current = { code, at: now };
    if (soundEnabled) playSuccessBeep();
    setFlashGreen(true);
    setTimeout(() => setFlashGreen(false), 450);
    onCodeDetected(code, format);
    if (!continuous) {
      stopCamera();
    }
  };

  const scanLoop = async () => {
    if (!streamRef.current || !videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;

    if (video.readyState >= 2 && !scanningBusyRef.current) {
      scanningBusyRef.current = true;
      try {
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const result = await scanBarcodeFromCanvas(canvas);
          if (result?.code) {
            triggerDetection(result.code, result.format);
          }
        }
      } catch {}
      scanningBusyRef.current = false;
    }

    if (streamRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        setTimeout(scanLoop, 180);
      });
    }
  };

  const startCamera = async () => {
    setCameraError('');
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Câmera indisponível neste navegador (verifique se está acessando via HTTPS).');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      const track = stream.getVideoTracks()[0];
      const caps: any = track?.getCapabilities ? track.getCapabilities() : {};
      setTorchSupported(Boolean(caps?.torch));
      setCameraActive(true);
      scanLoop();
    } catch (err: any) {
      setCameraError(err?.message || 'Permissão de câmera negada ou dispositivo sem câmera traseira.');
      stopCamera();
    }
  };

  const toggleTorch = async () => {
    try {
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track) return;
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorchOn(next);
    } catch {}
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = manualInput.trim();
    if (!val) return;
    if (soundEnabled) playSuccessBeep();
    onCodeDetected(val, 'MANUAL_OR_BLUETOOTH');
    setManualInput('');
  };

  return (
    <div className="space-y-3">
      {/* Entrada Manual / Leitor Bluetooth (sempre pronta para bipagem como teclado) */}
      <form onSubmit={handleManualSubmit} className="flex gap-2">
        <div className="relative flex-1">
          <Keyboard className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder={placeholder}
            className="w-full pl-9 pr-3 py-3 rounded-xl bg-zinc-900 border border-zinc-700 text-sm text-white placeholder-zinc-500 focus:border-red-500 outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => (cameraActive ? stopCamera() : startCamera())}
          className={`px-4 py-3 rounded-xl font-black text-xs flex items-center gap-2 transition-all cursor-pointer ${
            cameraActive
              ? 'bg-zinc-800 text-red-400 border border-red-500/50'
              : 'bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-900/40'
          }`}
        >
          {cameraActive ? <CameraOff className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
          <span className="hidden sm:inline">{cameraActive ? 'Fechar Câmera' : 'Abrir Câmera'}</span>
        </button>
      </form>

      {cameraError && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-500/50 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Viewport da Câmera Traseira iPhone 15 Pro */}
      <div className={cameraActive ? 'relative rounded-2xl overflow-hidden border-2 bg-black ' + (flashGreen ? 'border-emerald-400' : 'border-red-600/60') : 'hidden'}>
        <video ref={videoRef} playsInline muted className="w-full max-h-72 object-cover" />
        <canvas ref={canvasRef} className="hidden" />

        {/* Mira de leitura demarcada */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className={`w-64 h-36 rounded-xl border-2 transition-colors ${flashGreen ? 'border-emerald-400 bg-emerald-500/20' : 'border-red-500/80'}`}>
            <div className="w-full h-0.5 bg-red-500/90 mt-16 animate-pulse" />
          </div>
        </div>

        {flashGreen && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-black flex items-center gap-1.5 shadow-lg">
            <CheckCircle2 className="w-4 h-4" /> CÓDIGO LIDO!
          </div>
        )}

        {/* Controles rápidos: Lanterna + Som */}
        <div className="absolute bottom-3 right-3 flex gap-2">
          {torchSupported && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`p-2.5 rounded-full ${torchOn ? 'bg-amber-500 text-black' : 'bg-black/70 text-white'} border border-white/20`}
              title="Lanterna"
            >
              <Flashlight className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSoundEnabled(v => !v)}
            className="p-2.5 rounded-full bg-black/70 text-white border border-white/20"
            title={soundEnabled ? 'Desativar bip' : 'Ativar bip'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
