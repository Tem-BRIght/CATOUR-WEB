import { ErrorHandler, Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class AppErrorHandler implements ErrorHandler {
  handleError(error: any): void {
    const normalized = this.normalizeError(error);

    console.error('[AppErrorHandler] Uncaught Angular error:', normalized);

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

  private normalizeError(error: unknown): {
    message: string;
    code?: string;
    stack?: string;
    originalError: unknown;
  } {
    if (error && typeof error === 'object' && 'rejection' in error) {
      const rejection = (error as { rejection?: unknown }).rejection;
      return this.normalizeError(rejection ?? error);
    }

    if (error instanceof Error) {
      return {
        message: error.message || 'Unknown application error',
        stack: error.stack,
        originalError: error,
      };
    }

    if (typeof error === 'string') {
      return { message: error, originalError: error };
    }

    if (error && typeof error === 'object') {
      const candidate = error as { message?: unknown; code?: unknown; stack?: unknown };
      return {
        message: typeof candidate.message === 'string'
          ? candidate.message
          : 'Unknown application error',
        code: typeof candidate.code === 'string' ? candidate.code : undefined,
        stack: typeof candidate.stack === 'string' ? candidate.stack : undefined,
        originalError: error,
      };
    }

    return { message: 'Unknown application error', originalError: error };
  }
}
