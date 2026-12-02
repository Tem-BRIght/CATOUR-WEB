import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { FilterBarComponent } from '../../shared/components/filter-bar/filter-bar.component';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  getDocs,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  setDoc,
  query,
  where,
  onSnapshot,
  Unsubscribe,
  Firestore,
} from 'firebase/firestore';
import {
  getAuth,
  createUserWithEmailAndPassword,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Loader } from '@googlemaps/js-api-loader';
import { environment } from '../../../environments/environment';
import { normalizeTourTypeIds } from '../../utils/tour-type-utils';

// ─────────────────────────────────────────────────────────────────────────────
// Secondary Firebase app – for guide account creation
// ─────────────────────────────────────────────────────────────────────────────
const SECONDARY_APP_NAME = 'secondary-for-guide-creation';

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

interface TourGuide {
  id:                 string;
  lastName:           string;
  firstName:          string;
  email:              string;
  phone:              string;
  birthdate:          number | string; 
  age:                number | string;
  gender:             string;
  nationality:        string;
  region:             string;
  city:               string;
  district:           string;
  barangay:           string;
  address?:           string;
  assignedDestId:     string;
  assignedDestName:   string;
  availabilityStatus: string;
  photoUrl:           string;
  status:             'active' | 'inactive' | 'online' | 'offline';
  lastActive?:        any;
  mustChangePassword: boolean;
  createdAt:          string;
  tourTypeIds?:         string[];
  assignedDestinationIds?: string[];
  // NEW: availabilitySlots will store the enhanced slot objects
  availabilitySlots?: any[];
}

interface Destination { id: string; name: string; }
interface ScannedTourist {
  id: string;
  name: string;
  email: string;
  gender?: string;
  nationality?: string;
  religion?: string;
  dateOfBirth?: string;
  age?: number | string;
  birthMonth?: string;
  address?: string;
}

function buildTempPassword(lastName: string, age: string | number): string {
  const namePart = (lastName || 'Guide').replace(/\s+/g, '');
  const raw = `${namePart}${age ?? ''}`;
  return raw.length >= 6 ? raw : raw.padEnd(6, '0');
}

