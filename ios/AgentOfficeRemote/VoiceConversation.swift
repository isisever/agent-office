import SwiftUI
import AVFoundation
import AudioToolbox

/// Picks the speaking voice: the best installed voice for the language (premium, then enhanced, then default), English as a fallback.
enum VoicePick {
  /// The language to speak: the dictation language, "system" follows the phone (Turkish when it prefers Turkish).
  static func language(for dictationId: String) -> String {
    switch dictationId {
    case "tr-TR", "en-US": return dictationId
    default: return Locale.preferredLanguages.contains { $0.hasPrefix("tr") } ? "tr-TR" : "en-US"
    }
  }

  static func rank(_ q: AVSpeechSynthesisVoiceQuality) -> Int {
    switch q {
    case .premium: return 3
    case .enhanced: return 2
    default: return 1
    }
  }

  static func best(language: String) -> AVSpeechSynthesisVoice? {
    let prefix = String(language.prefix(2))
    let all = AVSpeechSynthesisVoice.speechVoices()
    func pick(_ match: (AVSpeechSynthesisVoice) -> Bool) -> AVSpeechSynthesisVoice? {
      all.filter(match).max { rank($0.quality) < rank($1.quality) }
    }
    return pick { $0.language == language } ?? pick { $0.language.hasPrefix(prefix) }
      ?? pick { $0.language == "en-US" } ?? pick { $0.language.hasPrefix("en") }
  }
}

