import Foundation

// Layout and keyboard rules the iPad shell follows, kept apart so the tests can pin them.
enum Layout {
    // At this width and wider (an iPad held sideways, a big Stage Manager window) the conversation
    // gets the agent's details as a column on the right.
    static let inspectorMin: Double = 1180

    static func showsInspector(width: Double) -> Bool { width >= inspectorMin }

    // ↑ ↓ J K through a list: the next or previous row, staying at the ends; from no pick, the first.
    static func move(_ pick: String?, by step: Int, in ids: [String]) -> String? {
        guard !ids.isEmpty else { return nil }
        guard let pick, let i = ids.firstIndex(of: pick) else { return ids.first }
        return ids[min(max(i + step, 0), ids.count - 1)]
    }

    // How a message's pictures sit (4.2): one at its own shape, 2 to 4 in a two-column grid, more
    // as four tiles with "+N" on the last.
    static func grid(_ count: Int) -> (shown: Int, more: Int) {
        count <= 4 ? (count, 0) : (4, count - 4)
    }

    // An image at its own shape, at most 260 points wide and at most half again as tall as it is
    // wide, so a tall phone screenshot still fits on a screen (cropped from the top).
    static func picture(width w: Double, height h: Double, max: Double = 260) -> (Double, Double) {
        guard w > 0, h > 0 else { return (max, max * 0.75) }
        let width = min(max, w)
        let height = min(width * h / w, width * 1.5)
        return (width, height)
    }
}
