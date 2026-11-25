import SwiftUI

// What agents say they're working on, in their own words (`dibs progress`), one card per
// task: open ones first, late and blocked on top, then what finished in the past day.
struct ProgressPart: View {
    let data: ActivityData

    var body: some View {
        if let posts = data.posts {
            let now = Date.now
            let (open, closed) = Activity.tasks(posts, now: now)
            if open.isEmpty && closed.isEmpty {
                ActivityQuiet(title: "No progress posted today",
                              detail: "Agents post here as they work, with what they just did and when they expect to finish.")
            }
            if !open.isEmpty {
                ActivityHeader(title: open.count == 1 ? "1 open task" : "\(open.count) open tasks")
                ForEach(open) { t in TaskCard(task: t, now: now) }
            }
            if !closed.isEmpty {
                ActivityHeader(title: "Finished")
                ForEach(closed) { t in TaskCard(task: t, now: now) }
            }
        } else if data.failed.contains(.progress) {
            ActivityQuiet(title: "Couldn't read the progress posts", detail: "Pull down to try again.")
        } else {
            ActivityLoading()
        }
    }
}

// One task: who, what state, the latest word, and the earlier posts folded underneath.
private struct TaskCard: View {
    @Environment(PhoneStore.self) private var store
    let task: ProgressTask
    let now: Date
    @State private var earlier = false

    var body: some View {
        let state = Activity.state(task, now: now)
        VStack(alignment: .leading, spacing: 6) {
            HeadLine {
                AgentName(who: store.who(task.who))
            } trail: {
                Text(Span.ago(now.timeIntervalSince(task.last)))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                // A finished task reads finished: a check, not the empty ring an open one would wear.
                if state == .done {
                    Image(systemName: "checkmark.circle.fill").font(Typeface.footnote).foregroundStyle(Palette.working)
                        .accessibilityHidden(true)
                } else {
                    Circle().fill(color(state)).frame(width: 8, height: 8)
                        .overlay(Circle().stroke(Palette.ink3.opacity(state == .expired ? 0.6 : 0), lineWidth: 1))
                        .accessibilityHidden(true)
                }
                Text(task.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
            }
            if let place = Activity.place(task) {
                Text(place).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(task.text)
                .font(Typeface.callout)
                .foregroundStyle(state == .done || state == .expired ? Palette.ink2 : Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let when = task.when(now: now) {
                Text(when).font(Typeface.footnote.weight(state == .late || state == .blocked ? .semibold : .regular))
                    .foregroundStyle(state == .late ? Palette.yellowInk : state == .blocked ? Palette.accent : Palette.ink2)
            }
            if task.posts.count > 1 { olderPosts }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private var olderPosts: some View {
        DisclosureGroup(isExpanded: $earlier) {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(task.posts.dropFirst()) { p in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Date(ms: p.at).formatted(date: .omitted, time: .shortened))
                            .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        Text(p.text).font(Typeface.callout).foregroundStyle(Palette.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 8)
        } label: {
            Text(task.posts.count == 2 ? "1 earlier post" : "\(task.posts.count - 1) earlier posts")
                .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
        }
        .tint(Palette.ink2)
        .padding(.top, 2)
    }

    private func color(_ s: Activity.TaskState) -> Color {
        switch s {
        case .doing: Palette.working
        case .late: Palette.yellow
        case .blocked: Palette.accent
        case .done, .expired: .clear
        }
    }
}
