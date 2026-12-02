import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { DateUtilsService } from '../../services/date-utils.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { FirebaseService } from '../../services/firebase.service';
import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore,
  collection,
  collectionGroup,
  query,
  orderBy,
  onSnapshot,
  deleteDoc,
  doc,
  getDocs,
  DocumentData,
  QueryDocumentSnapshot,
  Firestore,
  Unsubscribe
} from 'firebase/firestore';
import { environment } from '../../../environments/environment';
import { getFunctions, httpsCallable } from 'firebase/functions';
import * as XLSX from 'xlsx';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

// ── Interfaces ────────────────────────────────────────────────────────────────

/**
 * Shape of a review document at:
 *   destinations/{destId}/reviews/{userId}
 *
 * Fields written by WriteReviewModal:
 *   userId, authorName, authorAvatar, anonymous,
 *   overallRating, detailedRatings, feeling, review (text body),
 *   visitDate, companion, duration, allowVenueReply,
 *   photos  ← array of base64 strings (was photoBase64s in older builds),
 *   createdAt (serverTimestamp), updatedAt (serverTimestamp)
 */
interface Feedback {
  id: string;          // Firestore doc id (= userId)
  userId?: string;
  destId: string;      // parent destination doc id (used for delete path)
  name: string;        // authorName or 'Anonymous'
  destination: string; // resolved from parent destination doc
  rating: number;
  comment: string;     // review text body
  feeling: string;     // one-line summary
  date: string;        // formatted createdAt
  companion?: string;
  duration?: string;
  visitDate?: string;
  photos?: string[];   // base64 image strings from 'photos' field
  replies: FeedbackReply[];
}

interface FeedbackReply {
  authorName: string;
  text: string;
  createdAt?: string;
  isVenue?: boolean;
}

interface PopularSpot {
  rank: number;
  name: string;
  rating: number;
  reviews: number;
  satisfaction: number;
}

/**
 * Shape of a tour-guide feedback document at:
 *   feedback/{sessionId_touristId}
 *
 * Written by feedbackService.ts (submitGuideFeedback) when a tourist
 * scans the guide's QR code after a tour session and rates the guide.
 * Fields: sessionId, guideId, guideName, destinationId, destinationName,
 *         touristId, touristName, rating, categoryRatings, comment, createdAt
 */
interface GuideFeedback {
  id: string;
  sessionId: string;
  guideId: string;
  guideName: string;
  destinationId: string;
  destinationName: string;
  tourTypeName: string;
  touristId: string;
  touristName: string;
  rating: number;
  categoryRatings: {
    knowledge?: number;
    friendliness?: number;
    punctuality?: number;
    communication?: number;
  };
  comment: string;
  date: string;
}

interface PopularGuide {
  rank: number;
  name: string;
  rating: number;
  reviews: number;
}

// ── Component ─────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-feedback-ratings',
  templateUrl: './feedback-rating.page.html',
  styleUrls: ['./feedback-rating.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent]
})
export class FeedbackRatingsPage implements OnInit, OnDestroy {

  // Permission
  isSuperAdmin: boolean       = false;
  canReadFeedback: boolean   = false;
  canDeleteFeedback: boolean = false;

  // UI states
  isLoading: boolean          = false;
  isFetching: boolean         = false;
  isGuideFetching: boolean    = true;
  isGeneratingReport: boolean = false;
  showFeedbackModal: boolean = false;
  selectedFeedback: Feedback | null = null;
  errorMessage: string       = '';

  // Which feedback section is currently shown (they share one page)
  activeTab: 'destination' | 'guide' = 'destination';

  // Filters
  filterDestination: string  = '';
  filterRating: string       = '';

  // Pagination
  currentPage: number  = 1;
  itemsPerPage: number = 10;
  totalItems: number   = 0;

  // Summary statistics
  overallRating: number       = 0;
  totalReviews: number        = 0;
  topRatedDestination: string = '—';
  topRatedScore: number       = 0;
  mostReviewedSpot: string    = '—';
  mostReviewedCount: number   = 0;
  satisfactionRate: number    = 0;

