import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { Subscription } from 'rxjs';

import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';
import { FirebaseService } from '../../services/firebase.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import * as XLSX from 'xlsx';

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface MonthlyData {
  month: string;
  tourists: number;
  tours: number;
  growth: number;
}


interface DestinationStat {
  name: string;
  tourists: number;
  tours: number;
  growth: string;
  trend: 'up' | 'down' | 'stable';
}

// ─── Month labels ─────────────────────────────────────────────────────────────

const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// ─── Firestore collection names ───────────────────────────────────────────────
const COL_USERS        = 'users';
const COL_DESTINATIONS = 'destinations';
const EXCLUDED_USER_ROLES = new Set([
  'tourGuide', 'tour_guide', 'admin', 'superAdmin', 'super_admin'
]);

// ─── Year range ───────────────────────────────────────────────────────────────
// The selector covers the current year and prior years down to START_YEAR.
// If the app is running before START_YEAR, it still uses the current year.
const START_YEAR = 2026;

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-number-of-tourist',
  templateUrl: './number-of-tourist.page.html',
  styleUrls: ['./number-of-tourist.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent]
})
export class NumberOfTouristPage implements OnInit, OnDestroy {

  // Permissions
  isSuperAdmin:     boolean = false;
  canViewAnalytics: boolean = false;

  // UI states
  isLoading:          boolean = true;
  selectedPeriod:     string  = 'weekly';
  selectedYear:       number  = new Date().getFullYear();
  isGeneratingReport: boolean = false;

  // Stat cards (derived from live data)
  totalVisitsToday:    number = 0;
  totalTouristsToday:  number = 0;
  totalVisitsChange:   number = 0;
  monthlyGrowth:       number = 0;
  monthlyGrowthChange: number = 0;
  mostPopular:         string = '—';
  mostPopularCount:    number = 0;
  mostVisitedLocation: string = '';

  // Chart & table data
  monthlyData:     MonthlyData[]     = [];
  topDestinations: DestinationStat[] = [];

  /**
   * Available years: 2026 … current year (inclusive).
   * If the system clock is before 2026, the list contains only [2026].
   */
  availableYears: number[] = (() => {
    const current = new Date().getFullYear();
    const start   = Math.min(START_YEAR, current);
    const years: number[] = [];
    for (let y = current; y >= start; y--) years.push(y);
    return years;
  })();

  private usersSub$:        Subscription | undefined;
  private destinationsSub$: Subscription | undefined;
  private visitsSub$:        Subscription | undefined;
  private sessionsSub$:     Subscription | undefined;

  // Raw caches (refilter on period/year change without re-fetching)
  private rawUsers:        any[]                  = [];
  private rawDestinations: any[]                  = [];
  private rawSessions:     any[]                  = [];
  private visitsMap:       Map<string, number>    = new Map();
  private toursMap:        Map<string, number>    = new Map();
  private rawVisits:       any[]                  = [];

  constructor(
    private authService:     AuthService,
    private firebaseService: FirebaseService,
    private overlay:         OverlayService
  ) {}

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  ngOnInit() {
    this.isSuperAdmin     = this.authService.isSuperAdmin();
    this.canViewAnalytics = this.authService.hasAccess({ table: 'analyticsData', action: 'read' });
    this.loadUserAccounts();
    this.loadVisitCounts();
    this.loadSessions();
    this.loadDestinations();
  }

  ngOnDestroy() {
    this.usersSub$?.unsubscribe();
    this.destinationsSub$?.unsubscribe();
    this.visitsSub$?.unsubscribe();
    this.sessionsSub$?.unsubscribe();
  }

  // ─── Firestore loaders ─────────────────────────────────────────────────────

  /**
   * Subscribe to the users collection in real time and build sign-up analytics.
   *
   * Supported createdAt formats in Firestore:
   *   • Firestore Timestamp object  → { seconds, nanoseconds }
   *   • ISO string                  → "2026-03-15" or "2026-03-15T10:00:00Z"
   *   • Human-readable string       → "Mar 15, 2026"
   *   • Firestore server timestamp  → resolved by onSnapshot as a Timestamp
   */
  loadUserAccounts() {
    this.isLoading = true;

    this.usersSub$ = this.firebaseService
      .listenToData(COL_USERS)
      .subscribe({
        next: (data: Record<string, any> | null) => {
          this.rawUsers = data
            ? Object.values(data).filter((user: any) => !EXCLUDED_USER_ROLES.has(user.role ?? ''))
            : [];
          this.processAccounts();
          this.isLoading = false;
        },
        error: (err: any) => {
          console.error('Failed to load users:', err);
          this.isLoading = false;
        }
      });
  }

