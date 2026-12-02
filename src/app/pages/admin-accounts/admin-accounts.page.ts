import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { PageAccessibilityDirective } from '../../shared/directives/page-accessibility.directive';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  onSnapshot,
  updateDoc,
  doc,
  setDoc,
  Firestore,
  Unsubscribe,
} from 'firebase/firestore';
import { getAuth, createUserWithEmailAndPassword } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { environment } from '../../../environments/environment';

// ─────────────────────────────────────────────────────────────────────────────
// Secondary Firebase app — creates Auth accounts without disturbing the
// currently-logged-in admin session.
// ─────────────────────────────────────────────────────────────────────────────
const SECONDARY_APP_NAME = 'secondary-for-admin-creation';

function getSecondaryAuth() {
  let secondaryApp;
  try {
    secondaryApp = getApp(SECONDARY_APP_NAME);
  } catch {
    secondaryApp = initializeApp(environment.firebase, SECONDARY_APP_NAME);
  }
  return getAuth(secondaryApp);
}

// ─────────────────────────────────────────────────────────────────────────────
// Interfaces
// ─────────────────────────────────────────────────────────────────────────────

interface AdminAccount {
  id:          string;
  firstName:   string;
  surname:     string;
  displayName: string;
  email:       string;
  role:        string;
  status:      'active' | 'inactive' | 'pending' | 'rejected';
  createdAt:   string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

@Component({
  selector:    'app-admin-accounts',
  templateUrl: './admin-accounts.page.html',
  styleUrls:   ['./admin-accounts.page.scss'],
  standalone:  true,
  imports:     [CommonModule, FormsModule, AdminLayoutComponent, PageAccessibilityDirective],
})
export class AdminAccountsPage implements OnInit, OnDestroy {

  admins:        AdminAccount[] = [];   // active + inactive
  pendingAdmins: AdminAccount[] = [];   // awaiting approval

  isFetching    = false;
  isLoading     = false;
  errorMessage  = '';

  /** True only when the logged-in admin is a super-admin.
   *  Drives *ngIf guards in the template. */
  isSuperAdmin  = false;

  // ── Add / Edit modal ───────────────────────────────────────────────────────
  showAdminModal = false;
  isEditing      = false;
  showPassword   = false;
  selectedAdmin: AdminAccount | null = null;

  adminForm = {
    firstName:    '',
    surname:      '',
    email:        '',
    role:         'admin',
    status:       'active' as 'active' | 'inactive',
    tempPassword: '',
  };

  // ── Delete confirm modal ───────────────────────────────────────────────────
  showDeleteModal = false;
  adminToDelete:  AdminAccount | null = null;

  // ── Reject confirm modal ───────────────────────────────────────────────────
  showRejectModal  = false;
  adminToReject:   AdminAccount | null = null;

  private db: Firestore;
  private readonly ADMINS_COLL = 'admins';
  private adminsUnsubscribe: Unsubscribe | null = null;

  // authService is intentionally public so the template can call
  // authService.isSuperAdmin() directly if needed.
  constructor(public authService: AuthService) {
    const app = getApps().find(a => a.name === '[DEFAULT]')
      ?? initializeApp(environment.firebase);
    this.db = getFirestore(app);
  }

  async ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    await this.loadAdmins();
  }

  ngOnDestroy(): void {
    this.adminsUnsubscribe?.();
    this.adminsUnsubscribe = null;
  }

  // ── Data loading ───────────────────────────────────────────────────────────

  async loadAdmins() {
    this.isFetching = true;
    try {
      this.adminsUnsubscribe?.();
      this.adminsUnsubscribe = onSnapshot(collection(this.db, this.ADMINS_COLL), (snapshot) => {
        const all: AdminAccount[] = snapshot.docs.map(d => {
        const data = d.data();
        return {
          id:          d.id,
          firstName:   data['firstName']   || '',
          surname:     data['surname']     || '',
          displayName: data['displayName'] || `${data['firstName'] || ''} ${data['surname'] || ''}`.trim(),
          email:       data['email']       || '',
          role:        data['role']        || 'admin',
          status:      data['status']      || 'active',
          createdAt:   this.parseDate(data['createdAt']),
        } as AdminAccount;
        });

        // Split into pending vs active/inactive
        this.pendingAdmins = all.filter(a => a.status === 'pending');
        this.admins        = all.filter(a => a.status !== 'pending');
        this.isFetching = false;
      }, (err) => {
        console.error('Error listening for admin updates:', err);
        this.errorMessage = 'Failed to load admin accounts.';
        this.isFetching = false;
      });

    } catch (err) {
      console.error('Error loading admins:', err);
      this.errorMessage = 'Failed to load admin accounts.';
      this.isFetching = false;
    }
  }

