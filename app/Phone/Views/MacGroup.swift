import SwiftUI

// The other machines in this Mac's group: whether each is up, how loaded, and what it runs.
struct MacGroup: View {
    let machines: MacInfo.Machines?

    var body: some View {
        if let m = machines {
            MacHeader(title: "Other machines")
            MacCard {
                if let g = m.group {
                    if let error = g.error {
                        Text("Can't reach the coordinator.").font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                        MacNote("\(error). This Mac keeps its own line meanwhile.")
                    } else if m.others.isEmpty {
                        Text("No other machine has joined yet.").font(Typeface.callout).foregroundStyle(Palette.ink)
                        MacNote("Machines join from the Mac running the coordinator: dibs pair --machine.")
                    } else {
                        ForEach(Array(m.others.enumerated()), id: \.element.id) { i, p in
                            if i > 0 { MacRule() }
                            MacPeerRow(p: p)
                        }
                    }
                } else {
                    Text("This Mac works alone.").font(Typeface.callout).foregroundStyle(Palette.ink)
                    MacNote("To share work with other machines, run dibs service install serve on it.")
                }
            }
        }
    }
}

private struct MacPeerRow: View {
    let p: MacInfo.Peer

    var body: some View {
        let s = MacInfo.state(p)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle().fill(color(s.state)).frame(width: 8, height: 8).accessibilityHidden(true)
                Text(p.name).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(1)
            }
            Text(s.text).font(Typeface.callout).foregroundStyle(s.state == .trouble ? Palette.accent : Palette.ink2)
            let reading = MacInfo.reading(p)
            if !reading.isEmpty { MacNote(reading, color: Palette.ink3) }
            ForEach(MacInfo.running(p), id: \.self) { line in
                Text(line).font(Typeface.footnote).foregroundStyle(Palette.ink).lineLimit(2)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private func color(_ s: MacInfo.PeerState) -> Color {
        switch s {
        case .running: Palette.working
        case .free: Palette.ink3
        case .off: Palette.sunken
        case .trouble: Palette.accent
        }
    }
}
