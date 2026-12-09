/**
 * The main screen: Threads, Bots and Canvas side by side over the dock (see Main at the bottom). The app opens on
 * Threads (KHA-79, khalil 9 Dec 2026); the main bot's chat is reached through Bots like any other bot's.
 * Bots is your bots, laid out like Grok Bot's home: round glass buttons on top (you, new bot), the pinned bot
 * and groups that fold. A bot's chat and Search open over the pages, with the dock still below them.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native'
import Animated, { Easing, FadeIn, FadeOut, LinearTransition, ReduceMotion, cancelAnimation, interpolate, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import { scheduleOnRN } from 'react-native-worklets'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Stack, router } from 'expo-router'
import { LinearGradient } from 'expo-linear-gradient'
import { homeBot } from '@shared/lib/home'
import { ChatView } from './chat/[profile]'
import { ThreadsPage, useThreadTasks } from '../components/ThreadsPage'
import { needsYouCount } from '@shared/lib/tasks'
import { PageSwipe, usePageSwipe } from '../lib/pageSwipe'
import { Glass } from '../components/Glass'
import { rowPreview } from '@shared/lib/chat'
import type { Bot } from '@shared/types'
import { setMainOpener } from '../lib/mainScreen'
import { useGroove } from '../lib/store'
import { haptic } from '../lib/haptics'
import { Avatar } from '../components/Avatar'
import { BotMenu, hideBot, pinBot } from '../components/BotMenu'
import { GroupMenu } from '../components/GroupMenu'
import { GlassButton } from '../components/GlassButton'
import { initials } from '../lib/initials'
import { shortWhen } from '../lib/when'
import { useDayTick } from '../lib/dayTick'
import { Icon } from '../components/Icon'
import { PressScale } from '../components/Motion'
import { BAR_H, DOCK_GAP, DockBackdrop, TabBar, dockPad, dockTop } from '../components/TabBar'
import { UsageMeter } from '../components/UsageMeter'
import { SearchPage } from '../components/SearchPage'
import { CanvasPage } from '../components/CanvasPage'
import { startFlows, useUnseenTasks } from '../lib/flows'
import { useHubDown } from '../lib/hubDown'
import { size, useColors, themedStyles } from '../theme'

/** The pages settle like an iOS page swipe: quick start, soft landing, no bounce. */
const pageGlide = { duration: 320, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }


const byOrder = (list: Bot[]) => [...list].sort((a, b) => (a.order || Infinity) - (b.order || Infinity))

/** Where a held row starts on screen, so its menu can lift out of it. */
function heldAt(e: GestureResponderEvent, done: (y: number) => void) {
  const fallback = e.nativeEvent.pageY - 40
  const target = e.currentTarget as unknown as { measureInWindow?: (cb: (x: number, y: number) => void) => void } | null
  if (target?.measureInWindow) target.measureInWindow((_x, y) => done(Number.isFinite(y) ? y : fallback))
  else done(fallback)
}

/** Set by the main screen: opens a chat over the pages, with the dock below it. */
let openOver: ((profile: string) => void) | null = null
function open(profile: string) {
  haptic('selection')
  useGroove.getState().openChat(profile)
  if (openOver) openOver(profile)
  else router.push({ pathname: '/chat/[profile]', params: { profile } })
}

/**
 * Swipe a chat to the right to mark it read (or unread again), as on Grok Bot: a blue circle with a check
 * grows into a pill behind the row, and letting go past the line flips it. A vertical move keeps scrolling.
 * Swipe it to the left to uncover two round buttons, Pin (grey) and Hide (red); the row stays open until you
 * tap one, tap the row, or open another row.
 */
const MARK_AT = 84
const ACTION = 50
const OPEN_AT = -(ACTION * 2 + 10 + 20)
/**
 * Only one row stays swiped open: opening another closes the last one. Rows are kept by a stable handle, not by
 * their close function: that function is new on every render, so the old check sometimes took the row itself for
 * "another row" and closed it again right after it opened (most often after a swipe right had re-drawn it).
 */
