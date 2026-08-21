import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

export interface ErrorNotification {
  id: string;
  message: string;
  type: 'error' | 'warning' | 'info';
  timestamp: number;
  autoClose?: boolean;
  duration?: number; // milliseconds
}

export interface ApiError {
  code?: string;
  message: string;
  status?: number;
  userMessage?: string;
  isNetworkError?: boolean;
  originalError?: any;
}

@Injectable({
  providedIn: 'root'
})
export class ErrorHandlerService {
  private errorNotificationsSubject = new BehaviorSubject<ErrorNotification[]>([]);
  public errorNotifications$: Observable<ErrorNotification[]> = 
    this.errorNotificationsSubject.asObservable();

  private retryQueue: Array<{
    id: string;
    fn: () => Promise<any>;
    attempts: number;
    maxAttempts: number;
  }> = [];

  constructor() {}

  /**
   * Handle network errors with user-friendly messages
   */
  handleNetworkError(error: any): ApiError {
    console.error('Network error:', error);

    let userMessage = 'Unable to connect to the server. Please check your internet connection.';
    let code = 'NETWORK_ERROR';

    if (error.code === 'PERMISSION_DENIED') {
      userMessage = 'You do not have permission to perform this action.';
      code = 'PERMISSION_ERROR';
    } else if (error.code === 'NOT_FOUND') {
      userMessage = 'The requested resource was not found.';
      code = 'NOT_FOUND';
    } else if (error.code === 'UNAVAILABLE') {
      userMessage = 'The service is temporarily unavailable. Please try again later.';
      code = 'SERVICE_UNAVAILABLE';
    } else if (error.message?.includes('ERR_SOCKET_NOT_CONNECTED')) {
      userMessage = 'Unable to connect to the backend. Operating in offline mode.';
      code = 'SOCKET_ERROR';
    } else if (error.message?.includes('timeout')) {
      userMessage = 'The request timed out. Please try again.';
      code = 'TIMEOUT';
    }

    return {
      code,
      message: error.message || userMessage,
      userMessage,
      isNetworkError: true,
      originalError: error
    };
  }

  /**
   * Handle Firestore/API errors
   */
  handleApiError(error: any): ApiError {
    console.error('API error:', error);

    let userMessage = 'An error occurred. Please try again.';
    let code = 'API_ERROR';
    let status = 500;

    if (error.code) {
      code = error.code;
      
      switch (error.code) {
        case 'auth/network-request-failed':
          userMessage = 'Network request failed. Please check your connection.';
          break;
        case 'auth/user-disabled':
          userMessage = 'Your account has been disabled.';
          break;
        case 'auth/invalid-email':
          userMessage = 'Invalid email address.';
          break;
        case 'firestore/unavailable':
        case 'UNAVAILABLE':
          userMessage = 'Database service is unavailable. Showing cached data if available.';
          break;
      }
    }

    return {
      code,
      message: error.message || userMessage,
      userMessage,
      status,
      originalError: error
    };
  }

  /**
   * Show error notification to user
   */
  showError(message: string, type: 'error' | 'warning' | 'info' = 'error', duration?: number): string {
    const id = `error_${Date.now()}`;
    const notification: ErrorNotification = {
      id,
      message,
      type,
      timestamp: Date.now(),
      autoClose: !!duration,
      duration: duration || 5000
    };

    const current = this.errorNotificationsSubject.value;
    this.errorNotificationsSubject.next([...current, notification]);

    if (duration) {
      setTimeout(() => this.clearError(id), duration);
    }

    return id;
  }

  /**
   * Clear specific error notification
   */
  clearError(id: string): void {
    const current = this.errorNotificationsSubject.value;
    this.errorNotificationsSubject.next(current.filter(e => e.id !== id));
  }

  /**
   * Clear all error notifications
   */
  clearAllErrors(): void {
    this.errorNotificationsSubject.next([]);
  }

  /**
   * Retry a failed operation with exponential backoff
   */
  async retryWithBackoff<T>(
    fn: () => Promise<T>,
    maxAttempts: number = 3,
    initialDelay: number = 1000
  ): Promise<T> {
    let lastError: any;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        
        if (attempt < maxAttempts) {
          const delay = initialDelay * Math.pow(2, attempt - 1);
          console.log(`Retry attempt ${attempt}/${maxAttempts} after ${delay}ms:`, error);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    throw lastError;
  }

  /**
   * Add an operation to the retry queue for later execution
   */
  queueForRetry(
    fn: () => Promise<any>,
    maxAttempts: number = 3
  ): string {
    const id = `retry_${Date.now()}`;
    this.retryQueue.push({
      id,
      fn,
      attempts: 0,
      maxAttempts
    });
    return id;
  }

  /**
   * Process retry queue (call when connection is restored)
   */
  async processRetryQueue(): Promise<void> {
    console.log(`Processing retry queue: ${this.retryQueue.length} items`);
    
    const completed: string[] = [];

    for (const item of this.retryQueue) {
      try {
        await this.retryWithBackoff(item.fn, item.maxAttempts);
        completed.push(item.id);
        this.showError(`Operation completed: ${item.id}`, 'info', 3000);
      } catch (error) {
        console.error(`Failed to process retry item ${item.id}:`, error);
        this.showError(
          `Operation failed after ${item.maxAttempts} attempts. Please retry manually.`,
          'error',
          5000
        );
      }
    }

    // Remove completed items from queue
    this.retryQueue = this.retryQueue.filter(item => !completed.includes(item.id));
  }

  /**
   * Get current retry queue
   */
  getRetryQueue(): Array<{ id: string; attempts: number; maxAttempts: number }> {
    return this.retryQueue.map(item => ({
      id: item.id,
      attempts: item.attempts,
      maxAttempts: item.maxAttempts
    }));
  }

  /**
   * Clear retry queue
   */
  clearRetryQueue(): void {
    this.retryQueue = [];
  }
}
