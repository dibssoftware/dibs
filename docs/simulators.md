# Simulators

`sim` is the one shared booted simulator, the one other sessions screenshot. `sim-own` gives your command a simulator nobody else touches:

```bash
dibs run sim-own -m "install and open today's build" -- sh -c 'xcrun simctl install "$SIM" App.app && xcrun simctl launch "$SIM" com.example.app'
dibs run sim-own,xcode-build -m "UI tests for the checkout flow" -- sh -c 'xcodebuild test -scheme App -destination "id=$SIM"'   # single quotes: $SIM is set inside the run, not in your shell
dibs hold sim-own --for 20m -m "try the onboarding flow by hand"   # keep one booted across tool calls; it prints the udid
dibs sims                          # the pool: devices, who has them, disk they use
dibs sims prune                    # delete the idle ones
```

- **What you get.** `$SIM` is the device's udid and `$SIM_NAME` its name (`dibs-pool-1`). It's booted when your command starts. When it exits, dibs closes the apps and keeps the simulator up for 5 minutes (`pool.keepUp`, `0` for not at all), so your next job on it starts at once. `--fresh` gives you one as new instead. A new device is an iPhone 17 on the newest installed iOS runtime; set `pool.deviceType` and `pool.runtime` on `sim-own` in the config to pick others (names like `iPhone 16` and `iOS 18.6` work).
- **Reuse.** Devices stay between leases, because creating one and its first boot are slow and each costs 1 to 5 GB of disk. You get the device you used last if it's free, so your installed app is still there. With over 100 GB of disk free, each agent gets one of its own, up to twice the `slots`. Past that, a device last used by another agent is erased first (`pool.erase`: `other-agent`, `always` or `never`), and so is your own once it takes over 8 GB (`pool.maxSize`), since every boot leaves some of Apple's files behind. dibs says so when it does; install your app again then.
- **Apple's photo scanner is off.** A new or erased simulator looks through its sample photos when it first starts, which can keep half the Mac's cores busy for minutes. dibs stops that (`mediaanalysisd` and `photoanalysisd`) once the simulator is up, inside the simulator only; the Mac's own never. For a job that tests photo search, people or memories, `--photos` on `dibs run` or `dibs hold` leaves it on.
- **Why it stays up.** Starting a simulator is what costs: on a 12-core Mac with other jobs going, two in a row took the load from 175 to 642 (December 30, 2026). In 114 hours on that Mac, 1259 were started, three in four of them for the agent that had just shut one down. A kept one goes down when its 5 minutes are over, at once when a job waits for memory, and is never kept with under 25% of memory free.
- **One starts at a time.** The next waits until it's up and the machine has settled: the 1-minute load is under twice the cores, or no higher than before that start, and never more than 3 minutes. `urgent` work doesn't wait for the settling. A job whose own simulator is still up starts nothing, so it doesn't wait for either.
- **How many at once.** A new one boots only if free memory covers another simulator (`pool.perSim`, 2G) and still leaves `minFreeMem` free. Devices still booting count as taken. `slots` caps it on top of that. A `sim-own` lease counts the simulator plus its job against the memory budget, and `--mem` names the job's own need, so `--mem 2G` hands out 4G.
- **Crashes.** If the command or dibs dies, even with `kill -9`, the next dibs call anywhere shuts the device down and puts it back in the pool.
- **What dibs deletes.** Only devices it named `dibs-pool-*`, and only on `dibs sims prune`. It never shuts down, erases or deletes any other simulator. It adopts or prunes only the pool devices this `DIBS_HOME` created (listed in `~/.dibs/pool-made`); another dibs's `dibs-pool-*` devices show as "not made by this dibs" and are left alone.
