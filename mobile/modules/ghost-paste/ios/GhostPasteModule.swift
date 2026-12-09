import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Reads files from the iPhone clipboard: a PDF or document copied in Files, a photo copied in Photos, a file copied
/// in Mail. React Native's text field and expo-clipboard only see text, images and links, so a copied file could not be
/// pasted into a chat (Owner, Dec 2026). Each file is copied into the app's cache and handed to JS as a file:// URI.
public class GhostPasteModule: Module {
  /// The live module, so iOS's own Paste in a chat's text field can hand copied files to the composer.
  static weak var current: GhostPasteModule?
  /// True while the composer listens for pasted files; only then does the text field's Paste take files.
  static var listening = false

  public func definition() -> ModuleDefinition {
    Name("GhostPaste")

    /// This build lets iOS's own Paste (hold the text field, Paste) put copied photos and files into the chat
    /// (Owner, 8 Dec 2026: only the app's "Paste copied file" chip worked). The app hides that chip when true.
    Constant("nativePaste") { true }

    Events("onPasteFiles")

    OnCreate {
      GhostPasteModule.current = self
      GhostPasteHook.install()
    }
    OnStartObserving { GhostPasteModule.listening = true }
    OnStopObserving { GhostPasteModule.listening = false }

    /// What the clipboard holds, as type identifiers. Reading the types does not show iOS's "Allow Paste" prompt.
    AsyncFunction("kinds") { () -> [String] in
      UIPasteboard.general.types
    }.runOnQueue(.main)

    /// KHA-81 (Owner, 9 Dec 2026): one tap on the message box shows iOS's own menu with Paste (next to AutoFill)
    /// when the clipboard holds something, without a second tap or a hold. Reads only the clipboard's types, so no
    /// "Allow Paste" prompt; the paste itself goes through the text view (`ghost_paste`), files included.
    AsyncFunction("showPasteMenu") { () -> Bool in
      GhostPasteMenu.show()
    }.runOnQueue(.main)

    /// The copied files (not plain text or web links). Reading them may show iOS's "Allow Paste" prompt once.
    AsyncFunction("files") { () async throws -> [[String: String]] in
      var out: [[String: String]] = []
      for (index, provider) in UIPasteboard.general.itemProviders.enumerated() {
        if let file = try? await GhostPasteModule.save(provider, index: index) {
          out.append(file)
        }
      }
      return out
    }
  }

  private static func isTextOnly(_ provider: NSItemProvider) -> Bool {
    !provider.registeredTypeIdentifiers.contains { GhostPasteHook.isFileType($0) }
  }

  static func save(_ provider: NSItemProvider, index: Int) async throws -> [String: String]? {
    let ids = provider.registeredTypeIdentifiers
    // Text and links stay text, unless they came from a file (a copied .txt or .md has a file name).
    if isTextOnly(provider) && provider.suggestedName == nil { return nil }
    let types = ids.compactMap { UTType($0) }
    let pick: UTType?
    if types.contains(where: { $0.conforms(to: .image) }) {
      // Photos offer HEIC first; most models read JPEG or PNG, so prefer those when the photo has them.
      pick = types.first { $0 == .jpeg } ?? types.first { $0 == .png } ?? types.first { $0.conforms(to: .image) }
    } else if ids.contains(UTType.fileURL.identifier) && !ids.contains(where: { $0 != UTType.fileURL.identifier && GhostPasteHook.isFileType($0) }) {
      // Only a link to a file (some apps copy a file that way): copy the file it points to.
      return try await saveLinkedFile(provider, index: index)
    } else {
      // The file's own type: a PDF, an MP3, a spreadsheet, and also CSV or Markdown, which are text to iOS (KHA-81).
      pick = types.first { GhostPasteHook.isFileType($0.identifier) && $0 != .fileURL } ?? types.first
    }
    guard let type = pick else { return nil }

    let url: URL = try await withCheckedThrowingContinuation { done in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { tmp, error in
        guard let tmp = tmp else {
          done.resume(throwing: error ?? NSError(domain: "GhostPaste", code: 1))
          return
        }
        // The temporary file is removed when this returns, so copy it first.
        let ext = type.preferredFilenameExtension ?? tmp.pathExtension
        var base = (provider.suggestedName ?? tmp.deletingPathExtension().lastPathComponent)
          .replacingOccurrences(of: "/", with: "-")
        if base.isEmpty { base = "pasted-\(index + 1)" }
        let name = base.lowercased().hasSuffix(".\(ext.lowercased())") || ext.isEmpty ? base : "\(base).\(ext)"
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("ghost-paste", isDirectory: true)
        let dest = folder.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(index)", isDirectory: true)
          .appendingPathComponent(name)
        do {
          try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
          try FileManager.default.copyItem(at: tmp, to: dest)
          done.resume(returning: dest)
        } catch {
          done.resume(throwing: error)
        }
      }
    }
    return ["uri": url.absoluteString, "name": url.lastPathComponent, "mime": type.preferredMIMEType ?? "application/octet-stream"]
  }