  /**
   * Subscribe to the `visits` collection in real time.
   * Each document represents one QR-code scan and carries a `destinationTop`
   * field with the destination title.  We count scans per title and store the
   * result in `visitsMap`, then rebuild the top-destinations table.
   */
  loadVisitCounts() {
    this.visitsSub$ = this.firebaseService
      .listenToData('visits')
      .subscribe({
        next: (data: Record<string, any> | null) => {
          const touristCountMap = new Map<string, number>();
          const toursCountMap = new Map<string, number>();
          // store raw visits for time-based aggregation
          this.rawVisits = data ? Object.values(data) : [];
          if (data) {
            Object.values(data).forEach((v: any) => {
              const title = v.destinationTop as string | undefined;
              if (!title) return;

              const isTouristScan = !!v.scannedAt && v.visitSource !== 'tour-session';
              const isTourVisit = !!(v.markedAsVisitAt || (v.visitSource === 'tour-session' && v.scannedAt));

              if (isTouristScan) {
                touristCountMap.set(title, (touristCountMap.get(title) ?? 0) + 1);
              }

              if (isTourVisit) {
                toursCountMap.set(title, (toursCountMap.get(title) ?? 0) + 1);
              }
            });
          }
          this.visitsMap = touristCountMap;
          this.toursMap = toursCountMap;
          this.rebuildTopDestinations();
        },
        error: (err: any) => console.error('Failed to load visits:', err)
      });
  }

  /**
   * Subscribe to the sessions collection to count tours per destination.
   * Sessions represent actual tour sessions created when guides generate QR codes.
   */
  loadSessions() {
    this.sessionsSub$ = this.firebaseService
      .listenToData('sessions')
      .subscribe({
        next: (data: Record<string, any> | null) => {
          if (!data) return;
          // Store raw sessions for time-based aggregation
          this.rawSessions = Object.values(data);

          const sessionTourMap = new Map<string, number>();
          for (const session of this.rawSessions) {
            const destName = session.destinationName || session.destination || '';
            if (!destName) continue;

            const hasCompletedStops = Array.isArray(session.completedStops) && session.completedStops.length > 0;
            const isEndedSession = session.status === 'ended';
            if (hasCompletedStops || isEndedSession) {
              const startTime = this.parseDate(session.startTime || session.createdAt);
              if (startTime && startTime.getFullYear() === this.selectedYear) {
                sessionTourMap.set(destName, (sessionTourMap.get(destName) ?? 0) + 1);
              }
            }
          }

          this.toursMap = new Map<string, number>([
            ...this.toursMap.entries(),
            ...sessionTourMap.entries(),
          ]);

          this.processAccounts();
        },
        error: (err: any) => console.error('Failed to load sessions:', err)
      });
  }

  /**
   * Subscribe to the destinations collection for the Top Destinations table.
   */
  loadDestinations() {
    this.destinationsSub$ = this.firebaseService
      .listenToData(COL_DESTINATIONS)
      .subscribe({
        next: (data: Record<string, any> | null) => {
          this.rawDestinations = data ? Object.values(data) : [];
          this.rebuildTopDestinations();
        },
        error: (err: any) => {
          console.error('Failed to load destinations:', err);
        }
      });
  }

  /** Merge destinations + QR-scan counts and refresh the table + stat cards. */
  private rebuildTopDestinations() {
    this.topDestinations = this.rawDestinations
      .map(raw => this.mapDestination(raw))
      .sort((a, b) => b.tourists - a.tourists);

    this.recalcMostPopular();
  }

  // ─── Data processing ───────────────────────────────────────────────────────

  private getTouristVisitDates(year: number): Date[] {
    return this.rawVisits
      .filter((v: any) => v.visitSource !== 'tour-session' && !v.markedAsVisitAt)
      .map((v: any) => this.parseDate(v.scannedAt ?? v.timestamp ?? v.createdAt))
      .filter((d): d is Date => !!d && d.getFullYear() === year);
  }

