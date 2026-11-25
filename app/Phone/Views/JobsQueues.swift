import SwiftUI

// Each resource's color, the Mac app's and the page's (enum Tint in app/Dibs/Views/Theme.swift).
enum ResTint {
    private static let fixed: [String: Int] = [
        "sim": 0x2F5BFF, "sim-own": 0x8A4DFF, "xcode-build": 0x00C266, "playwright": 0xFF3EA5,
        "test": 0x00B8F5, "deploy": 0xFF8A00, "heavy": 0x64748B,
    ]
    // For quotas and names dibs doesn't know, picked by the same steady hash the Mac app uses.
    private static let spare = [0x00D1B2, 0xB44DFF, 0x3DDC84, 0x4D7CFF, 0xE879F9]

    static func of(_ res: String) -> Color {
        if let h = fixed[res] { return Color(uiColor: Palette.rgb(h)) }
        if res == "files" || res.hasPrefix("files:") { return Color(uiColor: Palette.rgb(0xC4F235)) }
        let n = res.unicodeScalars.reduce(UInt32(5381)) { ($0 << 5) &+ $0 &+ $1.value }
        return Color(uiColor: Palette.rgb(spare[Int(n % UInt32(spare.count))]))
    }
}

// One resource's line: who has it now, then who's next, as numbered tickets. Tap one for its job.
struct QueueCard: View {
    let queue: Jobs.Queue
    let open: (PageBoard.Job) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle().fill(ResTint.of(queue.res)).frame(width: 9, height: 9).accessibilityHidden(true)
                Text(Plain.name(queue.res)).font(Typeface.headline).foregroundStyle(Palette.ink)
                Spacer(minLength: 8)
                Text(state).font(Typeface.footnote).foregroundStyle(queue.waiting.isEmpty ? Palette.ink3 : Palette.yellowInk)
            }
            .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 6)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(Array((queue.holders + queue.waiting).enumerated()), id: \.element.id) { i, j in
                if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 70) }
                Button { open(j) } label: { JobRow(job: j) }.buttonStyle(.plain)
            }
        }
        .padding(.bottom, 4)
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
    }

    private var state: String {
        if !queue.waiting.isEmpty { return "\(queue.waiting.count) waiting" }
        return queue.clearsAt.map { "Free around \(Date(ms: $0).formatted(date: .omitted, time: .shortened))" } ?? "Nobody waiting"
    }
}

// One job in a queue: a stub with its place in line, or how long it's run, then what it's for.
struct JobRow: View {
    @Environment(PhoneStore.self) private var store
    let job: PageBoard.Job

    var body: some View {
        HStack(alignment: .center, spacing: 0) {
            stub.frame(width: 58)
            VStack(alignment: .leading, spacing: 3) {
                Text(job.title)
                    .font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
                    .lineLimit(2).multilineTextAlignment(.leading)
                AgentName(who: store.who(job.who))
                if let detail {
                    Text(detail).font(Typeface.footnote).foregroundStyle(job.isPaused ? Palette.yellowInk : Palette.ink2)
                        .lineLimit(2).multilineTextAlignment(.leading)
                }
            }
            .padding(.vertical, 10).padding(.trailing, 12)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(Typeface.footnote).foregroundStyle(Palette.ink3).padding(.trailing, 14)
                .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(placeWords): \(job.title). \(store.who(job.who).spoken). \(detail ?? "")")
        .accessibilityHint(store.level.canAct ? "Opens the job to move, pause or stop it" : "Opens the job")
    }

    private var placeWords: String {
        job.waiting ? (job.place.map { $0 == 1 ? "Next in line" : "Number \($0) in line" } ?? "In line") : job.isPaused ? "Paused" : "Has it now"
    }

    @ViewBuilder private var stub: some View {
        if job.waiting {
            // The number on the deli ticket.
            Text(job.place.map(String.init) ?? "-").font(Typeface.place).foregroundStyle(Palette.ink)
        } else if job.isPaused {
            Image(systemName: "pause.fill").font(.body).foregroundStyle(Palette.yellowInk)
        } else {
            // How long it's been at it: the one number that says whether it's stuck.
            VStack(spacing: 0) {
                Text(job.started.map { "\(max(0, Int(Date.now.timeIntervalSince(Date(ms: $0)) / 60)))" } ?? "-")
                    .font(Typeface.headline.monospacedDigit()).foregroundStyle(Palette.working)
                Text("min").font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
        }
    }

    private var detail: String? {
        if job.waiting { return job.waitingFor.map { "Waiting for \($0)" } ?? job.blocked.map { $0.prefix(1).uppercased() + $0.dropFirst() } }
        if let paused = job.paused { return paused.prefix(1).uppercased() + paused.dropFirst() }
        if let ends = job.ends { return "Ends in \(ends)" }
        return nil
    }
}

// The shared resources nobody is using, on one line, so the person sees there's room.
struct FreeLine: View {
    let free: [String]

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "checkmark.circle").foregroundStyle(Palette.working).accessibilityHidden(true)
            (Text("Free: ").foregroundStyle(Palette.ink2) + Text(Jobs.resources(free)).foregroundStyle(Palette.ink))
                .font(Typeface.footnote)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }
}

