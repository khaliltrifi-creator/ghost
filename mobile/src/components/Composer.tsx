/** The message box: grows with the text, sends with a light tap, turns into Stop while the bot works. */
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type TextInputInstance } from 'react-native'
import { Image } from 'expo-image'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import Animated, { Easing, LinearTransition, ReduceMotion, ZoomIn, ZoomOut } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import type { Attachment, Bot, ModelPolicy, ModelRef } from '@shared/types'
import { fileQuote, isLongText, mimeOf, pastedTextName, shortPaths } from '@shared/lib/files'
import * as Clipboard from 'expo-clipboard'
import { canPasteFiles, clipboardHasFile, nativePaste, onPastedFiles, pastedFiles } from '../../modules/ghost-paste'
import { File, Paths } from 'expo-file-system'
import { useGroove } from '../lib/store'
import { haptic } from '../lib/haptics'
import { accentFor, composerFill, font, size as sizes, useColors, themedStyles } from '../theme'
import { Glass } from './Glass'
import { HoldHint } from './HoldHint'
import { Icon } from './Icon'
import { GlassMenu } from './GlassMenu'
import { DocIcon } from './DocIcon'
import { Avatar } from './Avatar'
import { router } from 'expo-router'
import { shortModel } from '@shared/lib/models'
import { hub } from '../lib/hub'
import { requireOptionalNativeModule } from 'expo'
import type { Recorder as RecorderType } from './Recorder'
import { onCompose, takeCompose, type ComposeMode } from '../lib/composeRequest'
import { ModelMenu } from './ModelMenu'
import type { ModelChoice, ModelGroup } from './ModelMenu.types'
import { onRecentModels, recentModels, rememberModel } from '../lib/recentModels'

/**
 * Buttons appear, go and move calmly (Owner, 8 Dec 2026: the send button bounced, and so did the model button when
 * it came and went with the text): a short grow with no overshoot, and a glide when the mic makes room for Send.
 * Scale only, never a fade from 0: iOS doesn't draw Liquid Glass under a view that fades in.
 */
const GROW_IN = ZoomIn.duration(170).easing(Easing.out(Easing.cubic)).reduceMotion(ReduceMotion.System)
const GROW_OUT = ZoomOut.duration(130).easing(Easing.in(Easing.quad)).reduceMotion(ReduceMotion.System)
const GLIDE = LinearTransition.duration(200).easing(Easing.out(Easing.cubic)).reduceMotion(ReduceMotion.System)
/** Models per source in the model menu; the full Model page has them all. */
const MENU_MODELS = 40

/** Wait for the chat to slide in before the keyboard, mic or picker opens. */
const COMPOSE_DELAY_MS = 450

// Tap to record needs the audio module in the app build. An install from before it gets a mic that says so.
const Recorder: typeof RecorderType | null = Platform.OS !== 'web' && requireOptionalNativeModule('ExpoAudio')
  ? (require('./Recorder') as typeof import('./Recorder')).Recorder : null

type Pick = { uri: string; name: string; mime: string }
type Pending = { key: string; pick: Pick; done?: Attachment; failed?: string }
const LONG_PASTE_JUMP = 400 // more text than this arriving in one change is a paste, not typing

// The @-mention list (Owner, 29 Nov 2026: match the PC). A choice is a bot, a routine or a plugin.
type MentionChoice = { id: string; label: string; type: 'Bot' | 'Routine' | 'Plugin'; bot?: Bot; note?: string }
type MentionPicker = { routines?: { id: string; name: string }[]; plugins?: { name: string; connected?: boolean }[] }
const MENTION_ICON: Record<string, import('expo-symbols').SFSymbol> = { Routine: 'clock', Plugin: 'puzzlepiece.extension', Skill: 'sparkles' }
/** The active "@query" immediately before the cursor, or null. Returns the query and the "@" position. */
function activeMention(text: string, cursor: number): { query: string; at: number } | null {
  const before = text.slice(0, cursor)
  const m = /(?:^|\s)@([\p{L}\p{N}_.-]*)$/u.exec(before)
  return m ? { query: m[1]!, at: cursor - m[1]!.length - 1 } : null
}