  // Data arrays
  popularSpots: PopularSpot[] = [];
  reviews: Feedback[]         = [];
  filteredReviews: Feedback[] = [];

  // ── Tour Guide Feedback (from QR-scan flow, collection: 'feedback') ────────
  guideFeedback: GuideFeedback[]         = [];
  filteredGuideFeedback: GuideFeedback[] = [];
  selectedGuideFeedback: GuideFeedback | null = null;
  showGuideFeedbackModal: boolean = false;

  filterGuideName: string   = '';
  filterGuideRating: string = '';

  guideCurrentPage: number  = 1;
  guideItemsPerPage: number = 10;
  guideTotalItems: number   = 0;

  overallGuideRating: number  = 0;
  totalGuideFeedback: number  = 0;
  topRatedGuide: string       = '—';
  topRatedGuideScore: number  = 0;
  popularGuides: PopularGuide[] = [];

  private guideFeedbackUnsub: Unsubscribe | null = null;

  // Destination name map (id → name) built once and reused by the listener
  private destNames: Record<string, string> = {};
  private destImages: Record<string, string> = {}; 
  private sessionTourTypes: Record<string, string> = {};
  private db: Firestore = getFirestore(firebaseApp);

  // Real-time listener unsubscribe handles
  private reviewsUnsub: Unsubscribe | null = null;
  private destListenerUnsub: Unsubscribe | null = null;

  constructor(
    private authService: AuthService,
    private firebaseService: FirebaseService,
    private dateUtils: DateUtilsService
  ) {}

  async ngOnInit() {
    this.setPermissions();
    this.isSuperAdmin = this.authService.isSuperAdmin();
    await this.buildDestNameMap();
    await this.buildSessionTourTypeMap();
    this.subscribeDestinationUpdates();
    this.subscribeReviews();
    this.subscribeGuideFeedback();
  }

  ngOnDestroy() {
    this.reviewsUnsub?.();
    this.guideFeedbackUnsub?.();
    this.destListenerUnsub?.();
  }

  // ── Date helpers ──────────────────────────────────────────────────────────

  private parseFirestoreDate(value: any): string {
    return this.dateUtils.parseFirestoreDate(value);
  }

  // ── Step 1: build destination name map (one-time fetch) ───────────────────

  private async buildDestNameMap() {
    try {
      const destSnap = await getDocs(collection(this.db, 'destinations'));
      this.destNames = {};
      destSnap.docs.forEach(d => {
        const data = d.data();
        this.destNames[d.id] = data['name'] || data['title'] || d.id;
        this.destImages[d.id] = data['imageUrl'] || '';
      });
    } catch (err) {
      console.error('[feedback-rating] Error fetching destinations:', err);
    }
  }

  private async buildSessionTourTypeMap() {
    try {
      const sessionSnap = await getDocs(collection(this.db, 'sessions'));
      this.sessionTourTypes = {};
      sessionSnap.docs.forEach(session => {
        const data = session.data();
        this.sessionTourTypes[session.id] = data['tourTypeName'] || '';
      });
    } catch (err) {
      console.error('[feedback-rating] Error fetching session tour types:', err);
    }
  }

  /**
   * Subscribe to real-time destination updates so the name map stays fresh
   * when destinations are created, renamed, or deleted.
   */
  private subscribeDestinationUpdates() {
    try {
      this.destListenerUnsub = onSnapshot(
        collection(this.db, 'destinations'),
        snap => {
          snap.docs.forEach(d => {
            const data = d.data();
            this.destNames[d.id] = data['name'] || data['title'] || d.id;
            this.destImages[d.id] = data['imageUrl'] || '';
          });
        },
        err => console.error('[feedback-rating] destination listener error:', err)
      );
    } catch (err) {
      console.error('[feedback-rating] subscribeDestinationUpdates failed:', err);
    }
  }

  getDestinationImage(destId: string): string {
  return this.destImages[destId] || '';
  }

