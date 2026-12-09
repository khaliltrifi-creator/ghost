/**
 * Threads on the iPhone (KHA-79): the first page the app opens on, like the Threads page on the Mac and PC
 * (app/src/components/TasksPage.tsx). Each bot's latest request and each of its threads is a row, grouped
 * Needs you / Working / Waiting / Archived (the rules are shared: app/src/lib/tasks.ts). A tap opens the thread's chat
 * over the pages. The box at the bottom starts a new thread with the bot picked in its chip.
 */
import { useEffect, useMemo, useState } from 'react'
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import { LinearGradient } from 'expo-linear-gradient'
import { router } from 'expo-router'
import { homeBot } from '@shared/lib/home'
import { groupTasks, SECTION_LABEL, taskOf, taskStatusText, taskTitle, threadTaskOf, type BotTask, type TaskSection } from '@shared/lib/tasks'
import type { Bot } from '@shared/types'
import { loadChat, useGroove } from '../lib/store'
import { useApprovals } from '../lib/approvals'
import { threadKey, useThreads } from '../lib/threads'
import { haptic } from '../lib/haptics'
import { initials } from '../lib/initials'
import { shortWhen } from '../lib/when'
import { useDayTick } from '../lib/dayTick'
import { Avatar } from './Avatar'
import { GlassButton } from './GlassButton'
import { Glass } from './Glass'
import { Icon } from './Icon'
import { PressScale } from './Motion'
import { UsageMeter } from './UsageMeter'
import { DockBackdrop } from './TabBar'
import { size, themedStyles, useColors } from '../theme'

const BUSY = new Set(['sending', 'thinking', 'streaming', 'stopping'])

/** Every visible bot's tasks: the latest request in its chat, and each of its threads. Same rules as the Mac. */
export function useThreadTasks(): BotTask[] {
  const bots = useGroove((s) => s.bots)
  const chats = useGroove((s) => s.chats)
  const approvals = useApprovals((s) => s.list)
  const threads = useThreads((s) => s.byProfile)
  // Thread chats load in the background, so their state shows in the list (and on the dock's badge).
  useEffect(() => {
    for (const b of bots) for (const t of threads[b.profile] ?? []) {
      const key = threadKey(b.profile, t.id)
      if (!t.archived && !useGroove.getState().chats[key]) void loadChat(key)
    }
  }, [bots, threads])
  return useMemo(() => bots.filter((b) => !b.hidden).flatMap((b) => {
    const waiting = approvals.filter((a) => a.profile === b.profile).length
    const own = threads[b.profile] ?? []
    // A hub approval ("send this email?") belongs to the thread that is working, else to the bot's chat.
    const busy = [...own].reverse().find((t) => BUSY.has(chats[threadKey(b.profile, t.id)]?.status ?? 'idle'))
    const list = own.map((t) => threadTaskOf({ key: threadKey(b.profile, t.id), title: t.title, created: t.created },
      chats[threadKey(b.profile, t.id)], busy?.id === t.id ? waiting : 0))
    const main = taskOf(chats[b.profile], busy ? 0 : waiting)
    return main ? [main, ...list] : list
  }), [bots, chats, approvals, threads])
}

/** Archived threads, as the hub keeps them (every device). */
function useArchived(): ReadonlySet<string> {
  const threads = useThreads((s) => s.byProfile)
  return useMemo(() => {
    const all = new Set<string>()
    for (const [profile, rows] of Object.entries(threads)) for (const t of rows) if (t.archived) all.add(threadKey(profile, t.id))
    return all
  }, [threads])
}

