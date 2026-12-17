import type { Id } from '../_generated/dataModel';

/*
 * How one person arranges their apps: named groups and a sort, shared by the
 * server, the app and the dashboard. It names apps by id and never holds them,
 * so an id that's gone is skipped and an app it doesn't name is ungrouped.
 */

type AppId = Id<'sourceApps'>;

export const APP_SORTS = ['newest', 'recent', 'name', 'manual'] as const;
export type AppSort = (typeof APP_SORTS)[number];

export const SORT_LABELS: Record<AppSort, string> = {
  newest: 'Newest',
  recent: 'Recent activity',
  name: 'Name',
  manual: 'My order'
};

export type AppGroup = {
  id: string;
  name: string;
  appIds: AppId[];
  collapsed?: boolean;
  /** One of @pushr/icons/groups. Without one, the name decides. */
  icon?: string;
};
/** `appIds` and `rest` are in the person's own order, which only the `manual` sort shows. */
export type AppLayout = { sort: AppSort; groups: AppGroup[]; rest: AppId[] };

export const NO_LAYOUT: AppLayout = { sort: 'newest', groups: [], rest: [] };
export const MAX_GROUPS = 30;
export const MAX_GROUP_NAME = 40;

type App = { _id: AppId; name: string; createdAt: number; lastUsedAt?: number; role: string };

export type AppSection<A> = {
  id: string;
  /** Null when there's nothing to tell it apart from. */
  title: string | null;
  group: AppGroup | null;
  apps: A[];
};

/**
 * The apps in the sections and order they're listed in, empty groups included.
 * `usedAt` can hold "Recent activity" still while the list is on screen.
 */