/// Hands-free conversation with one project: listen (on-device dictation) -> end of speech -> send with the voice flag
/// -> speak the `say` reply -> listen again. Half-duplex: the microphone is off while speaking and 400 ms after.
@MainActor
final class VoiceConversation: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
  enum Phase { case off, listening, waiting, speaking }
  @Published private(set) var phase: Phase = .off
  @Published private(set) var heard = ""
  @Published var message: String?

  static let waitTimeout: Double = 180  // give up waiting for the Mac (no ctl-voice) after this long and listen again
  static let silenceSeconds = 1.4     // no new words for this long = end of speech
  static let resumeDelay = 0.4        // mic stays off this long after the voice stops
  private static let maxEmptyRounds = 3

  let dictation = Dictation()
  private let synth = AVSpeechSynthesizer()
  private var link: WorkletModel?
  private var project = ""
  private var sid: String?
  private var language = DictationLanguage.defaultId
  private var silence: Task<Void, Never>?
  private var resume: Task<Void, Never>?
  private var waiting: Task<Void, Never>?
  private var turnId: String?           // id of the utterance in flight: a ctl-voice for another turn (a late one) is ignored
  private var emptyRounds = 0
  private var foreground = true         // the microphone and the voice only start while the app is active
  private var heldReply: String?        // a reply that arrived in the background: spoken on return
  private var pendingListen = false     // a listen that was due in the background: started on return
  @Published private(set) var paused = false   // audio interrupted: nothing is running until it recovers
  private var interruptedWhileWaiting = false
  private var recovering = false        // the next listen() follows an interruption: the audio session may not be free yet
  private var interrupted = false       // a phone call, Siri or an alarm took the audio session
  private var generation = 0          // bumped on every phase change: late callbacks of an older phase are ignored

  var isActive: Bool { phase != .off }

  override init() {
    super.init()
    synth.delegate = self
    NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
      let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      Task { @MainActor in 
        let opts = n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
        self?.handleInterruption(began: raw == AVAudioSession.InterruptionType.began.rawValue,
                                 shouldResume: AVAudioSession.InterruptionOptions(rawValue: opts).contains(.shouldResume)) }
    }
  }

  /// Audio interruption: stop the recognizer and the voice without sending partial words; listen again when it ends.
  private func handleInterruption(began: Bool, shouldResume: Bool = true) {
    guard phase != .off else { return }
    if began {
      if VoiceFallback.marksWaitingInterruption(waiting: phase == .waiting, interrupted: interrupted, pendingListen: pendingListen) {   // the turn is still thinking: keep the watchers, but a reply during the call must be held, not spoken
        paused = true; interrupted = true; interruptedWhileWaiting = true
        return
      }
      if phase == .waiting { return }   // already paused (or a listen is pending): the first interruption owns the recovery
      guard phase == .listening || phase == .speaking else { return }
      interruptedWhileWaiting = false
      generation += 1   // late callbacks (watchDictation, silence timer) must not run finishUtterance on a half sentence
      silence?.cancel(); resume?.cancel()
      if dictation.isListening { dictation.stop() }
      synth.stopSpeaking(at: .immediate)
      heard = ""
      phase = .waiting   // no listening or speaking is running now; the bar shows "Paused" until recovery
      paused = true
      interrupted = true
    } else if interrupted, shouldResume {
      recoverFromInterruption()
    }   // no .shouldResume: stay interrupted and paused; a tap or coming back to the foreground recovers
  }

  /// Leaves the paused state: plays a reply held during the interruption, otherwise listens again (a turn that is still thinking just keeps waiting).
  private func recoverFromInterruption() {
    let wasWaiting = interruptedWhileWaiting
    interrupted = false; paused = false; interruptedWhileWaiting = false
    if let r = heldReply { heldReply = nil; handleReply(project: project, say: r) }
    else if !wasWaiting { recovering = true; listen() }
  }

  /// The view reports whether the app is active. Returning to the foreground plays a held reply and starts a due listen.
  func setForeground(_ on: Bool) {
    foreground = on
    guard on, phase != .off else { return }
    if interrupted { pendingListen = false; recoverFromInterruption(); return }   // iOS may never send .ended
    if let r = heldReply { heldReply = nil; pendingListen = false; handleReply(project: project, say: r); return }
    if pendingListen { listen() }
  }

  func start(link: WorkletModel, project: String, sid: String?, language: String) {
    guard phase == .off else { return }
    guard link.isOnline else { message = String(localized: "Not sent, offline"); return }
    self.link = link; self.project = project; self.sid = sid; self.language = language
    emptyRounds = 0
    listen()
  }

  /// The end button.
  func end() {
    generation += 1
    silence?.cancel(); resume?.cancel(); waiting?.cancel()
    if dictation.isListening { dictation.stop() }
    synth.stopSpeaking(at: .immediate)
    phase = .off; paused = false; interruptedWhileWaiting = false; recovering = false; heard = ""; heldReply = nil; pendingListen = false; interrupted = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  /// A tap on the screen: while speaking it cuts the voice and listens at once; while listening it sends what was heard now.
  func tap() {
    switch phase {
    case .waiting where paused:
      recoverFromInterruption()
    case .speaking:
      generation += 1
      synth.stopSpeaking(at: .immediate)
      listen()
    case .listening:
      finishUtterance()
    default: break
    }
  }

  // MARK: listening

  private func listen() {
    pendingListen = false
    guard foreground else { pendingListen = true; phase = .waiting; return }   // never open the microphone in the background
    interrupted = false; paused = false
    let canRetry = recovering; recovering = false
    generation += 1
    let gen = generation
    silence?.cancel(); resume?.cancel()
    phase = .listening
    heard = ""
    let binding = Binding<String>(get: { [weak self] in self?.heard ?? "" }, set: { [weak self] new in self?.onHeard(new, gen: gen) })
    if dictation.isListening { dictation.stop() }
    dictation.toggle(text: binding, language: language)
    // Dictation ends by itself on its own end-of-speech or on an error: watch for that.
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: 600_000_000)
      await self?.watchDictation(gen: gen, canRetry: canRetry)
    }
  }

  private func watchDictation(gen: Int, canRetry: Bool = false) async {
    var canRetry = canRetry
    while generation == gen, phase == .listening {
      if dictation.message != nil, canRetry {   // right after an interruption the session may still be busy: retry once
        canRetry = false
        dictation.message = nil
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        guard generation == gen, phase == .listening else { return }
        recovering = false
        listen()
        return
      }
      if dictation.message != nil { message = dictation.message; dictation.message = nil; end(); return }
      if !dictation.isListening { finishUtterance(); return }
      try? await Task.sleep(nanoseconds: 300_000_000)
    }
  }

  private func onHeard(_ text: String, gen: Int) {
    guard generation == gen, phase == .listening else { return }
    heard = text
    silence?.cancel()
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    silence = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(Self.silenceSeconds * 1_000_000_000))
      guard !Task.isCancelled else { return }
      await MainActor.run { if self?.generation == gen { self?.finishUtterance() } }
    }
  }

  private func finishUtterance() {
    guard phase == .listening else { return }
    silence?.cancel()
    let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
    if dictation.isListening { dictation.stop() }
    generation += 1
    if text.isEmpty {
      emptyRounds += 1
      if emptyRounds >= Self.maxEmptyRounds { end(); return }   // nobody is talking: leave the mode
      scheduleListen(after: 0.3)
      return
    }
    emptyRounds = 0
    guard let link, link.isOnline else { message = String(localized: "Not sent, offline"); end(); return }
    phase = .waiting
    heard = text
    let turn = "v" + UUID().uuidString.prefix(8).lowercased()
    turnId = turn
    link.sendToProject(project, text, sid: sid, voice: true, turn: turn)
    AudioServicesPlaySystemSound(1113)   // earcon: the turn was handed over
    let key = WorkletModel.streamKey(project, sid)
    watchTranscript(gen: generation, key: key, known: VoiceFallback.assistantIds((link.streams[key]?.items ?? []).map { VoiceFallback.Entry(id: $0.id, kind: $0.kind, text: $0.text) }))
    watchWaiting(gen: generation)
  }

  /// Safety net: if the Mac's ctl-voice never arrives but the reply shows up in the transcript and the project is idle, speak that text.
  private func watchTranscript(gen: Int, key: String, known: Set<String>) {
    Task { [weak self] in
      var stable = 0.0
      var idleFor = 0.0
      var seenNonIdle = false
      while true {
        try? await Task.sleep(nanoseconds: 500_000_000)
        let done: Bool = await MainActor.run {
          guard let self, self.generation == gen, self.phase == .waiting, let link = self.link else { return true }
          let status = link.projects.first(where: { $0.id == self.project })?.status
          if let text = VoiceFallback.text(items: (link.streams[key]?.items ?? []).map { VoiceFallback.Entry(id: $0.id, kind: $0.kind, text: $0.text) }, known: known, projectStatus: status) {
            stable += 0.5
            if stable >= VoiceFallback.graceSeconds { self.handleReply(project: self.project, say: text); return true }
          } else { stable = 0 }
          // Re-sync from the Mac: it says idle and nothing new arrived, so the turn ended without a reply. Do not hang on "Thinking".
          let entries = (link.streams[key]?.items ?? []).map { VoiceFallback.Entry(id: $0.id, kind: $0.kind, text: $0.text) }
          if let st = status, st != "idle" { seenNonIdle = true }
          let gate = VoiceFallback.idleGateOpen(seenNonIdle: seenNonIdle, ackArrived: !link.busy.contains("send:\(self.project)"))
          if VoiceFallback.idleWithoutReply(items: entries, known: known, projectStatus: status, gateOpen: gate) {
            idleFor += 0.5
            if idleFor >= VoiceFallback.idleNoReplySeconds {
              self.waiting?.cancel(); self.generation += 1
              if !self.paused { self.message = String(localized: "No answer from the Mac, listening again") }
              self.scheduleListen(after: Self.resumeDelay)
              return true
            }
          } else { idleFor = 0 }
          return false
        }
        if done { return }
      }
    }
  }

  /// While the Mac thinks: a gentle tick every 10 s, "still working" once after 30 s, and a hard stop after waitTimeout so the loop never hangs.
  private func watchWaiting(gen: Int) {
    waiting?.cancel()
    waiting = Task { [weak self] in
      var elapsed = 0
      while !Task.isCancelled, elapsed < Int(Self.waitTimeout) {
        try? await Task.sleep(nanoseconds: 10_000_000_000)
        elapsed += 10
        guard !Task.isCancelled else { return }
        let stop: Bool = await MainActor.run {
          guard let self, self.generation == gen, self.phase == .waiting else { return true }
          if elapsed == 30 { self.speakStillWorking() } else if elapsed < Int(Self.waitTimeout) { AudioServicesPlaySystemSound(1104) }
          return false
        }
        if stop { return }
      }
      await MainActor.run {
        guard let self, self.generation == gen, self.phase == .waiting, self.heldReply == nil else { return }
        if !self.paused { self.message = String(localized: "No answer from the Mac, listening again") }
        self.generation += 1
        self.scheduleListen(after: 0.3)
      }
    }
  }

  private func speakStillWorking() {
    let u = AVSpeechUtterance(string: VoicePick.language(for: language) == "tr-TR" ? "Hâlâ çalışıyorum" : "Still working on it")
    u.voice = VoicePick.best(language: VoicePick.language(for: language))
    synth.speak(u)
  }

  private func scheduleListen(after seconds: Double) {
    resume?.cancel()
    // Paused by an audio interruption: never open the microphone now. Recovery (ended, tap, foreground) listens, since the turn is over.
    if interrupted { interruptedWhileWaiting = false; return }
    let gen = generation
    resume = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      guard !Task.isCancelled else { return }
      await MainActor.run {
        guard let self else { return }
        switch VoiceFallback.scheduledListen(generationMatches: self.generation == gen, off: self.phase == .off, interrupted: self.interrupted) {
        case .listen: self.listen()
        case .deferToRecovery: self.interruptedWhileWaiting = false   // an interruption began in the gap: the turn is over, so recovery must listen
        case .skip: break
        }
      }
    }
  }

  // MARK: speaking

  /// The desktop's spoken reply for this project.
  func handleReply(project: String, say: String, turn: String? = nil) {
    guard phase == .waiting, project == self.project, VoiceFallback.accepts(replyTurn: turn, current: turnId) else { return }
    guard foreground, !paused else { heldReply = say; return }   // spoken (and listened on) when the app is active again
    waiting?.cancel()
    heldReply = nil
    let text = VoiceFallback.speakable(say)   // safety net: an older Mac may send the reply raw
    guard !text.isEmpty else { scheduleListen(after: Self.resumeDelay); return }
    generation += 1
    phase = .speaking
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
      try session.setActive(true)
    } catch { /* speak anyway; the system keeps the previous session */ }
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = VoicePick.best(language: VoicePick.language(for: language))
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate
    synth.speak(utterance)
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in
      guard self.phase == .speaking else { return }
      self.generation += 1
      // Half-duplex: release the playback session, wait 400 ms so the room tail is gone, then open the microphone.
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      self.scheduleListen(after: Self.resumeDelay)
    }
  }
}

