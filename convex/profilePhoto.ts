import { v } from 'convex/values';
import { components } from './_generated/api';
import { internalMutation, mutation, type MutationCtx } from './_generated/server';
import { requireAuth } from './lib/auth';
import { isGooglePhoto } from './lib/googlePhoto';
import { requireWithinLimit } from './lib/limits';
import { requireLogoBlob } from './lib/logoBlob';

/*
 * The photo itself is the Better Auth user's `image`, which the app and the
 * dashboard read from the session. A `userPhotos` row means the person chose:
 * a photo of their own, or none. Without one, Google's may be used.
 */

export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const userId = await requireAuth(ctx);
    await requireWithinLimit(ctx, 'uploadLogo', userId);
    return await ctx.storage.generateUploadUrl();
  }
});

export const set = mutation({
  args: { storageId: v.id('_storage') },
  returns: v.null(),
  handler: async (ctx, { storageId }) => {
    const userId = await requireAuth(ctx);
    const row = await photoRow(ctx, userId);
    await requireLogoBlob(ctx, storageId, { userPhoto: row?._id, label: 'Photos' });
    if (row?.storageId && row.storageId !== storageId) await deleteBlob(ctx, row.storageId);
    if (row) await ctx.db.patch(row._id, { storageId });
    else await ctx.db.insert('userPhotos', { userId, storageId });
    await setImage(ctx, userId, await ctx.storage.getUrl(storageId));
    return null;
  }
});

export const remove = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const userId = await requireAuth(ctx);
    const row = await photoRow(ctx, userId);
    if (row?.storageId) await deleteBlob(ctx, row.storageId);
    if (row) await ctx.db.patch(row._id, { storageId: undefined });
    else await ctx.db.insert('userPhotos', { userId });
    await setImage(ctx, userId, null);
    return null;
  }
});

/** From auth.ts, whenever someone signs in with Google or links it. */
export const applyGooglePhoto = internalMutation({
  args: { userId: v.string(), url: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, url }) => {
    if (!isGooglePhoto(url) || (await photoRow(ctx, userId))) return null;
    const user = await authUser(ctx, userId);
    if (user && user.image !== url) await setImage(ctx, userId, url);
    return null;
  }
});

/** From auth.ts, when Google is unlinked. */
export const dropGooglePhoto = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const user = await authUser(ctx, userId);
    if (isGooglePhoto(user?.image)) await setImage(ctx, userId, null);
    return null;
  }
});

/** For account deletion. */
export async function forgetUserPhoto(ctx: MutationCtx, userId: string): Promise<void> {
  const row = await photoRow(ctx, userId);
  if (!row) return;
  if (row.storageId) await deleteBlob(ctx, row.storageId);
  await ctx.db.delete(row._id);
}

async function photoRow(ctx: MutationCtx, userId: string) {
  return await ctx.db
    .query('userPhotos')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique();
}

async function authUser(
  ctx: MutationCtx,
  userId: string
): Promise<{ image?: string | null } | null> {
  return await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: 'user',
    where: [{ field: '_id', value: userId }]
  });
}

async function setImage(ctx: MutationCtx, userId: string, image: string | null): Promise<void> {
  await ctx.runMutation(components.betterAuth.adapter.updateOne, {
    input: {
      model: 'user',
      where: [{ field: '_id', value: userId }],
      update: { image, updatedAt: Date.now() }
    }
  });
}

async function deleteBlob(
  ctx: MutationCtx,
  storageId: Parameters<MutationCtx['storage']['delete']>[0]
): Promise<void> {
  // Already gone is fine.
  await ctx.storage.delete(storageId).catch(() => undefined);
}
