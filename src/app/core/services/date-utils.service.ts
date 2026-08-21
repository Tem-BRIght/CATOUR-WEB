import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class DateUtilsService {
  formatDate(date: Date, style: 'short' | 'long' = 'short'): string {
    return date.toLocaleDateString('en-US', style === 'short'
      ? { month: 'short', day: 'numeric', year: 'numeric' }
      : { month: 'long', day: 'numeric', year: 'numeric' }
    );
  }

  parseFirestoreDate(value: any, style: 'short' | 'long' = 'short'): string {
    const d = this.toDate(value);
    return d ? this.formatDate(d, style) : (typeof value === 'string' ? value : '');
  }

  toDate(raw: any): Date | null {
    if (!raw) return null;
    if (typeof raw?.toDate === 'function') return raw.toDate();
    if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
    if (typeof raw === 'object' && typeof raw.seconds === 'number') {
      return new Date(raw.seconds * 1000 + Math.floor((raw.nanoseconds ?? 0) / 1e6));
    }
    if (typeof raw === 'number') {
      const ms = raw > 1e10 ? raw : raw * 1000;
      const d = new Date(ms);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof raw === 'string') {
      const d = new Date(raw);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }
}