function TaskRow({ task, bot, archived, onOpen }: { task: BotTask; bot: Bot; archived: boolean; onOpen: (key: string) => void }) {
  useDayTick()
  const s = useStyles()
  const colors = useColors()
  const thread = task.chatKey !== task.profile
  const waits = task.state === 'approval' || task.state === 'question'
  const status = taskStatusText(task)
  const actions = () => {
    if (!thread) return
    const id = task.chatKey.slice(task.profile.length + 1)
    const store = useThreads.getState()
    const fail = (e: Error) => Alert.alert('Not changed', e.message)
    const archive = () => void store.update(task.profile, id, { archived: !archived }).then(() => haptic('success')).catch(fail)
    const remove = () => Alert.alert('Delete this thread?', 'Its messages are removed on your PC too.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void store.remove(task.profile, id).catch(fail) },
    ])
    haptic('hold')
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: [archived ? 'Unarchive' : 'Archive', 'Delete', 'Cancel'], destructiveButtonIndex: 1, cancelButtonIndex: 2, title: taskTitle(task, 60) },
        (i) => { if (i === 0) archive(); else if (i === 1) remove() })
    } else archive()
  }
  return (
    <PressScale onPress={() => { haptic('selection'); onOpen(task.chatKey) }} onLongPress={thread ? actions : undefined} delayLongPress={380}
      style={s.row} accessibilityRole="button" accessibilityLabel={`${taskTitle(task)}, ${bot.name}, ${status}`}
      accessibilityActions={thread ? [{ name: 'longpress', label: archived ? 'Unarchive or delete' : 'Archive or delete' }] : undefined}
      onAccessibilityAction={actions}>
      <Avatar bot={bot} size={40} />
      <View style={s.rowBody}>
        <View style={s.rowTop}>
          <Text style={s.rowTitle} numberOfLines={1}>{taskTitle(task)}</Text>
          {task.ts ? <Text style={s.rowTime}>{shortWhen(task.ts)}</Text> : null}
        </View>
        <View style={s.rowBottom}>
          {!thread && <Icon name="bubble.left" size={11} color={colors.text4} />}
          <Text style={s.rowBot} numberOfLines={1}>{bot.name}</Text>
          <Text style={[s.rowStatus, waits && s.rowWaits, task.state === 'failed' && s.rowFailed]} numberOfLines={1}>· {status}</Text>
        </View>
      </View>
    </PressScale>
  )
}

