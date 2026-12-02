import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Loader } from '@googlemaps/js-api-loader';
import { initializeApp, getApps } from 'firebase/app';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  Firestore,
  getDocs,
  getFirestore,
  orderBy,
  query,
  onSnapshot,
  Unsubscribe,
  updateDoc,
} from 'firebase/firestore';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../services/auth.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { FilterBarComponent } from '../../shared/components/filter-bar/filter-bar.component';
import { StatsGridComponent, StatItem } from '../../shared/components/stats-grid/stats-grid.component';
import { PageAccessibilityDirective } from '../../shared/directives/page-accessibility.directive';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

interface DestinationItem {
  id: string;
  name: string;
  status: 'published' | 'draft';
  tempStatus: 'Temporarily Closed' | null;
  closeReason: string;
  category: string;
  imageUrl: string;
  images: string[];
  shortDescription: string;
  fullDescription: string;
  address: string;
  hours: string;
  entranceFee: string;
  goodFor: string[];
  parking: string;
  contactNumber: string;
  website: string;
  tourTypeIds: string[];
  createdAt: string;
  updatedAt: string;
  locationCoords: { lat: number; lng: number } | null;
}

@Component({
  selector: 'app-destinations-page',
  templateUrl: './destinations.page.html',
  styleUrls: ['./destinations.page.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AdminLayoutComponent,
    FilterBarComponent,
    StatsGridComponent,
    PageAccessibilityDirective,
  ],
})
export class DestinationsPage implements OnInit, OnDestroy {
  isSuperAdmin = false;
  canCreate = true;
  canUpdate = true;
  canDelete = true;

  constructor(private readonly authService: AuthService) {}

  private readonly db: Firestore = getFirestore(firebaseApp);

