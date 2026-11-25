import SwiftUI

// What the Mac is running and who's in line, like the counter at a deli: running jobs, then
// each waiter with its number. A phone that can act opens a job to move, pause or stop it.
struct JobsView: View {
    @Environment(PhoneStore.self) private var store
    @State private var open: PageBoard.Job?

    var body: some View {
        let running = Jobs.running(store.board), waiting = Jobs.waiting(store.board)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                StatusBanners()
                if let hold = store.board?.hold, store.board?.halt == nil {
                    Banner(kind: .hold, text: "Nothing new starts right now: \(hold)")
                }
                if !running.isEmpty {
                    header("Running")
                    ForEach(running) { j in row(j) }
                }
                if !waiting.isEmpty {
                    header("In line")
                    ForEach(waiting) { j in row(j) }
                }
                if running.isEmpty && waiting.isEmpty && store.board != nil {
                    Text("Nothing is running. Jobs agents start through dibs show up here.")
                        .font(Typeface.body).foregroundStyle(Palette.ink2)
                        .padding(.top, 24).padding(.horizontal, 4)
                }
                if let handoffs = store.board?.handoffs, !handoffs.isEmpty {
                    header("Handed over")
                    ForEach(handoffs) { h in HandoffRow(h: h) }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable { await store.refreshNow() }
        .navigationTitle("Jobs")
        .toolbar { MacMenu() }
        .sheet(item: $open) { j in JobSheet(id: j.id) }
    }

    private func header(_ title: String) -> some View {
        Text(title)
            .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            .padding(.top, 10).padding(.horizontal, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func row(_ j: PageBoard.Job) -> some View {
        Button { open = j } label: { JobRow(job: j) }
            .buttonStyle(.plain)
    }
}

// One job: its place in line (or a bar for how it's doing) on a ticket stub, then what it's for.
private struct JobRow: View {
    @Environment(PhoneStore.self) private var store
    let job: PageBoard.Job

    var body: some View {
        HStack(spacing: 0) {
            stub
                .frame(width: 58)
                .frame(maxHeight: .infinity)
            Rectangle().fill(Palette.hairline).frame(width: 1).padding(.vertical, 10)
            VStack(alignment: .leading, spacing: 4) {
                Text(job.title)
                    .font(Typeface.headline).foregroundStyle(Palette.ink)
                    .lineLimit(2).multilineTextAlignment(.leading)
                AgentName(who: store.who(job.who), font: Typeface.footnote.weight(.semibold))
                Text(detail).font(Typeface.footnote).foregroundStyle(job.isPaused ? Palette.yellowInk : Palette.ink2)
                    .lineLimit(2)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            Spacer(minLength: 0)
        }
        .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(job.waiting ? "Number \(job.place ?? 0) in line" : job.isPaused ? "Paused" : "Running"): \(job.title). \(store.who(job.who).spoken). \(detail)")
        .accessibilityHint(store.level.canAct ? "Opens the job to move, pause or stop it" : "Opens the job")
    }

    @ViewBuilder
    private var stub: some View {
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

    private var detail: String {
        let what = Jobs.resources(job.res)
        if job.waiting {
            let wait = job.waitingFor.map { "waiting for \($0)" } ?? job.blocked ?? "in line"
            return "\(what), \(wait)"
        }
        if let paused = job.paused { return "\(what), \(paused)" }
        if let ends = job.ends { return "\(what), ends in \(ends)" }
        return what
    }
}

private struct HandoffRow: View {
    let h: PageBoard.Handoff

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(h.title).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
            Text(where_).font(Typeface.footnote).foregroundStyle(Palette.ink2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var where_: String {
        if h.state == "taken", let taker = h.taker { return "From \(h.from). \(taker) took it." }
        return "From \(h.from), \(h.to.map { "for \($0)" } ?? "for any agent"). Not taken yet."
    }
}

// A job's facts and, for a phone that can act, what it can do to it. Reads the job from the
// latest board, so it's never stale; a job that ended says so.
struct JobSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var busy: Jobs.Action?
    @State private var stopping = false
    @State private var done = 0

    private var job: PageBoard.Job? { store.board?.jobs.first { $0.id == id } }

    var body: some View {
        NavigationStack {
            ScrollView {
                if let j = job {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(j.title).font(Typeface.question).foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        if store.level.canAct { actions(j) } else {
                            Text("This phone can only look. To move, pause or stop jobs from it, run dibs pair --remote --allow-actions on your Mac and pair again.")
                                .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        }
                        facts(j)
                    }
                    .padding(20)
                } else {
                    Text("#\(id) ended or left the line.").font(Typeface.headline).foregroundStyle(Palette.ink2).padding(20)
                }
            }
            .background(Palette.canvas)
            .navigationTitle(job.map { $0.waiting ? "Number \($0.place ?? 0) in line" : $0.isPaused ? "Paused" : "Running" } ?? "Job")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .sensoryFeedback(.success, trigger: done)
    }

    private func facts(_ j: PageBoard.Job) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            fact("Agent", store.who(j.who).spoken)
            fact("Needs", Jobs.resources(j.res))
            if let cmd = j.cmd { fact("Command", cmd, mono: true) }
            if let p = j.project { fact("Folder", p) }
            if j.waiting, let w = j.waitingFor ?? j.blocked { fact("Waiting for", w) }
            if let s = j.startsAt, j.waiting { fact("Starts", "about \(Date(ms: s).formatted(date: .omitted, time: .shortened))") }
            if let s = j.started, !j.waiting { fact("Started", Date(ms: s).formatted(date: .omitted, time: .shortened)) }
            if let e = j.ends, !j.waiting { fact("Ends", "in \(e)") }
            if let p = j.paused { fact("Paused", p) }
            if j.prio != "normal" { fact("Priority", j.prio) }
        }
    }

    private func fact(_ k: String, _ v: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(k).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            Text(v).font(mono ? .system(.callout, design: .monospaced) : Typeface.callout).foregroundStyle(Palette.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func actions(_ j: PageBoard.Job) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            GlassEffectContainer(spacing: 8) {
                VStack(spacing: 8) {
                    ForEach(Jobs.actions(j).filter { $0 != .stop }, id: \.self) { a in
                        Button { Task { await run(a, j) } } label: {
                            HStack {
                                Text(a.title).font(Typeface.headline)
                                Spacer()
                                if busy == a { ProgressView() }
                            }
                            .frame(maxWidth: .infinity, minHeight: 34)
                        }
                        .buttonStyle(.glass)
                        .foregroundStyle(Palette.ink)
                        .disabled(busy != nil)
                    }
                }
            }
            Button(role: .destructive) { stopping = true } label: {
                Text(j.waiting ? "Take it out of line" : "Stop it").font(Typeface.headline).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            }
            .buttonStyle(.glass)
            .tint(Palette.accent)
            .disabled(busy != nil)
            .confirmationDialog(Jobs.stopTitle(j), isPresented: $stopping, titleVisibility: .visible) {
                Button(Jobs.stopButton(j), role: .destructive) { Task { await run(.stop, j) } }
            } message: {
                Text(Jobs.stopWarning(j))
            }
            Text("Each runs the same dibs command you would, and the history says this phone did it.")
                .font(Typeface.footnote).foregroundStyle(Palette.ink3)
        }
    }

    private func run(_ a: Jobs.Action, _ j: PageBoard.Job) async {
        busy = a
        let ok = await store.act(a, on: j)
        busy = nil
        if ok {
            done += 1
            if a == .stop { dismiss() }
        }
    }
}
