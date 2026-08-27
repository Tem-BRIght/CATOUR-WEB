import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const rootRedirectGuard = async () => {
  const authService = inject(AuthService);
  const router = inject(Router);

  try {
    const isAuthenticated = await authService.isAuthenticated();
    return router.parseUrl(isAuthenticated ? '/dashboard' : '/login');
  } catch (error) {
    console.error('[RootRedirectGuard] Auth state check failed:', error);
    return router.parseUrl('/login');
  }
};