  // ── Step 2: real-time listener on reviews collectionGroup ─────────────────
  /**
   * Uses onSnapshot on collectionGroup('reviews') for instant updates.
   * Every time a tourist submits or edits a review in the app, the admin
   * dashboard refreshes automatically without reloading the page.
   *
   * Falls back to per-destination listeners if the composite index is missing.
   *
   * Firestore index required (create in Firebase Console):
   *   Collection group: reviews
   *   Field: createdAt  Direction: Descending
   */
  private subscribeReviews() {
    this.isFetching = true;
    this.errorMessage = '';

    const processSnapshot = (docs: QueryDocumentSnapshot<DocumentData>[]) => {
      this.reviews = docs.map(d => this.docToFeedback(d));
      this.applyFilters();
      this.computeStats();
      this.isFetching = false;
    };

    try {
      // Try collectionGroup with ordering (needs composite index)
      this.reviewsUnsub = onSnapshot(
        query(collectionGroup(this.db, 'reviews'), orderBy('createdAt', 'desc')),
        snap => processSnapshot(snap.docs),
        err  => {
          console.warn('[feedback-rating] collectionGroup index missing, falling back:', err?.message);
          // Unsubscribe the failed listener before setting up fallback
          this.reviewsUnsub?.();
          this.subscribeFallback(processSnapshot);
        }
      );
    } catch (err) {
      console.error('[feedback-rating] onSnapshot setup failed:', err);
      this.subscribeFallback(processSnapshot);
    }
  }

  /**
   * Fallback: attach individual onSnapshot listeners per destination.
   * Less efficient but works without the composite index.
   */
  private subscribeFallback(
    processSnapshot: (docs: QueryDocumentSnapshot<DocumentData>[]) => void
  ) {
    // Collect all docs across destinations into one merged array
    const destIds      = Object.keys(this.destNames);
    const perDestDocs  = new Map<string, QueryDocumentSnapshot<DocumentData>[]>();
    const unsubs: Unsubscribe[] = [];

    if (destIds.length === 0) {
      processSnapshot([]);
      return;
    }

    const merge = () => {
      const all: QueryDocumentSnapshot<DocumentData>[] = [];
      perDestDocs.forEach(docs => all.push(...docs));
      // Sort by createdAt desc (best-effort; Firestore Timestamps compare correctly)
      all.sort((a, b) => {
        const ta = (a.data()['createdAt'] as any)?.toMillis?.() ?? 0;
        const tb = (b.data()['createdAt'] as any)?.toMillis?.() ?? 0;
        return tb - ta;
      });
      processSnapshot(all);
    };

    for (const destId of destIds) {
      const unsub = onSnapshot(
        query(
          collection(this.db, 'destinations', destId, 'reviews'),
          orderBy('createdAt', 'desc')
        ),
        snap => {
          perDestDocs.set(destId, snap.docs);
          merge();
        },
        err => console.error(`[feedback-rating] per-dest listener error (${destId}):`, err)
      );
      unsubs.push(unsub);
    }

    // Replace the unsub handle so ngOnDestroy tears down all fallback listeners
    this.reviewsUnsub = () => unsubs.forEach(u => u());
  }

  // ── Map a Firestore review doc → Feedback ─────────────────────────────────

