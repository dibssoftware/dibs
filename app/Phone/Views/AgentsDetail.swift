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
