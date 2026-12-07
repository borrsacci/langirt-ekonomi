-- Açık (bahisleri açık) veya canlı maç varken kredi çekilemez.

create or replace function public.take_loan(p_amount numeric, p_term int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; q jsonb; v_inst numeric; l loans;
begin
  me := require_estate();
  if not private.bank_enabled() then raise exception 'Banka şu an kapalı' using errcode = 'P0001'; end if;
  perform private.bank_account(me.id);
  if exists (select 1 from loans where user_id = me.id and status in ('active', 'default')) then
    raise exception 'Önce mevcut krediyi kapatın' using errcode = 'P0001';
  end if;
  -- kura çekilip bahisler açıkken veya maç oynanırken kredi çekilemez
  if exists (select 1 from matches where status in ('open', 'live')) then
    raise exception 'Açık veya oynanan bir maç varken kredi çekilemez. Maç bitince tekrar deneyin.' using errcode = 'P0001';
  end if;
  if p_term not in (10, 20, 30) then raise exception 'Vade 10, 20 veya 30 maç olabilir' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount < 50 or p_amount <> round(p_amount, 2) then raise exception 'En az 50 coin kredi çekilebilir' using errcode = 'P0001'; end if;
  q := bank_quote();
  if p_amount > (q ->> 'limit')::numeric then raise exception 'Limitiniz %', (q ->> 'limit') using errcode = 'P0001'; end if;
  v_inst := private.bank_installment(p_amount, (q ->> 'rate')::numeric, p_term);
  insert into loans (user_id, principal, rate, term, installment, outstanding)
  values (me.id, p_amount, (q ->> 'rate')::numeric, p_term, v_inst, p_amount) returning * into l;
  perform ledger(me.id, p_amount, 'bank', null, null, 'Kredi: ' || p_term || ' maç vadeli');
  insert into bank_events (user_id, loan_id, kind, amount, note) values (me.id, l.id, 'loan', p_amount, p_term || ' maç, taksit ' || v_inst);
  return to_jsonb(l);
end $$;