let openRow: { current: { close: () => void } } | null = null
function SwipeToMark({ unread, pinned, onMark, onPin, onHide, onDrag, children }: {
  unread: boolean; pinned: boolean; onMark: () => void; onPin: () => void; onHide: () => void; onDrag: () => void; children: React.ReactNode
}) {
  useDayTick()
  const s = useStyles()
  const x = useSharedValue(0)
  const start = useSharedValue(0)
  const armed = useSharedValue(false)
  const dragging = useSharedValue(false)
  const [opened, setOpened] = useState(false)
  const tick = () => haptic('light')
  const velocity = useSharedValue(0)
  // Settles without overshoot: no spring wobble when a row opens, closes or flips read/unread.
  const calm = { duration: 220, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }
  const me = useRef({ close: () => {} })
  const close = () => { x.value = withTiming(0, calm); setOpened(false) }
  me.current.close = close
  const didOpen = () => {
    if (openRow && openRow !== me) openRow.current.close()
    openRow = me
    setOpened(true)
  }
  const didClose = () => { if (openRow === me) openRow = null; setOpened(false) }
  const pager = usePageSwipe()
  const pan = usePanGesture({
    activeOffsetX: [-18, 18],
    failOffsetY: [-10, 10],
    // The row's own swipe wins over moving to the next page.
    block: pager ?? undefined,
    onActivate: () => {
      'worklet'
      start.value = x.value
    },
    onUpdate: (e) => {
      'worklet'
      const t = start.value + e.translationX
      velocity.value = e.velocityX
      if (!dragging.value) {
        dragging.value = true
        scheduleOnRN(onDrag)
      }
      if (t < 0) {
        // to the left: the buttons come out, with a little give past them
        x.value = t > OPEN_AT ? t : OPEN_AT + (t - OPEN_AT) * 0.15
        armed.value = false
        return
      }
      x.value = t < MARK_AT * 2 ? t : MARK_AT * 2 + (t - MARK_AT * 2) * 0.15
      const over = t >= MARK_AT && start.value === 0
      if (over !== armed.value) {
        armed.value = over
        if (over) scheduleOnRN(tick)
      }
    },
    onFinalize: () => {
      'worklet'
      if (armed.value) scheduleOnRN(onMark)
      if (dragging.value) scheduleOnRN(onDrag)
      // Stays open past a third of the way, or after a quick flick left; a flick right closes it.
      const open = x.value < 0 && (x.value < OPEN_AT / 3 || velocity.value < -350) && velocity.value < 350
      armed.value = false
      dragging.value = false
      velocity.value = 0
      x.value = withTiming(open ? OPEN_AT : 0, calm)
      scheduleOnRN(open ? didOpen : didClose)
    },
  })
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }))
  // The pill sits in the gap the row leaves: a circle first, then it stretches with the finger.
  const pill = useAnimatedStyle(() => ({
    width: Math.max(0, x.value - 24),
    opacity: interpolate(x.value, [10, 40], [0, 1], 'clamp'),
    transform: [{ scale: interpolate(x.value, [10, MARK_AT], [0.6, 1], 'clamp') }],
  }))
  // Swiping left uncovers the buttons the same way swiping right uncovers the pill (Owner, 8 Dec 2026): they sit in
  // the gap the row leaves, that gap widens with the finger, and each button grows from 0.6 as its own room opens.
  const actions = useAnimatedStyle(() => ({
    width: Math.max(0, -x.value - 20),
    opacity: interpolate(x.value, [-10, -40], [0, 1], 'clamp'),
  }))
  const hideGrow = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(-x.value, [10, 20 + ACTION], [0.6, 1], 'clamp') }] }))
  const pinGrow = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(-x.value, [30 + ACTION, -OPEN_AT], [0.6, 1], 'clamp') }] }))
  const act = (fn: () => void) => { haptic('selection'); close(); didClose(); fn() }
  return (
    <GestureDetector gesture={pan}>
      <View>
        <Animated.View style={[s.markPill, pill]} pointerEvents="none">
          <Icon name={unread ? 'checkmark.circle.fill' : 'envelope.badge.fill'} size={22} color="#fff" />
        </Animated.View>
        <Animated.View style={[s.actions, actions]} pointerEvents={opened ? 'box-none' : 'none'}>
          <Animated.View style={pinGrow}>
            <PressScale onPress={() => act(onPin)} scaleTo={0.9} style={[s.action, s.actionPin]} accessibilityRole="button" accessibilityLabel={pinned ? 'Unpin' : 'Pin'}>
              <Icon name={pinned ? 'pin.slash' : 'pin'} size={20} color="#fff" />
            </PressScale>
          </Animated.View>
          <Animated.View style={hideGrow}>
            <PressScale onPress={() => act(onHide)} scaleTo={0.9} style={[s.action, s.actionHide]} accessibilityRole="button" accessibilityLabel="Hide">
              <Icon name="eye.slash" size={20} color="#fff" />
            </PressScale>
          </Animated.View>
        </Animated.View>
        <Animated.View style={slide}>
          {children}
          {/* While the buttons show, a tap on the row only closes it. */}
          {opened && <Pressable style={StyleSheet.absoluteFill} onPress={() => { close(); didClose() }} accessibilityLabel="Close actions" />}
        </Animated.View>
      </View>
    </GestureDetector>
  )
}

