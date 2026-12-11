import SwiftUI

extension WorkletModel: MeetingsTransport {
  func sendMeeting(_ message: [String: Any]) { sendRawFrame(["t": "send", "msg": message]) }
}

/// The Meetings section inside the Reports tab: local pending uploads on top, then the Mac's list (read-only).
struct MeetingsView: View {
  @ObservedObject var link: WorkletModel
  @StateObject private var model = MeetingsModel()
  @StateObject private var recorder = MeetingRecorder()
  @State private var showRecord = UserDefaults.standard.bool(forKey: "uiMeetingsRecordSheet")
  @State private var autoDetail = UserDefaults.standard.bool(forKey: "uiMeetingsDetail")   // demo/screenshot hook: open the first meeting

  var body: some View {
    LazyVStack(spacing: Space.m) {
      Button { showRecord = true } label: {
        Label("Record a meeting", systemImage: "mic.fill").frame(maxWidth: .infinity).padding(.vertical, Space.s)
      }.buttonStyle(.borderedProminent).tint(Theme.accent)
      if !model.pending.isEmpty {
        ForEach(model.pending) { p in pendingRow(p) }
        if !model.uploadNote.isEmpty { Text(model.uploadNote).font(.footnote).foregroundColor(Theme.muted) }
      }
      if model.items.isEmpty && model.pending.isEmpty {
        EmptyState(icon: "waveform", title: "No meetings yet", detail: "Meetings recorded on your Mac or here will appear.")
      }
      ForEach(Array(model.items.enumerated()), id: \.element.id) { i, r in
        if i == 0 && autoDetail { NavigationLink("", isActive: $autoDetail) { MeetingDetail(model: model, row: r) }.frame(width: 0, height: 0).hidden() }
        NavigationLink { MeetingDetail(model: model, row: r) } label: { row(r) }.buttonStyle(.plain)
      }
    }
    .task { MeetingsModel.probeSeconds = MeetingRecorder.probeSeconds; model.transport = link; link.onMeetingFrame = { [weak model] f in Task { @MainActor in model?.handle(f) } }; await model.refresh(); await model.pump() }
    .onChange(of: link.state) { _ in Task { await model.refresh(); await model.pump() } }
    .onAppear { recorder.onChunkFinished = { Task { await model.pump() } } }
    .sheet(isPresented: $showRecord) { RecordSheet(recorder: recorder, model: model, link: link) }
  }

  private func card<C: View>(@ViewBuilder _ c: () -> C) -> some View {
    c().padding(Space.m).frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.card)).overlay(RoundedRectangle(cornerRadius: Radius.card).stroke(Theme.stroke))
  }
  private func pendingRow(_ p: LocalMeeting) -> some View {
    card {
      VStack(alignment: .leading, spacing: Space.s) {
        HStack { Image(systemName: "arrow.up.circle").foregroundColor(Theme.accent); Text(p.title).font(.headline).foregroundColor(Theme.text); Spacer()
          Text("Pending upload").font(.caption).foregroundColor(Theme.approval) }
        ProgressView(value: model.pendingProgress[p.mid] ?? 0).tint(Theme.accent)
        Text("\(MeetingLogic.timer(Double(p.durationMs) / 1000)) · \(p.chunksDone.count) chunk(s) uploaded").font(.caption).foregroundColor(Theme.muted)
      }
    }
  }
  private func row(_ r: MeetingRow) -> some View {
    card {
      HStack {
        VStack(alignment: .leading, spacing: 2) {
          Text(r.title).font(.headline).foregroundColor(Theme.text)
          Text("\(MeetingLogic.timer(Double(r.durationMs) / 1000)) · \(r.source)").font(.caption).foregroundColor(Theme.muted)
        }
        Spacer()
        Text(MeetingStateLabel.text(r.state)).font(.caption2).padding(.horizontal, 8).padding(.vertical, 3)
          .background(Theme.cardHi, in: Capsule()).foregroundColor(Theme.muted)
      }
    }
  }
}

