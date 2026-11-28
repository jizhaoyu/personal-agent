import React, { useState, useRef } from 'react';
import {
  Wallet,
  Users,
  Sparkles,
  Trash2,
  Pencil,
  Plus,
  Check,
  X,
  Calendar,
} from 'lucide-react';
import type {
  WorkspaceMode,
  WalletCardState,
  WishItem,
  PersonProfile,
  CustomLivingCard,
  ExpenseEntry,
} from '../types';
import { Repository } from '../persistence/repository';
import {
  formatBudgetAmount,
  formatExpenseCategory,
  getLanguage,
  translate,
  useI18n,
  type I18nKey,
} from '../i18n';

interface LivingCardsBoardProps {
  mode: WorkspaceMode;
  highlightedCard?: string | null;
  onCompanionToast: (msg: string) => void;
}

const EXPENSE_CATEGORIES: ExpenseEntry['category'][] = [
  '餐饮☕',
  '购物🛍️',
  '出行🚕',
  '娱乐🎮',
  '生活🏠',
  '金库✨',
];

const monthFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
});

export function normalizeWallet(
  w: WalletCardState,
  defaults?: { title?: string; group?: string },
): WalletCardState {
  const lang = getLanguage();
  const defaultTitle = defaults?.title ?? translate(lang, 'cards.defaultWishTitle');
  const translatedGroup = translate(lang, 'cards.defaultWishGroup' as I18nKey);
  const defaultGroup = defaults?.group ?? (
    translatedGroup !== 'cards.defaultWishGroup'
      ? translatedGroup
      : (lang === 'en' ? 'Lifestyle' : '品质生活')
  );
  const wishes: WishItem[] = (w.wishes && w.wishes.length > 0)
    ? w.wishes.map(item => ({ ...item }))
    : [
        {
          id: 'wish-default',
          title: w.wishTitle || defaultTitle,
          targetAmount: w.wishTarget || 10000,
          savedAmount: w.wishSaved || 0,
          group: defaultGroup,
          isPrimary: true,
          createdAt: Date.now(),
        },
      ];
  const activeWishId = w.activeWishId && wishes.some(item => item.id === w.activeWishId)
    ? w.activeWishId
    : wishes.find(item => item.isPrimary)?.id || wishes[0].id;
  const activeWish = wishes.find(item => item.id === activeWishId) || wishes[0];
  return {
    ...w,
    wishTitle: activeWish.title,
    wishTarget: activeWish.targetAmount,
    wishSaved: Number.isFinite(activeWish.savedAmount) ? activeWish.savedAmount : (w.wishSaved || 0),
    wishes,
    activeWishId,
  };
}

export function applyWishDelta(
  w: WalletCardState,
  delta: number,
): WalletCardState {
  const base = normalizeWallet(w);
  if (!Number.isFinite(delta) || delta === 0) return base;
  const rawWishes = base.wishes || [];
  let targetId = base.activeWishId;
  if (delta < 0) {
    const active = rawWishes.find(item => item.id === targetId) || rawWishes[0];
    if (active && (active.savedAmount || 0) < Math.abs(delta)) {
      const fallback = rawWishes.find(item => (item.savedAmount || 0) >= Math.abs(delta))
        || rawWishes.find(item => (item.savedAmount || 0) > (active.savedAmount || 0));
      if (fallback) targetId = fallback.id;
    }
  }
  const wishes = rawWishes.map(item =>
    item.id === targetId
      ? { ...item, savedAmount: Math.max(0, +((item.savedAmount || 0) + delta).toFixed(2)) }
      : item,
  );
  const activeWish = wishes.find(item => item.id === base.activeWishId) || wishes[0];
  return normalizeWallet({
    ...base,
    wishSaved: activeWish
      ? activeWish.savedAmount
      : Math.max(0, +((base.wishSaved || 0) + delta).toFixed(2)),
    wishes,
  });
}

export function monthlyExpenseTotal(entries: WalletCardState['entries'], now = Date.now()): number {
  const month = monthFormatter.format(now);
  return entries.filter(entry => entry.type === 'expense' && Number.isFinite(entry.timestamp) &&
    monthFormatter.format(entry.timestamp) === month).reduce((sum, entry) => sum + entry.amount, 0);
}

export function boundedProgress(value: number, target: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(target) || target <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(value / target * 100)));
}

function splitTagList(raw: string): string[] {
  return [...new Set(raw.split(/[,，、;；]+/).map(s => s.trim()).filter(Boolean))];
}

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function useSafeMemo<T>(factory: () => T, deps: readonly unknown[]): T {
  const internals = (React as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H?: unknown } })
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (typeof (React as { useMemo?: unknown }).useMemo === 'function' && (!internals || internals.H != null)) {
    return (React as { useMemo: typeof React.useMemo }).useMemo(factory, deps as React.DependencyList);
  }
  return factory();
}

