// Maç sonu oyuncu onayı, şike bildirimi ve admin şike kararı
import { AlertTriangle, Check, Gavel, ShieldAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { rpc } from '../lib/api';
import { coin } from '../lib/format';
import { thump } from '../lib/native';
import { supabase } from '../lib/supabase';
import { usePlayerName, useStore } from '../lib/store';
import type { MatchReport, MatchRow, MatchVote } from '../lib/types';
import { Button, Card, Sheet, cn, confirm, inputCls, toast } from './kit';

const lineupOf = (m: MatchRow) => [m.a_f, m.a_k, m.b_f, m.b_k];

/** Maçtaki hesabı olan oyuncular (oy verenler) ve gereken onay sayısı */
export function useTally(m: MatchRow) {
  const profiles = useStore((s) => s.profiles);
  const votes = useStore((s) => s.votes).filter((v) => v.match_id === m.id);
  const voters = profiles.filter((p) => p.status === 'active' && p.player_id && lineupOf(m).includes(p.player_id));
  const needed = Math.ceil(voters.length * 0.75);
  const approvals = votes.filter((v) => v.approve).length;
  const rejections = votes.filter((v) => !v.approve).length;
  return { voters, votes, needed, approvals, rejections, passed: approvals >= needed };
}

/** Maç sekmesinin üstünde: onayımı bekleyen ya da kupon yaptığım biten maçlar */
export function PendingVotes() {
  const me = useStore((s) => s.me)!;
  const queue = useStore((s) => s.queue);
  const myBets = useStore((s) => s.myBets);
  const list = queue.filter(
    (m) =>
      (m.status === 'pending' && !!me.player_id && lineupOf(m).includes(me.player_id)) ||
      (!lineupOf(m).includes(me.player_id ?? '') && myBets.some((b) => b.match_id === m.id)),
  );
  if (!list.length) return null;
  return (
    <div className="mb-4 space-y-2">
      {list.map((m) => (
        <VoteCard key={m.id} m={m} />
      ))}
    </div>
  );
}

function VoteCard({ m }: { m: MatchRow }) {
  const me = useStore((s) => s.me)!;
  const name = usePlayerName();
  const t = useTally(m);
  const mine = t.votes.find((v) => v.user_id === me.id);
  const isVoter = t.voters.some((p) => p.id === me.id);
  const [sheet, setSheet] = useState<'object' | 'report' | null>(null);
  const refresh = useStore((s) => s.refresh);
  const approve = async () => {
    await rpc('vote_match', { p_match: m.id, p_approve: true, p_accused: null, p_note: null });
    thump();
    toast('Sonucu onayladın');
    await refresh('votes', 'queue');
  };
  return (
    <Card className="space-y-3 ring-1 ring-brass/40">
      <div className="flex items-start gap-2.5">
        <ShieldAlert size={20} className="mt-0.5 shrink-0 text-brass" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{isVoter ? (m.status === 'pending' ? 'Maç sonucunu onayla' : 'Maç kontrol ediliyor') : 'Kupon yaptığın maç onay bekliyor'}</div>
          <div className="truncate text-sm text-chrome">
            {name(m.a_f)} & {name(m.a_k)} – {name(m.b_f)} & {name(m.b_k)}
          </div>
        </div>
      </div>
      {m.status === 'pending' && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {t.voters.map((p) => {
            const v = t.votes.find((x) => x.user_id === p.id);
            return (
              <span key={p.id} className={cn('flex items-center gap-1 rounded-full px-2 py-1', !v ? 'bg-pitch text-dim' : v.approve ? 'bg-win/15 text-win' : 'bg-loss/15 text-loss')}>
                {v ? v.approve ? <Check size={12} /> : <X size={12} /> : null}
                {p.display_name}
              </span>
            );
          })}
          <span className="px-1 py-1 text-dim">
            {t.approvals}/{t.needed} onay gerekli
          </span>
        </div>
      )}
      {isVoter && m.status === 'pending' ? (
        <>
          {mine && (
            <p className="text-sm text-dim">
              {mine.approve ? 'Onayladın.' : `İtiraz ettin${mine.accused ? ` (şike: ${name(mine.accused)})` : ''}.`} Admin karar verene kadar değiştirebilirsin.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant={mine?.approve ? 'ghost' : 'brass'} disabled={mine?.approve} onClick={approve}>
              <Check size={17} /> Onayla
            </Button>
            <Button variant="danger" onClick={() => setSheet('object')}>
              <AlertTriangle size={17} /> İtiraz et
            </Button>
          </div>
          <p className="text-xs text-dim">{t.needed} onay gelmezse maç iptal olur, bütün kuponlar iade edilir.</p>
        </>
      ) : !isVoter ? (
        <Button size="sm" className="w-full" onClick={() => setSheet('report')}>
          <AlertTriangle size={16} /> Şike bildir
        </Button>
      ) : (
        <p className="text-sm text-dim">Maçı yöneten kişi onaya gönderince oylama başlar.</p>
      )}
      <AccuseSheet m={m} mode={sheet} onClose={() => setSheet(null)} />
    </Card>
  );
}

/** İtiraz (oy) ya da şike bildirimi: oyuncu seçimi ve not */
function AccuseSheet({ m, mode, onClose }: { m: MatchRow; mode: 'object' | 'report' | null; onClose: () => void }) {
  const me = useStore((s) => s.me)!;
  const name = usePlayerName();
  const refresh = useStore((s) => s.refresh);
  const [who, setWho] = useState<string | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (mode) {
      setWho(null);
      setNote('');
    }
  }, [mode]);
  const others = lineupOf(m).filter((p) => p !== me.player_id);
  const submit = async () => {
    if (mode === 'object') {
      await rpc('vote_match', { p_match: m.id, p_approve: false, p_accused: who, p_note: note || null });
      toast('İtirazın kaydedildi');
    } else {
      await rpc('report_fix', { p_match: m.id, p_accused: who, p_note: note || null });
      toast('Bildirimin admine iletildi');
    }
    thump();
    await refresh('votes', 'queue', 'current');
    onClose();
  };
  return (
    <Sheet open={!!mode} onClose={onClose} title={mode === 'object' ? 'Sonuca itiraz' : 'Şike bildir'}>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="text-sm text-chrome">{mode === 'object' ? 'Şike yapan var mı?' : 'Kim şike yaptı?'}</div>
          {mode === 'object' && (
            <button onClick={() => setWho(null)} className={cn('flex w-full items-center rounded-xl px-4 py-3 text-left', who === null ? 'bg-felt-2 ring-1 ring-brass' : 'bg-pitch')}>
              Şike yok, skor ya da maç hatalı
            </button>
          )}
          {others.map((p) => (
            <button key={p} onClick={() => setWho(p)} className={cn('flex w-full items-center rounded-xl px-4 py-3 text-left font-semibold', who === p ? 'bg-felt-2 ring-1 ring-loss' : 'bg-pitch')}>
              {name(p)}
            </button>
          ))}
        </div>
        <textarea className={cn(inputCls, 'h-20 resize-none py-2')} maxLength={200} placeholder="Kısa not (isteğe bağlı)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button variant="danger" size="lg" className="w-full" disabled={mode === 'report' && !who} onClick={submit}>
          {mode === 'object' ? 'İtiraz et' : 'Bildir'}
        </Button>
        <p className="text-xs text-dim">
          {mode === 'object'
            ? 'Oyuncuların en az ¾’ü onaylamazsa maç iptal olur ve kuponlar iade edilir. Şikeyi admin değerlendirir.'
            : 'Bildirimin oy sayılmaz; admin maçı onaylamadan önce görür.'}
        </p>
      </div>
    </Sheet>
  );
}

