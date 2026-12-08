import { FixBadge } from '../ui/votes';
import { ChevronRight, LogOut, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { coin, signed, when } from '../lib/format';
import { onBack } from '../lib/native';
import { useStore } from '../lib/store';
import { supabase } from '../lib/supabase';
import type { Transaction } from '../lib/types';
import { Button, Card, Coin, Section, cn, confirm, toast } from '../ui/kit';
import { errText, rpc } from '../lib/api';
import { PERSON_COLORS, personColor, useTheme } from '../lib/theme';
import { AdminScreen } from './Admin';
import { NotificationsCard } from '../ui/notifications';
import { unregisterThisDevice } from '../lib/push';
import { checkUpdate, currentVersion, type UpdateInfo } from '../lib/update';
import { applyOta, checkOta, useOta } from '../lib/ota';
import { isNative } from '../lib/native';
import { Download } from 'lucide-react';

const KIND: Record<Transaction['kind'], string> = {
  signup: 'Hoş geldin bonusu',
  bet: 'Kupon',
  payout: 'Kazanç',
  refund: 'İade',
  admin: 'Admin',
  reward: 'Maç ödülü',
  property: 'Emlak',
  rent: 'Emlak kirası',
  sponsor: 'Sponsorluk',
  sports: 'Futbol kuponu',
  achievement: 'Rekor ödülü',
  bank: 'Banka',
  transfer: 'Transfer',
  award: 'Dönem ödülü',
};

export function ProfileScreen() {
  const me = useStore((s) => s.me)!;
  const queue = useStore((s) => s.queue);
  const profiles = useStore((s) => s.profiles);
  const players = useStore((s) => s.players);
  const [admin, setAdmin] = useState(false);
  const [tx, setTx] = useState<Transaction[]>([]);
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  const ota = useOta();
  const bank = useStore((s) => s.bank);
  const openLoan = bank.loan && bank.loan.status !== 'closed' ? bank.loan.outstanding : 0;
  const net = Math.round((me.balance + (bank.account?.deposit ?? 0) - openLoan) * 100) / 100;
  useEffect(() => {
    checkUpdate(true).then(setUpd);
  }, []);

  useEffect(() => {
    supabase
      .from('transactions')
      .select('*')
      .eq('user_id', me.id)
      .order('id', { ascending: false })
      .limit(60)
      .then(({ data }) => data && setTx(data.map((t: any) => ({ ...t, amount: Number(t.amount), balance_after: Number(t.balance_after) }))));
  }, [me.id, me.balance]);

  useEffect(() => {
    if (!admin) return;
    return onBack(() => {
      setAdmin(false);
      return true;
    });
  }, [admin]);

  if (admin) return <AdminScreen onBack={() => setAdmin(false)} />;

  const pendingUsers = profiles.filter((p) => p.status === 'pending').length;
  const player = players.find((p) => p.id === me.player_id);

  return (
    <div className="space-y-5 pt-2">
      <Card className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2 font-display text-2xl font-bold">
            {me.display_name} <FixBadge userId={me.id} />
          </div>
          <div className="text-sm text-dim">
            @{me.username}
            {player ? ` · oyuncu: ${player.name}` : ' · oyuncu profiline bağlı değil'}
          </div>
        </div>
        <div className="text-right">
          <Coin value={coin(me.balance)} className="font-display text-2xl text-brass" />
          {Math.abs(net - me.balance) >= 0.01 && <div className="text-xs text-dim num">Net varlık {coin(net)}</div>}
        </div>
      </Card>

      {upd && (
        <a href={upd.url} className="flex w-full items-center gap-3 rounded-2xl bg-brass px-4 py-4 text-pitch active:bg-brass-deep">
          <Download />
          <div className="flex-1">
            <div className="font-semibold">Yeni sürüm hazır</div>
            <div className="text-sm text-pitch/75">Dokunup indirin, sonra açılan dosyayı kurun.</div>
          </div>
        </a>
      )}

      {me.is_admin && (
        <button onClick={() => setAdmin(true)} className="flex w-full items-center gap-3 rounded-2xl bg-brass/15 px-4 py-4 text-left active:bg-brass/25">
          <ShieldCheck className="text-brass" />
          <div className="flex-1">
            <div className="font-semibold text-brass">Admin paneli</div>
            <div className="text-sm text-chrome">
              {queue.length} maç ve {pendingUsers} kullanıcı onay bekliyor
            </div>
          </div>
          <ChevronRight className="text-chrome" />
        </button>
      )}

      <AppearanceCard />

      <NotificationsCard />

      <Section title="Hesap hareketleri">
        <Card className="divide-y divide-line/50 py-0">
          {tx.length === 0 && <p className="py-4 text-center text-sm text-dim">Henüz hareket yok.</p>}
          {tx.map((t) => (
            <div key={t.id} className="flex items-center justify-between py-3">
              <div>
                <div className="font-medium">{t.note || KIND[t.kind]}</div>
                <div className="text-xs text-dim">{when(t.created_at)}</div>
              </div>
              <div className="text-right num">
                <div className={cn('font-semibold', t.amount > 0 ? 'text-win' : 'text-chalk')}>{signed(t.amount)}</div>
                <div className="text-xs text-dim">{coin(t.balance_after)}</div>
              </div>
            </div>
          ))}
        </Card>
      </Section>

      <Button
        className="w-full"
        onClick={async () => {
          if (await confirm('Çıkış yapılsın mı?', undefined, 'Çıkış yap')) {
            await unregisterThisDevice();
            await supabase.auth.signOut();
          }
        }}
      >
        <LogOut size={18} /> Çıkış yap
      </Button>
      <p className="text-center text-xs text-dim">
        Sürüm {__APP_VERSION__}
        {isNative && ota.native ? ` (APK ${ota.native})` : ''}
      </p>
      {isNative && currentVersion > 0 && <OtaLine />}
    </div>
  );
}

function OtaLine() {
  const { state } = useOta();
  const text =
    state.s === 'checking' ? 'Güncelleme kontrol ediliyor…'
    : state.s === 'current' ? 'Güncel'
    : state.s === 'downloading' ? `Sürüm ${state.version} indiriliyor…`
    : state.s === 'ready' ? `Sürüm ${state.version} hazır`
    : state.s === 'needs_apk' ? `Sürüm ${state.latest} için yeni APK gerekiyor (yukarıdaki kart)`
    : state.s === 'error' ? `Güncelleme hatası: ${state.message}`
    : 'Güncelleme henüz kontrol edilmedi';
  return (
    <div className="flex items-center justify-center gap-3 text-xs">
      <span className={state.s === 'error' ? 'text-loss' : 'text-dim'}>{text}</span>
      {state.s === 'ready' ? (
        <button onClick={() => applyOta()} className="font-semibold text-brass">Şimdi yükle</button>
      ) : state.s !== 'checking' && state.s !== 'downloading' ? (
        <button onClick={() => checkOta(true)} className="font-semibold text-chrome">Kontrol et</button>
      ) : null}
    </div>
  );
}

/** Görünüm: tema ve kişi rengi */
function AppearanceCard() {
  const me = useStore((s) => s.me)!;
  const refresh = useStore((s) => s.refresh);
  const mode = useTheme((s) => s.mode);
  const setMode = useTheme((s) => s.set);
  const mine = personColor(me.id, me.color);
  return (
    <Card className="space-y-3">
      <div className="font-semibold">Görünüm</div>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-pitch p-1">
        {([['dark', 'Koyu'], ['light', 'Aydınlık'], ['system', 'Telefona göre']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setMode(k)} className={cn('h-9 rounded-md text-sm font-semibold', mode === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>
            {l}
          </button>
        ))}
      </div>
      <div className="text-sm text-chrome">Rengin: listelerde ve grafiklerde seni bu renkle görürler.</div>
      <div className="flex flex-wrap gap-2">
        {PERSON_COLORS.map((c) => (
          <button
            key={c}
            aria-label={`Renk ${c}`}
            onClick={async () => {
              try {
                await rpc('set_my_color', { p_color: c });
                await refresh('me', 'profiles');
              } catch (e) {
                toast(errText(e), 'error');
              }
            }}
            className={cn('size-9 rounded-full ring-offset-2 ring-offset-felt transition', mine === c ? 'ring-2 ring-chalk' : '')}
            style={{ background: c }}
          />
        ))}
      </div>
    </Card>
  );
}
