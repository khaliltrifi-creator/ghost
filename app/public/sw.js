/* Ghost Bot service worker: shows Web Push notifications under each bot's name. Nothing is cached. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { data = { body: event.data && event.data.text() } }
  const title = data.title || 'Ghost Bot'
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    tag: data.tag || 'groove',
    icon: '/icon-256.png',
    badge: '/icon-256.png',
    data: { url: data.url || '/', profile: data.profile, chat: data.chat },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href
  const profile = event.notification.data?.profile
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue
      if (profile) client.postMessage({ type: 'open-bot', profile, chat: event.notification.data?.chat })
      return client.focus()
    }
    return self.clients.openWindow(target)
  })())
})
