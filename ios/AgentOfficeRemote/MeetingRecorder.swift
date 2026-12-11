import Foundation
import AVFoundation
import UIKit

/// Records the phone microphone as 5-minute 16 kHz mono AAC (32 kbps) m4a chunks with file protection until first unlock.
/// The input tap delivers hardware-rate buffers (often 48 kHz), so every buffer goes through an AVAudioConverter first.
/// A chunk that is not closed cleanly is unreadable, so a chunk is closed before the next is opened and on every pause.
@MainActor
final class MeetingRecorder: ObservableObject {
  enum State: Equatable { case idle, recording, paused(String) }
  @Published private(set) var state: State = .idle
  @Published private(set) var elapsed: Double = 0
  @Published private(set) var level: Float = 0
  @Published private(set) var meeting: LocalMeeting?
  var onChunkFinished: (() -> Void)?
  var onError: ((String) -> Void)?

  private let engine = AVAudioEngine()
  private let queue = DispatchQueue(label: "meeting.recorder.write")
  private var file: AVAudioFile?                 // touched on `queue` only
  private var framesInChunk = 0                  // touched on `queue` only
  private var converter: AVAudioConverter?
  private var chunkIndex = 0
  private var recordedFrames = 0
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
  private let fileFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
  private var bgTask: UIBackgroundTaskIdentifier = .invalid

  /// Duration in seconds of a readable audio file, nil when it cannot be opened (a chunk cut off by a crash has no moov atom).
  nonisolated static func probeSeconds(_ url: URL) -> Double? {
    guard let f = try? AVAudioFile(forReading: url), f.processingFormat.sampleRate > 0 else { return nil }
    let s = Double(f.length) / f.processingFormat.sampleRate
    return s > 0 ? s : nil
  }
  static let settings: [String: Any] = [
    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32000,
  ]

