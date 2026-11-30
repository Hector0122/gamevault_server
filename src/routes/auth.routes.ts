import { Router, type Router as RouterType } from 'express';
import * as controller from '../controllers/auth.controller.js';
import { authLimiter } from '../middleware/rateLimit.js';

const router: RouterType = Router();

router.post('/auth/register', authLimiter, controller.register);
router.post('/auth/login', authLimiter, controller.login);
// Sin authLimiter: refresh necesita un JWT firmado válido (no se puede adivinar)
// y compartir el límite de login sacaba a usuarios legítimos.
router.post('/auth/refresh', controller.refresh);
router.post('/auth/logout', controller.logout);

export default router;
