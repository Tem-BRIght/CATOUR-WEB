importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDS9QJtBmMBbBZb6Sowxvc-PYEtlHe3LU',
  authDomain: 'seeways-be14b.firebaseapp.com',
  projectId: 'seeways-be14b',
  storageBucket: 'seeways-be14b.firebasestorage.app',
  messagingSenderId: '53598789861',
  appId: '1:53598789861:web:bcae5bc7423a56de49b40c',
});

firebase.messaging().onBackgroundMessage(payload => {
  const data = payload.data || {};
  self.registration.showNotification(payload.notification?.title || 'CATOUR', {
    body: payload.notification?.body || '',
    data: { link: data.link || (data.ticketId ? `/support/tickets/${data.ticketId}/chat` : '/support/tickets') },
  });
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const link = event.notification.data?.link || '/support/tickets';
  event.waitUntil(clients.openWindow(new URL(link, self.location.origin).href));
});