  private getTourVisitDates(year: number): Date[] {
    const visitDates = this.rawVisits
      .filter((v: any) => !!v.markedAsVisitAt || v.visitSource === 'tour-session')
      .map((v: any) => this.parseDate(v.markedAsVisitAt ?? v.scannedAt ?? v.timestamp ?? v.createdAt))
      .filter((d): d is Date => !!d && d.getFullYear() === year);

    const sessionDates = this.rawSessions
      .filter((s: any) => {
        const hasCompletedStops = Array.isArray(s.completedStops) && s.completedStops.length > 0;
        return hasCompletedStops || s.status === 'ended';
      })
      .map((s: any) => this.parseDate(s.startTime ?? s.createdAt))
      .filter((d): d is Date => !!d && d.getFullYear() === year);

    return [...visitDates, ...sessionDates];
  }

  processAccounts() {
    const touristVisitDates = this.getTouristVisitDates(this.selectedYear);
    const tourVisitDates = this.getTourVisitDates(this.selectedYear);

    let result: MonthlyData[];

    if (this.selectedPeriod === 'weekly') {
      const monthIndex = this.getLatestMonthIndex();
      const allVisitDates = [...touristVisitDates, ...tourVisitDates];
      if (allVisitDates.length > 0) {
        result = this.buildWeeklyDataForMonth(monthIndex, touristVisitDates, tourVisitDates);
      } else {
        const accountsForYear = this.rawUsers
          .map(u => this.parseDate(u.createdAt ?? u.tourDate ?? u.date ?? u.timestamp))
          .filter((d): d is Date => !!d && d.getFullYear() === this.selectedYear);
        result = this.buildWeeklyDataForMonth(monthIndex, accountsForYear);
      }
    } else if (this.selectedPeriod === 'yearly') {
      const yearlyMap: Record<number, { tourists: number; tours: number }> = {};
      this.availableYears.forEach(year => yearlyMap[year] = { tourists: 0, tours: 0 });

      // Tourists = QR scans only (NOT tour-session visits)
      const touristDates = this.rawVisits
        .filter((v: any) => v.visitSource !== 'tour-session' && !v.markedAsVisitAt)
        .map(v => this.parseDate(v.scannedAt ?? v.timestamp ?? v.createdAt))
        .filter((d): d is Date => !!d && this.availableYears.includes(d.getFullYear()));

      // Tours = tour-session visits + sessions with completed stops
      const tourDates = [
        ...this.rawVisits
          .filter((v: any) => v.visitSource === 'tour-session' || v.markedAsVisitAt)
          .map(v => this.parseDate(v.markedAsVisitAt ?? v.scannedAt ?? v.timestamp ?? v.createdAt)),
        ...this.rawSessions
          .filter((s: any) => (Array.isArray(s.completedStops) && s.completedStops.length > 0) || s.status === 'ended')
          .map((s: any) => this.parseDate(s.startTime ?? s.createdAt)),
      ].filter((d): d is Date => !!d && this.availableYears.includes(d.getFullYear()));

      touristDates.forEach(d => {
        const y = d.getFullYear();
        if (yearlyMap[y]) yearlyMap[y].tourists += 1;
      });

      tourDates.forEach(d => {
        const y = d.getFullYear();
        if (yearlyMap[y]) yearlyMap[y].tours += 1;
      });

      result = this.availableYears.map((year) => ({
        month: String(year),
        tourists: yearlyMap[year]?.tourists ?? 0,
        tours: yearlyMap[year]?.tours ?? 0,
        growth: 0
      }));

      for (let i = 1; i < result.length; i++) {
        const prev = result[i - 1].tourists;
        result[i].growth = prev > 0
          ? Math.round(((result[i].tourists - prev) / prev) * 1000) / 10
          : 0;
      }
    } else {
      const monthMap: Record<number, { tourists: number; tours: number }> = {};
      for (let i = 0; i < 12; i++) monthMap[i] = { tourists: 0, tours: 0 };

      if (touristVisitDates.length > 0) {
        touristVisitDates.forEach(date => {
          const m = date.getMonth();
          monthMap[m].tourists += 1;
        });
      } else {
        const accountsForYear = this.rawUsers
          .map(u => this.parseDate(u.createdAt ?? u.tourDate ?? u.date ?? u.timestamp))
          .filter((d): d is Date => !!d && d.getFullYear() === this.selectedYear);
        accountsForYear.forEach(d => {
          const m = d.getMonth();
          monthMap[m].tourists += 1;
        });
      }

      if (tourVisitDates.length > 0) {
        tourVisitDates.forEach(date => {
          const m = date.getMonth();
          monthMap[m].tours += 1;
        });
      }

      result = MONTH_LABELS.map((label, i) => ({
        month: label,
        tourists: monthMap[i].tourists,
        tours: monthMap[i].tours,
        growth: 0
      }));

      for (let i = 1; i < result.length; i++) {
        const prev = result[i - 1].tourists;
        result[i].growth = prev > 0
          ? Math.round(((result[i].tourists - prev) / prev) * 1000) / 10
          : 0;
      }
    }

    this.monthlyData = this.trimByPeriod(result);
    this.recalcSummaryStats();
  }

