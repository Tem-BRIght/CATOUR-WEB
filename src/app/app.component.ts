import { Component, OnInit, OnDestroy } from '@angular/core';
import { IonApp, IonRouterOutlet } from '@ionic/angular/standalone';
import { Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { PushNotifications, PushNotificationActionPerformed, Token } from '@capacitor/push-notifications';
import { getApps, initializeApp } from 'firebase/app';
import { getMessaging, getToken, onMessage } from 'firebase/messaging';
import { doc, getFirestore, setDoc, serverTimestamp } from 'firebase/firestore';
import { AuthService } from './services/auth.service';
import { environment } from '../environments/environment';
import { AppOverlayComponent } from './shared/components/app-overlay/app-overlay.component';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  standalone: true,
  imports: [IonApp, IonRouterOutlet, AppOverlayComponent],
})
export class AppComponent implements OnInit, OnDestroy {
  private cleanupPush: (() => void) | null = null;

  constructor(private authService: AuthService, private router: Router) {}

  ngOnInit(): void {
    try {
      this.authService.startHeartbeat();
      this.authService.getCurrentUser().subscribe(user => {
        if (user?.uid) void this.registerPush(user.uid);
      });
    } catch (err) {
      // ignore
    }
  }

  ngOnDestroy(): void {
    try { this.authService.stopHeartbeat(); } catch { }
    this.cleanupPush?.();
  }

  private async registerPush(uid: string): Promise<void> {
    if (this.cleanupPush) return;
    const app = getApps().length ? getApps()[0] : initializeApp(environment.firebase);
    const db = getFirestore(app);
    const saveToken = async (token: string) => setDoc(doc(db, 'users', uid, 'fcmTokens', token), {
      token, platform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web', lastSeenAt: serverTimestamp(),
    }, { merge: true });
    if (Capacitor.isNativePlatform()) {
      const registration = await PushNotifications.addListener('registration', (event: Token) => void saveToken(event.value));
      const action = await PushNotifications.addListener('pushNotificationActionPerformed', (event: PushNotificationActionPerformed) => {
        const data = event.notification.data || {};
        if (data['type'] === 'new_message' && data['ticketId']) void this.router.navigate(['/support/tickets', data['ticketId'], 'chat']);
      });
      if ((await PushNotifications.requestPermissions()).receive === 'granted') await PushNotifications.register();
      this.cleanupPush = () => { void registration.remove(); void action.remove(); };
      return;
    }
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return;
    const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const token = await getToken(getMessaging(app), { vapidKey: environment.firebaseVapidKey, serviceWorkerRegistration: registration });
    if (token) await saveToken(token);
    const unsubscribe = onMessage(getMessaging(app), payload => {
      const data = payload.data || {};
      if (data['type'] === 'new_message' && data['ticketId']) void this.router.navigate(['/support/tickets', data['ticketId'], 'chat']);
    });
    this.cleanupPush = unsubscribe;
  }
}