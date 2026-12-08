import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.langirt.ekonomi',
  appName: 'Langırt Ekonomi',
  webDir: 'dist',
  android: { backgroundColor: '#0A2A21' },
  plugins: {
    StatusBar: { backgroundColor: '#0A2A21', style: 'DARK', overlaysWebView: false },
    // Kenar boşluklarını (durum çubuğu, gezinme çubuğu, klavye) MainActivity ayarlıyor. Capacitor da ayrıca klavye
    // kadar boşluk bırakınca ekran iki kez daralıyordu; onunkini kapatıyoruz.
    SystemBars: { insetsHandling: 'disable' },
    PushNotifications: { presentationOptions: ['badge', 'sound', 'alert'] },
    // Kendi sunucumuzdan (Supabase Storage) otomatik web güncellemesi. Capgo bulutu ve istatistik kullanılmaz.
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      updateUrl: '',
      channelUrl: '',
      appReadyTimeout: 15000,
      resetWhenUpdate: true,
      autoDeleteFailed: true,
      autoDeletePrevious: true,
    },
  },
};

export default config;