export const LivingCardsBoard: React.FC<LivingCardsBoardProps> = ({
  mode,
  highlightedCard,
  onCompanionToast,
}) => {
  const { lang, t } = useI18n();

  const isLife = mode === 'life';
  const cachedLife = isLife ? Repository.getCurrent().partitions.life : null;
  // Only the current space is read. The repository cache contains a bounded, already migrated window.
  const [wallet, setWallet] = useState<WalletCardState>(() =>
    normalizeWallet(cachedLife?.wallet || {
      monthlyBudget: 5000,
      wishTitle: translate(getLanguage(), 'cards.defaultWishTitle'),
      wishTarget: 10000,
      wishSaved: 0,
      entries: [],
    }),
  );
  const [persons, setPersons] = useState<PersonProfile[]>(() => cachedLife?.persons || []);
  const [customCards, setCustomCards] = useState<CustomLivingCard[]>(() =>
    cachedLife ? cachedLife.customCards.filter(c => c.cardKind !== 'checkin') : [],
  );
  const [activeSubTab, setActiveSubTab] = useState<string>(() =>
    highlightedCard && ['wallet', 'relationships', 'custom'].includes(highlightedCard) ? highlightedCard : 'wallet',
  );

  // Wallet inline editing & entry composer state
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetInput, setBudgetInput] = useState('');
  const [editingWish, setEditingWish] = useState(false);
  const [wishTitleInput, setWishTitleInput] = useState('');
  const [wishSavedInput, setWishSavedInput] = useState('');
  const [wishTargetInput, setWishTargetInput] = useState('');
  const [addingWish, setAddingWish] = useState(false);
  const [newWishTitle, setNewWishTitle] = useState('');
  const [newWishTarget, setNewWishTarget] = useState('');
  const [customSaveInput, setCustomSaveInput] = useState('');
  const [addingEntry, setAddingEntry] = useState(false);
  const [entryTitle, setEntryTitle] = useState('');
  const [entryAmount, setEntryAmount] = useState('');
  const [entryType, setEntryType] = useState<ExpenseEntry['type']>('expense');
  const [entryCategory, setEntryCategory] = useState<ExpenseEntry['category']>('餐饮☕');
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingEntryTitle, setEditingEntryTitle] = useState('');
  const [editingEntryAmount, setEditingEntryAmount] = useState('');
  const [editingEntryType, setEditingEntryType] = useState<ExpenseEntry['type']>('expense');
  const [editingEntryCategory, setEditingEntryCategory] = useState<ExpenseEntry['category']>('餐饮☕');
  const [showAllEntries, setShowAllEntries] = useState(false);
  const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);
  const [walletError, setWalletError] = useState('');

  // Relationships inline composer / editor state
  const [addingPerson, setAddingPerson] = useState(false);
  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [personName, setPersonName] = useState('');
  const [personRelation, setPersonRelation] = useState('');
  const [personTaboos, setPersonTaboos] = useState('');
  const [personPrefs, setPersonPrefs] = useState('');
  const [personDate, setPersonDate] = useState('');
  const [confirmDeletePersonId, setConfirmDeletePersonId] = useState<string | null>(null);
  const [personError, setPersonError] = useState('');

  // Custom cards increment step / direct edit state
  const [customStepInputs, setCustomStepInputs] = useState<Record<string, string>>({});
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [editingCustomValue, setEditingCustomValue] = useState('');
  const [customError, setCustomError] = useState('');

  const mountedRef = useRef(true);
  const activeModeRef = useRef(mode);
  const savingRef = useRef(false);
  activeModeRef.current = mode;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  React.useEffect(() => {
    if (!isLife) return;
    const syncCurrentSpace = () => {
      if (!mountedRef.current || activeModeRef.current !== 'life') return;
      const life = Repository.getCurrent().partitions.life;
      setCustomCards(life.customCards.filter(c => c.cardKind !== 'checkin'));
      setWallet(normalizeWallet(life.wallet));
      setPersons(life.persons);
    };
    syncCurrentSpace();
    if (highlightedCard && ['wallet', 'relationships', 'custom'].includes(highlightedCard)) {
      setActiveSubTab(highlightedCard);
    } else {
      setActiveSubTab('wallet');
    }
    return Repository.subscribe(syncCurrentSpace);
  }, [isLife, highlightedCard]);

  // The cache is a bounded page, so this is an explicitly partial budget reference.
  const totalSpent = useSafeMemo(() => monthlyExpenseTotal(wallet.entries), [wallet.entries]);
  const budgetUsedPct = boundedProgress(totalSpent, wallet.monthlyBudget);
  const wishPct = boundedProgress(wallet.wishSaved, wallet.wishTarget);
  const wishes = wallet.wishes || [];
  const sortedEntries = useSafeMemo(
    () => [...wallet.entries].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)),
    [wallet.entries],
  );
  const visibleEntries = useSafeMemo(
    () => (showAllEntries ? sortedEntries : sortedEntries.slice(0, 6)),
    [showAllEntries, sortedEntries],
  );

  if (!isLife) {
    return (
      <div className="p-4 rounded-2xl border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-muted)]">
        {t('cards.lifeOnlyNotice')}
      </div>
    );
  }

  const persistUpdate = async (save: () => void | Promise<void>, update: () => void, success: string) => {
    if (savingRef.current) return;
    savingRef.current = true;
    const sourceMode = mode;
    try {
      await save();
      if (!mountedRef.current || activeModeRef.current !== sourceMode) return;
      update();
      onCompanionToast(success);
    } catch {
      if (mountedRef.current && activeModeRef.current === sourceMode) {
        onCompanionToast(t('cards.saveFailedToast'));
      }
    } finally {
      savingRef.current = false;
    }
  };

  const applyDepositToWallet = (amount: number, entryTitleText: string): WalletCardState => {
    const adjusted = applyWishDelta(wallet, amount);
    const nextEntry: ExpenseEntry = {
      id: makeLocalId('exp'),
      title: entryTitleText,
      amount,
      type: 'saving',
      category: '金库✨',
      timestamp: Date.now(),
    };
    return normalizeWallet({
      ...adjusted,
      entries: [nextEntry, ...adjusted.entries],
    });
  };

  const handleQuickSaveWish = () => {
    const next = applyDepositToWallet(200, t('cards.quickSaveEntryTitle'));
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => setWallet(next),
      t('cards.quickSaveToastFormatted', {
        delta: formatBudgetAmount(200, lang),
        saved: formatBudgetAmount(next.wishSaved, lang),
      }),
    );
  };

  const handleCustomDeposit = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(customSaveInput);
    if (!Number.isFinite(amount) || amount <= 0) {
      setWalletError(t('cards.errPositiveAmount'));
      return;
    }
    setWalletError('');
    const rounded = +amount.toFixed(2);
    const next = applyDepositToWallet(rounded, t('cards.quickSaveEntryTitle'));
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setCustomSaveInput('');
      },
      t('cards.depositToast', {
        amount: formatBudgetAmount(rounded, lang),
        saved: formatBudgetAmount(next.wishSaved, lang),
      }),
    );
  };

  const handleSaveBudget = (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(budgetInput);
    if (!Number.isFinite(val) || val < 0) {
      setWalletError(t('cards.errBudgetNonNeg'));
      return;
    }
    setWalletError('');
    const next = normalizeWallet({ ...wallet, monthlyBudget: +val.toFixed(2) });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setEditingBudget(false);
      },
      t('cards.budgetUpdatedToast', { budget: formatBudgetAmount(next.monthlyBudget, lang) }),
    );
  };

  const handleSaveActiveWish = (e: React.FormEvent) => {
    e.preventDefault();
    const title = wishTitleInput.trim();
    const target = Number(wishTargetInput);
    const base = normalizeWallet(wallet);
    const saved = wishSavedInput.trim() === '' ? base.wishSaved : Number(wishSavedInput);
    if (!title) {
      setWalletError(t('cards.errWishTitleRequired'));
      return;
    }
    if (!Number.isFinite(target) || target <= 0) {
      setWalletError(t('cards.errWishTargetPositive'));
      return;
    }
    if (!Number.isFinite(saved) || saved < 0) {
      setWalletError(t('cards.errWishSavedNonNeg'));
      return;
    }
    setWalletError('');
    const roundedTarget = +target.toFixed(2);
    const roundedSaved = +saved.toFixed(2);
    const wishes = (base.wishes || []).map(item =>
      item.id === base.activeWishId
        ? { ...item, title, targetAmount: roundedTarget, savedAmount: roundedSaved }
        : item,
    );
    const next = normalizeWallet({
      ...base,
      wishTitle: title,
      wishTarget: roundedTarget,
      wishSaved: roundedSaved,
      wishes,
    });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setEditingWish(false);
      },
      t('cards.wishUpdatedToast', { title }),
    );
  };

  const handleAddWish = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newWishTitle.trim();
    const target = Number(newWishTarget);
    if (!title) {
      setWalletError(t('cards.errWishTitleRequired'));
      return;
    }
    if (!Number.isFinite(target) || target <= 0) {
      setWalletError(t('cards.errWishTargetPositive'));
      return;
    }
    setWalletError('');
    const base = normalizeWallet(wallet);
    const defaultGroupResolved = translate(lang, 'cards.defaultWishGroup' as I18nKey);
    const created: WishItem = {
      id: makeLocalId('wish'),
      title,
      targetAmount: +target.toFixed(2),
      savedAmount: 0,
      group: defaultGroupResolved !== 'cards.defaultWishGroup'
        ? defaultGroupResolved
        : (lang === 'en' ? 'Lifestyle' : '品质生活'),
      isPrimary: true,
      createdAt: Date.now(),
    };
    const wishes: WishItem[] = (base.wishes || []).map(item => ({ ...item, isPrimary: false }));
    wishes.push(created);
    const next = normalizeWallet({
      ...base,
      activeWishId: created.id,
      wishTitle: created.title,
      wishTarget: created.targetAmount,
      wishSaved: 0,
      wishes,
    });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setAddingWish(false);
        setNewWishTitle('');
        setNewWishTarget('');
      },
      t('cards.wishAddedToast', { title }),
    );
  };

  const handleSwitchWish = (wishId: string) => {
    if (wishId === wallet.activeWishId) return;
    const base = normalizeWallet(wallet);
    const target = (base.wishes || []).find(w => w.id === wishId);
    if (!target) return;
    const wishes = (base.wishes || []).map(w => ({ ...w, isPrimary: w.id === wishId }));
    const next = normalizeWallet({
      ...base,
      activeWishId: wishId,
      wishTitle: target.title,
      wishTarget: target.targetAmount,
      wishSaved: target.savedAmount,
      wishes,
    });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setEditingWish(false);
      },
      t('cards.wishSwitchedToast', { title: target.title }),
    );
  };

  const handleAddEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const title = entryTitle.trim();
    const amount = Number(entryAmount);
    if (!title) {
      setWalletError(t('cards.errEntryTitleRequired'));
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setWalletError(t('cards.errPositiveAmount'));
      return;
    }
    setWalletError('');
    const rounded = +amount.toFixed(2);
    const created: ExpenseEntry = {
      id: makeLocalId('exp'),
      title,
      amount: rounded,
      type: entryType,
      category: entryType === 'expense' ? entryCategory : '金库✨',
      timestamp: Date.now(),
    };
    const delta = entryType === 'saving' || entryType === 'income' ? rounded : 0;
    const adjusted = applyWishDelta(wallet, delta);
    const next = normalizeWallet({
      ...adjusted,
      entries: [created, ...adjusted.entries],
    });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        setAddingEntry(false);
        setEntryTitle('');
        setEntryAmount('');
      },
      t('cards.entryAddedToast', { title, amount: formatBudgetAmount(rounded, lang) }),
    );
  };

  const resetEntryEdit = () => {
    setEditingEntryId(null);
    setEditingEntryTitle('');
    setEditingEntryAmount('');
    setEditingEntryType('expense');
    setEditingEntryCategory('餐饮☕');
  };

  const openEntryEdit = (entry: ExpenseEntry) => {
    setConfirmDeleteEntryId(null);
    setEditingEntryId(entry.id);
    setEditingEntryTitle(entry.title);
    setEditingEntryAmount(String(entry.amount));
    setEditingEntryType(entry.type);
    setEditingEntryCategory(entry.category === '金库✨' && entry.type === 'expense' ? '餐饮☕' : entry.category);
    setWalletError('');
  };

  const handleSaveEditedEntry = (e: React.FormEvent, original: ExpenseEntry) => {
    e.preventDefault();
    const title = editingEntryTitle.trim();
    const amount = Number(editingEntryAmount);
    if (!title) {
      setWalletError(t('cards.errEntryTitleRequired'));
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setWalletError(t('cards.errPositiveAmount'));
      return;
    }
    setWalletError('');
    const rounded = +amount.toFixed(2);
    const updatedCategory: ExpenseEntry['category'] = editingEntryType === 'expense'
      ? (editingEntryCategory === '金库✨' ? '餐饮☕' : editingEntryCategory)
      : '金库✨';
    const updatedEntry: ExpenseEntry = {
      ...original,
      title,
      amount: rounded,
      type: editingEntryType,
      category: updatedCategory,
    };
    const oldWishContribution = original.type === 'saving' || original.type === 'income' ? original.amount : 0;
    const newWishContribution = updatedEntry.type === 'saving' || updatedEntry.type === 'income' ? updatedEntry.amount : 0;
    const wishDelta = +(newWishContribution - oldWishContribution).toFixed(2);
    const adjusted = applyWishDelta(wallet, wishDelta);
    const next = normalizeWallet({
      ...adjusted,
      entries: adjusted.entries.map(item => (item.id === original.id ? updatedEntry : item)),
    });
    return persistUpdate(
      () => Repository.saveWalletCard(next),
      () => {
        setWallet(next);
        resetEntryEdit();
      },
      t('cards.entryUpdatedToast', { title, amount: formatBudgetAmount(rounded, lang) }),
    );
  };

  const handleDeleteEntry = (entry: ExpenseEntry) => {
    setConfirmDeleteEntryId(null);
    const wishDelta = entry.type === 'saving' || entry.type === 'income' ? -entry.amount : 0;
    const adjusted = applyWishDelta(wallet, wishDelta);
    const nextWallet = normalizeWallet({
      ...adjusted,
      entries: adjusted.entries.filter(item => item.id !== entry.id),
    });
    return persistUpdate(
      async () => {
        if (typeof Repository.transaction === 'function') {
          const mutations: Array<{ kind: 'expense' | 'wallet'; id: string; before: any; after: any }> = [];
          const beforeExpense = typeof Repository.get === 'function'
            ? await Repository.get<ExpenseEntry>('life', 'expense', entry.id)
            : entry;
          if (beforeExpense) {
            mutations.push({ kind: 'expense', id: entry.id, before: beforeExpense, after: null });
          }
          if (wishDelta !== 0) {
            const { entries: _entries, ...nextConfig } = nextWallet;
            const beforeWallet = typeof Repository.get === 'function'
              ? await Repository.get<Omit<WalletCardState, 'entries'>>('life', 'wallet', 'wallet')
              : null;
            if (JSON.stringify(beforeWallet) !== JSON.stringify(nextConfig)) {
              mutations.push({ kind: 'wallet', id: 'wallet', before: beforeWallet, after: nextConfig });
            }
          }
          if (mutations.length > 0) {
            const res = await Repository.transaction(
              'life',
              mutations,
              { event: true, sourceText: t('cards.deleteEntryAuditSource') },
            );
            if (!res.ok) throw new Error(res.error);
          }
        } else if (typeof Repository.saveWalletCard === 'function') {
          await Repository.saveWalletCard(nextWallet);
        }
      },
      () => {
        setWallet(prev => {
          const nextAdjusted = applyWishDelta(prev, wishDelta);
          return normalizeWallet({
            ...nextAdjusted,
            entries: nextAdjusted.entries.filter(item => item.id !== entry.id),
          });
        });
        if (editingEntryId === entry.id) resetEntryEdit();
      },
      t('cards.entryDeletedToast', { title: entry.title }),
    );
  };

  const resetPersonForm = () => {
    setAddingPerson(false);
    setEditingPersonId(null);
    setPersonName('');
    setPersonRelation('');
    setPersonTaboos('');
    setPersonPrefs('');
    setPersonDate('');
    setPersonError('');
  };

  const openPersonEdit = (p: PersonProfile) => {
    const listSep = lang === 'en' ? ', ' : '、';
    setAddingPerson(false);
    setEditingPersonId(p.id);
    setPersonName(p.name);
    setPersonRelation(p.relation);
    setPersonTaboos(p.taboos.join(listSep));
    setPersonPrefs(p.preferences.join(listSep));
    setPersonDate(p.nextImportantDate || '');
    setConfirmDeletePersonId(null);
    setPersonError('');
  };

  const handleSavePerson = (e: React.FormEvent) => {
    e.preventDefault();
    const name = personName.trim();
    if (!name) {
      setPersonError(t('cards.errPersonNameRequired'));
      return;
    }
    setPersonError('');
    const relation = personRelation.trim() || t('cards.defaultRelation');
    const taboos = splitTagList(personTaboos);
    const preferences = splitTagList(personPrefs);
    const cleanDate = personDate.trim();
    const record: PersonProfile = {
      id: editingPersonId || makeLocalId('person'),
      name,
      relation,
      taboos,
      preferences,
      ...(cleanDate ? { nextImportantDate: cleanDate } : {}),
      updatedAt: Date.now(),
    };
    const isEdit = Boolean(editingPersonId);
    return persistUpdate(
      () => Repository.upsert('life', 'person', [record], true),
      () => {
        setPersons(prev => {
          if (isEdit) return prev.map(item => item.id === record.id ? record : item);
          return [record, ...prev];
        });
        resetPersonForm();
      },
      isEdit
        ? t('cards.personUpdatedToast', { name })
        : t('cards.personAddedToast', { name }),
    );
  };

  const handleDeletePerson = (person: PersonProfile) => {
    setConfirmDeletePersonId(null);
    return persistUpdate(
      async () => {
        if (typeof Repository.transaction === 'function') {
          const before = typeof Repository.get === 'function'
            ? await Repository.get<PersonProfile>('life', 'person', person.id)
            : person;
          if (before) {
            const res = await Repository.transaction(
              'life',
              [{ kind: 'person', id: person.id, before, after: null }],
              { event: true, sourceText: t('cards.deletePersonAuditSource') },
            );
            if (!res.ok) throw new Error(res.error);
          }
        }
      },
      () => {
        setPersons(prev => prev.filter(item => item.id !== person.id));
        if (editingPersonId === person.id) resetPersonForm();
      },
      t('cards.personDeletedToast', { name: person.name }),
    );
  };

  const getCustomStep = (cardId: string): number => {
    const raw = customStepInputs[cardId];
    if (raw === undefined || raw.trim() === '') return 10;
    const parsed = Math.round(Number(raw));
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 10;
  };

  const handleAdvanceCustomCard = (card: CustomLivingCard, delta: number) => {
    const step = Number.isFinite(delta) && delta >= 1 ? Math.round(delta) : 10;
    const updated: CustomLivingCard = {
      ...card,
      metricValue: Math.min(card.metricTarget, card.metricValue + step),
    };
    setCustomError('');
    return persistUpdate(
      () => Repository.upsert(mode, 'custom', [updated], true),
      () => setCustomCards(previous => previous.map(item => item.id === card.id ? updated : item)),
      t('cards.customUpdatedToast', { title: card.title }),
    );
  };

  const handleSetCustomCardValue = (card: CustomLivingCard, rawValue: string) => {
    const trimmed = rawValue.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed) || parsed < 0) {
      setCustomError(t('cards.errInvalidCustomValue'));
      return;
    }
    setCustomError('');
    const nextValue = Math.min(card.metricTarget, Math.max(0, Math.round(parsed)));
    const updated: CustomLivingCard = { ...card, metricValue: nextValue };
    return persistUpdate(
      () => Repository.upsert(mode, 'custom', [updated], true),
      () => {
        setCustomCards(previous => previous.map(item => item.id === card.id ? updated : item));
        setEditingCustomId(null);
      },
      t('cards.customUpdatedToast', { title: card.title }),
    );
  };

  const renderDeleteConfirm = (prompt: string, onConfirm: () => void, onCancel: () => void) => (
    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--line-hairline)]">
      <span className="text-xs text-[var(--danger-ink)]">{prompt}</span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onConfirm}
          className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg bg-[var(--danger-ink)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
        >
          {t('common.confirm')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full min-h-[420px] md:h-[460px] rounded-2xl shadow-sm overflow-hidden border border-[var(--line-hairline)] bg-[var(--surface-card)] text-[var(--ink-primary)] transition-colors duration-200">
      {/* 顶部子导航栏 */}
      <div className="px-3 py-2 border-b border-[var(--line-hairline)] bg-[var(--surface-subtle)] flex items-center justify-between gap-1 overflow-x-auto no-drag shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveSubTab('wallet')}
            className={`min-h-[var(--touch-target-min,34px)] flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'wallet'
                ? 'bg-[var(--accent-primary)] text-[var(--on-accent)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Wallet size={13} />
            <span>{t('cards.tabWallet')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('relationships')}
            className={`min-h-[var(--touch-target-min,34px)] flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'relationships'
                ? 'bg-[var(--accent-primary)] text-[var(--on-accent)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Users size={13} />
            <span>{t('cards.tabRelationships')}</span>
          </button>
          {customCards.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveSubTab('custom')}
              className={`min-h-[var(--touch-target-min,34px)] flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                activeSubTab === 'custom'
                  ? 'bg-[var(--accent-primary)] text-[var(--on-accent)]'
                  : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Sparkles size={13} />
              <span>{t('cards.tabCustom', { count: customCards.length })}</span>
            </button>
          )}
        </div>
      </div>

      {/* 主体内容区 */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {/* ==================== 1: 随口记账与心愿小金库 ==================== */}
        {activeSubTab === 'wallet' && (
          <div className="space-y-3">
            {walletError && (
              <div
                className="px-3 py-2 rounded-lg border border-[var(--danger-line)] bg-[var(--danger-soft)] text-xs text-[var(--danger-ink)] flex items-center justify-between gap-2"
                role="alert"
              >
                <span>{walletError}</span>
                <button
                  type="button"
                  onClick={() => setWalletError('')}
                  className="min-h-[var(--touch-target-min,34px)] inline-flex items-center text-xs font-semibold underline cursor-pointer shrink-0"
                >
                  {t('common.collapse')}
                </button>
              </div>
            )}

            {/* 月度预算 */}
            <div className="p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--line-hairline)] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--ink-primary)]">{t('cards.monthlyBudgetHeading')}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[var(--accent-primary)] font-bold tabular-nums">
                    {t('cards.budgetSummaryFormatted', {
                      spent: formatBudgetAmount(Math.round(totalSpent), lang),
                      budget: formatBudgetAmount(wallet.monthlyBudget, lang),
                    })}
                  </span>
                  <button
                    type="button"
                    aria-label={t('cards.editBudgetAria')}
                    onClick={() => {
                      setEditingBudget(!editingBudget);
                      setBudgetInput(String(wallet.monthlyBudget));
                      setWalletError('');
                    }}
                    className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] flex items-center justify-center cursor-pointer"
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="w-full h-2.5 bg-[var(--surface-subtle)] border border-[var(--line-hairline)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-all duration-500"
                  style={{ width: `${budgetUsedPct}%` }}
                />
              </div>

              <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                {t('cards.recentWindowHint', { count: wallet.entries.length })}
              </p>

              {editingBudget && (
                <form onSubmit={handleSaveBudget} className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[var(--line-hairline)]">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    aria-label={t('cards.budgetInputAria')}
                    value={budgetInput}
                    onChange={e => setBudgetInput(e.target.value)}
                    style={{ width: '120px' }}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                  >
                    {t('common.save')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingBudget(false)}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                </form>
              )}
            </div>

            {/* 心愿攒钱罐 */}
            <div className="p-3 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] space-y-2.5">
              {wishes.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {wishes.map(w => (
                    <button
                      type="button"
                      key={w.id}
                      onClick={() => handleSwitchWish(w.id)}
                      className={`min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer transition-colors ${
                        w.id === wallet.activeWishId
                          ? 'bg-[var(--accent-primary)] text-[var(--on-accent)] border-[var(--accent-primary)]'
                          : 'bg-[var(--surface-card)] text-[var(--ink-primary)] border-[var(--line-hairline)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      {w.title}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div className="space-y-1 flex-1 min-w-0 pr-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[var(--ink-primary)] truncate">{wallet.wishTitle}</span>
                    <span className="font-mono text-xs font-semibold text-[var(--accent-primary)] tabular-nums shrink-0">{wishPct}%</span>
                  </div>
                  <div className="w-full h-2 bg-[var(--surface-card)] border border-[var(--line-hairline)] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--positive-ink)] transition-all duration-500"
                      style={{ width: `${wishPct}%` }}
                    />
                  </div>
                  <span className="text-xs text-[var(--ink-muted)] block tabular-nums">
                    {t('cards.wishSavedFormatted', {
                      saved: formatBudgetAmount(wallet.wishSaved, lang),
                      target: formatBudgetAmount(wallet.wishTarget, lang),
                    })}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={handleQuickSaveWish}
                    className="min-h-[var(--touch-target-min,34px)] px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                  >
                    {t('cards.quickSaveBtn')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('cards.editWishAria')}
                    onClick={() => {
                      setEditingWish(!editingWish);
                      setAddingWish(false);
                      setWishTitleInput(wallet.wishTitle);
                      setWishSavedInput(String(wallet.wishSaved));
                      setWishTargetInput(String(wallet.wishTarget));
                      setWalletError('');
                    }}
                    className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg bg-[var(--surface-card)] border border-[var(--line-hairline)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] flex items-center justify-center cursor-pointer"
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* 自定义存入金额与新增心愿触发 */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--accent-border)]">
                <form onSubmit={handleCustomDeposit} className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    aria-label={t('cards.customDepositAria')}
                    placeholder={t('cards.customDepositPlaceholder')}
                    value={customSaveInput}
                    onChange={e => setCustomSaveInput(e.target.value)}
                    style={{ width: '110px' }}
                    className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg bg-[var(--surface-card)] border border-[var(--line-hairline)] text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  >
                    {t('cards.depositBtn')}
                  </button>
                </form>

                <button
                  type="button"
                  onClick={() => {
                    setAddingWish(!addingWish);
                    setEditingWish(false);
                    setWalletError('');
                  }}
                  className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] cursor-pointer flex items-center gap-1"
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{t('cards.newWishBtn')}</span>
                </button>
              </div>

              {editingWish && (
                <form onSubmit={handleSaveActiveWish} className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--accent-border)]">
                  <input
                    type="text"
                    maxLength={40}
                    aria-label={t('cards.wishTitleInputAria')}
                    placeholder={t('cards.wishTitlePlaceholder')}
                    value={wishTitleInput}
                    onChange={e => setWishTitleInput(e.target.value)}
                    className="flex-1 min-w-[120px] min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                  />
                  <input
                    type="number"
                    min={0}
                    step="any"
                    aria-label={t('cards.wishSavedInputAria')}
                    placeholder={t('cards.wishSavedPlaceholder')}
                    value={wishSavedInput}
                    onChange={e => setWishSavedInput(e.target.value)}
                    style={{ width: '100px' }}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                  <input
                    type="number"
                    min={1}
                    step="any"
                    aria-label={t('cards.wishTargetInputAria')}
                    placeholder={t('cards.wishTargetPlaceholder')}
                    value={wishTargetInput}
                    onChange={e => setWishTargetInput(e.target.value)}
                    style={{ width: '100px' }}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                  >
                    {t('common.save')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingWish(false)}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                </form>
              )}

              {addingWish && (
                <form onSubmit={handleAddWish} className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--accent-border)]">
                  <input
                    type="text"
                    maxLength={40}
                    aria-label={t('cards.newWishTitleAria')}
                    placeholder={t('cards.newWishTitlePlaceholder')}
                    value={newWishTitle}
                    onChange={e => setNewWishTitle(e.target.value)}
                    className="flex-1 min-w-[130px] min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                  />
                  <input
                    type="number"
                    min={1}
                    step="any"
                    aria-label={t('cards.newWishTargetAria')}
                    placeholder={t('cards.wishTargetPlaceholder')}
                    value={newWishTarget}
                    onChange={e => setNewWishTarget(e.target.value)}
                    style={{ width: '110px' }}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                  >
                    {t('cards.createWishBtn')}
                  </button>
                </form>
              )}
            </div>

            {/* 近期流水与手动记一笔 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-semibold text-[var(--ink-muted)]">{t('cards.recentEntriesTitle')}</span>
                <button
                  type="button"
                  onClick={() => {
                    setAddingEntry(!addingEntry);
                    setWalletError('');
                  }}
                  className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--bg-paper)] text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] cursor-pointer flex items-center gap-1"
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{t('cards.addEntryToggleBtn')}</span>
                </button>
              </div>

              {addingEntry && (
                <form onSubmit={handleAddEntry} className="p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--line-hairline)] space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      maxLength={40}
                      aria-label={t('cards.entryTitleAria')}
                      placeholder={t('cards.entryTitlePlaceholder')}
                      value={entryTitle}
                      onChange={e => setEntryTitle(e.target.value)}
                      className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                    />
                    <input
                      type="number"
                      min={0.01}
                      step="any"
                      aria-label={t('cards.entryAmountAria')}
                      placeholder={t('cards.entryAmountPlaceholder')}
                      value={entryAmount}
                      onChange={e => setEntryAmount(e.target.value)}
                      className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={t('cards.entryTypeAria')}
                        value={entryType}
                        onChange={e => setEntryType(e.target.value as ExpenseEntry['type'])}
                        style={{ width: 'auto' }}
                        className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                      >
                        <option value="expense">{t('cards.entryTypeExpense')}</option>
                        <option value="saving">{t('cards.entryTypeSaving')}</option>
                        <option value="income">{t('cards.entryTypeIncome')}</option>
                      </select>
                      {entryType === 'expense' && (
                        <select
                          aria-label={t('cards.entryCategoryAria')}
                          value={entryCategory}
                          onChange={e => setEntryCategory(e.target.value as ExpenseEntry['category'])}
                          style={{ width: 'auto' }}
                          className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                        >
                          {EXPENSE_CATEGORIES.map(cat => (
                            <option key={cat} value={cat}>{formatExpenseCategory(cat, lang)}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="submit"
                        className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                      >
                        {t('common.save')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddingEntry(false)}
                        className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {wallet.entries.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-[var(--line-hairline)] bg-[var(--bg-paper)] text-center space-y-2">
                  <p className="text-xs font-semibold text-[var(--ink-primary)]">
                    {t('cards.emptyEntriesTitle')}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                    {t('cards.emptyEntriesHint')}
                  </p>
                </div>
              ) : (
                <>
                  {visibleEntries.map((item) => {
                    const isPositive = item.type === 'saving' || item.type === 'income';
                    const isConfirming = confirmDeleteEntryId === item.id;
                    const isEditingItem = editingEntryId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="px-3 py-2 rounded-xl bg-[var(--bg-paper)] border border-[var(--line-hairline)] space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="px-2 py-0.5 rounded bg-[var(--surface-subtle)] border border-[var(--line-hairline)] text-xs text-[var(--accent-primary)] shrink-0">
                              {formatExpenseCategory(item.category, lang)}
                            </span>
                            <span className="font-medium text-[var(--ink-primary)] truncate">{item.title}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span
                              className={`font-mono font-semibold tabular-nums mr-0.5 ${
                                isPositive ? 'text-[var(--positive-hover)]' : 'text-[var(--ink-primary)]'
                              }`}
                            >
                              {isPositive ? `+${formatBudgetAmount(item.amount, lang)}` : `-${formatBudgetAmount(item.amount, lang)}`}
                            </span>
                            <button
                              type="button"
                              aria-label={t('cards.editEntryAria', { title: item.title })}
                              onClick={() => (isEditingItem ? resetEntryEdit() : openEntryEdit(item))}
                              className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] flex items-center justify-center cursor-pointer"
                            >
                              <Pencil size={13} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={t('cards.deleteEntryAria', { title: item.title })}
                              onClick={() => {
                                if (isEditingItem) resetEntryEdit();
                                setConfirmDeleteEntryId(isConfirming ? null : item.id);
                              }}
                              className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--danger-ink)] hover:bg-[var(--danger-soft)] flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        {isEditingItem && (
                          <form
                            onSubmit={(e) => handleSaveEditedEntry(e, item)}
                            className="pt-2 border-t border-[var(--line-hairline)] space-y-2"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                maxLength={40}
                                aria-label={t('cards.entryTitleAria')}
                                placeholder={t('cards.entryTitlePlaceholder')}
                                value={editingEntryTitle}
                                onChange={e => setEditingEntryTitle(e.target.value)}
                                className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                              />
                              <input
                                type="number"
                                min={0.01}
                                step="any"
                                aria-label={t('cards.entryAmountAria')}
                                placeholder={t('cards.entryAmountPlaceholder')}
                                value={editingEntryAmount}
                                onChange={e => setEditingEntryAmount(e.target.value)}
                                className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  aria-label={t('cards.entryTypeAria')}
                                  value={editingEntryType}
                                  onChange={e => setEditingEntryType(e.target.value as ExpenseEntry['type'])}
                                  style={{ width: 'auto' }}
                                  className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                                >
                                  <option value="expense">{t('cards.entryTypeExpense')}</option>
                                  <option value="saving">{t('cards.entryTypeSaving')}</option>
                                  <option value="income">{t('cards.entryTypeIncome')}</option>
                                </select>
                                {editingEntryType === 'expense' && (
                                  <select
                                    aria-label={t('cards.entryCategoryAria')}
                                    value={editingEntryCategory}
                                    onChange={e => setEditingEntryCategory(e.target.value as ExpenseEntry['category'])}
                                    style={{ width: 'auto' }}
                                    className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                                  >
                                    {EXPENSE_CATEGORIES.map(cat => (
                                      <option key={cat} value={cat}>{formatExpenseCategory(cat, lang)}</option>
                                    ))}
                                  </select>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="submit"
                                  className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                                >
                                  {t('common.save')}
                                </button>
                                <button
                                  type="button"
                                  onClick={resetEntryEdit}
                                  className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                                >
                                  {t('common.cancel')}
                                </button>
                              </div>
                            </div>
                          </form>
                        )}
                        {isConfirming && renderDeleteConfirm(
                          t('cards.confirmDeleteEntryPrompt'),
                          () => handleDeleteEntry(item),
                          () => setConfirmDeleteEntryId(null),
                        )}
                      </div>
                    );
                  })}
                  {wallet.entries.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setShowAllEntries(!showAllEntries)}
                      className="w-full min-h-[var(--touch-target-min,34px)] py-1.5 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] cursor-pointer"
                    >
                      {showAllEntries
                        ? t('cards.collapseEntriesBtn')
                        : t('cards.showAllEntriesBtn', { count: wallet.entries.length })}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* ==================== 2: 人脉与亲友档案簿 ==================== */}
        {activeSubTab === 'relationships' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ink-muted)]">
                {t('cards.personsCountLabel', { count: persons.length })}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (addingPerson) {
                    resetPersonForm();
                  } else {
                    resetPersonForm();
                    setAddingPerson(true);
                  }
                }}
                className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--bg-paper)] text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] cursor-pointer flex items-center gap-1"
              >
                <Plus size={12} aria-hidden="true" />
                <span>{t('cards.addPersonBtn')}</span>
              </button>
            </div>

            {personError && (
              <p className="px-3 py-2 rounded-lg border border-[var(--danger-line)] bg-[var(--danger-soft)] text-xs text-[var(--danger-ink)]" role="alert">
                {personError}
              </p>
            )}

            {(addingPerson || editingPersonId) && (
              <form onSubmit={handleSavePerson} className="p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--line-hairline)] space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    maxLength={40}
                    aria-label={t('cards.personNameAria')}
                    placeholder={t('cards.personNamePlaceholder')}
                    value={personName}
                    onChange={e => setPersonName(e.target.value)}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                  />
                  <input
                    type="text"
                    maxLength={24}
                    aria-label={t('cards.personRelationAria')}
                    placeholder={t('cards.personRelationPlaceholder')}
                    value={personRelation}
                    onChange={e => setPersonRelation(e.target.value)}
                    className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                  />
                </div>
                <input
                  type="text"
                  aria-label={t('cards.personTaboosAria')}
                  placeholder={t('cards.personTaboosPlaceholder')}
                  value={personTaboos}
                  onChange={e => setPersonTaboos(e.target.value)}
                  className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                />
                <input
                  type="text"
                  aria-label={t('cards.personPrefsAria')}
                  placeholder={t('cards.personPrefsPlaceholder')}
                  value={personPrefs}
                  onChange={e => setPersonPrefs(e.target.value)}
                  className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    maxLength={40}
                    aria-label={t('cards.personDateAria')}
                    placeholder={t('cards.personDatePlaceholder')}
                    value={personDate}
                    onChange={e => setPersonDate(e.target.value)}
                    className="flex-1 min-w-[140px] min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)]"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="submit"
                      className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                    >
                      {t('common.save')}
                    </button>
                    <button
                      type="button"
                      onClick={resetPersonForm}
                      className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {persons.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-[var(--line-hairline)] bg-[var(--bg-paper)] text-center space-y-2">
                <p className="text-xs font-semibold text-[var(--ink-primary)]">
                  {t('cards.emptyPersonsTitle')}
                </p>
                <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                  {t('cards.emptyPersonsHint')}
                </p>
              </div>
            ) : (
              persons.map((p) => {
                const isConfirming = confirmDeletePersonId === p.id;
                return (
                  <div
                    key={p.id}
                    className="p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--line-hairline)] space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm font-bold text-[var(--ink-primary)]">{p.name}</span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--surface-subtle)] border border-[var(--line-hairline)] text-[var(--accent-primary)]">
                          {p.relation}
                        </span>
                        {p.nextImportantDate && (
                          <span className="inline-flex items-center gap-1 text-xs font-mono text-[var(--danger-ink)] bg-[var(--danger-soft)] border border-[var(--danger-line)] px-2 py-0.5 rounded tabular-nums">
                            <Calendar size={12} aria-hidden="true" />
                            <span>{p.nextImportantDate}</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          aria-label={t('cards.editPersonAria', { name: p.name })}
                          onClick={() => openPersonEdit(p)}
                          className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] flex items-center justify-center cursor-pointer"
                        >
                          <Pencil size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={t('cards.deletePersonAria', { name: p.name })}
                          onClick={() => setConfirmDeletePersonId(isConfirming ? null : p.id)}
                          className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--danger-ink)] hover:bg-[var(--danger-soft)] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {p.taboos.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 items-center text-xs">
                        <span className="text-[var(--danger-ink)] font-semibold">{t('cards.taboosLabel')}</span>
                        {p.taboos.map((taboo, i) => (
                          <span key={i} className="px-2 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger-ink)] border border-[var(--danger-line)]">
                            {taboo}
                          </span>
                        ))}
                      </div>
                    )}

                    {p.preferences.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 items-center text-xs">
                        <span className="text-[var(--positive-hover)] font-semibold">{t('cards.preferencesLabel')}</span>
                        {p.preferences.map((pref, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded bg-[var(--positive-soft)] text-[var(--positive-hover)] border border-[var(--positive-line)]"
                          >
                            {pref}
                          </span>
                        ))}
                      </div>
                    )}

                    {isConfirming && renderDeleteConfirm(
                      t('cards.confirmDeletePersonPrompt', { name: p.name }),
                      () => handleDeletePerson(p),
                      () => setConfirmDeletePersonId(null),
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ==================== 3: 自定义活体卡 ==================== */}
        {activeSubTab === 'custom' && (
          <div className="space-y-3">
            {customError && (
              <div
                className="px-3 py-2 rounded-lg border border-[var(--danger-line)] bg-[var(--danger-soft)] text-xs text-[var(--danger-ink)] flex items-center justify-between gap-2"
                role="alert"
              >
                <span>{customError}</span>
                <button
                  type="button"
                  onClick={() => setCustomError('')}
                  className="min-h-[var(--touch-target-min,34px)] inline-flex items-center text-xs font-semibold underline cursor-pointer shrink-0"
                >
                  {t('common.collapse')}
                </button>
              </div>
            )}
            {customCards.map((c) => {
              const pct = boundedProgress(c.metricValue, c.metricTarget);
              const stepText = customStepInputs[c.id] ?? '10';
              const stepValue = getCustomStep(c.id);
              const isEditingVal = editingCustomId === c.id;
              return (
                <div
                  key={c.id}
                  className="p-3.5 rounded-xl border border-[var(--line-hairline)] bg-[var(--bg-paper)] space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[var(--ink-primary)]">
                      {c.icon} {c.title}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-mono font-bold text-[var(--accent-primary)] tabular-nums">
                        {c.metricValue} / {c.metricTarget} {c.unit} ({pct}%)
                      </span>
                      <button
                        type="button"
                        aria-label={t('cards.editCustomValueAria', { title: c.title })}
                        onClick={() => {
                          setCustomError('');
                          if (isEditingVal) {
                            setEditingCustomId(null);
                          } else {
                            setEditingCustomId(c.id);
                            setEditingCustomValue(String(c.metricValue));
                          }
                        }}
                        className="min-h-[var(--touch-target-min,34px)] min-w-[var(--touch-target-min,34px)] p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] flex items-center justify-center cursor-pointer"
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="w-full h-2 bg-[var(--surface-subtle)] border border-[var(--line-hairline)] rounded-full overflow-hidden">
                    <div className="h-full bg-[var(--accent-primary)] transition-all duration-300" style={{ width: `${pct}%` }} />
                  </div>

                  {isEditingVal && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="number"
                        min={0}
                        max={c.metricTarget}
                        aria-label={t('cards.customDirectInputAria')}
                        value={editingCustomValue}
                        onChange={e => {
                          setEditingCustomValue(e.target.value);
                          if (customError) setCustomError('');
                        }}
                        style={{ width: '110px' }}
                        className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-[var(--ink-primary)] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => handleSetCustomCardValue(c, editingCustomValue)}
                        className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg bg-[var(--accent-primary)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                      >
                        <Check size={12} aria-hidden="true" />
                        <span>{t('common.save')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCustomId(null);
                          setCustomError('');
                        }}
                        className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg text-xs text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer inline-flex items-center gap-1"
                      >
                        <X size={12} aria-hidden="true" />
                        <span>{t('common.cancel')}</span>
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      {[1, 5, 10].map((quickStep) => (
                        <button
                          type="button"
                          key={quickStep}
                          onClick={() => handleAdvanceCustomCard(c, quickStep)}
                          className="min-h-[var(--touch-target-min,34px)] px-2.5 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] cursor-pointer tabular-nums"
                        >
                          +{quickStep}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        aria-label={t('cards.customStepAria')}
                        value={stepText}
                        onChange={(e) => setCustomStepInputs(prev => ({ ...prev, [c.id]: e.target.value }))}
                        onBlur={() => {
                          const normalized = getCustomStep(c.id);
                          setCustomStepInputs(prev => ({ ...prev, [c.id]: String(normalized) }));
                        }}
                        style={{ width: '72px' }}
                        className="min-h-[var(--touch-target-min,34px)] px-2 py-1 rounded-lg border border-[var(--line-hairline)] bg-[var(--surface-card)] text-xs text-center text-[var(--ink-primary)] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => handleAdvanceCustomCard(c, stepValue)}
                        className="min-h-[var(--touch-target-min,34px)] px-3 py-1 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--on-accent)] text-xs font-semibold cursor-pointer"
                      >
                        {t('cards.customAdvanceBtn')}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
