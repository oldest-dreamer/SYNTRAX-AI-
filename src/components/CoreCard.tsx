import { ArrowUpRight, BookOpen, Code2, Shuffle } from 'lucide-react';
import { motion } from 'motion/react';
import type { LayerDefinition, LayerId } from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';

interface CoreCardProps {
  index: number;
  layer: LayerDefinition;
  selected?: boolean;
  onSelect: (layerId: LayerId) => void;
}

const CORE_ICONS: Record<LayerId, typeof Code2> = {
  cse: Code2,
  study: BookOpen,
  wellness: Shuffle,
};

export function CoreCard({ index, layer, selected = false, onSelect }: CoreCardProps) {
  const Icon = CORE_ICONS[layer.id];
  const coreTheme = DESIGN_TOKENS.color.cores[layer.id];
  const numberLabel = String(index + 1).padStart(2, '0');

  return (
    <motion.article
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.25,
        delay: index * 0.05,
        ease: DESIGN_TOKENS.motion.easeOutExpo,
      }}
      className={`group flex flex-col justify-between bg-white border rounded-[14px] p-6 transition-colors duration-150 ${
        selected
          ? 'border-zinc-950 ring-1 ring-zinc-950/10'
          : 'border-zinc-200/90 hover:border-zinc-400'
      }`}
    >
      <div className="space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-zinc-500 tabular-nums">
              <span className="font-mono text-zinc-400">{numberLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{layer.domain}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-zinc-500">{layer.route}</span>
            </div>
            <h3 className="font-display text-xl font-semibold tracking-tight text-zinc-950">
              {layer.displayName}
            </h3>
          </div>

          <div
            className="w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 border border-zinc-200/70"
            style={{ backgroundColor: coreTheme.subtleBg, color: coreTheme.accent }}
            aria-hidden="true"
          >
            <Icon className="w-[18px] h-[18px]" strokeWidth={1.8} />
          </div>
        </div>

        <p className="text-sm leading-relaxed text-zinc-600">{layer.summary}</p>

        <ul className="space-y-2 pt-3 border-t border-zinc-100">
          {layer.capabilities.map((capability) => (
            <li key={capability} className="text-[13px] leading-snug text-zinc-700">
              {capability}
            </li>
          ))}
        </ul>
      </div>

      <div className="pt-6 mt-6 border-t border-zinc-100 flex items-center justify-between gap-4">
        <span className="text-xs text-zinc-500 font-mono">
          {layer.modelChain === 'geminiHeavyReasoning'
            ? 'Heavy reasoning chain'
            : 'Standard chain'}
        </span>

        <button
          type="button"
          onClick={() => onSelect(layer.id)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-900 hover:text-zinc-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2 rounded"
        >
          <span>Inspect core</span>
          <ArrowUpRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
        </button>
      </div>
    </motion.article>
  );
}
