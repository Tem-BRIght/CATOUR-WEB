import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { StatsGridComponent, StatItem } from '../../shared/components/stats-grid/stats-grid.component';
import { FilterBarComponent } from '../../shared/components/filter-bar/filter-bar.component';
import { PaginationComponent } from '../../shared/components/pagination/pagination.component';
import { PageAccessibilityDirective } from '../../shared/directives/page-accessibility.directive';
import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';
import { FirebaseService } from '../../services/firebase.service';
import { normalizeTourTypeIds } from '../../utils/tour-type-utils';

// ─── Firebase imports for transactions ────────────────────────────────────
import { getFirestore, doc, runTransaction, collection, addDoc, updateDoc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { initializeApp, getApps } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { environment } from '../../../environments/environment';

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface Tourist {
  uid?: string;
  name: string;
  email: string;
  gender?: string;
  nationality?: string;
  religion?: string;
  dateOfBirth?: string;
  age?: number | string;
  birthMonth?: string;
  address?: string;
  status?: 'Joined' | 'Checked-In' | 'Reviewed' | 'Pending' | 'Cancelled';
  cancelReason?: string;
  joinedAt?: string;
  cancelledAt?: string;
  updatedAt?: string;
  createdAt?: string;
}

interface Session {
  id: string;
  guideId: string;
  touristName: string;
  email: string;
  guideName: string;
  destination: string;
  destinations: string;
  tourTypeName: string;
  tourTypeId?: string;
  tourDate: string;
  startTime: string;
  endTime: string;
  duration: string;
  tourists: number;
  checkedInCount: number;
  status: 'On-going' | 'Overtime' | 'Completed' | 'Cancelled';
  rawStatus?: 'pending' | 'active' | 'ended' | 'Cancelled';
  setId?: string;
  slotKey?: string;
  qrGeneratedAt?: string;
  cancelReason?: string;
  touristList?: Tourist[];
  createdAt?: string;
  touristUids?: string[];
  cancelledUids?: string[];
  checkedInUids?: string[];
}

interface TouristInfo {
  sessionId: string;
  sessionStatus: Session['status'];
  rawSessionStatus?: Session['rawStatus'];
  cancelReason?: string;
  checkedInUids: string[];
  name: string;
  email: string;
  tourTypeName: string;
  destinations: string;
  destination: string;
  tourDate: string;
  guideName: string;
  tourists: number;
  touristList: Tourist[];
}

// ─── NEW: Available slot from tourGuides ──────────────────────────────────
interface AvailableSlot {
  setId: string;
  slotId: string;
  guideId: string;
  guideName: string;
  tourTypeNames: string;
  date: string;
  startTime: string;
  endTime: string;
  duration: string;
  maxSpots: number;
  sessionCount: number;
  availableSpots: number;
  sessionId?: string;
  joinedTourists: number;
  joinedUserIds: string[];
  cancelledUserIds: string[];
  checkedInUids: string[];
  touristNames: string[];
  cancelledNames: string[];
}

interface TourTypeOption {
  id: string;
  name: string;
  destinationIds: string[];
}

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-tourguide',
  templateUrl: './tour-guide-page.html',
  styleUrls: ['./tour-guide-page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent, StatsGridComponent, FilterBarComponent, PaginationComponent, PageAccessibilityDirective]
})
export class TourGuidePage implements OnInit, OnDestroy {

  // Permission flags
  canUpdateSession = false;
  isSuperAdmin     = false;
  canDeleteSession = false;

  // UI states
  isLoading        = true;
  showTouristModal = false;
  selectedTourist: TouristInfo | null = null;
  showCancelModal = false;
  cancelSessionId: string | null = null;
  // Set when the modal is used to cancel a published slot that has no session
  // doc yet (cancelSlotSession) — null when cancelling a real session doc.
  cancelSlot: AvailableSlot | null = null;
  cancelReason = '';

  // Filters
  filterName   = '';
  filterDate   = '';
  filterStatus = 'All';

  // Pagination
  currentPage  = 1;
  itemsPerPage = 10;
  totalItems   = 0;

  // Data
  allSession:      Session[] = [];
  filteredSession: Session[] = [];

  // ─── NEW: Available slots ──────────────────────────────────────────────────
  availableSlots: AvailableSlot[] = [];
  allTourTypes: TourTypeOption[] = [];
  // id → display name for destinations, kept live by the destinations
  // subscription so the Tourist Information modal can show the full list.
  destinationNamesById = new Map<string, string>();
  showSlotSessionModal = false;
  selectedSlot: AvailableSlot | null = null;
  slotSessionForm = {
    touristName: '',
    touristEmail: ''
  };

  private SessionSub?: Subscription;
  private TourTypeSub?: Subscription;
  private DestinationSub?: Subscription;
  private statusRefreshInterval?: ReturnType<typeof setInterval>;
  private db: any; // Firestore instance
  private sessionLoadVersion = 0;
  private sessionSnapshotVersion = 0;
  private availabilityLoadVersion = 0;

  // ─── Collection path in Firestore ─────────────────────────────────────────
  private readonly COLLECTION = 'sessions';

  constructor(
    private authService:     AuthService,
    private firebaseService: FirebaseService,
    private overlay:         OverlayService
  ) {
    // Initialise Firestore
    const app = getApps().find(a => a.name === '[DEFAULT]')
      ?? initializeApp(environment.firebase);
    this.db = getFirestore(app);
  }

  // ─── Permissions ─────────────────────────────────────────────────────────

  setPermissions() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.canUpdateSession = this.authService.hasAccess({ table: 'session', action: 'update' });
    this.canDeleteSession = this.authService.hasAccess({ table: 'session', action: 'delete' });
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  ngOnInit() {
    this.setPermissions();
    this.resetFilters();
    this.loadSession();
    this.loadAvailableSlots(); // NEW
    this.statusRefreshInterval = setInterval(() => this.refreshSessionStatuses(), 60_000);
  }

  ionViewWillEnter() {
    this.resetFilters();
    this.loadSession();
    this.loadAvailableSlots(); // NEW
  }

  ngOnDestroy() {
    this.SessionSub?.unsubscribe();
    this.TourTypeSub?.unsubscribe();
    this.DestinationSub?.unsubscribe();
    if (this.statusRefreshInterval) clearInterval(this.statusRefreshInterval);
  }

  // ─── Firestore ─────────────────────────────────────────────────────────────

