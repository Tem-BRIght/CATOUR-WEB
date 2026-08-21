import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  IonContent, IonItem, IonLabel, IonInput,
  IonCheckbox, IonButton
} from '@ionic/angular/standalone';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';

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
    private authService: AuthService
  ) {}

  ngOnInit() {}

  async login() {
    this.loginError = '';

    if (!this.email || !this.password) {
      this.loginError = 'Please fill in all fields.';
      return;
    }

    this.isLoading = true;
    try {
      const result = await this.authService.login(this.email, this.password);

      if (result.success) {
        if (this.rememberMe) {
          localStorage.setItem('userEmail', this.email);
        }
        this.router.navigate(['/dashboard']);
      } else {
        // Structured rejection from auth.service (e.g. pending / rejected status).
        this.loginError = result.message;
      }
    } catch (err: any) {
      console.error('Login error:', err);
      this.loginError = this.formatAuthError(err);
    } finally {
      this.isLoading = false;
    }
  }

  async forgotPassword() {
    if (!this.email) {
      alert('Please enter your email address to reset your password.');
      return;
    }
    try {
      await this.authService.sendPasswordReset(this.email);
      alert('Password reset email sent. Check your inbox.');
    } catch (err: any) {
      console.error('Forgot password error:', err);
      alert(this.formatAuthError(err));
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
      alert('Please fill in all fields.');
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      alert('Passwords do not match.');
      return;
    }

    if (this.newPassword.length < 6) {
      alert('Password must be at least 6 characters.');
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
      alert(this.formatAuthError(err));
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