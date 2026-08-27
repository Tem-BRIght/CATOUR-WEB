import { CommonModule } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { initializeApp, getApps } from 'firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  Firestore,
  getDocs,
  getFirestore,
  addDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../services/auth.service';
import { OverlayService } from '../../services/overlay.service';
import { AdminLayoutComponent } from '../../shared/components/admin-layout/admin-layout.component';
import { PageAccessibilityDirective } from '../../shared/directives/page-accessibility.directive';

interface TourTypeItem {
  id: string;
  name: string;
  description: string;
  destinations: string[];
  destinationNames: string[];
}

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

@Component({
  selector: 'app-tour-types-page',
  templateUrl: './tour-types.page.html',
  styleUrls: ['./tour-types.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent, PageAccessibilityDirective],
})
export class TourTypesPage implements OnInit {
  isSuperAdmin = false;
  canCreate = true;
  canUpdate = true;
  canDelete = true;

  private readonly db: Firestore = getFirestore(firebaseApp);
  private readonly TOUR_TYPES_COLL = 'tourTypes';
  private readonly DEST_COLL = 'destinations';

  allTourTypes: TourTypeItem[] = [];
  filteredTourTypes: TourTypeItem[] = [];
  allDestinations: { id: string; name: string }[] = [];
  isLoading = false;
  isSaving = false;
  showModal = false;
  isEditing = false;
  searchTerm = '';

  form = {
    id: '',
    name: '',
    description: '',
    destinations: [] as string[],
  };

  constructor(private readonly authService: AuthService, private readonly overlay: OverlayService) {}

  async ngOnInit(): Promise<void> {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.canCreate = this.authService.hasAccess({ table: 'tourTypes', action: 'create' });
    this.canUpdate = this.authService.hasAccess({ table: 'tourTypes', action: 'update' });
    this.canDelete = this.authService.hasAccess({ table: 'tourTypes', action: 'delete' });
    await this.loadDestinations();
    await this.loadTourTypes();
  }

  async loadTourTypes(): Promise<void> {
    this.isLoading = true;
    try {
      const snapshot = await getDocs(collection(this.db, this.TOUR_TYPES_COLL));
      this.allTourTypes = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        const destinations = this.normalizeDestinationOrder(data['destinations'] ?? data['destinationIds']);
        return {
          id: docSnap.id,
          name: String(data['name'] || 'Untitled Tour Type'),
          description: String(data['description'] || ''),
          destinations,
          destinationNames: destinations
            .map((destinationId) => this.allDestinations.find((d) => d.id === destinationId)?.name || destinationId)
            .filter(Boolean),
        };
      });
      this.applyFilters();
    } catch (error) {
      console.error('Failed to load tour types:', error);
      this.allTourTypes = [];
      this.filteredTourTypes = [];
    } finally {
      this.isLoading = false;
    }
  }

  async loadDestinations(): Promise<void> {
    try {
      const snapshot = await getDocs(collection(this.db, this.DEST_COLL));
      this.allDestinations = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          name: String(data['title'] || data['name'] || 'Unnamed destination'),
        };
      });

      this.allTourTypes = this.allTourTypes.map((type) => ({
        ...type,
        destinationNames: type.destinations
          .map((destinationId) => this.allDestinations.find((d) => d.id === destinationId)?.name || destinationId)
          .filter(Boolean),
      }));

      this.applyFilters();
    } catch (error) {
      console.error('Failed to load destinations for tour type assignment:', error);
      this.allDestinations = [];
    }
  }

  applyFilters(): void {
    const term = this.searchTerm.trim().toLowerCase();
    if (!term) {
      this.filteredTourTypes = [...this.allTourTypes];
      return;
    }

    this.filteredTourTypes = this.allTourTypes.filter((item) => {
      const haystack = [item.name, item.description, item.destinationNames.join(', ')].join(' ').toLowerCase();
      return haystack.includes(term);
    });
  }

  resetFilters(): void {
    this.searchTerm = '';
    this.applyFilters();
  }

  openCreateModal(): void {
    this.isEditing = false;
    this.form = {
      id: '',
      name: '',
      description: '',
      destinations: [],
    };
    this.showModal = true;
  }

  openEditModal(type: TourTypeItem): void {
    this.isEditing = true;
    this.form = {
      id: type.id,
      name: type.name,
      description: type.description,
      destinations: [...type.destinations],
    };
    this.showModal = true;
  }

  closeModal(): void {
    this.showModal = false;
    this.form = {
      id: '',
      name: '',
      description: '',
      destinations: [],
    };
  }

  toggleDestination(destinationId: string): void {
    const currentIndex = this.form.destinations.indexOf(destinationId);
    if (currentIndex >= 0) {
      this.form.destinations = this.form.destinations.filter((id) => id !== destinationId);
      return;
    }

    this.form.destinations = [...this.form.destinations, destinationId];
  }

  isDestinationSelected(destinationId: string): boolean {
    return this.form.destinations.includes(destinationId);
  }

  getDestinationOrder(destinationId: string): number | null {
    const index = this.form.destinations.indexOf(destinationId);
    return index >= 0 ? index + 1 : null;
  }

  private normalizeDestinationOrder(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
      .map((id) => String(id).trim())
      .filter((id, index, ids) => !!id && ids.indexOf(id) === index);
  }

  async saveTourType(): Promise<void> {
    if (!this.form.name.trim()) {
      this.overlay.show('Please enter a Tour Type name.');
      return;
    }

    this.isSaving = true;
    try {
      const destinations = this.normalizeDestinationOrder(this.form.destinations);
      const payload = {
        name: this.form.name.trim(),
        description: this.form.description.trim(),
        // Array order is the tour route: index 0 is the first map stop.
        destinations,
        updatedAt: new Date().toISOString(),
      };

      let tourTypeId = this.form.id;
      if (this.isEditing && this.form.id) {
        await updateDoc(doc(this.db, this.TOUR_TYPES_COLL, this.form.id), payload);
      } else {
        const created = await addDoc(collection(this.db, this.TOUR_TYPES_COLL), {
          ...payload,
          createdAt: new Date().toISOString(),
        });
        tourTypeId = created.id;
      }

      // Sync tourTypeIds in destinations collection
      const assignedDestIds = new Set(destinations);
      const destSnapshot = await getDocs(collection(this.db, this.DEST_COLL));
      await Promise.all(destSnapshot.docs.map(async (dSnap) => {
        const dData = dSnap.data();
        const existingTourTypeIds = new Set<string>(Array.isArray(dData['tourTypeIds']) ? dData['tourTypeIds'] : []);
        const shouldHave = assignedDestIds.has(dSnap.id);
        const has = existingTourTypeIds.has(tourTypeId);
        if (shouldHave === has) return;

        if (shouldHave) {
          existingTourTypeIds.add(tourTypeId);
        } else {
          existingTourTypeIds.delete(tourTypeId);
        }
        await updateDoc(doc(this.db, this.DEST_COLL, dSnap.id), {
          tourTypeIds: Array.from(existingTourTypeIds),
          updatedAt: new Date().toISOString(),
        });
      }));

      this.closeModal();
      await this.loadTourTypes();
      await this.loadDestinations();
    } catch (error) {
      console.error('Failed to save tour type:', error);
      this.overlay.show('Could not save this tour type. Please try again.', 'Error');
    } finally {
      this.isSaving = false;
    }
  }

  async deleteTourType(type: TourTypeItem): Promise<void> {
    if (!confirm(`Delete "${type.name}"? This action cannot be undone.`)) {
      return;
    }

    try {
      await deleteDoc(doc(this.db, this.TOUR_TYPES_COLL, type.id));

      // Clean up tour guides assigned to this tour type
      const guidesSnapshot = await getDocs(collection(this.db, 'tourGuides'));
      await Promise.all(guidesSnapshot.docs.map((guideDoc) => {
        const data = guideDoc.data();
        const tourTypeIds = Array.isArray(data['tourTypeIds']) ? data['tourTypeIds'] as string[] : [];
        if (!tourTypeIds.includes(type.id)) return Promise.resolve();
        return updateDoc(doc(this.db, 'tourGuides', guideDoc.id), {
          tourTypeIds: tourTypeIds.filter((id) => id !== type.id),
        });
      }));

      // Clean up destinations assigned to this tour type
      const destSnapshot = await getDocs(collection(this.db, this.DEST_COLL));
      await Promise.all(destSnapshot.docs.map(async (dSnap) => {
        const dData = dSnap.data();
        const tourTypeIds = Array.isArray(dData['tourTypeIds']) ? dData['tourTypeIds'] as string[] : [];
        if (!tourTypeIds.includes(type.id)) return;
        await updateDoc(doc(this.db, this.DEST_COLL, dSnap.id), {
          tourTypeIds: tourTypeIds.filter((id) => id !== type.id),
          updatedAt: new Date().toISOString(),
        });
      }));

      await this.loadTourTypes();
      await this.loadDestinations();
    } catch (error) {
      console.error('Failed to delete tour type:', error);
      this.overlay.show('Could not delete the selected tour type.', 'Error');
    }
  }
}
