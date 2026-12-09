/**
 * One bot's chat: a native list that starts at the newest message and a composer pinned above the keyboard.
 * Used as its own page and, with `home`, as the main bot's Home page on the main screen:
 * no back button, the composer sits above the dock, and only this visit's messages show until you ask for the rest.
 */
import { placeSignIns, type SignInRow } from '@shared/lib/secure'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type ScrollViewProps } from 'react-native'
import { SecureAsks, SignIn, useSignIns } from '../../components/SecureAsk'
import { ChatApprovals } from '../../components/ApprovalTray'
import { useApprovals } from '../../lib/approvals'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { KeyboardChatScrollView, KeyboardController, KeyboardStickyView, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LinearGradient } from 'expo-linear-gradient'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import Animated, { FadeIn, FadeOut, ReduceMotion, ZoomIn, ZoomOut, useAnimatedStyle } from 'react-native-reanimated'
import { foldRelays, groupSteps, isSilent, messageKey } from '@shared/lib/chat'
import { visitRows } from '@shared/lib/home'
import { filesInText } from '@shared/lib/files'
import { splitCards } from '@shared/lib/cards'
import { initialHidden, AHEAD_SCREENS } from '@shared/lib/chatWindow'
import type { Item, ToolItem } from '@shared/types'
import { loadOlderHistory, useGroove } from '../../lib/store'
import { Avatar } from '../../components/Avatar'
import { ApprovalCard, Bubble, ChatKey, ClampAnchor, ErrorLine, isPagePath, LatestPages, MetaLine, StatusLine, ToolRow, type KeepInPlace } from '../../components/ChatItems'
import { Composer } from '../../components/Composer'
import { RevealTimes, Timed } from '../../components/Reveal'
import { Icon } from '../../components/Icon'
import { Glass } from '../../components/Glass'
import { GlassButton } from '../../components/GlassButton'
import { GlassMenu } from '../../components/GlassMenu'
import { DockBackdrop } from '../../components/TabBar'
import { haptic } from '../../lib/haptics'
import { useHubDown } from '../../lib/hubDown'
import { size, useColors, themedStyles } from '../../theme'
import { isThreadKey, profileOf, threadIdOf, useThreads } from '../../lib/threads'

type Row = Item | SignInRow | { kind: 'tools'; id: string; tools: ToolItem[] } | { kind: 'status'; id: string }

/** Same visibility rules as the PC transcript: silent replies hidden, replies shown whole, tool calls grouped. */
function rowsFor(items: Item[], deleted?: Record<string, true>, working = false): Row[] {
  const kept: Item[] = []
  for (const it of foldRelays(items, working)) {
    if (deleted && (it.kind === 'user' || it.kind === 'assistant' || it.kind === 'incoming') && !(it.kind === 'assistant' && it.streaming) &&
      deleted[messageKey(it.kind === 'user' ? 'user' : 'assistant', it.text)]) continue
    if ((it.kind === 'assistant' || it.kind === 'incoming') && isSilent(it.text)) continue
    if (it.kind === 'assistant' && (it.streaming || (!it.text.trim() && !it.image))) continue
    kept.push(it)
  }
  // Keep progress messages visible between tool groups (shared lib/chat groupSteps).
  return groupSteps(kept)
}

/** The main bot's chat on Home (Owner, 8 Dec 2026). */
export type HomeChat = {
  /** Home is the page on screen (the pager can hold it off screen). */
  active: boolean
  /** Room under the composer for the dock. */
  lift: number
  /** Drawn at the top instead of Back / the bot / the menu. */
  header: ReactNode
  /** Only messages from this time (seconds) on; null shows the whole chat. */
  since: number | null
  /** Shown in the middle while nothing has been said since `since`. */
  empty: ReactNode
  /** Pulling the chat down past its top shows the older messages (Owner, 9 Dec 2026: a swipe down instead of the
   *  Load old messages button). Only while `since` hides them. */
  onPullOlder?: () => void
}

/** A bot's chat opened from the Bots page: drawn over the pages, with the dock still below it (Owner, 8 Dec 2026). */
export type DockedChat = {
  /** Room under the composer for the dock. */
  lift: number
  /** Back closes the chat and shows the Bots page again. */
  onBack: () => void
}

// React 19 passes ref as a normal prop, so the list's ref reaches the scroll view underneath.
// The composer rides the keyboard `insets.bottom - 8` lower than the keyboard's own top (its home-bar padding is
// not needed then), so the messages lift by that much less: before, they lifted by the whole keyboard and left a
// wide empty gap between the last message and the box (Owner, 8 Dec 2026).
// On Home and over the pages the composer also gives back the dock's room (`lift`) when the keyboard is up, so the
// messages lift by that much less too; before, the last message and the typing dots floated a dock's height above
// the box (Owner, 8 Dec 2026).
function ChatScroll(props: ScrollViewProps & { ref?: Ref<any> }) {
  const insets = useSafeAreaInsets()
  const lift = useContext(LiftContext)
  if (Platform.OS === 'web') return <ScrollView {...props} />
  return <KeyboardChatScrollView {...props} keyboardLiftBehavior="whenAtEnd" offset={Math.max(0, insets.bottom - 8) + lift} />
}
const LiftContext = createContext(0)

