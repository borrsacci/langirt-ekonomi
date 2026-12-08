import { useStore } from '../lib/store';
import { personColor } from '../lib/theme';
import { cn } from './kit';

/** Kişinin rengi: hesabın seçtiği renk; oyuncunun hesabı yoksa isminden sabit bir renk */
export function useColorOf() {
  const profiles = useStore((s) => s.profiles);
  return (opts: { userId?: string | null; playerId?: string | null }) => {
    const p = profiles.find((x) => (opts.userId && x.id === opts.userId) || (opts.playerId && x.player_id === opts.playerId));
    return personColor(p?.id ?? opts.playerId ?? opts.userId ?? '?', p?.color);
  };
}

/** İsmin baş harfiyle renkli yuvarlak */
export function Avatar({ name, color, size = 32, className }: { name: string; color: string; size?: number; className?: string }) {
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold text-white', className)}
      style={{ width: size, height: size, background: color, fontSize: size * 0.48 }}
    >
      {name.slice(0, 1).toLocaleUpperCase('tr')}
    </span>
  );
}
