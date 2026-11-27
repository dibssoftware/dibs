import SwiftUI

// Mac > Queue: each resource's line, every job led by what it's for and whose it is, the resource
// a small dot and a word after. Runs booked for later and what finished today under it; file
// locks and agents set to run behind others fold under More. A phone that can act opens a job
// to move, pause or stop it.
struct JobsView: View {
    @Environment(PhoneStore.self) private var store
    @State private var open: PageBoard.Job?
    @State private var extra: Jobs.Extra?
    @State private var more = false

    var body: some View {
        let queues = Jobs.queues(store.board), locks = Jobs.locks(store.board), upcoming = Jobs.upcoming(store.board)
        let caps = (extra?.caps ?? []).compactMap(\.value)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                StatusBanners()
                if let line = summary { Text(line).font(Typeface.callout).foregroundStyle(Palette.ink2).padding(.horizontal, 4) }
                if !queues.isEmpty {
                    ForEach(queues) { q in QueueCard(queue: q) { open = $0 } }
                    let free = Jobs.free(store.board)
                    if !free.isEmpty { FreeLine(free: free).padding(.top, 2) }
                } else if store.board != nil {
                    Text("Nothing running.").font(Typeface.title).foregroundStyle(Palette.ink).padding(.top, 12).padding(.horizontal, 4)
                }
                if !upcoming.isEmpty {
                    SectionHead(title: "Later", count: upcoming.count)
                    ForEach(upcoming) { u in LaterRow(u: u) }
                }
                if let recent = store.board?.recent, !recent.isEmpty {
                    SectionHead(title: "Finished today", count: recent.count)
                    VStack(spacing: 0) {
                        ForEach(Array(recent.enumerated()), id: \.element.id) { i, r in
                            if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 40) }
                            NavigationLink(value: Route.run(r.id)) { RecentRow(r: r) }.buttonStyle(.plain)
                        }
                    }
                    .card()
                }
                if !locks.isEmpty || !caps.isEmpty {
                    Button { withAnimation(.snappy) { more.toggle() } } label: {
                        HStack {
                            Text("More").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                            Spacer()
                            Image(systemName: "chevron.right").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
                                .rotationEffect(.degrees(more ? 90 : 0))
                        }
                        .padding(.horizontal, 4).padding(.top, 12)
                        .frame(minHeight: 36)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
                if more && !locks.isEmpty {
                    SectionHead(title: "File locks", count: locks.count)
                    VStack(spacing: 0) {
                        ForEach(Array(locks.enumerated()), id: \.element.id) { i, j in
                            if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 48) }
                            Button { open = j } label: { LockRow(job: j) }.buttonStyle(.plain)
                        }
                    }
                    .card()
                }
                if more && !caps.isEmpty {
                    SectionHead(title: "Set to run behind others", count: caps.count)
                    ForEach(caps, id: \.who) { c in CapRow(cap: c) { await loadExtra() } }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .barRoom()
        .backdrop()
        .refreshable {
            await store.refreshNow()
            await loadExtra()
        }
        .task { await loadExtra() }
        #if DEBUG
        // DIBS_DEMO_JOB=<id>: that job's sheet open, for screenshots.
        .task {
            guard let id = ProcessInfo.processInfo.environment["DIBS_DEMO_JOB"].flatMap(Int.init) else { return }
            try? await Task.sleep(for: .seconds(1))
            open = store.board?.jobs.first { $0.id == id }
        }
        #endif
        .navigationTitle("Queue")
        .navigationBarTitleDisplayMode(.inline)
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
                Text(Outcome.sentence(r)).font(Typeface.callout).foregroundStyle(Palette.ink).lineLimit(2)
                Text("\(store.known(r.who)) · \(Span.ago(Date.now.timeIntervalSince(Date(ms: r.at))))")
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
                        lead(j)
                        why(j)
                        if store.level.canAct { actions(j) } else {
                            DoOnMac(text: "This phone can look but not move, pause or stop jobs.", command: "dibs pair --remote --allow-actions")
                        }
                        facts(j)
                    }
                    .padding(20)
                } else {
                    Text("#\(id) ended or left the line.").font(Typeface.headline).foregroundStyle(Palette.ink2).padding(20)
                }
            }
            .backdrop()
            .navigationTitle(job.map { $0.waiting ? "Number \($0.place ?? 0) in line" : $0.isPaused ? "Paused" : "Running" } ?? "Job")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .onAppear { Keyboard.dismiss() }
        .sensoryFeedback(.success, trigger: done)
        // Why it sits where it does (its moves) isn't in the poll: read once when the sheet opens.
        .task { detail = await store.read(Jobs.Extra.self, "/api/board?posts=0")?.detail(id) }
    }

    // What it's for, then whose work it is and what it's doing: the person thinks in agents.
    private func lead(_ j: PageBoard.Job) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(Jobs.purpose(j)).font(Typeface.question).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            (Text(store.known(j.who)).fontWeight(.semibold).foregroundStyle(Palette.ink2)
                + Text(" · \(Describe.line(j))").foregroundStyle(Palette.ink3))
                .font(Typeface.callout)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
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
            .background(j.waiting ? Palette.yellowWash : Palette.accentWash, in: .rect(cornerRadius: Look.radius, style: .continuous))
            .accessibilityElement(children: .combine)
        }
    }

    private func facts(_ j: PageBoard.Job) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            fact("Uses", Jobs.resources(j.res))
            if let p = j.project { fact("Folder", p) }
            if j.waiting, let q = j.queued { fact("In line since", Date(ms: q).formatted(date: .omitted, time: .shortened)) }
            if let s = j.started, !j.waiting { fact("Started", Date(ms: s).formatted(date: .omitted, time: .shortened)) }
            if let e = j.ends, !j.waiting { fact("Ends", "in \(e)") }
            if let p = j.paused { fact("Paused", p) }
            if j.prio != "normal" { fact("Priority", j.prio) }
            if let cmd = j.cmd { fact("Command", cmd, mono: true) }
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
            VStack(spacing: 8) {
                ForEach(Jobs.actions(j).filter { $0 != .stop }, id: \.self) { a in
                    Button { Task { await run(a, j) } } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(a.title).font(Typeface.headline)
                                Text(Jobs.effect(a, on: j)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                                    .multilineTextAlignment(.leading)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer()
                            if busy == a { ProgressView() }
                        }
                        .frame(maxWidth: .infinity, minHeight: 34)
                        .padding(.vertical, 2)
                    }
                    .buttonStyle(ActionRow())
                    .foregroundStyle(Palette.ink)
                    .disabled(busy != nil)
                }
            }
            Button(role: .destructive) { stopping = true } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(j.waiting ? "Take it out of line" : "Stop it").font(Typeface.headline).foregroundStyle(Palette.accent)
                    Text(Jobs.effect(.stop, on: j)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
                .padding(.vertical, 2)
            }
            .buttonStyle(ActionRow())
            .disabled(busy != nil)
            .confirmationDialog(Jobs.stopTitle(j), isPresented: $stopping, titleVisibility: .visible) {
                Button(Jobs.stopButton(j), role: .destructive) { Task { await run(.stop, j) } }
            } message: {
                Text(Jobs.stopWarning(j))
            }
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

// A job sheet's action: what it is over what it does, on a rounded card (a capsule can't hold two lines).
private struct ActionRow: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.hairline))
            .opacity(enabled ? 1 : 0.5)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
    }
}
