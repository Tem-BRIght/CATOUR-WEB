import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';

import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';
import { FirebaseService } from '../../services/firebase.service';
import * as XLSX from 'xlsx';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getApps, initializeApp } from 'firebase/app';
import { environment } from '../../../environments/environment';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface TouristInfo {
  uid?: string;
  name: string;
  email: string;
  joinedAt?: string;
  joinMethod: 'QR scan';
  gender?: string;
  nationality?: string;
  religion?: string;
  dateOfBirth?: string;
  age?: number | string;
  birthMonth?: string;
  address?: string;
  status?: 'Joined' | 'Checked-In' | 'Cancelled';
}

/** Raw shape of a doc in the `sessions` collection (see sessionService.ts). */
interface SessionDoc {
  id: string;
  destinationId: string;
  destinationName: string;
  guideId: string;
  guideName: string;
  startTime: string;
  endTime?: string;
  tourists: {
    uid?: string;
    name: string;
    email: string;
    joinedAt: string;
    status?: 'Joined' | 'Checked-In' | 'Cancelled';
    dateOfBirth?: string;
    gender?: string;
    nationality?: string;
    religion?: string;
    age?: number | string;
    birthMonth?: string;
    address?: string;
  }[];
  status: 'pending' | 'active' | 'ended' | 'Cancelled';
  createdAt: string;
}

interface TourActivity {
  id: string;
  destination: string;
  guide: string;
  tourDate: string;
  startTime: string;
  endTime: string;
  duration: string;
  tourTypeName: string;
  status: 'Active' | 'Completed' | 'Cancelled';
  rawStatus: string;
  cancelReason: string;
  tourists: TouristInfo[];
}

interface TourDetailModal {
  sessionId: string;
  sessionStatus: 'Active' | 'Completed' | 'Cancelled' | 'On-going' | 'Overtime';
  rawSessionStatus?: string;
  cancelReason?: string;
  name?: string;
  email?: string;
  tourTypeName: string;
  destinations: string;
  destination: string;
  tourDate: string;
  guideName: string;
  tourists: number;
  touristList: TouristInfo[];
}

type ActivityType = 'booking' | 'started' | 'completed' | 'checkin' | 'cancelled';

interface ActivityLogDoc {
  type: ActivityType;
  title: string;
  sessionId?: string;
  timestamp: any;
  extra?: Record<string, any>;
}

interface ActivityFeed {
  id: string;
  title: string;
  time: string;
  type: ActivityType;
  sessionId?: string;
  /** epoch ms — used to re-derive `time` as "x minutes ago" on a tick, and for sorting */
  timestampMs: number;
}

interface StatCard {
  label: string;
  value: number | string;
  change: string;
}

// ─── Firestore collections ─────────────────────────────────────────────────────
const COL_SESSIONS = 'sessions';
const COL_ACTIVITY_LOG = 'activityLog';

const MAX_FEED_ITEMS = 30;
const FEED_TICK_MS = 30_000; // refresh "x minutes ago" labels every 30s

const TYPE_META: Record<ActivityType, { label: string; icon: string }> = {
  booking:   { label: 'Booking',   icon: '📅' },
  started:   { label: 'Started',   icon: '▶️' },
  completed: { label: 'Completed', icon: '✅' },
  checkin:   { label: 'Check-in',  icon: '🧍' },
  cancelled: { label: 'Cancelled', icon: '✖️' },
};

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-monitor-activity',
  templateUrl: './monitor-activity.page.html',
  styleUrls: ['./monitor-activity.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent]
})
export class MonitorActivityPage implements OnInit, OnDestroy {

  // Permissions
  isSuperAdmin     = false;
  canViewLogs      = false;
  canViewAnalytics = false;
  canUpdateSession = false;

  // UI state
  isLoading          = true;
  isActivityLoading  = true;
  isGeneratingReport = false;
  showTouristModal   = false;
  selectedTour: TourDetailModal | null = null;

