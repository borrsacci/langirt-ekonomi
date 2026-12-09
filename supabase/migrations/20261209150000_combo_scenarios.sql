-- Kombine kupon: devre arası mevki değişikliği durumlarının (A, B, ikisi) ikinci yarı örnekleri.
-- Takımlar ilk yarıyı görüp kupona en uygun kararı verebileceği için oran bu durumların en kötüsüne (kasa için) göre verilir.
alter table public.match_sims add column alt jsonb;
alter table public.match_sims drop column draws2, drop column lineup2;
