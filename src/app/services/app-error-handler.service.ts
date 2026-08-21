import { ErrorHandler, Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class AppErrorHandler implements ErrorHandler {
  handleError(error: any): void {
    const message = error?.message ?? 'Unknown application error';
    const stack = error?.stack ?? '';

    console.error('[AppErrorHandler] Uncaught Angular error:', {
      message,
      stack,
      error,
    });

    if (typeof window !== 'undefined') {
      const existing = document.getElementById('app-global-error');
      if (!existing) {
        const container = document.createElement('div');
        container.id = 'app-global-error';
        container.style.position = 'fixed';
        container.style.bottom = '16px';
        container.style.right = '16px';
        container.style.maxWidth = '360px';
        container.style.padding = '12px 16px';
        container.style.borderRadius = '10px';
        container.style.background = '#b3261e';
        container.style.color = '#fff';
        container.style.fontFamily = 'sans-serif';
        container.style.boxShadow = '0 8px 24px rgba(0,0,0,0.2)';
        container.style.zIndex = '999999';
        container.innerText = 'Something went wrong. Please refresh the page and try again.';
        document.body.appendChild(container);
      }
    }
  }
}