  private docToFeedback(d: QueryDocumentSnapshot<DocumentData>): Feedback {
    const data   = d.data() as any;
    const destId = (d.ref.parent?.parent?.id) ?? data['destinationId'] ?? '';
    const destName = (
      data['destinationName'] ||
      data['destName'] ||
      data['placeName'] ||
      this.destNames[destId] ||
      destId ||
      'Unknown Destination'
    );

    const isAnon = !!data['anonymous'];
    const rating = typeof data['overallRating'] === 'number'
      ? data['overallRating']
      : parseFloat(data['overallRating']) || 0;

    // 'photos' is the canonical field saved by WriteReviewModal (array of base64).
    // Older docs may have stored them as 'photoBase64s' — check both.
    const photos: string[] = Array.isArray(data['photos'])
      ? data['photos']
      : Array.isArray(data['photoBase64s'])
        ? data['photoBase64s']
        : [];

    return {
      id:          d.id,
      userId:      data['userId'] || d.id,
      destId,
      name:        isAnon ? 'Anonymous' : (data['authorName'] || 'Traveller'),
      destination: destName,
      rating,
      comment:     data['review']   || data['comment']  || data['feedback'] || '',
      feeling:     data['feeling']  || '',
      date:        this.parseFirestoreDate(data['createdAt'] || data['date']),
      companion:   data['companion']  || '',
      duration:    data['duration']   || '',
      visitDate:   data['visitDate']  || '',
      photos,
      replies: Array.isArray(data['replies'])
        ? data['replies'].filter((reply: any) => reply && reply['isVenue'] !== true).map((reply: any) => ({
            authorName: reply['authorName'] || 'Tourist',
            text:       reply['text'] || reply['reply'] || '',
            createdAt:  reply['createdAt'] || '',
            isVenue:    reply['isVenue'] === true,
          })).filter((reply: FeedbackReply) => reply.text)
        : [],
    };
  }
  // ── Tour Guide Feedback: real-time listener on top-level 'feedback' ───────
  /**
   * Feedback here comes from the QR-scan flow (TourGuideFeedback.tsx →
   * feedbackService.submitGuideFeedback), one doc per (session, tourist)
   * pair at feedback/{sessionId_touristId}. This is a *different* dataset
   * from the destination reviews above — it rates the guide, not the spot.
   *
   * No composite index needed since this is a single orderBy with no where.
   */
  private subscribeGuideFeedback() {
    this.isGuideFetching = true;
    try {
      this.guideFeedbackUnsub = onSnapshot(
        query(collection(this.db, 'feedback'), orderBy('createdAt', 'desc')),
        snap => {
          this.guideFeedback = snap.docs.map(d => this.docToGuideFeedback(d));
          this.applyGuideFilters();
          this.computeGuideStats();
          this.isGuideFetching = false;
        },
        err => {
          console.error('[feedback-rating] guide feedback listener error:', err);
          this.isGuideFetching = false;
          this.errorMessage = 'Failed to load tour guide feedback.';
        }
      );
    } catch (err) {
      console.error('[feedback-rating] subscribeGuideFeedback failed:', err);
      this.isGuideFetching = false;
      this.errorMessage = 'Failed to load tour guide feedback.';
    }
  }

  private docToGuideFeedback(d: QueryDocumentSnapshot<DocumentData>): GuideFeedback {
    const data = d.data() as any;
    const rating = typeof data['rating'] === 'number'
      ? data['rating']
      : parseFloat(data['rating']) || 0;

    return {
      id:              d.id,
      sessionId:       data['sessionId']       || '',
      guideId:         data['guideId']         || '',
      guideName:       data['guideName']       || 'Unknown Guide',
      destinationId:   data['destinationId']   || '',
      destinationName: data['destinationName'] || '',
      tourTypeName:    data['tourTypeName'] || data['tourtype'] || this.sessionTourTypes[data['sessionId'] || ''] || '—',
      touristId:       data['touristId']       || '',
      touristName:     data['touristName']     || 'Anonymous',
      rating,
      categoryRatings: data['categoryRatings'] || {},
      comment:         data['comment']         || '',
      date:            this.parseFirestoreDate(data['createdAt']),
    };
  }

  private computeGuideStats() {
    const all = this.guideFeedback;
    this.totalGuideFeedback = all.length;

    if (all.length === 0) {
      this.overallGuideRating = 0;
      this.topRatedGuide      = '—';
      this.topRatedGuideScore = 0;
      this.popularGuides      = [];
      return;
    }

    const ratingSum = all.reduce((acc, f) => acc + f.rating, 0);
    this.overallGuideRating = Math.round((ratingSum / all.length) * 10) / 10;

    const guideMap: Record<string, { ratings: number[]; count: number }> = {};
    for (const f of all) {
      if (!guideMap[f.guideName]) guideMap[f.guideName] = { ratings: [], count: 0 };
      guideMap[f.guideName].ratings.push(f.rating);
      guideMap[f.guideName].count++;
    }

    const guides = Object.entries(guideMap).map(([name, data]) => ({
      name,
      avgRating: Math.round((data.ratings.reduce((a, b) => a + b, 0) / data.ratings.length) * 10) / 10,
      count:     data.count,
    }));

    guides.sort((a, b) => b.avgRating - a.avgRating);

    this.popularGuides = guides.slice(0, 5).map((g, i) => ({
      rank:    i + 1,
      name:    g.name,
      rating:  g.avgRating,
      reviews: g.count,
    }));

    if (guides.length > 0) {
      this.topRatedGuide      = guides[0].name;
      this.topRatedGuideScore = guides[0].avgRating;
    }
  }