  // ── Approve pending admin ──────────────────────────────────────────────────

  async approveAdmin(admin: AdminAccount) {
    if (!this.isSuperAdmin) return;
    this.isLoading = true;
    try {
      await updateDoc(doc(this.db, this.ADMINS_COLL, admin.id), {
        status: 'active',
      });

      // Move from pending list to active list
      this.pendingAdmins = this.pendingAdmins.filter(a => a.id !== admin.id);
      this.admins.unshift({ ...admin, status: 'active' });

    } catch (err) {
      console.error('Error approving admin:', err);
      this.errorMessage = 'Failed to approve account. Please try again.';
    } finally {
      this.isLoading = false;
    }
  }

  // ── Reject pending admin ───────────────────────────────────────────────────

  openRejectModal(admin: AdminAccount) {
    if (!this.isSuperAdmin) return;
    this.adminToReject  = admin;
    this.showRejectModal = true;
  }

  closeRejectModal() {
    this.adminToReject  = null;
    this.showRejectModal = false;
  }

  async confirmReject() {
    if (!this.adminToReject || !this.isSuperAdmin) return;
    this.isLoading = true;
    try {
      await updateDoc(doc(this.db, this.ADMINS_COLL, this.adminToReject.id), {
        status: 'rejected',
      });
      this.pendingAdmins = this.pendingAdmins.filter(a => a.id !== this.adminToReject!.id);
      this.closeRejectModal();
    } catch (err) {
      console.error('Error rejecting admin:', err);
      this.errorMessage = 'Failed to reject account. Please try again.';
      this.closeRejectModal();
    } finally {
      this.isLoading = false;
    }
  }

  // ── Add modal ──────────────────────────────────────────────────────────────

  /**
   * Opens the modal for creating a brand-new admin account.
   * (Required by the unit-test spec and the Add Admin button in the template.)
   */
  openAddModal() {
    if (!this.isSuperAdmin) return;
    this.isEditing     = false;
    this.selectedAdmin = null;
    this.showPassword  = false;
    this.errorMessage  = '';
    this.adminForm = {
      firstName:    '',
      surname:      '',
      email:        '',
      role:         'admin',
      status:       'active',
      tempPassword: '',
    };
    this.showAdminModal = true;
  }

  // ── Edit modal ─────────────────────────────────────────────────────────────

  openEditModal(admin: AdminAccount) {
    if (!this.isSuperAdmin) return;
    this.isEditing     = true;
    this.selectedAdmin = admin;
    this.showPassword  = false;
    this.errorMessage  = '';
    this.adminForm = {
      firstName:    admin.firstName,
      surname:      admin.surname,
      email:        admin.email,
      role:         admin.role,
      status:       admin.status === 'active' ? 'active' : 'inactive',
      tempPassword: '',
    };
    this.showAdminModal = true;
  }

  closeAdminModal() {
    this.showAdminModal = false;
    this.errorMessage   = '';
  }

  // ── Auto-generate temp password ────────────────────────────────────────────

  refreshTempPassword() {
    if (!this.isEditing) {
      const namePart = (this.adminForm.surname || 'Admin').replace(/\s+/g, '');
      const rand     = Math.floor(1000 + Math.random() * 9000);
      const raw      = `${namePart}${rand}`;
      this.adminForm.tempPassword = raw.length >= 6 ? raw : raw.padEnd(6, '0');
    }
  }

  // ── Save (Add / Edit) ──────────────────────────────────────────────────────

