import { Router } from 'itty-router';
import type { Env } from './env.js';
import { handleListOpportunities } from './routes/public/opportunities-list.js';

const router = Router();
router.get('/api/opportunities', handleListOpportunities);

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return router.handle(request, env);
  },
};
