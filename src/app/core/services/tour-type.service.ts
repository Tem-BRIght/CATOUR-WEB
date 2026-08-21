import { Injectable } from '@angular/core';
import { FirebaseService } from '../../../app/services/firebase.service';

export interface TourType {
  id: string;
  name: string;
  description?: string;
  destinations?: string[];
}

@Injectable({ providedIn: 'root' })
export class TourTypeService {
  private cache: TourType[] = [];

  constructor(private firebase: FirebaseService) {}

  async loadAll(force = false): Promise<TourType[]> {
    if (this.cache.length && !force) return this.cache;
    const data = await this.firebase.getData('tourTypes');
    // firebase.getData returns an object keyed by id for collections
    const arr: TourType[] = [];
    if (data && typeof data === 'object') {
      for (const [id, val] of Object.entries(data)) {
        arr.push({ id, ...(val as any) });
      }
    }
    this.cache = arr;
    return this.cache;
  }

  getName(id: string): string {
    return this.cache.find(t => t.id === id)?.name ?? id;
  }

  getNames(ids: string[] = []): string[] {
    return ids.map(id => this.getName(id)).filter(Boolean);
  }

  invalidate(): void { this.cache = []; }
}