/** The box at the bottom: a bot chip and the first message of a new thread. */
function StartBox({ lift, bots, onStarted }: { lift: number; bots: Bot[]; onStarted: (key: string) => void }) {
  const s = useStyles()
  const colors = useColors()
  const insets = useSafeAreaInsets()
  const main = homeBot(bots)
  const [picked, setPicked] = useState<string | null>(null)
  const bot = bots.find((b) => b.profile === picked) ?? main ?? bots[0]
  const [text, setText] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [height, setHeight] = useState(64)
  const start = async () => {
    const value = text.trim()
    if (!value || !bot || busy) return
    setBusy(true)
    haptic('light')
    try {
      const key = await useThreads.getState().create(bot.profile, value)
      setText('')
      useGroove.getState().openChat(key)
      useGroove.getState().send(key, value)
      onStarted(key)
    } catch (e) {
      Alert.alert('Thread not started', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!bot) return null
  return (
    <>
      <DockBackdrop height={lift + height - 8} />
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom - 8 + lift }} style={[s.dock, { bottom: lift }]}>
        <View style={[s.startWrap, { paddingBottom: Math.max(insets.bottom, 10) }]} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
          {choosing && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={s.pickRow}>
              {bots.map((b) => (
                <Pressable key={b.profile} onPress={() => { haptic('selection'); setPicked(b.profile); setChoosing(false) }} style={s.pick}
                  accessibilityRole="button" accessibilityLabel={`Start with ${b.name}`} accessibilityState={{ selected: b.profile === bot.profile }}>
                  <View style={[s.pickRing, b.profile === bot.profile && { borderColor: colors.text }]}><Avatar bot={b} size={40} /></View>
                  <Text style={s.pickName} numberOfLines={1}>{b.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          <Glass style={s.startBox} interactive>
            <Pressable onPress={() => { haptic('selection'); setChoosing(!choosing) }} style={s.chip} hitSlop={6}
              accessibilityRole="button" accessibilityLabel={`Start the thread with ${bot.name}. Change bot`}>
              <Avatar bot={bot} size={22} />
              <Text style={s.chipName} numberOfLines={1}>{bot.name}</Text>
              <Icon name={choosing ? 'chevron.down' : 'chevron.up'} size={10} color={colors.text3} />
            </Pressable>
            <TextInput style={s.startInput} value={text} onChangeText={setText} placeholder="Start a new thread" placeholderTextColor={colors.text4}
              multiline keyboardAppearance={colors.scheme} submitBehavior="newline" accessibilityLabel="What do you want to get done?" />
            <Pressable onPress={() => void start()} disabled={!text.trim() || busy} hitSlop={10} accessibilityRole="button" accessibilityLabel="Start thread"
              style={[s.send, { backgroundColor: text.trim() && !busy ? colors.text : colors.subtle }]}>
              <Icon name="arrow.up" size={16} color={text.trim() && !busy ? colors.bg : colors.text4} />
            </Pressable>
          </Glass>
        </View>
      </KeyboardStickyView>
    </>
  )
}

export function ThreadsPage({ lift, onOpen }: { lift: number; onOpen: (key: string) => void }) {
  const s = useStyles()
  const colors = useColors()
  const insets = useSafeAreaInsets()
  const bots = useGroove((st) => st.bots)
  const conn = useGroove((st) => st.conn)
  const userName = useGroove((st) => st.userName)
  const loaded = useThreads((st) => st.loaded)
  const tasks = useThreadTasks()
  const archived = useArchived()
  const groups = useMemo(() => groupTasks(tasks, archived), [tasks, archived])
  const [showArchived, setShowArchived] = useState(false)
  const visible = useMemo(() => bots.filter((b) => !b.hidden), [bots])
  const byProfile = useMemo(() => new Map(bots.map((b) => [b.profile, b])), [bots])
  const label = (section: TaskSection, n: number) => `${SECTION_LABEL[section]}${n ? ` ${n}` : ''}`
  return (
    <View style={s.screen}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 64, paddingBottom: lift + 110 }} showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
        {groups.map((g) => {
          const open = g.section !== 'archived' || showArchived
          return (
            <View key={g.section}>
              <Pressable onPress={g.section === 'archived' ? () => { haptic('selection'); setShowArchived(!showArchived) } : undefined}
                style={s.sectionHead} accessibilityRole={g.section === 'archived' ? 'button' : 'header'}
                accessibilityState={g.section === 'archived' ? { expanded: open } : undefined}>
                <Text style={s.sectionName}>{label(g.section, g.tasks.length)}</Text>
                {g.section === 'archived' && <Icon name={open ? 'chevron.down' : 'chevron.right'} size={12} color={colors.text4} />}
              </Pressable>
              {open && g.tasks.map((t) => {
                const bot = byProfile.get(t.profile)
                return bot ? <TaskRow key={t.key} task={t} bot={bot} archived={archived.has(t.key)} onOpen={onOpen} /> : null
              })}
            </View>
          )
        })}
        {!groups.length && (
          <Text style={s.empty}>{conn === 'connecting' || (!loaded && conn === 'open') ? 'Loading threads…' : 'No threads yet. Ask a bot something below to start one.'}</Text>
        )}
      </ScrollView>
      <LinearGradient colors={[colors.bg, colors.bg + '00']} style={[s.fadeTop, { height: insets.top + 64 }]} pointerEvents="none" />
      <View style={[s.topBar, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
        <GlassButton text={initials(userName || 'Me')} label="Settings" onPress={() => router.push('/settings')} />
        <Text style={s.title} accessibilityRole="header">Threads</Text>
        <UsageMeter />
      </View>
      <StartBox lift={lift} bots={visible} onStarted={onOpen} />
    </View>
  )
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: size.edge, paddingBottom: 8 },
  title: { color: colors.text, fontSize: 17, fontWeight: '600' },
  fadeTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6 },
  sectionName: { color: colors.text3, fontSize: 14, flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 9, minHeight: 62, backgroundColor: colors.bg },
  rowBody: { flex: 1, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  rowTitle: { color: colors.text, fontSize: 16, fontWeight: '500', flex: 1 },
  rowTime: { color: colors.text4, fontSize: 12 },
  rowBottom: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  rowBot: { color: colors.text3, fontSize: 14, flexShrink: 0, maxWidth: '50%' },
  rowStatus: { color: colors.text3, fontSize: 14, flex: 1 },
  rowWaits: { color: colors.warn },
  rowFailed: { color: '#f0605d' },
  empty: { color: colors.text3, textAlign: 'center', marginTop: 80, fontSize: 15, paddingHorizontal: 32 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  startWrap: { paddingHorizontal: size.edge, paddingTop: 8, gap: 8 },
  startBox: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, minHeight: size.dock, borderRadius: size.dock / 2, paddingLeft: 6, paddingRight: 6, paddingVertical: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 36, paddingLeft: 4, paddingRight: 8, borderRadius: 18, backgroundColor: colors.subtle, maxWidth: 130 },
  chipName: { color: colors.text, fontSize: 14, fontWeight: '500', flexShrink: 1 },
  startInput: { flex: 1, color: colors.text, fontSize: 16, minHeight: 36, maxHeight: 120, paddingTop: 8, paddingBottom: 8 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  pickRow: { gap: 14, paddingHorizontal: 4, paddingVertical: 4 },
  pick: { alignItems: 'center', gap: 4, width: 58 },
  pickRing: { borderRadius: 26, borderWidth: 2, borderColor: 'transparent', padding: 2 },
  pickName: { color: colors.text2, fontSize: 12 },
}))

