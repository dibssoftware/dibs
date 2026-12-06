import Foundation

// The sentence a message or question asks, apart from what comes before it, for every place that
// shows answer buttons under text it cuts short. An agent asking in its own words puts the ask last
// ("Rebuilt the parser... Want me to ship it? Yes or no."), and a row that shows the first lines cuts
// exactly that: w2, the owner on TestFlight, "it's giving me yes and no options but no questions".
// So those places show the context cut short and the ask whole, never buttons under nothing.
enum Ask {
    // Shorter than this, a last sentence ("Ship it?") doesn't stand alone: the one before comes too.
    static let alone = 24
    // A last paragraph up to this long is the ask whole: about four lines on a phone.
    static let paragraph = 320
    static let tags: Set<String> = ["yes or no?", "yes or no.", "yes or no", "(yes/no)", "y/n?"]

    // (context, ask): the ask is the text's last paragraph when that's short, else its last
    // sentence (the one before it too when the last is only a "Yes or no?" tag or too short to
    // stand alone); the context is everything before it, trimmed ("" when the ask is the whole
    // text). Markdown bold and code marks are dropped.
    static func split(_ text: String) -> (context: String, ask: String) {
        let plain = text.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
        var sentences: [(start: String.Index, text: String)] = []
        var start = plain.startIndex
        var cur = ""
        for i in plain.indices {
            let c = plain[i]
            cur.append(c)
            let next = plain.index(after: i)
            if c == "\n" || (".!?".contains(c) && (next == plain.endIndex || plain[next].isWhitespace)) {
                let t = cur.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { sentences.append((start, t)) }
                cur = ""
                start = next
            }
        }
        let rest = cur.trimmingCharacters(in: .whitespacesAndNewlines)
        if !rest.isEmpty { sentences.append((start, rest)) }
        guard !sentences.isEmpty else { return ("", text.trimmingCharacters(in: .whitespacesAndNewlines)) }
        // A short last paragraph is the ask whole ("GPU, your call: the plan is... $250 cap. Yes or
        // no?"), less a "Yes or no?" tag at its end.
        let written = plain[..<(plain.lastIndex(where: { !$0.isWhitespace }).map { plain.index(after: $0) } ?? plain.startIndex)]
        let para = written.range(of: "\n\n", options: .backwards)?.upperBound ?? plain.startIndex
        var mine = sentences.filter { $0.start >= para }
        if mine.count > 1, tags.contains(mine.last!.text.lowercased()) { mine.removeLast() }
        let whole = mine.map(\.text).joined(separator: " ")
        if let first = mine.first, whole.count <= paragraph {
            return (String(plain[..<first.start]).trimmingCharacters(in: .whitespacesAndNewlines), whole)
        }
        var last = sentences.removeLast()
        if tags.contains(last.text.lowercased()), let before = sentences.popLast() { last = before }
        var line = last.text
        if line.count < alone, let before = sentences.last, !before.text.hasSuffix(":") {
            line = before.text + " " + line
            last = (before.start, line)
            sentences.removeLast()
        }
        let context = String(plain[..<last.start]).trimmingCharacters(in: .whitespacesAndNewlines)
        return (context, line)
    }
}
