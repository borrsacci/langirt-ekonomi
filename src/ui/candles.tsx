import { CandlestickSeries, ColorType, createChart, createSeriesMarkers, type IChartApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef } from 'react';

export type Candle = { t: string; o: number; h: number; l: number; c: number; matches: number };

/** Yeşil/kırmızı mum grafik; oyuncu maçlarının olduğu mumlar altında nokta işaretiyle */
export function CandleChart({ data }: { data: Candle[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#6f8a80', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(36,90,71,0.45)' } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: { horzLine: { labelBackgroundColor: '#164433' }, vertLine: { labelBackgroundColor: '#164433' } },
      handleScale: { axisPressedMouseMove: false },
      localization: { locale: 'tr-TR', priceFormatter: (p: number) => p.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#4ade80', downColor: '#f87171', borderVisible: false, wickUpColor: '#4ade80', wickDownColor: '#f87171',
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    const seen = new Set<number>();
    const rows = data
      .map((d) => ({ time: Math.floor(new Date(d.t).getTime() / 1000) as UTCTimestamp, open: d.o, high: d.h, low: d.l, close: d.c, m: d.matches }))
      .filter((r) => (seen.has(r.time) ? false : (seen.add(r.time), true)))
      .sort((a, b) => a.time - b.time);
    series.setData(rows.map(({ m: _m, ...r }) => r));
    createSeriesMarkers(
      series,
      rows.filter((r) => r.m > 0).map((r) => ({ time: r.time as Time, position: 'belowBar' as const, color: '#f2c14e', shape: 'circle' as const, size: 0.6 })),
    );
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [data]);
  return <div ref={ref} className="h-full w-full" />;
}
