import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { AdminModalComponent } from '../../shared/components/admin-modal/admin-modal.component';
import { FilterBarComponent } from '../../shared/components/filter-bar/filter-bar.component';
import { StatItem, StatsGridComponent } from '../../shared/components/stats-grid/stats-grid.component';
import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore, collection, onSnapshot,
  addDoc, doc, updateDoc, deleteDoc,
  Firestore, Timestamp, Unsubscribe
} from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { environment } from '../../../environments/environment';
import { OfflineCacheService } from '../../services/offline-cache.service';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);


// ── Interfaces ────────────────────────────────────────────────────────────────

/**
 * Only regular end-user accounts belong in this page.
 * Tour guides and admins are managed by their own pages and should never be
 * listed here, even if they share the same `users` collection.
 */
const EXCLUDED_ROLES = new Set(['tourguide', 'admin', 'super-admin', 'Super-Admin']);

export interface UserAccount {
  id: string;
  firstname: string;
  surname: string;
  suffix?: string;
  nickname?: string;
  email: string;
  address?: string;
  birthmonth?: string;
  brgy?: string;
  city?: string;
  region?: string;
  gender?: string;
  dateOfBirth?: string;
  nationality?: string;
  img?: string | null;
  isEmailVerified?: boolean;
  religion?: string;
  isFullyRegistered: boolean;
  isGoogleUser: boolean;
  createdAt: string;
  deletionStatus?: 'active' | 'scheduled';
  deletionAt?: any;
  /** Optional role field — present only when set by Firestore; never 'tourGuide' or 'admin' here */
  role?: string;
  /** Online/offline status — derived from lastActive timestamp */
  status?: 'online' | 'offline';
  lastActive?: any;
}

interface UserForm {
  firstname: string;
  surname: string;
  suffix: string;
  nickname: string;
  email: string;
  password: string;
  address: string;
  gender: string;
  dateOfBirth: string;
  nationality: string;
  isEmailVerified: boolean;
  religion: string;
}

