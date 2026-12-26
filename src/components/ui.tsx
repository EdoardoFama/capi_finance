import { useState, useRef, useEffect, useMemo, type ReactNode, type InputHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { useMonth } from '../context';
import { monthLabel, shiftMonth, currentMonth, percent } from '../format';

// ---------- Ícones (inline SVG) ----------
const Svg = ({ children, className = 'h-6 w-6' }: { children: ReactNode; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className}>
    {children}
  </svg>
);

export const IconHome = (p: { className?: string }) => (
  <Svg {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M10 21v-6h4v6" /></Svg>
);
export const IconWallet = (p: { className?: string }) => (
  <Svg {...p}><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M3 10h18" /><path d="M16 15h2" /><path d="M6 6V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></Svg>
);
export const IconPlus = (p: { className?: string }) => (
  <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>
);
export const IconList = (p: { className?: string }) => (
  <Svg {...p}><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" strokeWidth={3} /><line x1="3" y1="12" x2="3.01" y2="12" strokeWidth={3} /><line x1="3" y1="18" x2="3.01" y2="18" strokeWidth={3} /></Svg>
);
export const IconTrendingUp = (p: { className?: string }) => (
  <Svg {...p}><polyline points="23 6 13.5 15.5 8.5 10.5 1 18" /><polyline points="17 6 23 6 23 12" /></Svg>
);
export const IconTrash = (p: { className?: string }) => (
  <Svg {...p}><path d="M4 7h16" /><path d="M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13" /><path d="M9 7V4h6v3" /></Svg>
);
export const IconChevron = ({ dir = 'left', className }: { dir?: 'left' | 'right'; className?: string }) => (
  <Svg className={className}><path d={dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 6l6 6-6 6'} /></Svg>
);
export const IconChevronDown = (p: { className?: string }) => (
  <Svg {...p}><path d="M6 9l6 6 6-6" /></Svg>
);
export const IconLogout = (p: { className?: string }) => (
  <Svg {...p}><path d="M15 4h4v16h-4" /><path d="M10 8l-4 4 4 4" /><path d="M6 12h10" /></Svg>
);
export const IconCreditCard = (p: { className?: string }) => (
  <Svg {...p}><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></Svg>
);
export const IconEdit = (p: { className?: string }) => (
  <Svg {...p}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Svg>
);
export const IconSearch = (p: { className?: string }) => (
  <Svg {...p}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></Svg>
);
export const IconCalendar = (p: { className?: string }) => (
  <Svg {...p}><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></Svg>
);
export const IconDownload = (p: { className?: string }) => (
  <Svg {...p}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></Svg>
);
export const IconUpload = (p: { className?: string }) => (
  <Svg {...p}><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M5 21h14" /></Svg>
);
export const IconCheck = (p: { className?: string }) => (
  <Svg {...p}><polyline points="20 6 9 17 4 12" /></Svg>
);
export const IconArrowDownLeft = (p: { className?: string }) => (
  <Svg {...p}><line x1="17" y1="7" x2="7" y2="17" /><polyline points="17 17 7 17 7 7" /></Svg>
);
export const IconArrowUpRight = (p: { className?: string }) => (
  <Svg {...p}><line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" /></Svg>
);
export const IconSparkles = (p: { className?: string }) => (
  <Svg {...p}><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" /></Svg>
);
export const IconEye = (p: { className?: string }) => (
  <Svg {...p}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></Svg>
);
export const IconEyeOff = (p: { className?: string }) => (
  <Svg {...p}><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>
);

// ---------- Abertura confiável do seletor nativo de data/mês no Desktop ----------
export function openNativePicker(el: HTMLInputElement | null) {
  if (!el) return;
  const picker = el as HTMLInputElement & { showPicker?: () => void };
  if (typeof picker.showPicker === 'function') {
    try {
      picker.showPicker();
    } catch {
      // Alguns navegadores já abrem o seletor nativamente ou exigem gesto direto
    }
  }
}

// ---------- Seletor de mês com Calendário Direto ----------
export function MonthPicker({ className = '' }: { className?: string }) {
  const { month, setMonth } = useMonth();
  const isCurrent = month === currentMonth();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className={`flex items-center justify-between gap-1.5 sm:gap-2 rounded-2xl border border-white/[0.08] bg-zinc-950/90 p-1.5 shadow-lg shadow-black/40 backdrop-blur-md ${className}`}>
      <button
        type="button"
        onClick={() => setMonth(shiftMonth(month, -1))}
        className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 transition hover:bg-zinc-900 hover:text-white active:scale-95 shrink-0"
        aria-label="Mês anterior"
        title="Mês anterior"
      >
        <IconChevron dir="left" className="h-5 w-5" />
      </button>

      {/* Seletor central direto com calendário de mês e ano */}
      <div
        onClick={() => openNativePicker(inputRef.current)}
        className="relative group flex flex-1 items-center justify-center gap-2 py-1 px-2.5 rounded-xl hover:bg-zinc-900/60 transition cursor-pointer select-none"
      >
        {/* Input type="month" sobreposto para acionar o calendário nativo (mês/ano) em 1 clique */}
        <input
          ref={inputRef}
          type="month"
          value={month}
          onClick={(e) => {
            e.stopPropagation();
            openNativePicker(e.currentTarget);
          }}
          onChange={(e) => {
            if (e.target.value) setMonth(e.target.value);
          }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
          title="Clique para escolher mês e ano diretamente no calendário"
          aria-label="Escolher mês e ano no calendário"
        />

        <div className="flex items-center gap-2 pointer-events-none">
          <IconCalendar className="h-4 w-4 text-emerald-400 group-hover:scale-110 transition shrink-0" />
          <span className="text-sm font-bold tracking-tight text-zinc-100 capitalize">
            {monthLabel(month)}
          </span>
          <span className="text-[10px] text-zinc-500 font-medium hidden sm:inline-block">
            📅
          </span>
        </div>

        {!isCurrent && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setMonth(currentMonth());
            }}
            className="relative z-20 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25 active:scale-95 shrink-0 ml-1"
            title="Voltar para o mês atual"
          >
            Ir p/ atual
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => setMonth(shiftMonth(month, 1))}
        className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 transition hover:bg-zinc-900 hover:text-white active:scale-95 shrink-0"
        aria-label="Próximo mês"
        title="Próximo mês"
      >
        <IconChevron dir="right" className="h-5 w-5" />
      </button>
    </div>
  );
}

// ---------- Barra de progresso ----------
export const barColor = (pct: number) =>
  pct >= 100
    ? 'bg-gradient-to-r from-red-500 to-rose-500 shadow-[0_0_10px_rgba(239,68,68,0.4)]'
    : pct >= 80
    ? 'bg-gradient-to-r from-amber-400 to-orange-400 shadow-[0_0_10px_rgba(245,158,11,0.3)]'
    : 'bg-gradient-to-r from-emerald-400 to-teal-400 shadow-[0_0_10px_rgba(16,185,129,0.3)]';

export const textColor = (pct: number) =>
  pct >= 100 ? 'text-red-400' : pct >= 80 ? 'text-amber-300' : 'text-emerald-400';

export function ProgressBar({ spent, budget, className = 'h-2' }: { spent: number; budget: number; className?: string }) {
  const pct = percent(spent, budget);
  return (
    <div className={`w-full overflow-hidden rounded-full bg-zinc-900/90 ring-1 ring-inset ring-white/[0.05] ${className}`}>
      <div
        className={`h-full rounded-full transition-all duration-500 ${barColor(pct)}`}
        style={{ width: `${Math.min(pct, 100)}%` }}
      />
    </div>
  );
}

// ---------- Blocos ----------
export const Card = ({
  children,
  className = '',
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) => (
  <div
    id={id}
    className={`rounded-2xl border border-white/[0.08] bg-zinc-950/85 p-4 shadow-xl shadow-black/30 backdrop-blur-sm ${className}`}
  >
    {children}
  </div>
);

export const PageTitle = ({ title, subtitle }: { title: string; subtitle?: string }) => (
  <div>
    <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">{title}</h1>
    {subtitle && <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">{subtitle}</p>}
  </div>
);

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const isPicker = props.type === 'date' || props.type === 'month' || props.type === 'time';
  return (
    <input
      {...props}
      onClick={(e) => {
        if (isPicker) openNativePicker(e.currentTarget);
        props.onClick?.(e);
      }}
      className={`w-full rounded-xl border border-white/[0.08] bg-zinc-900/90 px-3.5 py-2.5 text-sm sm:text-base text-zinc-100 placeholder:text-zinc-600 outline-none transition focus:border-emerald-500/60 focus:bg-zinc-900 focus:ring-2 focus:ring-emerald-500/20 ${props.className ?? ''}`}
    />
  );
}

export const Spinner = () => (
  <div className="flex flex-col items-center justify-center gap-3 py-16">
    <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-800 border-t-emerald-400" />
    <span className="text-xs font-medium text-zinc-500 animate-pulse">Carregando dados...</span>
  </div>
);

// ---------- Retração / Expansão de Blocos ----------
export function useCollapsible(storageKey: string, defaultOpen = true) {
  const fullKey = `capi_collapse_${storageKey}`;
  const [isOpen, setIsOpen] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const stored = localStorage.getItem(fullKey);
        if (stored !== null) return stored === 'true';
      }
    } catch {
      // Fallback
    }
    return defaultOpen;
  });

  const toggle = () => {
    setIsOpen((prev) => {
      const next = !prev;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          localStorage.setItem(fullKey, String(next));
        }
      } catch {
        // Fallback
      }
      return next;
    });
  };

  return { isOpen, toggle, setIsOpen };
}

