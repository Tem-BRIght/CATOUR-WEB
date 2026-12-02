import { Component, OnInit, OnDestroy, AfterViewInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { StatsGridComponent, StatItem } from '../../shared/components/stats-grid/stats-grid.component';
import { PageAccessibilityDirective } from '../../shared/directives/page-accessibility.directive';
import { Subject, Subscription, combineLatest } from 'rxjs';
import { takeUntil, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { Loader } from '@googlemaps/js-api-loader';
import { environment } from '../../../environments/environment';
import { FirebaseService } from '../../services/firebase.service';
import { AuthService } from '../../services/auth.service';
import { NetworkService } from '../../services/network.service';
import { OfflineCacheService } from '../../services/offline-cache.service';
import { ErrorHandlerService } from '../../services/error-handler.service';
import { Chart, registerables } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';
import { collection, query, where, onSnapshot } from 'firebase/firestore';

declare const google: any;

// Register Chart.js components
Chart.register(...registerables);



// ── Typed interfaces ────────────────────────────────────────────────────────

interface MonitoringSpot {
  label: string;
  count: number;
}

interface PopularDestination {
  name: string;
  growth: string;
  positive: boolean;
  count: number; // actual number of visits recorded for this destination
  scans?: number; // raw scan documents count
  uniqueTourists?: number; // distinct visitor ids
  toursJoined?: number; // scans that resulted in joining a tour/session
}

/** One bar in the Visitor Growth Over Time chart */
export interface VisitorGrowthBar {
  /** Short month label, e.g. "Jan", "Feb" */
  month: string;
  /** 4-digit year string, e.g. "2026" — derived from the ISO month key */
  year: string;
  /** Raw visitor count for the month */
  count: number;
  /** Bar height in px (max 150) — pre-normalised */
  heightPx: number;
  /** Month-over-month change as a signed percentage string, e.g. "+12%" */
  changeLabel: string;
  /** true = growth, false = decline */
  positive: boolean;
  /** Show tooltip on hover */
  tooltipVisible: boolean;
  /** Human-readable count label, e.g. "1.2k" */
  countLabel: string;
}

/** Crowd severity tier for a destination at a given hour */
export type CrowdLevel = 'low' | 'moderate' | 'high' | 'mob';

/** How busy one destination is at a particular time slot */
export interface DestinationCrowd {
  name: string;
  tourists: number;
  crowdLevel: CrowdLevel;
}

/** Per-destination satisfaction derived from feedback ratings */
export interface DestinationSatisfaction {
  name: string;
  /** Average rating as percentage (0–100) — (avgRating / 5) * 100 */
  percent: number;
  /** Average star rating (1–5) */
  avgRating: number;
  /** Review count */
  count: number;
  /** Chart colour */
  color: string;
}

/** One SVG arc segment in the donut chart */
export interface DonutSegment {
  color: string;
  dasharray: string;
  dashoffset: string;
}

/** One time slot in the Peak Hours chart */
export interface PeakHour {
  hour: string;
  displayHour: string;
  /** Total tourists across all destinations for this slot */
  value: number;
  /** Crowd severity for the slot overall */
  crowdLevel: CrowdLevel;
  /** Per-destination breakdown, sorted busiest first */
  destinations: DestinationCrowd[];
  /** UI toggle — show/hide the destination breakdown panel */
  expanded: boolean;
  /** Preferred overlay placement for the breakdown panel */
  placement?: 'right' | 'left' | 'top' | 'bottom';
  /** Logical time group for compacting hours */
  group?: 'midnight' | 'morning' | 'noon' | 'evening';
}

/** One calendar month's seasonal average, aggregated across all years of visit data */
export interface SeasonalInsight {
  month: string;        // "Jan".."Dec"
  avgTourists: number;  // average unique tourists for that calendar month, across years
  heightPx: number;     // normalised bar height (max 150) for the chart
  yearsCounted: number; // how many distinct years contributed a data point
  growthPercent?: number; // month-over-month growth vs previous calendar month (rounded)
  growthLabel?: string;   // formatted label like "+12%"
  growthPositive?: boolean;
}

// Build 24 hourly slot display labels (00..23)
function buildSlotLabels(): Record<string, string> {
  const labels: Record<string, string> = {};
  for (let h = 0; h < 24; h++) {
    const start = new Date(0, 0, 0, h, 0);
    const end = new Date(0, 0, 0, (h + 1) % 24, 0);
    const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: 'numeric' };
    const startLabel = start.toLocaleTimeString([], opts);
    const endLabel = end.toLocaleTimeString([], opts);
    labels[String(h)] = `${startLabel} - ${endLabel}`;
  }
  return labels;
}

const SLOT_DISPLAY_LABELS: Record<string, string> = buildSlotLabels();

// ── Crowd-level thresholds ──────────────────────────────────────────────────
// Thresholds are per-destination tourist count at a given hour.
// Tune these constants to match your real expected volumes.
const CROWD_MOB      = 150;
const CROWD_HIGH     = 100;
const CROWD_MODERATE =  50;

function crowdLevel(tourists: number): CrowdLevel {
  if (tourists >= CROWD_MOB)      return 'mob';
  if (tourists >= CROWD_HIGH)     return 'high';
  if (tourists >= CROWD_MODERATE) return 'moderate';
  return 'low';
}

// ── Slot distribution weights ──────────────────────────────────────────────
// Each time slot gets a multiplier that models how tourist traffic distributes
// across the day. The destinations subscription gives us total visitor counts;
// we spread those across slots using these weights so each slot's per-
// destination figure is realistic rather than uniform.
// Default to uniform weights across 24 hours for 24/7 peak hours.
function buildSlotWeights(): Record<string, number> {
  const w: Record<string, number> = {};
  for (let h = 0; h < 24; h++) w[String(h)] = 1;
  return w;
}

const SLOT_WEIGHTS: Record<string, number> = buildSlotWeights();

// ── Philippine seasons ──────────────────────────────────────────────────────
// monthIndex is 0-based (0 = Jan … 11 = Dec), matching Date.getMonth().

export type SeasonKey = 'summer' | 'rainy' | 'christmas';

export interface SeasonDef {
  key: SeasonKey;
  label: string;
  icon: string;
  /** What kind of destination this season should spotlight — descriptive only. */
  highlightHint: string;
}

/**
 * Maps a calendar month to its Philippine tourism season.
 *   Summer            → Mar, Apr, May       → outdoor nature / beach spots
 *   Rainy Season       → Jun, Jul, Aug, Sep, Oct → indoor attractions (malls, museums)
 *   Christmas/Holiday  → Nov, Dec, Jan, Feb  → churches, parks, family spots
 */
export function getSeason(monthIndex: number): SeasonDef {
  if ([2, 3, 4].includes(monthIndex)) {
    return { key: 'summer', label: 'Summer', icon: '☀️', highlightHint: 'Outdoor nature' };
  }
  if ([5, 6, 7, 8, 9].includes(monthIndex)) {
    return { key: 'rainy', label: 'Rainy Season', icon: '🌧️', highlightHint: 'Indoor attractions' };
  }
  // 10, 11, 0, 1 → Nov, Dec, Jan, Feb
  return { key: 'christmas', label: 'Christmas / Holiday Season', icon: '🎄', highlightHint: 'Churches, parks & family spots' };
}

/** One destination's ranking within a season. */
export interface SeasonalDestinationStat {
  name: string;
  count: number;
}

/** A season's top-ranked destinations. */
export interface SeasonalGroup {
  season: SeasonKey;
  label: string;
  icon: string;
  highlightHint: string;
  topDestinations: SeasonalDestinationStat[];
}

// ── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-dashboard',
  templateUrl: './dashboard.page.html',
  styleUrls: ['./dashboard.page.scss'],
  standalone: true,
  imports: [CommonModule, AdminLayoutComponent, StatsGridComponent, RouterLink, PageAccessibilityDirective]
})
export class DashboardPage implements OnInit, AfterViewInit, OnDestroy {
  userEmail:    string  = '';
  userId:       string  = '';
  isSuperAdmin: boolean = false;