function newEndMinutesForSlot(start: string, end: string): number {
  const [startHour, startMinute] = start.split(':').map(Number);
  const [endHour, endMinute] = end.split(':').map(Number);
  const startMinutes = startHour * 60 + startMinute;
  let endMinutes = endHour * 60 + endMinute;
  if (endMinutes < startMinutes) endMinutes += 24 * 60;
  return endMinutes;
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

@Component({
  selector:    'app-tour-guide-management',
  templateUrl: './tour-guide-management.page.html',
  styleUrls:   ['./tour-guide-management.page.scss'],
  standalone:  true,
  imports:     [CommonModule, FormsModule, AdminLayoutComponent, FilterBarComponent],
})
export class TourGuideManagementPage implements OnInit, OnDestroy {

  isSuperAdmin = false;
  canCreate    = true;
  canUpdate    = true;
  canDelete    = true;

  guides:          TourGuide[]   = [];
  filteredGuides:  TourGuide[]   = [];
  allDestinations: Destination[] = [];
  searchTerm: string = '';

  // UI flags
  isLoading         = false;
  isFetching        = false;
  showGuideModal    = false;
  showAssignModal   = false;
  showScheduleModal = false;
  selectedGuide:    TourGuide | null = null;
  errorMessage      = '';
  createdGuideCredentials: { email: string; password: string } | null = null;


  // ── Add / Edit guide form ──────────────────────────────────────────────────
  guideForm = {
    id:                 '',
    lastName:           '',
    firstName:          '',
    get name(): string { return `${this.firstName} ${this.lastName}`.trim(); },
    birthdate:          '' as string | number,
    age:                '' as string | number,
    gender:             '',
    email:              '',
    phone:              '',
    verifiedEmail:      false,
    nationality:        '',
    region:             '',
    city:               '',
    district:           '',
    barangay:           '',
    address:            '',
    assignedDestId:     '',
    availabilityStatus: 'Available',
    photoUrl:           '',
    status:             'active' as 'active' | 'inactive' | 'online' | 'offline',
    tempPassword:       '',
    role:               'tourGuide',
  };
  isEditing         = false;
  showTempPassword  = false;

  // ── Assign-destinations state ──────────────────────────────────────────────
  assignedDestinationIds: string[]               = [];
  pendingDestinationIds:  string[]               = [];
  assignDocMap:           Record<string, string> = {};

  // ── Tour types ──
  allTourTypes: { id: string; name: string; destinations: string[] }[] = [];
  // Only a single tour type is allowed now; we keep an array for
  // backward-compat but enforce length <= 1.
  selectedTourTypeIds: string[] = [];
  selectedDestinationIds: string[] = [];

  readonly todayStr = new Date().toISOString().slice(0, 10);

  // ── Availability slots (NEW: includes maxSpots) ──────────────────────────
  newSlot = { date: '', startTime: '', endTime: '', maxSpots: 10 };
  availabilitySlots: { date: string; startTime: string; endTime: string; duration: string; maxSpots: number; sessionCount?: number; joinedUserIds?: string[] }[] = [];
  editingSlotIndex: number | null = null;
  slotMutationLoading = false;

  locationSearchQuery = '';
  locationPredictions: { description: string; placeId: string }[] = [];
  locationSearching = false;
  private locationSearchTimer: number | null = null;
  private googleMapsPlacesLoaded = false;
  private guidesUnsubscribe: Unsubscribe | null = null;
  private destinationsUnsubscribe: Unsubscribe | null = null;
  private tourTypesUnsubscribe: Unsubscribe | null = null;
  private statusRefreshTimer: number | null = null;

  private calcDuration(start: string, end: string): string {
    if (!start || !end) return '';
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    let total = (eh * 60 + em) - (sh * 60 + sm);
    if (total < 0) total += 24 * 60;
    if (total <= 0) return '';
    const h = Math.floor(total / 60);
    const m = total % 60;
    const parts: string[] = [];
    if (h) parts.push(`${h} hr${h > 1 ? 's' : ''}`);
    if (m) parts.push(`${m} min${m > 1 ? 's' : ''}`);
    return parts.join(' ');
  }

  private timeToMinutes(value: string): number {
    if (!value) return -1;
    const [h, m] = value.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return -1;
    return h * 60 + m;
  }

  resetNewSlot(): void {
    this.editingSlotIndex = null;
    this.newSlot = { date: '', startTime: '', endTime: '', maxSpots: 10 };
  }

  addAvailabilitySlot() {
    const { date, startTime, endTime, maxSpots } = this.newSlot;
    if (!date)      { this.overlay.show('Please select a date.');       return; }
    if (!startTime) { this.overlay.show('Please select a start time.'); return; }
    if (!endTime)   { this.overlay.show('Please select an end time.');  return; }
    if (!maxSpots || maxSpots < 1) { this.overlay.show('Please set a maximum capacity (at least 1).'); return; }

    const duration = this.calcDuration(startTime, endTime);
    if (!duration)  { this.overlay.show('End time must be after start time.'); return; }

    const newStartMinutes = this.timeToMinutes(startTime);
    const newEndMinutes = newEndMinutesForSlot(startTime, endTime);
    const conflict = this.availabilitySlots.find((slot, index) => {
      if (index === this.editingSlotIndex) return false;
      if (slot.date !== date) return false;
      const existingStart = this.timeToMinutes(slot.startTime);
      const existingEnd = newEndMinutesForSlot(slot.startTime, slot.endTime);
      if (existingStart < 0 || existingEnd < 0) return false;

      const overlaps = newStartMinutes < existingEnd && newEndMinutes > existingStart;
      return overlaps;
    });

    if (conflict) {
      this.overlay.show(`This time slot overlaps with an existing slot on the same date: ${conflict.startTime} - ${conflict.endTime}. Please choose a different time.`);
      return;
    }

    const exists = this.availabilitySlots.some(
      (s, index) => index !== this.editingSlotIndex && s.date === date && s.startTime === startTime && s.endTime === endTime
    );
    if (exists) { this.overlay.show('This slot is already in the list.'); return; }

    if (this.editingSlotIndex === null) {
      this.availabilitySlots.push({ date, startTime, endTime, duration, maxSpots });
    } else {
      const current = this.availabilitySlots[this.editingSlotIndex];
      this.availabilitySlots[this.editingSlotIndex] = { ...current, date, startTime, endTime, duration, maxSpots };
    }
    this.resetNewSlot();
  }

  editAvailabilitySlot(index: number) {
    const slot = this.availabilitySlots[index];
    if (!slot) return;
    this.editingSlotIndex = index;
    this.newSlot = { date: slot.date, startTime: slot.startTime, endTime: slot.endTime, maxSpots: slot.maxSpots ?? 10 };
  }

  async removeAvailabilitySlot(index: number) {
    if (this.slotMutationLoading) return;
    const slot = this.availabilitySlots[index];
    if (!slot) return;
    if (!confirm(`Delete the slot for ${slot.date} ${slot.startTime} - ${slot.endTime}?`)) return;

    const previousSlots = [...this.availabilitySlots];
    this.availabilitySlots.splice(index, 1);
    if (this.editingSlotIndex === index) {
      this.resetNewSlot();
    } else if (this.editingSlotIndex !== null && this.editingSlotIndex > index) {
      this.editingSlotIndex -= 1;
    }

    if (this.selectedGuide) {
      this.slotMutationLoading = true;
      try {
        const slotsToSave = this.availabilitySlots.map((currentSlot) => ({
          date: currentSlot.date,
          startTime: currentSlot.startTime,
          endTime: currentSlot.endTime,
          maxSpots: currentSlot.maxSpots ?? 10,
          sessionCount: currentSlot.sessionCount ?? 0,
          joinedUserIds: currentSlot.joinedUserIds ?? [],
        }));
        await updateDoc(doc(this.db, this.GUIDES_COLL, this.selectedGuide.id), {
          availabilitySlots: slotsToSave,
        });
        this.selectedGuide.availabilitySlots = slotsToSave;
      } catch (err) {
        this.availabilitySlots = previousSlots;
        console.error('Failed to delete availability slot:', err);
        this.overlay.show('The slot could not be deleted. Please try again.', 'Error');
      } finally {
        this.slotMutationLoading = false;
      }
    }
  }

  private loadGoogleMapsPlaces(): Promise<void> {
    if (this.googleMapsPlacesLoaded) {
      return Promise.resolve();
    }

    const loader = new Loader({
      apiKey: environment.googleMapsApiKey,
      version: 'weekly',
      libraries: ['places'],
    });

    return loader.load()
      .then(() => { this.googleMapsPlacesLoaded = true; })
      .catch(err => {
        console.error('Google Maps Places failed to load:', err);
        throw err;
      });
  }

  searchLocationDelayed(value: string) {
    this.locationSearchQuery = value;
    if (this.locationSearchTimer) {
      window.clearTimeout(this.locationSearchTimer);
    }

    if (!value || !value.trim()) {
      this.locationPredictions = [];
      this.locationSearching = false;
      return;
    }

    this.locationSearchTimer = window.setTimeout(() => {
      this.searchLocation(value.trim());
    }, 250);
  }

  private async searchLocation(query: string) {
    this.locationSearching = true;
    this.locationPredictions = [];

    try {
      await this.loadGoogleMapsPlaces();
      const service = new (window as any).google.maps.places.AutocompleteService();
      service.getPlacePredictions(
        { input: query, componentRestrictions: { country: 'ph' } },
        (predictions: any[], status: string) => {
          this.locationSearching = false;
          if (status !== (window as any).google.maps.places.PlacesServiceStatus.OK || !predictions) {
            return;
          }
          this.locationPredictions = predictions.map(prediction => ({
            description: prediction.description,
            placeId: prediction.place_id,
          }));
        }
      );
    } catch (err) {
      console.error('Location search failed:', err);
      this.locationSearching = false;
    }
  }

  selectLocationPrediction(prediction: { description: string; placeId: string }) {
    this.locationSearchQuery = prediction.description;
    this.locationPredictions = [];
    this.fetchLocationDetails(prediction.placeId);
  }

  private fetchLocationDetails(placeId: string) {
    if (!placeId) return;
    this.loadGoogleMapsPlaces()
      .then(() => {
        const service = new (window as any).google.maps.places.PlacesService(document.createElement('div'));
        service.getDetails(
          { placeId, fields: ['address_components', 'formatted_address'] },
          (place: any, status: string) => {
            if (status !== (window as any).google.maps.places.PlacesServiceStatus.OK || !place) {
              return;
            }
            this.applyPlaceDetails(place);
          }
        );
      })
      .catch(err => console.error('Place details failed:', err));
  }

  private applyPlaceDetails(place: any) {
    const comps: any[] = place.address_components || [];
    const region = this.getAddressComponent(comps, 'administrative_area_level_1');
    const city = this.getAddressComponent(comps, 'locality')
      || this.getAddressComponent(comps, 'administrative_area_level_2')
      || this.getAddressComponent(comps, 'postal_town');
    const barangay = this.getAddressComponent(comps, 'sublocality_level_1')
      || this.getAddressComponent(comps, 'sublocality')
      || this.getAddressComponent(comps, 'neighborhood');

    if (region) { this.guideForm.region = region; }
    if (city) { this.guideForm.city = city; }
    if (barangay) { this.guideForm.barangay = barangay; }
    if (place.formatted_address) { this.guideForm.address = place.formatted_address; }
  }

  private getAddressComponent(components: any[], type: string): string {
    const item = components.find(c => c.types?.includes(type));
    return item?.long_name || '';
  }

  // ── Schedule-tour state ────────────────────────────────────────────────────
  guideDestinations: Destination[]   = [];
  scannedTourists:   ScannedTourist[] = [];
  scheduleForm = {
    destinationId:      '',
    tourDate:           '',
    selectedTouristIds: [] as string[],
  };

  private db: Firestore;
  private readonly GUIDES_COLL           = 'tourGuides';
  private readonly USERS_COLL            = 'users';
  private readonly DEST_COLL             = 'destinations';
  private readonly GUIDE_DEST_COLL       = 'guideDestinations';
  private readonly SCANNED_TOURISTS_COLL = 'scannedTourists';
  private readonly SESSIONS_COLL         = 'sessions';

  constructor(public authService: AuthService, private overlay: OverlayService) {
    const app = getApps().find(a => a.name === '[DEFAULT]')
      ?? initializeApp(environment.firebase);
    this.db = getFirestore(app);
  }

  async ngOnInit() {
    this.setPermissions();
    await Promise.all([this.loadGuides(), this.loadAllDestinations(), this.loadTourTypes()]);
    this.statusRefreshTimer = window.setInterval(() => this.refreshGuideStatuses(), 60_000);
  }

  ngOnDestroy(): void {
    this.guidesUnsubscribe?.();
    this.guidesUnsubscribe = null;
    this.destinationsUnsubscribe?.();
    this.destinationsUnsubscribe = null;
    this.tourTypesUnsubscribe?.();
    this.tourTypesUnsubscribe = null;
    if (this.statusRefreshTimer) window.clearInterval(this.statusRefreshTimer);
    if (this.locationSearchTimer) window.clearTimeout(this.locationSearchTimer);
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

  private formatTourDate(dateString: string): string {
    const d = new Date(dateString);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  private formatTourDateForSession(dateStr: string): string {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  fullName(guide: TourGuide): string {
    return `${guide.firstName} ${guide.lastName}`.trim() || '—';
  }

  applyFilters(): void {
    const term = this.searchTerm.trim().toLowerCase();
    if (!term) {
      this.filteredGuides = [...this.guides];
      return;
    }

    this.filteredGuides = this.guides.filter((guide) =>
      this.fullName(guide).toLowerCase().includes(term)
    );
  }

  resetFilters(): void {
    this.searchTerm = '';
    this.applyFilters();
  }

  private deriveGuideOnlineStatus(data: Record<string, any>): 'online' | 'offline' {
    const storedStatus = String(data['status'] ?? '').trim().toLowerCase();
    if (storedStatus === 'offline' || storedStatus === 'inactive') return 'offline';

    const raw = data['lastActive'] ?? data['lastActiveAt'] ?? data['lastSeen'] ?? data['lastSeenAt'] ?? null;
    if (!raw) return 'offline';

    const activeAt = raw instanceof Date ? raw : raw?.toDate ? raw.toDate() : new Date(raw);
    if (Number.isNaN(activeAt.getTime())) return 'offline';

    const diffMs = Date.now() - activeAt.getTime();
    return diffMs >= 0 && diffMs <= 5 * 60 * 1000 ? 'online' : 'offline';
  }

  private refreshGuideStatuses(): void {
    let changed = false;
    this.guides = this.guides.map((guide) => {
      const status = this.deriveGuideOnlineStatus({ lastActive: guide.lastActive, status: guide.status });
      if (status === guide.status) return guide;
      changed = true;
      return { ...guide, status };
    });
    if (changed) this.applyFilters();
  }

  getTourTypeName(id: string): string {
    return this.allTourTypes.find(t => t.id === id)?.name || id;
  }

  // ── Permissions ────────────────────────────────────────────────────────────

  setPermissions() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.canCreate    = this.authService.hasAccess({ table: 'tourGuides', action: 'create' });
    this.canUpdate    = this.authService.hasAccess({ table: 'tourGuides', action: 'update' });
    this.canDelete    = this.authService.hasAccess({ table: 'tourGuides', action: 'delete' });
  }

  // ── Data loaders ───────────────────────────────────────────────────────────

  async loadGuides() {
    this.isFetching   = true;
    this.errorMessage = '';
    try {
      this.guidesUnsubscribe?.();
      this.guidesUnsubscribe = onSnapshot(collection(this.db, this.GUIDES_COLL), (snapshot) => {
        this.guides = snapshot.docs.map(d => {
        const data = d.data();
        return {
          id:                 d.id,
          lastName:           data['lastName']           || '',
          firstName:          data['firstName']          || '',
          email:              data['email']              || '',
          phone:              data['phone']              || '',
          birthdate:          data['birthdate']          || '',
          age:                data['age']                || '',
          gender:             data['gender']             || '',
          nationality:        data['nationality']        || '',
          region:             data['region']             || '',
          city:               data['city']               || '',
          district:           data['district']           || '',
          barangay:           data['barangay']           || '',
          address:            typeof data['address'] === 'string' ? data['address'] : (data['address']?.full || data['addressStructured']?.full || ''),
          assignedDestId:     data['assignedDestId']     || '',
          assignedDestName:   data['assignedDestName']   || '',
          availabilityStatus: data['availabilityStatus'] || 'Available',
          photoUrl:           data['photoUrl']           || '',
          status:             this.deriveGuideOnlineStatus(data),
          lastActive:        data['lastActive'] ?? data['lastActiveAt'] ?? data['lastSeen'] ?? data['lastSeenAt'] ?? null,
          mustChangePassword: data['mustChangePassword'] ?? true,
          createdAt:          this.parseDate(data['createdAt']),
          tourTypeIds:        normalizeTourTypeIds(data['tourTypeIds']),
          assignedDestinationIds: normalizeTourTypeIds(data['assignedDestinationIds']),
          availabilitySlots:  data['availabilitySlots'] || [],
        } as TourGuide;
        });
        this.applyFilters();
        this.isFetching = false;
      }, (err) => {
        console.error('Error listening for guide updates:', err);
        this.errorMessage = 'Failed to load tour guides.';
        this.isFetching = false;
      });
    } catch (err) {
      console.error('Error loading guides:', err);
      this.errorMessage = 'Failed to load tour guides.';
      this.isFetching = false;
    }
  }

  async loadAllDestinations() {
    try {
      this.destinationsUnsubscribe?.();
      this.destinationsUnsubscribe = onSnapshot(collection(this.db, this.DEST_COLL), (snapshot) => {
        this.allDestinations = snapshot.docs.map(d => ({
        id:   d.id,
        name: d.data()['title'] || d.data()['name'] || 'Unnamed',
        }));
      }, (err) => {
        console.error('Error listening for destination updates:', err);
      });
    } catch (err) {
      console.error('Error loading destinations:', err);
    }
  }

  async loadTourTypes() {
    try {
      this.tourTypesUnsubscribe?.();
      this.tourTypesUnsubscribe = onSnapshot(collection(this.db, 'tourTypes'), (snapshot) => {
        // Apply the Firestore document ID last so it cannot be overwritten by
        // a stale or user-provided id field in the document data.
        this.allTourTypes = snapshot.docs.map(doc => ({
          ...doc.data() as any,
          id: doc.id
        }));
      }, (err) => {
        console.error('Error listening for tour type updates:', err);
        this.allTourTypes = [];
      });
    } catch (err) {
      console.error('Error loading tour types:', err);
      this.allTourTypes = [];
    }
  }

  async loadGuideDestinations(guideId: string): Promise<void> {
    try {
      const q        = query(collection(this.db, this.GUIDE_DEST_COLL), where('guideId', '==', guideId));
      const snapshot = await getDocs(q);
      this.guideDestinations = snapshot.docs.map(d => ({
        id:   d.data()['destinationId'] || d.id,
        name: d.data()['destinationName'] || d.data()['name'] || 'Unnamed',
      }));
    } catch (err) {
      console.error('Error loading guide destinations:', err);
      this.guideDestinations = [];
    }
  }

  async loadScannedTourists(guideId: string): Promise<void> {
    try {
      const q        = query(collection(this.db, this.SCANNED_TOURISTS_COLL), where('guideId', '==', guideId));
      const snapshot = await getDocs(q);
      this.scannedTourists = snapshot.docs.map(d => ({
        id:           d.data()['touristId'] || d.id,
        name:         d.data()['name'] || '',
        email:        d.data()['email'] || '',
        gender:       d.data()['gender'] || '',
        nationality:  d.data()['nationality'] || '',
        religion:     d.data()['religion'] || '',
        dateOfBirth:  d.data()['dateOfBirth'] || '',
        age:          d.data()['age'] || '',
        birthMonth:   d.data()['birthMonth'] || '',
        address:      d.data()['address'] || '',
      }));
    } catch (err) {
      console.error('Error loading scanned tourists:', err);
      this.scannedTourists = [];
    }
  }

  // ── Photo upload ───────────────────────────────────────────────────────────

  onPhotoSelected(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.errorMessage = 'Only image files are accepted.';
      return;
    }

    const img       = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      const MAX = 500;
      let { width, height } = img;
      if (width > height) {
        if (width > MAX) { height = Math.round((height * MAX) / width); width = MAX; }
      } else {
        if (height > MAX) { width = Math.round((width * MAX) / height); height = MAX; }
      }
      const canvas = document.createElement('canvas');
      canvas.width  = width;
      canvas.height = height;
      canvas.getContext('2d')!.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(objectUrl);
      this.guideForm.photoUrl = canvas.toDataURL('image/jpeg', 0.8);
    };

    img.onerror = () => { URL.revokeObjectURL(objectUrl); this.errorMessage = 'Failed to load image.'; };
    img.src = objectUrl;
  }

  onPhotoDrop(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    this.onPhotoSelected({ target: { files: [file] } } as any);
  }

  onDragOver(event: DragEvent) { event.preventDefault(); }

  refreshTempPassword() {
    if (!this.isEditing) {
      this.guideForm.tempPassword = buildTempPassword(
        this.guideForm.lastName,
        this.guideForm.age,
      );
    }
  }

  updateAgeFromBirthdate() {
    const value = this.guideForm.birthdate;
    if (!value) return;

    const birthdate = new Date(value);
    if (Number.isNaN(birthdate.getTime())) return;

    const today = new Date();
    let age = today.getFullYear() - birthdate.getFullYear();
    const birthdayHasNotPassed =
      today.getMonth() < birthdate.getMonth() ||
      (today.getMonth() === birthdate.getMonth() && today.getDate() < birthdate.getDate());

    if (birthdayHasNotPassed) age--;
    if (age >= 0) {
      this.guideForm.age = age;
      this.refreshTempPassword();
    }
  }

  // ── Guide CRUD (unchanged) ──────────────────────────────────────────────

  openAddGuideModal() {
    this.isEditing         = false;
    this.showTempPassword  = false;
    this.errorMessage      = '';
    this.guideForm.id                 = '';
    this.guideForm.lastName           = '';
    this.guideForm.firstName          = '';
    this.guideForm.birthdate          = '';
    this.guideForm.age                = '';
    this.guideForm.gender             = '';
    this.guideForm.email              = '';
    this.guideForm.phone              = '';
    this.guideForm.verifiedEmail      = false;
    this.guideForm.nationality        = '';
    this.guideForm.region             = '';
    this.guideForm.city               = '';
    this.guideForm.district           = '';
    this.guideForm.barangay           = '';
    this.guideForm.address             = '';
    this.locationSearchQuery           = '';
    this.guideForm.assignedDestId     = '';
    this.guideForm.availabilityStatus = 'Available';
    this.guideForm.photoUrl           = '';
    this.guideForm.status             = 'active';
    this.guideForm.tempPassword       = '';
    this.guideForm.role               = 'tourGuide';
    this.showGuideModal = true;
  }

  openEditGuideModal(guide: TourGuide) {
    this.isEditing        = true;
    this.showTempPassword = false;
    this.errorMessage     = '';
    this.guideForm.id                 = guide.id;
    this.guideForm.lastName           = guide.lastName;
    this.guideForm.firstName          = guide.firstName;
    this.guideForm.age                = guide.age;
    this.guideForm.gender             = guide.gender;
    this.guideForm.email              = guide.email;
    this.guideForm.phone              = guide.phone;
    this.guideForm.birthdate          = guide.birthdate;
    this.guideForm.verifiedEmail      = false;
    this.guideForm.nationality        = guide.nationality;
    this.guideForm.region             = guide.region;
    this.guideForm.city               = guide.city;
    this.guideForm.district           = guide.district;
    this.guideForm.barangay           = guide.barangay;
    this.guideForm.address             = guide.address || '';
    this.locationSearchQuery           = guide.address || '';
    this.guideForm.assignedDestId     = guide.assignedDestId;
    this.guideForm.availabilityStatus = guide.availabilityStatus;
    this.guideForm.photoUrl           = guide.photoUrl;
    this.guideForm.status             = guide.status;
    this.guideForm.tempPassword       = '';
    this.showGuideModal = true;
  }

  async saveGuide() {
    if (!this.guideForm.lastName.trim() && !this.guideForm.firstName.trim()) {
      this.errorMessage = 'Name is required.';
      return;
    }
    if (!this.guideForm.lastName.trim() || !this.guideForm.firstName.trim()) {
      this.errorMessage = 'First name and last name are required.';
      return;
    }
    if (!this.isEditing) {
      if (!this.guideForm.email.trim()) {
        this.errorMessage = 'Email is required to create a login account.';
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.guideForm.email.trim())) {
        this.errorMessage = 'Please enter a valid email address.';
        return;
      }
      if (!this.guideForm.age) {
        this.errorMessage = 'Age is required (it is used to generate the temporary password).';
        return;
      }
      this.guideForm.tempPassword = buildTempPassword(this.guideForm.lastName, this.guideForm.age);
      if (this.guideForm.tempPassword.length < 6) {
        this.errorMessage = 'Could not build a valid temporary password — please fill in Last Name and Age.';
        return;
      }
    }

    this.isLoading    = true;
    this.errorMessage = '';

    try {
      const assignedDest = this.allDestinations.find(d => d.id === this.guideForm.assignedDestId);
      const assignedDestName = assignedDest?.name || '';

      if (this.isEditing) {
        const normalizedEmail = this.guideForm.email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
          this.errorMessage = 'Please enter a valid email address.';
          this.isLoading = false;
          return;
        }
        const functions = getFunctions(this.db.app, 'us-central1');
        const updateGuide = httpsCallable(functions, 'updateGuideByAdmin');
        await updateGuide({
          targetUid: this.guideForm.id,
          email: normalizedEmail,
          firstName: this.guideForm.firstName.trim(),
          lastName: this.guideForm.lastName.trim(),
        });
        const updatePayload: Record<string, any> = {
          lastName:           this.guideForm.lastName.trim(),
          firstName:          this.guideForm.firstName.trim(),
          email:              normalizedEmail,
          age:                this.guideForm.age,
          gender:             this.guideForm.gender,
          phone:              this.guideForm.phone,
          nationality:        this.guideForm.nationality,
          region:             this.guideForm.region,
          city:               this.guideForm.city,
          district:           this.guideForm.district,
          barangay:           this.guideForm.barangay,
          address:            this.guideForm.address.trim(),
          birthdate:          this.guideForm.birthdate,
          assignedDestId:     this.guideForm.assignedDestId,
          assignedDestName,
          availabilityStatus: this.guideForm.availabilityStatus,
          status:             this.guideForm.status,
          updatedAt:          new Date().toISOString(),
        };
        if (this.guideForm.photoUrl) {
          updatePayload['photoUrl'] = this.guideForm.photoUrl;
        }

        await updateDoc(doc(this.db, this.GUIDES_COLL, this.guideForm.id), updatePayload);
        await setDoc(doc(this.db, this.USERS_COLL, this.guideForm.id), {
          name: {
            firstname: this.guideForm.firstName.trim(),
            surname:   this.guideForm.lastName.trim(),
          },
          email:             normalizedEmail,
          birthdate:        this.guideForm.birthdate,
          age:              this.guideForm.age,
          gender:           this.guideForm.gender,
          contactNumber:    this.guideForm.phone,
          nationality:      this.guideForm.nationality,
          address:          this.guideForm.address.trim(),
          assignedDestId:     this.guideForm.assignedDestId,
          assignedDestName,
          availabilityStatus: this.guideForm.availabilityStatus,
          status:             this.guideForm.status,
          ...(this.guideForm.photoUrl ? { img: this.guideForm.photoUrl } : {}),
          updatedAt: new Date().toISOString(),
        }, { merge: true }).catch(() => { /* non-fatal */ });

        const idx = this.guides.findIndex(g => g.id === this.guideForm.id);
        if (idx !== -1) {
          this.guides[idx] = {
            ...this.guides[idx],
            ...updatePayload,
            assignedDestName,
          } as TourGuide;
        }

      } else {
        const secondaryAuth = getSecondaryAuth();
        let uid: string;

        try {
          const credential = await createUserWithEmailAndPassword(
            secondaryAuth,
            this.guideForm.email.trim(),
            this.guideForm.tempPassword,
          );
          uid = credential.user.uid;
          await secondaryAuth.signOut();
        } catch (authErr: any) {
          switch (authErr.code) {
            case 'auth/email-already-in-use':
              this.errorMessage = 'An account with this email already exists.';
              break;
            case 'auth/invalid-email':
              this.errorMessage = 'The email address is not valid.';
              break;
            default:
              this.errorMessage = `Could not create login account: ${authErr.message}`;
          }
          this.isLoading = false;
          return;
        }

        const now = new Date().toISOString();

        await setDoc(doc(this.db, this.GUIDES_COLL, uid), {
          lastName:           this.guideForm.lastName.trim(),
          firstName:          this.guideForm.firstName.trim(),
          email:              this.guideForm.email.trim(),
          phone:              this.guideForm.phone,
          birthdate:          this.guideForm.birthdate,
          age:                this.guideForm.age,
          gender:             this.guideForm.gender,
          nationality:        this.guideForm.nationality,
          region:             this.guideForm.region,
          city:               this.guideForm.city,
          district:           this.guideForm.district,
          barangay:           this.guideForm.barangay,
          address:            this.guideForm.address.trim(),
          assignedDestId:     this.guideForm.assignedDestId,
          assignedDestName,
          availabilityStatus: this.guideForm.availabilityStatus,
          photoUrl:           this.guideForm.photoUrl || null,
          status:             this.guideForm.status,
          mustChangePassword: true,
          createdAt:          now,
        });

        await setDoc(doc(this.db, this.USERS_COLL, uid), {
          name: {
            firstname: this.guideForm.firstName.trim(),
            surname:   this.guideForm.lastName.trim(),
            suffix:    '',
          },
          email:              this.guideForm.email.trim(),
          contactNumber:      this.guideForm.phone,
          age:                this.guideForm.age,
          gender:             this.guideForm.gender,
          nationality:        this.guideForm.nationality,
          birthdate:          this.guideForm.birthdate,
          address:            this.guideForm.address.trim(),
          assignedDestId:     this.guideForm.assignedDestId,
          assignedDestName,
          availabilityStatus: this.guideForm.availabilityStatus,
          img:                this.guideForm.photoUrl || null,
          role:               'tourguide',
          status:             this.guideForm.status,
          mustChangePassword: true,
          isGoogleUser:       false,
          isFullyRegistered:  true,
          createdAt:          now,
        });

        this.guides.unshift({
          id:                 uid,
          lastName:           this.guideForm.lastName.trim(),
          firstName:          this.guideForm.firstName.trim(),
          email:              this.guideForm.email.trim(),
          phone:              this.guideForm.phone,
          birthdate:          this.guideForm.birthdate,
          age:                this.guideForm.age,
          gender:             this.guideForm.gender,
          nationality:        this.guideForm.nationality,
          region:             this.guideForm.region,
          city:               this.guideForm.city,
          district:           this.guideForm.district,
          barangay:           this.guideForm.barangay,
          address:            this.guideForm.address.trim(),
          assignedDestId:     this.guideForm.assignedDestId,
          assignedDestName,
          availabilityStatus: this.guideForm.availabilityStatus,
          photoUrl:           this.guideForm.photoUrl,
          status:             this.guideForm.status,
          mustChangePassword: true,
          createdAt:          this.formatDate(new Date()),
          tourTypeIds:        [],
          assignedDestinationIds: [],
          availabilitySlots:  [],
        });
      }

      this.applyFilters();
      this.closeGuideModal();
      if (!this.isEditing) {
        this.createdGuideCredentials = {
          email: this.guideForm.email.trim(),
          password: this.guideForm.tempPassword,
        };
      }

    } catch (err: any) {
      console.error('Error saving guide:', err);
      this.errorMessage = 'Failed to save. Please try again.';
    } finally {
      this.isLoading = false;
    }
  }

  async deleteGuide(guide: TourGuide) {
    const name = this.fullName(guide);
    if (!confirm(
      `Delete ${name}?\n\n` +
      `This permanently removes their profile and login account.`
    )) return;

    this.isLoading = true;
    try {
      const functions = getFunctions(this.db.app, 'us-central1');
      const deleteUserAccount = httpsCallable(functions, 'deleteUserAccount');
      await deleteUserAccount({ targetUid: guide.id });
      this.guides = this.guides.filter(g => g.id !== guide.id);
      this.applyFilters();
    } catch (err) {
      console.error('Error deleting guide:', err);
      this.errorMessage = 'Failed to delete.';
    } finally {
      this.isLoading = false;
    }
  }

  closeGuideModal() {
    this.showGuideModal = false;
    this.errorMessage   = '';
  }

  closeCredentialsModal() {
    this.createdGuideCredentials = null;
  }

  async copyGuideCredentials() {
    if (!this.createdGuideCredentials) return;
    const { email, password } = this.createdGuideCredentials;
    await navigator.clipboard.writeText(`Email: ${email}\nTemporary password: ${password}`);
    this.overlay.show('Guide login details copied.');
  }

  // ── Assign-Destinations Modal ─────────────────────────────────────────────

  async openAssignModal(guide: TourGuide) {
    let selectedGuide = guide;
    try {
      const guideSnapshot = await getDoc(doc(this.db, this.GUIDES_COLL, guide.id));
      if (guideSnapshot.exists()) {
        const latestData = guideSnapshot.data();
        selectedGuide = {
          ...guide,
          ...latestData,
          id: guide.id,
          tourTypeIds: normalizeTourTypeIds(latestData['tourTypeIds']),
          assignedDestinationIds: normalizeTourTypeIds(latestData['assignedDestinationIds']),
          availabilitySlots: Array.isArray(latestData['availabilitySlots']) ? latestData['availabilitySlots'] : [],
        } as TourGuide;
      }
    } catch (err) {
      console.warn('Could not refresh guide assignments before opening modal:', err);
    }

    this.selectedGuide = selectedGuide;
    await this.loadAllDestinations();
    await this.loadTourTypes();

    // Clamp to a single tour type (tolerate older guides that may have many)
    const normalizedGuideTypeIds = normalizeTourTypeIds(selectedGuide.tourTypeIds);
    this.selectedTourTypeIds = normalizedGuideTypeIds.length > 0
      ? [normalizedGuideTypeIds[0]]
      : [];

    if (selectedGuide.assignedDestinationIds?.length) {
      this.selectedDestinationIds = [...selectedGuide.assignedDestinationIds];
    } else if (selectedGuide.assignedDestId) {
      this.selectedDestinationIds = [selectedGuide.assignedDestId];
    } else {
      this.selectedDestinationIds = [];
    }

    this.syncDestinationsFromTourTypes();

    // Load existing slots and convert to our format (if they have maxSpots, keep; else default)
    const savedSlots = selectedGuide.availabilitySlots || [];
    this.availabilitySlots = savedSlots.map((s: any) => ({
      date: s.date || '',
      startTime: s.startTime || '',
      endTime: s.endTime || '',
      duration: this.calcDuration(s.startTime, s.endTime),
      maxSpots: s.maxSpots ?? 10,   // default if not present
      sessionCount: s.sessionCount ?? 0,
      joinedUserIds: Array.isArray(s.joinedUserIds) ? [...s.joinedUserIds] : [],
    }));

    this.newSlot = { date: '', startTime: '', endTime: '', maxSpots: 10 };
    this.showAssignModal = true;
  }

  toggleTourTypeSelection(typeId: string) {
    // Enforce single selection: selecting a type replaces the previous
    // selection; clicking the same type will deselect it.
    if (this.selectedTourTypeIds.includes(typeId)) {
      this.selectedTourTypeIds = [];
    } else {
      this.selectedTourTypeIds = [typeId];
    }
    this.syncDestinationsFromTourTypes();
  }

  toggleDestinationSelection(destId: string) {
    return;
  }

  isDestinationSelected(destId: string): boolean {
    return this.selectedDestinationIds.includes(destId);
  }

  private syncDestinationsFromTourTypes() {
    const fromTypes = new Set<string>();
    for (const type of this.allTourTypes) {
      if (this.selectedTourTypeIds.includes(type.id)) {
        (type.destinations || []).forEach(id => fromTypes.add(id));
      }
    }

    this.selectedDestinationIds = Array.from(fromTypes);
  }

  /**
   * True when a single tour type is selected and this destination is not
   * part of that type's destinations (thus should be locked/disabled).
   */
  isDestinationLocked(destId: string): boolean {
    if (this.selectedTourTypeIds.length === 0) return false;
    const typeId = this.selectedTourTypeIds[0];
    const type = this.allTourTypes.find(t => t.id === typeId);
    if (!type) return false;
    return !(type.destinations || []).includes(destId);
  }

  // ── SAVE ASSIGNMENTS (UPDATED with capacity) ─────────────────────────────

  async saveAssignments() {
    if (!this.selectedGuide) return;
    this.isLoading = true;

    // Early auth check to provide clearer errors when Firestore rules would reject the write
    try {
      const auth = getAuth();
      const currentUser = auth.currentUser;
      if (!currentUser) {
        this.isLoading = false;
        this.overlay.show('You are not signed in. Please log in to save assignments.', 'Error');
        return;
      }

      // Check admins/{uid} doc to give a clearer permission error to admins-only UI
      try {
        const adminDocRef = doc(this.db, 'admins', currentUser.uid);
        const adminSnap = await getDoc(adminDocRef);
        const role = adminSnap.exists() ? (adminSnap.data() as any).role : null;
        const isAdmin = role === 'admin' || role === 'super-admin';
        if (!isAdmin) {
          this.isLoading = false;
          this.overlay.show('You do not have permission to update assignments. Contact a super-admin.', 'Error');
          return;
        }
      } catch (e) {
        console.warn('Admin lookup failed (non-fatal):', e);
        // Fall through and let the server rules handle final authorization
      }
    } catch (e) {
      console.warn('Auth check failed (non-fatal):', e);
    }

    try {
      const guideId = this.selectedGuide.id;

      // Compute final destinations
      const fromTypes = new Set<string>();
      for (const type of this.allTourTypes) {
        if (this.selectedTourTypeIds.includes(type.id)) {
          (type.destinations || []).forEach(id => fromTypes.add(id));
        }
      }
      const finalDestIds = Array.from(fromTypes);

      // Preserve existing occupancy data so saved assignments do not wipe current bookings
      const slotsWithCapacity = this.availabilitySlots.map(slot => ({
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime,
        maxSpots: slot.maxSpots ?? 10,
        sessionCount: typeof slot.sessionCount === 'number' ? slot.sessionCount : 0,
        joinedUserIds: Array.isArray(slot.joinedUserIds) ? [...slot.joinedUserIds] : []
      }));

      const selectedTourType = this.allTourTypes.find(type => type.id === this.selectedTourTypeIds[0]);
      const functions = getFunctions(this.db.app, 'us-central1');

      // Replace the guide's published availability as one logical version so
      // older slots cannot remain visible and bookable after an edit.
      const publishedSets = await getDocs(query(
        collection(this.db, 'tourSessionSets'),
        where('guideId', '==', guideId),
        where('status', '==', 'published'),
      ));
      await Promise.all(publishedSets.docs.map(async setSnapshot => {
        const setRef = doc(this.db, 'tourSessionSets', setSnapshot.id);
        await updateDoc(setRef, {
          status: 'archived',
          updatedAt: new Date().toISOString(),
        });

        const slotsSnapshot = await getDocs(collection(this.db, 'tourSessionSets', setSnapshot.id, 'slots'));
        await Promise.all(slotsSnapshot.docs
          .filter(slotSnapshot => {
            const bookedCount = Number(slotSnapshot.data()['bookedCount'] || 0);
            return bookedCount === 0 && slotSnapshot.data()['status'] === 'open';
          })
          .map(slotSnapshot => updateDoc(slotSnapshot.ref, {
            status: 'closed',
            updatedAt: new Date().toISOString(),
          })));
      }));

      const createTourSessionSet = httpsCallable(functions, 'createTourSessionSet');
      const sessionSetResult = await createTourSessionSet({
        guideId,
        guideName: this.fullName(this.selectedGuide),
        tourTypeId: this.selectedTourTypeIds[0] || '',
        tourTypeName: selectedTourType?.name || 'Tour',
        destinationIds: finalDestIds,
        destinationNames: finalDestIds.map(destId =>
          this.allDestinations.find(destination => destination.id === destId)?.name || 'Unnamed'
        ),
        slots: slotsWithCapacity.map(slot => ({
          date: slot.date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          maxSpots: slot.maxSpots,
        })),
      });
      const setId = (sessionSetResult.data as { setId: string }).setId;

      // Keep guide profile metadata for guide display; session availability is
      // now owned by tourSessionSets/{setId}/slots.
      const payload: any = {
        tourTypeIds: this.selectedTourTypeIds,
        assignedDestinationIds: finalDestIds,
        assignedDestId: finalDestIds.length > 0 ? finalDestIds[0] : '',
        assignedDestName: finalDestIds.length > 0
          ? this.allDestinations.find(d => d.id === finalDestIds[0])?.name || ''
          : '',
      };

      // Update guideDestinations sub-collection
      const q = query(collection(this.db, this.GUIDE_DEST_COLL), where('guideId', '==', guideId));
      const snapshot = await getDocs(q);
      const deletePromises = snapshot.docs.map(d => deleteDoc(doc(this.db, this.GUIDE_DEST_COLL, d.id)));
      await Promise.all(deletePromises);

      const addPromises = finalDestIds.map(destId => {
        const dest = this.allDestinations.find(d => d.id === destId);
        return addDoc(collection(this.db, this.GUIDE_DEST_COLL), {
          guideId,
          destinationId: destId,
          destinationName: dest?.name || 'Unnamed',
          assignedAt: new Date().toISOString(),
        });
      });
      await Promise.all(addPromises);

      // Update local guide list
      const idx = this.guides.findIndex(g => g.id === guideId);
      if (idx !== -1) {
        this.guides[idx] = {
          ...this.guides[idx],
          assignedDestId: payload.assignedDestId,
          assignedDestName: payload.assignedDestName,
          tourTypeIds: this.selectedTourTypeIds,
          assignedDestinationIds: finalDestIds,
          availabilitySlots: slotsWithCapacity,
        } as TourGuide;
      }

      this.applyFilters();
      console.log('Created tour session set with id:', setId);
      this.overlay.show('Assignments saved successfully!');
      this.closeAssignModal();

    } catch (err: any) {
      console.error('Error saving assignments:', err);
      this.overlay.show(`Failed to save assignments.\n${err?.message || err || 'Unknown Firestore error'}`, 'Error');
    } finally {
      this.isLoading = false;
    }
  }

  closeAssignModal() {
    this.showAssignModal        = false;
    this.selectedGuide          = null;
    this.assignedDestinationIds = [];
    this.pendingDestinationIds  = [];
    this.assignDocMap           = {};
    this.availabilitySlots      = [];
    this.editingSlotIndex       = null;
    this.newSlot                = { date: '', startTime: '', endTime: '', maxSpots: 10 };
    this.selectedTourTypeIds    = [];
    this.selectedDestinationIds = [];
  }

  // ── Schedule-Tour Modal (unchanged) ──────────────────────────────────────

  async openScheduleModal(guide: TourGuide) {
    this.selectedGuide     = guide;
    this.scheduleForm      = { destinationId: '', tourDate: '', selectedTouristIds: [] };
    this.guideDestinations = [];
    this.scannedTourists   = [];
    this.showScheduleModal = true;
    await Promise.all([
      this.loadGuideDestinations(guide.id),
      this.loadScannedTourists(guide.id),
    ]);
  }

  toggleTouristSelection(touristId: string) {
    const idx = this.scheduleForm.selectedTouristIds.indexOf(touristId);
    if (idx === -1) { this.scheduleForm.selectedTouristIds.push(touristId); }
    else            { this.scheduleForm.selectedTouristIds.splice(idx, 1);  }
  }

  isTouristSelected(touristId: string): boolean {
    return this.scheduleForm.selectedTouristIds.includes(touristId);
  }

  selectAllTourists() {
    this.scheduleForm.selectedTouristIds = this.scannedTourists.map(t => t.id);
  }

  clearTouristSelection() {
    this.scheduleForm.selectedTouristIds = [];
  }

  get allTouristsSelected(): boolean {
    return this.scannedTourists.length > 0 &&
      this.scheduleForm.selectedTouristIds.length === this.scannedTourists.length;
  }

  async scheduleTour() {
    if (!this.selectedGuide)                               { this.overlay.show('No guide selected.');                       return; }
    if (!this.scheduleForm.destinationId)                  { this.overlay.show('Please select a destination.');              return; }
    if (!this.scheduleForm.tourDate)                       { this.overlay.show('Please select a tour date.');                return; }
    if (this.scheduleForm.selectedTouristIds.length === 0) { this.overlay.show('Please select at least one tourist.');       return; }

    const selectedTourists = this.scannedTourists.filter(t =>
      this.scheduleForm.selectedTouristIds.includes(t.id)
    );
    const destination = this.guideDestinations.find(d => d.id === this.scheduleForm.destinationId);

    this.isLoading = true;
    try {
      const touristRecords = selectedTourists.map((tourist) => ({
        uid: tourist.id || '',
        name: tourist.name || '',
        email: tourist.email || '',
        gender: tourist.gender || '',
        nationality: tourist.nationality || '',
        religion: tourist.religion || '',
        dateOfBirth: tourist.dateOfBirth || '',
        age: tourist.age || '',
        birthMonth: tourist.birthMonth || '',
        address: tourist.address || '',
        joinedAt: new Date().toISOString(),
        status: 'Joined' as const,
      }));

      const docRef = await addDoc(collection(this.db, this.SESSIONS_COLL), {
        guideName:     this.fullName(this.selectedGuide),
        guideId:       this.selectedGuide.id,
        destinationId: this.scheduleForm.destinationId,
        destinationName: destination?.name || 'Unknown',
        tourTypeId:     '',
        tourTypeName:   '',
        startTime:      new Date(`${this.scheduleForm.tourDate}T00:00:00`).toISOString(),
        endTime:        '',
        tourists:      touristRecords,
        touristUids:   touristRecords.map((tourist) => tourist.uid).filter(Boolean),
        checkedInUids:  [],
        status:        'pending',
        touristList:   touristRecords,
        createdAt:     new Date().toISOString(),
      });
      console.log('Created session with id:', docRef.id);
      this.overlay.show('Tour scheduled successfully! (id: ' + docRef.id + ')');
      this.closeScheduleModal();
    } catch (err) {
      console.error('Error scheduling tour:', err);
      this.overlay.show('Failed to schedule tour. Please try again.', 'Error');
    } finally {
      this.isLoading = false;
    }
  }

  closeScheduleModal() {
    this.showScheduleModal = false;
    this.selectedGuide     = null;
    this.guideDestinations = [];
    this.scannedTourists   = [];
  }

  // ── Navigation ─────────────────────────────────────────────────────────────

  logout() { this.authService.logout(); }
}