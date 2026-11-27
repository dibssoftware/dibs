import Foundation

// The person's messages sent from this phone, from the tap until the Mac's thread has them.
// A message shows the moment it's sent (Sending), then Delivered once the Mac took it, or Not
// sent with its words kept on the bubble to try again or edit. Nothing typed is ever dropped:
// a message leaves only when the Mac's thread has it, or the person edits or deletes it.
struct Outbox: Codable, Equatable {
    struct Message: Codable, Equatable, Identifiable {
        var id: String
        var to: String
        var text: String
        // When the person sent it, in ms, by this phone's clock.
        var at: Double
        var state: ChatItem.Outgoing
    }

    private(set) var messages: [Message] = []

    // The Mac's clock and the phone's can differ, so a message the thread has counts as this one
    // if it was written up to this long before the phone says it was sent.
    static let clockSlack: Double = 30_000

    @discardableResult
    mutating func add(to: String, text: String, at: Double, id: String = UUID().uuidString) -> Message {
        let m = Message(id: id, to: to, text: Self.words(text), at: at, state: .sending)
        messages.append(m)
        return m
    }

    mutating func delivered(_ id: String) { set(id, .delivered) }
    mutating func failed(_ id: String, why: String) { set(id, .failed(why)) }

    // Try a failed one again: Sending, in its place.
    mutating func retry(_ id: String) -> Message? {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return nil }
        messages[i].state = .sending
        return messages[i]
    }

    // Taken off the conversation (to edit its words, or deleted): its words come back.
    mutating func remove(_ id: String) -> String? {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return nil }
        return messages.remove(at: i).text
    }

    // The app was closed while some were still Sending: nobody knows if they went, so they read as
    // not sent, and the next read of the thread settles the ones that did.
    mutating func reopened() {
        for i in messages.indices where messages[i].state == .sending {
            messages[i].state = .failed("The app closed before your Mac answered. It may have gone through.")
        }
    }

    // Drops each message the Mac's thread now has: one of the person's with the same words,
    // written no earlier than it was sent (less the clock slack). Each thread message settles at
    // most one, so "Yes" sent twice stays twice until both arrive.
    mutating func settle(_ to: String, thread items: [ChatItem]) {
        var theirs = items.filter { $0.kind == .mine && $0.outgoing == nil }.sorted { $0.at < $1.at }
        messages.removeAll { m in
            guard m.to == to else { return false }
            let words = Self.words(m.text)
            guard let i = theirs.firstIndex(where: { $0.at >= m.at - Self.clockSlack && Self.words($0.text) == words }) else { return false }
            theirs.remove(at: i)
            return true
        }
    }

    // The conversation as the person sees it: the thread, then what this phone sent that the
    // thread doesn't have yet, at the time it was sent.
    func conversation(_ to: String, agent: String, thread items: [ChatItem]) -> [ChatItem] {
        let mine = messages.filter { $0.to == to }.map { m in
            var item = ChatItem(id: "\(to)-out-\(m.id)", kind: .mine, at: max(m.at, items.last?.at ?? 0), to: to, agent: agent, label: nil, text: m.text)
            item.outgoing = m.state
            item.messageId = m.id
            item.shortDelivery = Self.status(m.state)
            return item
        }
        return items + mine
    }

    // Under the bubble, in a word or two.
    static func status(_ s: ChatItem.Outgoing) -> String {
        switch s {
        case .sending: "Sending"
        case .delivered: "Delivered"
        case .failed: "Not sent"
        }
    }

    private static func words(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    private mutating func set(_ id: String, _ s: ChatItem.Outgoing) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        messages[i].state = s
    }
}