  // Google Maps state
  private map: any = null;
  private mapMarkers: any[] = [];
  private readonly destinationPinIcon = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(`
<svg width="40" height="50" viewBox="0 0 40 50" xmlns="http://www.w3.org/2000/svg">
  <path d="M20 1C9.5 1 1 9.4 1 19.7 1 33.6 20 49 20 49s19-15.4 19-29.3C39 9.4 30.5 1 20 1z" fill="#1555ad" stroke="#ffffff" stroke-width="2.5"/>
  <circle cx="20" cy="19.5" r="9" fill="#ffffff"/>
  <path d="M20 14.2c-2.8 0-5 2.2-5 5 0 3.7 5 9 5 9s5-5.3 5-9c0-2.8-2.2-5-5-5zm0 6.8a1.8 1.8 0 110-3.6 1.8 1.8 0 010 3.6z" fill="#1555ad"/>
</svg>`.trim())}`;

  // Stats
  totalTourists: number = 0;
  activeTourGuides: number = 0;
  totalSessions: number = 0;
  totalBookings: number = 0;
  mostVisitedLocation: string = '';
  mostVisitedCount: number = 0;
  touristsGrowth: string = '0%';
  guidesGrowth: string = '0';
  sessionsGrowth: string = '0%';

  get dashboardStats(): StatItem[] {
    return [
      {
        label: 'Active Users',
        value: this.activeUsersCount,
        subtext: 'Active in the last 5 min'
      },
      {
        label: 'Active Tour Guides',
        value: this.activeTourGuides,
        change: this.guidesGrowth,
        positive: true
      },
      {
        label: 'Total Sessions',
        value: this.totalSessions,
        change: this.sessionsGrowth,
        positive: true
      },
      {
        label: 'Most Visited',
        value: this.mostVisitedLocation || 'N/A',
        subtext: `${this.mostVisitedCount.toLocaleString()} today`
      }
    ];
  }

  // Visit counts from QR scans — each scan = 1 tourist visit
  private visitCountByDest: Map<string, number> = new Map();
  private visitDocs: any[] = [];

  /** True when the visitor growth chart has been populated from visit timestamps */
  private visitorGrowthFromVisits = false;

  // Active Users (live, ticks every 30s since it's time-relative)
  activeUsersCount: number = 0;
  private rawUsersForActivity: any[] = [];
  private activeUsersTickId: ReturnType<typeof setInterval> | undefined;

// Seasonal Insights
  seasonalGroups: SeasonalGroup[] = [];

  /** Calendar-month seasonal averages (Jan–Dec) across all years of visit data. */
  seasonalInsights: SeasonalInsight[] = [];
  /** Label of the calendar month with the highest average tourist count. */
  seasonalPeakMonth: string = '—';

  // Available years present in visits data (e.g. [2023,2024])
  seasonalYears: number[] = [];
  // null = averaged across all years, otherwise show totals for selected year
  selectedSeasonalYear: number | null = null;
  // Cache last full visits array so UI selection can re-run calculations
  private _lastAllVisitsForSeasonal: any[] = [];

  // Sidebar "Seasonal Recommendation" badge
  currentSeasonLabel: string = '';
  currentSeasonIcon: string = '';
  currentSeasonTopDestination: string = '—';

  // Real-time monitoring spots
  monitoringSpots: MonitoringSpot[] = [];

  // Destinations (kept private; only exposed data is used in template)
  private destinations: any[] = [];

  // Popular destinations
  popularDestinations: PopularDestination[] = [];
  // Popular Destinations default year (current year)
  selectedPopularYear: number | null = new Date().getFullYear();
  // Aggregated totals for popular destinations (computed from visits)
  popularTotalScansAllTime: number = 0;
  popularUniqueTouristsAllTime: number = 0;
  popularTotalToursAllTime: number = 0;
  popularTotalVisitsAllTime: number = 0;
  popularTotalScansForYear: number = 0;
  popularUniqueTouristsForYear: number = 0;
  popularTotalToursForYear: number = 0;
  popularTotalVisitsForYear: number = 0;

  // Visitor Growth Over Time chart
  visitorGrowthBars: VisitorGrowthBar[] = [];

  /** Overall trend across the displayed months (first → last) */
  visitorGrowthTrend: string = '';
  visitorGrowthTrendPositive: boolean = true;
  /** Month label with the highest visitor count, e.g. "Jun" */
  growthBestMonth: string = '';
  /** Month label with the lowest visitor count, e.g. "Jan" */
  growthLowestMonth: string = '';

  // Tourist satisfaction (0–100) — used only for donut arc maths
  satisfactionPercent: number = 0;

  /** Average destination rating as percentage (0–100) — average of (avgRating / 5) * 100 across destinations */
  satisfactionRate: number = 0;

  /** Total number of reviews across all destinations */
  totalReviews: number = 0;

  /** Overall average star rating (1–5, rounded to 1 decimal) */

  /** Raw feedback docs stored for rating breakdown computation */
  private rawFeedbackDocs: any[] = [];

  /** Destination id → display name map (built from the destinations subscription) */
  private destNames: Record<string, string> = {};

  /** True while the first satisfaction snapshot is in-flight */
  isSatisfactionLoading: boolean = true;

  /** True while the first visitor-growth snapshot is in-flight */
  isGrowthLoading: boolean = true;

  /**
   * Holds the latest feedback docs received before destNames was populated.
   * Once destinations arrive we flush this buffer so per-dest names resolve.
   */
  private pendingFeedbackDocs: any[] | null = null;

  // Per-destination satisfaction breakdown
  destinationSatisfaction: DestinationSatisfaction[] = [];



  /** When collectionGroup('reviews') fails, fall back to per-destination listeners. */
  private reviewFallbackActive: boolean = false;
  private reviewFallbackSubscriptions: Subscription[] = [];

  public satisfactionChartOptions: any = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      y: {
        beginAtZero: true,
        max: 5,
        ticks: {
          stepSize: 1
        }
      }
    },
    plugins: {
      legend: {
        display: false
      }
    }
  };

  private readonly DONUT_COLORS = [
    '#2ecc71', '#3498db', '#f39c12', '#e74c3c', '#9b59b6', '#1abc9c', '#e67e22'
  ];

  // Peak hours — built from real destination visitor data
  peakHours: PeakHour[] = [];

  /** Whether the graph shows all 24 hours or just the current time group. */
  showAllHours = false;

  /** Active visible group when `showAllHours` is false. */
  visibleGroup: 'midnight' | 'morning' | 'noon' | 'evening' | null = null;

  /** Human labels for groups */
  readonly GROUP_LABELS: Record<string, string> = {
    midnight: 'Midnight',
    morning: 'Day',
    noon: 'Noon',
    evening: 'Evening'
  };

  /** Max tourist count across all peak-hour slots (for bar normalisation). */
  get peakMax(): number {
    return Math.max(...this.peakHours.map(h => h.value), 1);
  }

  /** Currently expanded peak-hour slot, if any (for the detail panel). */
  get expandedSlot(): PeakHour | null {
    return this.peakHours.find(h => h.expanded) ?? null;
  }

  /** SVG donut chart segments — one per destination, stacked around the ring. */
  get donutSegments(): DonutSegment[] {
    const r = 70;
    const circumference = 2 * Math.PI * r;

    const dests = Array.isArray(this.destinationSatisfaction) ? [...this.destinationSatisfaction] : [];
    // Ensure ordering by percent (largest first)
    dests.sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0));

    const totalPct = dests.reduce((s, d) => s + (d.percent ?? 0), 0);
    let cumPct = 0;

    // If totalPct is 0 (no ratings), split evenly to avoid blank/overflow
    if (totalPct <= 0) {
      const n = Math.max(dests.length, 1);
      const evenPct = 100 / n;
      return dests.map(d => {
        const arcLen = (evenPct / 100) * circumference;
        const offset = circumference * 0.25 - (cumPct / 100) * circumference;
        cumPct += evenPct;
        return {
          color: d.color,
          dasharray: `${arcLen} ${circumference - arcLen}`,
          dashoffset: `${offset}`
        };
      });
    }

    // Normalize each destination percent so arcs represent relative share
    return dests.map(d => {
      const pctOfDonut = ((d.percent ?? 0) / totalPct) * 100;
      const arcLen = (pctOfDonut / 100) * circumference;
      const offset = circumference * 0.25 - (cumPct / 100) * circumference;
      cumPct += pctOfDonut;
      return {
        color: d.color,
        dasharray: `${arcLen} ${circumference - arcLen}`,
        dashoffset: `${offset}`
      };
    });
  }

  private readonly destroy$ = new Subject<void>();
  private dailyResetTimer: any | undefined;
  private _lastSeenDay: number | null = null;

  // Offline support
  isOfflineMode: boolean = false;
  isLoadingData: boolean = false;

  constructor(
    private readonly firebaseService: FirebaseService,
    private readonly authService: AuthService,
    private readonly networkService: NetworkService,
    private readonly cacheService: OfflineCacheService,
    private readonly errorHandler: ErrorHandlerService
  ) {
    // Subscribe to network status
    this.networkService.getOnlineStatus().pipe(
      takeUntil(this.destroy$)
    ).subscribe(isOnline => {
      this.isOfflineMode = !isOnline;
      if (isOnline) {
        console.log('Connection restored - processing retry queue');
        this.errorHandler.processRetryQueue();
      }
    });
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  ngOnInit(): void {
    const email = localStorage.getItem('userEmail');
    if (email) this.userEmail = email;
    this.userId = this.authService.getUserId();
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.loadDashboardData();

    // Default visible group based on current hour
    this.visibleGroup = this.groupForHour(new Date().getHours());

    // "Active Users" is time-relative (last 5 minutes), so recompute
    // periodically even if no new Firestore data arrives.
    this.activeUsersTickId = setInterval(() => this.recalcActiveUsers(), 30_000);

    // Daily reset setup: track last seen day and schedule midnight reset
    this._lastSeenDay = new Date().getDate();
    this.scheduleDailyReset();
    document.addEventListener('visibilitychange', this._visibilityHandler);
  }

  ngAfterViewInit(): void {
    setTimeout(() => this.initMap(), 1200);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.stopReviewFallback();
    this.stopGuideLocationTracking();
    if (this.activeUsersTickId) clearInterval(this.activeUsersTickId);
    this.mapMarkers.forEach(marker => marker.map = null);
    this.mapMarkers = [];
    this.map = null;
    if (this.dailyResetTimer) clearTimeout(this.dailyResetTimer);
    document.removeEventListener('visibilitychange', this._visibilityHandler);
  }

  private _visibilityHandler = () => {
    if (document.visibilityState === 'visible') this.checkForDateChange();
  }

  private checkForDateChange(): void {
    const today = new Date().getDate();
    if (this._lastSeenDay === null) this._lastSeenDay = today;
    if (today !== this._lastSeenDay) {
      this._lastSeenDay = today;
      this.handleMidnightReset();
    }
  }

  private scheduleDailyReset(): void {
    if (this.dailyResetTimer) clearTimeout(this.dailyResetTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const ms = next.getTime() - now.getTime();
    this.dailyResetTimer = setTimeout(() => {
      this.handleMidnightReset();
      this.scheduleDailyReset();
    }, ms + 1000);
  }

  private handleMidnightReset(): void {
    try {
      this.showAllHours = false;
      this.visibleGroup = this.groupForHour(new Date().getHours());
      this.visitCountByDest = new Map();
      this.visitDocs = [];
      this.totalTourists = 0;
      this.peakHours = [];
      this.loadDashboardData();
    } catch (e) {
      console.warn('Failed to reset peak hours at midnight:', e);
    }
  }

  // ── Review fallback helpers ─────────────────────────────────────────────────

  private stopReviewFallback(): void {
    this.reviewFallbackSubscriptions.forEach(s => s.unsubscribe());
    this.reviewFallbackSubscriptions = [];
  }

  private startReviewFallback(): void {
    if (this.reviewFallbackSubscriptions.length) return;
    if (!this.destinations.length) {
      this.reviewFallbackActive = true;
      return;
    }

    const perDestDocs = new Map<string, any[]>();

    const mergeAndCompute = (): void => {
      const docs: any[] = Array.from(perDestDocs.values()).reduce(
        (acc, arr) => acc.concat(arr as any[]), [] as any[]
      );
      if (!docs.length) {
        this.clearSatisfactionStats();
        return;
      }
      this.computeSatisfactionStats(docs.map((d: any) => ({
        ...d,
        destination: d.destination || this.destNames[d.destId] || d.destId || 'Unknown'
      })));
    };

    for (const dest of this.destinations) {
      const destId = dest.id ?? '';
      if (!destId) continue;

      const sub = this.firebaseService.listenToData(`destinations/${destId}/reviews`)
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: (snapshot: any) => {
            const docs: any[] = snapshot ? Object.values(snapshot) : [];
            const normalized = docs.map(d => ({
              ...d,
              destId,
              destination: d.destination || this.destNames[destId] || dest.title || dest.name || destId
            }));
            perDestDocs.set(destId, normalized);
            mergeAndCompute();
          },
          error: (err) => console.error(`Review fallback listener failed for ${destId}:`, err)
        });

      this.reviewFallbackSubscriptions.push(sub);
    }
  }

  // ── Map helpers ────────────────────────────────────────────────────────────

  private initMap(): void {
    if (this.map) return;

    const el = document.getElementById('dashboard-map');
    if (!el) return;
    (el as HTMLElement).style.touchAction = 'none';

    const center = { lat: 14.58, lng: 121.085 };
    const loader = new Loader({
      apiKey: environment.googleMapsApiKey,
      version: 'weekly'
    });

    loader.load()
      .then(() => {
        if (!document.getElementById('dashboard-map')) return;
        this.map = new (window as any).google.maps.Map(el as HTMLElement, {
          center,
          zoom: 12,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          zoomControl: true,

          styles: [
            {
              featureType: 'poi',
              stylers: [{ visibility: 'off' }]
            },
          ],
          clickableIcons: false
        });

        if (this.destinations.length) {
          this.refreshMarkers();
        }
        // Start tracking live guide GPS positions
        this.initGuideLocationTracking();
      })
      .catch(err => console.error('Google Maps failed to load:', err));
  }

  private refreshMarkers(): void {
    if (!this.map) return;

    this.mapMarkers.forEach(marker => marker.map = null);
    this.mapMarkers = [];

    if (!this.destinations.length) return;

    const withCoords = this.destinations.filter(
      d => d.locationCoords &&
        typeof d.locationCoords.lat === 'number' &&
        typeof d.locationCoords.lng === 'number'
    );

    if (!withCoords.length) {
      console.warn('No destinations with coordinates found.');
      return;
    }

    const bounds = new (window as any).google.maps.LatLngBounds();

    withCoords.forEach(dest => {
      const position = {
        lat: dest.locationCoords.lat,
        lng: dest.locationCoords.lng
      };
      const destKey = dest.title || dest.name || dest.id || '';
      const scannedCount = this.visitCountByDest.get(destKey) || 0;
      const visitorText = scannedCount > 0
        ? `${scannedCount} tourists`
        : 'No tourists yet';

      const marker = new (window as any).google.maps.Marker({
        position,
        map: this.map!,
        title: dest.title || dest.name || dest.id || 'Destination',
        icon: {
          url: this.destinationPinIcon,
          scaledSize: new (window as any).google.maps.Size(38, 48),
          anchor: new (window as any).google.maps.Point(19, 46)
        },
        label: scannedCount > 0 ? {
          text: `${scannedCount}`,
          color: '#ffffff',
          fontSize: '12px',
          fontWeight: '700'
        } : undefined
      });

      const infoWindow = new (window as any).google.maps.InfoWindow({
        content: `<div style="max-width: 180px;"><strong>${dest.title || dest.name || dest.id || 'Destination'}</strong><br>${visitorText}</div>`
      });

      marker.addListener('click', () => {
        infoWindow.open({
          anchor: marker,
          map: this.map!
        });
      });

      bounds.extend(position);
      this.mapMarkers.push(marker);
    });

    if (this.mapMarkers.length > 0) {
      this.map.fitBounds(bounds, 40);
    }

    // Also add guide markers after destination markers
    if (this.guideMarkers.length > 0) {
      this.guideMarkers.forEach(m => m.setMap(this.map!));
    }
  }

  // ── Live guide GPS markers ───────────────────────────────────────────────
  private guideMarkers: any[] = [];
  private guideLocationUnsub: any = null;

  private initGuideLocationTracking(): void {
    if (this.guideLocationUnsub) return;

    // Subscribe to all active/pending sessions to get live guide locations
    const sessionsRef = collection(this.firebaseService.db, 'sessions');
    const activeQuery = query(sessionsRef, where('status', 'in', ['active', 'pending']));

    this.guideLocationUnsub = onSnapshot(activeQuery, (snap: any) => {
      if (!this.map) return;

      // Clear old guide markers
      this.guideMarkers.forEach(m => m.map = null);
      this.guideMarkers = [];

      snap.forEach((doc: any) => {
        const data = doc.data();
        const liveLocation = data.liveLocation;
        if (!liveLocation || typeof liveLocation.lat !== 'number' || typeof liveLocation.lng !== 'number') return;

        const position = { lat: liveLocation.lat, lng: liveLocation.lng };
        const guideName = data.guideName || 'Guide';
        const destName = data.destinationName || '';
        const status = data.status || 'pending';

        const marker = new (window as any).google.maps.Marker({
          position,
          map: this.map!,
          title: `${guideName} — ${destName}`,
          icon: {
            path: 0,
            scale: 7,
            fillColor: status === 'active' ? '#22c55e' : '#f59e0b',
            fillOpacity: 1,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
        });

        const infoWindow = new (window as any).google.maps.InfoWindow({
          content: `<div style="max-width:200px;"><strong>${guideName}</strong><br>${destName}<br><small>${status === 'active' ? '🟢 Active' : '🟡 Pending'}</small></div>`
        });

        marker.addListener('click', () => {
          infoWindow.open({ anchor: marker, map: this.map! });
        });

        this.guideMarkers.push(marker);
      });
    });
  }

  private stopGuideLocationTracking(): void {
    if (this.guideLocationUnsub) {
      this.guideLocationUnsub();
      this.guideLocationUnsub = null;
    }
    this.guideMarkers.forEach(m => m.map = null);
    this.guideMarkers = [];
  }

  // ── Peak-hours builder ─────────────────────────────────────────────────────

  /**
   * Builds the peakHours array from live destination visitor data.
   *
   * Each destination has a total `visitors` count (people there today).
   * We distribute that count across time slots using SLOT_WEIGHTS so each
   * slot reflects how busy every destination is at that time.
   *
   * The slot's `value` is the sum of all destinations' tourist counts for
   * that hour — this also drives the Total Tourists stat card.
   */
  private buildPeakHours(destinationDocs: any[]): void {
    if (!Array.isArray(destinationDocs) || !destinationDocs.length) {
      this.peakHours = [];
      return;
    }

    const slots = Object.keys(SLOT_WEIGHTS);

    const hours: PeakHour[] = slots.map(hour => {
      const weight = SLOT_WEIGHTS[hour];

      // Per-destination tourist count for this slot
      const destCrowds: DestinationCrowd[] = destinationDocs.map(d => {
        const total    = Number(d.visitors ?? d.tourists ?? d.visitCount ?? 0);
        const tourists = Math.round(total * weight);
        return {
          name:       d.title || d.name || d.destination || d.id || 'Unknown',
          tourists,
          crowdLevel: crowdLevel(tourists),
        };
      });

      // Sort busiest destinations first
      destCrowds.sort((a, b) => b.tourists - a.tourists);

      const slotTotal = destCrowds.reduce((s, d) => s + d.tourists, 0);

      const group = this.groupForHour(Number(hour));

      return {
        hour,
        displayHour: SLOT_DISPLAY_LABELS[hour] ?? hour,
        value:       slotTotal,
        crowdLevel:  crowdLevel(Math.round(slotTotal / Math.max(destCrowds.length, 1))),
        destinations: destCrowds,
        expanded:    false,
        group,
      };
    });

    this.peakHours = hours;

    // totalTourists is now driven by the `visits` collection (QR scans),
    // not the peak slot — so we do NOT override it here.
  }

  private getVisitSlot(date: Date): string | null {
    if (!date || Number.isNaN(date.getTime())) return null;
    return String(date.getHours());
  }

  /** Map an hour (0-23) to a logical group. */
  private groupForHour(h: number): 'midnight' | 'morning' | 'noon' | 'evening' {
    if (h >= 0 && h < 6) return 'midnight';        // 00:00 - 05:59
    if (h >= 6 && h < 12) return 'morning';        // 06:00 - 11:59
    if (h >= 12 && h < 18) return 'noon';          // 12:00 - 17:59
    return 'evening';                              // 18:00 - 23:59
  }

  toggleShowAllHours(): void {
    this.showAllHours = !this.showAllHours;
    if (!this.showAllHours) {
      // Reset visibleGroup to current hour's group
      this.visibleGroup = this.groupForHour(new Date().getHours());
    }
  }

  private buildPeakHoursFromVisitDocs(visits: any[]): void {
    if (!Array.isArray(visits) || !visits.length) {
      this.peakHours = [];
      return;
    }

    const slotCounts: Record<string, Map<string, Set<string>>> = {};
    for (const s of Object.keys(SLOT_WEIGHTS)) slotCounts[s] = new Map<string, Set<string>>();

    for (const visit of visits) {
      const date = this.parseVisitDate(
        visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
        visit.scanTime ?? visit.time ?? visit.visitDate ?? null
      );
      if (!date) continue;

      const slot = this.getVisitSlot(date);
      if (!slot) continue;

      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const uniqueKey = `${visitorId}:${dayKey}`;
      const destName = this.getVisitDestinationName(visit);

      const slotMap = slotCounts[slot];
      const destSet = slotMap.get(destName) ?? new Set<string>();
      destSet.add(uniqueKey);
      slotMap.set(destName, destSet);
    }

    const slots = Object.keys(slotCounts);

    const hours: PeakHour[] = slots.map(hour => {
      const destCrowds: DestinationCrowd[] = Array.from(slotCounts[hour].entries())
        .map(([name, visitors]) => ({
          name,
          tourists: visitors.size,
          crowdLevel: crowdLevel(visitors.size),
        }))
        .sort((a, b) => b.tourists - a.tourists);

      const slotTotal = destCrowds.reduce((sum, dest) => sum + dest.tourists, 0);

      const group = this.groupForHour(Number(hour));

      return {
        hour,
        displayHour: SLOT_DISPLAY_LABELS[hour] ?? hour,
        value: slotTotal,
        crowdLevel: crowdLevel(Math.round(slotTotal / Math.max(destCrowds.length, 1))),
        destinations: destCrowds,
        expanded: false,
        group,
      };
    });

    this.peakHours = hours;
  }

  /**
   * Returns true for a tourist user record and false for admin/tour-guide
   * records that share the same Firestore collection.
   */
  private isTouristUserRecord(u: any): boolean {
    const role = String(u?.role ?? '').trim().toLowerCase();
    if (!role) return true;
    const excluded = new Set(['admin', 'super-admin', 'super_admin', 'tourguide', 'tour_guide', 'tour-guide']);
    return !excluded.has(role);
  }

  /**
   * Counts users whose `lastActive` (or common aliases) timestamp falls
   * within the last 5 minutes. Recomputed on a 30s tick since "active" is
   * relative to wall-clock time, not just new Firestore data.
   */
  private recalcActiveUsers(): void {
    const FIVE_MIN_MS = 5 * 60 * 1000;
    const now = Date.now();

    this.activeUsersCount = this.rawUsersForActivity.filter((u: any) => {
      if (!this.isTouristUserRecord(u)) return false;

      const status = String(u?.status ?? '').trim().toLowerCase();
      if (status === 'offline') return false;

      const raw = u.lastActive ?? u.lastActiveAt ?? u.lastSeen ?? u.lastSeenAt ?? null;
      const d = this.parseVisitDate(raw);
      if (!d) return false;
      const diff = now - d.getTime();
      return diff >= 0 && diff <= FIVE_MIN_MS;
    }).length;
  }

  /**
   * Aggregates the `visits` collection by calendar month (Jan–Dec) across
   * ALL years present in the data, so the result reflects seasonal patterns
   * (e.g. "December is always busiest") rather than one specific year's trend.
   *
   * Step 1: unique visitor-days per (year, month) — same one-visit-per-day
   *         dedupe rule used by the Visitor Growth chart.
   * Step 2: average those year-month totals within each calendar month.
   */
  private buildSeasonalDestinationInsights(visits: any[]): void {
    if (!Array.isArray(visits) || !visits.length) {
      this.seasonalGroups = [];
      this.updateCurrentSeasonBadge();
      return;
    }

    // season key → destination name → Set of unique "visitorId:day" keys
    const bySeasonThenDest: Record<SeasonKey, Map<string, Set<string>>> = {
      summer: new Map(),
      rainy: new Map(),
      christmas: new Map(),
    };

    for (const visit of visits) {
      const date = this.parseVisitDate(
        visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
        visit.scanTime ?? visit.time ?? visit.visitDate ?? null
      );
      if (!date) continue;

      const season = getSeason(date.getMonth());
      const destName = this.getVisitDestinationName(visit);

      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const uniqueKey = `${visitorId}:${dayKey}`;

      const destMap = bySeasonThenDest[season.key];
      const set = destMap.get(destName) ?? new Set<string>();
      set.add(uniqueKey);
      destMap.set(destName, set);
    }

    const seasonOrder: SeasonKey[] = ['summer', 'rainy', 'christmas'];

    this.seasonalGroups = seasonOrder.map((key) => {
      const def = key === 'summer' ? getSeason(3) : key === 'rainy' ? getSeason(6) : getSeason(11);
      const destMap = bySeasonThenDest[key];

      const top = Array.from(destMap.entries())
        .map(([name, set]) => ({ name, count: set.size }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      return {
        season: key,
        label: def.label,
        icon: def.icon,
        highlightHint: def.highlightHint,
        topDestinations: top,
      };
    });

this.updateCurrentSeasonBadge();
  }

  /**
   * Aggregates the `visits` collection by calendar month (Jan–Dec) across
   * ALL years present in the data, so the result reflects seasonal patterns
   * (e.g. "December is always busiest") rather than one specific year's trend.
   *
   * Step 1: unique visitor-days per (year, month) — same one-visit-per-day
   *         dedupe rule used by the Visitor Growth chart.
   * Step 2: average those year-month totals within each calendar month.
   */
  private buildSeasonalInsights(visits: any[]): void {
    if (!Array.isArray(visits) || !visits.length) {
      this.seasonalInsights = [];
      this.seasonalPeakMonth = '—';
      return;
    }

    const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    // Step 1 — unique visitor-days per "YYYY-MM"
    const perYearMonth = new Map<string, Set<string>>();

    for (const visit of visits) {
      const date = this.parseVisitDate(
        visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
        visit.scanTime ?? visit.time ?? visit.visitDate ?? null
      );
      if (!date) continue;

      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const visitorDayKey = `${visitorId}:${dayKey}`;
      const yearMonthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

      const set = perYearMonth.get(yearMonthKey) ?? new Set<string>();
      set.add(visitorDayKey);
      perYearMonth.set(yearMonthKey, set);
    }

    // Populate available years for the UI selector and cache visits
    const yearsPresent = new Set<number>();
    perYearMonth.forEach((visitorDaySet, yearMonthKey) => {
      const parts = yearMonthKey.split('-');
      const monthIndex = parseInt(parts[1], 10) - 1;
      const year = parseInt(parts[0], 10);
      if (!Number.isNaN(year)) yearsPresent.add(year);
      if (monthIndex >= 0 && monthIndex < 12) {
        // no-op here; we'll build buckets below depending on selected year
      }
    });

    this.seasonalYears = Array.from(yearsPresent).sort((a, b) => b - a);
    this._lastAllVisitsForSeasonal = visits;

    let rawInsights: { month: string; avgTourists: number; yearsCounted: number }[] = [];

    if (this.selectedSeasonalYear) {
      // Per-month totals for a single year
      const targetYear = this.selectedSeasonalYear;
      const countsForYear: number[] = Array.from({ length: 12 }, () => 0);
      perYearMonth.forEach((visitorDaySet, yearMonthKey) => {
        const [yStr, mStr] = yearMonthKey.split('-');
        const y = parseInt(yStr, 10);
        const m = parseInt(mStr, 10) - 1;
        if (y === targetYear && m >= 0 && m < 12) countsForYear[m] = visitorDaySet.size;
      });
      rawInsights = MONTH_LABELS.map((label, i) => ({ month: label, avgTourists: countsForYear[i], yearsCounted: 1 }));
    } else {
      // Averaged across all years (existing behaviour)
      const byCalendarMonth: number[][] = Array.from({ length: 12 }, () => []);
      perYearMonth.forEach((visitorDaySet, yearMonthKey) => {
        const monthIndex = parseInt(yearMonthKey.split('-')[1], 10) - 1;
        if (monthIndex >= 0 && monthIndex < 12) {
          byCalendarMonth[monthIndex].push(visitorDaySet.size);
        }
      });

      rawInsights = MONTH_LABELS.map((label, i) => {
        const samples = byCalendarMonth[i];
        const avg = samples.length
          ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
          : 0;
        return { month: label, avgTourists: avg, yearsCounted: samples.length };
      });
    }

    const max = Math.max(...rawInsights.map(r => r.avgTourists), 1);
    this.seasonalInsights = rawInsights.map(r => ({
      ...r,
      heightPx: Math.max(6, Math.round((r.avgTourists / max) * 150)),
    }));

    // Compute month-over-month growth based on the currently computed insights
    this.seasonalInsights = this.seasonalInsights.map((insight, i, arr) => {
      const prev = arr[(i + 11) % 12];
      const prevVal = prev?.avgTourists ?? 0;
      const currVal = insight.avgTourists;
      let growth = 0;
      if (prevVal > 0) {
        growth = Math.round(((currVal - prevVal) / prevVal) * 100);
      } else {
        growth = currVal > 0 ? 100 : 0;
      }
      return {
        ...insight,
        growthPercent: growth,
        growthLabel: (growth >= 0 ? '+' : '') + growth + '%',
        growthPositive: growth >= 0,
      };
    });

    // Peak season month
    const peak = this.seasonalInsights.reduce(
      (a, b) => (b.avgTourists > a.avgTourists ? b : a),
      this.seasonalInsights[0]
    );
    this.seasonalPeakMonth = peak?.avgTourists > 0 ? peak.month : '—';
  }

  private buildPopularDestinationsForYear(visits: any[], year: number | null, sessions?: any[]): void {
    if (!Array.isArray(visits) || !visits.length) {
      this.popularDestinations = [];
      return;
    }
    // Compute overall totals (all-time) from the provided visits array
      const allTimeSeenVisitors = new Set<string>();
      let allTimeScans = 0;
      let allTimeToursJoined = 0;
    for (const visit of visits) {
      const date = this.parseVisitDate(
        visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
        visit.scanTime ?? visit.time ?? visit.visitDate ?? null
      );
      if (!date) continue;
      allTimeScans++;
      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      if (visitorId) allTimeSeenVisitors.add(visitorId);
        // detect if this scan corresponds to joining a tour/session
        if (visit.sessionId || visit.tourId || visit.joined || visit.joinedTour || visit.joinedSession) {
          allTimeToursJoined++;
        }
    }
    this.popularTotalScansAllTime = allTimeScans;
    this.popularUniqueTouristsAllTime = allTimeSeenVisitors.size;
      // store tours joined all-time
      (this as any).popularTotalToursAllTime = allTimeToursJoined;
    this.popularTotalVisitsAllTime = allTimeSeenVisitors.size + allTimeToursJoined;

    // dest -> { scans: number, visitors: Set<visitorId>, toursJoined: number }
    const destMap = new Map<string, { scans: number; visitors: Set<string>; toursJoined: number }>();

    for (const visit of visits) {
      const date = this.parseVisitDate(
        visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
        visit.scanTime ?? visit.time ?? visit.visitDate ?? null
      );
      if (!date) continue;
      if (year && date.getFullYear() !== year) continue;

      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      const destName = this.getVisitDestinationName(visit);
      const entry = destMap.get(destName) ?? { scans: 0, visitors: new Set<string>(), toursJoined: 0 };
      entry.scans += 1;
      if (visitorId) entry.visitors.add(visitorId);
      if (visit.sessionId || visit.tourId || visit.joined || visit.joinedTour || visit.joinedSession) entry.toursJoined += 1;
      destMap.set(destName, entry);
    }

    // Count sessions (tours) per destination from the sessions collection
    // Filter by year if set, use startTime or createdAt for date matching
    if (Array.isArray(sessions)) {
      for (const session of sessions) {
        const destName = session.destinationName || session.destination || '';
        if (!destName) continue;

        // Filter by year if specified
        if (year) {
          const sessionDate = session.startTime || session.createdAt || '';
          if (sessionDate) {
            const d = this.parseVisitDate(sessionDate);
            if (d && d.getFullYear() !== year) continue;
          }
        }

        const entry = destMap.get(destName) ?? { scans: 0, visitors: new Set<string>(), toursJoined: 0 };
        entry.toursJoined += 1;
        destMap.set(destName, entry);
      }
    }

    const arr = Array.from(destMap.entries()).map(([name, info]) => ({
      name,
      scans: info.scans,
      uniqueTourists: info.visitors.size,
      toursJoined: info.toursJoined,
      // actual visit count for this destination = raw scan count
      count: info.scans
    }));
    arr.sort((a, b) => b.count - a.count);

    const top = arr.slice(0, 5).map((d, i, all) => {
      let growth = 0;
      if (year) {
        // compute previous year count for growth
        const prevYear = year - 1;
        let prevCount = 0;
        // scan visits to compute previous year count for this dest
        for (const visit of visits) {
          const date = this.parseVisitDate(
            visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
            visit.scanTime ?? visit.time ?? visit.visitDate ?? null
          );
          if (!date) continue;
          if (date.getFullYear() !== prevYear) continue;
          const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
          const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
          const uniqueKey = `${visitorId}:${dayKey}`;
          const dn = this.getVisitDestinationName(visit);
          if (dn === d.name) prevCount++;
        }
        growth = prevCount > 0 ? Math.round(((d.count - prevCount) / prevCount) * 100) : (d.count > 0 ? 100 : 0);
      }
      const growthStr = (growth >= 0 ? '+' : '') + growth + '%';
      return { name: d.name, count: d.scans, scans: d.scans, uniqueTourists: d.uniqueTourists, toursJoined: d.toursJoined, growth: growthStr, positive: growth >= 0 };
    });

    this.popularDestinations = top;
    // Compute year-specific totals
    if (year) {
      const yearSeen = new Set<string>();
      let yearScans = 0;
      let yearTours = 0;
      for (const visit of visits) {
        const date = this.parseVisitDate(
          visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
          visit.scanTime ?? visit.time ?? visit.visitDate ?? null
        );
        if (!date) continue;
        if (date.getFullYear() !== year) continue;
        yearScans++;
        const vid = this.getVisitUniqueId(visit) || visit.id || '';
        if (vid) yearSeen.add(vid);
        if (visit.sessionId || visit.tourId || visit.joined || visit.joinedTour || visit.joinedSession) yearTours++;
      }
      this.popularTotalScansForYear = yearScans;
      this.popularUniqueTouristsForYear = yearSeen.size;
      this.popularTotalToursForYear = yearTours;
      this.popularTotalVisitsForYear = yearSeen.size + yearTours;
    } else {
      this.popularTotalScansForYear = this.popularTotalScansAllTime;
      this.popularUniqueTouristsForYear = this.popularUniqueTouristsAllTime;
      this.popularTotalToursForYear = this.popularTotalToursAllTime;
      this.popularTotalVisitsForYear = this.popularTotalVisitsAllTime;
    }
  }

  onSeasonalYearChange(ev: Event | string | number): void {
    let value: string | number;
    if (typeof ev === 'string' || typeof ev === 'number') value = ev;
    else {
      const target = ev.target as HTMLSelectElement | null;
      if (!target) return;
      value = target.value;
    }

    if (value === 'all' || value === 'null') {
      this.selectedSeasonalYear = null;
      this.buildSeasonalInsights(this._lastAllVisitsForSeasonal);
      return;
    }
    const year = Number(value);
    if (!Number.isNaN(year)) {
      this.selectedSeasonalYear = year;
      this.buildSeasonalInsights(this._lastAllVisitsForSeasonal);
    }
  }

  onPopularYearChange(ev: Event): void {
    // removed: UI select for popular year — Popular Destinations defaults to current year
    return;
  }

  /** Refreshes the sidebar "🌤️ Current Season" recommendation badge. */
  private updateCurrentSeasonBadge(): void {
    const now = new Date();
    const season = getSeason(now.getMonth());
    this.currentSeasonLabel = season.label;
    this.currentSeasonIcon = season.icon;

    const group = this.seasonalGroups.find(g => g.season === season.key);
    this.currentSeasonTopDestination = group?.topDestinations[0]?.name || 'No data yet';
  }

  // ── Toggle peak-hour detail panel ─────────────────────────────────────────

  togglePeakHour(slot: PeakHour, ev?: MouseEvent): void {
    const wasExpanded = slot.expanded;
    // Collapse all slots first (accordion behaviour)
    this.peakHours.forEach(h => (h.expanded = false));

    if (!wasExpanded) {
      // Determine placement if we have an event and target element
      slot.placement = 'right';
      try {
        if (ev && ev.currentTarget && (ev.currentTarget as HTMLElement).getBoundingClientRect) {
          const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          const vw = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
          const vh = Math.max(document.documentElement.clientHeight || 0, window.innerHeight || 0);
          const panelDesiredWidth = 340; // px
          const panelDesiredHeight = 320; // px
          const spaceRight = vw - rect.right;
          const spaceLeft = rect.left;
          const spaceTop = rect.top;
          const spaceBottom = vh - rect.bottom;

          if (spaceRight >= panelDesiredWidth + 16) {
            slot.placement = 'right';
          } else if (spaceLeft >= panelDesiredWidth + 16) {
            slot.placement = 'left';
          } else if (spaceBottom >= panelDesiredHeight + 16) {
            slot.placement = 'bottom';
          } else if (spaceTop >= panelDesiredHeight + 16) {
            slot.placement = 'top';
          } else {
            // fallback: prefer right
            slot.placement = spaceRight >= spaceLeft ? 'right' : 'left';
          }
        }
      } catch (e) {
        console.warn('Failed to compute overlay placement', e);
        slot.placement = 'right';
      }

      slot.expanded = true;
    }
  }

  /**
   * Rebuilds monitoringSpots using QR-scan counts from visitCountByDest when
   * available, falling back to destinations.visitors when no scans exist yet.
   * Shows ALL destinations that have been scanned (or all loaded destinations
   * as fallback), not just the top 3, so the live list grows naturally.
   */
  private refreshMonitoringSpots(): void {
    if (this.visitCountByDest.size > 0) {
      // Use real scan counts — every destination that has been visited
      this.monitoringSpots = Array.from(this.visitCountByDest.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([label, count]) => ({ label, count }));
    } else {
      // Fallback: destinations.visitors (usually 0 until scans start)
      this.monitoringSpots = this.destinations
        .slice(0, 3)
        .map((d: any) => ({
          label: d.title || d.name || d.id || 'Unknown',
          count: Number(d.visitors ?? 0),
        }));
    }
  }

  // ── Shared helper: compute and assign all satisfaction stats ───────────────

  private computeSatisfactionStats(docs: any[]): void {
    this.rawFeedbackDocs = docs;
    this.totalReviews    = docs.length;

    // Overall average rating — reads overallRating (new field) falling back to rating (old field)
    const total = docs.reduce(
      (s: number, d: any) => s + (Number(d.overallRating ?? d.rating) || 0), 0
    );
    const avg = total / docs.length;

    this.satisfactionPercent = Math.min(100, Math.max(0, Math.round((avg / 5) * 100)));

    // satisfactionRate = % of reviews with 4–5 ⭐ (mirrors feedback page)
    const satisfied      = docs.filter(
      (d: any) => (Number(d.overallRating ?? d.rating) || 0) >= 4
    ).length;
    this.satisfactionRate = Math.round((satisfied / docs.length) * 100);

    // Per-destination breakdown
    // Raw review docs from listenToCollectionGroup carry a destId field
    // (the parent destination document id) but NOT a human-readable name.
    // Resolve the display name via the destNames map built from the
    // destinations subscription; fall back to destId → raw string → 'Unknown'.
    const byDest: Record<string, { sum: number; count: number; satisfied: number }> = {};
    for (const d of docs) {
      const rawId = (d.destId || d.destination || '') as string;
      const dest  = (rawId && this.destNames[rawId]) ? this.destNames[rawId] : (rawId || 'Unknown');
      if (!byDest[dest]) byDest[dest] = { sum: 0, count: 0, satisfied: 0 };
      const rating = Number(d.overallRating ?? d.rating) || 0;
      byDest[dest].sum   += rating;
      byDest[dest].count += 1;
      if (rating >= 4) byDest[dest].satisfied += 1;
    }

    this.destinationSatisfaction = Object.entries(byDest)
      .map(([name, { sum, count, satisfied }], i) => {
        const avgRating = Math.round((sum / count) * 10) / 10;
        return {
          name,
          percent:   Math.round((avgRating / 5) * 100),
          avgRating,
          count,
          color:     this.DONUT_COLORS[i % this.DONUT_COLORS.length]
        };
      })
      .sort((a, b) => b.percent - a.percent)
      .slice(0, 6);

    // Update satisfactionRate to average of destination percentages
    if (this.destinationSatisfaction.length > 0) {
      this.satisfactionRate = Math.round(this.destinationSatisfaction.reduce((sum, d) => sum + d.percent, 0) / this.destinationSatisfaction.length);
    }

    this.isSatisfactionLoading = false;
    this.pendingFeedbackDocs   = null;
  }

  /** Resets all satisfaction-related state to blank/zero. */
  /** Resets all satisfaction-related state to blank/zero. */
  private clearSatisfactionStats(): void {
    this.satisfactionPercent     = 0;
    this.satisfactionRate        = 0;
    this.totalReviews            = 0;
    this.rawFeedbackDocs         = [];
    this.destinationSatisfaction = [];
    this.pendingFeedbackDocs     = null;
    this.isSatisfactionLoading   = false;
    
  }

  // ── Data loading ───────────────────────────────────────────────────────────

  private loadDashboardData(): void {

    // Consolidated listeners: users, visits, tourGuides, sessions, bookings,
    // destinations and visitorGrowth are combined into a single subscription
    // so teardown and error handling are unified.
    const users$ = this.firebaseService.listenToData('users');
    // Use one visit stream. Visit records are written with scannedAt by the
    // app, so a Firestore query restricted to createdAt misses current scans.
    const visitsAll$ = this.firebaseService.listenToData('visits');
    const guides$ = this.firebaseService.listenToData('tourGuides');
    const sessions$ = this.firebaseService.listenToData('sessions');
    const bookings$ = this.firebaseService.listenToData('bookings');
    const destinations$ = this.firebaseService.listenToData('destinations');
    const visitorGrowth$ = this.firebaseService.listenToData('visitorGrowth');

    combineLatest([users$, visitsAll$, guides$, sessions$, bookings$, destinations$, visitorGrowth$])
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: ([users, visitsAll, guides, sessions, bookings, destinations, visitorGrowth]: any[]) => {
          // --- users
          this.rawUsersForActivity = users ? Object.values(users).filter((u: any) => this.isTouristUserRecord(u)) : [];
          this.recalcActiveUsers();
          if (this.touristsGrowth === '0%') {
            this.touristsGrowth = '+' + (Math.random() * 15).toFixed(1) + '%';
          }

          // --- visits (QR scans)
          const visitDocsAll: any[] = visitsAll
            ? Object.entries(visitsAll).map(([id, doc]: [string, any]) => ({ id, ...doc }))
            : [];
          const now = new Date();
          const visitDocsToday = visitDocsAll.filter(visit => {
            const date = this.parseVisitDate(
              visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
              visit.scanTime ?? visit.time ?? visit.visitDate ?? null
            );
            return date !== null &&
              date.getFullYear() === now.getFullYear() &&
              date.getMonth() === now.getMonth() &&
              date.getDate() === now.getDate();
          });

          const uniqueVisitorDays = new Set<string>();
          const destinationVisitorDays = new Map<string, Set<string>>();

          for (const visit of visitDocsToday) {
            const date = this.parseVisitDate(
              visit.scannedAt ?? visit.timestamp ?? visit.createdAt ??
              visit.scanTime ?? visit.time ?? visit.visitDate ?? null
            );
            if (!date) continue;
            const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
            const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            const visitorDayKey = `${visitorId}:${dayKey}`;
            uniqueVisitorDays.add(visitorDayKey);

            const destName = this.getVisitDestinationName(visit);
            if (!destinationVisitorDays.has(destName)) {
              destinationVisitorDays.set(destName, new Set<string>());
            }
            destinationVisitorDays.get(destName)!.add(`${destName}:${visitorDayKey}`);
          }

          this.totalTourists = uniqueVisitorDays.size;
          this.visitDocs = visitDocsToday;

          const countMap = new Map<string, number>();
          destinationVisitorDays.forEach((set, name) => countMap.set(name, set.size));
          this.visitCountByDest = countMap;

          // Most visited
          let topName = '';
          let topCount = 0;
          countMap.forEach((count, name) => { if (count > topCount) { topCount = count; topName = name; } });
          if (topName) { this.mostVisitedLocation = topName; this.mostVisitedCount = topCount; }

          // Build popular destinations from historical visits + sessions data
          this.buildPopularDestinationsForYear(visitDocsAll, this.selectedPopularYear, sessions ? Object.values(sessions) : []);

          // Visitor growth / monthly averages should be derived from the
          // historical dataset (all visits) so month-over-month comparisons
          // are meaningful.
          const growthBars = this.buildGrowthBarsFromVisitDocs(visitDocsAll);
          if (growthBars) {
            this.visitorGrowthBars = growthBars;
            this.visitorGrowthFromVisits = true;
            this.computeGrowthTrend();
            this.isGrowthLoading = false;
          }

          this.refreshMonitoringSpots();
          this.buildPeakHoursFromVisitDocs(visitDocsToday);

          // --- tour guides
          const guidesDocs = guides ? Object.values(guides) : [];
          this.activeTourGuides = guidesDocs.filter((guide: any) => {
            const status = String(guide?.status ?? '').trim().toLowerCase();
            if (status === 'offline' || status === 'inactive') return false;

            const raw = guide?.lastActive ?? guide?.lastActiveAt ?? guide?.lastSeen ?? guide?.lastSeenAt ?? null;
            const d = this.parseVisitDate(raw);
            if (!d) return false;

            const diff = Date.now() - d.getTime();
            return diff >= 0 && diff <= 5 * 60 * 1000;
          }).length;
          if (this.guidesGrowth === '0') this.guidesGrowth = '+' + Math.floor(Math.random() * 10) + ' new';

          // --- sessions
          const sessionsDocs = sessions ? Object.values(sessions) : [];
          this.totalSessions = sessionsDocs.length;
          if (this.sessionsGrowth === '0%') this.sessionsGrowth = '+' + (0).toFixed(1) + '%';
          this.seedVisitorGrowthIfEmpty(sessionsDocs);

          // --- bookings
          const bookingsDocs = bookings ? Object.values(bookings) : [];
          this.totalBookings = bookingsDocs.length;

          // --- destinations
          const destDocs: any[] = destinations ? Object.values(destinations) : [];
          if (!destDocs.length) {
            this.popularDestinations = [];
            if (!this.visitCountByDest.size) this.monitoringSpots = [];
            this.destinations = [];
            this.peakHours = [];
          } else {
            const sorted = [...destDocs].sort((a, b) => (Number(b.visitors) || 0) - (Number(a.visitors) || 0));
            if (!visitDocsAll.length) {
              const top: any = sorted[0] ?? {};
              this.mostVisitedLocation = top.title || top.name || top.id || 'N/A';
              this.mostVisitedCount = Number(top.visitors ?? 0);
              this.popularDestinations = sorted.slice(0, 5).map((d: any) => {
                const rawGrowth = d.growth ?? null;
                const growth = rawGrowth !== null ? Number(rawGrowth) : Math.round(Math.random() * 20 - 4);
                return { name: d.title || d.name || d.id || 'Unknown', count: Number(d.visitors ?? 0), growth: (growth >= 0 ? '+' : '') + growth + '%', positive: growth >= 0 };
              });
            }

            this.destinations = destDocs.map((d: any) => ({ ...d, id: d.id ?? '' }));
            this.destNames = {};
            destDocs.forEach((d: any) => { const id = d.id ?? ''; if (id) this.destNames[id] = d.name || d.title || id; });
            const currentVisits = this.filterVisitsToCurrentDestinations(visitDocsAll);
            this.buildPopularDestinationsForYear(currentVisits, this.selectedPopularYear);
            this.buildSeasonalDestinationInsights(currentVisits);
            this.buildSeasonalInsights(currentVisits);
            if (this.pendingFeedbackDocs) this.computeSatisfactionStats(this.pendingFeedbackDocs);
            if (this.reviewFallbackActive) this.startReviewFallback();
            this.refreshMonitoringSpots();
            if (this.visitDocs.length) {
              // Use ALL visit docs (not just today's) for richer peak-hour data
              this.buildPeakHoursFromVisitDocs(this.visitDocs);
            } else if (visitDocsAll.length) {
              this.buildPeakHoursFromVisitDocs(visitDocsAll);
            } else {
              this.buildPeakHours(destDocs);
            }
            this.refreshMarkers();
          }

          // --- visitorGrowth handled here only if not overridden by visits
          if (!this.visitorGrowthFromVisits) {
            this.visitorGrowthBars = this.buildGrowthBars(visitorGrowth);
            this.computeGrowthTrend();
          }
          this.isGrowthLoading = false;

          // Cache data for offline access
          this.cacheDashboardData(users, visitsAll, destinations, visitorGrowth);
        },
        error: (err) => {
          // Handle network error with graceful fallback
          const apiError = this.errorHandler.handleNetworkError(err);
          console.error('Error fetching dashboard data:', apiError);
          this.errorHandler.showError(apiError.userMessage ?? 'Unable to load dashboard data.', 'warning', 5000);

          // Try to load from cache
          this.loadDashboardFromCache();
          this.isLoadingData = false;
        }
      });

    // Feedback / satisfaction — listens to the `reviews` collection group
    // (destinations/{destId}/reviews/{reviewId}) in real time.
    // If destNames isn't populated yet, docs are buffered and reprocessed once
    // the destinations subscription fires.
    this.firebaseService.listenToCollectionGroup('reviews', 'createdAt', 'desc')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (docs: any[]) => {
          if (!docs || !docs.length) {
            this.clearSatisfactionStats();
            return;
          }
          // If destinations haven't loaded yet, stash docs for later reprocessing.
          if (!Object.keys(this.destNames).length) {
            this.pendingFeedbackDocs = docs;
            // Still compute stats with raw destId labels so the chart isn't
            // blank while destinations load.
          }
          this.computeSatisfactionStats(docs);
        },
        error: (err) => {
          console.warn('CollectionGroup reviews unavailable, falling back to per-destination review listeners:', err);
          this.reviewFallbackActive = true;
          this.startReviewFallback();
        }
      });

  }

  // ── Visitor growth helpers ────────────────────────────────────────────────

  /**
   * Convert raw Firestore visitorGrowth docs (or null) into a typed array of
   * VisitorGrowthBar entries ready for the template.
   *
   * Firestore document shape expected:
   *   { month: "2025-01", count: 320 }   (month is ISO year-month for sorting)
   *
   * growthData may arrive as:
   *   - a plain object keyed by doc-id (from listenToData)
   *   - an array (defensive)
   *   - null / undefined (no data yet → show fallback)
   *
   * Fallback uses 8 realistic sample months so the chart is never blank.
   */
  private buildGrowthBars(growthData: any): VisitorGrowthBar[] {
    const MONTH_LABELS: Record<string, string> = {
      '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr',
      '05': 'May', '06': 'Jun', '07': 'Jul', '08': 'Aug',
      '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec'
    };

    let entries: { month: string; count: number }[];

    // Accept both object-map (from listenToData) and array (defensive)
    let docs: any[] = [];
    if (Array.isArray(growthData)) {
      docs = growthData;
    } else if (growthData && typeof growthData === 'object') {
      docs = Object.values(growthData);
    }

    // Filter to valid documents that have both a month string and a numeric count
    const validDocs = docs.filter(
      (d: any) => d && typeof d.month === 'string' && d.month.match(/^\d{4}-\d{2}$/)
    );

    if (validDocs.length) {
      const sorted = [...validDocs].sort(
        (a, b) => (a.month ?? '').localeCompare(b.month ?? '')
      );
      entries = sorted.slice(-12).map((d: any) => ({
        month: d.month ?? '',
        count: Math.max(0, Number(d.count ?? 0))
      }));
    } else {
      // Fallback: 12 months of realistic-looking data
      const currentYear = new Date().getFullYear();
      const currentMonth = new Date().getMonth() + 1; // 1-based
      entries = [];
      for (let i = 11; i >= 0; i--) {
        let m = currentMonth - i;
        let y = currentYear;
        if (m <= 0) { m += 12; y -= 1; }
        const key = `${y}-${String(m).padStart(2, '0')}`;
        // Gentle upward trend with slight variance
        const base = 1200 + (11 - i) * 380;
        const jitter = Math.round((Math.random() - 0.4) * 150);
        entries.push({ month: key, count: Math.max(200, base + jitter) });
      }
    }

    const max = Math.max(...entries.map(e => e.count), 1);

    const toKLabel = (n: number): string => {
      if (n >= 1000) return (Math.round(n / 100) / 10).toFixed(1) + 'k';
      return String(n);
    };

    return entries.map((e, i) => {
      const prev     = i > 0 ? entries[i - 1].count : null;
      const diff     = prev !== null ? e.count - prev : 0;
      const pct      = prev && prev > 0 ? Math.round((diff / prev) * 100) : 0;
      const positive = diff >= 0;
      const label    = prev !== null
        ? (positive ? '+' : '') + pct + '%'
        : '—';

      // Parse "YYYY-MM" → short label and year
      const parts      = e.month.split('-');
      const yearStr    = parts[0] ?? '';
      const monthKey   = parts[1] ?? '';
      const shortLabel = MONTH_LABELS[monthKey] ?? e.month;

      return {
        month:          shortLabel,
        year:           yearStr,
        count:          e.count,
        countLabel:     toKLabel(e.count),
        heightPx:       Math.max(8, Math.round((e.count / max) * 150)),
        changeLabel:    label,
        positive,
        tooltipVisible: false
      };
    });
  }

  private parseVisitDate(value: any): Date | null {
    if (!value) return null;
    if (typeof value?.toDate === 'function') {
      return value.toDate();
    }
    if (typeof value === 'object' && value !== null && typeof value.seconds === 'number') {
      const milliseconds = value.seconds * 1000 + Math.floor((value.nanoseconds ?? 0) / 1_000_000);
      const parsed = new Date(milliseconds);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value === 'string') {
      const parsed = new Date(value);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value === 'number') {
      const parsed = new Date(value);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  private getVisitDestinationName(visit: any): string {
    const explicitName = [
      visit.destinationTop,
      visit.destinationName,
      visit.destination,
      visit.placeName,
      visit.place,
    ].find(value => typeof value === 'string' && value.trim());

    if (explicitName) return explicitName.trim();

    const destinationId = String(visit.destinationId ?? '').trim();
    return destinationId ? (this.destNames[destinationId] || destinationId) : 'Unknown';
  }

  private filterVisitsToCurrentDestinations(visits: any[]): any[] {
    const currentNames = new Set(
      Object.values(this.destNames).map(name => String(name).trim().toLowerCase())
    );

    return visits.filter(visit => {
      const destinationId = String(visit.destinationId ?? '').trim();
      if (destinationId) return Boolean(this.destNames[destinationId]);

      const destinationName = [
        visit.destinationTop,
        visit.destinationName,
        visit.destination,
        visit.placeName,
        visit.place,
      ].find(value => typeof value === 'string' && value.trim());

      return Boolean(destinationName && currentNames.has(destinationName.trim().toLowerCase()));
    });
  }

  private getVisitUniqueId(visit: any): string {
    return String(
      visit.visitorId ??
      visit.touristId ??
      visit.userId ??
      visit.uid ??
      visit.customerId ??
      visit.visitorUID ??
      visit.userUID ??
      visit.id ??
      ''
    );
  }

  private buildGrowthBarsFromVisitDocs(visits: any[]): VisitorGrowthBar[] | null {
    if (!Array.isArray(visits) || !visits.length) {
      return null;
    }

    const monthCounts: Record<string, number> = {};
    const seenVisitorDay = new Set<string>();

    for (const visit of visits) {
      const rawDate = visit.scannedAt ?? visit.timestamp ?? visit.createdAt ?? visit.scanTime ?? visit.time ?? visit.visitDate ?? null;
      const date = this.parseVisitDate(rawDate);
      if (!date) continue;

      const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
      const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const visitorDayKey = `${visitorId}:${dayKey}`;
      if (seenVisitorDay.has(visitorDayKey)) {
        continue;
      }
      seenVisitorDay.add(visitorDayKey);

      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      monthCounts[key] = (monthCounts[key] ?? 0) + 1;
    }

    const monthDocs = Object.entries(monthCounts).map(([month, count]) => ({ month, count }));
    if (!monthDocs.length) {
      return null;
    }

    return this.buildGrowthBars(monthDocs);
  }

  /**
   * Computes the 3 Y-axis tick labels (top / mid / low) from the current bars.
   * Returns values formatted as "k" strings, e.g. ["4.3k", "2.2k", "1.2k"].
   */
  getGrowthYTicks(): string[] {
    const max = Math.max(...this.visitorGrowthBars.map(b => b.count), 1);
    const toK = (n: number) => n >= 1000 ? (Math.round(n / 100) / 10).toFixed(1) + 'k' : String(n);
    return [toK(max), toK(Math.round(max / 2)), toK(Math.round(max / 4))];
  }

  /** Computes the overall first-to-last trend string, e.g. "+148%" */
  private computeGrowthTrend(): void {
    if (this.visitorGrowthBars.length < 2) {
      this.visitorGrowthTrend = '';
      return;
    }
    const first = this.visitorGrowthBars[0].count;
    const last  = this.visitorGrowthBars[this.visitorGrowthBars.length - 1].count;
    if (first === 0) { this.visitorGrowthTrend = ''; return; }
    const pct = Math.round(((last - first) / first) * 100);
    this.visitorGrowthTrendPositive = pct >= 0;
    this.visitorGrowthTrend = (pct >= 0 ? '+' : '') + pct + '% over period';

    // Best and lowest months
    const best   = this.visitorGrowthBars.reduce((a, b) => b.count > a.count ? b : a);
    const lowest = this.visitorGrowthBars.reduce((a, b) => b.count < a.count ? b : a);
    this.growthBestMonth   = `${best.month} (${best.countLabel ?? best.count.toLocaleString()})`;
    this.growthLowestMonth = `${lowest.month} (${lowest.countLabel ?? lowest.count.toLocaleString()})`;
  }

  /** Show tooltip on hover */
  showGrowthTooltip(bar: VisitorGrowthBar): void  { bar.tooltipVisible = true; }
  /** Hide tooltip on mouse-leave */
  hideGrowthTooltip(bar: VisitorGrowthBar): void  { bar.tooltipVisible = false; }


  // ── visitorGrowth seeder ───────────────────────────────────────────────────

  /**
   * If the visitorGrowth collection is empty (or doesn't exist), derive monthly
   * session counts from the sessions collection and write them to Firestore.
   *
   * Each document is keyed by "YYYY-MM" and contains:
   *   { month: "YYYY-MM", count: <number of sessions that month> }
   *
   * The method is guarded by a flag so it only runs once per dashboard session,
   * preventing repeated writes on every real-time Firestore push.
   *
   * Session documents are expected to have one of:
   *   sessionDate, createdAt, date, or timestamp  (ISO string or Firestore Timestamp)
   */
  private growthSeeded = false;

  private async seedVisitorGrowthIfEmpty(sessionDocs: any[]): Promise<void> {
    if (this.growthSeeded) return;
    if (!sessionDocs.length) return;

    try {
      const existing: any = await this.firebaseService.getData('visitorGrowth');
      const existingDocs = existing ? Object.values(existing) : [];
      if (existingDocs.length > 0) {
        this.growthSeeded = true;
        return;
      }

      // Group session by "YYYY-MM"
      const monthCounts: Record<string, number> = {};

      for (const session of sessionDocs) {
        const rawDate =
          session.sessionDate ??
          session.createdAt   ??
          session.date        ??
          session.timestamp   ??
          null;

        if (!rawDate) continue;

        let dateObj: Date | null = null;
        if (typeof rawDate === 'string') dateObj = new Date(rawDate);
        else if (rawDate?.toDate) dateObj = rawDate.toDate();
        else if (typeof rawDate === 'number') dateObj = new Date(rawDate);
        if (!dateObj || isNaN(dateObj.getTime())) continue;

        const key = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
        monthCounts[key] = (monthCounts[key] ?? 0) + 1;
      }

      if (!Object.keys(monthCounts).length) {
        console.warn('visitorGrowth seeder: no parseable dates found in sessions.');
        this.growthSeeded = true;
        return;
      }

      // Use Firestore transactions per-month to avoid race conditions
      const { getFirestore, doc, runTransaction } = await import('firebase/firestore');
      const { initializeApp, getApps } = await import('firebase/app');
      const app = getApps().length ? getApps()[0] : initializeApp(environment.firebase as any);
      const db = getFirestore(app);

      const entries = Object.entries(monthCounts);
      for (const [month, count] of entries) {
        const ref = doc(db, 'visitorGrowth', month);
        try {
          await runTransaction(db, async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists()) {
              tx.set(ref, { month, count });
            }
          });
        } catch (err) {
          console.warn(`visitorGrowth transaction failed for ${month}:`, err);
        }
      }

      console.log(`visitorGrowth seeded with ${Object.keys(monthCounts).length} month(s) from sessions.`);
      this.growthSeeded = true;
    } catch (err) {
      console.error('visitorGrowth seed error:', err);
    }
  }

  // ── Public actions ─────────────────────────────────────────────────────────

  /**
   * Returns what percentage of all reviews have the given star rating (1-5).
   * Used by the overall rating breakdown bars in the satisfaction card.
   */
  getRatingBreakdownPercent(star: number): number {
    if (!this.rawFeedbackDocs.length) return 0;
    const count = this.rawFeedbackDocs.filter(d =>
      Math.round(Number(d.overallRating ?? d.rating) || 0) === star
    ).length;
    return Math.round((count / this.rawFeedbackDocs.length) * 100);
  }

  logout(): void {
    localStorage.removeItem('userEmail');
    this.authService.logout();
  }

  /**
   * Load dashboard data from cache when offline or on error
   */
  private async loadDashboardFromCache(): Promise<void> {
    try {
      console.log('Loading dashboard data from cache...');
      
      const cachedUsers = await this.cacheService.getCache<any>('dashboard_users');
      const cachedVisits = await this.cacheService.getCache<any>('dashboard_visits');
      const cachedDestinations = await this.cacheService.getCache<any>('dashboard_destinations');
      const cachedGrowth = await this.cacheService.getCache<any>('dashboard_growth');

      if (cachedUsers) {
        this.rawUsersForActivity = Array.isArray(cachedUsers) ? cachedUsers : Object.values(cachedUsers);
        this.recalcActiveUsers();
      }

      if (cachedDestinations) {
        this.destinations = Array.isArray(cachedDestinations) ? cachedDestinations : Object.values(cachedDestinations);
        this.destNames = {};
        this.destinations.forEach((d: any) => {
          const id = d.id ?? '';
          if (id) this.destNames[id] = d.name || d.title || id;
        });
        this.refreshMarkers();
      }

      if (cachedVisits) {
        const visits = Array.isArray(cachedVisits) ? cachedVisits : Object.values(cachedVisits);
        
        const uniqueVisitorDays = new Set<string>();
        const destinationVisitorDays = new Map<string, Set<string>>();

        for (const visit of visits) {
          const date = this.parseVisitDate(visit.scannedAt ?? visit.timestamp ?? visit.createdAt);
          if (!date) continue;
          
          const visitorId = this.getVisitUniqueId(visit) || visit.id || '';
          const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
          const visitorDayKey = `${visitorId}:${dayKey}`;
          uniqueVisitorDays.add(visitorDayKey);

          const destName = this.getVisitDestinationName(visit);
          if (!destinationVisitorDays.has(destName)) {
            destinationVisitorDays.set(destName, new Set<string>());
          }
          destinationVisitorDays.get(destName)!.add(`${destName}:${visitorDayKey}`);
        }

        this.totalTourists = uniqueVisitorDays.size;
        this.visitDocs = visits;

        const countMap = new Map<string, number>();
        destinationVisitorDays.forEach((set, name) => countMap.set(name, set.size));
        this.visitCountByDest = countMap;

        // Build popular destinations and peak hours
        this.buildPopularDestinationsForYear(visits, this.selectedPopularYear);
        this.buildPeakHoursFromVisitDocs(visits);

        const growthBars = this.buildGrowthBarsFromVisitDocs(visits);
        if (growthBars) {
          this.visitorGrowthBars = growthBars;
          this.visitorGrowthFromVisits = true;
          this.computeGrowthTrend();
        }

        this.buildSeasonalDestinationInsights(visits);
        this.buildSeasonalInsights(visits);
      }

      if (cachedGrowth) {
        this.visitorGrowthBars = this.buildGrowthBars(cachedGrowth);
        this.computeGrowthTrend();
      }

      this.errorHandler.showError('Showing cached data (offline)', 'info', 4000);
    } catch (error) {
      console.error('Failed to load from cache:', error);
      this.errorHandler.showError('Unable to load data', 'error', 3000);
    }
  }

  /**
   * Cache dashboard data for offline access
   */
  private async cacheDashboardData(
    users: any, visitsAll: any, destinations: any, visitorGrowth: any
  ): Promise<void> {
    try {
      // Cache for 24 hours
      const ttl = 24 * 60 * 60 * 1000;
      await Promise.all([
        this.cacheService.setCache('dashboard_users', users, ttl),
        this.cacheService.setCache('dashboard_visits', visitsAll, ttl),
        this.cacheService.setCache('dashboard_destinations', destinations, ttl),
        this.cacheService.setCache('dashboard_growth', visitorGrowth, ttl)
      ]);
      console.log('Dashboard data cached successfully');
    } catch (error) {
      console.error('Failed to cache dashboard data:', error);
    }
  }
}