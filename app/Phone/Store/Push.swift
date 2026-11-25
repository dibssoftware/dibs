import Foundation

// v1 has no push notifications: the app reads only while it's open (PhoneStore.poll).
// This is where push goes in. What it takes:
//
// - An APNs key (.p8, its key id and the team id) from the owner's Apple Developer
//   account, kept as a secret of the relay Worker, and the Push Notifications
//   capability on cc.dibs.phone (an aps-environment entitlement, so a signed build).
// - The relay learning a device token per paired phone. The Mac would send it with the
//   token hashes it already syncs ({t: "tokens"}), so the relay still never sees which
//   Mac a phone belongs to beyond what it sees today.
// - The Mac telling the relay "wake <token hash>" when a one-way question or a note for
//   the person arrives (src/talk.mjs, src/questions.mjs). The push carries no text, only
//   content-available and a count: the words stay end to end, and the app fetches them
//   through the session when it wakes.
// - Here: register for remote notifications after the first pairing, hand the token to
//   the Mac through a talk-level call (POST /api/push, signed like the others), and on a
//   push call `wake(store)`. A notification the phone shows itself would need a
//   Notification Service Extension that can open a session, which is v2.
enum Push {
    static let enabled = false

    @MainActor
    static func wake(_ store: PhoneStore) async {
        await store.refreshNow()
    }
}