  // Live data
  currentTours: TourActivity[]  = [];
  activities:   ActivityFeed[]  = [];

  // Stats derived from Firestore data
  stats: StatCard[] = [
    { label: 'Active Tours Now',  value: 0,          change: ''},
    { label: 'Tourists On-site',  value: 0,          change: ''},
  ];

  // Today's date shown in the top bar
  todayLabel = new Date().toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric'
  });

  private sessionsSub$: Subscription | undefined;
  private activityLogSub$: Subscription | undefined;
  private feedTickId:   ReturnType<typeof setInterval> | undefined;

  readonly typeMeta = TYPE_META;

  constructor(
    private authService:     AuthService,
    private firebaseService: FirebaseService,
    private overlay:         OverlayService
  ) {}

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.setPermissions();
    this.loadSessions();
    this.loadActivityLog();

    // Periodically refresh "x minutes ago" labels without needing new data.
    this.feedTickId = setInterval(() => {
      this.activities = this.activities.map(a => ({ ...a, time: this.relativeTime(a.timestampMs) }));
    }, FEED_TICK_MS);
  }

  ngOnDestroy() {
    this.sessionsSub$?.unsubscribe();
    this.activityLogSub$?.unsubscribe();
    if (this.feedTickId) clearInterval(this.feedTickId);
  }

  // ─── Permissions ───────────────────────────────────────────────────────────

  setPermissions() {
    this.canViewLogs      = this.authService.hasAccess({ table: 'systemLogs',    action: 'read' });
    this.canViewAnalytics = this.authService.hasAccess({ table: 'analyticsData', action: 'read' });
    this.canUpdateSession = this.authService.hasAccess({ table: 'session', action: 'update' });
  }

  // ─── Firestore loader ──────────────────────────────────────────────────────

  /**
   * Subscribe to the `sessions` collection in real time. Drives the
   * Current Tours table and the two stat cards. Event LOGGING no longer
   * happens here — that's handled server-side by the logSessionActivity
   * Cloud Function trigger, which writes to `activityLog` independently of
   * whether this page is even open.
   */
  loadSessions() {
    this.isLoading = true;

    this.sessionsSub$ = this.firebaseService
      .listenToCollectionQuery(COL_SESSIONS, {
        whereIn: { field: 'status', values: ['active', 'ended', 'Cancelled'] },
        maxItems: 100,
      })
      .subscribe({
        next: (data: Record<string, any> | null) => {
          const sessions: SessionDoc[] = data
            ? Object.entries(data).map(([id, raw]) => this.mapSession(id, raw))
            : [];

          // Current Tours table only shows sessions that have actually
          // started or ended — 'pending' sessions (QR generated, nobody
          // has joined/started yet) aren't "activity" yet.
          this.currentTours = sessions
            .filter(s => s.status === 'active' || s.status === 'ended' || s.status === 'Cancelled')
            .map(s => this.mapTour(s));

          this.recalcStats(sessions);
          this.isLoading = false;
        },
        error: (err: any) => {
          console.error('Failed to load sessions from Firestore:', err);
          this.isLoading = false;
        }
      });
  }

  loadActivityLog() {
    this.isActivityLoading = true;

    this.activityLogSub$ = this.firebaseService
      .listenToCollectionQuery(COL_ACTIVITY_LOG, {
        orderByField: 'timestamp',
        direction: 'desc',
        maxItems: MAX_FEED_ITEMS,
      })
      .subscribe({
        next: (data: Record<string, any> | null) => {
          const docs: ActivityFeed[] = data
            ? Object.entries(data)
                .map(([id, raw]) => this.mapActivity(id, raw as ActivityLogDoc))
                .sort((a, b) => b.timestampMs - a.timestampMs)
                .slice(0, MAX_FEED_ITEMS)
            : [];

          this.activities = docs;
          this.isActivityLoading = false;
        },
        error: (err: any) => {
          console.error('Failed to load activity log from Firestore:', err);
          this.isActivityLoading = false;
        }
      });
  }

  // ─── Mappers ───────────────────────────────────────────────────────────────

  private mapSession(id: string, raw: any): SessionDoc {
    return {
      id,
      destinationId:   raw.destinationId   ?? '',
      destinationName: raw.destinationName ?? '',
      guideId:         raw.guideId         ?? '',
      guideName:       raw.guideName       ?? '',
      startTime:       raw.startTime       ?? '',
      endTime:         raw.endTime         ?? '',
      tourists:        Array.isArray(raw.tourists) ? raw.tourists : [],
      status:          raw.status          ?? 'pending',
      createdAt:        raw.createdAt      ?? ''
    };
  }

  private formatTimeValue(value: string): string {
    if (!value) return '—';
    const date = new Date(value.includes('T') ? value : `1970-01-01T${value}:00`);
    if (isNaN(date.getTime())) return value;
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  private computeDuration(start: string, end: string): string {
    if (!start || !end) return '';
    const startMs = new Date(start).getTime();
    const endMs = new Date(end).getTime();
    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) return '';
    const diffMs = endMs - startMs;
    const hours = Math.floor(diffMs / 3600000);
    const mins = Math.floor((diffMs % 3600000) / 60000);
    if (hours > 0) return `${hours} hr ${mins} min`;
    return `${mins} min`;
  }

  private mapTour(s: SessionDoc): TourActivity {
    const start = s.startTime || s.createdAt || '';
    const end = s.endTime || '';
    const tourDate = start ? new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
    const rawStatus = s.status || 'pending';
    const cancelReason = (s as any).cancelReason || '';
    return {
      id:          s.id,
      destination: s.destinationName,
      guide:       s.guideName,
      tourDate,
      startTime:   this.formatTimeValue(start),
      endTime:     this.formatTimeValue(end),
      duration:    this.computeDuration(start, end),
      tourTypeName: (s as any).tourTypeName || '',
      status:      s.status === 'ended' ? 'Completed' : s.status === 'Cancelled' ? 'Cancelled' : 'Active',
      rawStatus,
      cancelReason,
      tourists:    s.tourists.map(t => ({
        uid: t.uid,
        name: t.name,
        email: t.email,
        joinedAt: t.joinedAt,
        status: t.status || (s.status === 'Cancelled' ? 'Cancelled' : 'Joined'),
        joinMethod: 'QR scan',
        gender: t.gender || '',
        nationality: t.nationality || '',
        religion: t.religion || '',
        dateOfBirth: t.dateOfBirth || '',
        age: t.age || '',
        birthMonth: t.birthMonth || '',
        address: t.address || '',
      }))
    };
  }

  private async hydrateTourDetails(tour: TourActivity): Promise<TourActivity> {
    if (!tour.tourists.length) return tour;

    const hydratedTourists = await Promise.all(
      tour.tourists.map(async (tourist) => {
        const uid = tourist.uid || '';
        if (!uid) return tourist;

        try {
          const userSnap = await this.firebaseService.getData(`users/${uid}`);
          if (!userSnap || typeof userSnap !== 'object') return tourist;

          const fullName = typeof userSnap.name === 'string' && userSnap.name.trim()
            ? userSnap.name.trim()
            : [userSnap.firstname, userSnap.firstName, userSnap.surname, userSnap.lastName]
                .filter(Boolean)
                .join(' ') || tourist.name || 'Tourist';

          const dob = userSnap.dateOfBirth || tourist.dateOfBirth || '';
          let age = tourist.age;
          if (!age && dob) {
            const birthDate = new Date(`${dob}T00:00:00`);
            if (!Number.isNaN(birthDate.getTime())) {
              const today = new Date();
              let computedAge = today.getFullYear() - birthDate.getFullYear();
              if (today.getMonth() < birthDate.getMonth() || (today.getMonth() === birthDate.getMonth() && today.getDate() < birthDate.getDate())) {
                computedAge--;
              }
              age = computedAge > 0 ? String(computedAge) : '';
            }
          }

          return {
            ...tourist,
            name: fullName,
            email: userSnap.email || tourist.email || '',
            gender: userSnap.gender || tourist.gender || '',
            nationality: userSnap.nationality || tourist.nationality || '',
            religion: userSnap.religion || tourist.religion || '',
            address: userSnap.address || tourist.address || '',
            dateOfBirth: dob,
            age,
            birthMonth: dob ? new Date(`${dob}T00:00:00`).toLocaleString('en-US', { month: 'long' }) : tourist.birthMonth || '',
          };
        } catch (err) {
          console.warn('Failed to hydrate monitor tourist profile details:', err);
          return tourist;
        }
      })
    );

    return { ...tour, tourists: hydratedTourists };
  }

  private parseTimestamp(value: any): number {
    if (!value) return Date.now();
    if (typeof value?.toDate === 'function') return value.toDate().getTime();
    if (typeof value === 'object' && typeof value.seconds === 'number') {
      return value.seconds * 1000 + Math.floor((value.nanoseconds ?? 0) / 1_000_000);
    }
    if (typeof value === 'string') {
      const d = new Date(value);
      return isNaN(d.getTime()) ? Date.now() : d.getTime();
    }
    if (typeof value === 'number') return value;
    return Date.now();
  }

  private mapActivity(id: string, raw: ActivityLogDoc): ActivityFeed {
    const timestampMs = this.parseTimestamp(raw.timestamp);
    const type: ActivityType = TYPE_META[raw.type as ActivityType] ? raw.type as ActivityType : 'booking';
    return {
      id,
      title: raw.title || 'Activity event',
      type,
      sessionId: raw.sessionId,
      timestampMs,
      time: this.relativeTime(timestampMs),
    };
  }

  // ─── Stats (derived from live session data) ────────────────────────────────
  // "Active Tours Now"  → sessions with status === 'active'
  // "Tourists On-site"  → sum of tourists[] across those active sessions —
  //                        a tourist only lands in tourists[] when they scan
  //                        the guide's QR on-site (addTouristToSession), so
  //                        this count IS the "scanned in" count, not just RSVPs.

  recalcStats(sessions: SessionDoc[]) {
    const activeSessions = sessions.filter(s => s.status === 'active');

    const activeTours   = activeSessions.length;
    const totalTourists = activeSessions.reduce((sum, s) => sum + s.tourists.length, 0);

    this.stats = [
      { label: 'Active Tours Now', value: activeTours,   change: '' },
      { label: 'Tourists On-site', value: totalTourists, change: '' },
    ];
  }

  // ─── Statistics helpers (kept for the modal / template bindings) ──────────

  getActiveCount(): number {
    return this.currentTours.filter(t => t.status === 'Active').length;
  }

  getCompletedCount(): number {
    return this.currentTours.filter(t => t.status === 'Completed').length;
  }

  getTotalTourists(): number {
    return this.currentTours
      .filter(t => t.status === 'Active')
      .reduce((sum, t) => sum + t.tourists.length, 0);
  }

  private pushActivity(title: string, type: ActivityType) {
    const now = Date.now();
    const entry: ActivityFeed = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      title,
      time: 'Just now',
      type,
      sessionId: undefined,
      timestampMs: now
    };
    this.activities = [entry, ...this.activities].slice(0, MAX_FEED_ITEMS);
  }


  private relativeTime(ts: number): string {
    const mins = Math.floor((Date.now() - ts) / 60_000);
    if (mins < 1)  return 'Just now';
    if (mins === 1) return '1 minute ago';
    if (mins < 60) return `${mins} minutes ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs === 1 ? '1 hour ago' : `${hrs} hours ago`;
    const days = Math.floor(hrs / 24);
    return days === 1 ? '1 day ago' : `${days} days ago`;
  }

  // ─── Modal ─────────────────────────────────────────────────────────────────

  async viewTourDetails(tour: TourActivity) {
    const hydratedTour = await this.hydrateTourDetails(tour);
    this.selectedTour = {
      sessionId: hydratedTour.id,
      sessionStatus: hydratedTour.status,
      rawSessionStatus: hydratedTour.rawStatus,
      cancelReason: hydratedTour.cancelReason,
      name: hydratedTour.tourists[0]?.name || 'Tourist',
      email: hydratedTour.tourists[0]?.email || '',
      tourTypeName: hydratedTour.tourTypeName || '—',
      destinations: hydratedTour.destination || '—',
      destination: hydratedTour.destination || '—',
      tourDate: hydratedTour.tourDate,
      guideName: hydratedTour.guide,
      tourists: hydratedTour.tourists.length,
      touristList: hydratedTour.tourists,
    };
    this.showTouristModal = true;
  }

  closeModal() {
    this.showTouristModal = false;
    this.selectedTour    = null;
  }

  async cancelSelectedSession() {
    if (!this.selectedTour || !this.canUpdateSession) return;
    if (this.selectedTour.rawSessionStatus === 'Cancelled' || this.selectedTour.rawSessionStatus === 'ended') return;
    if (!confirm('Cancel this tour session? This action cannot be undone.')) return;

    const sessionId = this.selectedTour.sessionId;
    this.isLoading = true;
    try {
      const functions = getFunctions(firebaseApp, 'us-central1');
      const cancelSession = httpsCallable(functions, 'cancelSessionByAdmin');
      await cancelSession({ sessionId, reason: 'Cancelled by admin from monitoring' });

      this.closeModal();
    } catch (err) {
      console.error('Failed to cancel session:', err);
      window.alert('Failed to cancel the session. Please try again.');
    } finally {
      this.isLoading = false;
    }
  }

  // ─── Report generation (real .xlsx via SheetJS) ────────────────────────────

  /**
   * Builds a formatted, multi-sheet Excel workbook:
   *   Summary            — headline stats as of generation time
   *   Current Tours      — one row per tour, same shape as the on-screen table
   *   Live Activity Feed  — the diffed activity events
   */
  generateReport() {
    this.isGeneratingReport = true;

    // Yield to the UI so the "Generating…" state actually paints before the
    // (synchronous) workbook build/download runs.
    setTimeout(() => {
      try {
        const generatedAt = new Date().toLocaleString();

        const summaryRows = [
          ['MONITOR REAL-TIME ACTIVITY REPORT'],
          [`Generated: ${generatedAt}`],
          [],
          ['Metric', 'Value'],
          ['Active Tours Now', this.getActiveCount()],
          ['Tourists On-site', this.getTotalTourists()],
          ['Completed Tours', this.getCompletedCount()],
          ['Live Activity Events', this.activities.length],
        ];

        const toursRows = [
          ['Tour ID', 'Destination', 'Tour Guide', 'Status', 'Tourists'],
          ...this.currentTours.map(t => [t.id, t.destination, t.guide, t.status, t.tourists.length]),
        ];

        const touristRows: any[][] = [
          ['Tour ID', 'Destination', 'Tour Guide', 'Status', 'Full Name', 'Age', 'Birth Month', 'Gender', 'Email', 'Address', 'Nationality', 'Religion'],
          ...this.currentTours.reduce((rows, t) => {
            if (t.tourists.length === 0) {
              rows.push([t.id, t.destination, t.guide, t.status, '', '', '', '', '', '', '', '']);
              return rows;
            }

            t.tourists.forEach((tr) => {
              rows.push([
                t.id,
                t.destination,
                t.guide,
                t.status,
                tr.name || '',
                tr.age || '',
                tr.birthMonth || '',
                tr.gender || '',
                tr.email || '',
                tr.address || '',
                tr.nationality || '',
                tr.religion || '',
              ]);
            });

            return rows;
          }, [] as any[][]),
        ];

        const feedRows = [
          ['Event', 'Time', 'Type', 'Session ID'],
          ...this.activities.map(a => [a.title, a.time, a.type, a.sessionId || '']),
        ];

        const wb = XLSX.utils.book_new();

        const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
        wsSummary['!cols'] = [{ wch: 28 }, { wch: 20 }];
        XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

        const wsTours = XLSX.utils.aoa_to_sheet(toursRows);
        wsTours['!cols'] = [{ wch: 14 }, { wch: 22 }, { wch: 20 }, { wch: 12 }, { wch: 10 }];
        XLSX.utils.book_append_sheet(wb, wsTours, 'Current Tours');

        const wsTourists = XLSX.utils.aoa_to_sheet(touristRows);
        wsTourists['!cols'] = [
          { wch: 14 }, { wch: 22 }, { wch: 20 }, { wch: 12 }, { wch: 18 }, { wch: 8 },
          { wch: 14 }, { wch: 12 }, { wch: 26 }, { wch: 28 }, { wch: 16 }, { wch: 14 }
        ];
        XLSX.utils.book_append_sheet(wb, wsTourists, 'Tourist Details');

        const wsFeed = XLSX.utils.aoa_to_sheet(feedRows);
        wsFeed['!cols'] = [{ wch: 45 }, { wch: 18 }, { wch: 14 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, wsFeed, 'Live Activity Feed');

        XLSX.writeFile(wb, `activity_report_${new Date().toISOString().split('T')[0]}.xlsx`);
      } catch (err) {
        console.error('Failed to generate Excel report:', err);
        this.overlay.show('Failed to generate report. Please try again.', 'Error');
      } finally {
        this.isGeneratingReport = false;
      }
    }, 400);
  }

  /**
   * Quick raw-data export — one sheet per dataset, no title/summary formatting.
   * Useful for pulling the underlying data straight into another tool.
   */
  exportData() {
    try {
      const wb = XLSX.utils.book_new();

      const toursSheet = XLSX.utils.json_to_sheet(
        this.currentTours.map(t => ({
          'Tour ID': t.id,
          Destination: t.destination,
          'Tour Guide': t.guide,
          Status: t.status,
          Tourists: t.tourists.length,
        }))
      );
      XLSX.utils.book_append_sheet(wb, toursSheet, 'Current Tours');

      const touristDetailSheet = XLSX.utils.json_to_sheet(
        this.currentTours.reduce((rows, t) => {
          if (t.tourists.length === 0) {
            rows.push({
              'Tour ID': t.id,
              Destination: t.destination,
              'Tour Guide': t.guide,
              Status: t.status,
              'Full Name': '',
              Age: '',
              'Birth Month': '',
              Gender: '',
              Email: '',
              Address: '',
              Nationality: '',
              Religion: '',
            });
            return rows;
          }

          t.tourists.forEach((tr) => {
            rows.push({
              'Tour ID': t.id,
              Destination: t.destination,
              'Tour Guide': t.guide,
              Status: t.status,
              'Full Name': tr.name || '',
              Age: tr.age != null ? String(tr.age) : '',
              'Birth Month': tr.birthMonth || '',
              Gender: tr.gender || '',
              Email: tr.email || '',
              Address: tr.address || '',
              Nationality: tr.nationality || '',
              Religion: tr.religion || '',
            });
          });

          return rows;
        }, [] as Record<string, string>[])
      );
      XLSX.utils.book_append_sheet(wb, touristDetailSheet, 'Tourist Details');

      const feedSheet = XLSX.utils.json_to_sheet(
        this.activities.map(a => ({
          Event: a.title,
          Type: TYPE_META[a.type].label,
          'Session ID': a.sessionId || '',
          Time: a.time,
        }))
      );
      XLSX.utils.book_append_sheet(wb, feedSheet, 'Activity Log');

      XLSX.writeFile(wb, `activity_data_${new Date().toISOString().split('T')[0]}.xlsx`);
    } catch (err) {
      console.error('Failed to export data:', err);
      this.overlay.show('Failed to export data. Please try again.', 'Error');
    }
  }

  logout() { this.authService.logout(); }
}