/** Admin: oylar, bildirimler ve şike kararı */
export function AdminFixPanel({ m, onDone }: { m: MatchRow; onDone: () => void }) {
  const name = usePlayerName();
  const profiles = useStore((s) => s.profiles);
  const fixes = useStore((s) => s.fixes);
  const t = useTally(m);
  const [reports, setReports] = useState<MatchReport[]>([]);
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  const [fine, setFine] = useState('1000');
  const [note, setNote] = useState('');
  useEffect(() => {
    supabase.from('match_reports').select('*').eq('match_id', m.id).then(({ data }) => setReports((data ?? []) as MatchReport[]));
  }, [m.id]);
  const pname = (uid: string) => profiles.find((p) => p.id === uid)?.display_name ?? '?';
  const accusedCount = (pid: string) => t.votes.filter((v) => v.accused === pid).length + reports.filter((r) => r.accused === pid).length;
  return (
    <Card className="space-y-3 bg-pitch">
      <div className="flex items-center justify-between">
        <div className="font-semibold">Oyuncu onayı</div>
        <span className={cn('text-sm font-semibold', t.passed ? 'text-win' : 'text-brass')}>
          {t.approvals}/{t.needed} onay{t.rejections ? ` · ${t.rejections} itiraz` : ''}
        </span>
      </div>
      <div className="space-y-1 text-sm">
        {t.voters.map((p) => {
          const v = t.votes.find((x) => x.user_id === p.id) as MatchVote | undefined;
          return (
            <div key={p.id} className="flex gap-2">
              <span className={cn('w-4 shrink-0', !v ? 'text-dim' : v.approve ? 'text-win' : 'text-loss')}>{!v ? '·' : v.approve ? '✓' : '✗'}</span>
              <span className="font-medium">{p.display_name}</span>
              <span className="min-w-0 flex-1 text-dim">
                {!v ? 'oy vermedi' : v.approve ? 'onayladı' : `itiraz${v.accused ? ` · şike: ${name(v.accused)}` : ''}${v.note ? ` · “${v.note}”` : ''}`}
              </span>
            </div>
          );
        })}
      </div>
      {reports.length > 0 && (
        <div className="space-y-1 border-t border-line/50 pt-2 text-sm">
          <div className="text-xs text-dim">Kupon yapanların bildirimleri</div>
          {reports.map((r) => (
            <div key={r.user_id}>
              <span className="font-medium">{pname(r.user_id)}</span>
              <span className="text-dim"> · şike: {name(r.accused)}{r.note ? ` · “${r.note}”` : ''}</span>
            </div>
          ))}
        </div>
      )}
      <Button variant="danger" className="w-full" onClick={() => setOpen(true)}>
        <Gavel size={17} /> Şike kararı ver
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Şike kararı">
        <div className="space-y-4">
          <div className="space-y-1.5">
            {lineupOf(m).map((p) => {
              const prior = fixes.filter((f) => f.player_id === p).length;
              const n = accusedCount(p);
              return (
                <button key={p} onClick={() => setWho(p)} className={cn('flex w-full items-center justify-between rounded-xl px-4 py-3 text-left', who === p ? 'bg-felt-2 ring-1 ring-loss' : 'bg-pitch')}>
                  <span className="font-semibold">{name(p)}</span>
                  <span className="text-xs text-dim">
                    {n ? `${n} kişi bildirdi` : ''}
                    {prior ? `${n ? ' · ' : ''}önceki şike ${prior}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-[1fr_2fr] gap-2">
            <input className={inputCls} inputMode="numeric" value={fine} onChange={(e) => setFine(e.target.value.replace(/[^0-9]/g, ''))} />
            <input className={inputCls} placeholder="Not (herkes görür)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <p className="text-xs text-dim">
            Maç iptal edilir, bütün kuponlar iade edilir, seçilen oyuncudan {coin(Number(fine) || 0)} coin ceza kesilir (bakiyesi kadar) ve kaydı herkese görünür. 2. kararından
            itibaren oynadığı sonraki 3 maç bahise kapalı açılır.
          </p>
          <Button
            variant="danger"
            size="lg"
            className="w-full"
            disabled={!who}
            onClick={async () => {
              if (!(await confirm(`${name(who!)} için şike kararı verilsin mi?`, 'Bu işlem geri alınamaz.', 'Karar ver', true))) return;
              const r = await rpc<{ fine: number; count: number; bet_ban_matches: number }>('admin_rule_fix', { p_match: m.id, p_player: who, p_fine: Number(fine) || 0, p_note: note || null });
              toast(`Şike kararı verildi: ${coin(r.fine)} coin ceza${r.bet_ban_matches ? `, ${r.bet_ban_matches} maç bahis yasağı` : ''}`);
              setOpen(false);
              onDone();
            }}
          >
            Kararı uygula
          </Button>
        </div>
      </Sheet>
    </Card>
  );
}

/** Sıralama ve profilde şike rozeti */
export function FixBadge({ userId }: { userId: string }) {
  const n = useStore((s) => s.fixes.filter((f) => f.user_id === userId).length);
  if (!n) return null;
  return <span className="rounded-full bg-loss/15 px-2 py-0.5 text-[11px] font-bold text-loss">şike{n > 1 ? ` ×${n}` : ''}</span>;
}
