import Foundation
import Testing

// The Mac tab's rules: what it says about the machine, which alerts it shows, the hold, the
// other machines, the hours and the signed-in devices, from the JSON the page's reads send.
@Suite("Mac tab")
struct MacInfoTests {
    static func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T {
        try! JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    static let gb = 1_073_741_824.0

    @Test func aHealthyMacHasNothingToSayAndAFullOneSaysWhatHoldsWorkBack() {
        let fine = MacInfo.Reading(memFree: 40, diskFree: 80 * Self.gb, swapUsed: 0, load: 3, cores: 10)
        #expect(MacInfo.problems(fine, limits: nil, maxLoad: 12).isEmpty)

        let bad = MacInfo.Reading(memFree: 9, diskFree: 3 * Self.gb, swapUsed: 6 * Self.gb, load: 15, cores: 10)
        let said = MacInfo.problems(bad, limits: nil, maxLoad: 12)
        #expect(said.count == 4)
        #expect(said[0].hasPrefix("The disk is almost full: 3.0 GB left"))
        #expect(said[1] == "Memory is low: 9% free. New jobs wait until more frees up.")
        let gauges = MacInfo.gauges(bad, limits: nil, maxLoad: 12)
        #expect(gauges.map(\.name) == ["Memory", "Disk", "Processor"] && gauges.allSatisfy(\.bad))
        #expect(gauges[2].value == "Overloaded" && gauges[1].note == "New jobs wait until 5.0 GB is free")
        #expect(MacInfo.gauges(fine, limits: nil, maxLoad: 12).allSatisfy { $0.note == nil }, "a number that's fine needs no explaining")
    }

    @Test func theDiskFloorComesFromTheLimitsLineWhenItNamesOne() {
        let limits = "memory 2 GB of 8 GB taken (6 GB left); disk 12 GB free (floor 20 GB); swap 0 GB, steady"
        #expect(MacInfo.diskFloor(limits) == 20 * Self.gb)
        #expect(MacInfo.diskFloor(nil) == MacInfo.diskFloor)
        let m = MacInfo.Reading(diskFree: 12 * Self.gb)
        #expect(MacInfo.problems(m, limits: limits, maxLoad: nil).count == 1)
        #expect(MacInfo.problems(m, limits: nil, maxLoad: nil).isEmpty)
    }

    @Test func theBoardDecodesTheReadingAlertsAndCapsAndSkipsWhatItCantRead() {
        let b = Self.decode(MacInfo.Board.self, """
        {"name": "Studio", "machine": {"memFree": 20, "diskFree": 1000, "swapUsed": null, "load": 2.5, "cores": 8}, "hold": "",
         "caps": [{"who": "api", "prio": "idle", "by": "the person"}, {"broken": true}],
         "alerts": [{"id": "a", "cause": "wait", "level": "warn", "title": "Waiting", "fix": "Wait", "since": 5}, {"id": 3}]}
        """)
        #expect(b.machine.load == 2.5 && b.machine.swapUsed == nil)
        #expect(b.hold == nil)
        #expect(b.alerts.map(\.id) == ["a"])
        #expect(b.caps.map(\.line) == ["Runs only when nothing else is waiting, set by you."])
    }

    @Test func openAlertsComeWorstFirstAndFixedOrDismissedOnesFoldAway() {
        let b = Self.decode(MacInfo.Board.self, """
        {"alerts": [
          {"id": "note", "cause": "ended", "level": "note", "title": "Failed", "fix": "Look", "since": 300},
          {"id": "urgent", "cause": "memory", "level": "urgent", "title": "Memory", "fix": "Close", "since": 100},
          {"id": "hidden", "cause": "idle", "level": "warn", "title": "Idle", "fix": "Stop", "since": 200, "dismissed": true},
          {"id": "fixed", "cause": "disk", "level": "warn", "title": "Disk", "fix": "Free", "since": 50, "resolvedAt": 400}]}
        """)
        #expect(MacInfo.openAlerts(b.alerts).map(\.id) == ["urgent", "note"])
        #expect(MacInfo.pastAlerts(b.alerts).map(\.id) == ["fixed", "hidden"])
        #expect(MacInfo.pastLine(b.alerts.first { $0.id == "hidden" }!).hasPrefix("Hidden"))
    }

    // src/trouble.mjs, 0.0.206: one entry for each cause, worded for the person.
    @Test func aMacThatSendsThePersonsListIsShownByItAndNotByItsAlerts() {
        let b = Self.decode(MacInfo.Board.self, """
        {"alerts": [{"id": "disk", "cause": "disk", "level": "urgent", "title": "Free disk is 4.9 GB, and dibs keeps 5.0 GB free", "fix": "Free disk", "since": 5}],
         "trouble": [
          {"id": "disk", "is": "disk", "level": "urgent", "title": "This computer is almost full", "line": "4.9 GB left.", "since": 5, "who": null, "job": null,
           "jobs": [{"who": "ios", "what": "ship 1"}, {"who": "ios", "what": "ship 2"}, {"who": "api", "what": "build"}, {"who": "api", "what": "tests"}], "ids": ["disk", "wait:#4"]},
          {"id": "idle:#7", "is": "idle", "level": "warn", "title": "api's job looks stuck", "line": "Stop it.", "since": 9, "who": "api", "job": 7, "ids": ["idle:#7"]},
          {"id": 3}]}
        """)
        #expect(b.alerts.map(\.title) == ["This computer is almost full", "api's job looks stuck"])
        #expect(b.alerts[0].detail == "ship 1\nship 2\nbuild\nAnd 1 more")
        #expect(b.alerts[0].kind == .disk && b.alerts[1].kind == .idle)
        #expect(JS.object(b.alerts[0].dismissal).text == #"{"id":"disk","ids":["disk","wait:#4"]}"#)
        #expect(AlertFix.action(b.alerts[1].run)?.job == 7)
        #expect(MacInfo.openAlerts(b.alerts).count == 2 && b.told)
    }

    @Test func aHoldUntilLiftedNeedsAReasonAndATimedOneDoesNot() {
        #expect(!MacInfo.canHold(.lifted, reason: "  "))
        #expect(MacInfo.canHold(.lifted, reason: "Swapping the disk"))
        #expect(MacInfo.canHold(.ten, reason: ""))
        #expect(MacInfo.HoldFor.allCases.map(\.span) == ["10m", "30m", "1h", nil])
    }

    @Test func otherMachinesLeaveThisOneOutAndSayWhetherEachIsUpAndWhatItRuns() {
        let m = Self.decode(MacInfo.Machines.self, """
        {"maxLoad": 14, "group": {"coordinator": "http://c:7420", "me": "here", "machines": [
          {"name": "here", "board": {"held": []}},
          {"name": "vm", "ondemand": {"state": "asleep"}},
          {"name": "mini", "load": 3.3, "cores": 10, "memFree": 40.4, "board": {"held": [{"res": ["xcode-build"], "who": "ios", "purpose": "Archive"}, {"res": ["test"], "who": "api"}]}},
          {"name": "gone", "lost": true, "age": 600000},
          {"name": "old"}]}}
        """)
        #expect(m.others.map(\.name) == ["gone", "mini", "old", "vm"])
        let by = Dictionary(uniqueKeysWithValues: m.others.map { ($0.name, $0) })
        #expect(MacInfo.state(by["mini"]!).text == "2 running")
        #expect(MacInfo.running(by["mini"]!) == ["ios: Archive", "api: \(Jobs.resources(["test"]))"])
        #expect(MacInfo.reading(by["mini"]!) == "load 3.3 on 10 cores, 40% memory free")
        #expect(MacInfo.state(by["gone"]!).text == "Not reporting for 10 min")
        #expect(MacInfo.state(by["vm"]!).text == "Asleep. A job sent there wakes it.")
        #expect(MacInfo.state(by["old"]!).state == .off)
        #expect(Self.decode(MacInfo.Machines.self, #"{"group": null}"#).others.isEmpty)
    }

    @Test func workingHoursGoToTheMacAsHHMMAndReadBackOnThePhone() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let from = MacInfo.date("8:30", calendar: cal)!, to = MacInfo.date("23:05", calendar: cal)!
        #expect(MacInfo.hours(from: from, to: to, calendar: cal) == "08:30-23:05")
        #expect(MacInfo.date("noon") == nil)
        #expect(MacInfo.hoursLine(nil).hasPrefix("Off"))
        let s = Self.decode(MacInfo.Settings.self, #"{"pace": {"broken": 1}, "hours": {"start": "09:00", "end": "17:00"}, "hook": null}"#)
        #expect(s.pace == nil && s.hook == nil)
        #expect(s.hours == MacInfo.Hours(start: "09:00", end: "17:00"))
    }

    @Test func devicesNameEachOneSayWhatItMayDoAndMarkThisPhoneFirst() {
        let list = Self.decode([MacInfo.Device].self, """
        [{"id": "9c1d2e3f", "what": "web page", "at": 50},
         {"id": "3fa81c02", "what": "remote: Safari on iPad, can act", "at": 10, "seen": 900, "remote": true, "act": true},
         {"id": "ab12cd34", "what": "remote: dibs app on iPhone, can talk", "at": 5, "seen": 100, "remote": true, "act": true, "talk": true}]
        """)
        let did = "ab12cd34ef567890"
        let sorted = MacInfo.devices(list, did: did)
        #expect(sorted.map(\.id) == ["ab12cd34", "3fa81c02", "9c1d2e3f"])
        #expect(sorted.map(\.name) == ["dibs app on iPhone", "Safari on iPad", "This Mac's dibs page"])
        #expect(sorted.map(\.level) == ["Answers, messages and changes jobs", "Changes jobs", "Signed in on the Mac"])
        #expect(MacInfo.isThisPhone(sorted[0], did: did))
        #expect(!MacInfo.isThisPhone(sorted[1], did: did))
        #expect(MacInfo.lastSeen(sorted[1], now: Date(ms: 900 + 120_000)) == "Seen 2m ago")
    }

    // The Mac's own words for each level (level in src/relay.mjs): the name ends at the last comma.
    @Test func aDeviceKeepsItsNameWhateverTheMacSaysItMayDo() {
        let list = Self.decode([MacInfo.Device].self, """
        [{"id": "1", "what": "remote: Sam's iPhone, work, can talk (Face ID each time) but not act", "remote": true, "act": false, "talk": true},
         {"id": "2", "what": "remote: Sam's iPhone, can act (no Face ID) and talk (Face ID each time)", "remote": true, "act": true, "talk": true},
         {"id": "3", "what": "remote: Safari on iPad, look only", "remote": true, "act": false, "talk": false}]
        """)
        #expect(list.map(\.name) == ["Sam's iPhone, work", "Sam's iPhone", "Safari on iPad"])
        #expect(list.map(\.level) == ["Answers and messages", "Answers, messages and changes jobs", "Looks only"])
    }
}