  // ── Tour Guide Feedback: filters ────────────────────────────────────────────

  applyGuideFilters() {
    let filtered = [...this.guideFeedback];

    if (this.filterGuideName?.trim()) {
      const term = this.filterGuideName.toLowerCase().trim();
      filtered   = filtered.filter(f => f.guideName.toLowerCase().includes(term));
    }

    if (this.filterGuideRating) {
      const min = parseFloat(this.filterGuideRating);
      if (!isNaN(min)) filtered = filtered.filter(f => f.rating >= min);
    }

    this.filteredGuideFeedback = filtered;
    this.guideTotalItems       = filtered.length;
    this.guideCurrentPage      = 1;
  }

  resetGuideFilters() {
    this.filterGuideName       = '';
    this.filterGuideRating     = '';
    this.filteredGuideFeedback = [...this.guideFeedback];
    this.guideTotalItems       = this.guideFeedback.length;
    this.guideCurrentPage      = 1;
  }

  // ── Tour Guide Feedback: modal + CRUD ───────────────────────────────────────

  viewGuideFeedback(feedback: GuideFeedback) {
    if (this.canReadFeedback) {
      this.selectedGuideFeedback  = feedback;
      this.showGuideFeedbackModal = true;
    }
  }

  closeGuideModal() {
    this.showGuideFeedbackModal = false;
    this.selectedGuideFeedback  = null;
  }

  /**
   * Delete a tour guide feedback doc: feedback/{feedbackId}
   * The real-time listener removes it from the list automatically.
   */
  async deleteGuideFeedback(feedbackId: string | undefined) {
    if (!feedbackId) return;

    if (this.canDeleteFeedback && confirm('Are you sure you want to delete this tour guide feedback?')) {
      this.isLoading    = true;
      this.errorMessage = '';
      try {
        await deleteDoc(doc(this.db, 'feedback', feedbackId));
        this.closeGuideModal();
      } catch (err: any) {
        console.error('[feedback-rating] Error deleting guide feedback:', err);
        this.errorMessage = 'Failed to delete tour guide feedback. Please try again.';
      } finally {
        this.isLoading = false;
      }
    }
  }

  // ── Tour Guide Feedback: pagination ─────────────────────────────────────────

  guideChangePage(page: number) { this.guideCurrentPage = page; }

  guideNextPage() {
    if (this.guideCurrentPage < this.guideTotalPages) this.guideChangePage(this.guideCurrentPage + 1);
  }

  guidePreviousPage() {
    if (this.guideCurrentPage > 1) this.guideChangePage(this.guideCurrentPage - 1);
  }

  get guideTotalPages(): number { return Math.ceil(this.guideTotalItems / this.guideItemsPerPage); }