  private getLatestMonthIndex(): number {
    const currentYear = new Date().getFullYear();
    if (this.selectedYear === currentYear) {
      return new Date().getMonth();
    }
    return 11; // December for previous years
  }

  private buildWeeklyDataForMonth(monthIndex: number, touristDates: Date[], tourDates?: Date[]): MonthlyData[] {
    const daysInMonth = new Date(this.selectedYear, monthIndex + 1, 0).getDate();
    const totalWeeks = Math.max(4, Math.ceil(daysInMonth / 7));
    const weekMap: Record<number, { tourists: number; tours: number }> = {};

    for (let i = 1; i <= totalWeeks; i++) {
      weekMap[i] = { tourists: 0, tours: 0 };
    }

    // Tourists from QR scans
    touristDates.filter(d => d.getMonth() === monthIndex).forEach(d => {
      const weekNumber = Math.min(Math.ceil(d.getDate() / 7), totalWeeks);
      weekMap[weekNumber].tourists += 1;
    });

    // Tours from tour-session visits
    if (tourDates) {
      tourDates.filter(d => d.getMonth() === monthIndex).forEach(d => {
        const weekNumber = Math.min(Math.ceil(d.getDate() / 7), totalWeeks);
        weekMap[weekNumber].tours += 1;
      });
    } else {
      // Fallback: use tourist dates for both if no separate tour dates
      touristDates.filter(d => d.getMonth() === monthIndex).forEach(d => {
        const weekNumber = Math.min(Math.ceil(d.getDate() / 7), totalWeeks);
        weekMap[weekNumber].tours += 1;
      });
    }

    const result: MonthlyData[] = Array.from({ length: totalWeeks }, (_, index) => ({
      month: `Week ${index + 1}`,
      tourists: weekMap[index + 1].tourists,
      tours: weekMap[index + 1].tours,
      growth: 0
    }));

    for (let i = 1; i < result.length; i++) {
      const prev = result[i - 1].tourists;
      result[i].growth = prev > 0
        ? Math.round(((result[i].tourists - prev) / prev) * 1000) / 10
        : 0;
    }

    return result;
  }

  private trimByPeriod(data: MonthlyData[]): MonthlyData[] {
    switch (this.selectedPeriod) {
      case 'weekly':
        return data;
      case 'monthly': {
        const latestMonth = this.getLatestMonthIndex();
        const start = Math.max(0, latestMonth - 5);
        return data.slice(start, latestMonth + 1);
      }
      case 'yearly':
        return data;
      default:
        return data;
    }
  }

  private recalcSummaryStats() {
    if (this.monthlyData.length === 0) return;

    const totalSelectedVisits = this.getTotalTourists() + this.getTotalTours();
    const previousBucketTotal = this.monthlyData.length > 1
      ? this.monthlyData[this.monthlyData.length - 2].tourists + this.monthlyData[this.monthlyData.length - 2].tours
      : 0;

    this.totalVisitsToday   = totalSelectedVisits;
    this.totalTouristsToday = totalSelectedVisits;
    this.totalVisitsChange  = previousBucketTotal > 0
      ? Math.round(((totalSelectedVisits - previousBucketTotal) / previousBucketTotal) * 1000) / 10
      : 0;

    const withData = this.monthlyData.filter(m => m.tourists > 0);
    const latest   = withData[withData.length - 1];
    const previous = withData[withData.length - 2];

    this.monthlyGrowth       = latest?.growth ?? 0;
    this.monthlyGrowthChange = previous?.growth ?? 0;
  }