// A row draws again only when its own bot, chat or unread mark changes, not whenever the list around it does.
const Row = memo(function Row({ bot }: { bot: Bot }) {
  useDayTick()
  const s = useStyles()
  const unread = useGroove((s) => s.unread[bot.profile])
  const chat = useGroove((s) => s.chats[bot.profile])
  const busy = chat?.status === 'thinking' || chat?.status === 'streaming' || chat?.status === 'sending'
  const latest = useMemo(() => rowPreview(chat, bot), [chat, bot])
  const lastActive = latest.ts ?? bot.lastActive
  // A swipe must never also open the chat (the web preview fires a press on mouse-up).
  const swiped = useRef(0)
  const [held, setHeld] = useState<number | null>(null)
  // Reads the state now, not when the row was drawn: the swipe keeps its first callback, so a second swipe
  // right used to mark it unread again instead of read.
  const mark = () => {
    haptic('success')
    const st = useGroove.getState()
    if (st.unread[bot.profile]) st.markRead(bot.profile)
    else st.markUnread(bot.profile)
  }
  return (
    <SwipeToMark unread={!!unread} pinned={!!bot.featured} onMark={mark} onPin={() => pinBot(bot)} onHide={() => hideBot(bot)}
      onDrag={() => { swiped.current = Date.now() }}>
    <PressScale onPress={() => Date.now() - swiped.current > 400 && open(bot.profile)} style={s.row}
      onLongPress={(e) => { if (Date.now() - swiped.current > 400) { haptic('hold'); heldAt(e, setHeld) } }} delayLongPress={380} accessibilityRole="button" accessibilityLabel={bot.name}
      accessibilityActions={[{ name: 'mark', label: unread ? 'Mark as read' : 'Mark as unread' }]} onAccessibilityAction={mark}>
      <Avatar bot={bot} size={52} />
      <View style={s.rowBody}>
        <View style={s.rowTop}>
          <Text style={s.rowName} numberOfLines={1}>{bot.name}</Text>
          {lastActive ? <Text style={[s.rowTime, unread && s.rowTimeUnread]}>{shortWhen(lastActive)}</Text> : null}
        </View>
        <View style={s.rowBottom}>
          <Text style={[s.rowPreview, unread && s.rowPreviewUnread]} numberOfLines={1}>{busy ? 'Working…' : latest.text ?? bot.role}</Text>
          {unread && <View style={s.dot} />}
        </View>
      </View>
    </PressScale>
    {held !== null && <BotMenu bot={bot} at={held} onClose={() => setHeld(null)} />}
    </SwipeToMark>
  )
})

