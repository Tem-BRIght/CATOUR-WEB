import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class DateUtilsService {
  parseFirestoreDate(value: any): string {
    if (!value) return '';
    if (typeof value?.toDate === 'function') return this.formatDate(value.toDate());
    if (typeof value === 'object' && typeof value.seconds === 'number') {
      const ms = value.seconds * 1000 + Math.floor((value.nanoseconds ?? 0) / 1_000_000);
      const d = new Date(ms);
      return isNaN(d.getTime()) ? '' : this.formatDate(d);
    }
    if (typeof value === 'string' && value.includes('T')) {
      const d = new Date(value);
      return isNaN(d.getTime()) ? value : this.formatDate(d);
    }
    if (typeof value === 'string') return value;
    return '';
  }

  formatDate(date: Date): string {
    return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
}
