/* GOZIPP driver: background job-offer notifications (Firebase Cloud Messaging Web Push).
   The server sends a "notification" payload, which the FCM SDK shows automatically when the
   app is in the background. Clicking it focuses the driver app. Firebase web config is public. */
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyBvEH9qYBComoC8nh1LaNIvFJW9_3gV-5Q',
  authDomain: 'gozipp-706bd.firebaseapp.com',
  projectId: 'gozipp-706bd',
  messagingSenderId: '292265529664',
  appId: '1:292265529664:web:1bf9e0207928bba73beaa5',
});
firebase.messaging();

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = all.find((c) => c.url.includes(self.location.origin));
    if (existing) return existing.focus();
    return clients.openWindow('/driver');
  })());
});