function Section({ name, bots, real, order }: { name: string; bots: Bot[]; real: boolean; order: string[] }) {
  const colors = useColors()
  const s = useStyles()
  const [shown, setShown] = useState(true)
  const [held, setHeld] = useState<number | null>(null)
  return (
    <Animated.View layout={LinearTransition.duration(210).reduceMotion(ReduceMotion.System)}>
      {/* Hold a group's name to move it up or down, rename it or delete it (Unassigned is not a real group). */}
      <Pressable onPress={() => { haptic('selection'); setShown(!shown) }} style={s.sectionHead} hitSlop={6} accessibilityRole="button" accessibilityState={{ expanded: shown }}
        onLongPress={real ? (e) => { haptic('hold'); heldAt(e, setHeld) } : undefined} delayLongPress={380}
        accessibilityActions={real ? [{ name: 'longpress', label: 'Group actions' }] : undefined}
        onAccessibilityAction={() => setHeld(200)}>
        <Text style={s.sectionName}>{name}</Text>
        {bots.length > 0 && <Text style={s.sectionCount}>{bots.length}</Text>}
        <Icon name={shown ? 'chevron.down' : 'chevron.right'} size={12} color={colors.text4} />
      </Pressable>
      {shown && bots.map((b) => (
        <Animated.View key={b.profile} entering={FadeIn.duration(180).reduceMotion(ReduceMotion.System)} exiting={FadeOut.duration(120).reduceMotion(ReduceMotion.System)}>
          <Row bot={b} />
        </Animated.View>
      ))}
      {held !== null && <GroupMenu name={name} count={bots.length} shown={order} at={held} onClose={() => setHeld(null)} />}
    </Animated.View>
  )
}