  allDestinations: DestinationItem[] = [];
  filteredDestinations: DestinationItem[] = [];
  searchTerm = '';
  isLoading = false;
  isFetching = false;
  errorMessage = '';
  stats: StatItem[] = [];
  totalItems = 0;
  rankMap = new Map<string, number>();
  currentPage = 1;
  itemsPerPage = 12;
  showContentModal = false;
  showDeleteConfirm = false;
  showTempCloseModal = false;
  isEditing = false;
  isSaving = false;
  selectedDestination: DestinationItem | null = null;
  tempCloseReason = '';
  form: Partial<DestinationItem> = this.emptyForm();
  readonly goodForOptions = ['Adventure', 'Family', 'Culture', 'Nature', 'Relaxation', 'Food', 'Shopping', 'History'];
  readonly parkingOptions = ['Available', 'Limited', 'Street Parking', 'Paid Parking', 'Valet', 'None'];
  readonly maxImagesPerDestination = 20; // Max gallery images cap
  allTourTypes: { id: string; name: string; description?: string; destinations?: string[] }[] = [];
  showTourTypeModal = false;
  tourTypeDraft = '';
  tourTypeDescriptionDraft = '';
  tourTypeDestinationIds: string[] = [];
  editingTourTypeId: string | null = null;
  qrCodeDataUrl = '';
  draggedImageIndex: number | null = null;
  dragOverImageIndex: number | null = null;
  private map: any = null;
  private marker: any = null;
  private destinationsUnsubscribe: Unsubscribe | null = null;
  private rankingUnsubscribe: Unsubscribe | null = null;
  private tourTypesUnsubscribe: Unsubscribe | null = null;
  private readonly destinationPinIcon = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(`
<svg width="40" height="50" viewBox="0 0 40 50" xmlns="http://www.w3.org/2000/svg">
  <path d="M20 1C9.5 1 1 9.4 1 19.7 1 33.6 20 49 20 49s19-15.4 19-29.3C39 9.4 30.5 1 20 1z" fill="#1555ad" stroke="#ffffff" stroke-width="2.5"/>
  <circle cx="20" cy="19.5" r="9" fill="#ffffff"/>
  <path d="M20 14.2c-2.8 0-5 2.2-5 5 0 3.7 5 9 5 9s5-5.3 5-9c0-2.8-2.2-5-5-5zm0 6.8a1.8 1.8 0 110-3.6 1.8 1.8 0 010 3.6z" fill="#1555ad"/>
</svg>`.trim())}`;

  ngOnInit(): void {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.canCreate = this.authService.hasAccess({ table: 'destinations', action: 'create' });
    this.canUpdate = this.authService.hasAccess({ table: 'destinations', action: 'update' });
    this.canDelete = this.authService.hasAccess({ table: 'destinations', action: 'delete' });
    this.loadDestinations();
    this.loadRanking();
    this.loadTourTypes();
  }

  ngOnDestroy(): void {
    this.destinationsUnsubscribe?.();
    this.destinationsUnsubscribe = null;
    this.rankingUnsubscribe?.();
    this.rankingUnsubscribe = null;
    this.tourTypesUnsubscribe?.();
    this.tourTypesUnsubscribe = null;
  }

  async loadDestinations(): Promise<void> {
    this.isLoading = true;
    this.isFetching = true;
    this.errorMessage = '';

    try {
      this.destinationsUnsubscribe?.();
      this.destinationsUnsubscribe = onSnapshot(
        query(collection(this.db, 'destinations'), orderBy('createdAt', 'desc')),
        (snapshot) => {
          this.allDestinations = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        const galleryImages = Array.isArray(data['images']) ? data['images'].filter(Boolean) as string[] : [];
        const primaryImage = data['imageUrl'] || data['image'] || galleryImages[0] || 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1200&q=80';
        return {
          id: docSnap.id,
          name: data['name'] || data['title'] || 'Untitled destination',
          status: data['status'] === 'draft' ? 'draft' : 'published',
          tempStatus: data['tempStatus'] === 'Temporarily Closed' ? 'Temporarily Closed' : null,
          closeReason: data['closeReason'] || '',
          category: data['category'] || 'General',
          imageUrl: primaryImage,
          images: galleryImages.length ? galleryImages : [primaryImage],
          shortDescription: data['shortDescription'] || data['description'] || 'No description available.',
          fullDescription: data['fullDescription'] || data['description'] || '',
          address: data['address'] || data['location'] || 'Location not set',
          hours: data['hours'] || '',
          entranceFee: data['entranceFee'] || '',
          goodFor: Array.isArray(data['goodFor']) ? data['goodFor'] : [],
          parking: data['parking'] || 'Available',
          contactNumber: data['contactNumber'] || '',
          website: data['website'] || '',
          tourTypeIds: Array.isArray(data['tourTypeIds']) ? data['tourTypeIds'] : [],
          locationCoords: data['locationCoords'] || null,
          createdAt: this.formatDate(data['createdAt']),
          updatedAt: this.formatDate(data['updatedAt']),
        } satisfies DestinationItem;
          });

          this.applyFilters();
          this.refreshStats();
          this.isLoading = false;
          this.isFetching = false;
          this.totalItems = this.filteredDestinations.length;
        },
        (error) => {
          console.error('[DestinationsPage] Destination listener failed:', error);
          this.errorMessage = 'Failed to load destination content. Please try again.';
          this.isLoading = false;
          this.isFetching = false;
        },
      );
    } catch (error) {
      console.error('[DestinationsPage] Failed to load destinations:', error);
      this.errorMessage = 'Failed to load destination content. Please try again.';
      this.allDestinations = [];
      this.filteredDestinations = [];
    }
  }

  applyFilters(): void {
    const query = this.searchTerm.trim().toLowerCase();

    this.filteredDestinations = this.allDestinations.filter((destination) => {
      if (!query) return true;
      return [
        destination.name,
        destination.category,
        destination.address,
        destination.shortDescription,
        destination.fullDescription,
      ].some((value) => value.toLowerCase().includes(query));
    });

    this.currentPage = 1;
    this.totalItems = this.filteredDestinations.length;
    this.refreshStats();
  }

  resetFilters(): void {
    this.searchTerm = '';
    this.applyFilters();
  }

  private refreshStats(): void {
    this.stats = [
      { label: 'Total Destination', value: this.allDestinations.length },
      { label: 'Published', value: this.allDestinations.filter((destination) => destination.status === 'published').length },
      { label: 'Drafts', value: this.allDestinations.filter((destination) => destination.status === 'draft').length },
      { label: 'Temporarily Closed', value: this.allDestinations.filter((destination) => destination.tempStatus === 'Temporarily Closed').length },
    ];
  }

  private emptyForm(): Partial<DestinationItem> {
    return { name: '', category: 'General', imageUrl: '', images: [], shortDescription: '', fullDescription: '', address: '', hours: '', entranceFee: '', goodFor: [], parking: 'Available', contactNumber: '', website: '', tourTypeIds: [], locationCoords: null, status: 'published', tempStatus: null, closeReason: '' };
  }

  async loadTourTypes(): Promise<void> {
    try {
      this.tourTypesUnsubscribe?.();
      this.tourTypesUnsubscribe = onSnapshot(collection(this.db, 'tourTypes'), (snapshot) => {
        this.allTourTypes = snapshot.docs
          .map((tourType) => ({
            id: tourType.id,
            name: String(tourType.data()['name'] || tourType.data()['title'] || 'Unnamed tour type'),
            description: String(tourType.data()['description'] || ''),
            destinations: Array.isArray(tourType.data()['destinations']) ? tourType.data()['destinations'] : [],
          }))
          .sort((a, b) => a.name.localeCompare(b.name));

        // Keep the destination view correct even for older records that only
        // stored the assignment on tourTypes/{id}.destinations.
        const typeIdsByDestination = new Map<string, string[]>();
        this.allTourTypes.forEach((type) => {
          (type.destinations || []).forEach((destinationId) => {
            const ids = typeIdsByDestination.get(destinationId) || [];
            if (!ids.includes(type.id)) ids.push(type.id);
            typeIdsByDestination.set(destinationId, ids);
          });
        });

        this.allDestinations = this.allDestinations.map((destination) => ({
          ...destination,
          tourTypeIds: Array.from(new Set([
            ...(destination.tourTypeIds || []),
            ...(typeIdsByDestination.get(destination.id) || []),
          ])),
        }));
      }, (error) => {
        console.error('[DestinationsPage] Tour type listener failed:', error);
        this.allTourTypes = [];
      });
    } catch (error) {
      console.error('[DestinationsPage] Failed to load tour types:', error);
      this.allTourTypes = [];
    }
  }

  openTourTypeModal(): void {
    this.showTourTypeModal = true;
    this.tourTypeDraft = '';
    this.tourTypeDescriptionDraft = '';
    this.tourTypeDestinationIds = [];
    this.editingTourTypeId = null;
  }

  closeTourTypeModal(): void {
    this.showTourTypeModal = false;
    this.tourTypeDraft = '';
    this.tourTypeDescriptionDraft = '';
    this.tourTypeDestinationIds = [];
    this.editingTourTypeId = null;
  }

  editTourType(type: { id: string; name: string; description?: string }): void {
    this.editingTourTypeId = type.id;
    this.tourTypeDraft = type.name;
    this.tourTypeDescriptionDraft = type.description || '';
    this.tourTypeDestinationIds = [...(this.allTourTypes.find((item) => item.id === type.id)?.destinations || [])];
  }

  toggleTourTypeDestination(destinationId: string): void {
    this.tourTypeDestinationIds = this.tourTypeDestinationIds.includes(destinationId)
      ? this.tourTypeDestinationIds.filter((id) => id !== destinationId)
      : [...this.tourTypeDestinationIds, destinationId];
  }

  isTourTypeDestinationSelected(destinationId: string): boolean {
    return this.tourTypeDestinationIds.includes(destinationId);
  }

  getTourTypeDestinationOrder(destinationId: string): number | null {
    const index = this.tourTypeDestinationIds.indexOf(destinationId);
    return index >= 0 ? index + 1 : null;
  }

  async saveTourType(): Promise<void> {
    const trimmed = this.tourTypeDraft.trim();
    if (!trimmed) return;

    this.isSaving = true;
    try {
      let tourTypeId = this.editingTourTypeId || '';
      const destinations = [...new Set(this.tourTypeDestinationIds)];
      if (this.editingTourTypeId) {
        await updateDoc(doc(this.db, 'tourTypes', this.editingTourTypeId), {
          name: trimmed,
          description: this.tourTypeDescriptionDraft.trim(),
          destinations,
          updatedAt: new Date().toISOString(),
        });
      } else {
        const created = await addDoc(collection(this.db, 'tourTypes'), {
          name: trimmed,
          description: this.tourTypeDescriptionDraft.trim(),
          destinations,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        tourTypeId = created.id;
      }

      await Promise.all(this.allDestinations.map((destination) => {
        const tourTypeIds = new Set(destination.tourTypeIds || []);
        if (destinations.includes(destination.id)) tourTypeIds.add(tourTypeId);
        else tourTypeIds.delete(tourTypeId);
        return updateDoc(doc(this.db, 'destinations', destination.id), {
          tourTypeIds: Array.from(tourTypeIds),
          updatedAt: new Date().toISOString(),
        });
      }));

      await this.loadTourTypes();
      this.closeTourTypeModal();
    } catch (error) {
      console.error('[DestinationsPage] Failed to save tour type:', error);
      this.errorMessage = 'Failed to save tour type. Please try again.';
    } finally {
      this.isSaving = false;
    }
  }

  async deleteTourType(type: { id: string; name: string }): Promise<void> {
    if (!confirm(`Delete the tour type "${type.name}"?`)) return;

    this.isSaving = true;
    try {
      await deleteDoc(doc(this.db, 'tourTypes', type.id));
      await Promise.all(this.allDestinations.map((destination) => {
        const tourTypeIds = (destination.tourTypeIds || []).filter((id) => id !== type.id);
        return updateDoc(doc(this.db, 'destinations', destination.id), {
          tourTypeIds,
          updatedAt: new Date().toISOString(),
        });
      }));
      await this.loadTourTypes();
    } catch (error) {
      console.error('[DestinationsPage] Failed to delete tour type:', error);
      this.errorMessage = 'Failed to delete tour type. Please try again.';
    } finally {
      this.isSaving = false;
    }
  }

  async loadRanking(): Promise<void> {
    try {
      this.rankingUnsubscribe?.();
      this.rankingUnsubscribe = onSnapshot(collection(this.db, 'visits'), (snapshot) => {
        const counts = new Map<string, number>();
        snapshot.docs.forEach((visit) => {
          const name = String(visit.data()['destinationTop'] || '');
          if (name) counts.set(name, (counts.get(name) || 0) + 1);
        });
        this.rankMap = new Map([...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([name], index) => [name, index + 1]));
      }, (error) => {
        console.warn('[DestinationsPage] Ranking listener unavailable; continuing without visit rankings.', error);
        this.rankMap = new Map();
      });
    } catch (error) {
      console.warn('[DestinationsPage] Ranking unavailable; continuing without visit rankings.', error);
      this.rankMap = new Map();
    }
  }

  get paginatedDestinations(): DestinationItem[] {
    const start = (this.currentPage - 1) * this.itemsPerPage;
    return this.filteredDestinations.slice(start, start + this.itemsPerPage);
  }

  get totalPages(): number { return Math.ceil(this.filteredDestinations.length / this.itemsPerPage); }
  get pages(): number[] { return Array.from({ length: this.totalPages }, (_, index) => index + 1); }
  get galleryPreviewImages(): string[] {
    const images = this.form.images && this.form.images.length ? this.form.images : (this.form.imageUrl ? [this.form.imageUrl] : []);
    return images.filter((image): image is string => Boolean(image));
  }

  get galleryImageCount(): string {
    const count = this.galleryPreviewImages.length;
    return `${count}/${this.maxImagesPerDestination}`;
  }

  isGalleryAtCapacity(): boolean {
    return this.galleryPreviewImages.length >= this.maxImagesPerDestination;
  }

  getRank(name: string): number | null { return this.rankMap.get(name) || null; }
  changePage(page: number): void { this.currentPage = page; }

  toggleGoodFor(option: string): void {
    const selected = this.form.goodFor || [];
    this.form.goodFor = selected.includes(option)
      ? selected.filter((item) => item !== option)
      : [...selected, option];
  }

  selectTourType(typeId: string): void {
    const current = this.form.tourTypeIds || [];
    this.form.tourTypeIds = current.includes(typeId)
      ? current.filter((id) => id !== typeId)
      : [...current, typeId];
  }

  getTourTypeNames(ids: string[] = []): string[] {
    return ids.map((id) => this.allTourTypes.find((type) => type.id === id)?.name || id);
  }

  getDestinationNames(ids: string[] = []): string[] {
    return ids.map((id) => this.allDestinations.find((destination) => destination.id === id)?.name || id);
  }

  onImageSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    if (!files.length) return;

    const validFiles = files.filter((file) => file.type.startsWith('image/'));
    if (!validFiles.length) {
      this.errorMessage = 'Please select valid image files.';
      return;
    }

    const currentImages = this.form.images || [];
    const availableSlots = this.maxImagesPerDestination - currentImages.length;

    if (availableSlots <= 0) {
      this.errorMessage = `Maximum ${this.maxImagesPerDestination} images per destination reached. Please remove some images before adding more.`;
      input.value = '';
      return;
    }

    const filesToProcess = validFiles.slice(0, availableSlots);
    if (validFiles.length > availableSlots) {
      this.errorMessage = `Only ${availableSlots} image(s) can be added. You have ${currentImages.length}/${this.maxImagesPerDestination} images. Excess images will be ignored.`;
    }

    const readers = filesToProcess.map((file) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result === 'string') {
          resolve(result);
        } else {
          reject(new Error('Image data is not a string.'));
        }
      };
      reader.onerror = () => reject(new Error(`Failed to read image: ${file.name}`));
      reader.onabort = () => reject(new Error(`Image read cancelled: ${file.name}`));
      reader.readAsDataURL(file);
    }));

    Promise.all(readers)
      .then((imageUrls) => {
        const merged = Array.from(new Set([...(this.form.images || []), ...imageUrls].filter(Boolean)));
        this.form.images = merged.slice(0, this.maxImagesPerDestination);
        this.form.imageUrl = merged[0] || '';
        this.errorMessage = '';
      })
      .catch((error) => {
        console.error('[DestinationsPage] Failed to read selected images:', error);
        this.errorMessage = `Image upload failed: ${error.message || 'Unknown error'}. Please try different images.`;
      })
      .finally(() => {
        input.value = '';
      });
  }

  removeGalleryImage(imageToRemove: string): void {
    const nextImages = (this.form.images || []).filter((image) => image !== imageToRemove);
    this.form.images = nextImages;
    this.form.imageUrl = nextImages[0] || '';
  }

  // The first image in `images` is always the cover/featured photo shown on
  // the app's home page. These handlers let an admin drag any thumbnail into
  // the first slot (or tap "Set as home image" on touch devices) to change it.
  isFeaturedImage(index: number): boolean {
    return index === 0;
  }

  onImageDragStart(index: number): void {
    this.draggedImageIndex = index;
  }

  onImageDragOver(event: DragEvent, index: number): void {
    event.preventDefault();
    this.dragOverImageIndex = index;
  }

  onImageDragLeave(index: number): void {
    if (this.dragOverImageIndex === index) this.dragOverImageIndex = null;
  }

  onImageDrop(index: number): void {
    this.reorderImage(this.draggedImageIndex, index);
    this.draggedImageIndex = null;
    this.dragOverImageIndex = null;
  }

  onImageDragEnd(): void {
    this.draggedImageIndex = null;
    this.dragOverImageIndex = null;
  }

  setAsFeaturedImage(index: number): void {
    this.reorderImage(index, 0);
  }

  private reorderImage(fromIndex: number | null, toIndex: number): void {
    const images = [...(this.form.images || [])];
    if (fromIndex === null || fromIndex === toIndex || !images[fromIndex]) return;

    const [moved] = images.splice(fromIndex, 1);
    images.splice(toIndex, 0, moved);

    this.form.images = images;
    this.form.imageUrl = images[0] || '';
  }

  removeImage(): void {
    this.form.imageUrl = '';
    this.form.images = [];
  }

  openCreateModal(): void {
    if (!this.canCreate) return;
    this.isEditing = false;
    this.selectedDestination = null;
    this.form = this.emptyForm();
    this.showContentModal = true;
    setTimeout(() => this.initializeMap(), 150);
  }

  openEditModal(destination: DestinationItem): void {
    if (!this.canUpdate) return;
    this.isEditing = true;
    this.selectedDestination = destination;
    this.form = { ...destination, goodFor: [...destination.goodFor], tourTypeIds: [...destination.tourTypeIds] };
    this.showContentModal = true;
    setTimeout(() => this.initializeMap(), 150);
  }

  viewDestination(destination: DestinationItem): void {
    this.isEditing = false;
    this.selectedDestination = destination;
    this.form = { ...destination };
    this.showContentModal = true;
    this.qrCodeDataUrl = '';
    setTimeout(() => this.generateQrCode(destination), 150);
  }

  closeModal(): void { this.destroyMap(); this.showContentModal = false; this.selectedDestination = null; }

  private async initializeMap(): Promise<void> {
    const element = document.getElementById('destination-map');
    if (!element) return;
    this.destroyMap();
    const coords = this.form.locationCoords || { lat: 14.58, lng: 121.085 };
    try {
      const loader = new Loader({ apiKey: environment.googleMapsApiKey, version: 'weekly' });
      await loader.load();
      if (!document.getElementById('destination-map')) return;
      const googleMaps = (window as any).google.maps;
      const mapElement = document.getElementById('destination-map') as HTMLElement;
      mapElement.style.touchAction = 'none';
      this.map = new googleMaps.Map(element, {
        center: coords,
        zoom: 14,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        clickableIcons: false,
        styles: [
          {
            featureType: 'poi',
            stylers: [{ visibility: 'off' }]
          }
        ],
      });
      if (this.form.locationCoords) {
        this.marker = new googleMaps.Marker({
          position: coords,
          map: this.map,
          title: String(this.form.name || 'Destination'),
          icon: {
            url: this.destinationPinIcon,
            scaledSize: new googleMaps.Size(38, 48),
            anchor: new googleMaps.Point(19, 46),
          },
        });
      }
      this.map.addListener('click', (event: any) => {
        if (event.latLng) this.setLocation(event.latLng.lat(), event.latLng.lng());
      });
    } catch (error) {
      console.error('[DestinationsPage] Google Maps failed to load:', error);
    }
  }

  private setLocation(lat: number, lng: number): void {
    this.form.locationCoords = { lat, lng };
    if (this.marker) this.marker.setPosition({ lat, lng });
    else if (this.map) this.marker = new (window as any).google.maps.Marker({
      position: { lat, lng },
      map: this.map,
      title: String(this.form.name || 'Destination'),
      icon: {
        url: this.destinationPinIcon,
        scaledSize: new (window as any).google.maps.Size(38, 48),
        anchor: new (window as any).google.maps.Point(19, 46),
      },
    });
  }

  private destroyMap(): void {
    if (this.marker) this.marker.setMap(null);
    this.map = null;
    this.marker = null;
  }

  async generateQrCode(destination: DestinationItem): Promise<void> {
    const library = await this.loadQrLibrary();
    const canvas = document.getElementById('qr-canvas') as HTMLCanvasElement | null;
    if (!library || !canvas) return;
    await library.toCanvas(canvas, `${window.location.origin}/destination?id=${destination.id}`, { width: 180, margin: 2 });
    this.qrCodeDataUrl = canvas.toDataURL('image/png');
  }

  private loadQrLibrary(): Promise<any> {
    const globalWindow = window as any;
    if (globalWindow.QRCode) return Promise.resolve(globalWindow.QRCode);
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/qrcode/build/qrcode.min.js';
      script.onload = () => resolve(globalWindow.QRCode);
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    });
  }

  downloadQrCode(name: string): void {
    if (!this.qrCodeDataUrl) return;
    const link = document.createElement('a');
    link.href = this.qrCodeDataUrl;
    link.download = `qr-${name.replace(/\s+/g, '-').toLowerCase()}.png`;
    link.click();
  }

  async saveContent(): Promise<void> {
    if (!this.form.name?.trim()) { this.errorMessage = 'Destination name is required.'; return; }
    this.isSaving = true;
    const now = new Date().toISOString();
    const trimmedName = this.form.name.trim();
    const galleryImages = Array.isArray(this.form.images) ? this.form.images.filter(Boolean) : [];
    const coverImage = this.form.imageUrl || galleryImages[0] || '';
    const payload = {
      ...this.emptyForm(),
      ...this.form,
      name: trimmedName,
      title: trimmedName,
      imageUrl: coverImage,
      image: coverImage,
      images: galleryImages.length ? galleryImages : (coverImage ? [coverImage] : []),
      tourTypeIds: this.form.tourTypeIds || [],
      updatedAt: now,
    };
    try {
      let destinationId = this.selectedDestination?.id || '';
      if (this.isEditing && this.selectedDestination) {
        destinationId = this.selectedDestination.id;
        await updateDoc(doc(this.db, 'destinations', destinationId), payload as Record<string, unknown>);
        const index = this.allDestinations.findIndex((item) => item.id === this.selectedDestination?.id);
        if (index >= 0) this.allDestinations[index] = { ...this.allDestinations[index], ...payload } as DestinationItem;
      } else {
        const created = await addDoc(collection(this.db, 'destinations'), { ...payload, createdAt: now });
        destinationId = created.id;
        this.allDestinations.unshift({ ...payload, id: created.id, createdAt: now } as DestinationItem);
      }

      const selectedTourTypeIds = new Set(payload.tourTypeIds);
      await Promise.all(this.allTourTypes.map(async (type) => {
        const destinations = new Set(type.destinations || []);
        if (selectedTourTypeIds.has(type.id)) destinations.add(destinationId);
        else destinations.delete(destinationId);

        const nextDestinations = Array.from(destinations);
        const currentDestinations = type.destinations || [];
        if (nextDestinations.length === currentDestinations.length &&
            nextDestinations.every((id) => currentDestinations.includes(id))) {
          return;
        }

        await updateDoc(doc(this.db, 'tourTypes', type.id), {
          destinations: nextDestinations,
          updatedAt: now,
        });
      }));

      await this.loadTourTypes();
      this.applyFilters();
      this.closeModal();
    } catch (error) {
      console.error('[DestinationsPage] Failed to save destination:', error);
      this.errorMessage = 'Failed to save destination. Please try again.';
    } finally { this.isSaving = false; }
  }

  confirmDelete(destination: DestinationItem): void { if (this.canDelete) { this.selectedDestination = destination; this.showDeleteConfirm = true; } }
  cancelDelete(): void { this.showDeleteConfirm = false; this.selectedDestination = null; }

  async deleteContent(): Promise<void> {
    if (!this.selectedDestination || !this.canDelete) return;
    this.isSaving = true;
    const destId = this.selectedDestination.id;
    try {
      await deleteDoc(doc(this.db, 'destinations', destId));

      // Clean up tour types assigned to this destination
      const tourTypesSnapshot = await getDocs(collection(this.db, 'tourTypes'));
      await Promise.all(tourTypesSnapshot.docs.map(async (tSnap) => {
        const tData = tSnap.data();
        const destinations = Array.isArray(tData['destinations']) ? tData['destinations'] as string[] : [];
        if (!destinations.includes(destId)) return;
        await updateDoc(doc(this.db, 'tourTypes', tSnap.id), {
          destinations: destinations.filter((id) => id !== destId),
          updatedAt: new Date().toISOString(),
        });
      }));

      // Clean up tour guides assigned to this destination
      const guidesSnapshot = await getDocs(collection(this.db, 'tourGuides'));
      await Promise.all(guidesSnapshot.docs.map(async (gSnap) => {
        const gData = gSnap.data();
        const assignedDestinationIds = Array.isArray(gData['assignedDestinationIds']) ? gData['assignedDestinationIds'] as string[] : [];
        const assignedDestId = gData['assignedDestId'] || '';
        if (!assignedDestinationIds.includes(destId) && assignedDestId !== destId) return;

        const updatedDestIds = assignedDestinationIds.filter((id) => id !== destId);
        await updateDoc(doc(this.db, 'tourGuides', gSnap.id), {
          assignedDestinationIds: updatedDestIds,
          assignedDestId: assignedDestId === destId ? (updatedDestIds[0] || '') : assignedDestId,
          updatedAt: new Date().toISOString(),
        });
      }));

      this.allDestinations = this.allDestinations.filter((item) => item.id !== destId);
      this.applyFilters();
      this.cancelDelete();
      await this.loadTourTypes();
    } catch (error) {
      console.error('[DestinationsPage] Failed to delete destination:', error);
      this.errorMessage = 'Failed to delete destination. Please try again.';
    } finally { this.isSaving = false; }
  }

  openTempCloseModal(destination: DestinationItem): void { this.selectedDestination = destination; this.tempCloseReason = ''; this.showTempCloseModal = true; }
  closeTempCloseModal(): void { this.showTempCloseModal = false; this.tempCloseReason = ''; }

  async confirmTempClose(): Promise<void> {
    if (!this.selectedDestination || !this.tempCloseReason.trim()) return;
    this.isSaving = true;
    try {
      await updateDoc(doc(this.db, 'destinations', this.selectedDestination.id), { tempStatus: 'Temporarily Closed', closeReason: this.tempCloseReason.trim(), closedAt: new Date().toISOString() });
      this.selectedDestination.tempStatus = 'Temporarily Closed';
      this.selectedDestination.closeReason = this.tempCloseReason.trim();
      this.applyFilters();
      this.closeTempCloseModal();
    } catch (error) { this.errorMessage = 'Failed to temporarily close destination.'; }
    finally { this.isSaving = false; }
  }

  async reopenDestination(destination: DestinationItem): Promise<void> {
    this.isSaving = true;
    try {
      await updateDoc(doc(this.db, 'destinations', destination.id), { tempStatus: null, closeReason: '', closedAt: null });
      destination.tempStatus = null;
      destination.closeReason = '';
      this.applyFilters();
    } catch (error) { this.errorMessage = 'Failed to reopen destination.'; }
    finally { this.isSaving = false; }
  }

  private formatDate(value: unknown): string {
    if (!value) return 'N/A';

    if (value instanceof Date) {
      return value.toLocaleDateString();
    }

    if (typeof value === 'string') {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toLocaleDateString();
      }
      return value;
    }

    if (typeof value === 'number') {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? 'N/A' : parsed.toLocaleDateString();
    }

    return 'N/A';
  }
}