  /**
   * Load the sessions collection from Firestore and keep the list in sync.
   */
  loadSession() {
    this.isLoading = true;
    const loadVersion = ++this.sessionLoadVersion;

    // Tear down any previous subscription before creating a new one to
    // avoid leaking multiple listeners when this method is called
    // repeatedly (ngOnInit, ionViewWillEnter, manual refresh button, etc.).
    this.SessionSub?.unsubscribe();
    this.SessionSub = undefined;

    // The initial onSnapshot event also provides the first dataset, so a
    // separate full getData() request would duplicate the read.
    this.SessionSub = this.firebaseService
      .listenToCollectionQuery(this.COLLECTION, { maxItems: 500 })
      .subscribe({
        next: async (data: Record<string, any> | null) => {
          const snapshotVersion = ++this.sessionSnapshotVersion;
          const feedbackSnapshot = await getDocs(collection(this.db, 'feedback'));
          if (loadVersion !== this.sessionLoadVersion || snapshotVersion !== this.sessionSnapshotVersion) return;
          const reviewedKeys = new Set(feedbackSnapshot.docs.map((feedbackDoc) => {
            const feedback = feedbackDoc.data() as any;
            return `${feedback.sessionId}_${feedback.touristId}`;
          }));
          if (!data) {
            this.allSession = [];
          } else {
            this.allSession = Object.keys(data).map((key) => {
              const raw = data[key];
              return this.mapSession({ ...raw, id: key }, reviewedKeys);
            })
              .filter((session) => !session.setId || !!session.qrGeneratedAt)
              .sort((a, b) => this.compareSession(a, b));
          }

          this.applyFilters();
          this.isLoading = false;
          void this.loadAvailableSlots();
        },
        error: (err: any) => {
          console.error('Failed to listen for Session updates:', err);
          this.isLoading = false;
        }
      });
  }

  /** Map raw Firestore data to the Session interface. */
  private mapSession(raw: any, reviewedKeys = new Set<string>()): Session {
    const rawTourists = Array.isArray(raw.tourists)
      ? raw.tourists
      : Array.isArray(raw.touristList) ? raw.touristList : [];

    const getLatestTouristEntry = (items: any[] = []) => items.reduce((latest: any, current: any) => {
      if (!latest) return current;
      const latestTime = latest.joinedAt || latest.cancelledAt || latest.updatedAt || latest.createdAt || '';
      const currentTime = current.joinedAt || current.cancelledAt || current.updatedAt || current.createdAt || '';
      if (!latestTime && currentTime) return current;
      if (!currentTime) return latest;
      return new Date(currentTime).getTime() >= new Date(latestTime).getTime() ? current : latest;
    }, items[0]);

    const latestEntryByUid = new Map<string, any>();
    rawTourists.forEach((tourist: any) => {
      const uid = typeof tourist?.uid === 'string' ? tourist.uid : '';
      if (!uid) return;

      const matching = rawTourists.filter((item: any) => item.uid === uid);
      const latest = getLatestTouristEntry(matching) || tourist;
      latestEntryByUid.set(uid, latest);
    });

    // Latest roster entry wins. A tourist who cancels then re-joins has BOTH
    // a Cancelled and a newer Joined entry (the app appends on re-join), and
    // legacy cancelled-uid arrays keep listing their uid. Those arrays are
    // metadata only — they must never override an active latest entry
    // (same rule as the tourist app's sessionService).
    const cancelledUidSet = new Set<string>(this.getEffectiveCancelledUids(rawTourists, [
      raw.cancelledUids,
      raw.cancelledUserIds,
    ]));

    // One row per tourist: the LATEST entry (the stale Cancelled row stays in
    // the roster next to the fresh Joined one after a re-join).
    const seenRosterUids = new Set<string>();
    const touristEntries: Tourist[] = rawTourists
      .filter((t: any) => {
        const entryUid = typeof t?.uid === 'string' ? t.uid : '';
        if (!entryUid) return true;
        if (seenRosterUids.has(entryUid)) return false;
        seenRosterUids.add(entryUid);
        return true;
      })
      .map((t: any) => {
        const entryUid = typeof t?.uid === 'string' ? t.uid : '';
        return (entryUid ? latestEntryByUid.get(entryUid) : null) || t;
      })
      .map((t: any) => {
      const uid = typeof t?.uid === 'string' ? t.uid : '';
      const latestEntry = uid ? (latestEntryByUid.get(uid) || t) : t;
      const latestStatus = latestEntry?.status || 'Pending';
      const isCancelled = latestStatus === 'Cancelled' || cancelledUidSet.has(uid);

      // Handle name that might be an object or string
      let touristName = '';
      if (typeof t.name === 'string') {
        touristName = t.name;
      } else if (t.name && typeof t.name === 'object') {
        touristName = [t.name.firstname || t.name.firstName, t.name.surname || t.name.lastName]
          .filter(Boolean)
          .join(' ');
      }
      if (!touristName) {
        touristName = (t.firstname && t.surname ? `${t.firstname} ${t.surname}` : (t.firstName && t.lastName ? `${t.firstName} ${t.lastName}` : (t.firstname || t.surname || t.firstName || t.lastName || '')));
      }
      
      return {
        uid: t.uid ?? '',
        name: touristName,
        email: t.email ?? '',
        gender: t.gender ?? '',
        nationality: t.nationality ?? '',
        religion: t.religion ?? '',
        dateOfBirth: t.dateOfBirth ?? '',
        age: t.age ?? '',
        birthMonth: t.birthMonth ?? '',
        address: t.address ?? '',
        status: isCancelled
          ? 'Cancelled'
          : (t.status === 'Checked-In' ? 'Checked-In' : (t.status === 'Joined' ? 'Joined' : (reviewedKeys.has(`${raw.id}_${t.uid}`) ? 'Reviewed' : 'Pending'))),
        cancelReason: t.cancelReason ?? (isCancelled ? (raw.cancelReason || 'Cancelled by tourist') : ''),
        cancelledAt: t.cancelledAt ?? '',
      };
    });
    const activeTouristEntries = touristEntries.filter((tourist) => tourist.status !== 'Cancelled');

    // Real session docs also have no `tourDate` field — only `startTime`
    // (an ISO string). Without this fallback the Tour Date column is blank
    // for every row created by the normal QR/booking flow.
    const tourDate = raw.tourDate
      ?? (raw.startTime
        ? new Date(raw.startTime).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '');
    const destinations = this.formatDestinationNames(
      raw.destinations ?? raw.destinationNames ?? raw.itinerary ?? raw.destinationName ?? raw.destination
    );

    return {
      id:          raw.id          ?? '',
      guideId:     raw.guideId     ?? '',
      touristName: raw.touristName ?? raw.name ?? touristEntries[0]?.name ?? '',
      email:       raw.email       ?? touristEntries[0]?.email ?? '',
      guideName:   raw.guideName   ?? '',
      destination: destinations,
      destinations,
      tourTypeName: raw.tourTypeName ?? raw.tourType ?? '',
      tourTypeId: raw.tourTypeId ?? '',
      tourDate,
      startTime:    raw.startTime ?? '',
      endTime:      raw.endTime ?? '',
      duration:     this.formatDuration(raw.startTime, raw.endTime),
      // When a roster exists it is the source of truth (it already excludes
      // Cancelled entries). Only fall back to the uid lists when the roster
      // is absent (partial-sync sessions) — otherwise a fully-cancelled
      // roster would fall through to the uid list and over-count.
      tourists:    rawTourists.length > 0
        ? activeTouristEntries.length
        : (Array.isArray(raw.touristUids)
          ? raw.touristUids.filter((uid: string) => !cancelledUidSet.has(uid)).length
          : 0)
          || (typeof raw.tourists === 'number' ? Math.max(0, raw.tourists - cancelledUidSet.size) : 0),
      // Actual attendance: tourists whose latest registration is Checked-In.
      // Falls back to checkedInUids when the roster is unavailable.
      checkedInCount: touristEntries.length > 0
        ? touristEntries.filter((tourist) => tourist.status === 'Checked-In').length
        : (Array.isArray(raw.checkedInUids) ? raw.checkedInUids.length : 0),
      status:      this.mapSessionStatus(raw.status, raw.endTime),
      rawStatus:   raw.status,
      setId:       raw.setId ?? '',
      slotKey:     raw.slotKey ?? '',
      qrGeneratedAt: raw.qrGeneratedAt ?? '',
      cancelReason: raw.cancelReason ?? '',
      touristList: touristEntries,
      createdAt:   raw.createdAt ?? '',
      touristUids: Array.isArray(raw.touristUids) ? raw.touristUids : [],
      cancelledUids: [...cancelledUidSet],
      checkedInUids: Array.isArray(raw.checkedInUids) ? raw.checkedInUids : [],
    };
  }

