import Foundation
import Testing

// The notification extension's half of notifications (Notify/PushBox.swift) against boxes the
// Mac's own code sealed (src/push.mjs, by make-push-vectors.mjs): each opens with this phone's key
// to exactly what the Mac said, and opens for nobody else.

struct PushVectors: Decodable {
    struct Box: Decodable {
        struct Note: Decodable {
            var kind, title, body: String
            var q, thread: String?
            var options: [String]?
        }
        var box: String
        var note: Note
    }
    var key, mid, did: String
    var boxes: [Box]

    static func load() throws -> PushVectors {
        let url = try #require(Bundle(for: Token.self).url(forResource: "push-vectors", withExtension: "json"))
        return try JSONDecoder().decode(PushVectors.self, from: Data(contentsOf: url))
    }
}

struct PushBoxTests {
    @Test func opensWhatTheMacSealed() throws {
        let v = try PushVectors.load()
        let key = try #require(PushBox.unb64u(v.key))
        #expect(v.boxes.count == 3)
        for b in v.boxes {
            let n = try PushBox.open(b.box, key: key, mid: v.mid, did: v.did)
            #expect(n.kind == b.note.kind)
            #expect(n.title == b.note.title)
            #expect(n.body == b.note.body)
            #expect(n.q == b.note.q)
            #expect(n.thread == b.note.thread)
            #expect(n.options == b.note.options)
        }
    }

    @Test func opensForNobodyElse() throws {
        let v = try PushVectors.load()
        let key = try #require(PushBox.unb64u(v.key))
        let box = v.boxes[0].box
        #expect(throws: (any Error).self) { try PushBox.open(box, key: Data(repeating: 8, count: 32), mid: v.mid, did: v.did) }
        #expect(throws: (any Error).self) { try PushBox.open(box, key: key, mid: v.mid, did: "AAAAAAAAAAAAAAAAAAAAAA") }
        #expect(throws: (any Error).self) { try PushBox.open(box, key: key, mid: "AAAAAAAAAAAAAAAAAAAAAA", did: v.did) }
        var bytes = try #require(PushBox.unb64u(box))
        bytes[20] ^= 1
        #expect(throws: (any Error).self) { try PushBox.open(PushBox.b64u(bytes), key: key, mid: v.mid, did: v.did) }
    }

    @Test func targetCarriesWhereToGoAndThePickedChoice() throws {
        let info: [AnyHashable: Any] = ["m": "mac1", "q": "12", "thread": "web-app", "options": ["yes", "no"]]
        let t = try #require(PushTarget(info, action: "opt.1"))
        #expect(t.question == "12")
        #expect(t.pick == "no")
        #expect(PushTarget(info, action: "com.apple.UNNotificationDefaultActionIdentifier")?.pick == nil)
        #expect(PushTarget(["q": "1"], action: "opt.0") == nil)
    }
}