  /// A copied link to a file (public.file-url): the file itself, copied into the cache like any pasted file.
  private static func saveLinkedFile(_ provider: NSItemProvider, index: Int) async throws -> [String: String]? {
    let link: URL = try await withCheckedThrowingContinuation { done in
      _ = provider.loadObject(ofClass: URL.self) { url, error in
        if let url = url { done.resume(returning: url) } else { done.resume(throwing: error ?? NSError(domain: "GhostPaste", code: 2)) }
      }
    }
    guard link.isFileURL else { return nil }
    let scoped = link.startAccessingSecurityScopedResource()
    defer { if scoped { link.stopAccessingSecurityScopedResource() } }
    let name = link.lastPathComponent.isEmpty ? "pasted-\(index + 1)" : link.lastPathComponent
    let dest = FileManager.default.temporaryDirectory.appendingPathComponent("ghost-paste", isDirectory: true)
      .appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(index)", isDirectory: true)
      .appendingPathComponent(name)
    try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: link, to: dest)
    let mime = UTType(filenameExtension: dest.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    return ["uri": dest.absoluteString, "name": dest.lastPathComponent, "mime": mime]
  }
}

/// iOS's own Paste in React Native's text field only takes text: with a photo or file on the clipboard the menu
/// offered no Paste, or Paste did nothing. The text view's `canPerformAction` and `paste:` are wrapped once so that,
/// in the app's own multiline fields (RCTUITextView) and while the composer listens, a clipboard holding a photo or
/// file shows Paste, and Paste hands the files to the composer. Text pastes exactly as before.
enum GhostPasteHook {
  private static var installed = false