  private formatDestinationNames(value: unknown): string {
    const values = Array.isArray(value) ? value : [value];
    const names = values
      .map((item: any) => typeof item === 'object' && item !== null
        ? item.name ?? item.title ?? item.destinationName ?? item.id
        : item)
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
    return [...new Set(names)].join(', ');
  }

  /**
   * Real session docs store status as 'pending' | 'active' | 'ended'
   * (see sessionService.ts). cancelSession() below writes 'Cancelled'
   * directly onto the same field. The table's badge classes and status
   * filter only know 'On-going' | 'Completed' | 'Cancelled', so raw values
   * must be translated — otherwise the status text shows the raw lowercase
   * value and the colored badge/filter never match anything.
   */
  private mapSessionStatus(raw: string | undefined, endTime?: string): 'On-going' | 'Overtime' | 'Completed' | 'Cancelled' {
    if (raw === 'Cancelled') return 'Cancelled';
    if (raw === 'ended') return 'Completed';
    const endMs = endTime ? new Date(endTime).getTime() : NaN;
    if (Number.isFinite(endMs)) {
      const elapsed = Date.now() - endMs;
      if (elapsed >= 2 * 60 * 60 * 1000) return 'Cancelled';
      if (elapsed > 0) return 'Overtime';
    }
    return 'On-going'; // 'pending' | 'active' | anything else/missing
  }

  private refreshSessionStatuses(): void {
    if (!this.allSession.length) return;
    this.allSession = this.allSession.map((session) => ({
      ...session,
      status: this.mapSessionStatus(session.rawStatus, session.endTime),
    }));
    this.applyFilters();
  }

  private compareSession(a: Session, b: Session): number {
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (aTime !== bTime) return bTime - aTime; // Newest first
    return b.tourDate.localeCompare(a.tourDate);
  }

  // ─── NEW: Load available slots from tourGuides ────────────────────────────

  async loadAvailableSlots() {
    const loadVersion = ++this.availabilityLoadVersion;
    try {
      const slots = await this.loadSessionSetSlots();
      if (loadVersion !== this.availabilityLoadVersion) return;
      this.availableSlots = slots;
      return;
      /*
      // Load tour types if not already loaded
      if (this.allTourTypes.length === 0) {
        await this.loadTourTypes();
      }

      const data = await this.firebaseService.getData('tourGuides');
      if (!data) {
        this.availableSlots = [];
        return;
      }
      const sessionSnapshot = await getDocs(collection(this.db, this.COLLECTION));
      const assignedSessions = sessionSnapshot.docs.map((sessionDoc) =>
        this.mapSession({ id: sessionDoc.id, ...sessionDoc.data() })
      );
      console.log('=== DEBUG: ALL SESSIONS ===');
      console.log('Total sessions:', assignedSessions.length);
      assignedSessions.forEach(s => {
        console.log(`  ID: ${s.id}, Guide: ${s.guideId}, StartTime: ${s.startTime}, Tourists: ${s.touristList?.length || 0}`);
      });
      const today = new Date().toISOString().slice(0, 10);
      const slots: AvailableSlot[] = [];

      Object.keys(data).forEach((guideId) => {
        const guide = data[guideId];
        const slotsArray = guide.availabilitySlots || [];
        slotsArray.forEach((slot: any, index: number) => {
          if (slot.date >= today) {
            const session = slot.sessionCount || 0;
            const max = slot.maxSpots || 10;
            
            // Prefer the direct sessionId link created when the guide generates QR.
            // The slotKey match below is the exact deterministic fallback for legacy
            // slots that were created before the sessionId sync was introduced.
            let slotSession = slot.sessionId
              ? assignedSessions.find((s) => s.id === slot.sessionId)
              : null;

            if (!slotSession) {
              const expectedSlotKey = `${guideId}::${slot.date}::${slot.startTime}`.trim().toLowerCase();
              slotSession = assignedSessions.find((item) => {
                if (item.guideId !== guideId || item.rawStatus === 'Cancelled') return false;
                return (item as any).slotKey?.toLowerCase() === expectedSlotKey;
              });
            }
            
            // Debug logging
            if (slot.date === new Date().toISOString().slice(0, 10) || slot.joinedTourists > 0) {
              console.log(`[Slot ${slot.date} ${slot.startTime}] Guide: ${slot.guideName}`, {
                slotHasSessionId: !!slot.sessionId,
                sessionFound: !!slotSession,
                sessionId: slotSession?.id,
                tourists: slotSession?.touristList?.length || 0,
              });
            }
            
            const tourTypeIds = this.resolveGuideTourTypeIds(guide);
            const tourTypeNames = tourTypeIds
              .map((id: string) => this.allTourTypes.find(t => t.id === id)?.name || id)
              .join(', ') || String(
                guide.tourTypeName || guide.tourTypeNames || guide.tourType || 'Unknown'
              );
            const joinedUserIds = Array.isArray(slot.joinedUserIds) ? slot.joinedUserIds : [];
            const slotCancelledUserIds = Array.isArray(slot.cancelledUids)
              ? slot.cancelledUids
              : Array.isArray(slot.cancelledUserIds)
                ? slot.cancelledUserIds
                : [];
            const activeTourists = (slotSession?.touristList ?? [])
              .filter((tourist: any) => tourist.status !== 'Cancelled').length;
            const joinedTourists = slotSession
              ? activeTourists
              : Number(slot.sessionCount || joinedUserIds.length || 0);
            const cancelledUserIds = Array.isArray(slotSession?.cancelledUids)
              ? slotSession.cancelledUids
              : slotCancelledUserIds.length > 0
                ? slotCancelledUserIds
                : (slotSession?.touristList ?? [])
                    .filter((t: any) => t.status === 'Cancelled')
                    .map((t: any) => t.uid)
                    .filter((uid: string) => !!uid);
            const checkedInUids = Array.isArray(slotSession?.checkedInUids)
              ? slotSession.checkedInUids
              : (slotSession?.touristList ?? [])
                  .filter((t: any) => t.status === 'Checked-In')
                  .map((t: any) => t.uid)
                  .filter((uid: string) => !!uid);
            const touristNames = slotSession
              ? (slotSession.touristList ?? [])
                  .map((t: any) => t.name)
                  .filter((name: string | undefined) => !!name && String(name).trim().length > 0)
              : joinedTourists > 0
                ? ['[Session data not synced yet]']
                : [];
            const cancelledNames = (slotSession?.touristList ?? [])
              .filter((t: any) => t.status === 'Cancelled')
              .map((t: any) => t.name)
              .filter((name: string | undefined) => !!name && String(name).trim().length > 0)
              .concat((slotCancelledUserIds.length > 0 ? slotCancelledUserIds : [])
                .map((uid: string) => uid)
                .filter(Boolean));

            slots.push({
              guideId,
              guideName: `${guide.firstName || ''} ${guide.lastName || ''}`.trim() || 'Unknown Guide',
              tourTypeNames,
              date: slot.date,
              startTime: slot.startTime,
              endTime: slot.endTime,
                              duration: this.formatDuration(`${slot.date}T${slot.startTime}:00`, `${slot.date}T${slot.endTime}:00`),
              maxSpots: max,
              sessionCount: session,
              availableSpots: Math.max(0, max - joinedTourists),
              slotIndex: index,
              sessionId: slotSession?.id,
              joinedTourists,
              joinedUserIds,
              cancelledUserIds,
              checkedInUids,
              touristNames,
              cancelledNames,
            });
          }
        });
      });

      // Sort by date then time
      slots.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.startTime.localeCompare(b.startTime);
      });

      // Filter out slots that already have a session (locked by guide generating QR)
      // These slots appear in the Sessions table above, not in Available Slots
      this.availableSlots = slots.filter(s => !s.sessionId); */
    } catch (err) {
      console.error('Failed to load available slots:', err);
      this.availableSlots = [];
    }
  }

