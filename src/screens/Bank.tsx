import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Landmark, Send } from 'lucide-react';
import { Avatar, useColorOf } from '../ui/person';
import { useMemo, useState } from 'react';
import { installment, MIN_LOAN, MISS_LIMIT, pctText, TERMS, totalRepay } from '../../supabase/functions/_shared/bank.ts';
import { invoke, rpc } from '../lib/api';
import { coin, usd, when } from '../lib/format';
import { thump } from '../lib/native';
import { useStore } from '../lib/store';
import type { BankEvent } from '../lib/types';
import { Button, Card, Coin, Section, Sheet, cn, confirm, inputCls, toast } from '../ui/kit';

const parse = (raw: string) => {
  const n = Number(raw.replace(',', '.'));
  return raw !== '' && Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? Math.round(n * 100) / 100 : NaN;
};
const fmtIn = (n: number) => String(n).replace('.', ',');

const TIER_TEXT: Record<string, string> = {
  A: 'Çok iyi: düşük faiz, yüksek limit',
  B: 'İyi',
  C: 'Normal',
  D: 'Zayıf: faiz yüksek, limit düşük',
  E: 'Kötü: faiz iki katı',
};

export function BankScreen() {
  const me = useStore((s) => s.me)!;
  const { account, loan, quote, events } = useStore((s) => s.bank);
  const refresh = useStore((s) => s.refresh);
  const after = async (msg: string) => {
    thump();
    toast(msg);
    await refresh('bank', 'me', 'leaderboard', 'estate');
  };
  if (!quote) return <div className="py-12 text-center text-dim">Banka yükleniyor…</div>;
  const open = loan && loan.status !== 'closed' ? loan : null;
  const deposit = account?.deposit ?? 0;
  const score = quote.score;

  return (
    <div className="space-y-6 pt-4">
      <Card className="space-y-3">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-sm text-dim">Net varlığın</div>
            <Coin value={coin(Math.round((me.balance + deposit - (open?.outstanding ?? 0)) * 100) / 100)} className="font-display text-3xl text-brass" />
          </div>
          <div className="text-right">
            <div className="text-sm text-dim">Kredi notu</div>
            <div className="font-display text-3xl font-bold num">
              {score} <span className="text-xl text-chrome">{quote.tier}</span>
            </div>
          </div>
        </div>
        <div className="relative h-2 overflow-hidden rounded-full bg-pitch">
          <div className={cn('h-full rounded-full', score >= 650 ? 'bg-win' : score >= 500 ? 'bg-brass' : 'bg-loss')} style={{ width: `${score / 10}%` }} />
        </div>
        <p className="text-sm text-dim">
          {TIER_TEXT[quote.tier]}. Zamanında ödenen her taksit +4, kaçırılan taksit −40, el koyma −100. Gecikmesiz kapanan kredi +25.
        </p>
      </Card>

      {!quote.enabled && <p className="rounded-xl bg-loss/15 px-4 py-3 text-sm text-loss">Banka admin tarafından geçici olarak kapatıldı. Ödeme ve para çekme yapılabilir.</p>}

      {open ? <LoanCard /> : <NewLoan onDone={after} />}
      <DepositCard onDone={after} />
      <TransferCard onDone={after} />

      {events.length > 0 && (
        <Section title="Banka hareketleri">
          <div className="divide-y divide-line/50 rounded-2xl bg-felt">
            {events.slice(0, 30).map((e) => (
              <EventRow key={e.id} e={e} />
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

const EV: Record<BankEvent['kind'], [string, 'in' | 'out' | 'neutral' | 'bad']> = {
  loan: ['Kredi çekildi', 'in'],
  interest: ['Kredi faizi', 'neutral'],
  payment: ['Kredi ödemesi', 'out'],
  missed: ['Taksit ödenemedi', 'bad'],
  seize: ['Banka el koydu', 'bad'],
  closed: ['Kredi kapandı', 'neutral'],
  deposit: ['Mevduata yatırıldı', 'out'],
  withdraw: ['Mevduattan çekildi', 'in'],
  deposit_interest: ['Mevduat faizi', 'in'],
};
function EventRow({ e }: { e: BankEvent }) {
  const [label, tone] = EV[e.kind];
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className={cn('text-sm font-medium', tone === 'bad' && 'text-loss')}>{label}</div>
        <div className="truncate text-xs text-dim">
          {when(e.created_at)}
          {e.note ? ` · ${e.note}` : ''}
        </div>
      </div>
      {e.amount > 0 && <span className="shrink-0 text-sm font-semibold num text-chrome">{coin(e.amount)}</span>}
    </div>
  );
}

function NewLoan({ onDone }: { onDone: (m: string) => Promise<void> }) {
  const quote = useStore((s) => s.bank.quote)!;
  const matchOn = useStore((s) => s.current?.status === 'open' || s.current?.status === 'live');
  const [raw, setRaw] = useState('');
  const [term, setTerm] = useState<number>(20);
  const amt = parse(raw);
  const valid = amt >= MIN_LOAN && amt <= quote.limit && quote.enabled && !matchOn;
  const inst = valid ? installment(amt, quote.rate, term) : null;
  const total = valid ? totalRepay(amt, quote.rate, term) : null;
  return (
    <Section title="Kredi">
      <Card className="space-y-3">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-dim">Limitin</span>
          <Coin value={coin(quote.limit)} className="text-lg text-chalk" />
        </div>
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-dim">Faiz</span>
          <span className="font-semibold">Maç başı {pctText(quote.rate)}</span>
        </div>
        <p className="text-xs leading-relaxed text-dim">
          Limit: {coin(500)} taban + mülk ve sponsorluklarının yarısı ({coin(quote.assets / 2)}), kredi notuna göre çarpılır. Faiz ve taksit, onaylanan
          her maçta işler; o maçta oynamasan da. Taksit bakiyenden, yetmezse mevduatından alınır.
        </p>
        <div className="relative">
          <input inputMode="decimal" className={cn(inputCls, 'pr-16')} placeholder={`${MIN_LOAN}–${coin(quote.limit)}`} value={raw} onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))} />
          <button onClick={() => setRaw(fmtIn(quote.limit))} className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-brass">
            Limit
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {TERMS.map((t) => (
            <button key={t} onClick={() => setTerm(t)} className={cn('h-11 rounded-lg text-sm font-semibold', term === t ? 'bg-chalk text-pitch' : 'bg-pitch text-chrome')}>
              {t} maç
            </button>
          ))}
        </div>
        {inst !== null && (
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-pitch px-4 py-3 text-sm">
            <div>
              <div className="text-dim">Maç başı taksit</div>
              <div className="font-display text-xl font-bold num">{coin(inst)}</div>
            </div>
            <div>
              <div className="text-dim">Toplam geri ödeme</div>
              <div className="font-display text-xl font-bold num">{coin(total!)}</div>
            </div>
          </div>
        )}
        {matchOn && <p className="text-sm text-loss">Açık veya oynanan bir maç varken kredi çekilemez. Maç bitince tekrar dene.</p>}
        {raw !== '' && !valid && !matchOn && (
          <p className="text-sm text-loss">{amt > quote.limit ? `Limitin ${coin(quote.limit)} coin.` : `En az ${MIN_LOAN} coin çekebilirsin.`}</p>
        )}
        <Button
          variant="brass"
          className="w-full"
          disabled={!valid}
          onClick={async () => {
            if (
              !(await confirm(
                `${coin(amt)} coin kredi çekilsin mi?`,
                <>
                  {term} maç boyunca her onaylı maçta {coin(inst!)} coin taksit alınır, toplam yaklaşık {coin(total!)}. {MISS_LIMIT} taksit üst üste ödenemezse banka
                  en ucuz mülkünden başlayarak el koyar; gecikme sürerken kupon, emlak ve transfer yapamazsın.
                </>,
                'Krediyi çek',
              ))
            )
              return;
            await rpc('take_loan', { p_amount: amt, p_term: term });
            setRaw('');
            await onDone(`${coin(amt)} coin hesabına geçti`);
          }}
        >
          <Landmark size={18} /> Krediyi çek
        </Button>
      </Card>
    </Section>
  );
}

function LoanCard() {
  const me = useStore((s) => s.me)!;
  const loan = useStore((s) => s.bank.loan)!;
  const refresh = useStore((s) => s.refresh);
  const [raw, setRaw] = useState('');
  const left = Math.max(0, loan.term - loan.matches);
  const amt = parse(raw);
  const pay = async (v: number, msg: string) => {
    await rpc('repay_loan', { p_amount: v });
    setRaw('');
    thump();
    toast(msg);
    await refresh('bank', 'me', 'leaderboard');
  };
  const isDefault = loan.status === 'default';
  return (
    <Section title="Kredin">
      <Card className={cn('space-y-3', isDefault && 'ring-1 ring-loss/60')}>
        {(isDefault || loan.arrears > 0) && (
          <div className="flex gap-2.5 rounded-xl bg-loss/15 px-3.5 py-3 text-sm text-loss">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            <span>
              {isDefault
                ? `Gecikmiş ${coin(loan.arrears)} coin var. Ödeyene kadar kupon, emlak, mevduat ve transfer kapalı; sıralamada "batık" görünüyorsun.`
                : `${loan.missed}. taksit ödenemedi (${coin(loan.arrears)} coin gecikmede). ${MISS_LIMIT} olursa banka mülküne el koyar.`}
            </span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-sm text-dim">Kalan borç</div>
            <div className="font-display text-2xl font-bold text-loss num">{coin(loan.outstanding)}</div>
          </div>
          <div>
            <div className="text-sm text-dim">Maç başı taksit</div>
            <div className="font-display text-2xl font-bold num">{coin(left > 0 ? loan.installment : loan.outstanding)}</div>
          </div>
        </div>
        <div className="flex justify-between text-sm text-chrome">
          <span>
            {coin(loan.principal)} · maç başı {pctText(loan.rate)}
          </span>
          <span>{left > 0 ? `${left} maç kaldı` : 'Vade doldu: kalanın tamamı ilk maçta alınır'}</span>
        </div>
        <div className="flex justify-between text-xs text-dim">
          <span>Ödenen {coin(loan.paid_total)}</span>
          <span>Faiz {coin(loan.interest_total)}</span>
        </div>
        <div className="flex gap-2">
          <input inputMode="decimal" className={cn(inputCls, 'flex-1')} placeholder="Tutar" value={raw} onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))} />
          <Button variant="brass" disabled={!(amt > 0) || amt > me.balance} onClick={() => pay(Math.min(amt, loan.outstanding), 'Ödeme alındı')}>
            Öde
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {loan.arrears > 0 && (
            <Button size="sm" disabled={me.balance < loan.arrears} onClick={() => pay(loan.arrears, 'Gecikme kapandı')}>
              Gecikmeyi öde · {coin(loan.arrears)}
            </Button>
          )}
          <Button
            size="sm"
            className={loan.arrears > 0 ? '' : 'col-span-2'}
            disabled={me.balance < loan.outstanding}
            onClick={async () => {
              if (!(await confirm('Kredinin tamamı kapatılsın mı?', `${coin(loan.outstanding)} coin ödenir. Erken kapatmanın cezası yok.`, 'Kapat'))) return;
              await pay(loan.outstanding, 'Kredi kapandı');
            }}
          >
            Tamamını kapat · {coin(loan.outstanding)}
          </Button>
        </div>
      </Card>
    </Section>
  );
}

function DepositCard({ onDone }: { onDone: (m: string) => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const { account, quote } = useStore((s) => s.bank);
  const [raw, setRaw] = useState('');
  const dep = account?.deposit ?? 0;
  const amt = parse(raw);
  return (
    <Section title="Mevduat">
      <Card className="space-y-3">
        <div className="flex items-end justify-between">
          <div>
            <div className="text-sm text-dim">Bankadaki paran</div>
            <Coin value={coin(dep)} className="font-display text-2xl text-chalk" />
          </div>
          <div className="text-right text-sm">
            <div className="text-dim">Maç başı {pctText(quote!.deposit_rate, 3)} faiz</div>
            <div className="text-win num">Kazanılan +{coin(account?.deposit_interest ?? 0)}</div>
          </div>
        </div>
        <p className="text-xs text-dim">Onaylanan her maçta faiz eklenir. İstediğin an çekebilirsin. Kredi taksiti bakiyene yetmezse buradan alınır.</p>
        <input inputMode="decimal" className={inputCls} placeholder="Tutar" value={raw} onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))} />
        <div className="grid grid-cols-2 gap-2">
          <Button
            disabled={!(amt >= 1) || amt > me.balance || !quote!.enabled}
            onClick={async () => {
              await rpc('bank_deposit', { p_amount: amt });
              setRaw('');
              await onDone(`${coin(amt)} coin mevduata yatırıldı`);
            }}
          >
            <ArrowDownToLine size={17} /> Yatır
          </Button>
          <Button
            disabled={!(amt > 0) || amt > dep}
            onClick={async () => {
              await rpc('bank_withdraw', { p_amount: amt });
              setRaw('');
              await onDone(`${coin(amt)} coin çekildi`);
            }}
          >
            <ArrowUpFromLine size={17} /> Çek
          </Button>
        </div>
        {dep > 0 && (
          <button onClick={() => setRaw(fmtIn(dep))} className="text-sm font-semibold text-dim">
            Tamamını çekmek için dokun
          </button>
        )}
      </Card>
    </Section>
  );
}

