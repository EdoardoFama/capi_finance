import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { useAuth } from './context';

export type SuggestionsState = {
  titles: string[];
  descriptions: string[];
  inflowDescriptions: string[];
};

const EMPTY_STATE: SuggestionsState = {
  titles: [],
  descriptions: [],
  inflowDescriptions: [],
};

const MAX_TITLES = 150;
const MAX_DESCRIPTIONS = 150;
const MAX_INFLOW_DESCRIPTIONS = 80;

const memoryByUser = new Map<number, SuggestionsState>();
const fetchedUsers = new Set<number>();
const listeners = new Set<() => void>();

function storageKey(userId: number) {
  return `capi:suggestions_v1:${userId}`;
}

function normalizeKey(value: string) {
  return value.trim().toLowerCase();
}

function mergeUnique(primary: string[], secondary: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, secondary]) {
    for (const raw of list) {
      const cleaned = raw.trim();
      if (!cleaned) continue;
      const key = normalizeKey(cleaned);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
      if (out.length >= max) return out;
    }
  }
  return out;
}

function readLocal(userId: number): SuggestionsState {
  const cached = memoryByUser.get(userId);
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SuggestionsState>;
      const state: SuggestionsState = {
        titles: Array.isArray(parsed.titles) ? parsed.titles : [],
        descriptions: Array.isArray(parsed.descriptions) ? parsed.descriptions : [],
        inflowDescriptions: Array.isArray(parsed.inflowDescriptions) ? parsed.inflowDescriptions : [],
      };
      memoryByUser.set(userId, state);
      return state;
    }
  } catch {}
  memoryByUser.set(userId, EMPTY_STATE);
  return EMPTY_STATE;
}

function writeLocal(userId: number, state: SuggestionsState) {
  memoryByUser.set(userId, state);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(state));
  } catch {}
  listeners.forEach((fn) => fn());
}

export function rememberExpenseSuggestion(
  userId: number | undefined,
  entry: { title?: string; description?: string },
) {
  if (!userId) return;
  const current = readLocal(userId);
  const nextTitles = entry.title?.trim()
    ? mergeUnique([entry.title.trim()], current.titles, MAX_TITLES)
    : current.titles;
  const nextDescriptions = entry.description?.trim()
    ? mergeUnique([entry.description.trim()], current.descriptions, MAX_DESCRIPTIONS)
    : current.descriptions;

  if (nextTitles !== current.titles || nextDescriptions !== current.descriptions) {
    writeLocal(userId, {
      ...current,
      titles: nextTitles,
      descriptions: nextDescriptions,
    });
  }
}

export function rememberInflowSuggestion(userId: number | undefined, description?: string) {
  if (!userId || !description?.trim()) return;
  const current = readLocal(userId);
  const nextInflows = mergeUnique(
    [description.trim()],
    current.inflowDescriptions,
    MAX_INFLOW_DESCRIPTIONS,
  );
  writeLocal(userId, {
    ...current,
    inflowDescriptions: nextInflows,
  });
}

export function forgetSuggestion(
  userId: number | undefined,
  kind: 'titles' | 'descriptions' | 'inflowDescriptions',
  value: string,
) {
  if (!userId) return;
  const current = readLocal(userId);
  const targetKey = normalizeKey(value);
  writeLocal(userId, {
    ...current,
    [kind]: current[kind].filter((item) => normalizeKey(item) !== targetKey),
  });
}

export function useExpenseSuggestions() {
  const { user } = useAuth();
  const userId = user?.id;
  const [, setTick] = useState(0);

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  useEffect(() => {
    if (!userId || fetchedUsers.has(userId)) return;
    fetchedUsers.add(userId);

    api<{
      titles: string[];
      descriptions: string[];
      inflow_descriptions: string[];
    }>('/expenses/suggestions')
      .then((res) => {
        const current = readLocal(userId);
        writeLocal(userId, {
          titles: mergeUnique(current.titles, res.titles ?? [], MAX_TITLES),
          descriptions: mergeUnique(current.descriptions, res.descriptions ?? [], MAX_DESCRIPTIONS),
          inflowDescriptions: mergeUnique(
            current.inflowDescriptions,
            res.inflow_descriptions ?? [],
            MAX_INFLOW_DESCRIPTIONS,
          ),
        });
      })
      .catch(() => {
        fetchedUsers.delete(userId);
      });
  }, [userId]);

  const state = userId ? readLocal(userId) : EMPTY_STATE;

  const rememberExpense = useCallback(
    (entry: { title?: string; description?: string }) => {
      rememberExpenseSuggestion(userId, entry);
    },
    [userId],
  );

  const rememberInflow = useCallback(
    (description?: string) => {
      rememberInflowSuggestion(userId, description);
    },
    [userId],
  );

  const forget = useCallback(
    (kind: 'titles' | 'descriptions' | 'inflowDescriptions', value: string) => {
      forgetSuggestion(userId, kind, value);
    },
    [userId],
  );

  return {
    titles: state.titles,
    descriptions: state.descriptions,
    inflowDescriptions: state.inflowDescriptions,
    rememberExpense,
    rememberInflow,
    forget,
  };
}
