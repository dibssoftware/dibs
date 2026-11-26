import SwiftUI

// An agent's jobs on the Mac right now, each opening the job sheet.
struct AgentJobs: View {
    @Environment(PhoneStore.self) private var store
    let thread: AgentThread
    @State private var open: PageBoard.Job?

    var body: some View {
        let jobs = Describe.myJobs(thread, board: store.board)
        if !jobs.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(jobs.enumerated()), id: \.element.id) { i, j in
                    if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1) }
                    Button { open = j } label: { row(j) }.buttonStyle(.plain)
                }
            }
            .padding(.top, 2)
            .sheet(item: $open) { j in JobSheet(id: j.id) }
        }
    }

    private func row(_ j: PageBoard.Job) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Circle().fill(ResTint.of(j.res.first ?? "")).frame(width: 7, height: 7).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(Describe.line(j)).font(Typeface.footnote.weight(.semibold)).foregroundStyle(j.isPaused ? Palette.yellowInk : Palette.ink)
                if let p = j.purpose { Text(p).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(2) }
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(Typeface.label).foregroundStyle(Palette.ink3).accessibilityHidden(true)
        }
        .padding(.vertical, 8)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the job")
    }
}

// What the agent posted with dibs progress today, newest first: the steps behind its task line.
struct AgentPosts: View {
    @Environment(PhoneStore.self) private var store
    let thread: AgentThread
    @State private var posts: [ProgressPost] = []
    @State private var all = false

    // A few show at once; the rest wait behind Show all, so the conversation stays in reach.
    private static let shown = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !posts.isEmpty {
                HStack(alignment: .firstTextBaseline) {
                    Text("PROGRESS").font(Typeface.label).tracking(0.5).foregroundStyle(Palette.ink3)
                    Spacer()
                    if posts.count > Self.shown {
                        Button(all ? "Show less" : "Show all \(posts.count)") { withAnimation(.snappy) { all.toggle() } }
                            .font(Typeface.footnote.weight(.semibold))
                    }
                }
                ForEach(all ? posts : Array(posts.prefix(Self.shown))) { p in row(p) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(posts.isEmpty ? 0 : 16)
        .background(posts.isEmpty ? Color.clear : Palette.surface, in: .rect(cornerRadius: Look.radius, style: .continuous))
        // Again whenever its task moves on, so a new post shows without a pull.
        .task(id: thread.task?.at) { await load() }
    }

    private func row(_ p: ProgressPost) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(p.at > 0 ? Date(ms: p.at).formatted(date: .omitted, time: .shortened) : "")
                .font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink3)
                .frame(minWidth: 58, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                if let task = p.task {
                    Text(task + (p.state == "doing" ? "" : ", \(p.state)"))
                        .font(Typeface.label).tracking(0.3).textCase(.uppercase)
                        .foregroundStyle(p.state == "blocked" ? Palette.accent : p.state == "done" ? Palette.working : Palette.ink2)
                }
                Text(p.text).font(Typeface.footnote).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        // One post this app can't read doesn't cost the rest.
        guard let list = await store.read([Lenient<ProgressPost>].self, "/api/posts") else { return }
        posts = Describe.posts(thread, list.compactMap(\.value))
    }
}
