/**
 * Paste copied files on the iPhone (see ios/GhostPasteModule.swift). Until the app is rebuilt with this module the
 * functions return nothing and the composer falls back to expo-clipboard (images, file links and text only).
 */
import { requireOptionalNativeModule } from 'expo'

export interface PastedFile { uri: string; name: string; mime: string }

const native = requireOptionalNativeModule<{
  kinds(): Promise<string[]>
  files(): Promise<PastedFile[]>
  showPasteMenu?: () => Promise<boolean>
  nativePaste?: boolean
  addListener?: (event: 'onPasteFiles', listener: (e: { files: PastedFile[] }) => void) => { remove(): void }
}>('GhostPaste')

/** True when this build can paste files. */
export const canPasteFiles = !!native

/** True when iOS's own Paste in the text field takes copied photos and files (builds from 8 Dec 2026 on). */
export const nativePaste = !!native?.nativePaste && !!native.addListener

/** Files pasted with iOS's own Paste in the text field. Returns the unsubscribe; a no-op on older builds. */
export function onPastedFiles(listener: (files: PastedFile[]) => void): () => void {
  if (!nativePaste) return () => {}
  const sub = native!.addListener!('onPasteFiles', (e) => listener(e.files ?? []))
  return () => sub.remove()
}

/** The clipboard's type identifiers, read without the "Allow Paste" prompt. */
export async function clipboardKinds(): Promise<string[]> {
  try {
    return (await native?.kinds()) ?? []
  } catch {
    return []
  }
}

const TEXTY = /^(public\.(plain-text|utf8-plain-text|utf16-plain-text|text|html|rtf|url|url-name)|com\.apple\.(flat-)?rtfd?|com\.apple\.webarchive|org\.chromium\.|com\.apple\.mobilenotes|dyn\.)/

/** Does the clipboard hold something other than text and links (a file, a photo, a PDF)? */
export const clipboardHasFile = async () => (await clipboardKinds()).some((k) => !TEXTY.test(k))

/** The copied files, saved in the app's cache. Empty when there are none or this build can't read them. */
export async function pastedFiles(): Promise<PastedFile[]> {
  if (!native) return []
  try {
    return await native.files()
  } catch {
    return []
  }
}

/** Shows iOS's own edit menu (Paste next to AutoFill) at the cursor of the focused message box, when the clipboard
 *  holds something (KHA-81). False on builds without it, or when there is nothing to paste. */
export async function showPasteMenu(): Promise<boolean> {
  try {
    return (await native?.showPasteMenu?.()) ?? false
  } catch {
    return false
  }
}