// A file lease: who holds which files, or waits for them.
struct LockRow: View {
    @Environment(PhoneStore.self) private var store
    let job: PageBoard.Job

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: job.waiting ? "lock.badge.clock" : "lock.fill")
                .foregroundStyle(job.waiting ? Palette.yellowInk : Palette.ink2)
                .frame(width: 22)
                .padding(.top, 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(Jobs.files(job)).font(.system(.callout, design: .monospaced)).foregroundStyle(Palette.ink).lineLimit(2)
                AgentName(who: store.who(job.who))
                Text(side).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var side: String {
        if job.waiting { return job.place.map { $0 == 1 ? "Waits, next in line" : "Waits, \(Plain.ordinal($0)) in line" } ?? "Waits" }
        return job.started.map { "Holds them, \(Span.of(Date.now.timeIntervalSince(Date(ms: $0))))" } ?? "Holds them"
    }
}

// A run dibs later will start: what it's for, whose, when, and, for a phone that can act, a
// way to cancel it after a confirm.
struct LaterRow: View {
    @Environment(PhoneStore.self) private var store
    let u: Jobs.Upcoming
    @State private var asking = false
    @State private var cancelling = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "calendar.badge.clock").foregroundStyle(Palette.ink2).padding(.top, 2).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(u.next.purpose ?? Jobs.resources(u.next.res)).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                AgentName(who: store.who(u.next.who))
                Text(when).font(Typeface.footnote).foregroundStyle(Palette.ink2)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if store.level.canAct {
                Button(cancelling ? "Cancelling" : "Cancel") { asking = true }
                    .font(Typeface.footnote.weight(.semibold))
                    .foregroundStyle(Palette.accent)
                    .disabled(cancelling)
                    .frame(minHeight: 32)
                    .accessibilityLabel("Cancel \(u.next.purpose ?? "this run")")
            }
        }
        .padding(14)
        .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
        .confirmationDialog("Cancel this run?", isPresented: $asking, titleVisibility: .visible) {
            Button("Cancel the run", role: .destructive) { Task { await cancel() } }
            Button("Keep it", role: .cancel) {}
        } message: {
            Text(warning)
        }
    }

    private var at: String {
        u.next.at.map { Date(ms: $0).formatted(.dateTime.weekday(.abbreviated).hour().minute()) } ?? u.next.when ?? "when it's free"
    }

    private var when: String {
        "\(Jobs.resources(u.next.res)), next \(at)" + (u.more > 0 ? ", then \(u.more) more like it" : "")
    }

    private var warning: String {
        let what = u.next.state == "scheduled" ? "It won't run \(at)." : "It stops waiting and never runs."
        return u.more > 0 ? "\(what) Only this one is cancelled; the \(u.more) after it stay booked." : what
    }

    private func cancel() async {
        cancelling = true
        _ = await store.post(Jobs.cancelPath(u.next))
        cancelling = false
    }
}

// An agent the person set to run behind the others, and the way back to normal.
struct CapRow: View {
    @Environment(PhoneStore.self) private var store
    let cap: Jobs.Extra.Cap
    let done: () async -> Void
    @State private var busy = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                AgentName(who: store.who(cap.who), font: Typeface.callout.weight(.semibold), color: Palette.ink)
                Text(cap.prio == "idle" ? "Runs only when nothing else waits" : "Runs behind the others")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink2)
            }
            Spacer(minLength: 8)
            if store.level.canAct {
                Button(busy ? "Setting" : "Run normally") {
                    Task {
                        busy = true
                        if await store.post("/api/cap", [("agent", .string(cap.who)), ("prio", .string("off"))]) { await done() }
                        busy = false
                    }
                }
                .font(Typeface.footnote.weight(.semibold))
                .disabled(busy)
            }
        }
        .padding(14)
        .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
    }
}

// A handoff in the Jobs list: what, from whom, and whether someone took it.
struct HandoffRow: View {
    let h: PageBoard.Handoff

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(h.title).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
            Text(line).font(Typeface.footnote).foregroundStyle(h.state == "open" ? Palette.yellowInk : Palette.ink2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var line: String {
        if h.state == "taken", let taker = h.taker { return "From \(h.from). \(taker) took it." }
        return "From \(h.from), \(h.to.map { "for \($0)" } ?? "for any agent"). Not taken yet."
    }
}
