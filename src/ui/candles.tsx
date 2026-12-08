import {
  AreaSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineStyle, createChart, createSeriesMarkers,
  type CandlestickData, type IChartApi, type Time,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';

/** Günlük mum: t = 'YYYY-MM-DD' */
export type Candle = { t: string; o: number; h: number; l: number; c: number; volume: number; matches?: number };

const UP = '#26a69a';
const DOWN = '#ef5350';
const fmt = (n: number) => n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtVol = (n: number) => n.toLocaleString('tr-TR', { maximumFractionDigits: 0 });
const dayLabel = (t: string) => new Date(t + 'T12:00:00').toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' });

/** TradingView tarzı günlük mum grafik: hacim çubukları, artı imleç, üstte A/Y/D/K göstergesi, oyuncu maçı işaretleri */
export function CandleChart({ data, volumeUnit = 'lot' }: { data: Candle[]; volumeUnit?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [hover, setHover] = useState<Candle | null>(null);
  const last = data[data.length - 1];
  const shown = hover ?? last;
  const prev = shown ? data[data.indexOf(shown) - 1] : undefined;
  const base = shown ? (prev?.c ?? shown.o) : 1;
  const chg = shown && base ? (shown.c - base) / base : 0;

  useEffect(() => {
    const el = ref.current;
    if (!el || data.length === 0) return;
    // Grafikteki sürükleme alttan açılan pencereye ulaşmasın (pencere aşağı çekilince kapanıyor).
    // React olayı geç kalır: pencerenin sürükleme dinleyicisi yerel olduğu için yerel dinleyiciyle durduruyoruz.
    const stop = (e: Event) => e.stopPropagation();
    el.addEventListener('pointerdown', stop);
    el.addEventListener('touchstart', stop, { passive: true });
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#8fa89e', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: 'rgba(143,168,158,0.07)' }, horzLines: { color: 'rgba(143,168,158,0.07)' } },
      rightPriceScale: { borderVisible: false, minimumWidth: 58, scaleMargins: { top: 0.12, bottom: 0.24 } },
      timeScale: { borderVisible: false, rightOffset: 3, barSpacing: 14, minBarSpacing: 4 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { style: LineStyle.Dashed, color: 'rgba(214,228,222,0.35)', labelBackgroundColor: '#1d4a3b' },
        horzLine: { style: LineStyle.Dashed, color: 'rgba(214,228,222,0.35)', labelBackgroundColor: '#1d4a3b' },
      },
      localization: {
        locale: 'tr-TR',
        priceFormatter: fmt,
        timeFormatter: (t: Time) => (typeof t === 'string' ? dayLabel(t) : String(t)),
      },
      // TradingView gibi: sağdaki fiyat eksenini yukarı/aşağı sürükleyince mumlar uzayıp kısalır,
      // alttaki tarih eksenini sürükleyince sıklaşır/seyrekleşir; iki parmakla yakınlaştırma; eksene çift dokununca sıfırlanır
      handleScale: { axisPressedMouseMove: { time: true, price: true }, pinch: true, mouseWheel: true, axisDoubleClickReset: { time: true, price: true } },
      handleScroll: { horzTouchDrag: true, vertTouchDrag: true, pressedMouseMove: true, mouseWheel: false },
    });
    chartRef.current = chart;
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN,
      priceLineStyle: LineStyle.Dotted, priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    candles.setData(data.map((d) => ({ time: d.t as Time, open: d.o, high: d.h, low: d.l, close: d.c })));
    volume.setData(data.map((d) => ({ time: d.t as Time, value: d.volume, color: d.c >= d.o ? 'rgba(38,166,154,0.35)' : 'rgba(239,83,80,0.35)' })));
    const marks = data.filter((d) => (d.matches ?? 0) > 0);
    if (marks.length) {
      createSeriesMarkers(candles, marks.map((d) => ({
        time: d.t as Time, position: 'belowBar' as const, color: '#f2c14e', shape: 'circle' as const, size: 0.5,
        text: d.matches! > 1 ? `${d.matches} maç` : 'maç',
      })));
    }
    // TradingView gibi: son mumlar sağda, sabit genişlikte (az veri varken tek mum ekranı kaplamasın)
    chart.timeScale().setVisibleLogicalRange({ from: data.length - 30, to: data.length + 2 });

    const byTime = new Map(data.map((d) => [d.t, d]));
    chart.subscribeCrosshairMove((p) => {
      const bar = p.time ? (p.seriesData.get(candles) as CandlestickData | undefined) : undefined;
      setHover(bar && typeof p.time === 'string' ? (byTime.get(p.time) ?? null) : null);
    });
    return () => {
      el.removeEventListener('pointerdown', stop);
      el.removeEventListener('touchstart', stop);
      chartRef.current = null;
      chart.remove();
    };
  }, [data]);

  if (data.length === 0) return <div className="grid h-full place-items-center text-sm text-dim">Henüz işlem yok</div>;
  const up = shown.c >= shown.o;
  return (
    <div className="relative h-full w-full">
      <div className="pointer-events-none absolute left-2 top-1.5 z-10 flex flex-wrap items-baseline gap-x-2 text-[11px] leading-5 num">
        <span className="text-dim">{dayLabel(shown.t)}</span>
        <span className="text-dim">A <b className={up ? 'text-[#26a69a]' : 'text-[#ef5350]'}>{fmt(shown.o)}</b></span>
        <span className="text-dim">Y <b className={up ? 'text-[#26a69a]' : 'text-[#ef5350]'}>{fmt(shown.h)}</b></span>
        <span className="text-dim">D <b className={up ? 'text-[#26a69a]' : 'text-[#ef5350]'}>{fmt(shown.l)}</b></span>
        <span className="text-dim">K <b className={up ? 'text-[#26a69a]' : 'text-[#ef5350]'}>{fmt(shown.c)}</b></span>
        <b className={chg >= 0 ? 'text-[#26a69a]' : 'text-[#ef5350]'}>{chg >= 0 ? '+' : '−'}%{fmt(Math.abs(chg * 100))}</b>
        <span className="text-dim">Hacim {fmtVol(shown.volume)} {volumeUnit}</span>
      </div>
      <button
        onClick={() => {
          const c = chartRef.current;
          if (!c) return;
          c.priceScale('right').applyOptions({ autoScale: true });
          c.timeScale().setVisibleLogicalRange({ from: data.length - 30, to: data.length + 2 });
        }}
        className="absolute bottom-7 right-1 z-10 rounded-md bg-felt-2/90 px-1.5 py-0.5 text-[10px] font-bold text-chrome"
        aria-label="Grafiği sıfırla"
      >
        OTO
      </button>
      {/* sürükleme grafiğe gitsin, alttan açılan pencereyi kapatmasın */}
      <div ref={ref} className="tv-chart h-full w-full" />
    </div>
  );
}