  private recalcMostPopular() {
    if (this.topDestinations.length === 0) { this.mostPopular = '—'; return; }
    const top = this.topDestinations[0];
    this.mostPopular      = top.name;
    this.mostPopularCount = top.tourists;
  }

  // ─── Mappers ───────────────────────────────────────────────────────────────

  private mapDestination(raw: any): DestinationStat {
    const title = raw.title ?? raw.name ?? '';

    const touristScans = this.visitsMap.get(title) ?? 0;
    const tourVisits = this.toursMap.get(title) ?? 0;
    const docVisits = Number(raw.visits ?? raw.tourists) || 0;
    const tourists = touristScans > 0 ? touristScans : docVisits;
    const tours = tourVisits > 0 ? tourVisits : Number(raw.tours) || 0;
    const growthRaw: string = raw.growth ?? (tourists > 0 ? '0%' : '0%');
    const growthNum = parseFloat(growthRaw);
    const trend: 'up' | 'down' | 'stable' =
      raw.trend ?? (growthNum > 0 ? 'up' : growthNum < 0 ? 'down' : 'stable');

    return { name: title, tourists, tours, growth: growthRaw, trend };
  }

  /**
   * Parse a user account creation date that may be:
   *  • A Firestore Timestamp object  { seconds: number, nanoseconds: number }
   *  • A plain JavaScript Date
   *  • An ISO / human-readable string ("2026-03-15", "Mar 15, 2026", etc.)
   *  • A Unix epoch number (seconds or milliseconds)
   */
  private parseDate(raw: any): Date | null {
    if (!raw) return null;

    // Firestore Timestamp (has .toDate() method or { seconds, nanoseconds })
    if (typeof raw.toDate === 'function') {
      return raw.toDate() as Date;
    }

    // Plain object with seconds field (serialised Firestore Timestamp)
    if (typeof raw === 'object' && typeof raw.seconds === 'number') {
      return new Date(raw.seconds * 1000);
    }

    // Already a JS Date
    if (raw instanceof Date) {
      return isNaN(raw.getTime()) ? null : raw;
    }

    // Number: treat values > 1e10 as ms, smaller as seconds
    if (typeof raw === 'number') {
      const ms = raw > 1e10 ? raw : raw * 1000;
      const d  = new Date(ms);
      return isNaN(d.getTime()) ? null : d;
    }

    // String
    if (typeof raw === 'string') {
      const d = new Date(raw);
      return isNaN(d.getTime()) ? null : d;
    }

    return null;
  }

  // ─── Period / year controls ────────────────────────────────────────────────

  changePeriod(period: string) {
    this.selectedPeriod = period;
    this.processAccounts();
  }

  changeYear(year: number) {
    this.selectedYear = Number(year);
    this.processAccounts();
  }

  // ─── Chart helpers ─────────────────────────────────────────────────────────

  getMaxTourists(): number {
    return Math.max(1, ...this.monthlyData.map(d => d.tourists));
  }

  getMaxTours(): number {
    return Math.max(1, ...this.monthlyData.map(d => d.tours));
  }

  getChartScaleMax(): number {
    return this.monthlyData.reduce((max, data) => {
      return Math.max(max, data.tourists, data.tours);
    }, 1);
  }

  // ─── Analytics helpers ─────────────────────────────────────────────────────

  getTotalTourists(): number {
    return this.monthlyData.reduce((s, d) => s + d.tourists, 0);
  }

  getTotalTours(): number {
    return this.monthlyData.reduce((s, d) => s + d.tours, 0);
  }

  calculateGrowthRate(current: number, previous: number): number {
    if (previous === 0) return 0;
    return Math.round(((current - previous) / previous) * 1000) / 10;
  }

  getOverallGrowth(): number {
    if (this.monthlyData.length < 2) return 0;
    return this.calculateGrowthRate(
      this.monthlyData[this.monthlyData.length - 1].tourists,
      this.monthlyData[0].tourists
    );
  }

  getBusiestMonth(): string {
    if (!this.monthlyData.length) return '';
    return this.monthlyData.reduce((max, cur) =>
      cur.tourists > max.tourists ? cur : max
    ).month;
  }