  /**
   * Uids whose *latest* roster entry is 'Cancelled'. A tourist who cancels
   * from the app may only have their roster entry flipped to 'Cancelled' —
   * the slot/session cancelled-uid arrays are never updated — so the roster
   * is a cancellation source too. Uses latest-entry-per-uid so a tourist
   * who cancels and then re-joins (latest entry 'Joined') is not excluded.
   */
  private getRosterCancelledUids(tourists: unknown): string[] {
    if (!Array.isArray(tourists)) return [];
    const latestByUid = new Map<string, any>();
    tourists.forEach((tourist: any) => {
      const uid = typeof tourist?.uid === 'string' ? tourist.uid : '';
      if (!uid) return;
      const prev = latestByUid.get(uid);
      const prevTime = prev ? String(prev.joinedAt || prev.cancelledAt || prev.updatedAt || prev.createdAt || '') : '';
      const time = String(tourist.joinedAt || tourist.cancelledAt || tourist.updatedAt || tourist.createdAt || '');
      if (!prev) { latestByUid.set(uid, tourist); return; }
      if (!prevTime && time) { latestByUid.set(uid, tourist); return; }
      if (!time) return; // keep the earlier entry
      if (new Date(time).getTime() >= new Date(prevTime).getTime()) latestByUid.set(uid, tourist);
    });
    return [...latestByUid.entries()]
      .filter(([, tourist]) => tourist?.status === 'Cancelled')
      .map(([uid]) => uid);
  }

  /**
   * Effective cancelled uids for a roster: uids whose LATEST roster entry is
   * 'Cancelled', plus legacy cancelled-uid array entries — but only for uids
   * with no active latest roster entry. A tourist who cancelled and then
   * re-joined has a fresh 'Joined' entry, and the stale array entry (the app
   * keeps cancelledUids as metadata) must never override it.
   */
  private getEffectiveCancelledUids(tourists: unknown, cancelledUidArrays: unknown[]): string[] {
    const rosterCancelled = new Set<string>(this.getRosterCancelledUids(tourists));
    const activeRosterUids = new Set<string>();
    if (Array.isArray(tourists)) {
      tourists.forEach((tourist: any) => {
        const uid = typeof tourist?.uid === 'string' ? tourist.uid : '';
        if (!uid || rosterCancelled.has(uid)) return;
        activeRosterUids.add(uid);
      });
    }
    const effective = new Set<string>(rosterCancelled);
    (Array.isArray(cancelledUidArrays) ? cancelledUidArrays : []).forEach((uids) => {
      if (!Array.isArray(uids)) return;
      (uids as unknown[]).forEach((value) => {
        const uid = typeof value === 'string' ? value : String(value ?? '');
        if (uid && !activeRosterUids.has(uid)) effective.add(uid);
      });
    });
    return [...effective];
  }

