import { StrictMode } from 'react';
import { Capacitor } from '@capacitor/core';
import { createRoot } from 'react-dom/client';
import { initTheme } from './lib/theme';
import App from './App';
import './index.css';
import { initNative } from './lib/native';
import { initOta } from './lib/ota';

initNative();
initOta();
// Android uygulamasında klavye alanını yerel taraf ayırıyor; tarayıcı birimiyle (dvh) ikinci kez küçülmesin
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('native');
initTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
