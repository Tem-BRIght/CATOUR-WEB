import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  IonContent, IonItem, IonLabel, IonInput,
  IonCheckbox, IonButton
} from '@ionic/angular/standalone';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';

@Component({
  selector: 'app-login',
  templateUrl: './login.page.html',
  styleUrls: ['./login.page.scss'],
  standalone: true,
  imports: [
    IonContent, IonItem, IonLabel, IonInput,
    IonCheckbox, IonButton, CommonModule, FormsModule
  ]
})
export class LoginPage implements OnInit {
  // Login fields
  email       = '';
  password    = '';
  rememberMe  = false;
  isLoading   = false;
  loginError  = '';
  loginAttempts = 0;
  loginCountdown = 0;
  readonly maxLoginAttempts = 5;
  private loginLockedUntil = 0;
  private loginLockTimer: ReturnType<typeof setTimeout> | null = null;

  // Create account modal
  showCreateModal  = false;
  newFirstName     = '';
  newSurname       = '';
  newEmail         = '';
  newPassword      = '';
  confirmPassword  = '';
  isCreating       = false;
  createSuccess    = false;

  constructor(
    private router: Router,
    private authService: AuthService,
    private overlay: OverlayService
  ) {}

  ngOnInit() {}

  async login() {
    this.loginError = '';

    if (this.loginLockedUntil > Date.now()) {
      const seconds = Math.ceil((this.loginLockedUntil - Date.now()) / 1000);
      this.loginError = `Too many failed attempts. Please try again in ${seconds} seconds.`;
      return;
    }

    if (!this.email || !this.password) {
      this.loginError = 'Please fill in all fields.';
      return;
    }

    this.isLoading = true;
    try {
      const result = await this.authService.login(this.email, this.password);

      if (result.success) {
        this.loginAttempts = 0;
        if (this.rememberMe) {
          localStorage.setItem('userEmail', this.email);
        }
        this.router.navigate(['/dashboard']);
      } else {
        // Structured rejection from auth.service (e.g. pending / rejected status).
        this.recordFailedLoginAttempt();
        this.loginError = result.message;
      }
    } catch (err: any) {
      console.error('Login error:', err);
      this.recordFailedLoginAttempt();
      this.loginError = this.formatAuthError(err);
    } finally {
      this.isLoading = false;
    }
  }

  private recordFailedLoginAttempt(): void {
    this.loginAttempts += 1;
    if (this.loginAttempts < this.maxLoginAttempts) return;

    this.loginLockedUntil = Date.now() + 30_000;
    this.loginCountdown = 30;
    this.loginError = 'Too many failed attempts. Please try again in 30 seconds.';
    if (this.loginLockTimer) clearTimeout(this.loginLockTimer);
    const countdownTimer = setInterval(() => {
      this.loginCountdown = Math.max(Math.ceil((this.loginLockedUntil - Date.now()) / 1000), 0);
      if (this.loginCountdown === 0) clearInterval(countdownTimer);
    }, 1_000);
    this.loginLockTimer = setTimeout(() => {
      this.loginLockedUntil = 0;
      this.loginAttempts = 0;
      this.loginCountdown = 0;
      this.loginLockTimer = null;
      clearInterval(countdownTimer);
    }, 30_000);
  }

  async forgotPassword() {
    if (!this.email) {
      this.overlay.show('Please enter your email address to reset your password.');
      return;
    }
    try {
      await this.authService.sendPasswordReset(this.email);
      this.overlay.show('Password reset email sent. Check your inbox.');
    } catch (err: any) {
      console.error('Forgot password error:', err);
      this.overlay.show(this.formatAuthError(err), 'Error');
    }
  }

  // ── Create Admin Account ───────────────────────────────────────────────────

  openCreateModal() {
    this.showCreateModal = true;
    this.createSuccess   = false;
    this.newFirstName    = '';
    this.newSurname      = '';
    this.newEmail        = '';
    this.newPassword     = '';
    this.confirmPassword = '';
  }

  closeCreateModal() {
    this.showCreateModal = false;
    this.createSuccess   = false;
  }

  async createAccount() {
    if (
      !this.newFirstName || !this.newSurname ||
      !this.newEmail     || !this.newPassword || !this.confirmPassword
    ) {
      this.overlay.show('Please fill in all fields.');
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      this.overlay.show('Passwords do not match.');
      return;
    }

    if (this.newPassword.length < 6) {
      this.overlay.show('Password must be at least 6 characters.');
      return;
    }

    this.isCreating = true;
    try {
      await this.authService.createAdminUser(
        this.newEmail,
        this.newPassword,
        this.newFirstName,
        this.newSurname
      );

      this.createSuccess = true;
      setTimeout(() => {
        this.closeCreateModal();
      }, 2000);
    } catch (err: any) {
      console.error('Create account error:', err);
      this.overlay.show(this.formatAuthError(err), 'Error');
    } finally {
      this.isCreating = false;
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Maps any Firebase Auth or Firestore error into a user-friendly string.
   * Handles both Firebase Auth codes (auth/xxx) and Firestore codes (permission-denied).
   */
  private formatAuthError(err: unknown): string {
    const fallback = 'An unexpected error occurred. Please try again.';
    if (!err) return fallback;
    if (typeof err === 'string') return err;

    const e = err as { code?: string; message?: string };
    const code = e.code ?? '';

    // Firebase Auth errors use the full format: "auth/invalid-email"
    const fromCode = this.friendlyError(code);
    if (fromCode) return fromCode;

    // Firestore errors use short codes: "permission-denied", "not-found", etc.
    // Strip any prefix (e.g. "firestore/permission-denied" → "permission-denied")
    const shortCode = code.includes('/') ? code.split('/').pop()! : code;
    const fromShort = this.friendlyError(shortCode);
    if (fromShort) return fromShort;

    return e.message || fallback;
  }

  private friendlyError(code: string): string {
    const map: Record<string, string> = {
      // ── Firebase Auth ──────────────────────────────────────────────────────
      'auth/invalid-email':          'Please enter a valid email address.',
      'auth/user-not-found':         'No account found with this email.',
      'auth/wrong-password':         'Incorrect password. Please try again.',
      'auth/invalid-credential':     'Incorrect email or password.',
      'auth/too-many-requests':      'Too many attempts. Please try again later.',
      'auth/network-request-failed': 'Network error. Please check your connection.',
      'auth/email-already-in-use':   'An account with this email already exists.',
      'auth/weak-password':          'Password is too weak. Use at least 6 characters.',
      'auth/user-disabled':          'This account has been disabled. Contact an administrator.',
      // ── Firestore ──────────────────────────────────────────────────────────
      'permission-denied':           'Access denied. You do not have permission to perform this action.',
      'not-found':                   'Account record not found. Contact an administrator.',
      'unavailable':                 'Service temporarily unavailable. Please try again.',
      'deadline-exceeded':           'Request timed out. Please check your connection and try again.',
    };
    return map[code] ?? '';
  }
}