  async saveAdmin() {
    if (!this.isSuperAdmin) {
      this.errorMessage = 'Only Super Admins can manage admin accounts.';
      return;
    }

    this.errorMessage = '';

    if (!this.adminForm.firstName.trim()) { this.errorMessage = 'First name is required.';   return; }
    if (!this.adminForm.surname.trim())   { this.errorMessage = 'Surname is required.';       return; }
    if (!this.adminForm.email.trim())     { this.errorMessage = 'Email address is required.'; return; }

    if (!this.isEditing && !this.adminForm.tempPassword) {
      this.errorMessage = 'Generate a password before saving.';
      return;
    }

    this.isLoading = true;
    try {
      const displayName = `${this.adminForm.firstName.trim()} ${this.adminForm.surname.trim()}`;

      if (!this.isEditing) {
        // Normalize email to lowercase for consistent lookups
        const normalizedEmail = this.adminForm.email.trim().toLowerCase();

        const secondaryAuth = getSecondaryAuth();
        const credential    = await createUserWithEmailAndPassword(
          secondaryAuth,
          normalizedEmail,
          this.adminForm.tempPassword,
        );

        await setDoc(doc(this.db, this.ADMINS_COLL, credential.user.uid), {
          uid:         credential.user.uid,
          firstName:   this.adminForm.firstName.trim(),
          surname:     this.adminForm.surname.trim(),
          displayName,
          email:       normalizedEmail,
          role:        this.adminForm.role,
          status:      this.adminForm.status,
          createdAt:   new Date().toISOString(),
        });

        await setDoc(doc(this.db, 'users', credential.user.uid), {
          name: {
            firstname: this.adminForm.firstName.trim(),
            surname:   this.adminForm.surname.trim(),
            suffix:    '',
          },
          email:       normalizedEmail,
          role:        this.adminForm.role,
          status:      this.adminForm.status,
          createdAt:   new Date().toISOString(),
        }, { merge: true }).catch(() => {});

        await secondaryAuth.signOut();

        this.admins.unshift({
          id:          credential.user.uid,
          firstName:   this.adminForm.firstName.trim(),
          surname:     this.adminForm.surname.trim(),
          displayName,
          email:       this.adminForm.email.trim(),
          role:        this.adminForm.role,
          status:      this.adminForm.status,
          createdAt:   this.formatDate(new Date()),
        });

      } else {
        if (!this.selectedAdmin) return;

        await updateDoc(doc(this.db, this.ADMINS_COLL, this.selectedAdmin.id), {
          firstName:   this.adminForm.firstName.trim(),
          surname:     this.adminForm.surname.trim(),
          displayName,
          role:        this.adminForm.role,
          status:      this.adminForm.status,
        });

        await setDoc(doc(this.db, 'users', this.selectedAdmin.id), {
          name: {
            firstname: this.adminForm.firstName.trim(),
            surname:   this.adminForm.surname.trim(),
          },
          role:        this.adminForm.role,
          status:      this.adminForm.status,
          updatedAt:   new Date().toISOString(),
        }, { merge: true }).catch(() => {});

        const idx = this.admins.findIndex(a => a.id === this.selectedAdmin!.id);
        if (idx !== -1) {
          this.admins[idx] = {
            ...this.admins[idx],
            firstName:   this.adminForm.firstName.trim(),
            surname:     this.adminForm.surname.trim(),
            displayName,
            role:        this.adminForm.role,
            status:      this.adminForm.status,
          };
        }
      }

      this.closeAdminModal();

    } catch (err: any) {
      console.error('Error saving admin:', err);
      this.errorMessage = this.friendlyError(err.code) || 'Failed to save. Please try again.';
    } finally {
      this.isLoading = false;
    }
  }

  // ── Delete ─────────────────────────────────────────────────────────────────

  openDeleteModal(admin: AdminAccount) {
    if (!this.isSuperAdmin) return;
    this.adminToDelete   = admin;
    this.showDeleteModal = true;
  }

  closeDeleteModal() {
    this.adminToDelete   = null;
    this.showDeleteModal = false;
  }

  async confirmDelete() {
    if (!this.adminToDelete || !this.isSuperAdmin) return;
    this.isLoading = true;
    try {
      const functions = getFunctions(getApp(), 'us-central1');
      const deleteUserAccount = httpsCallable(functions, 'deleteUserAccount');
      await deleteUserAccount({ targetUid: this.adminToDelete.id });
      this.admins = this.admins.filter(a => a.id !== this.adminToDelete!.id);
      this.closeDeleteModal();
    } catch (err) {
      console.error('Error deleting admin:', err);
      this.errorMessage = 'Failed to delete admin account.';
      this.closeDeleteModal();
    } finally {
      this.isLoading = false;
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private formatDate(date: Date): string {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  private parseDate(value: any): string {
    if (!value) return '';
    if (typeof value?.toDate === 'function') return this.formatDate(value.toDate());
    if (typeof value === 'string' && value.includes('T')) {
      const d = new Date(value);
      return isNaN(d.getTime()) ? value : this.formatDate(d);
    }
    return typeof value === 'string' ? value : '';
  }

  private friendlyError(code: string): string {
    const map: Record<string, string> = {
      'auth/email-already-in-use':   'An account with this email already exists.',
      'auth/invalid-email':          'Please enter a valid email address.',
      'auth/weak-password':          'Password must be at least 6 characters.',
      'auth/network-request-failed': 'Network error. Check your connection.',
    };
    return map[code] ?? '';
  }

  // ── Navigation ─────────────────────────────────────────────────────────────

  logout() { this.authService.logout(); }
}