function TransferCard({ onDone }: { onDone: (m: string) => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const profiles = useStore((s) => s.profiles);
  const people = useMemo(() => profiles.filter((p) => p.status === 'active' && p.id !== me.id), [profiles, me.id]);
  const [to, setTo] = useState<string | null>(null);
  const [raw, setRaw] = useState('');
  const [note, setNote] = useState('');
  const [pick, setPick] = useState(false);
  const [cur, setCur] = useState<'coin' | 'usd'>('coin');
  const colorOf = useColorOf();
  const amt = parse(raw);
  const target = people.find((p) => p.id === to);
  const have = cur === 'coin' ? me.balance : me.usd;
  const label = (n: number) => (cur === 'coin' ? `${coin(n)} coin` : usd(n));
  if (!people.length) return null;
  return (
    <Section title="Para gönder">
      <Card className="space-y-3">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-pitch p-1">
          {(['coin', 'usd'] as const).map((c) => (
            <button key={c} onClick={() => setCur(c)} className={cn('h-8 rounded-md text-sm font-semibold', cur === c ? 'bg-felt-2 text-chalk' : 'text-dim')}>
              {c === 'coin' ? 'Coin' : 'Dolar'}
            </button>
          ))}
        </div>
        <button onClick={() => setPick(true)} className={cn(inputCls, 'flex items-center gap-2 text-left', !target && 'text-dim')}>
          {target && <Avatar name={target.display_name} color={colorOf({ userId: target.id })} size={24} />}
          {target ? target.display_name : 'Kime?'}
        </button>
        <div className="grid grid-cols-[1fr_1.4fr] gap-2">
          <input inputMode="decimal" className={inputCls} placeholder="Tutar" value={raw} onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))} />
          <input className={inputCls} placeholder="Not (isteğe bağlı)" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <Button
          variant="brass"
          className="w-full"
          disabled={!target || !(amt >= (cur === 'coin' ? 1 : 0.01)) || amt > have}
          onClick={async () => {
            if (!(await confirm(`${target!.display_name} adlı kişiye ${label(amt)} gönderilsin mi?`, 'Gönderilen para geri alınamaz.', 'Gönder'))) return;
            if (cur === 'coin') await rpc('transfer_coins', { p_to: target!.id, p_amount: amt, p_note: note || null });
            else await rpc('transfer_usd', { p_to: target!.id, p_amount: amt, p_note: note || null });
            invoke('notify', { action: 'transfer' }).catch(() => null); // alıcıya bildirim
            setRaw('');
            setNote('');
            await onDone(`${target!.display_name} adlı kişiye ${label(amt)} gönderildi`);
          }}
        >
          <Send size={17} /> Gönder
        </Button>
        <p className="text-xs text-dim">Kredin varsa, gönderdikten sonra bakiye ve mevduatın borcunu karşılamalı.</p>
      </Card>
      <Sheet open={pick} onClose={() => setPick(false)} title="Kime göndereceksin?">
        <div className="space-y-1.5">
          {people.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                setTo(p.id);
                setPick(false);
              }}
              className={cn('flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left', to === p.id ? 'bg-felt-2' : 'bg-pitch active:bg-felt-2')}
            >
              <Avatar name={p.display_name} color={colorOf({ userId: p.id })} size={32} />
              <span className="font-semibold">{p.display_name}</span>
            </button>
          ))}
        </div>
      </Sheet>
    </Section>
  );
}

