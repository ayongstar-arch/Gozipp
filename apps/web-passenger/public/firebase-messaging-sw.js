/* GOZIPP disaster response — background Web Push (Firebase Cloud Messaging).
   The API sends a `notification` payload, which the FCM SDK displays even when
   the app has no tab open. Clicking it focuses the disaster page.
   Firebase web config is public by design. */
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
  const target = (event.notification.data && event.notification.data.link) || '/disaster';
  event.waitUntil(
    (async () => {
      const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = all.find((client) => client.url.includes(self.location.origin));
      if (existing) {
        existing.focus();
        if ('navigate' in existing) {
          try {
            await existing.navigate(target);
          } catch {
            /* focus is enough */
          }
        }
        return existing;
      }
      return clients.openWindow(target);
    })(),
  );
});