export function sectionsOf<A extends App>(
  apps: readonly A[],
  layout: AppLayout,
  usedAt: (app: A) => number | undefined = (a) => a.lastUsedAt
): AppSection<A>[] {
  const arrange = (list: A[], order: AppId[]): A[] => {
    const newest = (a: A, b: A) => b.createdAt - a.createdAt;
    const place = new Map(order.map((id, i) => [id, i]));
    const by: Record<AppSort, (a: A, b: A) => number> = {
      newest,
      recent: (a, b) => (usedAt(b) ?? 0) - (usedAt(a) ?? 0) || newest(a, b),
      name: (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
      // An app that hasn't been placed yet goes first, where a new one is noticed.
      manual: (a, b) => (place.get(a._id) ?? -1) - (place.get(b._id) ?? -1) || newest(a, b)
    };
    return [...list].sort(by[layout.sort]);
  };

  const grouped = new Set<AppId>();
  const sections: AppSection<A>[] = layout.groups.map((group) => {
    const ids = new Set(group.appIds.filter((id) => !grouped.has(id)));
    for (const id of ids) grouped.add(id);
    return {
      id: group.id,
      title: group.name,
      group,
      apps: arrange(
        apps.filter((a) => ids.has(a._id)),
        group.appIds
      )
    };
  });
  const rest = arrange(
    apps.filter((a) => !grouped.has(a._id)),
    layout.rest
  );
  const section = (id: string, title: string | null, list: A[]) => {
    if (list.length > 0) sections.push({ id, title, group: null, apps: list });
  };
  if (layout.groups.length > 0 || layout.sort === 'manual') {
    section('rest', sections.some((s) => s.apps.length > 0) ? 'Other senders' : null, rest);
  } else {
    const shared = rest.filter((a) => a.role !== 'owner');
    section(
      'mine',
      shared.length > 0 ? 'Your senders' : null,
      rest.filter((a) => a.role === 'owner')
    );
    section('shared', 'Shared with you', shared);
  }
  return sections;
}

/**
 * The Organize list: each heading (a group's id, REST for what's in none, or
 * null when nothing is grouped) and the apps under it, in the order shown.
 * A folded group is its heading alone; an app dropped on it goes at its end.
 */
export type AppList = { heading: string | null; apps: string[]; folded?: boolean };

export const REST = 'rest';

export function listsOf(apps: readonly App[], layout: AppLayout): AppList[] {
  const sections = sectionsOf(apps, layout);
  const ids = (list: readonly App[]) => list.map((a) => a._id);
  const rest = ids(sections.filter((s) => !s.group).flatMap((s) => s.apps));
  if (layout.groups.length === 0) return [{ heading: null, apps: rest }];
  return [
    ...sections.filter((s) => s.group).map((s) => ({ heading: s.id, apps: ids(s.apps) })),
    { heading: REST, apps: rest }
  ];
}

function holding(layout: AppLayout, lists: readonly AppList[]): AppLayout {
  const under = (heading: string | null) =>
    lists.find((l) => l.heading === heading)?.apps as AppId[] | undefined;
  return {
    ...layout,
    groups: layout.groups.map((g) => ({ ...g, appIds: under(g.id) ?? g.appIds })),
    rest: under(REST) ?? under(null) ?? []
  };
}

/** The list with these groups folded: their apps out of the way, each group one row to drop onto. */
export function foldLists(lists: readonly AppList[], folded: ReadonlySet<string>): AppList[] {
  return lists.map((l) =>
    l.heading !== null && l.heading !== REST && folded.has(l.heading) ? { heading: l.heading, apps: [], folded: true } : l
  );
}

/** A folded list after a drag, in full again: what was dropped on a folded group goes at its end. */
export function unfoldLists(full: readonly AppList[], shown: readonly AppList[]): AppList[] {
  return shown.map(({ heading, apps, folded }, i) => ({
    heading,
    apps: folded ? [...(full[i]?.apps ?? []).filter((a) => !apps.includes(a)), ...apps] : apps
  }));
}

/** The layout after an app was dragged. Its sort stays only if it shows the app where it was dropped. */
export function applyLists(
  apps: readonly App[],
  layout: AppLayout,
  lists: readonly AppList[]
): AppLayout {
  const same = (l: AppLayout) => JSON.stringify(listsOf(apps, l)) === JSON.stringify(lists);
  if (same(layout)) return layout;
  const next = holding(layout, lists);
  return same(next) ? next : { ...next, sort: 'manual' };
}

/** Their own order, starting from the one on screen. */
export function keepOrder(apps: readonly App[], layout: AppLayout): AppLayout {
  return { ...holding(layout, listsOf(apps, layout)), sort: 'manual' };
}

/*
 * Dragging in the Organize list, counted in rows of one height. The worklets
 * run on the app's UI thread for every movement of the finger.
 */

export type ListSpot = { list: number; at: number };

export type ListRows = {
  /** Each heading's and app's row. */
  rows: Record<string, number>;
  /** By heading, '' for null: the first row under it and how many apps it has. An empty group keeps one row. */
  cards: Record<string, { row: number; count: number }>;
  total: number;
};

export function rowsOf(lists: readonly AppList[]): ListRows {
  'worklet';
  const rows: Record<string, number> = {};
  const cards: ListRows['cards'] = {};
  let total = 0;
  for (const { heading, apps, folded } of lists) {
    // An app held over a folded group lands on its heading.
    if (folded && heading !== null) {
      rows[heading] = total;
      cards[heading] = { row: total, count: 0 };
      for (const id of apps) rows[id] = total;
      total++;
      continue;
    }
    if (heading !== null) rows[heading] = total++;
    cards[heading ?? ''] = { row: total, count: apps.length };
    for (const id of apps) rows[id] = total++;
    if (heading !== null && apps.length === 0) total++;
  }
  return { rows, cards, total };
}

export function moveApp(lists: readonly AppList[], id: string, to: ListSpot): AppList[] {
  'worklet';
  return lists.map((list, i) => {
    const next = list.apps.filter((a) => a !== id);
    if (i === to.list) next.splice(to.at, 0, id);
    return { ...list, apps: next };
  });
}

/** Where an app held over a row (a fraction, between two) would land. */
export function spotAt(lists: readonly AppList[], id: string, row: number): ListSpot {
  'worklet';
  let best: ListSpot = { list: 0, at: 0 };
  let nearest = Infinity;
  let first = 0;
  for (let list = 0; list < lists.length; list++) {
    const { heading, apps, folded } = lists[list];
    if (folded) {
      const away = Math.abs(first - row);
      if (away < nearest) {
        nearest = away;
        best = { list, at: 0 };
      }
      first++;
      continue;
    }
    const others = apps.filter((a) => a !== id).length;
    if (heading !== null) first++;
    for (let at = 0; at <= others; at++) {
      const away = Math.abs(first + at - row);
      if (away < nearest) {
        nearest = away;
        best = { list, at };
      }
    }
    first += heading !== null && others === 0 ? 1 : others;
  }
  return best;
}

/** One place up or down, into the next group past the end of one. Null at either end of the list. */
export function stepApp(lists: readonly AppList[], id: string, by: 1 | -1): AppList[] | null {
  const list = lists.findIndex((l) => l.apps.includes(id));
  if (list < 0) return null;
  const at = lists[list].apps.indexOf(id) + by;
  if (at >= 0 && at < lists[list].apps.length) return moveApp(lists, id, { list, at });
  const next = lists[list + by];
  return next ? moveApp(lists, id, { list: list + by, at: by === 1 ? 0 : next.apps.length }) : null;
}

export function groupOf(layout: AppLayout, id: AppId): AppGroup | null {
  return layout.groups.find((g) => g.appIds.includes(id)) ?? null;
}

/** Puts an app at the end of a group, or, with null, first among the ungrouped. */
export function placeApp(layout: AppLayout, id: AppId, groupId: string | null): AppLayout {
  const without = (ids: AppId[]) => ids.filter((i) => i !== id);
  return {
    ...layout,
    groups: layout.groups.map((g) => ({
      ...g,
      appIds: g.id === groupId ? [...without(g.appIds), id] : without(g.appIds)
    })),
    rest: groupId === null ? [id, ...without(layout.rest)] : without(layout.rest)
  };
}

/** A new group, first in the list, with the app that started it. */
export function addGroup(layout: AppLayout, name: string, withApp?: AppId): AppLayout {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const next = { ...layout, groups: [{ id, name, appIds: [] }, ...layout.groups] };
  return withApp ? placeApp(next, withApp, id) : next;
}

export function editGroup(
  layout: AppLayout,
  id: string,
  change: Partial<Pick<AppGroup, 'name' | 'collapsed' | 'icon'>>
): AppLayout {
  return { ...layout, groups: layout.groups.map((g) => (g.id === id ? { ...g, ...change } : g)) };
}

export function shiftGroup(layout: AppLayout, id: string, by: 1 | -1): AppLayout {
  const from = layout.groups.findIndex((g) => g.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= layout.groups.length) return layout;
  const groups = [...layout.groups];
  groups.splice(to, 0, ...groups.splice(from, 1));
  return { ...layout, groups };
}

/** Its apps stay, first among the ungrouped. */
export function removeGroup(layout: AppLayout, id: string): AppLayout {
  const gone = layout.groups.find((g) => g.id === id);
  if (!gone) return layout;
  return {
    ...layout,
    groups: layout.groups.filter((g) => g.id !== id),
    rest: [...gone.appIds, ...layout.rest]
  };
}