  private async loadSessionSetSlots(): Promise<AvailableSlot[]> {
    const [setsSnap, sessionsSnap] = await Promise.all([
      getDocs(query(collection(this.db, 'tourSessionSets'), where('status', '==', 'published'))),
      getDocs(collection(this.db, this.COLLECTION)),
    ]);
    const sessions = new Map(sessionsSnap.docs.map((sessionDoc) => [sessionDoc.id, sessionDoc.data() as any]));
    const result: AvailableSlot[] = [];

    await Promise.all(setsSnap.docs.map(async (setDoc) => {
      const set = setDoc.data() as any;
      const slotsSnap = await getDocs(collection(this.db, 'tourSessionSets', setDoc.id, 'slots'));
      slotsSnap.docs.forEach((slotDoc) => {
        const slot = slotDoc.data() as any;
        if (!slot.date || slot.date < new Date().toISOString().slice(0, 10)) return;
        const sessionEntry = Array.from(sessions.entries()).find(([, sessionData]) =>
          String(sessionData.setId || '') === setDoc.id &&
          String(sessionData.slotId || '') === slotDoc.id
        );
        const legacySessionId = `set-${setDoc.id}-${slotDoc.id}`;
        const sessionId = sessionEntry?.[0] || legacySessionId;
        const session = sessionEntry?.[1] || sessions.get(legacySessionId);
        if (session?.qrGeneratedAt) return;
        const tourists = Array.isArray(session?.tourists) ? session.tourists : [];
        const rosterCancelledUids = this.getRosterCancelledUids(tourists);
        // Latest roster entry wins: a tourist who cancelled and re-joined has
        // a fresh Joined entry, so stale slot/session cancelled-uid arrays
        // must not exclude them again. Array uids still count as cancelled
        // when the tourist has no active roster entry (metadata-only
        // cancellations, partial-sync rosters).
        const cancelledUids = new Set<string>(this.getEffectiveCancelledUids(tourists, [
          slot?.cancelledUids,
          slot?.cancelledUserIds,
          session?.cancelledUids,
          session?.cancelledUserIds,
        ]));
        const joinedUserIds = (Array.isArray(slot.joinedUserIds) ? slot.joinedUserIds : [])
          .filter((uid: string) => !cancelledUids.has(uid));
        const activeTourists = tourists.filter((tourist: any) =>
          tourist.status !== 'Cancelled' && !cancelledUids.has(String(tourist.uid || ''))
        );
        const activeUids = (Array.isArray(session?.touristUids) ? session.touristUids : [])
          .filter((uid: string) => !cancelledUids.has(uid));
        // Roster may be empty in partial-sync states (e.g. the slot reservation
        // succeeded but the session roster write was rejected by rules) — fall
        // back to the session's uid list so Joined/Spots Left still reflect
        // the tourists who actually registered.
        const hasSessionRoster = tourists.length > 0 || Array.isArray(session?.touristUids);
        const joinedCount = hasSessionRoster
          ? Math.max(activeTourists.length, activeUids.length, joinedUserIds.length)
          : Math.max(0, Number(slot.bookedCount || 0) - cancelledUids.size);
        const maxSpots = Number(slot.maxSpots || 0);
        result.push({
          guideId: String(set.guideId || ''),
          guideName: String(set.guideName || 'Unknown Guide'),
          tourTypeNames: String(set.tourTypeName || 'Tour'),
          date: String(slot.date),
          startTime: String(slot.startTime || ''),
          endTime: String(slot.endTime || ''),
          duration: this.formatDuration(`${slot.date}T${slot.startTime}:00`, `${slot.date}T${slot.endTime}:00`),
          maxSpots,
          sessionCount: joinedCount,
          availableSpots: Math.max(0, maxSpots - joinedCount),
          setId: setDoc.id,
          slotId: slotDoc.id,
          sessionId,
          joinedTourists: joinedCount,
          joinedUserIds,
          cancelledUserIds: [...cancelledUids],
          checkedInUids: Array.isArray(session?.checkedInUids) ? session.checkedInUids : [],
          touristNames: activeTourists.map((tourist: any) => tourist.name).filter(Boolean)
            || (activeUids.length > 0 ? ['[Session data pending sync]'] : []),
          cancelledNames: tourists
            .filter((tourist: any) => rosterCancelledUids.includes(String(tourist?.uid || '')))
            .map((tourist: any) => tourist.name)
            .filter(Boolean),
        });
      });
    }));

    return result
      .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`))
      ;
  }

  // ─── Load tour types from Firestore ───────────────────────────────────────
  formatTime(value: string, includeSeconds = false): string {
    if (!value) return '—';
    const date = new Date(value.includes('T') ? value : `1970-01-01T${value}:00`);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  formatDuration(start: string, end: string): string {
    if (!start || !end) return '—';
    const minutes = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000));
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return hours > 0
      ? `${hours} hr${remainder ? ` ${remainder} min` : ''}`
      : `${remainder} min`;
  }

  private async loadTourTypes() {
    try {
      this.TourTypeSub?.unsubscribe();
      this.DestinationSub?.unsubscribe();
      let tourTypesData: Record<string, any> = {};
      let destinationsData: Record<string, any> = {};

      const rebuildTourTypes = () => {
        const destinationTypeIds = new Map<string, string[]>();
        Object.entries(destinationsData).forEach(([destinationId, destination]) => {
          const ids = normalizeTourTypeIds(destination?.tourTypeIds);
          ids.forEach(typeId => {
            const destinations = destinationTypeIds.get(typeId) || [];
            destinations.push(destinationId);
            destinationTypeIds.set(typeId, destinations);
          });
        });

        this.allTourTypes = Object.entries(tourTypesData).map(([id, tourType]) => ({
          id,
          name: tourType?.name || 'Unknown',
          destinationIds: Array.from(new Set([
            ...(Array.isArray(tourType?.destinations) ? tourType.destinations : []),
            ...(destinationTypeIds.get(id) || []),
          ])),
        }));
        this.destinationNamesById = new Map(
          Object.entries(destinationsData).map(([destinationId, destination]) => [
            destinationId,
            String((destination as any)?.title || (destination as any)?.name || ''),
          ]),
        );
        void this.loadAvailableSlots();
      };

      this.TourTypeSub = this.firebaseService.listenToData('tourTypes').subscribe({
        next: (data) => {
          tourTypesData = data || {};
          rebuildTourTypes();
        },
        error: (err) => console.error('Failed to listen for tour type updates:', err),
      });
      this.DestinationSub = this.firebaseService.listenToData('destinations').subscribe({
        next: (data) => {
          destinationsData = data || {};
          rebuildTourTypes();
        },
        error: (err) => console.error('Failed to listen for destination updates:', err),
      });
    } catch (err) {
      console.error('Failed to load tour types:', err);
      this.allTourTypes = [];
    }
  }

  private resolveGuideTourTypeIds(guide: any): string[] {
    const explicitIds = normalizeTourTypeIds(guide?.tourTypeIds);
    if (explicitIds.length > 0) return explicitIds;

    const assignedDestinationIds = Array.isArray(guide?.assignedDestinationIds)
      ? guide.assignedDestinationIds.map((id: unknown) => String(id))
      : [];
    if (guide?.assignedDestId) assignedDestinationIds.push(String(guide.assignedDestId));

    return this.allTourTypes
      .filter(type => type.destinationIds.some(id => assignedDestinationIds.includes(String(id))))
      .map(type => type.id);
  }

  // ─── Filters ───────────────────────────────────────────────────────────────

  applyFilters() {
    let filtered = [...this.allSession];

    if (this.filterName.trim()) {
      const term = this.filterName.toLowerCase().trim();
      filtered = filtered.filter(b =>
        b.guideName.toLowerCase().includes(term)
      );
    }

    if (this.filterDate.trim()) {
      const selected = new Date(this.filterDate);
      const selectedStr = selected.toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric'
      });
      filtered = filtered.filter(b => {
        const [month, day, year] = b.tourDate.replace(',', '').split(' ');
        return `${month} ${parseInt(day)}, ${year}` === selectedStr;
      });
    }

    if (this.filterStatus !== 'All') {
      filtered = filtered.filter(b => b.status === this.filterStatus);
    }

    this.filteredSession = filtered;
    this.totalItems       = filtered.length;
    this.currentPage      = 1;
  }

  resetFilters() {
    this.filterName   = '';
    this.filterDate   = '';
    this.filterStatus = 'All';
    this.applyFilters();
  }

  // ─── Modal: view tourist info (unchanged) ────────────────────────────────

  private resolveTouristName(touristName: string | undefined, userSnap: any, uid: string): string {
    const placeholderPattern = /^Tourist\s*\([^)]*\)$/i;
    const normalizeName = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
    const fallbackName = normalizeName(touristName);

    // 'Tourist' / 'Tourist (uid)' are placeholder labels injected by the
    // slot/uid fallbacks — never display them when a real profile name
    // exists. (The plain 'Tourist' form comes from joinedPlaceholders in
    // viewSlotSession; the parenthesized form is the older fallback format.)
    const isPlaceholder =
      fallbackName === 'Tourist' ||
      placeholderPattern.test(fallbackName) ||
      fallbackName === `Tourist (${uid})`;

    if (fallbackName && !isPlaceholder) {
      return fallbackName;
    }

    if (typeof userSnap?.name === 'string' && userSnap.name.trim()) {
      return userSnap.name.trim();
    }

    if (userSnap?.name && typeof userSnap.name === 'object') {
      const nameParts = [userSnap.name.firstname || userSnap.name.firstName, userSnap.name.surname || userSnap.name.lastName].filter(Boolean);
      if (nameParts.length) {
        return nameParts.join(' ');
      }
    }

    const directNameParts = [userSnap?.firstname || userSnap?.firstName, userSnap?.surname || userSnap?.lastName].filter(Boolean);
    if (directNameParts.length) {
      return directNameParts.join(' ');
    }

    if (typeof userSnap?.firstname === 'string' && userSnap.firstname.trim()) {
      return userSnap.firstname.trim();
    }

    if (typeof userSnap?.firstName === 'string' && userSnap.firstName.trim()) {
      return userSnap.firstName.trim();
    }

    return fallbackName && !isPlaceholder ? fallbackName : 'Tourist';
  }

  async viewTouristInfo(session: Session) {
    // Use the session that was passed in (which has touristList already mapped)
    // Only fall back to allSession if we need to check cached data
    const cachedSession = this.allSession.find(b => b.id === session.id);
    let touristList = session.touristList?.length ? session.touristList : (cachedSession?.touristList?.length ? cachedSession.touristList : []);

    if (!touristList.length) {
      const uids = Array.isArray(session.touristUids) ? session.touristUids : (Array.isArray(cachedSession?.touristUids) ? cachedSession.touristUids : []);
      touristList = uids.map((uid: string) => ({ uid, name: '', email: '', status: 'Pending' as const }));
    }

    const checkedInUids = Array.isArray(session.checkedInUids) ? session.checkedInUids : (Array.isArray(cachedSession?.checkedInUids) ? cachedSession.checkedInUids : []);
    const cancelledUids = Array.isArray(session.cancelledUids) ? session.cancelledUids : (Array.isArray(cachedSession?.cancelledUids) ? cachedSession.cancelledUids : []);

    const latestStatusByUid = new Map<string, string>();
    touristList.forEach((tourist) => {
      const uid = tourist.uid || '';
      if (!uid) return;
      const status = tourist.status || 'Pending';
      const time = tourist.joinedAt || tourist.cancelledAt || '';
      const current = latestStatusByUid.get(uid);
      if (!current || (!time && !!current) || (time && new Date(time).getTime() >= new Date((tourist.joinedAt || tourist.cancelledAt || '')).getTime())) {
        latestStatusByUid.set(uid, status);
      }
    });

    const getLatestTouristEntry = (items: any[] = []) => items.reduce((latest: any, current: any) => {
      if (!latest) return current;
      const latestTime = latest.joinedAt || latest.cancelledAt || '';
      const currentTime = current.joinedAt || current.cancelledAt || '';
      if (!latestTime && currentTime) return current;
      if (!currentTime) return latest;
      return new Date(currentTime).getTime() >= new Date(latestTime).getTime() ? current : latest;
    }, items[0]);

    const latestEntryByUid = new Map<string, any>();
    touristList.forEach((tourist) => {
      const uid = tourist.uid || '';
      if (!uid) return;
      const current = latestEntryByUid.get(uid);
      const next = current ? getLatestTouristEntry([current, tourist]) : tourist;
      latestEntryByUid.set(uid, next);
    });

    const hydratedTouristList = await Promise.all(touristList.map(async (tourist) => {
      const uid = tourist.uid || '';
      const isCheckedIn = uid ? checkedInUids.includes(uid) : false;
      const latestEntry = uid ? (touristList.filter((item) => item.uid === uid).reduce((latest: any, current: any) => {
        if (!latest) return current;
        const latestTime = latest.joinedAt || latest.cancelledAt || latest.updatedAt || '';
        const currentTime = current.joinedAt || current.cancelledAt || current.updatedAt || '';
        if (!latestTime && currentTime) return current;
        if (!currentTime) return latest;
        return new Date(currentTime).getTime() >= new Date(latestTime).getTime() ? current : latest;
      }, touristList.find((item) => item.uid === uid) || tourist)) : tourist;
      const latestStatus = latestEntry?.status || 'Pending';
      const isCancelled = latestStatus === 'Cancelled';
      const status = isCancelled ? 'Cancelled' : isCheckedIn ? 'Checked-In' : latestStatus || 'Pending';

      if (!uid) {
        return { ...tourist, status };
      }

      try {
        const userSnap = await this.firebaseService.getData(`users/${uid}`);
        if (!userSnap || typeof userSnap !== 'object') return { ...tourist, status };

        const fullName = this.resolveTouristName(tourist.name, userSnap, uid);

        // Compute age from dateOfBirth if not stored
        const dob = userSnap.dateOfBirth || tourist.dateOfBirth || '';
        let computedAge = userSnap.age || tourist.age || '';
        if (!computedAge && dob) {
          const today = new Date();
          const birthDate = new Date(`${dob}T00:00:00`);
          if (!Number.isNaN(birthDate.getTime())) {
            let age = today.getFullYear() - birthDate.getFullYear();
            if (today.getMonth() < birthDate.getMonth() ||
              (today.getMonth() === birthDate.getMonth() && today.getDate() < birthDate.getDate())) {
              age--;
            }
            computedAge = age > 0 ? String(age) : '';
          }
        }

        const birthMonth = dob
          ? new Date(`${dob}T00:00:00`).toLocaleString('en-US', { month: 'long' })
          : tourist.birthMonth || '';

        return {
          ...tourist,
          name: fullName,
          email: userSnap.email || tourist.email || '',
          gender: userSnap.gender || tourist.gender || '',
          nationality: userSnap.nationality || tourist.nationality || '',
          religion: userSnap.religion || tourist.religion || '',
          address: userSnap.address || tourist.address || '',
          dateOfBirth: dob,
          age: computedAge,
          birthMonth,
          status,
        };
      } catch (err) {
        console.warn('Failed to hydrate tourist profile details:', err);
        return { ...tourist, status };
      }
    }));

    const visibleNames = hydratedTouristList
      .map((tourist) => tourist.name)
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);

    // Resolve the FULL destination list for the session's tour type — the
    // session doc only carries the first destination's name, so without this
    // the modal shows a single stop instead of every stop on the tour.
    let destinationsLabel = session.destinations || session.destination || '—';
    if (session.tourTypeId) {
      const tourType = this.allTourTypes.find((type) => type.id === session.tourTypeId);
      const destinationIds = tourType?.destinationIds || [];
      if (destinationIds.length > 0) {
        const destinationNames = destinationIds
          .slice(0, 20)
          .map((id) => this.destinationNamesById.get(id) || '')
          .filter(Boolean);
        if (destinationNames.length > 0) {
          destinationsLabel = destinationNames.join(', ');
        }
      }
    }

    this.selectedTourist = {
      sessionId: session.id,
      sessionStatus: session.status,
      rawSessionStatus: session.rawStatus,
      cancelReason: session.cancelReason,
      checkedInUids,
      name: visibleNames[0] || 'Tourist',
      email: session.email,
      tourTypeName: session.tourTypeName || '—',
      destinations: destinationsLabel,
      destination: session.destination,
      tourDate: session.tourDate,
      guideName: session.guideName,
      // Count what is actually rendered: the roster when present, otherwise
      // the uid list the modal falls back to. session.tourists can be 0 while
      // touristUids is populated (partial-sync sessions), which made the
      // modal say "0 people" while showing rows.
      tourists: touristList.length > 0 ? touristList.length : session.tourists,
      touristList: hydratedTouristList
    };
    this.showTouristModal = true;
  }

  getSelectedTouristNames(): string {
    if (!this.selectedTourist?.touristList?.length) {
      return this.selectedTourist?.name || '—';
    }

    const names = this.selectedTourist.touristList
      .map((tourist) => tourist.name)
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);

    return names.length > 0 ? names.join(', ') : this.selectedTourist.name || '—';
  }

  getSlotJoinedNames(slot: AvailableSlot): string {
    const names = slot.touristNames || [];
    return names.length > 0 ? names.join(', ') : 'No tourists joined';
  }

  getSlotCancelledNames(slot: AvailableSlot): string {
    const names = slot.cancelledNames || [];
    return names.length > 0 ? names.join(', ') : 'No cancellations';
  }

  getSessionTouristNames(session: Session): string {
    const names = (session.touristList ?? [])
      .map((tourist) => tourist.name)
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
    return names.length > 0 ? names.join(', ') : session.touristName || '—';
  }

  getSessionTouristStatuses(session: Session): string {
    const list = session.touristList ?? [];
    if (list.length === 0) return '—';
    return list.map((t) => {
      const status = t.status || 'Pending';
      const name = t.name || 'Tourist';
      return `${name} (${status})`;
    }).join('; ');
  }

  closeModal() {
    this.showTouristModal = false;
    this.selectedTourist  = null;
  }

  async cancelSelectedSession() {
    if (!this.selectedTourist) return;
    this.cancelSession(this.selectedTourist.sessionId);
  }

  async viewSlotSession(slot: AvailableSlot) {
    // Try to find or fetch the session
    let session = this.allSession.find((item) => item.id === slot.sessionId);
    
    if (!session && slot.sessionId) {
      try {
        const snap = await getDoc(doc(this.db, 'sessions', slot.sessionId));
        if (snap.exists()) {
          session = this.mapSession({ id: snap.id, ...snap.data() });
        }
      } catch (err) {
        console.error('Failed to load session:', err);
      }
    }

    if (!session && slot.setId && slot.slotId) {
      const sessionSetId = `set-${slot.setId}-${slot.slotId}`;
      try {
        const snap = await getDoc(doc(this.db, 'sessions', sessionSetId));
        if (snap.exists()) {
          session = this.mapSession({ id: snap.id, ...snap.data() });
          console.log('[viewSlotSession] Found session-set session:', session.id);
        }
      } catch (err) {
        console.error('Failed to load session-set session:', err);
      }
    }

    if (!session) {
      console.warn('[viewSlotSession] No session found for slot:', { date: slot.date, time: slot.startTime, guide: slot.guideName, sessionId: slot.sessionId });
      // Legacy-only fallback for old slots that were created before sessionId
      // was written back onto the guide's availability slot. Prefer the
      // deterministic slotKey match; do not guess by ISO timestamps.
      try {
        const sessionSnap = await getDocs(collection(this.db, 'sessions'));
        const expectedSlotKey = `${slot.guideId}::${slot.date}::${slot.startTime}`.trim().toLowerCase();
        const matchedSessions = sessionSnap.docs
          .map((doc) => this.mapSession({ id: doc.id, ...doc.data() }))
          .filter((s) => {
            if (s.guideId !== slot.guideId || s.rawStatus === 'Cancelled') return false;
            return (s as any).slotKey?.toLowerCase() === expectedSlotKey;
          });

        if (matchedSessions.length > 0) {
          session = matchedSessions[0];
          console.log('[viewSlotSession] Found legacy session via slotKey:', session.id);
        }
      } catch (err) {
        console.error('Failed to search for session:', err);
      }
    }

    if (session) {
      // The slot is the source of truth for who registered. A session doc
      // can exist (e.g. QR generated before anyone joined) while the join's
      // roster sync to it failed — in that partial-sync state the slot still
      // has joinedUserIds but the session carries no tourist data. Merge the
      // slot joiners in so the modal always shows who actually joined.
      const hasTouristData =
        (Array.isArray(session.touristList) && session.touristList.length > 0) ||
        (Array.isArray(session.touristUids) && session.touristUids.length > 0);
      if (!hasTouristData && slot.joinedUserIds.length > 0) {
        session = {
          ...session,
          touristUids: slot.joinedUserIds,
          tourists: slot.joinedUserIds.length,
        };
      }
      await this.viewTouristInfo(session);
      return;
    }

    // If still no session, create a placeholder view from slot data
    console.log('[viewSlotSession] No session exists, showing slot data only');
    const joinedPlaceholders = slot.joinedUserIds.map((uid) => ({
      uid,
      name: 'Tourist',
      email: '',
      gender: '',
      nationality: '',
      religion: '',
      dateOfBirth: '',
      age: '',
      birthMonth: '',
      address: '',
      status: 'Joined' as const,
    }));
    const cancelledPlaceholders = (slot.cancelledUserIds ?? []).map((uid) => ({
      uid,
      name: 'Tourist',
      email: '',
      gender: '',
      nationality: '',
      religion: '',
      dateOfBirth: '',
      age: '',
      birthMonth: '',
      address: '',
      status: 'Cancelled' as const,
    }));

    const placeholderSession: Session = {
      id: 'placeholder',
      guideId: slot.guideId,
      touristName: '',
      email: '',
      guideName: slot.guideName,
      destination: '',
      destinations: '',
      tourTypeName: slot.tourTypeNames,
      tourDate: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      duration: slot.duration,
      tourists: slot.joinedTourists,
      checkedInCount: Array.isArray(slot.checkedInUids) ? slot.checkedInUids.length : 0,
      status: 'On-going',
      touristList: [...joinedPlaceholders, ...cancelledPlaceholders],
      touristUids: slot.joinedUserIds,
      cancelledUids: slot.cancelledUserIds,
      checkedInUids: slot.checkedInUids,
    };
    await this.viewTouristInfo(placeholderSession);
  }

  async cancelSlotSession(slot: AvailableSlot) {
    if (slot.sessionId) return this.cancelSession(slot.sessionId);
    // Use the same styled cancel modal as sessions instead of a bare
    // window.prompt(), so the reason is captured consistently.
    this.cancelSlot = slot;
    this.cancelSessionId = null;
    this.cancelReason = '';
    this.showCancelModal = true;
  }

  async archiveSessionSet(slot: AvailableSlot) {
    if (!this.canUpdateSession || !slot.setId) return;
    if (!confirm(`Archive all availability for ${slot.guideName}? Booked sessions will be preserved.`)) return;

    try {
      const now = new Date().toISOString();
      await updateDoc(doc(this.db, 'tourSessionSets', slot.setId), {
        status: 'archived',
        updatedAt: now,
      });

      const slotsSnapshot = await getDocs(collection(this.db, 'tourSessionSets', slot.setId, 'slots'));
      await Promise.all(slotsSnapshot.docs
        .filter(slotSnapshot => {
          const data = slotSnapshot.data();
          return Number(data['bookedCount'] || 0) === 0 && data['status'] === 'open';
        })
        .map(slotSnapshot => updateDoc(slotSnapshot.ref, {
          status: 'closed',
          updatedAt: now,
        })));

      this.overlay.show('Session set archived successfully.');
      await this.loadAvailableSlots();
    } catch (err) {
      console.error('Failed to archive session set:', err);
      this.overlay.show('Could not archive the session set. Please try again.', 'Error');
    }
  }

  // ─── Cancel session (unchanged) ───────────────────────────────────────────

  async cancelSession(sessionId: string) {
    if (!this.canUpdateSession) return;
    this.cancelSessionId = sessionId;
    this.cancelReason = '';
    this.showCancelModal = true;
  }

  closeCancelModal() {
    this.showCancelModal = false;
    this.cancelSessionId = null;
    this.cancelSlot = null;
    this.cancelReason = '';
  }

  async confirmCancelSession() {
    if (!this.canUpdateSession) return;
    const trimmedReason = this.cancelReason.trim();
    if (!trimmedReason) {
      this.overlay.show('Please provide a valid cancellation reason before continuing.');
      return;
    }

    this.isLoading = true;
    try {
      // Slot-only cancellation (no session doc yet): update the published
      // slot directly, same as the old cancelSlotSession prompt flow.
      if (this.cancelSlot) {
        const slot = this.cancelSlot;
        await updateDoc(doc(this.db, 'tourSessionSets', slot.setId, 'slots', slot.slotId), {
          status: 'cancelled',
          cancelReason: trimmedReason,
          cancelledAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        await this.loadAvailableSlots();
        this.closeCancelModal();
        this.overlay.show('Session Set slot cancelled successfully!');
        return;
      }

      if (!this.cancelSessionId) return;
      const sessionRef = doc(this.db, this.COLLECTION, this.cancelSessionId);
      const cancelledAt = new Date().toISOString();
      await runTransaction(this.db, async (transaction) => {
        const sessionSnap = await transaction.get(sessionRef);
        if (!sessionSnap.exists()) throw new Error('Session not found');

        const sessionData = sessionSnap.data() as any;
        const tourists = Array.isArray(sessionData.tourists) ? sessionData.tourists : [];
        const touristUids = tourists.map((tourist: any) => tourist.uid).filter(Boolean);
        const cancelledUids = Array.from(new Set([
          ...(Array.isArray(sessionData.cancelledUids) ? sessionData.cancelledUids : []),
          ...touristUids,
        ]));

        // Firestore transactions require every read before any write — read
        // the linked slot (or guide availability) up front, then write.
        let slotRef: any = null;
        let slotSnap: any = null;
        let guideRef: any = null;
        let guideSnap: any = null;
        if (sessionData.setId && sessionData.slotId) {
          slotRef = doc(this.db, 'tourSessionSets', sessionData.setId, 'slots', sessionData.slotId);
          slotSnap = await transaction.get(slotRef);
        } else if (sessionData.guideId) {
          guideRef = doc(this.db, 'tourGuides', sessionData.guideId);
          guideSnap = await transaction.get(guideRef);
        }

        transaction.update(sessionRef, {
          status: 'Cancelled',
          cancelReason: trimmedReason,
          cancelledAt,
          cancelledUids,
          checkedInUids: [],
          tourists: tourists.map((tourist: any) => ({
            ...tourist,
            status: 'Cancelled',
            cancelReason: trimmedReason,
            cancelledAt,
          })),
        });

        if (slotRef && slotSnap) {
          if (slotSnap.exists()) {
            transaction.update(slotRef, {
              status: 'cancelled',
              cancelReason: trimmedReason,
              cancelledAt,
              bookedCount: 0,
              joinedUserIds: [],
              updatedAt: cancelledAt,
            });
          }
          return;
        }

        if (!guideRef || !guideSnap) return;
        if (!guideSnap.exists()) return;

        const slots = Array.isArray(guideSnap.data()['availabilitySlots'])
          ? [...guideSnap.data()['availabilitySlots']]
          : [];
        const sessionStart = new Date(sessionData.startTime).getTime();
        const slotIndex = slots.findIndex((slot: any) =>
          new Date(`${slot.date}T${slot.startTime}:00`).getTime() === sessionStart
        );
        if (slotIndex < 0) return;

        const slot = { ...slots[slotIndex] };
        const joinedUserIds = Array.isArray(slot.joinedUserIds) ? slot.joinedUserIds : [];
        const releasedCount = joinedUserIds.filter((uid: string) => touristUids.includes(uid)).length;
        const nextCancelledUids = Array.from(new Set([
          ...(Array.isArray(slot.cancelledUids) ? slot.cancelledUids : []),
          ...(Array.isArray(slot.cancelledUserIds) ? slot.cancelledUserIds : []),
          ...touristUids,
        ]));

        slot.joinedUserIds = joinedUserIds.filter((uid: string) => !touristUids.includes(uid));
        slot.cancelledUids = nextCancelledUids;
        slot.cancelledUserIds = nextCancelledUids;
        slot.cancelReason = trimmedReason;
        slot.cancelledAt = cancelledAt;
        slot.sessionCount = Math.max(0, Number(slot.sessionCount || 0) - releasedCount);
        slot.bookedCount = Math.max(0, Number(slot.bookedCount ?? slot.sessionCount ?? 0) - releasedCount);
        slots[slotIndex] = slot;
        transaction.update(guideRef, { availabilitySlots: slots });
      });
      // The real-time listener will automatically refresh allSession & filteredSession
      await this.loadAvailableSlots();
      this.closeCancelModal();
      this.closeModal();
      this.overlay.show('Session cancelled successfully!');
    } catch (err) {
      console.error('Failed to cancel session:', err);
      this.overlay.show('Could not cancel the session. Please try again.', 'Error');
    } finally {
      this.isLoading = false;
    }
  }

  // ─── NEW: Slot session modal ──────────────────────────────────────────────

  openSlotSessionModal(slot: AvailableSlot) {
    this.selectedSlot = slot;
    this.slotSessionForm = { touristName: '', touristEmail: '' };
    this.showSlotSessionModal = true;
  }

  closeSlotSessionModal() {
    this.showSlotSessionModal = false;
    this.selectedSlot = null;
  }

  // ─── Pagination ────────────────────────────────────────────────────────────

  get totalPages(): number {
    return Math.ceil(this.totalItems / this.itemsPerPage);
  }

  get paginatedSession(): Session[] {
    const start = (this.currentPage - 1) * this.itemsPerPage;
    return this.filteredSession.slice(start, start + this.itemsPerPage);
  }

  changePage(page: number) { this.currentPage = page; }

  get tourGuideStats(): StatItem[] {
    return [
      { label: 'On-going', value: this.getTotalOngoing() },
      { label: 'Completed', value: this.getTotalCompleted() }
    ];
  }

  onFilterNameChange(value: string): void {
    this.filterName = value;
    this.applyFilters();
  }

  onFilterStatusChange(value: string): void {
    this.filterStatus = value;
    this.applyFilters();
  }

  // ─── Stats ─────────────────────────────────────────────────────────────────

  getTotalOngoing():   number { return this.filteredSession.filter(b => b.status === 'On-going').length; }
  getTotalCompleted(): number { return this.filteredSession.filter(b => b.status === 'Completed').length; }
  getTotalCancelled(): number { return this.filteredSession.filter(b => b.status === 'Cancelled').length; }

  // ─── Navigation ────────────────────────────────────────────────────────────

  // ─── NEW: Mobile sidebar toggle ────────────────────────────────────────────

  logout() { this.authService.logout(); }
}