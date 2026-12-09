/**
 * Device side of per-bot notifications. The hub decides who to notify (see hub/groove_hub/notify.py):
 *  - Windows and Mac: the hub shows a native notification titled with the bot's name under the "Ghost Bot"
 *    app name (a toast, or a macOS notification). This module gives it each bot's picture as a PNG once.
 *  - Phones and browsers: Web Push through this page's service worker (iOS needs the Home Screen app).
 */
import { hub, isTauri } from './hub'
import { avatarSvg } from '../components/Avatar'
import type { Bot } from '../types'

export type PushSupport = 'ready' | 'needs-https' | 'needs-home-screen' | 'native-app' | 'unsupported'

export function pushSupport(): PushSupport {
  if (isTauri()) return 'native-app'
  if (!window.isSecureContext) return 'needs-https'
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    return ios && !standalone ? 'needs-home-screen' : 'unsupported'
  }
  if (ios && !standalone) return 'needs-home-screen'
  return 'ready'
}

function urlKey(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
}

function deviceName(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (/Windows/.test(ua)) return 'Windows browser'
  if (/Mac/.test(ua)) return 'Mac browser'
  return 'Browser'
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ready') return null
  const reg = await navigator.serviceWorker.getRegistration('/')
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Ask for permission (must run from a tap), subscribe, and register this device with the hub. */
export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked in this device’s settings.' : 'Permission was not granted.')
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const { publicKey } = await hub.rest<{ publicKey: string }>('/api/notify')
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlKey(publicKey) as BufferSource })
  await hub.rest('/api/push/subscribe', { subscription: sub.toJSON(), device: deviceName() })
  window.dispatchEvent(new Event('groove:push-changed'))
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription()
  if (!sub) return
  await hub.rest('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {})
  await sub.unsubscribe()
  window.dispatchEvent(new Event('groove:push-changed'))
}

/** Keep the service worker installed so a notification tap opens the right bot. */
export function installServiceWorker(onOpenBot: (profile: string) => void) {
  if (pushSupport() !== 'ready') return
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'open-bot' && typeof event.data.profile === 'string') onOpenBot(typeof event.data.chat === 'string' ? event.data.chat : event.data.profile)
  })
}

const sentIcons = new Set<string>()

async function toPng(src: string, svg: boolean): Promise<Blob | null> {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.decoding = 'async'
  img.src = svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}` : src
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 96
  const ctx = canvas.getContext('2d')!
  const side = Math.min(img.naturalWidth || 96, img.naturalHeight || 96)
  ctx.drawImage(img, ((img.naturalWidth || 96) - side) / 2, ((img.naturalHeight || 96) - side) / 2, side, side, 0, 0, 96, 96)
  return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}

/** Windows and Mac notifications show the bot's picture: hand the hub a PNG of each one (only on the desktop app). */
export async function syncNotificationIcons(bots: Bot[]) {
  if (!isTauri() || hub.demo) return
  const jobs: [string, string, boolean][] = [['app', '/icon-256.png', false]]
  // Photo avatars are cropped by the hub itself; mascots exist only as SVG here.
  for (const bot of bots) if (!bot.avatar) jobs.push([bot.profile, avatarSvg(bot), true])
  for (const [profile, src, svg] of jobs) {
    const key = `${profile}|${src.length}|${src.slice(-40)}`
    if (sentIcons.has(key)) continue
    try {
      const png = await toPng(src, svg)
      if (!png) continue
      await fetch(hub.media(`/api/notify/icon?profile=${encodeURIComponent(profile)}`), { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } })
      sentIcons.add(key)
    } catch {
      /* a picture that cannot load keeps the app icon */
    }
  }
}