  forecastNextMonth(): number {
    if (this.monthlyData.length < 3) return 0;
    const last3  = this.monthlyData.slice(-3).map(d => d.tourists);
    const avg    = last3.reduce((a, b) => a + b, 0) / 3;
    const growth = (this.monthlyData[this.monthlyData.length - 1].growth ?? 0) / 100;
    return Math.round(avg * (1 + growth));
  }

  compareWithPreviousPeriod(): { tourists: number; tours: number } {
    if (this.monthlyData.length < 2) return { tourists: 0, tours: 0 };
    const cur  = this.monthlyData[this.monthlyData.length - 1];
    const prev = this.monthlyData[this.monthlyData.length - 2];
    return {
      tourists: this.calculateGrowthRate(cur.tourists, prev.tourists),
      tours:    this.calculateGrowthRate(cur.tours,    prev.tours)
    };
  }

  // ─── Report generation (real .xlsx via SheetJS) ────────────────────────────

  /**
   * Builds a formatted, multi-sheet Excel workbook:
   *   Summary          — headline stats for the selected period/year
   *   Monthly Data      — the chart's underlying month-by-month figures
   *   Top Destinations  — the destinations table
   */
  generateExcelReport() {
    if (!this.canViewAnalytics) return;
    this.isGeneratingReport = true;

    setTimeout(() => {
      try {
        const generatedAt = new Date().toLocaleString();

        const summaryRows = [
          ['INDIVIDUALS & GROUP TOURS ANALYTICS REPORT'],
          [`Generated: ${generatedAt}`],
          [`Period: ${this.selectedPeriod} — Year: ${this.selectedYear}`],
          ['Metric', 'Value'],
          ['Total (Latest Month)', this.totalTouristsToday],
          ['Monthly Growth', `${this.monthlyGrowth}%`],
          ['Most Popular Destination', `${this.mostPopular} (${this.mostPopularCount} visits)`],
          ['Total Individuals (selected range)', this.getTotalTourists()],
        ];

        const monthlyRows = [
          ['Month', 'Individuals', 'Group Tours', 'Growth %'],
          ...this.monthlyData.map(m => [m.month, m.tourists, m.tours, m.growth]),
        ];

        const destRows = [
          ['Destination', 'Individuals', 'Group Tours', 'Growth', 'Trend'],
          ...this.topDestinations.map(d => [d.name, d.tourists, d.tours, d.growth, d.trend]),
        ];

        const wb = XLSX.utils.book_new();

        const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
        wsSummary['!cols'] = [{ wch: 34 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

        const wsMonthly = XLSX.utils.aoa_to_sheet(monthlyRows);
        wsMonthly['!cols'] = [{ wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 12 }];
        XLSX.utils.book_append_sheet(wb, wsMonthly, 'Monthly Data');

        const wsDest = XLSX.utils.aoa_to_sheet(destRows);
        wsDest['!cols'] = [{ wch: 24 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }];
        XLSX.utils.book_append_sheet(wb, wsDest, 'Top Destinations');

        XLSX.writeFile(wb, `analytics_report_${this.selectedPeriod}_${this.selectedYear}.xlsx`);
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
   * Reflects whatever period/year is currently selected on screen.
   */
  exportData() {
    if (!this.canViewAnalytics) return;
    try {
      const wb = XLSX.utils.book_new();

      const monthlySheet = XLSX.utils.json_to_sheet(
        this.monthlyData.map(m => ({
          Month: m.month,
          Individuals: m.tourists,
          'Group Tours': m.tours,
          'Growth %': m.growth,
        }))
      );
      XLSX.utils.book_append_sheet(wb, monthlySheet, 'Monthly Data');

      const destSheet = XLSX.utils.json_to_sheet(
        this.topDestinations.map(d => ({
          Destination: d.name,
          Individuals: d.tourists,
          'Group Tours': d.tours,
          Growth: d.growth,
          Trend: d.trend,
        }))
      );
      XLSX.utils.book_append_sheet(wb, destSheet, 'Top Destinations');

      XLSX.writeFile(wb, `analytics_data_${this.selectedPeriod}_${this.selectedYear}.xlsx`);
    } catch (err) {
      console.error('Failed to export data:', err);
      this.overlay.show('Failed to export data. Please try again.', 'Error');
    }
  }

  logout() { this.authService.logout(); }
}