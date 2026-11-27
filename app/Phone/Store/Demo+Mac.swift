#if DEBUG
import Foundation

// The Mac tab's reads in the demo: the machine reading and alerts, a group of three machines,
// the settings, and the devices signed in, so its screenshots show every section filled in.
extension Demo {
    static func macFixture(_ path: String) -> String? {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        let ago = { (minutes: Double) in now - Int(minutes * 60_000) }
        let gb = { (g: Double) in Int(g * 1_073_741_824) }
        switch path {
        case "/api/board?posts=0":
            return """
            {"name": "Studio Mac", "machine": {"memFree": 22, "diskFree": \(gb(38.4)), "swapUsed": \(gb(1.2)), "load": 7.8, "cores": 12},
             "limits": "memory 18 GB of 48 GB taken (30 GB left), 14 GB free or reclaimable on the machine; disk 38 GB free (floor 5 GB); swap 1.2 GB, steady",
             "hold": "",
             "caps": [{"who": "api-server", "prio": "low", "by": "the person"}],
             "alerts": [
              {"id": "wait:sim", "cause": "wait", "level": "warn", "title": "web-app has waited 14 min for the simulator",
               "why": "ios-release's archive holds it and runs long.", "fix": "Let web-app go first, or wait about 4 min.", "job": 4818, "run": "dibs boost 4818 urgent -m \\"why\\"", "since": \(ago(14)), "dismissed": false},
              {"id": "ended:4803", "cause": "ended", "level": "note", "title": "Full test suite on main failed",
               "why": "web-app/tests's run exited with code 1 after 3 min.", "fix": "Ask web-app's tests helper what failed.", "job": 4803, "since": \(ago(71)), "dismissed": false},
              {"id": "memory", "cause": "memory", "level": "urgent", "title": "Memory ran low", "fix": "Close Xcode windows you aren't using.", "since": \(ago(180)), "resolvedAt": \(ago(150))},
              {"id": "disk", "cause": "disk", "level": "warn", "title": "Disk under 10 GB", "fix": "dibs cleared caches and freed 31 GB.", "since": \(ago(400)), "resolvedAt": \(ago(390))}
             ]}
            """
        case "/api/machines":
            return """
            {"name": "Studio Mac", "pace": "normal", "cores": 12, "budget": "48G", "maxLoad": 14,
             "group": {"coordinator": "http://studio-mac.tail1234.ts.net:7420", "me": "studio-mac", "machines": [
              {"name": "studio-mac", "cores": 12, "load": 7.8, "memFree": 22, "diskFree": \(gb(38.4)), "board": {"held": [], "waiting": []}},
              {"name": "mini-build", "os": "darwin", "cores": 10, "load": 9.1, "memFree": 31, "diskFree": \(gb(112)), "version": "0.0.185", "lost": false, "age": 3000,
               "board": {"held": [{"res": ["xcode-build"], "who": "shop-ios", "purpose": "Archive the widget extension"}, {"res": ["test"], "who": "api-server", "purpose": "Integration tests against staging"}], "waiting": []}},
              {"name": "linux-vm", "os": "linux", "cores": 4, "load": 0.2, "memFree": 71, "diskFree": \(gb(64)), "version": "0.0.185", "lost": false, "age": 2000,
               "ondemand": {"state": "asleep"}},
              {"name": "old-laptop", "os": "darwin", "cores": 8, "lost": true, "age": 5400000, "board": {"held": [], "waiting": []}}
             ]}}
            """
        case "/api/settings":
            return """
            {"pace": {"pace": "normal", "knobs": {"cores": 12, "budget": "48G", "maxLoad": 14}, "pinned": [],
                      "paces": {"quiet": {"cores": 6, "budget": "24G", "maxLoad": 8}, "normal": {"cores": 12, "budget": "48G", "maxLoad": 14}, "max": {"cores": 18, "budget": "72G", "maxLoad": 24}}},
             "hours": {"start": "08:30", "end": "22:00"},
             "hook": {"installed": true, "file": "~/.claude/settings.json", "complete": true, "matchers": [], "rewrite": "bypass", "subagents": {"slots": 6}}}
            """
        case "/api/paired":
            return """
            [{"id": "demo", "what": "remote: dibs app on iPhone, can talk", "at": \(ago(9000)), "seen": \(ago(0.2)), "remote": true, "act": true, "talk": true},
             {"id": "3fa81c02", "what": "remote: Safari on iPad, can act", "at": \(ago(20000)), "seen": \(ago(190)), "remote": true, "act": true, "talk": false},
             {"id": "b7e09d44", "what": "remote: Chrome on a work laptop, look only", "at": \(ago(40000)), "seen": \(ago(4320)), "remote": true, "act": false, "talk": false},
             {"id": "9c1d2e3f", "what": "web page", "at": \(ago(30)), "remote": false}]
            """
        default:
            return nil
        }
    }
}
#endif
