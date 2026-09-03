import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as firebaseSignOut,
  Auth,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocs,
  setDoc,
  collection,
  query,
  where,
  Firestore,
} from 'firebase/firestore';

import { environment } from '../../environments/environment';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type AdminRole = 'super-admin' | 'admin';

export interface AccessQuery {
  table:
    | 'users'
    | 'destinations'
    | 'tourGuides'
    | 'admins'
    | 'bookings'
    | 'feedback'
    | 'monitoring'
    | 'analyticsData'
    | 'systemLogs'
    | 'systemConfig'
    | 'session'
    | 'supportTickets'
    | 'supportReports'
    | 'travelers'
    | string;
  action: 'create' | 'read' | 'update' | 'delete';
}

// ─────────────────────────────────────────────────────────────────────────────
// Role → permission matrix
// ─────────────────────────────────────────────────────────────────────────────

const ROLE_MATRIX: Record<AdminRole, Record<string, Record<string, boolean>>> = {
  'super-admin': {
    _default: { create: true, read: true, update: true, delete: true },
    session: { create: true, read: true, update: true, delete: true },
    bookings: { create: true, read: true, update: true, delete: true },
    feedback: { create: true, read: true, update: true, delete: true },
    monitoring: { create: true, read: true, update: true, delete: true },
    users: { create: true, read: true, update: true, delete: true },
    destinations: { create: true, read: true, update: true, delete: true },
    tourGuides: { create: true, read: true, update: true, delete: true },
    admins: { create: true, read: true, update: true, delete: true },
    analyticsData: { create: true, read: true, update: true, delete: true },
    systemLogs: { create: true, read: true, update: true, delete: true },
    systemConfig: { create: true, read: true, update: true, delete: true },
    supportTickets: { create: true, read: true, update: true, delete: true },
    supportReports: { create: true, read: true, update: true, delete: true },
    travelers: { create: true, read: true, update: true, delete: true },
  },
  'admin': {
    bookings:      { create: true,  read: true,  update: true,  delete: true  },
    feedback:      { create: true,  read: true,  update: true,  delete: true  },
    monitoring:    { create: true,  read: true,  update: true,  delete: true  },
    users:         { create: true,  read: true,  update: true,  delete: true  },
    destinations:  { create: true,  read: true,  update: true,  delete: true  },
    tourGuides:    { create: true,  read: true,  update: true,  delete: true  },
    admins:        { create: false, read: false, update: false, delete: false },
    analyticsData: { create: true, read: true,  update: true, delete: true },
    systemLogs:    { create: true, read: true,  update: true, delete: true },
    systemConfig:  { create: false, read: false, update: false, delete: false },
    session:       { create: false, read: true,  update: true,  delete: false },
    supportTickets:{ create: true, read: true, update: true, delete: true },
    supportReports:{ create: true, read: true, update: true, delete: true },
    travelers:     { create: true, read: true, update: true, delete: true },
    _default:      { create: true, read: true, update: true, delete: true },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class AuthService {

  private readonly ROLE_KEY  = 'adminRole';
  private readonly EMAIL_KEY = 'userEmail';
  private readonly UID_KEY   = 'adminUid';

  private auth: Auth;
  private db: Firestore;

  private currentUser$ = new BehaviorSubject<User | null>(null);
  private userRole$    = new BehaviorSubject<AdminRole | null>(null);

  private _role:  AdminRole | null = null;
  private _email: string = '';
  private _uid:   string = '';
  private heartbeatIntervalId: any = null;
  private HEARTBEAT_MS = 60_000; // send heartbeat every 60s

  constructor() {
    const app  = getApps().length ? getApps()[0] : initializeApp(environment.firebase);
    this.auth  = getAuth(app);
    this.db    = getFirestore(app);

    this._role  = this._readRole();
    this._email = localStorage.getItem(this.EMAIL_KEY) ?? '';
    this._uid   = localStorage.getItem(this.UID_KEY)   ?? '';

    if (this._role) this.userRole$.next(this._role);
    onAuthStateChanged(this.auth, user => {
      this.currentUser$.next(user);
      if (!user) {
        this.clearSession();
        this.stopHeartbeat();
      }
    });
    // Start heartbeat if there's an existing session stored
    if (this._uid) this.startHeartbeat();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Authentication
  // ─────────────────────────────────────────────────────────────────────────

  async login(
    email: string,
    password: string,
  ): Promise<{ success: boolean; message: string }> {
    try {
      const credential = await signInWithEmailAndPassword(this.auth, email, password);
      const uid = credential.user.uid;

      // Force-refresh the ID token so Firestore security rules see the auth context.
      await credential.user.getIdToken(true);

      // ── Step 1: Look up admin doc by UID (primary / fast path) ──────────
      let adminData: Record<string, any> | null = null;

      const adminSnap = await getDoc(doc(this.db, 'admins', uid));

      if (adminSnap.exists()) {
        adminData = adminSnap.data() as Record<string, any>;
      } else {
        // ── Step 2: Fallback — query by email in case the Firestore document
        //    ID does not match the Firebase Auth UID (e.g. manually-created
        //    records where someone used the email as the doc ID instead).
        console.warn(
          `[AuthService] No admins doc at admins/${uid}. ` +
          `Falling back to email query for "${email}".`
        );

        // Normalize email to lowercase for case-insensitive lookup
        const normalizedEmail = email.trim().toLowerCase();
        const emailQuery = query(
          collection(this.db, 'admins'),
          where('email', '==', normalizedEmail)
        );

        let emailSnap;
        try {
          emailSnap = await getDocs(emailQuery);
        } catch (queryErr) {
          console.error('[AuthService] Admin email lookup failed. Missing Firestore index or query config:', queryErr);
          await firebaseSignOut(this.auth);
          return {
            success: false,
            message: 'The admin lookup is temporarily unavailable. Please contact support.'
          };
        }

        if (!emailSnap.empty) {
          adminData = emailSnap.docs[0].data() as Record<string, any>;

          // Auto-migrate: copy the doc to the correct UID-based path so the
          // fast path works on the next login.
          console.warn(
            `[AuthService] Found admin by email. ` +
            `Auto-migrating document ID to Auth UID "${uid}".`
          );
          await setDoc(
            doc(this.db, 'admins', uid),
            {
              ...adminData,
              uid,
              email: normalizedEmail, // Normalize email case
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        }
      }

      if (adminData) {
        const status = adminData['status'] as string | undefined;

        const BLOCKED: Record<string, string> = {
          pending:  'Your account is pending approval. Please wait for an admin to approve your request.',
          rejected: 'Your account request was rejected. Please contact an administrator.',
          inactive: 'Your account has been deactivated. Contact an administrator.',
        };

        if (status && BLOCKED[status]) {
          await firebaseSignOut(this.auth);
          return { success: false, message: BLOCKED[status] };
        }

        const role = (adminData['role'] as AdminRole) ?? 'admin';
        this.setSession(uid, email, role);
        // start sending heartbeats for this session
        this.startHeartbeat();
        this.currentUser$.next(credential.user);
      } else {
        // No Firestore record found by UID or email — deny login.
        await firebaseSignOut(this.auth);
        return {
          success: false,
          message: 'Account not found. Please contact an administrator.',
        };
      }

      return { success: true, message: 'Login successful' };
    } catch (err: any) {
      console.error('Login error:', err);
      throw err;
    }
  }

  /**
   * Send a one-off heartbeat (updates users/{uid}.lastActive to serverTimestamp())
   */
  async sendHeartbeat(): Promise<void> {
    try {
      const uid = this.getUserId();
      if (!uid) return;

      // Admin activity should not count as tourist activity. Admin sessions are
      // tracked separately so the dashboard's active-user metric stays focused on
      // real tourist users instead of admin UI interactions.
      const isAdminSession = this.isAdmin();
      const { setDoc, serverTimestamp } = await import('firebase/firestore');
      const targetCollection = isAdminSession ? 'admins' : 'users';
      const targetRef = doc(this.db, targetCollection, uid);
      await setDoc(targetRef, { lastActive: serverTimestamp() }, { merge: true });
    } catch (err) {
      // Non-fatal — heartbeat is best-effort
      console.warn('Heartbeat failed:', err);
    }
  }

  /**
   * Start periodic heartbeats and visibility/focus listeners.
   * Safe to call multiple times (will only create one interval).
   */
  startHeartbeat(): void {
    if (this.heartbeatIntervalId) return; // already running

    // Send an immediate heartbeat
    this.sendHeartbeat().catch(() => {});

    // Periodic heartbeat
    this.heartbeatIntervalId = setInterval(() => this.sendHeartbeat().catch(() => {}), this.HEARTBEAT_MS);

    // Visibility/focus events — refresh heartbeat when user returns
    const onVisible = () => { if (typeof document !== 'undefined' && !document.hidden) this.sendHeartbeat().catch(() => {}); };
    const onFocus = () => this.sendHeartbeat().catch(() => {});
    window.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);

    // Save handlers for removal (attach to object)
    (this as any)._hbHandlers = { onVisible, onFocus };
  }

  stopHeartbeat(): void {
    if (this.heartbeatIntervalId) {
      clearInterval(this.heartbeatIntervalId);
      this.heartbeatIntervalId = null;
    }
    const handlers = (this as any)._hbHandlers;
    if (handlers) {
      window.removeEventListener('visibilitychange', handlers.onVisible);
      window.removeEventListener('focus', handlers.onFocus);
      (this as any)._hbHandlers = undefined;
    }
  }

  async createAdminUser(
    email: string,
    password: string,
    firstName: string,
    surname: string,
    role: AdminRole = 'admin',
  ): Promise<{ uid: string; message: string }> {
    const previousUid   = this._uid;
    const previousEmail = this._email;
    const previousRole  = this._role;

    // Normalize email to lowercase for consistent lookups
    const normalizedEmail = email.trim().toLowerCase();

    try {
      const credential = await createUserWithEmailAndPassword(this.auth, normalizedEmail, password);
      const newUid = credential.user.uid;

      await setDoc(
        doc(this.db, 'admins', newUid),
        {
          uid: newUid,
          firstName,
          surname,
          displayName: `${firstName} ${surname}`,
          email: normalizedEmail,
          role,
          status: 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );

      await firebaseSignOut(this.auth);

      if (previousUid && previousEmail && previousRole) {
        this._uid   = previousUid;
        this._email = previousEmail;
        this._role  = previousRole;
        this.userRole$.next(previousRole);
      }

      return {
        uid: newUid,
        message: `Admin account created for ${firstName} ${surname}. Pending approval.`,
      };
    } catch (err: any) {
      console.error('Create user error:', err);
      throw err;
    }
  }

  logout(): void {
    firebaseSignOut(this.auth).catch(err => console.error('Sign-out error:', err));
    this.clearSession();
    this.currentUser$.next(null);
    this.userRole$.next(null);
    if (typeof window !== 'undefined') {
      window.location.href = '/login';
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Session helpers
  // ─────────────────────────────────────────────────────────────────────────

  setSession(uid: string, email: string, role: string): void {
    this._uid   = uid;
    this._email = email;
    this._role  = this.normalizeRole(role) ?? 'admin';

    localStorage.setItem(this.UID_KEY,   uid);
    localStorage.setItem(this.EMAIL_KEY, email);
    localStorage.setItem(this.ROLE_KEY,  this._role);

    this.userRole$.next(this._role);
  }

  clearSession(): void {
    this._uid   = '';
    this._email = '';
    this._role  = null;

    localStorage.removeItem(this.UID_KEY);
    localStorage.removeItem(this.EMAIL_KEY);
    localStorage.removeItem(this.ROLE_KEY);
  }

  isLoggedIn(): boolean {
    return !!this.auth.currentUser;
  }

  async isAuthenticated(): Promise<boolean> {
    await this.auth.authStateReady();
    return !!this.auth.currentUser;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Role & user info
  // ─────────────────────────────────────────────────────────────────────────

  getAdminRole(): AdminRole | null {
    return this._role ?? this._readRole();
  }

  getRole(): AdminRole | null {
    return this.getAdminRole();
  }

  isSuperAdmin(): boolean {
    return this.getAdminRole() === 'super-admin';
  }

  isAdmin(): boolean {
    const role = this.getAdminRole();
    return role === 'admin' || role === 'super-admin';
  }

  getEmail(): string {
    return this._email || localStorage.getItem(this.EMAIL_KEY) || '';
  }

  getUserId(): string {
    return this._uid || localStorage.getItem(this.UID_KEY) || '';
  }

  getCurrentUser(): Observable<User | null> {
    return this.currentUser$.asObservable();
  }

  async sendPasswordReset(email: string): Promise<void> {
    try {
      const { sendPasswordResetEmail } = await import('firebase/auth');
      // Normalize email to lowercase for consistent lookup
      const normalizedEmail = email.trim().toLowerCase();
      await sendPasswordResetEmail(this.auth, normalizedEmail);
    } catch (err) {
      console.error('sendPasswordReset failed:', err);
      throw err;
    }
  }

  getRoleObservable(): Observable<AdminRole | null> {
    return this.userRole$.asObservable();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Access control
  // ─────────────────────────────────────────────────────────────────────────

  hasAccess(query: AccessQuery): boolean {
    const role = this.getAdminRole();
    if (!role) return false;

    const matrix     = ROLE_MATRIX[role];
    const tablePerms = matrix[query.table] ?? matrix['_default'];

    return tablePerms?.[query.action] ?? false;
  }

  /**
   * Convenience helper to return the common CRUD flags for a table.
   * Usage: `this.perms = this.authService.getPermissionSet('destinations');`
   */
  getPermissionSet(table: AccessQuery['table']): { canCreate: boolean; canRead: boolean; canUpdate: boolean; canDelete: boolean } {
    return {
      canCreate: this.hasAccess({ table, action: 'create' }),
      canRead:   this.hasAccess({ table, action: 'read' }),
      canUpdate: this.hasAccess({ table, action: 'update' }),
      canDelete: this.hasAccess({ table, action: 'delete' }),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private _readRole(): AdminRole | null {
    return this.normalizeRole(localStorage.getItem(this.ROLE_KEY));
  }

  private normalizeRole(role: string | null | undefined): AdminRole | null {
    const normalized = (role ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');

    if (normalized === 'super-admin' || normalized === 'superadmin') {
      return 'super-admin';
    }

    if (normalized === 'admin') {
      return 'admin';
    }

    return null;
  }
}