/// The conversation controls of a project screen: start button, then a status bar with tap-to-interrupt and an end button.
struct VoiceConversationBar: View {
  @ObservedObject var voice: VoiceConversation
  @ObservedObject var link: WorkletModel
  let project: String
  let sid: String?
  @Environment(\.scenePhase) private var scenePhase
  @AppStorage(DictationLanguage.storageKey) private var language = DictationLanguage.defaultId

  var body: some View {
    Group {
      if voice.isActive {
        HStack(spacing: Space.s) {
          Button { voice.tap() } label: {
            HStack(spacing: Space.s) {
              Image(systemName: icon).foregroundColor(Theme.accent)
              Text(status).font(.subheadline).foregroundColor(Theme.muted).lineLimit(2)
              Spacer(minLength: 0)
            }.contentShape(Rectangle())
          }.buttonStyle(.plain)
          Button { voice.end() } label: {
            Text("End").font(.subheadline.weight(.semibold)).foregroundColor(Theme.onAccent)
              .padding(.horizontal, Space.m).padding(.vertical, 8).background(Theme.danger, in: Capsule())
          }.accessibilityLabel(Text("End voice conversation"))
        }
        .padding(Space.s).background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.composer, style: .continuous))
      } else if link.voiceSupported {
        Button { voice.start(link: link, project: project, sid: sid, language: language) } label: {
          Label("Talk", systemImage: "waveform").font(.subheadline.weight(.semibold))
            .foregroundColor(Theme.accent).padding(.horizontal, Space.m).padding(.vertical, 8)
            .background(Theme.card, in: Capsule())
        }.accessibilityLabel(Text("Start voice conversation"))
      }
    }
    .onReceive(link.$voiceReply) { r in if let r { voice.handleReply(project: r.project, say: r.say, turn: r.turn) } }
    .onDisappear { voice.end() }
    .onChange(of: scenePhase) { p in
      // Only a real background tears the conversation down. A brief .inactive (notification shade, app switcher peek) keeps it,
      // and a turn that is still being thought about keeps waiting: the transcript watcher re-syncs from the Mac on return.
      voice.setForeground(p == .active)
      if p == .background && voice.phase != .waiting { voice.end() }
      if p == .active { link.refreshOffice() }   // resume() schedules the busy re-sync itself
    }
    .alert("Voice", isPresented: Binding(get: { voice.message != nil }, set: { if !$0 { voice.message = nil } })) {
      Button("OK", role: .cancel) {}
    } message: { Text(voice.message ?? "") }
  }

  private var icon: String {
    switch voice.phase { case .listening: return "mic.fill"; case .waiting: return voice.paused ? "pause.fill" : "ellipsis"; case .speaking: return "speaker.wave.2.fill"; case .off: return "waveform" }
  }
  private var status: String {
    switch voice.phase {
    case .listening: return voice.heard.isEmpty ? String(localized: "Listening...") : voice.heard
    case .waiting: return voice.paused ? String(localized: "Paused") : String(localized: "Thinking...")
    case .speaking: return String(localized: "Speaking. Tap to interrupt.")
    case .off: return ""
    }
  }
}
