import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export interface OverlayMessage {
  title: string;
  message: string;
}

@Injectable({ providedIn: 'root' })
export class OverlayService {
  private readonly messageSubject = new BehaviorSubject<OverlayMessage | null>(null);
  readonly message$ = this.messageSubject.asObservable();

  show(message: string, title = 'Notice'): void {
    this.messageSubject.next({ title, message });
  }

  dismiss(): void {
    this.messageSubject.next(null);
  }
}