/** Home: the bot list, unchanged, with the round Settings and New bot buttons floating over it. */
function BotsPage({ search }: { search: () => void }) {
  const colors = useColors()
  const s = useStyles()
  const insets = useSafeAreaInsets()
  const bots = useGroove((s) => s.bots)
  const sections = useGroove((s) => s.sections)
  const conn = useGroove((s) => s.conn)
  const hubDown = useHubDown()
  const userName = useGroove((s) => s.userName)
  const [tallest, setTallest] = useState(0)
  useEffect(() => setTallest(0), [bots.length, sections])

  const [heldFeatured, setHeldFeatured] = useState<{ profile: string; at: number } | null>(null)
  // Pull the list down past PULL_SEARCH and let go to open Search (Owner, 8 Dec 2026). A magnifier fades in as
  // you pull, with a tick when letting go would open it.
  const pull = useSharedValue(0)
  const armed = useRef(false)
  const onPull = (y: number) => {
    pull.value = Math.max(0, -y)
    const over = -y > PULL_SEARCH
    if (over !== armed.current) { armed.current = over; if (over) haptic('selection') }
  }
  const pullHint = useAnimatedStyle(() => ({
    opacity: interpolate(pull.value, [16, PULL_SEARCH], [0, 1], 'clamp'),
    transform: [{ scale: interpolate(pull.value, [16, PULL_SEARCH], [0.6, 1], 'clamp') }],
  }))
  const { pinned, groups } = useMemo(() => {
    const visible = bots.filter((b) => !b.hidden)
    // Several bots can be pinned; they sit side by side at the top, in their saved order.
    const pinned = byOrder(visible.filter((b) => b.featured))
    const rest = visible.filter((b) => !b.featured)
    const known = new Set(sections)
    const groups = sections.map((name) => ({ name, bots: byOrder(rest.filter((b) => b.section === name)) })).filter((g) => g.bots.length)
    const loose = rest.filter((b) => !b.section || !known.has(b.section))
    if (loose.length) groups.push({ name: sections.length ? 'Unassigned' : 'Bots', bots: byOrder(loose) })
    return { pinned, groups }
  }, [bots, sections])

  return (
    <View style={s.screen}>
      <View style={StyleSheet.absoluteFill}>
        {/* Collapsing a group never shrinks the list: it keeps the tallest height it reached, so the rows
            above stay where they are instead of the page dropping down (most visible with the bottom group). */}
        <ScrollView contentContainerStyle={{ paddingTop: insets.top + 70, paddingBottom: Math.max(insets.bottom, 12) + BAR_H + 40, minHeight: tallest || undefined }}
          onContentSizeChange={(_w, h) => { if (h > tallest) setTallest(h) }} showsVerticalScrollIndicator={false}
          alwaysBounceVertical scrollEventThrottle={16} onScroll={(e) => onPull(e.nativeEvent.contentOffset.y)}
          onScrollEndDrag={(e) => {
            if (-e.nativeEvent.contentOffset.y > PULL_SEARCH) search()
            armed.current = false
          }}>
          {conn === 'demo' && (
            <PressScale onPress={() => router.push('/settings')} style={s.banner}>
              <Icon name="desktopcomputer" size={15} color={colors.text2} />
              <Text style={s.bannerText}>Demo data. Tap to pair with the Ghost Hub on your PC.</Text>
            </PressScale>
          )}
          {(hubDown || conn === 'unauthorized') && (
            <View style={s.banner}>
              <Icon name="wifi.slash" size={15} color={colors.warn} />
              <Text style={s.bannerText}>{conn === 'unauthorized' ? 'This phone is no longer paired. Pair again in Settings.' : 'Can’t reach your PC. Check that it’s on and Tailscale is connected.'}</Text>
            </View>
          )}
          {pinned.length > 0 && (
            <View style={s.pinned}>
              {pinned.map((b) => {
                const big = pinned.length === 1 ? 100 : pinned.length <= 3 ? 76 : 60
                return (
                  <PressScale key={b.profile} onPress={() => open(b.profile)} delayLongPress={380} style={s.featured} scaleTo={0.95}
                    onLongPress={(e) => { haptic('hold'); heldAt(e, (at) => setHeldFeatured({ profile: b.profile, at })) }}
                    accessibilityRole="button" accessibilityLabel={b.name}>
                    <View>
                      <Avatar bot={b} size={big} />
                      <View style={[s.star, big < 100 && s.starSmall]}><Icon name="star.fill" size={big < 100 ? 10 : 12} color="#fff" /></View>
                    </View>
                    <Text style={[s.featuredName, { maxWidth: big + 24 }]} numberOfLines={1}>{b.name}</Text>
                  </PressScale>
                )
              })}
            </View>
          )}
          {heldFeatured && (() => {
            const b = pinned.find((p) => p.profile === heldFeatured.profile)
            return b ? <BotMenu bot={b} at={heldFeatured.at} onClose={() => setHeldFeatured(null)} /> : null
          })()}
          {groups.map((g) => <Section key={g.name} name={g.name} bots={g.bots} real={sections.includes(g.name)} order={groups.map((x) => x.name).filter((x) => sections.includes(x))} />)}
          {!bots.length && conn !== 'connecting' && <Text style={s.empty}>No bots yet. Tap + to make one.</Text>}
        </ScrollView>
        {/* The round buttons float over the list, as on Grok Bot; rows fade out under them. */}
        <LinearGradient colors={[colors.bg, colors.bg + '00']} style={[s.fadeTop, { height: insets.top + 64 }]} pointerEvents="none" />
        <Animated.View style={[s.pullHint, { top: insets.top + 62 }, pullHint]} pointerEvents="none">
          <Icon name="magnifyingglass" size={18} color={colors.text2} />
        </Animated.View>
        <View style={[s.topBar, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
          <GlassButton text={initials(userName || 'Me')} label="Settings" onPress={() => router.push('/settings')} />
          <UsageMeter />
          <GlassButton icon="plus" label="New bot" onPress={() => router.push('/new-bot')} />
        </View>
      </View>
    </View>
  )
}

/** How far the Bots list is pulled down before letting go opens Search. */
const PULL_SEARCH = 76
// Threads, Bots and Canvas, in the dock's order. Search opens by pulling the Bots list down; the swipe to the right
// that pulled it out of the first page is gone (KHA-79).
type Page = 0 | 1 | 2
const LAST: Page = 2

/** Room under a page's message box for the dock: the box sits DOCK_GAP above the dock (it keeps its own home-bar
 *  padding, which the dock already covers). */
export function useDockLift() {
  const insets = useSafeAreaInsets()
  return dockTop(insets.bottom) + DOCK_GAP - Math.max(insets.bottom, 10)
}

/** What is open over the pages: a bot's chat (from Bots or Search) or Search itself. */
type Layer = { kind: 'chat'; profile: string; find?: string } | { kind: 'search' }

export default function Main() {
  const colors = useColors()
  const s = useStyles()
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const [page, setPage] = useState<Page>(0)
  // Bots and Canvas are drawn the first time you visit them, then kept, so Home opens as fast as before.
  const [seen, setSeen] = useState<Record<Page, boolean>>({ 0: true, 1: false, 2: false })
  // The Canvas follows the bots' work from the start, so its tab can show new tasks before you open it.
  useEffect(() => startFlows(), [])
  const newTasks = useUnseenTasks()
  const needsYou = needsYouCount(useThreadTasks())
  const recording = useGroove((st) => st.recording)
  const pos = useSharedValue(0)
  const start = useSharedValue(0)
  const land = (tab: Page) => {
    if (page !== tab) Keyboard.dismiss()
    setPage(tab)
    setSeen((v) => (v[tab] ? v : { ...v, [tab]: true }))
  }

  // A chat or Search slides in from the right over the pages and the dock stays below it. Swiping it to the right
  // (or Back, or any dock button) slides it away again (Owner, 8 Dec 2026).
  const [layer, setLayer] = useState<Layer | null>(null)
  const [focusSearch, setFocusSearch] = useState(0)
  const layerX = useSharedValue(width)
  // 1: the layer came in from the right (a chat, Search from its button); -1: from the left (Search pulled out of
  // Home with a swipe to the right). It leaves the way it came.
  const [side, setSide] = useState<1 | -1>(1)
  const sideV = useSharedValue(1)
  const dropLayer = () => setLayer(null)
  const dismiss = () => Keyboard.dismiss()
  const focusField = () => setFocusSearch((n) => n + 1)
  const showLayer = (next: Layer, from: 1 | -1 = 1) => {
    const search = next.kind === 'search'
    if (!layer) {
      setSide(from)
      sideV.value = from
      cancelAnimation(layerX)
      layerX.value = from * width
      // The search field takes the cursor once Search is in place, so the keyboard doesn't rise during the slide.
      layerX.value = withTiming(0, pageGlide, (done) => { if (done && search) scheduleOnRN(focusField) })
    } else if (search) focusField()
    setLayer(next)
  }
  const closeLayer = () => {
    Keyboard.dismiss()
    layerX.value = withTiming(sideV.value * width, pageGlide, (done) => { if (done) scheduleOnRN(dropLayer) })
  }
  // The Bots list (and every other open() on this screen) opens its chat over the pages.
  useEffect(() => {
    openOver = (profile) => showLayer({ kind: 'chat', profile })
    return () => { openOver = null }
  })
  // Links (Share Sheet, Siri, widgets, notifications): every chat, the main bot's too, opens over the pages.
  useEffect(() => setMainOpener((profile) => showLayer({ kind: 'chat', profile })))
  const layerPan = usePanGesture({
    enabled: !recording,
    // Only a drag back the way it came closes it; anything else is the chat's own.
    activeOffsetX: side > 0 ? [-10000, 14] : [-14, 10000],
    failOffsetY: [-12, 12],
    onActivate: () => { 'worklet'; cancelAnimation(layerX) },
    onUpdate: (e) => { 'worklet'; layerX.value = sideV.value > 0 ? Math.max(0, e.translationX) : Math.min(0, e.translationX) },
    onDeactivate: (e) => {
      'worklet'
      const away = sideV.value * layerX.value
      if (away > width / 3 || sideV.value * e.velocityX > 600) {
        scheduleOnRN(dismiss)
        layerX.value = withTiming(sideV.value * width, pageGlide, (done) => { if (done) scheduleOnRN(dropLayer) })
      } else layerX.value = withTiming(0, pageGlide)
    },
  })
  const layerStyle = useAnimatedStyle(() => ({ transform: [{ translateX: layerX.value }] }))

  const go = (tab: Page) => {
    if (layer) closeLayer()
    else if (page !== tab) Keyboard.dismiss()
    // Draw the page before it slides in.
    setSeen((v) => (v[tab] ? v : { ...v, [tab]: true }))
    pos.value = withTiming(tab, pageGlide)
    setPage(tab)
  }
  const pager = usePanGesture({
    enabled: !recording,
    activeOffsetX: [-14, 14],
    failOffsetY: [-12, 12],
    onActivate: () => { 'worklet'; start.value = pos.value; cancelAnimation(pos) },
    onUpdate: (e) => {
      'worklet'
      const v = start.value - e.translationX / width
      // A little give past the first and last page.
      pos.value = v < 0 ? v * 0.25 : v > LAST ? LAST + (v - LAST) * 0.25 : v
    },
    onDeactivate: (e) => {
      'worklet'
      const fling = -e.velocityX / width
      let target = Math.round(pos.value + fling * 0.18)
      target = Math.max(0, Math.min(LAST, Math.max(Math.floor(start.value) - 1, Math.min(Math.ceil(start.value) + 1, target))))
      pos.value = withTiming(target, pageGlide)
      scheduleOnRN(land, target as Page)
    },
  })
  const scrub = (value: number, done: boolean) => {
    if (!done) { cancelAnimation(pos); pos.value = value; return }
    go(Math.round(value) as Page)
  }
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: -pos.value * width }] }))
  const lift = useDockLift()
  // Pages without a message box draw the dock's background themselves, so it slides with them.
  const pageView = (i: Page, child: React.ReactNode, backdrop = true) => (
    <View style={{ width }} pointerEvents={page === i ? 'auto' : 'none'} accessibilityElementsHidden={page !== i || !!layer}
      importantForAccessibility={page === i && !layer ? 'auto' : 'no-hide-descendants'}>
      {child}
      {backdrop && <DockBackdrop height={dockTop(insets.bottom)} />}
    </View>
  )
  return (
    <View style={s.screen}>
      <Stack.Screen options={{ headerShown: false }} />
      <PageSwipe.Provider value={pager}>
        <GestureDetector gesture={pager}>
          <Animated.View style={[s.pages, { width: width * 3 }, row]}>
            {pageView(0, <ThreadsPage lift={lift} onOpen={(key) => { useGroove.getState().openChat(key); showLayer({ kind: 'chat', profile: key }) }} />, false)}
            {pageView(1, seen[1] && <BotsPage search={() => showLayer({ kind: 'search' })} />)}
            {pageView(2, seen[2] && <CanvasPage active={page === 2 && !layer} />)}
          </Animated.View>
        </GestureDetector>
      </PageSwipe.Provider>
      {layer && (
        <PageSwipe.Provider value={layerPan}>
          <GestureDetector gesture={layerPan}>
            <Animated.View style={[StyleSheet.absoluteFill, s.layer, layerStyle]}>
              {layer.kind === 'chat'
                ? <ChatView key={layer.profile} profile={layer.profile} find={layer.find} dock={{ lift, onBack: closeLayer }} />
                : <SearchPage active focusKey={focusSearch} onOpen={(profile, find) => { haptic('selection'); useGroove.getState().openChat(profile); showLayer({ kind: 'chat', profile, find }) }} onClose={closeLayer} />}
            </Animated.View>
          </GestureDetector>
        </PageSwipe.Provider>
      )}
      {/* The dock's icons float over each page's own black glass background (DockBackdrop). */}
      <View style={[s.barWrap, { paddingBottom: dockPad(insets.bottom) }]} pointerEvents="box-none">
        <TabBar pos={pos} page={page} onPick={(tab) => go(tab)} onScrub={scrub} canvasBadge={page === 2 ? 0 : newTasks} threadsBadge={needsYou} />
      </View>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  homeWelcome: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, gap: 8 },
  avatarCircle: { width: 76, height: 76, borderRadius: 38, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  greeting: { color: colors.text, fontSize: 23, textAlign: 'center', fontWeight: '600' },
  greetingBy: { color: colors.text2, fontSize: 17, textAlign: 'center' },
  homeHeadCenter: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  homeBotPill: { flexDirection: 'row', alignItems: 'center', gap: 8, height: size.pill, borderRadius: size.pill / 2, paddingLeft: 7, paddingRight: 16 },
  homeBotName: { color: colors.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  homeHeadRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  homeAction: { padding: 12 },
  homeLabel: { color: colors.text, fontSize: 14, fontWeight: '500' },
  screen: { flex: 1, backgroundColor: colors.bg },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: size.edge, paddingBottom: 8 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 16, backgroundColor: colors.surface },
  bannerText: { color: colors.text2, fontSize: 14, flex: 1 },
  pinned: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 22, paddingHorizontal: 16 },
  featured: { alignItems: 'center', paddingTop: 8, paddingBottom: 18, gap: 10, alignSelf: 'center' },
  starSmall: { width: 24, height: 24, borderRadius: 12, borderWidth: 2.5 },
  star: { position: 'absolute', right: -2, bottom: 2, width: 28, height: 28, borderRadius: 14, backgroundColor: '#F5A524', borderWidth: 3, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  featuredName: { color: colors.text, fontSize: 14, fontWeight: '500' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 8 },
  sectionName: { color: colors.text3, fontSize: 14, flex: 1 },
  sectionCount: { color: colors.text4, fontSize: 14, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 11, minHeight: 78, backgroundColor: colors.bg },
  actions: { position: 'absolute', right: 12, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, overflow: 'hidden' },
  action: { width: ACTION, height: ACTION, borderRadius: ACTION / 2, alignItems: 'center', justifyContent: 'center' },
  actionPin: { backgroundColor: '#48484a' },
  actionHide: { backgroundColor: '#f0605d' },
  markPill: { position: 'absolute', left: 12, top: 12, bottom: 12, minWidth: 0, borderRadius: 40, backgroundColor: colors.actionBlue, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  rowBody: { flex: 1, gap: 4 },
  rowTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  rowName: { color: colors.text, fontSize: 16, fontWeight: '500', flex: 1 },
  rowTime: { color: colors.text4, fontSize: 12 },
  rowTimeUnread: { color: colors.text },
  rowBottom: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowPreview: { color: colors.text3, fontSize: 14, flex: 1 },
  rowPreviewUnread: { color: colors.text },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#3B8CF5' },
  empty: { color: colors.text3, textAlign: 'center', marginTop: 60, fontSize: 15, paddingHorizontal: 32 },
  pages: { flex: 1, flexDirection: 'row' },
  layer: { backgroundColor: colors.bg },
  barWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  fadeTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  pullHint: { position: 'absolute', alignSelf: 'center', left: 0, right: 0, alignItems: 'center' },
  fadeBottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
}))
