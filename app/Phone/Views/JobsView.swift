import SwiftUI

// What the Mac is doing, by resource, like the counter at a deli: who has the simulator, the
// builds, the tests, who's next, and what's free. Then file locks, runs booked for later,
// handoffs and what finished today. A phone that can act opens a job to move, pause or stop it.
struct JobsView: View {
    @Environment(PhoneStore.self) private var store
    @State private var open: PageBoard.Job?
    @State private var extra: Jobs.Extra?

    var body: some View {
        let queues = Jobs.queues(store.board), locks = Jobs.locks(store.board), upcoming = Jobs.upcoming(store.board)
        let caps = (extra?.caps ?? []).compactMap(\.value)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                StatusBanners()
                if let hold = store.board?.hold, store.board?.halt == nil {
                    Banner(kind: .hold, text: "Nothing new starts right now: \(hold)")
                }
                if let line = summary { Text(line).font(Typeface.callout).foregroundStyle(Palette.ink2).padding(.horizontal, 4) }
                if !queues.isEmpty {
                    ForEach(queues) { q in QueueCard(queue: q) { open = $0 } }
                    let free = Jobs.free(store.board)
                    if !free.isEmpty { FreeLine(free: free).padding(.top, 2) }
                } else if store.board != nil {
                    idle
                }
                if !locks.isEmpty {
                    SectionHead(title: "File locks", count: locks.count)
                    VStack(spacing: 0) {
                        ForEach(Array(locks.enumerated()), id: \.element.id) { i, j in
                            if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 48) }
                            Button { open = j } label: { LockRow(job: j) }.buttonStyle(.plain)
                        }
                    }
                    .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                }
                if !caps.isEmpty {
                    SectionHead(title: "Set to run behind others", count: caps.count)
                    ForEach(caps, id: \.who) { c in CapRow(cap: c) { await loadExtra() } }
                }
                if !upcoming.isEmpty {
                    SectionHead(title: "Coming up", count: upcoming.count)
                    ForEach(upcoming) { u in LaterRow(u: u) }
                }
                if let handoffs = store.board?.handoffs, !handoffs.isEmpty {
                    SectionHead(title: "Handed over", count: handoffs.count)
                    ForEach(handoffs) { h in HandoffRow(h: h) }
                }
                if let recent = store.board?.recent, !recent.isEmpty {
                    SectionHead(title: "Finished today", count: recent.count)
                    VStack(spacing: 0) {
                        ForEach(Array(recent.enumerated()), id: \.element.id) { i, r in
                            if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 40) }
                            RecentRow(r: r)
                        }
                    }
                    .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable {
            await store.refreshNow()
            await loadExtra()
        }
        .task { await loadExtra() }
        .navigationTitle("Jobs")
        .toolbar { MacMenu() }
        .sheet(item: $open) { j in JobSheet(id: j.id) }
    }

    // "2 running, 1 paused, 2 waiting": the whole Mac in one line.
    private var summary: String? {
        let runs = (store.board?.jobs ?? []).filter { !Jobs.isLock($0) }
        guard !runs.isEmpty else { return nil }
        let running = runs.filter { $0.state == "running" }.count, paused = runs.filter(\.isPaused).count, waiting = runs.filter(\.waiting).count
        var parts = ["\(running) running"]
        if paused > 0 { parts.append("\(paused) paused") }
        parts.append(waiting == 0 ? "nobody waiting" : "\(waiting) waiting")
        return parts.joined(separator: ", ") + "."
    }

    private var idle: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Nothing running right now").font(Typeface.title).foregroundStyle(Palette.ink)
            Text("Every simulator, build, test and deploy slot on \(store.board?.name ?? "the Mac") is free. When an agent starts one through dibs, it shows here with how long it's taken.")
                .font(Typeface.callout).foregroundStyle(Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 12).padding(.horizontal, 4)
    }

    // What the board says that the poll leaves out (who's set to run behind), read when the tab opens.
    private func loadExtra() async {
        extra = await store.read(Jobs.Extra.self, "/api/board?posts=0")
    }
}

// A run that ended today: a check or a cross, what it was for, whose, and how it went.
private struct RecentRow: View {
    @Environment(PhoneStore.self) private var store
    let r: PageBoard.Recent

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: r.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(r.ok ? Palette.working : Palette.accent)
                .padding(.top, 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(r.purpose ?? Jobs.resources(r.res)).font(Typeface.callout).foregroundStyle(Palette.ink).lineLimit(2)
                Text("\(store.who(r.who).spoken) · \(Jobs.ended(r)) · \(Span.ago(Date.now.timeIntervalSince(Date(ms: r.at))))")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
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
    @State private var detail: Jobs.Extra.Detail?

    private var job: PageBoard.Job? { store.board?.jobs.first { $0.id == id } }

    var body: some View {
        NavigationStack {
            ScrollView {
                if let j = job {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(j.title).font(Typeface.question).foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        why(j)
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
        // Why it sits where it does (its moves) isn't in the poll: read once when the sheet opens.
        .task { detail = await store.read(Jobs.Extra.self, "/api/board?posts=0")?.detail(id) }
    }

    // Why it waits, or that a running one has gone quiet, before anything else.
    @ViewBuilder private func why(_ j: PageBoard.Job) -> some View {
        let lines = j.waiting ? Jobs.whyWaiting(j, detail) : Jobs.quiet(detail).map { [$0] } ?? []
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(j.waiting ? "WHY IT WAITS" : "LOOKS STUCK").font(Typeface.label).tracking(0.5)
                    .foregroundStyle(j.waiting ? Palette.yellowInk : Palette.accent)
                ForEach(lines, id: \.self) { l in
                    Text(l).font(Typeface.callout).foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(j.waiting ? Palette.yellowWash : Palette.accentWash, in: .rect(cornerRadius: 14, style: .continuous))
            .accessibilityElement(children: .combine)
        }
    }

    private func facts(_ j: PageBoard.Job) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            fact("Agent", store.who(j.who).spoken)
            fact("Needs", Jobs.resources(j.res))
            if let cmd = j.cmd { fact("Command", cmd, mono: true) }
            if let p = j.project { fact("Folder", p) }
            if j.waiting, let q = j.queued { fact("In line since", Date(ms: q).formatted(date: .omitted, time: .shortened)) }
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