export function CollapseButton({
  isOpen,
  onToggle,
  title,
  className = '',
}: {
  isOpen: boolean;
  onToggle: () => void;
  title?: string;
  className?: string;
}) {
  const label = title || (isOpen ? 'Recolher seção' : 'Expandir seção');
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={label}
      aria-label={label}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-zinc-900/80 text-zinc-400 transition hover:border-white/20 hover:bg-zinc-800 hover:text-white active:scale-95 ${className}`}
    >
      <IconChevronDown
        className={`h-4 w-4 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${isOpen ? 'rotate-180' : 'rotate-0'}`}
      />
    </button>
  );
}

/**
 * Container com animação suave de expansão/retração (grid-template-rows + opacidade + leve slide).
 * Alterna para overflow-visible após terminar de abrir para não cortar dropdowns internos (ex: CustomSelect).
 */
export function CollapsibleContent({
  isOpen,
  children,
  className = '',
  innerClassName = '',
}: {
  isOpen: boolean;
  children: ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  const [allowOverflow, setAllowOverflow] = useState(isOpen);

  useEffect(() => {
    if (!isOpen) {
      setAllowOverflow(false);
      return;
    }
    const timer = window.setTimeout(() => setAllowOverflow(true), 310);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  return (
    <div
      aria-hidden={!isOpen}
      className={`grid grid-cols-1 transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
      } ${className}`}
    >
      <div className={`min-h-0 min-w-0 ${allowOverflow ? 'overflow-visible' : 'overflow-hidden'}`}>
        <div
          className={`min-w-0 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isOpen ? 'translate-y-0' : '-translate-y-1.5'
          } ${innerClassName}`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

// ---------- Select / Dropdown Customizado Estilizado ----------
export type SelectOption = {
  value: string | number;
  label: string;
  color?: string;
  badge?: string;
};

export function CustomSelect({
  value,
  onChange,
  options,
  placeholder = 'Selecione uma opção',
  className = '',
  searchPlaceholder = 'Buscar...',
  disabled = false,
  align = 'left',
}: {
  value: string | number;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  align?: 'left' | 'right';
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [openUpwards, setOpenUpwards] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(() => {
    return options.find((opt) => String(opt.value) === String(value));
  }, [options, value]);

  // Filtro de pesquisa
  const filteredOptions = useMemo(() => {
    if (!searchTerm.trim()) return options;
    const q = searchTerm.toLowerCase();
    return options.filter((opt) => opt.label.toLowerCase().includes(q));
  }, [options, searchTerm]);

  // Detecta se deve abrir para cima ou para baixo para não cortar na tela
  useEffect(() => {
    if (isOpen && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow < 260 && rect.top > spaceBelow) {
        setOpenUpwards(true);
      } else {
        setOpenUpwards(false);
      }
    }
  }, [isOpen]);

  // Foco no input de busca ao abrir
  useEffect(() => {
    if (isOpen && searchInputRef.current && options.length > 5) {
      setTimeout(() => searchInputRef.current?.focus(), 50);
    } else {
      setSearchTerm('');
    }
  }, [isOpen, options.length]);

  // Fechar ao clicar fora ou pressionar Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className={`relative w-full ${isOpen ? 'z-50' : 'z-10'} ${className}`}>
      {/* Botão Gatilho (Trigger) */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`flex w-full items-center justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-zinc-900/90 px-3.5 py-2.5 text-xs sm:text-sm font-medium text-zinc-100 transition shadow-inner hover:border-white/20 hover:bg-zinc-850 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 ${
          isOpen ? 'border-emerald-500/50 ring-2 ring-emerald-500/20' : ''
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 text-left">
          {selectedOption?.color && (
            <span
              className="h-2.5 w-2.5 rounded-full shrink-0 ring-2 ring-white/10"
              style={{ backgroundColor: selectedOption.color }}
            />
          )}
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          {selectedOption?.badge && (
            <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
              {selectedOption.badge}
            </span>
          )}
        </div>
        <IconChevronDown
          className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform duration-200 ${
            isOpen ? 'rotate-180 text-emerald-400' : ''
          }`}
        />
      </button>

      {/* Popover / Dropdown Menu */}
      {isOpen && (
        <div
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} ${
            openUpwards ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } z-50 w-full min-w-[240px] max-w-[420px] overflow-hidden rounded-2xl border border-white/15 bg-zinc-950 p-1.5 shadow-2xl shadow-black ring-1 ring-white/10 animate-in fade-in zoom-in-95 duration-100`}
        >
          {/* Campo de Busca Rápida (quando houver mais de 5 opções) */}
          {options.length > 5 && (
            <div className="relative mb-1 px-1 pt-1">
              <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full rounded-xl border border-white/[0.08] bg-zinc-900/90 pl-8 pr-7 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/50"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-zinc-500 hover:text-zinc-300"
                >
                  ✕
                </button>
              )}
            </div>
          )}

          {/* Lista com Rolagem */}
          <div className="max-h-56 overflow-y-auto space-y-0.5 overscroll-contain pr-0.5">
            {filteredOptions.length === 0 ? (
              <div className="py-4 text-center text-xs text-zinc-500 font-medium">
                Nenhuma opção encontrada
              </div>
            ) : (
              filteredOptions.map((opt) => {
                const isSelected = String(opt.value) === String(value);
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    onClick={() => {
                      onChange(String(opt.value));
                      setIsOpen(false);
                      setSearchTerm('');
                    }}
                    className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-xs sm:text-sm font-medium transition cursor-pointer select-none ${
                      isSelected
                        ? 'bg-emerald-500/15 text-emerald-300 font-semibold border border-emerald-500/25'
                        : 'text-zinc-300 hover:bg-zinc-900/90 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      {opt.color ? (
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0 ring-2 ring-white/10"
                          style={{ backgroundColor: opt.color }}
                        />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-zinc-700 group-hover:bg-zinc-500 shrink-0" />
                      )}
                      <span className="truncate">{opt.label}</span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {opt.badge && (
                        <span className="rounded-md bg-zinc-900 border border-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 font-semibold">
                          {opt.badge}
                        </span>
                      )}
                      {isSelected && (
                        <IconCheck className="h-4 w-4 text-emerald-400 shrink-0 stroke-[2.5]" />
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Input com Autocomplete / Memória Clicável ----------
function stripAccents(str: string) {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function AutocompleteInput({
  value,
  onValueChange,
  suggestions,
  onRemoveSuggestion,
  placeholder,
  maxLength,
  required,
  className = '',
  maxVisible = 12,
}: {
  value: string;
  onValueChange: (val: string) => void;
  suggestions: string[];
  onRemoveSuggestion?: (val: string) => void;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  className?: string;
  maxVisible?: number;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = stripAccents(value.trim());
    if (!q) return suggestions.slice(0, maxVisible);

    const starts: string[] = [];
    const contains: string[] = [];
    for (const item of suggestions) {
      const norm = stripAccents(item);
      if (norm === q) continue; // já está exatamente preenchido
      if (norm.startsWith(q)) starts.push(item);
      else if (norm.includes(q)) contains.push(item);
    }
    return [...starts, ...contains].slice(0, maxVisible);
  }, [suggestions, value, maxVisible]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [value, open]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [open]);

  const showDropdown = open && filtered.length > 0;

  return (
    <div ref={containerRef} className={`relative w-full ${showDropdown ? 'z-40' : ''}`}>
      <input
        type="text"
        value={value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          onValueChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!showDropdown) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => (i + 1) % filtered.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => (i <= 0 ? filtered.length - 1 : i - 1));
          } else if (e.key === 'Enter' && activeIndex >= 0 && filtered[activeIndex]) {
            e.preventDefault();
            onValueChange(filtered[activeIndex]);
            setOpen(false);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        placeholder={placeholder}
        maxLength={maxLength}
        required={required}
        autoComplete="off"
        className={`w-full rounded-xl border border-white/[0.08] bg-zinc-900/90 px-3.5 py-2.5 text-sm sm:text-base text-zinc-100 placeholder:text-zinc-600 outline-none transition focus:border-emerald-500/60 focus:bg-zinc-900 focus:ring-2 focus:ring-emerald-500/20 ${className}`}
      />

      {showDropdown && (
        <div className="absolute left-0 right-0 top-full mt-1.5 z-50 overflow-hidden rounded-2xl border border-white/[0.12] bg-zinc-950/98 shadow-2xl shadow-black/80 backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
            <span>💡 Salvos na memória</span>
            <span>Toque para preencher</span>
          </div>
          <div className="max-h-52 overflow-y-auto py-1">
            {filtered.map((item, idx) => {
              const isActive = idx === activeIndex;
              return (
                <div
                  key={item}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onValueChange(item);
                    setOpen(false);
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`group flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs sm:text-sm transition ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-200'
                      : 'text-zinc-200 hover:bg-zinc-900'
                  }`}
                >
                  <span className="truncate font-medium">{item}</span>
                  {onRemoveSuggestion && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onRemoveSuggestion(item);
                      }}
                      title="Remover da memória local"
                      aria-label={`Remover ${item}`}
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 opacity-70 hover:bg-red-500/15 hover:text-red-400 hover:opacity-100 transition"
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Modal Base com Portal no Body e Posicionamento Mobile Seguro ----------
export function Modal({
  isOpen,
  onClose,
  children,
  maxWidth = 'max-w-lg',
  className = '',
}: {
  isOpen: boolean;
  onClose?: () => void;
  children: ReactNode;
  maxWidth?: string;
  className?: string;
}) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    document.addEventListener('keydown', handleKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center overflow-y-auto bg-black/80 backdrop-blur-sm p-3 sm:p-4 pt-8 sm:pt-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidth} rounded-2xl border border-white/[0.1] bg-zinc-950 p-5 shadow-2xl animate-in fade-in zoom-in-95 duration-150 my-auto sm:my-auto ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
