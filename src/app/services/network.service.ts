import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, fromEvent, merge, of } from 'rxjs';
import { map, startWith, debounceTime } from 'rxjs/operators';

@Injectable({
  providedIn: 'root'
})
export class NetworkService {
  private onlineStatusSubject = new BehaviorSubject<boolean>(true);
  public onlineStatus$: Observable<boolean> = this.onlineStatusSubject.asObservable();

  private hasInternetSubject = new BehaviorSubject<boolean>(navigator.onLine);
  public hasInternet$: Observable<boolean> = this.hasInternetSubject.asObservable();

  constructor() {
    this.initNetworkMonitoring();
  }

  private initNetworkMonitoring(): void {
    // Monitor online/offline events
    merge(
      fromEvent(window, 'online').pipe(map(() => true)),
      fromEvent(window, 'offline').pipe(map(() => false))
    )
      .pipe(
        startWith(navigator.onLine),
        debounceTime(300)
      )
      .subscribe((isOnline) => {
        this.onlineStatusSubject.next(isOnline);
        this.hasInternetSubject.next(isOnline);
        console.log(`Network status changed: ${isOnline ? 'ONLINE' : 'OFFLINE'}`);
      });
  }

  /**
   * Check if device is currently online
   */
  isOnline(): boolean {
    return navigator.onLine && this.onlineStatusSubject.value;
  }

  /**
   * Check if device has internet connection
   */
  hasInternet(): boolean {
    return this.hasInternetSubject.value;
  }

  /**
   * Get the current online status as an observable
   */
  getOnlineStatus(): Observable<boolean> {
    return this.onlineStatus$;
  }
}