/** Net varlık çizgisi (alan grafik); t = 'YYYY-MM-DD' */
export function WorthChart({ data, height = 160 }: { data: { t: string; v: number }[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || data.length === 0) return;
    const up = data[data.length - 1].v >= data[0].v;
    const color = up ? UP : DOWN;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#8fa89e', fontSize: 10, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(143,168,158,0.07)' } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.05 } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: CrosshairMode.Magnet, vertLine: { labelBackgroundColor: '#1d4a3b' }, horzLine: { labelBackgroundColor: '#1d4a3b' } },
      localization: {
        locale: 'tr-TR',
        priceFormatter: (n: number) => n.toLocaleString('tr-TR', { maximumFractionDigits: 0 }),
        timeFormatter: (t: Time) => (typeof t === 'string' ? dayLabel(t) : String(t)),
      },
      handleScale: false,
      handleScroll: false,
    });
    const s = chart.addSeries(AreaSeries, {
      lineColor: color, topColor: up ? 'rgba(38,166,154,0.35)' : 'rgba(239,83,80,0.35)', bottomColor: 'rgba(0,0,0,0)',
      lineWidth: 2, priceLineVisible: false, pointMarkersVisible: data.length < 3,
    });
    s.setData(data.map((d) => ({ time: d.t as Time, value: d.v })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [data]);
  return <div ref={ref} style={{ height }} className="w-full" />;
}