  getGuidePageArray(): number[] {
    const pages: number[] = [];
    const max   = 5;
    let start   = Math.max(1, this.guideCurrentPage - Math.floor(max / 2));
    let end     = Math.min(this.guideTotalPages, start + max - 1);
    if (end - start + 1 < max) start = Math.max(1, end - max + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    return pages;
  }

  get paginatedGuideFeedback(): GuideFeedback[] {
    const start = (this.guideCurrentPage - 1) * this.guideItemsPerPage;
    return this.filteredGuideFeedback.slice(start, start + this.guideItemsPerPage);
  }

  // ── Stats ─────────────────────────────────────────────────────────────────

  private computeStats() {
    const all = this.reviews;
    this.totalReviews = all.length;

    if (all.length === 0) {
      this.overallRating       = 0;
      this.satisfactionRate    = 0;
      this.topRatedDestination = '—';
      this.topRatedScore       = 0;
      this.mostReviewedSpot    = '—';
      this.mostReviewedCount   = 0;
      this.popularSpots        = [];
      return;
    }

    // Overall average rating
    const ratingSum    = all.reduce((acc, f) => acc + f.rating, 0);
    this.overallRating = Math.round((ratingSum / all.length) * 10) / 10;

    // Group by destination
    const destMap: Record<string, { ratings: number[]; count: number }> = {};
    for (const f of all) {
      if (!destMap[f.destination]) destMap[f.destination] = { ratings: [], count: 0 };
      destMap[f.destination].ratings.push(f.rating);
      destMap[f.destination].count++;
    }

    const spots = Object.entries(destMap).map(([name, data]) => {
      const avg = data.ratings.reduce((a, b) => a + b, 0) / data.ratings.length;
      const sat = Math.round(
        (data.ratings.filter(r => r >= 4).length / data.ratings.length) * 100
      );
      return {
        name,
        avgRating:    Math.round(avg * 10) / 10,
        count:        data.count,
        satisfaction: sat,
      };
    });

    // Satisfaction: average of (avgRating / 5) * 100 across destinations
    if (spots.length > 0) {
      const satisfactionPercentages = spots.map(s => (s.avgRating / 5) * 100);
      this.satisfactionRate = Math.round(
        satisfactionPercentages.reduce((a, b) => a + b, 0) / spots.length
      );
    } else {
      this.satisfactionRate = 0;
    }

    spots.sort((a, b) => b.avgRating - a.avgRating);

    this.popularSpots = spots.slice(0, 5).map((s, i) => ({
      rank:         i + 1,
      name:         s.name,
      rating:       s.avgRating,
      reviews:      s.count,
      satisfaction: s.satisfaction,
    }));

    if (spots.length > 0) {
      this.topRatedDestination = spots[0].name;
      this.topRatedScore       = spots[0].avgRating;
    }

    const mostReviewed = [...spots].sort((a, b) => b.count - a.count)[0];
    if (mostReviewed) {
      this.mostReviewedSpot  = mostReviewed.name;
      this.mostReviewedCount = mostReviewed.count;
    }
  }

  // ── Permissions ───────────────────────────────────────────────────────────

  setPermissions() {
    try {
      this.canReadFeedback   = this.authService.hasAccess({ table: 'feedback', action: 'read' }) !== false;
      this.canDeleteFeedback = this.authService.hasAccess({ table: 'feedback', action: 'delete' });
    } catch {
      this.canReadFeedback   = true;
      this.canDeleteFeedback = false;
    }
  }

  // ── Feedback CRUD ─────────────────────────────────────────────────────────

  viewFeedback(feedback: Feedback) {
    if (this.canReadFeedback) {
      this.selectedFeedback  = feedback;
      this.showFeedbackModal = true;
    }
  }

  closeModal() {
    this.showFeedbackModal = false;
    this.selectedFeedback  = null;
  }

  /**
   * Delete a review from:  destinations/{destId}/reviews/{reviewId}
   * The real-time listener will remove it from the list automatically.
   */
  async deleteFeedback(feedbackId: string | undefined) {
    if (!feedbackId) return;

    const fb = this.reviews.find(r => r.id === feedbackId) ?? this.selectedFeedback;
    if (!fb?.destId) {
      this.errorMessage = 'Cannot determine destination for this review.';
      return;
    }

    if (this.canDeleteFeedback && confirm('Are you sure you want to delete this feedback?')) {
      this.isLoading    = true;
      this.errorMessage = '';
      try {
        const functions = getFunctions(firebaseApp, 'us-central1');
        const deleteDestinationReview = httpsCallable(functions, 'deleteDestinationReview');
        await deleteDestinationReview({ destinationId: fb.destId, reviewId: feedbackId });

        this.closeModal();
      } catch (err: any) {
        console.error('[feedback-rating] Error deleting feedback:', err);
        this.errorMessage = 'Failed to delete feedback. Please try again.';
      } finally {
        this.isLoading = false;
      }
    }
  }

  // ── Filters ───────────────────────────────────────────────────────────────

  applyFilters() {
    let filtered = [...this.reviews];

    if (this.filterDestination?.trim()) {
      const term = this.filterDestination.toLowerCase().trim();
      filtered   = filtered.filter(f => f.destination.toLowerCase().includes(term));
    }

    if (this.filterRating) {
      const min = parseFloat(this.filterRating);
      if (!isNaN(min)) filtered = filtered.filter(f => f.rating >= min);
    }

    this.filteredReviews = filtered;
    this.totalItems      = filtered.length;
    this.currentPage     = 1;
  }

  resetFilters() {
    this.filterDestination = '';
    this.filterRating      = '';
    this.filteredReviews   = [...this.reviews];
    this.totalItems        = this.reviews.length;
    this.currentPage       = 1;
  }



  // ── Report generation (real .xlsx via SheetJS) ─────────────────────────────

  /**
   * Builds a formatted, multi-sheet Excel workbook covering both datasets:
   *   Summary          — headline stats for destination reviews + guide feedback
   *   Popular Spots     — top destinations table
   *   Reviews           — destination reviews (respects active filters)
   *   Popular Guides    — top guides table
   *   Guide Feedback    — tour guide feedback (respects active filters)
   */
  generateExcelReport() {
    this.isGeneratingReport = true;

    setTimeout(() => {
      try {
        const generatedAt = new Date().toLocaleString();

        const summaryRows = [
          ['FEEDBACK & RATINGS REPORT'],
          [`Generated: ${generatedAt}`],
          [],
          ['Destination Reviews', ''],
          ['Overall Rating', this.overallRating],
          ['Total Reviews', this.totalReviews],
          ['Top Rated Destination', `${this.topRatedDestination} (${this.topRatedScore} stars)`],
          ['Most Reviewed Spot', `${this.mostReviewedSpot} (${this.mostReviewedCount} reviews)`],
          ['Satisfaction Rate', `${this.satisfactionRate}%`],
          [],
          ['Tour Guide Feedback', ''],
          ['Overall Guide Rating', this.overallGuideRating],
          ['Total Guide Feedback', this.totalGuideFeedback],
          ['Top Rated Guide', `${this.topRatedGuide} (${this.topRatedGuideScore} stars)`],
        ];

        const spotsRows = [
          ['Rank', 'Destination', 'Rating', 'Reviews', 'Satisfaction %'],
          ...this.popularSpots.map(s => [s.rank, s.name, s.rating, s.reviews, s.satisfaction]),
        ];

        const reviewsRows = [
          ['Tourist', 'Destination', 'Rating', 'Feeling', 'Comment', 'Companion', 'Duration', 'Visit Date', 'Submitted'],
          ...this.filteredReviews.map(f => [
            f.name, f.destination, f.rating, f.feeling || '', f.comment || '',
            f.companion || '', f.duration || '', f.visitDate || '', f.date,
          ]),
        ];

        const guidesRows = [
          ['Rank', 'Guide', 'Rating', 'Reviews'],
          ...this.popularGuides.map(g => [g.rank, g.name, g.rating, g.reviews]),
        ];

        const guideFeedbackRows = [
          ['Tourist', 'Guide', 'Type Tour', 'Rating', 'Knowledge', 'Friendliness', 'Punctuality', 'Communication', 'Comment', 'Submitted'],
          ...this.filteredGuideFeedback.map(f => [
            f.touristName, f.guideName, f.tourTypeName, f.rating,
            f.categoryRatings?.knowledge ?? '', f.categoryRatings?.friendliness ?? '',
            f.categoryRatings?.punctuality ?? '', f.categoryRatings?.communication ?? '',
            f.comment || '', f.date,
          ]),
        ];

        const wb = XLSX.utils.book_new();

        const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
        wsSummary['!cols'] = [{ wch: 28 }, { wch: 30 }];
        XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

        const wsSpots = XLSX.utils.aoa_to_sheet(spotsRows);
        wsSpots['!cols'] = [{ wch: 8 }, { wch: 24 }, { wch: 10 }, { wch: 10 }, { wch: 14 }];
        XLSX.utils.book_append_sheet(wb, wsSpots, 'Popular Spots');

        const wsReviews = XLSX.utils.aoa_to_sheet(reviewsRows);
        wsReviews['!cols'] = [
          { wch: 18 }, { wch: 22 }, { wch: 8 }, { wch: 20 },
          { wch: 40 }, { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 16 },
        ];
        XLSX.utils.book_append_sheet(wb, wsReviews, 'Reviews');

        const wsGuides = XLSX.utils.aoa_to_sheet(guidesRows);
        wsGuides['!cols'] = [{ wch: 8 }, { wch: 24 }, { wch: 10 }, { wch: 10 }];
        XLSX.utils.book_append_sheet(wb, wsGuides, 'Popular Guides');

        const wsGuideFeedback = XLSX.utils.aoa_to_sheet(guideFeedbackRows);
        wsGuideFeedback['!cols'] = [
          { wch: 18 }, { wch: 20 }, { wch: 22 }, { wch: 8 }, { wch: 10 },
          { wch: 12 }, { wch: 11 }, { wch: 13 }, { wch: 40 }, { wch: 16 },
        ];
        XLSX.utils.book_append_sheet(wb, wsGuideFeedback, 'Guide Feedback');

        XLSX.writeFile(wb, `feedback_report_${new Date().toISOString().split('T')[0]}.xlsx`);
      } catch (err) {
        console.error('[feedback-rating] Failed to generate Excel report:', err);
        this.errorMessage = 'Failed to generate report. Please try again.';
      } finally {
        this.isGeneratingReport = false;
      }
    }, 400);
  }

  /**
   * Quick raw-data export of what's currently on screen (respects active
   * filters on both tables) — one sheet per dataset, no summary formatting.
   */
  exportData() {
    try {
      const wb = XLSX.utils.book_new();

      const reviewsSheet = XLSX.utils.json_to_sheet(
        this.filteredReviews.map(f => ({
          Tourist: f.name,
          Destination: f.destination,
          Rating: f.rating,
          Feeling: f.feeling || '',
          Comment: f.comment || '',
          Companion: f.companion || '',
          Duration: f.duration || '',
          'Visit Date': f.visitDate || '',
          Submitted: f.date,
        }))
      );
      XLSX.utils.book_append_sheet(wb, reviewsSheet, 'Reviews');

      const guideFeedbackSheet = XLSX.utils.json_to_sheet(
        this.filteredGuideFeedback.map(f => ({
          Tourist: f.touristName,
          Guide: f.guideName,
          'Type Tour': f.tourTypeName,
          Rating: f.rating,
          Knowledge: f.categoryRatings?.knowledge ?? '',
          Friendliness: f.categoryRatings?.friendliness ?? '',
          Punctuality: f.categoryRatings?.punctuality ?? '',
          Communication: f.categoryRatings?.communication ?? '',
          Comment: f.comment || '',
          Submitted: f.date,
        }))
      );
      XLSX.utils.book_append_sheet(wb, guideFeedbackSheet, 'Guide Feedback');

      XLSX.writeFile(wb, `feedback_data_${new Date().toISOString().split('T')[0]}.xlsx`);
    } catch (err) {
      console.error('[feedback-rating] Failed to export data:', err);
      this.errorMessage = 'Failed to export data. Please try again.';
    }
  }

  // ── Pagination ────────────────────────────────────────────────────────────

  changePage(page: number)  { this.currentPage = page; }

  nextPage() {
    if (this.currentPage < this.totalPages) this.changePage(this.currentPage + 1);
  }

  previousPage() {
    if (this.currentPage > 1) this.changePage(this.currentPage - 1);
  }

  get totalPages(): number { return Math.ceil(this.totalItems / this.itemsPerPage); }

  get pages(): number[] {
    return this.getPageArray();
  }

  getPageArray(): number[] {
    const pages: number[] = [];
    const max   = 5;
    let start   = Math.max(1, this.currentPage - Math.floor(max / 2));
    let end     = Math.min(this.totalPages, start + max - 1);
    if (end - start + 1 < max) start = Math.max(1, end - max + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    return pages;
  }

  get paginatedReviews(): Feedback[] {
    const start = (this.currentPage - 1) * this.itemsPerPage;
    return this.filteredReviews.slice(start, start + this.itemsPerPage);
  }

  // ── Navigation ────────────────────────────────────────────────────────────

  logout() { this.authService.logout(); }

  // ── Feedback tab switching (Destination vs Tour Guide) ─────────────────────

  setActiveTab(tab: 'destination' | 'guide') {
    this.activeTab = tab;
  }
}