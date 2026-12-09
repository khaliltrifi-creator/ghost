/**
 * The bottom bar of the main screen: Threads on the left, Bots (the ghost) in the middle, Canvas on the right (KHA-79:
 * Threads replaced Home; the main bot's chat is reached through Bots).
 * Drawn like ChatGPT's bar (Owner's reference, 8 Dec 2026): three icons spread out on the black page, no capsule
 * around them, and a Liquid Glass pill behind the current one. The pill follows the pages while you swipe between
 * them, and you can also drag along the bar itself to move between pages.
 */
import { useRef } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, { interpolate, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import { scheduleOnRN } from 'react-native-worklets'
import { Glass } from './Glass'
import { Icon } from './Icon'
import { GhostLogo } from './GhostLogo'
import { haptic } from '../lib/haptics'
import { useColors, themedStyles } from '../theme'

export const TAB_W = 86
export const TAB_H = 44
const PAD = 4
/** The glass pill behind the current icon, narrower than its slot so the icons breathe (ChatGPT's proportions). */
const PILL_W = 66
const PILL_H = 40
export const BAR_H = TAB_H + PAD * 2

/** Room under the dock. The icons sit low, close to the home bar, as in ChatGPT's (Owner, 8 Dec 2026). */
export const dockPad = (bottomInset: number) => Math.max(bottomInset - 12, 10)
/** Height of the dock from the bottom of the screen. */
export const dockTop = (bottomInset: number) => dockPad(bottomInset) + BAR_H
/** Space between the dock and the message box or search field above it. */
export const DOCK_GAP = 10
/** The shared background's black glass: stays black, lets a colour under it glow through. */
const BACKDROP_TINT = { dark: 'rgba(0,0,0,0.62)' } as const

/**
 * One Liquid Glass background for the dock and the message box above it (Owner, 8 Dec 2026): it reaches from the
 * bottom of the screen up to the top of the box, so the two read as one surface. Each page draws its own, under its
 * box, so it slides with the page; the dock's icons stay on top.
 */
export function DockBackdrop({ height }: { height: number }) {
  const s = useStyles()
  const scheme = useColors().scheme
  // Light mode: the page's own white, the same colour as the chat behind it. White-tinted Liquid Glass didn't match
  // the page (Owner, 8 Dec 2026: "the dock background should match the color of the chat").
  if (scheme === 'light') return <View style={[s.backdrop, s.backdropLight, { height }]} pointerEvents="none" />
  // Dark mode: black glass, so a colour under it glows through dimly while the bar stays black.
  return (
    <View style={[s.backdrop, { height }]} pointerEvents="none">
      <Glass tint={BACKDROP_TINT.dark} style={s.backdropGlass} />
    </View>
  )
}

export type Tab = 0 | 1 | 2
const LABELS = ['Threads', 'Bots', 'Canvas'] as const

export function TabBar({ pos, page, onPick, onScrub, canvasBadge = 0, threadsBadge = 0 }: {
  /** The pager's position, 0 to 2, live while swiping. */
  pos: SharedValue<number>
  page: Tab
  onPick: (tab: Tab) => void
  /** Dragging along the bar moves the pages with the finger (value 0 to 2); `done` settles on a page. */
  onScrub: (value: number, done: boolean) => void
  /** Tasks added to the Canvas since you last opened it: a red bubble at the top right of its icon. */
  canvasBadge?: number
  /** Threads that wait for you (an approval or a question): a red bubble on the Threads icon. */
  threadsBadge?: number
}) {
  const colors = useColors()
  const s = useStyles()
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: interpolate(pos.value, [0, 2], [0, TAB_W * 2], 'clamp') }] }))
  const start = useSharedValue(0)
  // A drag along the bar must not also count as a tap on the button it started on.
  const dragged = useRef(0)
  const markDrag = () => { dragged.current = Date.now() }
  const scrub = usePanGesture({
    activeOffsetX: [-8, 8],
    onActivate: () => { 'worklet'; start.value = pos.value },
    onUpdate: (e) => {
      'worklet'
      scheduleOnRN(markDrag)
      scheduleOnRN(onScrub, Math.min(2, Math.max(0, start.value + e.translationX / TAB_W)), false)
    },
    onDeactivate: (e) => {
      'worklet'
      scheduleOnRN(markDrag)
      scheduleOnRN(onScrub, Math.min(2, Math.max(0, start.value + e.translationX / TAB_W)), true)
    },
  })
  const tint = (i: Tab) => (page === i ? colors.text : colors.text2)
  return (
    <GestureDetector gesture={scrub}>
      <View>
        <View style={s.bar}>
          <Animated.View style={[s.pillWrap, pill]} pointerEvents="none"><Glass style={s.pill} /></Animated.View>
          {([0, 1, 2] as Tab[]).map((i) => (
            <Pressable key={i} onPress={() => { if (Date.now() - dragged.current < 400) return; haptic('selection'); onPick(i) }} style={s.tab} hitSlop={4}
              accessibilityRole="tab" accessibilityLabel={i === 2 && canvasBadge ? `${LABELS[i]}, ${canvasBadge} new` : i === 0 && threadsBadge ? `${LABELS[i]}, ${threadsBadge} waiting for you` : LABELS[i]} accessibilityState={{ selected: page === i }}>
              {i === 0 && <Icon name={page === 0 ? 'bubble.left.and.bubble.right.fill' : 'bubble.left.and.bubble.right'} size={21} color={tint(0)} />}
              {i === 0 && threadsBadge > 0 && (
                <View style={s.badge} pointerEvents="none">
                  <Text style={s.badgeText}>{threadsBadge > 9 ? '9+' : threadsBadge}</Text>
                </View>
              )}
              {i === 1 && <View style={{ opacity: page === 1 ? 1 : 0.7 }}><GhostLogo size={26} /></View>}
              {i === 2 && <Icon name="point.3.connected.trianglepath.dotted" size={20} color={tint(2)} />}
              {i === 2 && canvasBadge > 0 && (
                <View style={s.badge} pointerEvents="none" accessibilityLabel={`${canvasBadge} new task${canvasBadge === 1 ? '' : 's'}`}>
                  <Text style={s.badgeText}>{canvasBadge > 9 ? '9+' : canvasBadge}</Text>
                </View>
              )}
            </Pressable>
          ))}
        </View>
      </View>
    </GestureDetector>
  )
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  bar: { flexDirection: 'row', padding: PAD, height: BAR_H },
  backdrop: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  backdropGlass: { flex: 1, borderTopLeftRadius: 30, borderTopRightRadius: 30, overflow: 'hidden' },
  backdropLight: { backgroundColor: colors.bg, borderTopLeftRadius: 30, borderTopRightRadius: 30 },
  tab: { width: TAB_W, height: TAB_H, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 2, right: 10, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: '#ff3b30', alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  pillWrap: { position: 'absolute', left: PAD + (TAB_W - PILL_W) / 2, top: PAD + (TAB_H - PILL_H) / 2, width: PILL_W, height: PILL_H },
  pill: { width: PILL_W, height: PILL_H, borderRadius: PILL_H / 2, backgroundColor: colors.selected, overflow: 'hidden' },
}))
