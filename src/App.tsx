import React, { useRef, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Camera, Thermometer, RefreshCcw, ShieldAlert, Save, UploadCloud, Settings, CheckCircle2, AlertTriangle } from 'lucide-react';

// Load credentials from environment variables
const API_KEY = import.meta.env.VITE_API_KEY;
const CLIENT_ID = import.meta.env.VITE_CLIENT_ID;

const DISCOVERY_DOCS = [
    "https://www.googleapis.com/discovery/v1/apis/drive/v3/rest",
    "https://www.googleapis.com/discovery/v1/apis/gmail/v1/rest"
];
const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/gmail.send';

declare global {
    interface Window {
        gapi: any;
    }
}

const App: React.FC = () => {
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [lastResult, setLastResult] = useState<{
        items: { label: string; temp: number; x: number; y: number; w: number; h: number }[];
    } | null>(null);
    const [status, setStatus] = useState<'idle' | 'processing' | 'error'>('idle');
    const [gapiReady, setGapiReady] = useState(false);
    const [isSignedIn, setIsSignedIn] = useState(false);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error'; visible: boolean }>({ message: '', type: 'success', visible: false });
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [alertThreshold, setAlertThreshold] = useState(40.0);
    const [alertEmail, setAlertEmail] = useState('');

    useEffect(() => {
        startCamera();

        const script = document.getElementById('gapi-script');
        if (script) {
            script.onload = () => {
                window.gapi.load('client:auth2', initClient);
            };
        }
    }, []);

    const initClient = () => {
        window.gapi.client.init({
            apiKey: API_KEY,
            clientId: CLIENT_ID,
            discoveryDocs: DISCOVERY_DOCS,
            scope: SCOPES
        }).then(() => {
            setGapiReady(true);
            const authInstance = window.gapi.auth2.getAuthInstance();
            setIsSignedIn(authInstance.isSignedIn.get());
            authInstance.isSignedIn.listen(setIsSignedIn);
        }).catch((error: any) => {
            console.error("Error initializing GAPI client:", error);
            showToast('Google APIの初期化に失敗しました。', 'error');
        });
    };

    const showToast = (message: string, type: 'success' | 'error') => {
        setToast({ message, type, visible: true });
        setTimeout(() => setToast({ message: '', type: 'success', visible: false }), 4000);
    };

    const startCamera = async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment' }
            });
            if (videoRef.current) {
                videoRef.current.srcObject = stream;
            }
        } catch (err) {
            console.error("Camera access error:", err);
            setStatus('error');
        }
    };

    const handleScan = async () => {
        if (!videoRef.current || !canvasRef.current || status === 'processing') return;

        setStatus('processing');
        const canvas = canvasRef.current;
        const video = videoRef.current;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.drawImage(video, 0, 0);
            const imageData = canvas.toDataURL('image/jpeg');

            try {
                const response = await fetch('/.netlify/functions/detect', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image: imageData })
                });

                if (!response.ok) throw new Error('API Error');
                const data = await response.json();
                if (data.error) throw new Error('AI Error');

                const result = { items: data.items || [] };
                setLastResult(result);
                setStatus('idle');

                const hotItems = result.items.filter(item => item.temp > alertThreshold);
                if (hotItems.length > 0 && alertEmail) {
                    sendAlertEmail(hotItems);
                }

            } catch (err) {
                console.error("Fetch/AI Error:", err);
                setStatus('error');
                setTimeout(() => setStatus('idle'), 3000); // Reset after 3s
            }
        }
    };

    const blobToBase64 = (blob: Blob): Promise<string> => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    };

    const sendAlertEmail = async (hotItems: any[]) => {
        if (!isSignedIn) {
            showToast('Gmail送信にはGoogleサインインが必要です。', 'error');
            return;
        }

        showToast('温度アラートを送信しています...', 'success');
        const imageBlob = await generateImageBlob();
        if (!imageBlob) {
            showToast('アラート画像の生成に失敗しました。', 'error');
            return;
        }

        const imageBase64 = await blobToBase64(imageBlob);
        const subject = '🔥 温度アラート: 高温の物体が検出されました';
        const itemsList = hotItems.map(item => `- ${item.label}: ${item.temp}°C`).join('\n');
        const body = `Thermal Senseが設定された閾値(${alertThreshold}°C)を超える物体を検出しました。\n\n検出されたアイテム:\n${itemsList}\n\n詳細は添付画像をご確認ください。`;

        const email = [
            `To: ${alertEmail}`,
            `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`,
            'MIME-Version: 1.0',
            'Content-Type: multipart/mixed; boundary="thermal_sense_boundary"',
            '',
            '--thermal_sense_boundary',
            'Content-Type: text/plain; charset="UTF-8"',
            '',
            body,
            '',
            '--thermal_sense_boundary',
            'Content-Type: image/png',
            'Content-Transfer-Encoding: base64',
            `Content-Disposition: attachment; filename="thermal_alert_${new Date().toISOString()}.png"`,
            '',
            imageBase64,
            '',
            '--thermal_sense_boundary--'
        ].join('\n');

        try {
            const response = await window.gapi.client.gmail.users.messages.send({
                'userId': 'me',
                'resource': {
                    'raw': btoa(unescape(encodeURIComponent(email))).replace(/\+/g, '-').replace(/\//g, '_')
                }
            });
            if (response.status === 200) {
                showToast('アラートメールを送信しました。', 'success');
            } else {
                throw new Error('Failed to send email');
            }
        } catch (error) {
            console.error('Email send error:', error);
            showToast('アラートメールの送信に失敗しました。', 'error');
        }
    };

    const generateImageBlob = (): Promise<Blob | null> => {
        return new Promise((resolve) => {
            if (!videoRef.current || !canvasRef.current) {
                resolve(null);
                return;
            }

            const canvas = canvasRef.current;
            const video = videoRef.current;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                resolve(null);
                return;
            }

            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            if (lastResult) {
                const scaleX = canvas.width / 1000;
                const scaleY = canvas.height / 1000;
                lastResult.items.forEach(item => {
                    const x = item.x * scaleX, y = item.y * scaleY, w = item.w * scaleX, h = item.h * scaleY;
                    const isHot = item.temp > alertThreshold;
                    ctx.strokeStyle = isHot ? '#EF4444' : '#3B82F6';
                    ctx.lineWidth = 3;
                    ctx.strokeRect(x, y, w, h);
                    const label = `${item.label} | ${item.temp}°C`;
                    ctx.font = 'bold 16px sans-serif';
                    const textMetrics = ctx.measureText(label);
                    const textWidth = textMetrics.width, textHeight = 16, padding = 8;
                    ctx.fillStyle = isHot ? '#EF4444' : '#3B82F6';
                    ctx.fillRect(x, y - textHeight - padding, textWidth + padding * 2, textHeight + padding);
                    ctx.fillStyle = '#FFFFFF';
                    ctx.fillText(label, x + padding, y - padding / 2 - 2);
                });
            }
            canvas.toBlob(resolve, 'image/png');
        });
    };

    const handleSave = async () => {
        const blob = await generateImageBlob();
        if (blob) {
            const link = document.createElement('a');
            link.download = `thermal-scan-${new Date().toISOString()}.png`;
            link.href = URL.createObjectURL(blob);
            link.click();
            URL.revokeObjectURL(link.href);
        } else {
            showToast('画像の保存に失敗しました。', 'error');
        }
    };

    const handleUpload = async () => {
        if (!gapiReady) {
            showToast('Google APIの準備ができていません。', 'error');
            return;
        }
        if (!isSignedIn) {
            try {
                await window.gapi.auth2.getAuthInstance().signIn();
                // signIn() will trigger the listener, which updates isSignedIn state.
                // We proceed after the user is signed in.
            } catch (error) {
                showToast('Googleサインインに失敗しました。', 'error');
                return;
            }
        }

        showToast('画像を生成しています...', 'success');
        const blob = await generateImageBlob();

        if (blob) {
            showToast('Google Driveにアップロード中...', 'success');

            const metadata = {
                name: `thermal-scan-${new Date().toISOString()}.png`,
                mimeType: 'image/png',
                parents: ['root']
            };

            const form = new FormData();
            form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
            form.append('file', blob);

            try {
                const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
                    method: 'POST',
                    headers: new Headers({ 'Authorization': 'Bearer ' + window.gapi.auth2.getAuthInstance().currentUser.get().getAuthResponse().access_token }),
                    body: form,
                });

                if (!res.ok) throw new Error('Upload failed');

                await res.json();
                showToast('アップロードが完了しました。', 'success');

            } catch (error) {
                console.error("Upload error:", error);
                showToast('アップロードに失敗しました。', 'error');
            }
        } else {
            showToast('画像の生成に失敗しました。', 'error');
        }
    };

    const handleSettings = () => setIsSettingsOpen(!isSettingsOpen);

    const handleSaveSettings = () => {
        setIsSettingsOpen(false);
        showToast('設定を保存しました。', 'success');
    };

    return (
        <div className="h-screen bg-slate-950 text-slate-50 flex flex-col items-center justify-center safe-p-4 font-sans">
            <AnimatePresence>
                {isSettingsOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="absolute inset-0 bg-black/60 backdrop-blur-sm z-40 flex items-center justify-center"
                        onClick={() => setIsSettingsOpen(false)}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.9 }}
                            className="w-full max-w-sm bg-slate-900 rounded-2xl p-6 border border-slate-800"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <h2 className="text-xl font-bold mb-4">アラート設定</h2>
                            <div className="space-y-4">
                                <div>
                                    <label htmlFor="threshold" className="block text-sm font-medium text-slate-400 mb-1">温度閾値 (°C)</label>
                                    <input
                                        type="number"
                                        id="threshold"
                                        value={alertThreshold}
                                        onChange={(e) => setAlertThreshold(parseFloat(e.target.value))}
                                        className="w-full px-3 py-2 bg-slate-800 rounded-md border border-slate-700 focus:ring-2 focus:ring-red-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label htmlFor="email" className="block text-sm font-medium text-slate-400 mb-1">通知先メールアドレス</label>
                                    <input
                                        type="email"
                                        id="email"
                                        value={alertEmail}
                                        onChange={(e) => setAlertEmail(e.target.value)}
                                        placeholder="user@example.com"
                                        className="w-full px-3 py-2 bg-slate-800 rounded-md border border-slate-700 focus:ring-2 focus:ring-red-500 outline-none"
                                    />
                                </div>
                                <button
                                    onClick={handleSaveSettings}
                                    className="w-full py-2 bg-red-600 hover:bg-red-500 rounded-md font-bold transition-colors"
                                >
                                    保存する
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
                {toast.visible && (
                    <motion.div
                        initial={{ opacity: 0, y: -20, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -10, scale: 0.95 }}
                        className="absolute top-5 z-50"
                    >
                        <div className={`flex items-center gap-3 px-4 py-2 rounded-full shadow-lg ${toast.type === 'success' ? 'bg-green-600/80' : 'bg-red-600/80'} backdrop-blur-md`}>
                            {toast.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                            <span className="text-sm font-medium">{toast.message}</span>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            <div className="relative w-full max-w-md h-full flex flex-col">

                {/* Top Bar */}
                <motion.header
                    initial={{ opacity: 0, y: -20 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="absolute top-0 left-0 right-0 z-10 flex items-center justify-between p-4 bg-black/30 backdrop-blur-md rounded-b-2xl"
                >
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 bg-red-500 rounded-lg flex items-center justify-center shadow-lg shadow-red-500/20">
                            <Thermometer className="text-white" size={20} />
                        </div>
                        <div>
                            <h1 className="text-md font-bold tracking-tight">Thermal Sense</h1>
                        </div>
                    </div>
                    <div className="flex gap-3 items-center">
                        {status === 'processing' && <RefreshCcw className="animate-spin text-slate-400" size={18} />}
                        {status === 'error' && <ShieldAlert className="text-red-500" size={18} />}
                    </div>
                </motion.header>

                {/* Main Content */}
                <main className="flex-1 flex flex-col justify-center items-center pt-20 pb-28">
                    {/* Camera Viewport */}
                    <div className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden shadow-2xl bg-slate-900">
                        <video
                            ref={videoRef}
                            autoPlay
                            playsInline
                            className="w-full h-full object-cover"
                        />

                        {/* Detection Overlay */}
                        <div className="absolute inset-0 pointer-events-none">
                            <AnimatePresence>
                                {lastResult && lastResult.items.map((item, i) => (
                                    <motion.div
                                        key={i}
                                        initial={{ opacity: 0, scale: 0.9 }}
                                        animate={{ opacity: 1, scale: 1 }}
                                        exit={{ opacity: 0 }}
                                        style={{
                                            left: `${(item.x / 1000) * 100}%`,
                                            top: `${(item.y / 1000) * 100}%`,
                                            width: `${(item.w / 1000) * 100}%`,
                                            height: `${(item.h / 1000) * 100}%`,
                                        }}
                                        className={`absolute border-2 ${item.temp > 40 ? 'border-red-500 shadow-[0_0_15px_rgba(239,68,68,0.5)]' : 'border-blue-500'} rounded-lg transition-colors duration-500`}
                                    >
                                        <div className={`absolute -top-7 left-0 px-2 py-0.5 rounded-t-md text-xs font-bold whitespace-nowrap ${item.temp > 40 ? 'bg-red-500 text-white' : 'bg-blue-500 text-white'}`}>
                                            {item.label} | {item.temp}°C
                                        </div>
                                    </motion.div>
                                ))}
                            </AnimatePresence>
                        </div>

                        {/* Scanning Line */}
                        {status === 'processing' && (
                            <motion.div
                                initial={{ top: '0%' }}
                                animate={{ top: '100%' }}
                                transition={{ duration: 1.5, repeat: Infinity, ease: "linear" }}
                                className="absolute left-0 right-0 h-0.5 bg-red-400 opacity-70 shadow-[0_0_10px_rgba(248,113,113,0.8)] z-10"
                            />
                        )}
                    </div>
                </main>

                {/* Command Bar */}
                <motion.footer
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="absolute bottom-0 left-0 right-0 z-10 p-4"
                >
                    <div className="w-full bg-black/30 backdrop-blur-md rounded-2xl flex items-center justify-around p-2">
                        <button onClick={handleSave} className="p-3 text-slate-400 hover:text-white transition-colors"><Save size={24} /></button>
                        <button onClick={handleUpload} className="p-3 text-slate-400 hover:text-white transition-colors"><UploadCloud size={24} /></button>

                        <button
                            onClick={handleScan}
                            disabled={status === 'processing'}
                            className={`w-16 h-16 rounded-full flex items-center justify-center transition-all active:scale-90 ${
                                status === 'processing'
                                ? 'bg-slate-700 text-slate-400 cursor-not-allowed'
                                : 'bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-600/30'
                            }`}
                        >
                            <Camera size={28} />
                        </button>

                        <button onClick={handleSettings} className="p-3 text-slate-400 hover:text-white transition-colors"><Settings size={24} /></button>
                        {/* Placeholder for gallery link or other icon */}
                        <div className="w-12 h-12"></div>
                    </div>
                </motion.footer>

                <canvas ref={canvasRef} className="hidden" />
            </div>
        </div>
    );
};

export default App;