  func start(title: String) async throws {
    guard state == .idle else { return }
    guard await withCheckedContinuation({ (c: CheckedContinuation<Bool, Never>) in AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) } }) else { throw NSError(domain: "Meeting", code: 1, userInfo: [NSLocalizedDescriptionKey: "Microphone access is off"]) }
    let s = AVAudioSession.sharedInstance()
    try s.setCategory(.playAndRecord, mode: .default, options: [.allowBluetooth, .defaultToSpeaker, .mixWithOthers])
    try s.setActive(true)
    var m = LocalMeeting(mid: MeetingLogic.newMid(), title: title, createdAt: Int(Date().timeIntervalSince1970 * 1000))
    m.openChunk = nil
    meeting = m; chunkIndex = 0; recordedFrames = 0; elapsed = 0; MeetingStore.liveMid = m.mid
    observe()
    try openNextChunkAndRun()
    state = .recording
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in Task { @MainActor in self?.tick() } }
  }

  func pause(reason: String = "Paused") { guard state == .recording else { return }; stopEngine(); state = .paused(reason) }

  func resume() {
    guard case .paused = state else { return }
    try? AVAudioSession.sharedInstance().setActive(true)
    do { try openNextChunkAndRun(); state = .recording } catch { onError?(error.localizedDescription) }
  }

  func stop() {
    guard state != .idle else { return }
    stopEngine()
    timer?.invalidate(); timer = nil
    observers.forEach { NotificationCenter.default.removeObserver($0) }; observers = []
    MeetingStore.liveMid = nil
    if var m = meeting { m.finished = true; m.openChunk = nil; m.durationMs = Int(Double(recordedFrames) / 16.0); MeetingStore.save(m); meeting = m }
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    state = .idle; level = 0
    onChunkFinished?()
  }

  // MARK: engine

  private func tick() { if state == .recording { elapsed = Double(recordedFrames) / 16000 } }

  /// Opens chunk N+1 and (re)starts the engine tap; the previous chunk is already closed.
  private func openNextChunkAndRun() throws {
    guard var m = meeting else { return }
    chunkIndex += 1
    guard chunkIndex <= 999 else { throw NSError(domain: "Meeting", code: 2, userInfo: [NSLocalizedDescriptionKey: "Too many chunks"]) }
    try? FileManager.default.createDirectory(at: MeetingStore.dir(m.mid), withIntermediateDirectories: true,
                                             attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    let url = MeetingStore.dir(m.mid).appendingPathComponent(MeetingLogic.chunkName(chunkIndex))
    let f = try AVAudioFile(forWriting: url, settings: Self.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
    queue.sync { file = f; framesInChunk = 0 }
    m.openChunk = chunkIndex; MeetingStore.save(m); meeting = m

    let input = engine.inputNode
    let inFormat = input.outputFormat(forBus: 0)
    converter = AVAudioConverter(from: inFormat, to: fileFormat)
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 4096, format: inFormat) { [weak self] buf, _ in self?.consume(buf) }
    engine.prepare()
    try engine.start()
  }

  private func stopEngine() {
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    queue.sync { file = nil; framesInChunk = 0 }   // releasing the AVAudioFile closes the m4a
    if var m = meeting { m.openChunk = nil; m.durationMs = Int(Double(recordedFrames) / 16.0); MeetingStore.save(m); meeting = m }
    bgTask = UIApplication.shared.beginBackgroundTask { [weak self] in if let t = self?.bgTask { UIApplication.shared.endBackgroundTask(t) } }
    onChunkFinished?()
    if bgTask != .invalid { UIApplication.shared.endBackgroundTask(bgTask); bgTask = .invalid }
  }

  /// Runs on the audio thread: meter, convert to 16 kHz mono, write; rotates the chunk after 5 minutes.
  private nonisolated func consume(_ buf: AVAudioPCMBuffer) {
    var rms: Float = 0
    if let ch = buf.floatChannelData?[0], buf.frameLength > 0 {
      var sum: Float = 0
      for i in 0..<Int(buf.frameLength) { sum += ch[i] * ch[i] }
      rms = (sum / Float(buf.frameLength)).squareRoot()
    }
    queue.async { [weak self] in
      guard let self, let file = self.file, let conv = self.converterSnapshot() else { return }
      let ratio = self.fileFormat.sampleRate / buf.format.sampleRate
      guard let out = AVAudioPCMBuffer(pcmFormat: self.fileFormat, frameCapacity: AVAudioFrameCount(Double(buf.frameLength) * ratio) + 64) else { return }
      var fed = false
      var err: NSError?
      conv.convert(to: out, error: &err) { _, status in
        if fed { status.pointee = .noDataNow; return nil }
        fed = true; status.pointee = .haveData; return buf
      }
      guard err == nil, out.frameLength > 0, (try? file.write(from: out)) != nil else { return }
      self.framesInChunk += Int(out.frameLength)
      let frames = Int(out.frameLength)
      let rotate = self.framesInChunk >= MeetingLogic.chunkSeconds * 16000
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.recordedFrames += frames
        self.level = min(1, rms * 6)
        if rotate && self.state == .recording { self.rotate() }
      }
    }
  }
  private nonisolated func converterSnapshot() -> AVAudioConverter? { DispatchQueue.main.sync { MainActor.assumeIsolated { self.converter } } }

  private func rotate() {
    engine.inputNode.removeTap(onBus: 0); engine.stop()
    queue.sync { file = nil; framesInChunk = 0 }       // close the finished chunk before opening the next
    if var m = meeting { m.openChunk = nil; MeetingStore.save(m); meeting = m }
    onChunkFinished?()                                 // the uploader may now send it
    do { try openNextChunkAndRun() } catch { state = .paused("Could not continue"); onError?(error.localizedDescription) }
  }

  // MARK: interruptions and route changes

  private func observe() {
    let nc = NotificationCenter.default
    observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
      let type = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
      let opts = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
      Task { @MainActor in
        guard let self else { return }
        if type == .began { self.pause(reason: "Paused by a call, tap to resume") }
        else if type == .ended, opts.contains(.shouldResume) { self.resume() }   // otherwise the person taps to resume
      }
    })
    observers.append(nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
      let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
      Task { @MainActor in
        guard let self, self.state == .recording, reason == .oldDeviceUnavailable else { return }
        self.rotate()   // headset unplugged: continue with the built-in mic in a new chunk
      }
    })
    observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
      Task { @MainActor in
        guard let self, self.state == .recording else { return }
        self.stopEngine()
        try? AVAudioSession.sharedInstance().setActive(true)
        do { try self.openNextChunkAndRun() } catch { self.state = .paused("Audio was reset, tap to resume") }
      }
    })
  }
}