async function pickPhotos(): Promise<Pick[]> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: 6, quality: 0.85 })
  if (res.canceled) return []
  return res.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `photo-${Date.now()}-${i}.jpg`, mime: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg') }))
}

async function takePhoto(): Promise<Pick[]> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  if (!perm.granted) {
    Alert.alert('Camera is off', 'Allow the camera for Ghost Bot in the iPhone Settings app.')
    return []
  }
  const res = await ImagePicker.launchCameraAsync({ quality: 0.85 })
  if (res.canceled) return []
  return res.assets.map((a) => ({ uri: a.uri, name: a.fileName ?? `photo-${Date.now()}.jpg`, mime: a.mimeType ?? 'image/jpeg' }))
}

/** A text saved as a Markdown file on the phone, ready to upload like a picked file. */
/** A photo sent while the phone's way to the PC is still waking up (just back from the background, or opened from
 *  the Share Sheet) failed at once, and Try Again then worked (9 Dec 2026): a failed connection tries again by
 *  itself a couple of times first. Only connection failures: the PC's own answers (too big, bad file) show at once. */
const UPLOAD_RETRIES = [1200, 3000]

async function uploadWithRetry(profile: string, pick: Pick): Promise<Attachment> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await hub.upload(profile, pick)
    } catch (e) {
      const wait = UPLOAD_RETRIES[attempt]
      const connection = (e as { rpc?: { code?: number } }).rpc?.code === 0 && !/too long/.test((e as Error).message)
      if (!connection || wait === undefined) throw e
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

async function textFile(text: string): Promise<Pick> {
  const name = pastedTextName(text)
  if (Platform.OS === 'web') return { uri: URL.createObjectURL(new Blob([text], { type: 'text/markdown' })), name, mime: 'text/markdown' }
  const file = new File(Paths.cache, name)
  if (file.exists) file.delete()
  file.create()
  await file.write(text)
  return { uri: file.uri, name, mime: 'text/markdown' }
}

/**
 * Paste from the clipboard (Owner, 24 Nov): a copied photo or screenshot, a copied file, or text. iOS's own Paste in
 * the text field only takes text, so this is in the + menu. A long text arrives as a Markdown file.
 */
async function pasteClipboard(): Promise<Pick[] | string> {
  // Copied files (a PDF from Files, a document from Mail, a photo) come through the app's own paste module, with their
  // names (Owner, Dec 2026: pasting files did nothing). Builds without it fall through to images, links and text.
  // (Checking the types first doesn't prompt, so text alone still asks to paste only once.)
  const copied = (await clipboardHasFile()) ? await pastedFiles() : []
  if (copied.length) return copied
  if (await Clipboard.hasImageAsync().catch(() => false)) {
    const image = await Clipboard.getImageAsync({ format: 'png' })
    if (image?.data) {
      const name = `pasted-${Date.now()}.png`
      if (Platform.OS === 'web') return [{ uri: image.data, name, mime: 'image/png' }]
      const file = new File(Paths.cache, name)
      file.create()
      await file.write(image.data.replace(/^data:[^,]*,/, ''), { encoding: 'base64' })
      return [{ uri: file.uri, name, mime: 'image/png' }]
    }
  }
  const url = await Clipboard.getUrlAsync().catch(() => null)
  if (url?.startsWith('file:')) {
    const name = decodeURIComponent(url.split('/').pop() || 'file')
    return [{ uri: url, name, mime: mimeOf(name) }]
  }
  const text = await Clipboard.getStringAsync().catch(() => '')
  if (!text.trim()) throw new Error(canPasteFiles ? 'The clipboard is empty.' : 'The clipboard is empty, or holds a file this app version can’t read yet (use Choose File until the app is rebuilt).')
  return isLongText(text) ? [await textFile(text)] : text
}

async function chooseFiles(): Promise<Pick[]> {
  const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
  if (res.canceled) return []
  return res.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? 'application/octet-stream' }))
}

