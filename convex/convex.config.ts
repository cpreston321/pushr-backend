import { defineApp } from 'convex/server';
import betterAuth from './betterAuth/convex.config';
import rateLimiter from '@convex-dev/rate-limiter/convex.config';
import workpool from '@convex-dev/workpool/convex.config';
import resend from '@convex-dev/resend/convex.config';

const app = defineApp();
app.use(betterAuth);
app.use(rateLimiter);
app.use(workpool, { name: 'pushPool' });
app.use(resend);

export default app;