struct RecordSheet: View {
  @ObservedObject var recorder: MeetingRecorder
  @ObservedObject var model: MeetingsModel
  @ObservedObject var link: WorkletModel
  @Environment(\.dismiss) private var dismiss
  @State private var title = ""
  @State private var error = ""

  var body: some View {
    VStack(spacing: Space.l) {
      if recorder.state == .idle {
        Text("Record on this phone").font(.title3.bold()).foregroundColor(Theme.text)
        TextField("Title (optional)", text: $title).textFieldStyle(.roundedBorder)
        Button {
          Task {
            do { try await recorder.start(title: title.isEmpty ? "Phone meeting" : title) } catch { self.error = error.localizedDescription }
          }
        } label: { Label("Record", systemImage: "record.circle").frame(maxWidth: .infinity).padding(.vertical, Space.s) }
          .buttonStyle(.borderedProminent).tint(Theme.danger)
        if !error.isEmpty { Text(error).font(.footnote).foregroundColor(Theme.danger) }
      } else {
        HStack { Circle().fill(Theme.danger).frame(width: 10, height: 10); Text(recorder.state == .recording ? "Recording" : "Paused").foregroundColor(Theme.danger) }
        Text(MeetingLogic.timer(recorder.elapsed)).font(.system(size: 44, weight: .semibold, design: .monospaced)).foregroundColor(Theme.text)
        ProgressView(value: Double(recorder.level)).tint(Theme.accent)
        if case .paused(let why) = recorder.state { Text(why).font(.footnote).foregroundColor(Theme.approval) }
        HStack(spacing: Space.l) {
          if recorder.state == .recording { Button("Pause") { recorder.pause() }.buttonStyle(.bordered) }
          else { Button("Resume") { recorder.resume() }.buttonStyle(.bordered) }
          Button("Stop") { recorder.stop(); model.reloadPending(); dismiss() }.buttonStyle(.borderedProminent).tint(Theme.danger)
        }
      }
      Spacer()
      Text("Cellular and FaceTime calls cannot be recorded: iOS blocks call audio for apps. Only this phone's microphone is captured.")
        .font(.footnote).foregroundColor(Theme.muted).multilineTextAlignment(.center)
    }
    .padding(Space.l)
    .presentationDetents([.medium, .large])
    .interactiveDismissDisabled(recorder.state != .idle)
  }
}

struct MeetingDetail: View {
  @ObservedObject var model: MeetingsModel
  let row: MeetingRow
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.m) {
        if model.detailLoading { ProgressView() }
        if !model.summary.isEmpty { section("Summary", [model.summary]) }
        if !model.decisions.isEmpty { section("Decisions", model.decisions) }
        if !model.actions.isEmpty { section("Action items", model.actions) }
        Text("Transcript").font(.headline).foregroundColor(Theme.text)
        ForEach(Array(model.segments.enumerated()), id: \.offset) { _, s in
          Text("\(MeetingLogic.timer(s.start))  \(s.text)").font(.callout).foregroundColor(Theme.text)
        }
        if !model.transcriptDone { Button("Load more") { Task { await model.loadMoreTranscript() } } }
      }.padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(Theme.background).navigationTitle(row.title).navigationBarTitleDisplayMode(.inline)
    .task { await model.open(row.id) }
  }
  private func section(_ title: String, _ lines: [String]) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.headline).foregroundColor(Theme.text)
      ForEach(lines, id: \.self) { Text($0).font(.callout).foregroundColor(Theme.text) }
    }
  }
}

/// Display labels for meeting states the Mac reports; unknown states are shown as they arrive.
enum MeetingStateLabel {
  static let labels: [String: String] = [
    "recording": "Recording", "paused": "Paused", "uploading": "Uploading", "queued": "Queued",
    "transcribing": "Transcribing", "diarizing": "Identifying speakers", "analyzing": "Analyzing",
    "ready": "Ready", "failed": "Failed",
  ]
  static func text(_ state: String) -> String { labels[state] ?? state }
}
