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
import { getFirestore, doc, runTransaction, collection, addDoc, getDoc, getDocs, query, where } from 'firebase/firestore';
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
  cancelledAt?: string;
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
  tourDate: string;
  startTime: string;
  endTime: string;
  duration: string;
  tourists: number;
  status: 'On-going' | 'Overtime' | 'Completed' | 'Cancelled';
  rawStatus?: 'pending' | 'active' | 'ended' | 'Cancelled';
  slotKey?: string;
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
  slotIndex: number; // index in the guide's availabilitySlots array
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
  showSlotSessionModal = false;
  selectedSlot: AvailableSlot | null = null;
  slotSessionForm = {
    touristName: '',
    touristEmail: ''
  };

  private SessionSub?: Subscription;
  private statusRefreshInterval?: ReturnType<typeof setInterval>;
  private db: any; // Firestore instance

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
    if (this.statusRefreshInterval) clearInterval(this.statusRefreshInterval);
  }

  // ─── Firestore ─────────────────────────────────────────────────────────────

  /**
   * Load the sessions collection from Firestore and keep the list in sync.
   */
  loadSession() {
    this.isLoading = true;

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
          const feedbackSnapshot = await getDocs(collection(this.db, 'feedback'));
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
    const touristEntries: Tourist[] = rawTourists.map((t: any) => {
      const isCancelled = t.status === 'Cancelled' || (Array.isArray(raw.cancelledUids) && raw.cancelledUids.includes(t.uid));
      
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
      tourDate,
      startTime:    raw.startTime ?? '',
      endTime:      raw.endTime ?? '',
      duration:     this.formatDuration(raw.startTime, raw.endTime),
      tourists:    touristEntries.length || (typeof raw.tourists === 'number' ? raw.tourists : 0),
      status:      this.mapSessionStatus(raw.status, raw.endTime),
      rawStatus:   raw.status,
      slotKey:     raw.slotKey ?? '',
      cancelReason: raw.cancelReason ?? '',
      touristList: touristEntries,
      createdAt:   raw.createdAt ?? '',
      touristUids: Array.isArray(raw.touristUids) ? raw.touristUids : [],
      cancelledUids: Array.isArray(raw.cancelledUids) ? raw.cancelledUids : [],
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
    try {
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

      console.log('=== FINAL RESULT ===');
      console.log(`Total slots created: ${slots.length}`);
      console.log(`Slots with sessions: ${slots.filter(s => s.sessionId).length}`);
      console.log(`Slots with tourists but no session: ${slots.filter(s => s.joinedTourists > 0 && !s.sessionId).length}`);
      slots.filter(s => s.joinedTourists > 0).forEach(s => {
        console.log(`  - ${s.date} ${s.startTime} | ${s.guideName} | Joined: ${s.joinedTourists} | Session: ${s.sessionId || 'MISSING'}`);
      });

      this.availableSlots = slots;
    } catch (err) {
      console.error('Failed to load available slots:', err);
      this.availableSlots = [];
    }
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
      const [tourTypeSnapshot, destinationSnapshot] = await Promise.all([
        getDocs(collection(this.db, 'tourTypes')),
        getDocs(collection(this.db, 'destinations')),
      ]);
      const destinationTypeIds = new Map<string, string[]>();
      destinationSnapshot.docs.forEach(doc => {
        const ids = normalizeTourTypeIds(doc.data()['tourTypeIds']);
        ids.forEach(typeId => {
          const destinations = destinationTypeIds.get(typeId) || [];
          destinations.push(doc.id);
          destinationTypeIds.set(typeId, destinations);
        });
      });

      this.allTourTypes = tourTypeSnapshot.docs.map(doc => ({
        id: doc.id,
        name: doc.data()['name'] || 'Unknown',
        destinationIds: Array.from(new Set([
          ...(Array.isArray(doc.data()['destinations']) ? doc.data()['destinations'] : []),
          ...(destinationTypeIds.get(doc.id) || []),
        ])),
      }));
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

    if (fallbackName && !placeholderPattern.test(fallbackName) && fallbackName !== `Tourist (${uid})`) {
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

    return fallbackName && placeholderPattern.test(fallbackName) ? 'Tourist' : fallbackName || 'Tourist';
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

    const hydratedTouristList = await Promise.all(touristList.map(async (tourist) => {
      const uid = tourist.uid || '';
      const isCheckedIn = uid ? checkedInUids.includes(uid) : false;
      const isCancelled = uid ? cancelledUids.includes(uid) : tourist.status === 'Cancelled';
      const status = isCancelled ? 'Cancelled' : isCheckedIn ? 'Checked-In' : tourist.status || 'Pending';

      if (!uid) {
        return { ...tourist, status };
      }

      try {
        const userSnap = await this.firebaseService.getData(`users/${uid}`);
        if (!userSnap || typeof userSnap !== 'object') return { ...tourist, status };

        const fullName = this.resolveTouristName(tourist.name, userSnap, uid);

        console.log(`[viewTouristInfo] Tourist ${uid} name: "${fullName}" (session: "${tourist.name}", user: "${typeof userSnap.name === 'string' ? userSnap.name : userSnap.name && typeof userSnap.name === 'object' ? `${userSnap.name.firstName || ''} ${userSnap.name.lastName || ''}`.trim() : userSnap.firstName || userSnap.lastName || ''}")`);

        return {
          ...tourist,
          name: fullName,
          email: userSnap.email || tourist.email || '',
          gender: userSnap.gender || tourist.gender || '',
          nationality: userSnap.nationality || tourist.nationality || '',
          religion: userSnap.religion || tourist.religion || '',
          address: userSnap.address || tourist.address || '',
          dateOfBirth: userSnap.dateOfBirth || tourist.dateOfBirth || '',
          age: userSnap.age || tourist.age || '',
          birthMonth: userSnap.dateOfBirth
            ? new Date(`${userSnap.dateOfBirth}T00:00:00`).toLocaleString('en-US', { month: 'long' })
            : tourist.birthMonth || '',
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

    this.selectedTourist = {
      sessionId: session.id,
      sessionStatus: session.status,
      rawSessionStatus: session.rawStatus,
      cancelReason: session.cancelReason,
      checkedInUids,
      name: visibleNames[0] || 'Tourist',
      email: session.email,
      tourTypeName: session.tourTypeName || '—',
      destinations: session.destinations || session.destination || '—',
      destination: session.destination,
      tourDate: session.tourDate,
      guideName: session.guideName,
      tourists: session.tourists,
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
      status: 'On-going',
      touristList: [...joinedPlaceholders, ...cancelledPlaceholders],
      touristUids: slot.joinedUserIds,
      cancelledUids: slot.cancelledUserIds,
      checkedInUids: slot.checkedInUids,
    };
    await this.viewTouristInfo(placeholderSession);
  }

  async cancelSlotSession(slot: AvailableSlot) {
    if (!slot.sessionId) {
      const confirmed = confirm(`Cancel this slot for ${slot.guideName} on ${slot.date} (${slot.startTime} - ${slot.endTime})? This will remove it from the guide's schedule.`);
      if (!confirmed) return;

      this.isLoading = true;
      try {
        const guideRef = doc(this.db, 'tourGuides', slot.guideId);
        await runTransaction(this.db, async (transaction) => {
          const guideSnap = await transaction.get(guideRef);
          if (!guideSnap.exists()) throw new Error('Guide not found');

          const slots = Array.isArray(guideSnap.data()['availabilitySlots'])
            ? [...guideSnap.data()['availabilitySlots']]
            : [];
          if (slot.slotIndex >= slots.length) throw new Error('Slot not found');

          slots.splice(slot.slotIndex, 1);
          transaction.update(guideRef, { availabilitySlots: slots });
        });

        this.overlay.show('Slot cancelled successfully!');
        await this.loadAvailableSlots();
      } catch (err) {
        console.error('Failed to cancel slot:', err);
        this.overlay.show('Could not cancel the slot. Please try again.', 'Error');
      } finally {
        this.isLoading = false;
      }
      return;
    }

    this.cancelSession(slot.sessionId);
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
    this.cancelReason = '';
  }

  async confirmCancelSession() {
    if (!this.cancelSessionId || !this.canUpdateSession) return;
    const trimmedReason = this.cancelReason.trim();
    if (!trimmedReason) {
      this.overlay.show('Please provide a valid cancellation reason before continuing.');
      return;
    }

    this.isLoading = true;
    try {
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

        if (!sessionData.guideId) return;
        const guideRef = doc(this.db, 'tourGuides', sessionData.guideId);
        const guideSnap = await transaction.get(guideRef);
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

  /**
   * Session a tourist into the selected slot using a Firestore transaction.
   * Updates the slot's sessionCount and creates a session document.
   */
  async sessionSlot() {
    if (!this.selectedSlot) return;
    if (!this.slotSessionForm.touristName.trim()) {
      this.overlay.show('Please enter tourist name.');
      return;
    }

    const { guideId, slotIndex, guideName, tourTypeNames, date } = this.selectedSlot;

    this.isLoading = true;
    try {
      // Early auth check to avoid Firestore transaction permission errors
      try {
        const auth = getAuth();
        const currentUser = auth.currentUser;
        if (!currentUser) {
          this.isLoading = false;
          this.overlay.show('You are not signed in. Please log in to create a session.', 'Error');
          return;
        }

        // Check if caller is admin; if not, disallow (server rules also enforce this)
        try {
          const adminSnap = await getDoc(doc(this.db, 'admins', currentUser.uid));
          const role = adminSnap.exists() ? (adminSnap.data() as any).role : null;
          const isAdmin = role === 'admin' || role === 'super-admin';
          if (!isAdmin) {
            this.isLoading = false;
            this.overlay.show('You do not have permission to create sessions for slots. Contact a super-admin.', 'Error');
            return;
          }
        } catch (e) {
          console.warn('Admin lookup failed (non-fatal):', e);
        }
      } catch (e) {
        console.warn('Auth check failed (non-fatal):', e);
      }

      const guideRef = doc(this.db, 'tourGuides', guideId);

      // Pre-generate session doc ref so both writes can occur inside the transaction.
      const sessionRef = doc(collection(this.db, this.COLLECTION));

      await runTransaction(this.db, async (transaction) => {
        const snap = await transaction.get(guideRef);
        if (!snap.exists()) throw new Error('Guide not found');

        const data = snap.data();
        const slots = data['availabilitySlots'];
        if (!slots || slotIndex >= slots.length) throw new Error('Slot not found');

        const slot = slots[slotIndex];
        const session = slot.sessionCount || 0;
        const max = slot.maxSpots || 10;
        if (session >= max) throw new Error('Slot is full');

        // Update slot and joinedUserIds with the new session id
        slot.sessionCount = session + 1;
        slot.joinedUserIds = Array.isArray(slot.joinedUserIds) ? slot.joinedUserIds : [];
        slot.joinedUserIds.push(sessionRef.id);
        slots[slotIndex] = slot;

        transaction.update(guideRef, { availabilitySlots: slots });

        // Create session document inside the transaction so both writes are atomic
        transaction.set(sessionRef, {
          touristName: this.slotSessionForm.touristName.trim(),
          email: this.slotSessionForm.touristEmail.trim() || '',
          guideName,
          guideId,
          tourDate: date,
          tourists: [{
            uid: sessionRef.id,
            name: this.slotSessionForm.touristName.trim(),
            email: this.slotSessionForm.touristEmail.trim() || '',
            joinedAt: new Date().toISOString(),
          }],
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
      });

      this.overlay.show('Session created successfully!');
      this.closeSlotSessionModal();

      // Refresh both session and available slots
      this.loadSession();
      this.loadAvailableSlots();

    } catch (err: any) {
      console.error('Error session slot:', err);
      this.overlay.show(err.message || 'Failed to session slot. Please try again.', 'Error');
    } finally {
      this.isLoading = false;
    }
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