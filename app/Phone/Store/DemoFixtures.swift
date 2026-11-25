#if DEBUG
import Foundation

// Demo answers for the reads the screens make on their own (PhoneStore.read): each feature's
// fixtures live in its own file, so the screenshots show every screen filled in.
extension Demo {
    static func fixture(_ path: String) -> String? {
        real(path) ?? (realDir != nil ? nil : activityFixture(path) ?? macFixture(path) ?? inboxFixture(path))
    }
}
#endif