/** The composer's last height, so a chat opens with the right space under the messages instead of correcting it
 *  (and scrolling) a moment later. */
let lastComposerHeight = 72
/** How far your finger pulls the chat down (towards older messages) before the keyboard goes away. */
const DISMISS_PULL = 6
/** How far Home is pulled down past its top before letting go shows the older messages. */
const PULL_OLDER = 64

/** `find`: opened from a Search result, so the chat starts on Find in Chat with that word, at the newest match. */
export function ChatView({ profile: chatKey, home, dock, find }: { profile: string; home?: HomeChat; dock?: DockedChat; find?: string }) {
  const colors = useColors()
  const s = useStyles()
  // `chatKey` is the bot's profile for its own chat, or "profile~threadId" for one of its threads (KHA-79).
  const profile = profileOf(chatKey)
  const thread = useThreads((st) => (isThreadKey(chatKey) ? st.byProfile[profile]?.find((t) => t.id === threadIdOf(chatKey)) : undefined))
  const bot = useGroove((s) => s.bots.find((b) => b.profile === profile))
  const chat = useGroove((s) => s.chats[chatKey])
  const hubDown = useHubDown()
  const insets = useSafeAreaInsets()
  const header = insets.top + 6 + size.button + 12
  const lift = home?.lift ?? dock?.lift ?? 0
  const since = home ? home.since : null
  const homeActive = home?.active ?? true
  const pullOlder = home?.onPullOlder
  // Something older than this visit to show: earlier messages on the phone, or a page still on the PC.
  const olderExists = !!pullOlder && ((chat?.older ?? 0) > 0 || (chat?.items ?? []).some((it) => it.ts !== undefined && since !== null && it.ts < since))
  // 0: not pulled, 1: pulled past the top, 2: far enough that letting go shows the older messages.
  const [pull, setPull] = useState<0 | 1 | 2>(0)
  const [composerH, setComposerHeight] = useState(lastComposerHeight)
  const setComposerH = useCallback((h: number) => { lastComposerHeight = h; setComposerHeight(h) }, [])
  // The list stays hidden until it has drawn its newest rows at the bottom, so opening a chat doesn't show the
  // list measuring itself (it went up, then down again: Owner, 8 Dec 2026). A fallback shows it regardless.
  const [drawn, setDrawn] = useState(false)
  const showList = useCallback(() => requestAnimationFrame(() => {
    list.current?.scrollToEnd({ animated: false })
    requestAnimationFrame(() => setDrawn(true))
  }), [])
  useEffect(() => { const t = setTimeout(() => setDrawn(true), 700); return () => clearTimeout(t) }, [])
  // Where the finger started, to close the keyboard as soon as you pull the chat down to read.
  const dragFrom = useRef<number | null>(null)
  const list = useRef<FlashListRef<Row>>(null)
  const asksOpen = useGroove((st) => st.asks.filter((a) => a.profile === profile && a.status === 'open').length)
  const approvalsHere = useApprovals((st) => st.list.filter((a) => a.profile === profile).length)
  // When the composer grows (a photo in the tray, a longer message), keep the last message in view above it, but
  // only when you are at the newest message: a swipe down that closes the keyboard also makes the composer taller
  // (it takes back the home bar's space), and that pulled a reader who was scrolling up back to the bottom (25 Nov).
  const lastComposerH = useRef(composerH)
  useEffect(() => {
    if (composerH > lastComposerH.current + 1 && atBottom.current && !touching.current) {
      // While the chat is still opening this happens at once, not as a visible scroll.
      const animated = mounted.current
      requestAnimationFrame(() => list.current?.scrollToEnd({ animated }))
    }
    lastComposerH.current = composerH
  }, [composerH])
  // Find in Chat: a glass field in place of the composer, with the match count and up/down.
  const [finding, setFinding] = useState(!!find)
  const [query, setQuery] = useState(find ?? '')
  // From Search the field stays closed (no keyboard over the found message); from the menu it opens ready to type.
  const [findTyping, setFindTyping] = useState(!find)
  const [hit, setHit] = useState(0)
  const mounted = useRef(false)
  const atBottom = useRef(true)
  // A finger on the list or the list still gliding after a flick: the list never scrolls by itself then.
  const touching = useRef(false)
  // Messages already on screen when the chat opens stay still; only ones that arrive later animate in.
  const seen = useRef(new Set<string>())
  const rowsRef = useRef<Row[]>([])
  const chatRef = useRef(chat)
  chatRef.current = chat
  const seeded = useRef(false)

  // On Home the chat counts as open (read, no alert for it) only while Home is the page on screen and no other
  // page is pushed over it; a chat page opened from the Bots list closes it again when it goes.
  useFocusEffect(useCallback(() => {
    if (!homeActive) return
    useGroove.getState().openChat(chatKey)
    return () => useGroove.getState().closeChat(chatKey)
  }, [chatKey, homeActive]))
  useEffect(() => {
    const t = setTimeout(() => {
      for (const r of rowsRef.current) seen.current.add(r.id)
      mounted.current = true
    }, 400)
    return () => clearTimeout(t)
  }, [profile])

  const signins = useSignIns(profile)
  const deleted = useGroove((st) => st.deleted[profile])
  const busy = chat?.status === 'sending' || chat?.status === 'thinking' || chat?.status === 'streaming'
  // The thinking dots are the last row (not a list footer) so the list scrolls them into view.
  const rows = useMemo(() => {
    const items = visitRows(chat?.items ?? [], since)
    const cards = since === null ? signins : signins.filter((card) => card.at >= since * 1000)
    const shown = placeSignIns(rowsFor(items, deleted, !!chat && chat.status !== 'idle' && chat.status !== 'opening'), cards, profile)
    return busy ? [...shown, { kind: 'status' as const, id: '~status' }] : shown
  }, [chat?.items, chat?.status, busy, deleted, signins, profile, since])
  // The newest message that holds each page path; earlier cards for the same page are dropped (C1).
  const latestPages = useMemo(() => {
    const map = new Map<string, string>()
    for (const it of rows) {
      if (it.kind !== 'assistant' || it.streaming || !it.text) continue
      for (const p of filesInText(splitCards(it.text).body)) if (isPagePath(p)) map.set(p.toLowerCase(), it.id)
    }
    return map
  }, [rows])

  // Replies that come in while you're scrolled up: a "1 new message" pill, as on the PC.
  // (atBottom and touching are declared near the top so the composer effect can read them.)
  // Show more / Show less: hold the message still (see ClampAnchor); the chat doesn't follow the bottom meanwhile.
  const holding = useRef(false)
  const settle = useCallback(() => {
    touching.current = false
    // Rows waiting while the list moved (see loadOlder) go in now that it is still.
    requestAnimationFrame(() => loadOlderRef.current(lastPos.current.y, lastPos.current.screen))
  }, [])
  // The chat follows new content only while you are at the newest message and not touching it (see onContentSize).
  // FlashList's own "autoscroll to bottom" is not used any more: it remembered "near the bottom" from the moment you
  // started to scroll up, and since the option was switched off while you scrolled (to stop it pulling you down) it
  // never updated that note again. The next change to the list (older messages going in above you, a reply arriving,
  // the reply quote making the box taller) then scrolled you to the bottom by itself (Owner, 8 Dec 2026, reported
  // again after 0.3.2 and 0.3.3).
  const lastContentH = useRef(0)
  const onContentSize = useCallback((_w: number, h: number) => {
    const grew = h > lastContentH.current + 1
    lastContentH.current = h
    if (!grew || !mounted.current || !atBottom.current || touching.current || holding.current) return
    requestAnimationFrame(() => {
      if (atBottom.current && !touching.current && !holding.current) list.current?.scrollToEnd({ animated: true })
    })
  }, [])
  const keepInPlace = useCallback<KeepInPlace>((view, open, toggle) => {
    view.measureInWindow((_x, y0, _w, h0) => {
      holding.current = true
      toggle()
      const settle = (tries: number) => requestAnimationFrame(() => view.measureInWindow((_x1, y1, _w1, h1) => {
        const delta = open ? y1 - y0 : (y1 + h1) - (y0 + h0)
        if (Math.abs(delta) > 1) {
          const offset = (list.current?.getAbsoluteLastScrollOffset() ?? 0) + delta
          list.current?.scrollToOffset({ offset: Math.max(0, offset), animated: false })
        }
        if (tries > 0) settle(tries - 1)
        else setTimeout(() => { holding.current = false }, 300)
      }))
      requestAnimationFrame(() => settle(3))
    })
  }, [])
  const [unseen, setUnseen] = useState(0)
  const [away, setAway] = useState(false)
  const bubbleCount = rows.filter((r) => r.kind === 'assistant' || r.kind === 'incoming').length
  const lastCount = useRef(-1)
  useEffect(() => {
    if (lastCount.current >= 0 && bubbleCount > lastCount.current && !atBottom.current) setUnseen((n) => n + bubbleCount - lastCount.current)
    lastCount.current = chat?.loaded ? bubbleCount : -1
  }, [bubbleCount, chat?.loaded])
  rowsRef.current = rows
  // Sending while scrolled up jumps to your message, and the reply then follows it (KHA-57): before, the chat stayed
  // where you were and only the down arrow showed.
  const lastUserId = useMemo(() => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.kind === 'user') return rows[i]!.id; return '' }, [rows])
  const prevUserId = useRef(lastUserId)
  const seededUser = useRef(false)
  useEffect(() => {
    const sent = lastUserId && prevUserId.current !== lastUserId && mounted.current && seededUser.current
    prevUserId.current = lastUserId
    seededUser.current = true
    if (!sent || atBottom.current) return
    atBottom.current = true
    setUnseen(0)
    requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }))
  }, [lastUserId])
  // A long chat opens with its newest few screens; older ones are added as you scroll up (shared lib/chatWindow).
  // FlashList keeps the message you are reading in place when rows go in above it.
  // The first drawn row is kept by its id, not its position: an older page from the PC or a refresh adds rows
  // at the top, and a position would then point at another row (undefined: not set yet, null: all drawn).
  const [fromId, setFromId] = useState<string | null | undefined>(undefined)
  useEffect(() => setFromId(undefined), [profile])
  const fromAt = fromId ? rows.findIndex((r) => r.id === fromId) : -1
  const start = Math.min(fromId === undefined || (fromId && fromAt < 0) ? initialHidden(rows.length) : fromId === null ? 0 : fromAt, rows.length)
  const hidden = fromId === undefined ? null : start
  const setHidden = useCallback((n: number) => setFromId(n <= 0 ? null : rowsRef.current[n]?.id ?? null), [])
  useEffect(() => {
    if (hidden === null && chat?.loaded && rows.length) setHidden(start)
  }, [hidden, chat?.loaded, rows.length, start, setHidden])
  // Rows from an older page go in above the reader: they are history, so they never play the arrival animation.
  const firstRowId = rows[0]?.id
  const prevFirst = useRef<string | undefined>(undefined)
  if (firstRowId !== prevFirst.current) {
    const was = prevFirst.current ? rows.findIndex((r) => r.id === prevFirst.current) : -1
    for (let i = 0; i < was; i++) seen.current.add(rows[i]!.id)
    prevFirst.current = firstRowId
  }
  const olderOnPC = chat?.older ?? 0
  const fetchingOlder = Boolean(chat?.loadingOlder)
  const shownRows = useMemo(() => (start ? rows.slice(start) : rows), [rows, start])
  // Only your own scrolling loads more: while the list opens it passes the top on its way to the newest
  // message, and FlashList's start callback then added every older row at once.
  const dragged = useRef(false)
  const adding = useRef(false)
  useEffect(() => { dragged.current = false }, [profile])
  useEffect(() => { adding.current = false }, [start, firstRowId, fetchingOlder])
  // Older rows go in only once the list is still: putting them in above you while a fast flick is still gliding
  // moved the list under your finger and dropped you somewhere else in the chat (Owner, 4 Dec). The last position
  // is kept so the add runs as soon as the glide ends.
  const lastPos = useRef({ y: 0, screen: 0 })
  // A fast scroll up used to land on the oldest drawn messages and then jump (Owner, 8 Dec 2026: "it should load
  // while remaining on the exact same screen and only the scrollbar change"). The list only draws what is on
  // screen anyway, so every message already on the phone goes into it as soon as the chat is still after opening:
  // there is no edge to hit, and the scroll bar shows the whole loaded chat. Only a page from the PC is added at
  // the top, and it waits until the list is still, all at once, while FlashList keeps the message you read in place.
  const loadOlder = useCallback((offsetY: number, screen: number) => {
    lastPos.current = { y: offsetY, screen }
    if (!dragged.current || adding.current || hidden === null || screen <= 0) return
    if (touching.current) return
    if (start > 0) {
      adding.current = true
      setHidden(0)
      return
    }
    if (offsetY > AHEAD_SCREENS * screen) return
    // Everything loaded is drawn: ask the PC for the page before it (a small loader shows at the top). The page
    // stays out of the list (kept by the current first row) until the list is still. Home's fresh view stops at
    // this visit's messages.
    if (!olderOnPC || fetchingOlder || since !== null) return
    adding.current = true
    setFromId(rowsRef.current[0]?.id ?? null)
    void loadOlderHistory(chatKey)
  }, [hidden, start, setHidden, olderOnPC, fetchingOlder, chatKey, since])
  const loadOlderRef = useRef(loadOlder)
  loadOlderRef.current = loadOlder
  // Rows still left out (the opening window, or a page that just came from the PC) go in once nothing moves.
  useEffect(() => {
    if (!drawn || hidden === null || start <= 0) return
    const t = setTimeout(() => {
      if (touching.current) return
      adding.current = true
      setHidden(0)
    }, 600)
    return () => clearTimeout(t)
  }, [drawn, hidden, start, setHidden])
  // Scrolling up jumped and flickered (Owner, 8 Dec 2026): rows above the screen were drawn and measured only as
  // they came into view, and each one's real height moved the rows under your finger while the list corrected it.
  // The list now draws (and measures) three screens ahead, so the rows added at the top when the list stops are
  // measured while it is still. It also gets the same objects every render, so a state change mid-scroll (the
  // "new message" pill, follow) doesn't make it lay itself out again.
  const screenH = useWindowDimensions().height
  const drawAhead = Math.round(screenH * 3)
  const listPad = useMemo(() => ({ paddingTop: header + 8, paddingBottom: composerH + lift + 12, paddingHorizontal: 14 }), [header, composerH, lift])
  const barInsets = useMemo(() => ({ top: header, bottom: composerH + lift }), [header, composerH, lift])
  const olderHeader = useMemo(() => <OlderLoader busy={fetchingOlder} />, [fetchingOlder])
  // History that arrives after the open delay (a slow hub) is still history: mark it before it renders.
  if (chat?.loaded && !seeded.current) {
    seeded.current = true
    for (const r of rows) seen.current.add(r.id)
  }
  const notice = hubDown ? 'Can’t reach your PC right now.' : chat?.banner?.text
  // Home's greeting and picture rise with the keyboard, staying in the middle of the space left above the box
  // (Owner, 8 Dec 2026). The keyboard's own animation drives it, so it moves as smoothly as the keyboard.
  const keyboard = useReanimatedKeyboardAnimation()
  const rideUp = Math.max(0, insets.bottom - 8) + lift
  const greetingRise = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.max(0, Math.abs(keyboard.height.value) - rideUp) / 2 }],
  }))
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!finding || q.length < 2) return [] as number[]
    const out: number[] = []
    rows.forEach((r, i) => { if ((r.kind === 'user' || r.kind === 'assistant' || r.kind === 'incoming') && r.text.toLowerCase().includes(q)) out.push(i) })
    return out
  }, [rows, query, finding])
  const focusId = matches.length ? rows[matches[matches.length - 1 - (hit % matches.length)]!]?.id : undefined
  const focusRef = useRef(focusId)
  focusRef.current = focusId
  useEffect(() => {
    if (!matches.length) return
    const index = matches[matches.length - 1 - (hit % matches.length)]!
    // A match older than what is on screen: add rows down to it first; this runs again once they are in.
    if (index < start) { setHidden(Math.max(0, index - 10)); return }
    list.current?.scrollToIndex({ index: index - start, animated: true, viewPosition: 0.4 })
  }, [matches, hit, start])
  // Find in Chat looks through the whole chat: bring in what is still on the PC.
  useEffect(() => { if (finding && olderOnPC) void loadOlderHistory(chatKey, true) }, [finding, olderOnPC, chatKey])
  const closeFind = () => { setFinding(false); setQuery(''); setHit(0) }

  const menu = [
    { id: 'profile', label: 'View Profile', icon: 'person.crop.circle' as const, onPress: () => router.push({ pathname: '/bot/[profile]', params: { profile } }) },
    { id: 'find', label: 'Find in Chat', icon: 'magnifyingglass' as const, onPress: () => { setHit(0); setFindTyping(true); setFinding(true) } },
    ...(thread ? [] : [{ id: 'new', label: 'Start a New Chat', icon: 'square.and.pencil' as const, disabled: busy || !chat?.items.length, onPress: () => {
      const go = () => useGroove.getState().newChat(profile).then(() => haptic('success')).catch((e: Error) => Alert.alert('Not now', e.message))
      if (Platform.OS !== 'ios') { void go(); return }
      Alert.alert('Start a new chat?', `${bot?.name ?? 'The bot'} keeps this conversation on your PC and starts fresh.`, [
        { text: 'Cancel', style: 'cancel' }, { text: 'Start New Chat', onPress: () => void go() },
      ])
    } }]),
  ]

  const renderItem = useCallback(({ item }: { item: Row }) => {
    if (!bot) return null
    // Every row is keyed by its message: FlashList reuses a row's component for another message as you scroll,
    // and without a key a long message's Show more height, a card's state or a page preview carried over to the next
    // one. The row then measured wrong, jumped, and drew on top of its neighbours (Owner, 22 Nov: stacked, flickering).
    switch (item.kind) {
      case 'user':
      case 'assistant':
      case 'incoming':
        {
          const fresh = mounted.current && !seen.current.has(item.id)
          seen.current.add(item.id)
          // Rows are keyed by their message: FlashList reuses a row's component for another message as you scroll,
          // and without a key a long message's Show more height, a card's state or a page preview carried over to the
          // next one; the row measured wrong, jumped and drew over its neighbours (Owner, 22 Nov: stacked, flickering).
          const bubble = <Timed key={item.id} ts={item.ts}><Bubble item={item} bot={bot} enter={fresh} /></Timed>
          return focusRef.current === item.id ? <View key={item.id} style={s.found}>{bubble}</View> : bubble
        }
      case 'meta':
        return <MetaLine key={item.id} item={item} />
      case 'signin':
        return <SignIn key={item.id} card={item.card} />
      case 'tools':
        return <ToolRow key={item.id} tools={item.tools} />
      case 'approval':
        return <ApprovalCard key={item.id} item={item} profile={chatKey} />
      case 'error':
        return <ErrorLine text={item.text} />
      case 'status':
        return <StatusLine text={chatRef.current?.activity ?? 'Thinking'} todos={chatRef.current?.todos} />
      case 'computer':
        return <MetaLine item={{ id: item.id, kind: 'meta', variant: 'notice', text: item.description }} />
      default:
        return null
    }
  }, [bot, s, chatKey])

  if (!bot) return <View style={s.screen} />

  return (
    <View style={s.screen}>
      {chat?.status === 'opening' && !chat.items.length ? (
        home ? <View style={[s.openingHome, { bottom: composerH + lift + 16 }]}><ActivityIndicator color={colors.text3} /></View>
          : <View style={s.center}><ActivityIndicator color={colors.text3} /></View>
      ) : (
        <ChatKey.Provider value={chatKey}>
        <LiftContext.Provider value={lift}>
        <RevealTimes>
        <LatestPages.Provider value={latestPages}>
        <ClampAnchor.Provider value={keepInPlace}>
        <Animated.View entering={home ? FadeIn.duration(180).reduceMotion(ReduceMotion.System) : undefined} style={[s.listWrap, !drawn && s.listHidden]}>
        <FlashList
          ref={list}
          data={shownRows}
          onLoad={showList}
          onScrollBeginDrag={(e) => { dragged.current = true; touching.current = true; dragFrom.current = e.nativeEvent.contentOffset.y }}
          onScrollEndDrag={(e) => {
            dragFrom.current = null
            if (pull) setPull(0)
            if (olderExists && e.nativeEvent.contentOffset.y < -PULL_OLDER) { haptic('success'); pullOlder?.() }
            // no glide after the finger lifts: the scroll is over now; otherwise wait for the glide to end
            const v = e.nativeEvent.velocity?.y ?? 0
            if (Math.abs(v) < 0.05) settle()
          }}
          onMomentumScrollEnd={settle}
          keyExtractor={(r) => r.id}
          renderItem={renderItem}
          getItemType={rowType}
          renderScrollComponent={ChatScroll}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
            // Pulling the chat down to read closes the keyboard right away, with the keyboard's own animation
            // (Owner, 8 Dec 2026: it sometimes stayed up, and the interactive drag glitched the chat).
            if (dragFrom.current !== null && contentOffset.y < dragFrom.current - DISMISS_PULL) {
              dragFrom.current = null
              if (Platform.OS !== 'web' && KeyboardController.isVisible()) void KeyboardController.dismiss()
            }
            if (olderExists) {
              const next = !touching.current || contentOffset.y >= -8 ? 0 : contentOffset.y < -PULL_OLDER ? 2 : 1
              if (next !== pull) { setPull(next); if (next === 2) haptic('selection') }
            }
            const gap = contentSize.height - contentOffset.y - layoutMeasurement.height
            atBottom.current = gap < 140
            if (atBottom.current && unseen) setUnseen(0)
            const far = gap > layoutMeasurement.height * 0.75
            if (far !== away) setAway(far)
            loadOlder(contentOffset.y, layoutMeasurement.height)
          }}
          scrollEventThrottle={48}
          onContentSizeChange={onContentSize}
          maintainVisibleContentPosition={FROM_BOTTOM}
          drawDistance={drawAhead}
          contentContainerStyle={listPad}
          // The scroll bar runs between the header and the message box, not the whole phone (Owner, 8 Dec 2026).
          scrollIndicatorInsets={barInsets}
          ItemSeparatorComponent={Gap}
          keyboardDismissMode={Platform.OS === 'web' ? 'interactive' : 'none'}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={home ? null : chat?.loaded ? (
            <View style={s.hello}>
              <Avatar bot={bot} size={72} />
              <Text style={s.helloName}>{bot.name}</Text>
              <Text style={s.helloRole}>{bot.description || bot.role}</Text>
            </View>
          ) : null}
          ListHeaderComponent={olderHeader}
          alwaysBounceVertical
          ListFooterComponent={<><SecureAsks profile={profile} /><ChatApprovals profile={profile} /></>}
          extraData={`${chat?.activity ?? ''}|${chat?.todos?.length ?? 0}|${focusId ?? ''}|${asksOpen}|${approvalsHere}`}
        />
        </Animated.View>
        </ClampAnchor.Provider>
        </LatestPages.Provider>
        </RevealTimes>
        </LiftContext.Provider>
        </ChatKey.Provider>
      )}
      {/* Home shows its greeting and picture while the chat is still coming from the PC, not a bare spinner (KHA-55). */}
      {home && !asksOpen && !rows.length && (
        <Animated.View style={[s.homeEmpty, { top: header, bottom: composerH + lift }, greetingRise]} pointerEvents="box-none">{home.empty}</Animated.View>
      )}
      {unseen > 0 && !finding && (
        <Animated.View entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)} exiting={FadeOut.duration(120)} style={[s.newPill, { bottom: composerH + lift + 10 }]}>
          <Pressable style={s.newPillGo} hitSlop={6} onPress={() => { haptic('selection'); setUnseen(0); list.current?.scrollToEnd({ animated: true }) }}>
            <Icon name="arrow.down" size={13} color="#fff" />
            <Text style={s.newPillText}>{unseen} new {unseen === 1 ? 'message' : 'messages'}</Text>
          </Pressable>
          <Pressable style={s.newPillX} hitSlop={8} onPress={() => setUnseen(0)} accessibilityLabel="Dismiss">
            <Icon name="xmark" size={12} color="#fff" />
          </Pressable>
        </Animated.View>
      )}
      {/* Scrolled up: a round down arrow in the middle, just above the message box, jumps to the newest message.
          No fade: iOS draws Liquid Glass only when nothing above it changes opacity, so a fade-in from 0 left the
          button invisible while you scrolled up (Owner, 7 Dec 2026). It grows in instead (scale only). */}
      {away && !unseen && !finding && (
        <Animated.View entering={ZoomIn.duration(160).reduceMotion(ReduceMotion.System)} exiting={ZoomOut.duration(120)} style={[s.toBottomWrap, { bottom: composerH + lift + 10 }]}>
          <Pressable onPress={() => { haptic('selection'); list.current?.scrollToEnd({ animated: true }) }} hitSlop={8} accessibilityRole="button" accessibilityLabel="Jump to the newest message">
            <Glass style={s.toBottom} interactive>
              <Icon name="arrow.down" size={17} color={colors.text} />
            </Glass>
          </Pressable>
        </Animated.View>
      )}
      {notice && (
        <View style={[s.notice, { bottom: composerH + lift + 6 }]}>
          <Icon name={hubDown || chat?.banner?.kind === 'offline' ? 'wifi.slash' : 'exclamationmark.triangle'} size={13} color={colors.warn} />
          <Text style={s.noticeText}>{notice}</Text>
        </View>
      )}
      {/* Over the pages, the dock and the message box share one black glass background up to the box (Owner,
          8 Dec 2026). The box's own padding under the field is inside composerH, so this ends at the field's top. */}
      {lift > 0 && <DockBackdrop height={lift + composerH - 8} />}
      {finding ? (
        <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom - 8 + lift }} style={[s.dock, lift ? { bottom: lift } : null]}>
          <Animated.View entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)} exiting={FadeOut.duration(120)}
            style={[s.findRow, { paddingBottom: Math.max(insets.bottom, 10) }]} onLayout={(e) => setComposerH(e.nativeEvent.layout.height)}>
            <Glass style={s.findField} interactive>
              <Icon name="magnifyingglass" size={16} color={colors.text2} />
              <TextInput style={s.findInput} value={query} onChangeText={(t) => { setQuery(t); setHit(0) }} autoFocus={findTyping} placeholder="Find in Chat"
                placeholderTextColor={colors.text3} keyboardAppearance={colors.scheme} returnKeyType="search" autoCorrect={false}
                onSubmitEditing={() => setHit((h) => h + 1)} submitBehavior="submit" />
              {query.trim().length > 1 && <Text style={s.findCount}>{matches.length ? `${(hit % matches.length) + 1} of ${matches.length}` : 'None'}</Text>}
            </Glass>
            <GlassButton icon="chevron.up" label="Earlier match" size={size.dock} onPress={() => setHit((h) => h + 1)} />
            <GlassButton icon="xmark" label="Done" size={size.dock} onPress={closeFind} />
          </Animated.View>
        </KeyboardStickyView>
      ) : <Composer bot={bot} chatKey={chatKey} onHeight={setComposerH} lift={lift} home={!!home} paused={!homeActive} />}

      {/* Floating glass header, as on Grok Bot: back, the bot (opens its profile), and a menu. */}
      {/* Messages fade out under the buttons instead of staying readable behind them (KHA-57): solid under the status
          bar, mostly covered by the buttons' bottom edge, clear a little below them. */}
      <LinearGradient colors={[colors.bg, colors.bg + 'f2', colors.bg + 'd9', colors.bg + '00']}
        locations={[0, insets.top / (header + 36), (header - 6) / (header + 36), 1]} style={[s.fade, { height: header + 36 }]} pointerEvents="none" />
      {olderExists && (pull > 0 || (home && !rows.length)) && (
        <View style={[s.pullHint, { top: header + 6 }]} pointerEvents="none">
          <Icon name={pull === 2 ? 'arrow.up' : 'arrow.down'} size={12} color={colors.text3} />
          <Text style={s.pullHintText}>{pull === 2 ? 'Release for earlier messages' : 'Pull down for earlier messages'}</Text>
        </View>
      )}
      {home ? <View style={[s.head, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">{home.header}</View> : (
      <View style={[s.head, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
        <GlassButton icon="chevron.left" label="Back" onPress={() => (dock ? dock.onBack() : router.back())} />
        <View style={s.headCenter} pointerEvents="box-none">
          <Pressable onPress={() => { haptic('selection'); router.push({ pathname: '/bot/[profile]', params: { profile } }) }} accessibilityRole="button" accessibilityLabel={`${bot.name}, view profile`}>
            <Glass interactive style={s.pill}>
              <Avatar bot={bot} size={30} />
              {thread ? (
                <View style={s.pillText}>
                  <Text style={s.pillThread} numberOfLines={1}>{thread.title}</Text>
                  <Text style={s.pillSub} numberOfLines={1}>{bot.name}</Text>
                </View>
              ) : <Text style={s.pillName} numberOfLines={1}>{bot.name}</Text>}
            </Glass>
          </Pressable>
        </View>
        <GlassMenu icon="ellipsis" label="Chat actions" items={menu} />
      </View>
      )}
    </View>
  )
}

const Gap = () => <View style={{ height: 10 }} />

/** Opens at the newest message and keeps the message you read in place when rows go in above it. One object for
 *  the life of the app, and no autoscrollToBottomThreshold: following the bottom is the chat's own (onContentSize). */
const FROM_BOTTOM = { startRenderingFromBottom: true }

/** A fixed-height slot at the top of the chat with a small spinner while older messages come from the PC.
 *  Always there, so nothing above the reader changes height when it shows or hides. */
function OlderLoader({ busy }: { busy: boolean }) {
  const colors = useColors()
  return (
    <View style={{ height: 28, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={busy ? 'Loading older messages' : undefined}>
      {busy ? <ActivityIndicator size="small" color={colors.text3} /> : null}
    </View>
  )
}

/** Row kinds for FlashList's size guesses. A card, a picture or a long reply is several times taller than a short
 *  line; sharing one type made the guess for rows above wrong, so a fast scroll up into rows not yet measured made
 *  the list jump and flicker as their real heights came in. */
function rowType(r: Row): string {
  if (r.kind !== 'assistant' && r.kind !== 'incoming' && r.kind !== 'user') return r.kind
  const text = r.text ?? ''
  const rich = /```|\.page\.(?:tsx|json)|\.(?:png|jpe?g|webp|gif|pdf|zip|docx?)\b/i.test(text) ||
    ('images' in r && !!r.images?.length) || ('attachments' in r && !!r.attachments?.length) || ('image' in r && !!r.image)
  return `${r.kind}${rich ? '-rich' : text.length > 700 ? '-long' : ''}`
}

const useStyles = themedStyles(colors => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  openingHome: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  listWrap: { flex: 1 },
  listHidden: { opacity: 0 },
  fade: { position: 'absolute', top: 0, left: 0, right: 0 },
  pullHint: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6 },
  pullHintText: { color: colors.text3, fontSize: 12, fontWeight: '500' },
  head: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: size.edge },
  headCenter: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, height: size.pill, borderRadius: size.pill / 2, paddingLeft: 7, paddingRight: 16, maxWidth: 220 },
  pillName: { color: colors.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  pillText: { flexShrink: 1 },
  pillThread: { color: colors.text, fontSize: 15, fontWeight: '600' },
  pillSub: { color: colors.text3, fontSize: 12 },
  found: { backgroundColor: 'rgba(245,165,36,0.14)', borderRadius: 24, margin: -4, padding: 4 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  findRow: { flexDirection: 'row', alignItems: 'center', gap: size.gap, paddingHorizontal: size.edge, paddingTop: 8 },
  findField: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: size.dock, borderRadius: size.dock / 2, paddingHorizontal: 16 },
  findInput: { flex: 1, color: colors.text, fontSize: 16, height: size.dock },
  findCount: { color: colors.text3, fontSize: 14 },
  hello: { alignItems: 'center', gap: 6, marginTop: 120 },
  homeEmpty: { position: 'absolute', left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  helloName: { color: colors.text, fontSize: 20, fontWeight: '600', marginTop: 6 },
  helloRole: { color: colors.text3, fontSize: 15, textAlign: 'center', paddingHorizontal: 40 },
  toBottomWrap: { position: 'absolute', alignSelf: 'center' },
  toBottom: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  newPill: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', height: 32, borderRadius: 16, backgroundColor: colors.actionBlue,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  newPillGo: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 4, height: '100%' },
  newPillText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  newPillX: { width: 30, height: '100%', alignItems: 'center', justifyContent: 'center' },
  notice: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 14, backgroundColor: colors.surface },
  noticeText: { color: colors.text2, fontSize: 13, flex: 1 },
}))

/** The chat as its own page (from the Bots list, a notification or a link). */
export default function Chat() {
  const { profile, find } = useLocalSearchParams<{ profile: string; find?: string }>()
  return <ChatView profile={profile} find={find} />
}
