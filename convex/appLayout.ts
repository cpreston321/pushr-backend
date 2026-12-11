import { ConvexError } from 'convex/values';
import type { Id } from './_generated/dataModel';
import { mutation, query, type QueryCtx } from './_generated/server';
import { MAX_GROUPS, MAX_GROUP_NAME, type AppLayout } from './lib/appLayout';
import { requireAuth } from './lib/auth';
import { listAccessibleSourceApps } from './lib/sharing';
import { appLayoutFields } from './schema';

const rowOf = (ctx: QueryCtx, userId: string) =>
  ctx.db
    .query('appLayouts')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique();

/** How the caller arranges their apps; null until they have. */
export const mine = query({
  args: {},
  handler: async (ctx): Promise<AppLayout | null> => {
    const row = await rowOf(ctx, await requireAuth(ctx));
    return row && { sort: row.sort, groups: row.groups, rest: row.rest };
  }
});

/**
 * Replaces the caller's layout. It's theirs alone: grouping an app someone
 * shared changes nothing for its owner or anyone else on it.
 */
export const save = mutation({
  args: appLayoutFields,
  handler: async (ctx, { sort, groups, rest }) => {
    const userId = await requireAuth(ctx);
    if (groups.length > MAX_GROUPS)
      throw new ConvexError(`You can have up to ${MAX_GROUPS} groups.`);
    if (new Set(groups.map((g) => g.id)).size !== groups.length)
      throw new ConvexError('Two groups share an id.');

    // Only apps they can open, each in one place, so the row can't outgrow their list.
    const free = new Set((await listAccessibleSourceApps(ctx, userId)).map(({ app }) => app._id));
    const claim = (ids: Id<'sourceApps'>[]) => ids.filter((id) => free.delete(id));
    const layout: AppLayout = {
      sort,
      groups: groups.map((g) => {
        const name = g.name.trim();
        if (!name) throw new ConvexError('Give the group a name.');
        if (name.length > MAX_GROUP_NAME) {
          throw new ConvexError(`Keep the group's name to ${MAX_GROUP_NAME} characters.`);
        }
        if (g.id.length > 40 || (g.icon?.length ?? 0) > 40) {
          throw new ConvexError("That group can't be saved.");
        }
        return {
          id: g.id,
          name,
          appIds: claim(g.appIds),
          ...(g.collapsed ? { collapsed: true } : {}),
          ...(g.icon ? { icon: g.icon } : {})
        };
      }),
      rest: claim(rest)
    };

    const existing = await rowOf(ctx, userId);
    if (existing) await ctx.db.replace(existing._id, { userId, ...layout });
    else await ctx.db.insert('appLayouts', { userId, ...layout });
    return null;
  }
});