  static func install() {
    guard !installed else { return }
    installed = true
    swap(UITextView.self, #selector(UITextView.paste(_:)), #selector(UITextView.ghost_paste(_:)))
    swap(UITextView.self, #selector(UITextView.canPerformAction(_:withSender:)), #selector(UITextView.ghost_canPerformAction(_:withSender:)))
  }

  private static func swap(_ cls: AnyClass, _ original: Selector, _ replacement: Selector) {
    guard let a = class_getInstanceMethod(cls, original), let b = class_getInstanceMethod(cls, replacement) else { return }
    if class_addMethod(cls, original, method_getImplementation(b), method_getTypeEncoding(b)) {
      class_replaceMethod(cls, replacement, method_getImplementation(a), method_getTypeEncoding(a))
    } else {
      method_exchangeImplementations(a, b)
    }
  }

  static func applies(to view: UITextView) -> Bool {
    GhostPasteModule.listening && GhostPasteModule.current != nil && view.isEditable && NSStringFromClass(type(of: view)).hasPrefix("RCT")
  }

  /// Types any copied text carries (typed text, a web page, a note). A clipboard with only these pastes as text.
  private static let clipboardText: Set<String> = [
    UTType.plainText.identifier, UTType.utf8PlainText.identifier, UTType.utf16PlainText.identifier,
    UTType.utf16ExternalPlainText.identifier, UTType.text.identifier, UTType.html.identifier, UTType.rtf.identifier,
    UTType.rtfd.identifier, UTType.flatRTFD.identifier, UTType.webArchive.identifier, UTType.url.identifier,
    "public.url-name", "com.apple.traditional-mac-plain-text",
  ]

  /// Is this clipboard type a file to attach, not text to type? Photos, videos, audio (MP3), PDFs, Office files and
  /// archives are; so are text files that iOS counts as text, such as CSV, Markdown, JSON or code (KHA-81: before,
  /// a copied .csv or .md offered no Paste), and a link to a file. Copied text, web pages and notes are not.
  static func isFileType(_ id: String) -> Bool {
    if id == UTType.fileURL.identifier { return true }
    if id.hasPrefix("dyn.") || id.hasPrefix("org.chromium.") || id.hasPrefix("iOS rich content") { return false }
    if clipboardText.contains(id) { return false }
    guard let type = UTType(id) else { return false }
    // Apple's own file types (com.apple.m4a-audio, quicktime-movie, keynote...) are files; its private
    // clipboard markers (com.apple.uikit.*, com.apple.DocumentManager.*) are not declared types.
    if id.hasPrefix("com.apple.") && (!type.isDeclared || id.hasPrefix("com.apple.uikit.") || id.hasPrefix("com.apple.DocumentManager.")) { return false }
    if type.conforms(to: .url) { return false }
    if type.conforms(to: .text) { return true } // CSV, Markdown, JSON, XML, source code... (generic text left above)
    return type.conforms(to: .data) || type.conforms(to: .content)
  }

  /// A photo, video, PDF or other file on the clipboard (not plain copied text or links). Reads only the types, so no
  /// "Allow Paste" prompt.
  static func clipboardHasFile() -> Bool {
    UIPasteboard.general.types.contains { isFileType($0) }
  }

  static func deliver() {
    let providers = UIPasteboard.general.itemProviders
    Task {
      var files: [[String: String]] = []
      for (index, provider) in providers.enumerated() {
        if let file = try? await GhostPasteModule.save(provider, index: index) { files.append(file) }
      }
      GhostPasteModule.current?.sendEvent("onPasteFiles", ["files": files])
    }
  }
}

extension UITextView {
  @objc func ghost_paste(_ sender: Any?) {
    if GhostPasteHook.applies(to: self) && GhostPasteHook.clipboardHasFile() {
      GhostPasteHook.deliver()
      return
    }
    ghost_paste(sender) // the original paste (the implementations are swapped)
  }

  @objc func ghost_canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(UIResponderStandardEditActions.paste(_:)) && GhostPasteHook.applies(to: self) && GhostPasteHook.clipboardHasFile() {
      return true
    }
    return ghost_canPerformAction(action, withSender: sender)
  }
}

/// KHA-81: iOS's own edit menu (Paste next to AutoFill) on the first tap in the message box, not only on a second tap
/// or a hold. The menu's items come from the text view itself, so Paste is the system's (and takes files through
/// `ghost_paste`); this only asks iOS to show it, at the cursor.
enum GhostPasteMenu {
  private static var interactions: [ObjectIdentifier: UIEditMenuInteraction] = [:]

  /// True when the menu was shown: the box is focused, it is one of the app's fields, and the clipboard has
  /// something to paste (checked by type only).
  static func show() -> Bool {
    guard let view = focusedTextView(), GhostPasteHook.applies(to: view) else { return false }
    let board = UIPasteboard.general
    guard board.hasStrings || board.hasImages || board.hasURLs || GhostPasteHook.clipboardHasFile() else { return false }
    let key = ObjectIdentifier(view)
    let menu: UIEditMenuInteraction
    if let existing = interactions[key], view.interactions.contains(where: { $0 === existing }) {
      menu = existing
    } else {
      menu = UIEditMenuInteraction(delegate: nil)
      view.addInteraction(menu)
      interactions[key] = menu
    }
    let caret = view.selectedTextRange.map { view.caretRect(for: $0.end) } ?? CGRect(x: 8, y: 8, width: 1, height: 20)
    menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: caret.midX, y: caret.minY)))
    return true
  }

  private static func focusedTextView() -> UITextView? {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    for window in windows where window.isKeyWindow {
      if let found = find(in: window) { return found }
    }
    return nil
  }

  private static func find(in view: UIView) -> UITextView? {
    if let text = view as? UITextView, text.isFirstResponder { return text }
    for child in view.subviews {
      if let found = find(in: child) { return found }
    }
    return nil
  }
}