@Component({
  selector: 'app-users',
  templateUrl: './users_page.html',
  styleUrls: ['./users_page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent, StatsGridComponent, FilterBarComponent, AdminModalComponent]
})
export class UsersPage implements OnInit, OnDestroy {

  private db: Firestore = getFirestore(firebaseApp);

  // ── Permission flags (set from role matrix in ngOnInit) ───────────────────
  /** Super-admin only: full CRUD on users */
  isSuperAdmin: boolean  = false;
  /** Whether the current user may edit user records */
  canEdit       = false;
  /** Whether the current user may delete user records */
  canDelete     = false;

  // ── UI state ──────────────────────────────────────────────────────────────
  isFetching:   boolean = false;
  isLoading:    boolean = false;
  errorMessage: string  = '';

  showUserModal: boolean = false;
  showDeleteConfirm: boolean = false;
  pendingDeleteUser: UserAccount | null = null;

  showViewModal: boolean = false;
  isEditing:     boolean = false;

  selectedUser: UserAccount | null = null;

  // ── Filters ───────────────────────────────────────────────────────────────
  filterSearch: string = '';
  filterStatus: string = 'All';   // 'All' | 'registered' | 'incomplete'

  // ── Pagination ────────────────────────────────────────────────────────────
  currentPage:  number = 1;
  itemsPerPage: number = 10;
  totalItems:   number = 0;

  // ── Form model ────────────────────────────────────────────────────────────
  userForm: UserForm = this.blankForm();

  // ── Data ──────────────────────────────────────────────────────────────────
  allUsers:      UserAccount[] = [];
  filteredUsers: UserAccount[] = [];
  private usersUnsubscribe: Unsubscribe | null = null;
  private userStatusTickId: ReturnType<typeof setInterval> | undefined;

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  constructor(
    public authService: AuthService,   // public → usable in template
    private readonly offlineCacheService: OfflineCacheService,
  ) {}

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.setPermissions();
    this.loadUsers();
    this.userStatusTickId = setInterval(() => this.refreshUserStatuses(), 30_000);
  }

  ngOnDestroy(): void {
    this.usersUnsubscribe?.();
    this.usersUnsubscribe = null;
    if (this.userStatusTickId) clearInterval(this.userStatusTickId);
  }

  // ── Permissions ───────────────────────────────────────────────────────────

  /**
   * Populate the canEdit / canDelete flags from the role matrix.
   *
   * Role matrix summary for this page:
   *   super-admin → full CRUD
   *   admin       → read-only (no edit / delete)
   */
  private setPermissions(): void {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.canEdit      = this.authService.hasAccess({ table: 'users', action: 'update' });
    this.canDelete    = this.authService.hasAccess({ table: 'users', action: 'delete' });
  }

  // ── Firestore: load ───────────────────────────────────────────────────────

  /**
   * Load only regular user accounts from Firestore.
   *
   * Tour guides and admins share the same `users` collection but are managed
   * by their own dedicated pages (Tour Guide Management / Admins).  Any
   * document whose `role` field is in EXCLUDED_ROLES is intentionally skipped
   * here so it does not appear in the User Accounts table.
   */
  async loadUsers() {
    this.isFetching = true;

    const cachedUsers = await this.offlineCacheService.getCache<UserAccount[]>('users_page_users');
    if (cachedUsers && cachedUsers.length > 0) {
      this.allUsers = cachedUsers;
      this.applyFilters();
    }

    try {
      this.usersUnsubscribe?.();
      let authStatusesSynced = false;
      this.usersUnsubscribe = onSnapshot(collection(this.db, 'users'), async (snapshot) => {
        const nextUsers = snapshot.docs
        .filter(d => {
          const role: string = (d.data()['role'] ?? '').toLowerCase();
          // Only list genuine user accounts. Tour guides/admins use dedicated pages.
          return !EXCLUDED_ROLES.has(role);
        })
        .map(d => {
          const data = d.data();
          const address = typeof data['address'] === 'string'
            ? data['address']
            : (data['address']?.full || '');
          const normalizedAddress = this.normalizeAddressValue(data['addressStructured'] ?? data['address']);
          const status = this.deriveUserOnlineStatus(data);
          return {
            id:                d.id,
            firstname:         data['name']?.firstname   ?? '',
            surname:           data['name']?.surname     ?? '',
            suffix:            data['name']?.suffix      ?? '',
            nickname:          data['nickname']          ?? '',
            email:             data['email']             ?? '',
            address:           address,
            brgy:              normalizedAddress.brgy,
            city:              normalizedAddress.city,
            region:            normalizedAddress.region,
            gender:            data['gender']            ?? '',
            dateOfBirth:       data['dateOfBirth']       ?? '',
            nationality:       data['nationality']       ?? '',
            img:               data['img']               ?? null,
            isEmailVerified:   data['emailVerified']     ?? false,
            religion:          data['religion']          ?? '',
            isFullyRegistered: data['isFullyRegistered'] ?? false,
            isGoogleUser:      data['isGoogleUser']      ?? false,
            createdAt:         data['createdAt']         ?? '',
            deletionStatus:    data['deletionStatus']   ?? 'active',
            deletionAt:        data['deletionAt']        ?? null,
            role:              data['role']              ?? '',
            lastActive:        data['lastActive']        ?? data['lastActiveAt'] ?? data['lastSeen'] ?? data['lastSeenAt'] ?? null,
            status,
          } as UserAccount;
        });

        this.allUsers = nextUsers;
        this.applyFilters();
        await this.offlineCacheService.setCache('users_page_users', nextUsers, 24 * 60 * 60 * 1000);

        // Auth verification is reconciled once; subsequent Firestore changes
        // arrive through this listener without repeating one callable per user.
        if (!authStatusesSynced) {
          authStatusesSynced = true;
          try {
            await this.syncAuthVerifiedStatuses(this.allUsers);
          } catch (syncErr) {
            console.warn('[UsersPage] Failed to sync Auth verification statuses:', syncErr);
          }
        }
      }, (err) => {
        this.errorMessage = 'Failed to load users. Please try again.';
        console.error('[UsersPage] Firestore users listener failed.', err);
      });
    } catch (err) {
      const cached = await this.offlineCacheService.getCache<UserAccount[]>('users_page_users');
      if (cached && cached.length > 0) {
        this.allUsers = cached;
        this.applyFilters();
        this.errorMessage = 'Showing cached users offline.';
        console.warn('[UsersPage] Firestore users fetch failed; using cached data offline.', err);
      } else {
        this.errorMessage = 'Failed to load users. Please try again.';
        console.error(err);
      }
    } finally {
      this.isFetching = false;
    }
  }

  private async syncAuthVerifiedStatuses(users: UserAccount[]) {
    if (!users || users.length === 0) return;
    try {
      const functions = getFunctions(firebaseApp, 'us-central1');
      const fn = httpsCallable(functions, 'getUserAuth');
      await Promise.all(users.map(async (u) => {
        try {
          const res = await fn({ targetUid: u.id });
          if (res && (res as any).data && typeof (res as any).data.emailVerified === 'boolean') {
            u.isEmailVerified = (res as any).data.emailVerified;
          }
        } catch (err) {
          // ignore per-user errors; leave Firestore value as-is
          console.debug('[UsersPage] getUserAuth failed for', u.id, err);
        }
      }));
      // Re-apply filters so UI reflects updated statuses
      this.applyFilters();
    } catch (err) {
      console.warn('[UsersPage] syncAuthVerifiedStatuses failed:', err);
    }
  }

  // ── Firestore: add via Cloud Function ─────────────────────────────────────
  // Uses the createUserByAdmin callable which creates both the Firebase Auth
  // user AND the Firestore document keyed by Auth UID (so the user can log in).
  private async firestoreAdd(form: UserForm): Promise<void> {
    const functions = getFunctions(firebaseApp, 'us-central1');
    const createUser = httpsCallable(functions, 'createUserByAdmin');
    await createUser({
      email:             form.email.trim(),
      password:          form.password.trim(),
      firstname:         form.firstname.trim(),
      surname:           form.surname.trim(),
      suffix:            form.suffix,
      nickname:          form.nickname,
      address:           form.address.trim(),
      gender:            form.gender,
      dateOfBirth:       form.dateOfBirth,
      nationality:       form.nationality,
      religion:          form.religion,
      emailVerified:     form.isEmailVerified,
    });
  }

  // ── Firestore: update ─────────────────────────────────────────────────────
  private async firestoreUpdate(id: string, form: UserForm): Promise<void> {
    const functions = getFunctions(firebaseApp, 'us-central1');
    const updateUser = httpsCallable(functions, 'updateUserByAdmin');
    await updateUser({
      targetUid: id,
      email: form.email.trim(),
      firstname: form.firstname.trim(),
      surname: form.surname.trim(),
      suffix: form.suffix,
      nickname: form.nickname,
      address: form.address.trim(),
      gender: form.gender,
      dateOfBirth: form.dateOfBirth,
      nationality: form.nationality,
      religion: form.religion,
      emailVerified: form.isEmailVerified,
    });
  }

  private async firestoreDelete(id: string): Promise<void> {
    await deleteDoc(doc(this.db, 'users', id));
  }

  private async firestoreScheduleDeletion(id: string): Promise<void> {
    const deleteAfter = new Date(Date.now() + 30 * 1000);
    await updateDoc(doc(this.db, 'users', id), {
      deletionStatus: 'scheduled',
      deletionAt: Timestamp.fromDate(deleteAfter),
    });
  }

  // ── Registration completeness check ──────────────────────────────────────
  isUserFullyRegistered(form: UserForm): boolean {
    return !!( form.firstname?.trim() && form.surname?.trim() && form.email?.trim() &&
      form.address?.trim() && form.gender?.trim() && form.dateOfBirth?.trim() &&
      form.nationality?.trim() && form.religion?.trim() );
  }

  // ── Computed stats ────────────────────────────────────────────────────────
  get totalUsers(): number {
    return this.allUsers.filter((u: UserAccount) => u.deletionStatus !== 'scheduled').length;
  }

  get activeUsersCount(): number {
    return this.allUsers.filter((u: UserAccount) => u.isFullyRegistered && u.deletionStatus !== 'scheduled').length;
  }

  get completedProfileUsersCount(): number {
    return this.allUsers.filter((u: UserAccount) =>
      u.deletionStatus !== 'scheduled' &&
      this.getProfileCompletion(u) === 100
    ).length;
  }

  get userStats(): StatItem[] {
    return [
      { label: 'Total Users', value: this.totalUsers, change: 'All users' },
      { label: 'Fully complete', value: this.completedProfileUsersCount, change: 'Profile complete' }
    ];
  }

  // ── Profile completion percentage ─────────────────────────────────────────
  getProfileCompletion(user: UserAccount): number {
    const checks = [
      !!user.firstname?.trim(), !!user.surname?.trim(), !!user.nickname?.trim(),
      !!user.email?.trim() && user.isEmailVerified === true, !!user.dateOfBirth?.trim(),
      !!user.gender?.trim(), !!user.nationality?.trim(), !!user.religion?.trim(),
      !!this.getAddress(user).trim(),
      !!user.img,
    ];
    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }

  getCompletionColor(pct: number): string {
    if (pct >= 80) return '#16a34a';
    if (pct >= 50) return '#f59e0b';
    return '#dc2626';
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  getFullName(user: UserAccount): string {
    return [user.firstname, user.surname, user.suffix].filter(Boolean).join(' ');
  }

  getInitials(name: string): string {
    return name.split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();
  }

  private normalizeAddressValue(address: any): { brgy: string; city: string; region: string } {
    if (!address) return { brgy: '', city: '', region: '' };

    if (typeof address === 'string') {
      const raw = address.trim();
      if (!raw) return { brgy: '', city: '', region: '' };

      const segments = raw
        .split(',')
        .map(part => part.trim())
        .filter(Boolean);

      if (segments.length >= 3) {
        return { brgy: segments[0], city: segments[1], region: segments[2] };
      }
      if (segments.length === 2) {
        return { brgy: '', city: segments[0], region: segments[1] };
      }

      return { brgy: '', city: raw, region: '' };
    }

    return {
      brgy: address.brgy ?? '',
      city: address.city ?? '',
      region: address.region ?? '',
    };
  }

  getAddress(user: UserAccount): string {
    if (user.address && user.address.trim()) return user.address.trim();
    const parts = [user.brgy, user.city, user.region].filter(Boolean);
    return parts.length ? parts.join(', ') : '—';
  }

  formatDate(isoString: string): string {
    if (!isoString) return '—';
    try {
      return new Date(isoString).toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric'
      });
    } catch { return isoString; }
  }

  private blankForm(): UserForm {
    return {
      firstname: '', surname: '', suffix: '', nickname: '',
      email: '', password: '',
      address: '',
      gender: '', dateOfBirth: '',
      nationality: '', isEmailVerified: false, religion: '',
    };
  }

  private deriveUserOnlineStatus(data: Record<string, any>): 'online' | 'offline' {
    if (String(data['status'] ?? '').trim().toLowerCase() === 'offline') {
      return 'offline';
    }

    const raw = data['lastActive'] ?? data['lastActiveAt'] ?? data['lastSeen'] ?? data['lastSeenAt'] ?? null;
    if (!raw) return 'offline';

    const asDate = raw instanceof Date ? raw :
      raw?.toDate ? raw.toDate() : new Date(raw);

    if (!(asDate instanceof Date) || Number.isNaN(asDate.getTime())) {
      return 'offline';
    }

    const now = Date.now();
    const diffMs = now - asDate.getTime();
    const FIVE_MIN_MS = 5 * 60 * 1000;
    return diffMs >= 0 && diffMs <= FIVE_MIN_MS ? 'online' : 'offline';
  }

  private refreshUserStatuses(): void {
    if (this.allUsers.length === 0) return;

    let changed = false;
    this.allUsers = this.allUsers.map(user => {
      const status = this.deriveUserOnlineStatus({ lastActive: user.lastActive, status: user.status });
      if (status === user.status) return user;
      changed = true;
      return { ...user, status };
    });

    if (changed) this.applyFilters();
  }

  // ── Filters ───────────────────────────────────────────────────────────────
  applyFilters() {
    let result = [...this.allUsers];
    if (this.filterSearch.trim()) {
      const term = this.filterSearch.toLowerCase().trim();
      result = result.filter(u =>
        u.firstname.toLowerCase().includes(term) ||
        u.surname.toLowerCase().includes(term)   ||
        u.email.toLowerCase().includes(term)     ||
        u.nickname?.toLowerCase().includes(term)
      );
    }
    if (this.filterStatus === 'complete')   { result = result.filter(u =>  u.isFullyRegistered); }
    if (this.filterStatus === 'incomplete') { result = result.filter(u => !u.isFullyRegistered); }
    result = result.filter(u => u.deletionStatus !== 'scheduled');
    this.filteredUsers = result;
    this.totalItems    = result.length;
    this.currentPage   = 1;
  }

  resetFilters() {
    this.filterSearch  = '';
    this.filterStatus  = 'All';
    this.filteredUsers = [...this.allUsers];
    this.totalItems    = this.allUsers.length;
    this.currentPage   = 1;
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  get totalPages(): number { return Math.ceil(this.totalItems / this.itemsPerPage); }

  get paginatedUsers(): UserAccount[] {
    const start = (this.currentPage - 1) * this.itemsPerPage;
    return this.filteredUsers.slice(start, start + this.itemsPerPage);
  }

  changePage(page: number) { this.currentPage = page; }
  nextPage()     { if (this.currentPage < this.totalPages) this.currentPage++; }
  previousPage() { if (this.currentPage > 1) this.currentPage--; }

  getPageArray(): number[] {
    const max = 5;
    let start = Math.max(1, this.currentPage - Math.floor(max / 2));
    let end   = Math.min(this.totalPages, start + max - 1);
    if (end - start + 1 < max) start = Math.max(1, end - max + 1);
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  }

  // ── Add / Edit modal ──────────────────────────────────────────────────────
  openAddUserModal() {
    if (!this.canEdit) return;   // guard: only super-admin can add
    this.isEditing     = false;
    this.userForm      = this.blankForm();
    this.errorMessage  = '';
    this.showUserModal = true;
  }

  openEditUserModal(user: UserAccount) {
    if (!this.canEdit) return;   // guard: only super-admin can edit
    this.isEditing    = true;
    this.selectedUser = user;
    const normalizedAddress = this.normalizeAddressValue({
      brgy: user.brgy,
      city: user.city,
      region: user.region,
    });
    this.userForm = {
      firstname:         user.firstname,
      surname:           user.surname,
      suffix:            user.suffix        ?? '',
      nickname:          user.nickname      ?? '',
      email:             user.email,
      password:          '',
      address:           user.address || [normalizedAddress.brgy, normalizedAddress.city, normalizedAddress.region].filter(Boolean).join(', '),
      gender:            user.gender        ?? '',
      dateOfBirth:       user.dateOfBirth   ?? '',
      nationality:       user.nationality   ?? '',
      isEmailVerified:   user.isEmailVerified ?? false,
      religion:          user.religion      ?? '',
    };
    this.errorMessage  = '';
    this.showUserModal = true;
  }

  closeUserModal() {
    this.showUserModal = false;
    this.isEditing     = false;
  }

  async saveUser() {
    if (!this.userForm.firstname.trim()) { this.errorMessage = 'First name is required.'; return; }
    if (!this.userForm.surname.trim())   { this.errorMessage = 'Surname is required.';    return; }
    if (!this.userForm.email.trim())     { this.errorMessage = 'Email is required.';       return; }
    if (!this.isEditing && !this.userForm.password.trim()) {
      this.errorMessage = 'Password is required for new users.'; return;
    }

    this.isLoading = true;
    try {
      if (this.isEditing && this.selectedUser) {
        await this.firestoreUpdate(this.selectedUser.id, this.userForm);
        // If admin changed the email verification flag, request Auth update via Cloud Function
        try {
          const functions = getFunctions(firebaseApp, 'us-central1');
          const fn = httpsCallable(functions, 'setEmailVerified');
          if ((this.userForm.isEmailVerified ?? false) !== (this.selectedUser.isEmailVerified ?? false)) {
            await fn({ targetUid: this.selectedUser.id, verified: !!this.userForm.isEmailVerified });
          }
        } catch (fnErr) {
          console.error('[UsersPage] setEmailVerified callable failed:', fnErr);
          // non-fatal: we already updated Firestore; surface a warning
          this.errorMessage = 'User saved, but failed to update Auth verification state.';
        }
      } else {
        await this.firestoreAdd(this.userForm);
      }
      await this.loadUsers();
      this.closeUserModal();
    } catch (err) {
      this.errorMessage = 'Failed to save user. Please try again.';
      console.error(err);
    } finally {
      this.isLoading = false;
    }
  }

  // ── View modal ────────────────────────────────────────────────────────────
  viewUser(user: UserAccount) {
    this.selectedUser  = user;
    this.showViewModal = true;
  }

  closeViewModal() {
    this.showViewModal = false;
    this.selectedUser  = null;
  }

  openEditFromView() {
    if (!this.canEdit) return;
    const user = this.selectedUser;
    this.closeViewModal();
    if (user) this.openEditUserModal(user);
  }

  // Toggle email verification for a user (updates Auth via Cloud Function and Firestore)
  async toggleEmailVerified(user: UserAccount) {
    if (!this.canEdit) return;
    const newVerified = !user.isEmailVerified;
    this.isLoading = true;
    try {
      const functions = getFunctions(firebaseApp, 'us-central1');
      const fn = httpsCallable(functions, 'setEmailVerified');
      await fn({ targetUid: user.id, verified: !!newVerified });
      // Mirror change locally and in Firestore view
      user.isEmailVerified = !!newVerified;
      try {
        await updateDoc(doc(this.db, 'users', user.id), { emailVerified: !!newVerified });
      } catch (fvErr) {
        // Not fatal — UI already updated, warn in console
        console.warn('[UsersPage] Failed to persist isEmailVerified to Firestore:', fvErr);
      }
      this.applyFilters();
    } catch (err) {
      console.error('[UsersPage] toggleEmailVerified failed:', err);
      this.errorMessage = 'Failed to update verification status. See console for details.';
    } finally {
      this.isLoading = false;
    }
  }

  // ── Delete ────────────────────────────────────────────────────────────────
  confirmDeleteUser(user: UserAccount) {
    if (!this.canDelete) return;
    this.pendingDeleteUser = user;
    this.showDeleteConfirm = true;
  }

  async deleteUser() {
    const user = this.pendingDeleteUser;
    if (!user || !this.canDelete) return;
    this.isLoading = true;
    let scheduledFallback = false;

    try {
      const functions = getFunctions(firebaseApp, 'us-central1');
      const fn = httpsCallable(functions, 'deleteUserAccount');
      await fn({ targetUid: user.id });
    } catch (err: unknown) {
      const errorObj = err as { message?: string; code?: string } | null;
      const msg = errorObj?.message || errorObj?.code || (typeof err === 'string' ? err : JSON.stringify(err)) || 'Failed to delete user. Please try again.';
      console.warn('[UsersPage] deleteUserAccount callable failed; scheduling deletion instead of immediate removal:', msg);

      try {
        await this.firestoreScheduleDeletion(user.id);
        scheduledFallback = true;
        const existingUser = this.allUsers.find((u: UserAccount) => u.id === user.id);
        if (existingUser) {
          existingUser.deletionStatus = 'scheduled';
          existingUser.deletionAt = new Date(Date.now() + 30 * 1000);
        }
        this.errorMessage = 'The delete function was unavailable, so the account was scheduled for deletion instead of being removed immediately.';
      } catch (fallbackErr) {
        const fallbackError = fallbackErr as { message?: string; code?: string } | null;
        const fallbackMsg = fallbackError?.message || fallbackError?.code || 'Failed to schedule user deletion.';
        this.errorMessage = `Failed to delete user. ${fallbackMsg}`;
        console.error('[UsersPage] Scheduled-deletion fallback failed:', fallbackErr);
        this.isLoading = false;
        return;
      }
    }

    try {
      if (!scheduledFallback) {
        this.allUsers = this.allUsers.filter((u: UserAccount) => u.id !== user.id);
      }
      this.applyFilters();
      this.showDeleteConfirm = false;
      this.pendingDeleteUser = null;
    } finally {
      this.isLoading = false;
    }
  }

  logout() { this.authService.logout(); }
}