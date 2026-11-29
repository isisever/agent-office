import SwiftUI
import Speech
import AVFoundation

/// Dictation languages the user can pick. "system" follows the phone's locale.
enum DictationLanguage {
  static let storageKey = "dictationLanguage"
  static let options: [(id: String, label: String)] = [("system", "System"), ("tr-TR", "Türkçe"), ("en-US", "English")]
  /// Turkish when the phone prefers it anywhere in its language list, otherwise follow the system.
  static var defaultId: String {
    (Locale.preferredLanguages.contains { $0.hasPrefix("tr") } || Locale.current.region?.identifier == "TR") ? "tr-TR" : "system"
  }
  static func locale(for id: String) -> Locale { id == "system" ? Locale.current : Locale(identifier: id) }
  static func shortLabel(for id: String) -> String {
    switch id { case "tr-TR": return "TR"; case "en-US": return "EN"; default: return "AUTO" }
  }
}

/// Speech-to-text for the message inputs. Uses Apple's Speech framework with the chosen dictation language,
/// on-device only when that language supports it, server recognition otherwise. Partial results are written into the bound draft text; sending stays with the normal send button.
@MainActor
final class Dictation: ObservableObject {
  @Published private(set) var isListening = false
  @Published var message: String?

  private let engine = AVAudioEngine()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var starting = false      // auth callbacks pending: a second tap must not start twice
  private var generation = 0         // bumped on every stop: late results of an older run are ignored

  func toggle(text: Binding<String>, language: String) {
    if isListening { stop(); return }
    guard !starting else { return }
    starting = true
    message = nil
    let gen = generation
    SFSpeechRecognizer.requestAuthorization { status in
      DispatchQueue.main.async {
        guard self.generation == gen else { self.starting = false; return }
        guard status == .authorized else { self.starting = false; self.message = String(localized: "Speech recognition isn't allowed. Turn it on in Settings."); return }
        AVAudioSession.sharedInstance().requestRecordPermission { granted in
          DispatchQueue.main.async {
            guard self.generation == gen else { self.starting = false; return }
            guard granted else { self.starting = false; self.message = String(localized: "Microphone access isn't allowed. Turn it on in Settings."); return }
            self.start(text: text, language: language)
          }
        }
      }
    }
  }

  func stop() {
    generation += 1
    starting = false
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
    request?.endAudio()
    task?.cancel()
    request = nil; task = nil
    isListening = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func start(text: Binding<String>, language: String, onDevice: Bool = true) {
    starting = false
    let gen = generation
    let locale = DictationLanguage.locale(for: language)
    guard let recognizer = SFSpeechRecognizer(locale: locale) else {
      message = String(localized: "Dictation isn't supported for this language.") + " (\(locale.identifier))"; return
    }
    guard recognizer.isAvailable else {
      message = String(localized: "Dictation isn't available for this language right now.") + " (\(locale.identifier))"; return
    }
    // Everything already in the draft is the committed prefix; segments are appended to it, never replaced.
    var state = TranscriptState(committed: text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines), partial: "")
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    req.taskHint = .dictation
    // Only require on-device when this locale's model exists; otherwise recognize on the server.
    req.requiresOnDeviceRecognition = onDevice && recognizer.supportsOnDeviceRecognition
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.record, mode: .measurement, options: .duckOthers)
      try session.setActive(true, options: .notifyOthersOnDeactivation)
      let input = engine.inputNode
      input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in req.append(buffer) }
      engine.prepare()
      try engine.start()
    } catch {
      stop(); message = String(localized: "Couldn't start the microphone."); return
    }
    request = req
    isListening = true
    task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, self.generation == gen, self.isListening else { return }
        if let result {
          state = TranscriptMerge.mergeTranscript(committed: state.committed, previousPartial: state.partial,
                                                  newPartial: result.bestTranscription.formattedString, isFinal: result.isFinal)
          text.wrappedValue = state.display
        }
        if let error, self.isListening {
          let heard = result?.bestTranscription.formattedString.isEmpty == false || !state.partial.isEmpty
          let ns = error as NSError
          // Routine endings (no speech detected, cancelled, request cancelled) are not failures.
          let routine = (ns.domain == "kAFAssistantErrorDomain" && [203, 216, 209, 1110, 1101].contains(ns.code))
            || (ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled)
            || ns.localizedDescription.lowercased().contains("no speech")
          // An on-device failure without any text: retry once on the server.
          if !heard && !routine && onDevice && recognizer.supportsOnDeviceRecognition {
            self.stop(); self.start(text: text, language: language, onDevice: false); return
          }
          self.stop()
          if !heard && !routine { self.message = String(localized: "Dictation failed.") + " " + error.localizedDescription }
        } else if result?.isFinal == true, self.isListening { self.stop() }
      }
    }
  }
}

/// Microphone button for the composer. Tap to start dictating into `text`, tap again to stop.
struct DictationButton: View {
  @Binding var text: String
  @ObservedObject var dictation: Dictation
  @AppStorage(DictationLanguage.storageKey) private var language = DictationLanguage.defaultId

  var body: some View {
    HStack(spacing: 4) {
      micButton
      Menu {
        Picker("Dictation language", selection: $language) {
          ForEach(DictationLanguage.options, id: \.id) { Text(LocalizedStringKey($0.label)).tag($0.id) }
        }
      } label: {
        Text(DictationLanguage.shortLabel(for: language)).font(.caption2.bold())
          .foregroundColor(Theme.muted).frame(minWidth: 30, minHeight: 40)
      }
      .disabled(dictation.isListening)
      .accessibilityLabel(Text("Dictation language"))
    }
    .onDisappear { if dictation.isListening { dictation.stop() } }
    .alert("Dictation", isPresented: Binding(get: { dictation.message != nil }, set: { if !$0 { dictation.message = nil } })) {
      Button("OK", role: .cancel) {}
    } message: { Text(dictation.message ?? "") }
  }

  private var micButton: some View {
    Button {
      dictation.toggle(text: $text, language: language)
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    } label: {
      Image(systemName: dictation.isListening ? "stop.fill" : "mic.fill").font(.headline)
        .foregroundColor(dictation.isListening ? Theme.onAccent : Theme.muted)
        .frame(width: 40, height: 40)
        .background(dictation.isListening ? Theme.danger : Theme.card, in: Circle())
    }
    .accessibilityLabel(Text(dictation.isListening ? "Stop dictation" : "Dictate"))
  }
}