/** `lift`: room under the composer for the dock on Home; the keyboard still meets the composer itself. */
export function Composer({ bot, chatKey, onHeight, lift = 0, home = false, paused = false }: { bot: Bot; chatKey?: string; onHeight: (h: number) => void; lift?: number; home?: boolean; paused?: boolean }) {
  // The chat this box sends to: the bot's own, or one of its threads ("profile~id", KHA-79). Uploads stay the bot's.
  const key = chatKey ?? bot.profile
  const colors = useColors()
  const s = useStyles()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Pending[]>([])
  const [recording, setRecording] = useState(false)
  // Held mic: what letting go will do, shown above the box.
  const [holdHint, setHoldHint] = useState<'send' | 'cancel' | null>(null)
  // Placed by the box's measured height: a percentage put it behind the box (9 Dec 2026).
  const [dockHeight, setDockHeight] = useState(0)
  const [box, setBox] = useState({ mid: 40, half: 26 })
  useEffect(() => { if (!recording) setHoldHint(null) }, [recording])
  useEffect(() => {
    useGroove.setState({ recording })
    return () => { if (recording) useGroove.setState({ recording: false }) }
  }, [recording])
  const uploading = files.some((f) => !f.done && !f.failed)
  // The @-mention list: a popup of bots, routines and plugins above the box (Owner, 29 Nov 2026).
  const allBots = useGroove((s) => s.bots)
  const [cursor, setCursor] = useState(0)
  const [mentionPicker, setMentionPicker] = useState<MentionPicker | null>(null)
  const mention = activeMention(text, cursor)
  useEffect(() => {
    if (!mention || mentionPicker) return
    hub.rest<MentionPicker>(`/api/picker?profile=${encodeURIComponent(bot.profile)}`).then(setMentionPicker).catch(() => {})
  }, [mention, mentionPicker, bot.profile])
  const mentionItems: MentionChoice[] = (() => {
    if (!mention) return []
    const q = mention.query.toLowerCase()
    const bots: MentionChoice[] = allBots.filter((b) => !b.hidden && b.profile !== bot.profile)
      .map((b) => ({ id: b.profile, label: b.name, type: 'Bot' as const, bot: b }))
    const routines: MentionChoice[] = (mentionPicker?.routines ?? []).map((r) => ({ id: `routine:${r.id}`, label: r.name, type: 'Routine' as const }))
    const plugins: MentionChoice[] = (mentionPicker?.plugins ?? []).map((p) => ({ id: `plugin:${p.name}`, label: p.name, type: 'Plugin' as const, note: p.connected ? 'connected' : undefined }))
    return [...bots, ...routines, ...plugins].filter((c) => !q || c.label.toLowerCase().includes(q)).slice(0, 40)
  })()
  const insertMention = (c: MentionChoice) => {
    if (!mention) return
    const next = `${text.slice(0, mention.at)}@${c.label} ${text.slice(cursor)}`
    setText(next)
    setCursor(mention.at + c.label.length + 2)
    setMentionPicker(null)
  }
  const attach = async (picker: () => Promise<Pick[]>) => {
    let picks: Pick[] = []
    try { picks = await picker() } catch (e) { Alert.alert('Could not open', (e as Error).message) }
    upload(picks)
  }
  const upload = (picks: Pick[]) => {
    for (const pick of picks) {
      const key = `${Date.now()}-${Math.random()}`
      setFiles((list) => [...list, { key, pick }])
      uploadWithRetry(bot.profile, pick)
        .then((done) => setFiles((list) => list.map((f) => (f.key === key ? { ...f, done } : f))))
        .catch((e: Error) => setFiles((list) => list.map((f) => (f.key === key ? { ...f, failed: e.message } : f))))
    }
  }
  const paste = async () => {
    try {
      const got = await pasteClipboard()
      if (typeof got === 'string') { setText((t) => (t ? `${t}${/\s$/.test(t) ? '' : ' '}${got}` : got)); input.current?.focus() }
      else { haptic('success'); upload(got); setFileWaiting(false) }
    } catch (e) { Alert.alert('Nothing to paste', (e as Error).message) }
  }
  // A very long paste into the field becomes a Markdown file in the tray instead of a wall of text (Owner, 24 Nov).
  // A file on the clipboard: offer it above the box while typing, like a suggestion (checked without the paste prompt).
  const [fileWaiting, setFileWaiting] = useState(false)
  // Builds with iOS's own Paste for files (hold the field, Paste) don't need the chip (Owner, 8 Dec 2026); older builds keep it.
  const checkClipboard = () => { if (canPasteFiles && !nativePaste) void clipboardHasFile().then(setFileWaiting) }
  // On focus the clipboard is read only after the keyboard is up, so the read doesn't compete with its animation.
  const checkClipboardSoon = () => { if (canPasteFiles && !nativePaste) setTimeout(checkClipboard, 450) }
  useEffect(() => onPastedFiles((picks) => {
    // Every chat's composer hears it; only the one being typed in takes the files.
    if (!picks.length || !input.current?.isFocused()) return
    haptic('success')
    upload(picks)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [])
  useEffect(() => {
    if (!canPasteFiles || nativePaste) return
    const sub = Clipboard.addClipboardListener(checkClipboard)
    return () => Clipboard.removeClipboardListener(sub)
  }, [])
  const changeText = (next: string) => {
    if (next.length - text.length >= LONG_PASTE_JUMP) {
      let a = 0
      while (a < text.length && text[a] === next[a]) a++
      let b = 0
      while (b < text.length - a && text[text.length - 1 - b] === next[next.length - 1 - b]) b++
      const pasted = next.slice(a, next.length - b)
      if (isLongText(pasted)) {
        setText(text)
        void textFile(pasted).then((pick) => upload([pick])).catch((e: Error) => { setText(next); Alert.alert('Kept as text', e.message) })
        return
      }
    }
    setText(next)
  }
  // Something sent here from the share sheet: it waits in the box, ready to send with a note. What you were typing
  // stays; the shared text goes after it (KHA-51). Files still on the phone upload here, with their thumbnail.
  const shared = useGroove((s) => s.shared[bot.profile])
  useEffect(() => {
    if (!shared) return
    useGroove.setState({ shared: { ...useGroove.getState().shared, [bot.profile]: undefined } })
    if (shared.text) setText((t) => (t.trim() ? `${t}${/\s$/.test(t) ? '' : '\n'}${shared.text}` : shared.text))
    setFiles((list) => [...list, ...shared.files.map((f) => ({ key: `shared-${f.id}`, pick: { uri: hub.media(f.url), name: f.name, mime: f.mime }, done: f }))])
    if (shared.picks?.length) upload(shared.picks)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared, bot.profile])
  const send = useGroove((s) => s.send)
  // Reply (from the message menu or a swipe): a quote above the field; the keyboard comes up to answer.
  const reply = useGroove((s) => s.replyTo[key])
  const input = useRef<TextInputInstance>(null)
  useEffect(() => { if (!home && reply) input.current?.focus() }, [home, reply])
  // A widget button or Control Center control opened this chat to type, talk, or send a picture.
  const [micSignal, setMicSignal] = useState(0)
  useEffect(() => {
    if (home) return // Widget and share-sheet shortcuts open the standalone chat.
    const run = (profile: string) => {
      if (profile !== bot.profile) return
      const mode = takeCompose(profile)
      // After the chat's slide-in, so the keyboard, mic or picker isn't cut off by the animation.
      if (mode) setTimeout(() => runCompose(mode), COMPOSE_DELAY_MS)
    }
    const runCompose = (mode: ComposeMode) => {
      if (mode === 'type') input.current?.focus()
      else if (mode === 'voice') setMicSignal(Date.now())
      else void attach(mode === 'camera' ? takePhoto : pickPhotos)
    }
    run(bot.profile)
    return onCompose(run)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.profile, home])
  // Opening a chat shows the history; the keyboard comes up only when you tap the box (khalil, 9 Dec 2026, KHA-58).
  const stop = useGroove((s) => s.stop)
  const status = useGroove((s) => s.chats[key]?.status ?? 'idle')
  const busy = status === 'sending' || status === 'thinking' || status === 'streaming'
  const ready = (text.trim().length > 0 || files.some((f) => f.done)) && !uploading
  const accent = accentFor(colors, bot)
  const showStop = busy && !ready
  const live = ready || showStop
  // Empty box: the mic sits where Send goes. Once you type (or attach), Send comes in and the mic moves left of it.
  const hasDraft = text.trim().length > 0 || files.length > 0
  const showSend = hasDraft || showStop

  // The model menu (Owner, 8 Dec 2026): recent models, then each signed-in source, then the full Model page.
  // A pick shows at once; the button spins until the PC has saved it.
  const providers = useGroove((s) => s.models)
  const setModels = useGroove((s) => s.setModels)
  const [switching, setSwitching] = useState(false)
  const [, redrawRecent] = useState(0)
  useEffect(() => onRecentModels(() => redrawRecent((n) => n + 1)), [])
  useEffect(() => { if (!useGroove.getState().models.length) void useGroove.getState().loadModels().catch(() => {}) }, [])
  const currentRef: ModelRef = { provider: bot.model?.provider, model: bot.model?.model }
  const isCurrent = (provider: string, model: string) => currentRef.provider === provider && currentRef.model === model
  const choice = (provider: string, model: string): ModelChoice => ({ provider, model, label: shortModel(model), current: isCurrent(provider, model) })
  const recentChoices: ModelChoice[] = [
    ...(currentRef.provider && currentRef.model ? [choice(currentRef.provider, currentRef.model)] : []),
    ...recentModels().filter((r) => !isCurrent(r.provider, r.model)).map((r) => choice(r.provider, r.model)),
  ].slice(0, 6)
  const groups: ModelGroup[] = providers.filter((p) => p.authenticated && p.models.length)
    .map((p) => ({ title: p.name, items: p.models.slice(0, MENU_MODELS).map((m) => choice(p.slug, m)) }))
  const pickModel = async (c: ModelChoice) => {
    const ref: ModelRef = { provider: c.provider, model: c.model }
    const policy: ModelPolicy = bot.models?.mode ? bot.models : { mode: 'single' }
    const next: ModelPolicy = policy.mode === 'single'
      ? { mode: 'single', fast: ref, deep: ref }
      : policy.mode === 'deep' ? { ...policy, deep: ref } : { ...policy, fast: ref }
    setSwitching(true)
    try {
      await setModels(bot.profile, next)
      rememberModel(ref)
      haptic('success')
    } catch (e) {
      Alert.alert('Model not changed', (e as Error).message)
    } finally {
      setSwitching(false)
    }
  }

  const submit = () => {
    if (showStop) {
      haptic('selection')
      void stop(key)
      return
    }
    if (!ready) return
    haptic('light')
    sendText(text)
  }
  // Sends what is in the box (or the words just spoken) with any finished attachments.
  const sendText = (words: string) => {
    const done = files.flatMap((f) => (f.done ? [f.done] : []))
    setText('')
    setFiles([])
    // Typed or dictated bit by bit and still very long: it goes as a Markdown file too.
    if (isLongText(words)) {
      void textFile(words).then((pick) => hub.upload(bot.profile, pick))
        .then((file) => send(key, '', [...done, file]))
        .catch(() => send(key, words, done))
      return
    }
    send(key, words, done)
  }

  // With files attached the box grows like Grok's: the files sit inside it at the top, the text gets its own line,
  // and +, mic and send move to a row underneath.
  const tall = files.length > 0
  const plus = !recording && (
    <View style={tall ? null : s.plus}>
      <GlassMenu plain icon="plus" label="Attach" size={sizes.inner} items={[
        { id: 'photo', label: 'Photo or Video', icon: 'photo.on.rectangle', onPress: () => void attach(pickPhotos) },
        { id: 'camera', label: 'Take Photo', icon: 'camera', onPress: () => void attach(takePhoto) },
        { id: 'file', label: 'Choose File', icon: 'folder', onPress: () => void attach(chooseFiles) },
        { id: 'paste', label: 'Paste', icon: 'doc.on.clipboard', onPress: () => void paste() },
      ]} />
    </View>
  )
  // The field stays mounted while recording (only tucked away), so the keyboard stays up if it was open: taking it
  // out closed the keyboard on every tap of the mic (Owner, 8 Dec 2026).
  const field = (
    <TextInput
      ref={input}
      style={[s.input, tall && s.inputTall, recording && s.inputAway]}
      value={text}
      onChangeText={changeText}
      onSelectionChange={(e) => setCursor(e.nativeEvent.selection.end)}
      onFocus={checkClipboardSoon}
      placeholder={`Ask ${bot.name}`}
      placeholderTextColor={colors.text4}
      multiline
      keyboardAppearance={colors.scheme}
      selectionColor={accent.accent}
      submitBehavior="newline"
      {...(Platform.OS === 'web' ? { numberOfLines: 1 } : {})}
    />
  )
  const micButton = (!uploading || recording) && (Recorder
    ? <Recorder accent={accent.accent} onActive={setRecording} startSignal={micSignal} paused={paused} onHint={setHoldHint}
        onText={(t) => { setRecording(false); setText((cur) => (cur ? `${cur} ${t}` : t)) }}
        onSend={(t) => { setRecording(false); sendText(text.trim() ? `${text.trim()} ${t}` : t) }} />
    : (
      <Pressable onPress={() => Alert.alert('Dictation', 'This needs the new app build. Rebuild Ghost Bot from your Mac once, then the mic works here.')}
        hitSlop={8} style={({ pressed }) => [s.send, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Dictate">
        <Icon name="mic" size={18} color={colors.composerIcon} />
      </Pressable>
    ))
  // The same wrapper whether idle or recording, so the recorder never unmounts when it starts (see below).
  const mic = micButton && (
    <Animated.View key="mic" layout={recording ? undefined : GLIDE} style={recording ? s.micRecording : null}>{micButton}</Animated.View>
  )
  // Quick model switch: a menu of models (Owner, 8 Dec 2026); its last item opens the bot's full Model page.
  const modelButton = !recording && (
    <Animated.View key="model" entering={GROW_IN} exiting={GROW_OUT} layout={GLIDE}>
      <ModelMenu tall={tall} name={shortModel(bot.model?.model)} switching={switching} recent={recentChoices} groups={groups}
        onPick={(c) => void pickModel(c)} onMore={() => router.push({ pathname: '/bot-model', params: { profile: bot.profile } })} />
    </Animated.View>
  )
  const sendButton = !recording && showSend && (
    <Animated.View key="send" entering={GROW_IN} exiting={GROW_OUT} layout={GLIDE}>
      <Pressable onPress={submit} disabled={!ready && !showStop} hitSlop={10} accessibilityLabel={showStop ? 'Stop' : 'Send'}
        style={({ pressed }) => [s.send, { backgroundColor: live ? composerFill(accent.accent) : colors.subtle }, pressed && s.pressed]}>
        <Icon name={showStop ? 'stop.fill' : 'arrow.up'} size={showStop ? 12 : 17} color={live ? colors.onMedia : colors.text4} />
      </Pressable>
    </Animated.View>
  )

  return (
    <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom - 8 + lift }} style={[s.dock, lift ? { bottom: lift } : null]}>
      {Recorder && <HoldHint hint={holdHint} center={dockHeight - box.mid} half={box.half} />}
      <View style={[s.wrap, { paddingBottom: Math.max(insets.bottom, 10) }]} onLayout={(e) => { onHeight(e.nativeEvent.layout.height); setDockHeight(e.nativeEvent.layout.height) }}>
        {mention && mentionItems.length > 0 && (
          <View style={s.mentionMenu}>
            <ScrollView keyboardShouldPersistTaps="always" showsVerticalScrollIndicator contentContainerStyle={{ paddingVertical: 4 }}>
              {mentionItems.map((c) => (
                <Pressable key={c.id} onPress={() => { haptic('selection'); insertMention(c) }}
                  style={({ pressed }) => [s.mentionRow, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`${c.label}, ${c.type}`}>
                  {c.bot ? <Avatar bot={c.bot} size={24} /> : <View style={s.mentionIco}><Icon name={MENTION_ICON[c.type] ?? ('doc' as import('expo-symbols').SFSymbol)} size={14} color={colors.text3} /></View>}
                  <Text style={s.mentionName} numberOfLines={1}>{c.label}</Text>
                  {c.note ? <Text style={s.mentionNote}>{c.note}</Text> : null}
                  <Text style={s.mentionType}>{c.type}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}
        {fileWaiting && !recording && (
          <Pressable onPress={() => void paste()} style={({ pressed }) => [s.pasteChip, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Paste the copied file">
            <Icon name="doc.on.clipboard" size={14} color={colors.text} />
            <Text style={s.pasteChipText}>Paste copied file</Text>
            <Pressable onPress={() => setFileWaiting(false)} hitSlop={10} accessibilityLabel="Hide">
              <Icon name="xmark" size={12} color={colors.text3} />
            </Pressable>
          </Pressable>
        )}
        <Glass style={[s.field, (reply || tall) && s.fieldReply]} interactive
          onLayout={(e: LayoutChangeEvent) => { const { y, height } = e.nativeEvent.layout; setBox((b) => (b.mid === y + height / 2 ? b : { mid: y + height / 2, half: height / 2 })) }}>
          {/* The message you're answering: one line in a rounded outline inside the box, with an X (Grok style). */}
          {reply && (
            <View style={s.replyPill}>
              {/* A file shows its own icon and name, like its card (Owner, 2026-11-21). */}
              {fileQuote(reply.snippet) ? <DocIcon name={fileQuote(reply.snippet)!} size={20} /> : null}
              <Text style={s.replyText} numberOfLines={1}>{fileQuote(reply.snippet) ?? shortPaths(reply.snippet)}</Text>
              <Pressable onPress={() => useGroove.getState().setReply(key, undefined)} hitSlop={10} style={s.replyX} accessibilityLabel={`Cancel reply to ${reply.name}`}>
                <Icon name="xmark" size={13} color={colors.text3} />
              </Pressable>
            </View>
          )}
          {tall && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tray} keyboardShouldPersistTaps="handled">
              {files.map((f) => (
                <View key={f.key} style={s.chip}>
                  {f.pick.mime.startsWith('image/') ? <Image source={{ uri: f.pick.uri }} style={s.thumb} contentFit="cover" /> : (
                    <View style={[s.thumb, s.doc]}><DocIcon name={f.pick.name} mime={f.pick.mime} size={30} /><Text style={s.docName} numberOfLines={2}>{f.pick.name}</Text></View>
                  )}
                  {!f.done && !f.failed && <View style={s.veil}><ActivityIndicator color="#fff" /></View>}
                  {f.failed && <Pressable style={s.veil} onPress={() => Alert.alert('Not uploaded', f.failed, [
                    { text: 'Remove', style: 'destructive', onPress: () => setFiles((list) => list.filter((x) => x.key !== f.key)) },
                    { text: 'Try Again', onPress: () => { setFiles((list) => list.filter((x) => x.key !== f.key)); upload([f.pick]) } },
                  ])}><Icon name="exclamationmark.triangle" size={18} color={colors.warn} /></Pressable>}
                  <Pressable style={s.remove} hitSlop={8} onPress={() => setFiles((list) => list.filter((x) => x.key !== f.key))} accessibilityLabel={`Remove ${f.pick.name}`}>
                    <Icon name="xmark" size={12} color="#151515" />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          )}
          {/* The recorder (mic) MUST stay in the same parent when recording starts, or it unmounts and resets to idle
              (Owner, 28 Nov 2026: tapping record closed instantly). So the row stays put; while recording it just drops
              the spacer and centres, and the recorder bar fills it with the attachments in the tray above. */}
          {tall ? (
            <>
              <View style={recording ? s.inputAway : s.textLine}>{field}</View>
              <View style={[s.row, recording && s.recRow]}>
                {plus}
                {!recording && <View style={{ flex: 1 }} />}
                {modelButton}
                {mic}
                {sendButton}
              </View>
            </>
          ) : (
            <View style={[s.row, recording && s.recRow]}>
              {plus}
              {field}
              {!text && modelButton}
              {mic}
              {sendButton}
            </View>
          )}
        </Glass>
      </View>
    </KeyboardStickyView>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  wrap: { paddingHorizontal: sizes.edge, paddingTop: 8 },
  pasteChip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6, paddingHorizontal: 14, height: 34, borderRadius: 17, backgroundColor: colors.group, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  pasteChipText: { color: colors.text, fontSize: 14, fontWeight: '500' },
  // @-mention popup above the box: a dark card, one row each (avatar/icon, name, grey type on the right).
  mentionMenu: { maxHeight: 260, marginBottom: 6, borderRadius: 20, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  mentionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 9 },
  mentionIco: { width: 24, height: 24, borderRadius: 7, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' },
  mentionName: { flex: 1, color: colors.text, fontSize: 16, fontFamily: font.semibold, fontWeight: '600' },
  mentionNote: { color: colors.success ?? colors.text3, fontSize: 12 },
  mentionType: { color: colors.text4, fontSize: 12 },
  field: { borderRadius: sizes.field / 2, paddingHorizontal: (sizes.field - sizes.inner) / 2, paddingVertical: (sizes.field - sizes.inner) / 2, minHeight: sizes.field },
  fieldReply: { borderRadius: 28, paddingTop: 12 },
  row: { flexDirection: 'row', alignItems: 'flex-end' },
  recRow: { alignItems: 'center' },
  plus: { marginRight: 8 },
  replyPill: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingLeft: 14, paddingRight: 10, marginBottom: 10,
    borderRadius: 18, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.glassLine },
  replyText: { flex: 1, color: colors.text3, fontSize: 15, fontFamily: font.text },
  replyX: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  // Files inside the box (Grok style): square tiles with a white X in the corner.
  tray: { gap: 10, paddingHorizontal: 2, paddingTop: 2, paddingBottom: 6 },
  chip: { width: 108, height: 108 },
  thumb: { width: 108, height: 108, borderRadius: 18, backgroundColor: colors.surface2 },
  doc: { alignItems: 'center', justifyContent: 'center', padding: 8, gap: 6 },
  docName: { color: colors.text3, fontSize: 11, textAlign: 'center' },
  veil: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  remove: { position: 'absolute', top: 6, right: 6, width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(255,255,255,0.92)', alignItems: 'center', justifyContent: 'center' },
  textLine: { paddingHorizontal: 6, paddingTop: 4, paddingBottom: 6 },
  micRecording: { flex: 1, flexDirection: 'row' },
  inputTall: { minHeight: 30 },
  inputAway: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, top: 0 },
  input: { flex: 1, color: colors.text, fontFamily: font.text, fontSize: 17, lineHeight: 22, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : null), maxHeight: 132, minHeight: sizes.inner, paddingTop: 7, paddingBottom: 7 },
  pressed: { transform: [{ scale: 0.94 }] },
  send: { width: sizes.inner, height: sizes.inner, borderRadius: sizes.inner / 2, alignItems: 'center', justifyContent: 'center', marginLeft: 8 },
}))
